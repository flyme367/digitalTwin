//! Bevy 0.20.1 3D PBR scene coordinator/router, `ChildOf` hierarchy builder,
//! procedural digital-twin prefabs, and depth-tested ground grid.

use std::hash::Hash;

use bevy::{
    asset::RenderAssetUsages,
    camera::{Viewport, visibility::RenderLayers},
    ecs::system::SystemParam,
    light::{NotShadowCaster, NotShadowReceiver},
    mesh::{Indices, PrimitiveTopology},
    platform::collections::{HashMap, HashSet},
    prelude::*,
};
use bevy_egui::egui::{Pos2, Rect, vec2};
use digitaltwin_scene::{
    BoardLayerStack, BoardSettings, LayerNode, RenderMode, SceneView, TwinMaterialDef, TwinNodeExt,
    TwinNodeKind, TwinNodePayload, TwinPrimitiveShape, TwinPropValue, TwinSceneDocument,
    TwinSceneNode, TwinWorldOriginSettings, compute_artboard_viewport,
    resolve_active_light3d_snapshot, twin_doc_has_valid_light3d_snapshot,
};
use digitaltwin_widgets::artboard::find_embedded_twin;

use crate::{
    asset_hub::BinaryAssetHub,
    env::{LocalizedCloudMaterial, LocalizedCloudUniform, SlotSurfaceModifiers},
    materials::{
        MaterialResolveInput, PbrExtUniform, PbrSurfaceExtension, PendingPbrExtUpgrade,
        build_pending_pbr_ext_upgrade, resolve_node_material,
    },
    models::{FollowMeshTarget, resolve_valid_primitive_clipping_target},
    plotting::attach_trigger_target_if_needed,
    postfx::{
        Light3dRuntimeState, SceneRuntimeClock, effective_plot_scale,
        is_light3d_plotting_or_helper_node, is_origin_compared_node, matches_city_origin,
        parse_hex_color, resolve_node_enu_position, resolve_node_enu_position_with_precision,
        should_cull_node_for_light3d,
    },
    registry::{NodeHighlightMeta, NodeVisualRegistry, NodeWorldBounds},
    surface::TwinSurfaceState,
};

/// Marker linking a spawned 3D Bevy entity to its canvas `slot` and `layer_id`.
#[derive(Component)]
pub struct TwinSceneEntity {
    /// Canvas slot index (`0..31`) isolating render layers per canvas.
    pub slot: usize,
    /// Associated layer ID if this entity represents a layer (or `"__grid__"`).
    pub layer_id: String,
    /// Whether this entity is the primary bounding mesh of the layer.
    pub is_root: bool,
}

/// Marker on the 3D ground grid mesh entity for a canvas slot.
#[derive(Component)]
pub struct TwinGridEntity {
    /// Canvas slot index.
    pub slot: usize,
}

/// Camera-aligned unlit 3D backdrop quad displaying the active camera's pre-rendered Light-3D snapshot.
#[derive(Component, Debug)]
pub struct Light3dBackdropQuad {
    /// Canvas slot index.
    pub slot: usize,
    /// Bound pre-rendered snapshot image URL.
    pub image_url: String,
    /// Unlit material handle updated when the active snapshot changes.
    pub material: Handle<StandardMaterial>,
}

/// Frame parameters for [`sync_slot_light3d_backdrop`].
pub struct Light3dBackdropSyncInput<'a> {
    /// Canvas slot index (`0..31`).
    pub slot: usize,
    /// Whether the 3D camera is active this frame.
    pub active_3d: bool,
    /// Whether Light-3D fallback mode is active for `slot`.
    pub light3d_active: bool,
    /// Active v2 3D scene document, if any.
    pub twin_doc: Option<&'a TwinSceneDocument>,
    /// Active camera ID override, if any.
    pub active_camera_id: Option<&'a str>,
    /// Finalized 3D camera transform for the current frame.
    pub cam_transform: &'a Transform,
    /// Finalized 3D camera projection for the current frame.
    pub projection: &'a Projection,
    /// Asset hub holding decoded pre-rendered snapshot images.
    pub binary_hub: Option<&'a BinaryAssetHub>,
}

/// Spawns, updates, or hides the camera-locked pre-rendered Light-3D snapshot backdrop quad
/// behind retained 3D plotting overlays (`Marker`, `Flyline`, `Fence`, `Polygon`).
pub fn sync_slot_light3d_backdrop<TF: bevy::ecs::query::QueryFilter>(
    input: Light3dBackdropSyncInput<'_>,
    commands: &mut Commands,
    meshes: &mut Assets<Mesh>,
    materials: &mut Assets<StandardMaterial>,
    backdrops_q: &mut Query<
        (
            Entity,
            &mut Light3dBackdropQuad,
            &mut Transform,
            &mut Visibility,
        ),
        TF,
    >,
) {
    let resolved = if input.active_3d && input.light3d_active {
        resolve_active_light3d_snapshot(input.twin_doc, input.active_camera_id).and_then(
            |(url, _)| {
                let image = input
                    .binary_hub
                    .and_then(|hub| hub.resolve_image(url, false))?;
                Some((url, image))
            },
        )
    } else {
        None
    };

    let Some((image_url, image_handle)) = resolved else {
        for (_, backdrop, _, mut vis) in backdrops_q.iter_mut() {
            if backdrop.slot == input.slot && *vis != Visibility::Hidden {
                *vis = Visibility::Hidden;
            }
        }
        return;
    };

    let (dist, quad_w, quad_h) = match input.projection {
        Projection::Perspective(p) => {
            let d = (p.far * 0.85).clamp(20.0, 4_000.0);
            let h = (2.0 * d * (p.fov * 0.5).tan()).max(0.1);
            let w = (h * p.aspect_ratio.max(0.05)).max(0.1);
            (d, w, h)
        }
        Projection::Orthographic(o) => {
            let d = (o.far * 0.85).clamp(20.0, 4_000.0);
            let w = o.area.width().abs().max(0.1);
            let h = o.area.height().abs().max(0.1);
            (d, w, h)
        }
        _ => (200.0, 355.0, 200.0),
    };

    let target_tf = Transform {
        translation: input.cam_transform.translation
            + input.cam_transform.forward().as_vec3() * dist,
        rotation: input.cam_transform.rotation,
        scale: Vec3::new(quad_w, quad_h, 1.0),
    };

    let mut matched = false;
    for (entity, mut backdrop, mut tf, mut vis) in backdrops_q.iter_mut() {
        if backdrop.slot != input.slot {
            continue;
        }
        if matched {
            commands.entity(entity).try_despawn();
            continue;
        }
        matched = true;
        if backdrop.image_url != image_url {
            backdrop.image_url.clear();
            backdrop.image_url.push_str(image_url);
            if let Some(mut mat) = materials.get_mut(&backdrop.material) {
                mat.base_color_texture = Some(image_handle.clone());
            }
        }
        if *tf != target_tf {
            *tf = target_tf;
        }
        if *vis != Visibility::Visible {
            *vis = Visibility::Visible;
        }
    }

    if !matched {
        let mesh = meshes.add(Rectangle::new(1.0, 1.0));
        let material = materials.add(StandardMaterial {
            base_color: Color::WHITE,
            base_color_texture: Some(image_handle),
            unlit: true,
            alpha_mode: AlphaMode::Opaque,
            cull_mode: None,
            perceptual_roughness: 1.0,
            metallic: 0.0,
            reflectance: 0.0,
            ..default()
        });
        commands.spawn((
            Mesh3d(mesh),
            MeshMaterial3d(material.clone()),
            target_tf,
            Visibility::Visible,
            NotShadowCaster,
            NotShadowReceiver,
            RenderLayers::layer(input.slot),
            Light3dBackdropQuad {
                slot: input.slot,
                image_url: image_url.to_owned(),
                material,
            },
        ));
    }
}

type TelemetryMeshEntityItem<'a> = (
    &'a TwinSceneEntity,
    &'a Mesh3d,
    Option<&'a ViewVisibility>,
    Option<&'a crate::models::InstancedDrawBatchKey>,
    Option<&'a crate::models::GpuOnlyMeshTelemetry>,
);

type TelemetryDescendantMeshItem<'a> = (
    &'a Mesh3d,
    Option<&'a ViewVisibility>,
    Option<&'a crate::models::GpuOnlyMeshTelemetry>,
);

/// Read-only ECS queries used by [`compute_slot_draw_telemetry`] to count per-slot draw calls,
/// vertices, and mesh memory across `TwinSceneEntity`, `InstancedDrawBatchKey`, and `Tiles3dNodeRuntime`.
#[derive(SystemParam)]
pub struct SlotDrawTelemetryQueries<'w, 's> {
    pub mesh_entities: Query<'w, 's, TelemetryMeshEntityItem<'static>>,
    pub tiles3d_nodes: Query<
        'w,
        's,
        (
            Entity,
            &'static crate::gis::Tiles3dNodeRuntime,
            Option<&'static Mesh3d>,
        ),
    >,
    pub vis_hierarchy: Query<'w, 's, (Option<&'static Visibility>, Option<&'static ChildOf>)>,
    pub children_q: Query<'w, 's, &'static Children>,
    pub descendant_meshes:
        Query<'w, 's, TelemetryDescendantMeshItem<'static>, Without<TwinSceneEntity>>,
}

fn is_entity_visible_in_hierarchy(
    mut current: Entity,
    vis_q: &Query<'_, '_, (Option<&'static Visibility>, Option<&'static ChildOf>)>,
) -> bool {
    for _ in 0..8 {
        let Ok((vis, child_of)) = vis_q.get(current) else {
            return true;
        };
        match vis {
            Some(Visibility::Hidden) => return false,
            Some(Visibility::Visible) => return true,
            Some(Visibility::Inherited) | None => {
                let Some(parent) = child_of else {
                    return true;
                };
                current = parent.parent();
            }
        }
    }
    true
}

/// Computes `(draw_calls, vertices, mesh_bytes)` for `slot`, deduplicating unmerged
/// [`InstancedDrawBatchKey`](crate::models::InstancedDrawBatchKey) batches and including visible
/// [`Tiles3dNodeRuntime`](crate::gis::Tiles3dNodeRuntime) tiles (plus `WorldAssetRoot` child meshes).
#[must_use]
pub fn compute_slot_draw_telemetry(
    slot: usize,
    meshes: &Assets<Mesh>,
    telemetry_q: &SlotDrawTelemetryQueries<'_, '_>,
) -> (u32, u32, usize) {
    let mut slot_draw_calls: u32 = 0;
    let mut slot_vertices: u32 = 0;
    let mut slot_mesh_bytes: usize = 0;
    let mut seen_instanced_batches: HashSet<(&str, bool)> = HashSet::new();

    for (entity, mesh3d, view_vis, batch_key, gpu_tel) in &telemetry_q.mesh_entities {
        if entity.slot != slot || view_vis.is_some_and(|v| !v.get()) {
            continue;
        }
        let count_draw_call = match batch_key {
            Some(key) if key.slot == slot => {
                seen_instanced_batches.insert((key.root_id.as_str(), key.flipped))
            }
            _ => true,
        };
        if count_draw_call {
            slot_draw_calls = slot_draw_calls.saturating_add(1);
        }
        if let Some(mesh) = meshes.get(&mesh3d.0)
            && let Ok(positions) = mesh.try_attribute(Mesh::ATTRIBUTE_POSITION)
        {
            let v_count = positions.len();
            slot_vertices =
                slot_vertices.saturating_add(u32::try_from(v_count).unwrap_or(u32::MAX));
            slot_mesh_bytes = slot_mesh_bytes.saturating_add(v_count.saturating_mul(12));
        } else if let Some(tel) = gpu_tel {
            slot_vertices = slot_vertices.saturating_add(tel.vertex_count);
            slot_mesh_bytes = slot_mesh_bytes.saturating_add(tel.approx_bytes);
        }
    }

    for (tile_entity, tile_rt, direct_mesh) in &telemetry_q.tiles3d_nodes {
        if tile_rt.slot != slot
            || !is_entity_visible_in_hierarchy(tile_entity, &telemetry_q.vis_hierarchy)
        {
            continue;
        }
        if direct_mesh.is_some() {
            // Already counted via `mesh_entities` (e.g. `.pnts` tiles with `TwinSceneEntity + Mesh3d`).
            continue;
        }
        let mut has_any_desc_mesh = false;
        let mut desc_draw_calls: u32 = 0;
        for desc in telemetry_q.children_q.iter_descendants(tile_entity) {
            if telemetry_q.mesh_entities.get(desc).is_ok() {
                has_any_desc_mesh = true;
                continue;
            }
            let Ok((mesh3d, view_vis, gpu_tel)) = telemetry_q.descendant_meshes.get(desc) else {
                continue;
            };
            has_any_desc_mesh = true;
            if view_vis.is_some_and(|v| !v.get()) {
                continue;
            }
            desc_draw_calls = desc_draw_calls.saturating_add(1);
            if let Some(mesh) = meshes.get(&mesh3d.0)
                && let Ok(positions) = mesh.try_attribute(Mesh::ATTRIBUTE_POSITION)
            {
                let v_count = positions.len();
                slot_vertices =
                    slot_vertices.saturating_add(u32::try_from(v_count).unwrap_or(u32::MAX));
                slot_mesh_bytes = slot_mesh_bytes.saturating_add(v_count.saturating_mul(12));
            } else if let Some(tel) = gpu_tel {
                slot_vertices = slot_vertices.saturating_add(tel.vertex_count);
                slot_mesh_bytes = slot_mesh_bytes.saturating_add(tel.approx_bytes);
            }
        }
        slot_draw_calls = slot_draw_calls.saturating_add(if has_any_desc_mesh {
            desc_draw_calls
        } else {
            1
        });
    }

    (slot_draw_calls, slot_vertices, slot_mesh_bytes)
}

/// Per-slot state key used to detect when 3D meshes need to be rebuilt.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct SlotRevisionKey {
    /// Document `scene_revision`.
    pub revision: u64,
    /// True when a 3D viewport is active.
    pub active: bool,
    /// True when ground grid is enabled.
    pub show_grid: bool,
    /// Quantized grid size (`to_bits()`).
    pub grid_size_bits: u32,
    /// Quantized grid step (`to_bits()`).
    pub grid_step_bits: u32,
    /// Quantized plot scale (`to_bits()`).
    pub plot_scale_bits: u32,
    /// True when `SceneRuntimeClock` is in night phase.
    pub is_night: bool,
    /// True when Light-3D fallback is culling heavy geometry.
    pub light3d_active: bool,
    /// Quantized puddle wetness (`0..=20`).
    pub wetness_q: u8,
    /// Quantized snow accumulation (`0..=20`).
    pub snow_q: u8,
    /// Active embedded `3d-whaletwin*` layer ID (`None` for standalone `SceneView::Scene`).
    pub twin_id: Option<String>,
    /// Selected entity IDs.
    pub selected: Vec<String>,
    /// Hovered entity ID.
    pub hovered: Option<String>,
    /// 128-bit effective renderable scene fingerprint (normalized for no-op E5 targets).
    pub scene_fingerprint: (u64, u64),
    /// 128-bit structural fingerprint ignoring pure local/world transform changes on
    /// in-place-updatable 3D models, primitives, groups, and lights so dragging one model
    /// updates its `Transform` in-place without despawning/re-spawning every model in the slot.
    pub structure_fingerprint: (u64, u64),
    /// 128-bit fingerprint of `BinaryAssetHub` image revisions for active material texture URLs.
    pub material_asset_fingerprint: (u64, u64),
    /// Cached `BinaryAssetHub::asset_generation()` at the time `material_asset_fingerprint` was computed.
    pub binary_hub_generation: u64,
}

impl SlotRevisionKey {
    /// Returns `true` when all render-relevant fields match (allowing raw `revision` bumps
    /// from non-visual edits, hover/selection updates, or no-op E5 non-leaf clipping targets
    /// to skip entity respawn while live systems update highlights at 60fps).
    #[must_use]
    pub fn same_visual_state(&self, other: &Self) -> bool {
        self.active == other.active
            && self.show_grid == other.show_grid
            && self.grid_size_bits == other.grid_size_bits
            && self.grid_step_bits == other.grid_step_bits
            && self.plot_scale_bits == other.plot_scale_bits
            && self.is_night == other.is_night
            && self.light3d_active == other.light3d_active
            && self.wetness_q == other.wetness_q
            && self.snow_q == other.snow_q
            && self.twin_id == other.twin_id
            && self.scene_fingerprint == other.scene_fingerprint
            && self.material_asset_fingerprint == other.material_asset_fingerprint
    }

    /// Returns `true` when only transforms of in-place-updatable 3D entities changed while
    /// scene hierarchy, assets, materials, grid, lighting, and weather state are identical.
    #[must_use]
    pub fn same_structural_state(&self, other: &Self) -> bool {
        self.active == other.active
            && self.show_grid == other.show_grid
            && self.grid_size_bits == other.grid_size_bits
            && self.grid_step_bits == other.grid_step_bits
            && self.plot_scale_bits == other.plot_scale_bits
            && self.is_night == other.is_night
            && self.light3d_active == other.light3d_active
            && self.wetness_q == other.wetness_q
            && self.snow_q == other.snow_q
            && self.twin_id == other.twin_id
            && self.structure_fingerprint == other.structure_fingerprint
            && self.material_asset_fingerprint == other.material_asset_fingerprint
    }
}

struct DualHashWriter {
    sip: std::collections::hash_map::DefaultHasher,
    fnv: u64,
}

impl DualHashWriter {
    fn new() -> Self {
        Self {
            sip: std::collections::hash_map::DefaultHasher::new(),
            fnv: 0xcbf2_9ce4_8422_2325,
        }
    }

    fn finish(self) -> (u64, u64) {
        use std::hash::Hasher;
        (self.sip.finish(), self.fnv)
    }

    #[inline]
    fn write_bytes(&mut self, bytes: &[u8]) {
        use std::hash::Hasher;
        self.sip.write(bytes);
        for &b in bytes {
            self.fnv ^= u64::from(b);
            self.fnv = self.fnv.wrapping_mul(0x0100_0000_01b3);
        }
    }

    #[inline]
    fn write_u8(&mut self, v: u8) {
        self.write_bytes(&[v]);
    }

    #[inline]
    fn write_bool(&mut self, v: bool) {
        self.write_u8(u8::from(v));
    }

    #[inline]
    fn write_u32(&mut self, v: u32) {
        self.write_bytes(&v.to_le_bytes());
    }

    #[inline]
    fn write_i32(&mut self, v: i32) {
        self.write_bytes(&v.to_le_bytes());
    }

    #[inline]
    fn write_u64(&mut self, v: u64) {
        self.write_bytes(&v.to_le_bytes());
    }

    #[inline]
    fn write_i64(&mut self, v: i64) {
        self.write_bytes(&v.to_le_bytes());
    }

    #[inline]
    fn write_usize(&mut self, v: usize) {
        self.write_u64(v as u64);
    }

    #[inline]
    fn write_f32(&mut self, v: f32) {
        self.write_u32(canon_f32_bits(v));
    }

    #[inline]
    fn write_f64(&mut self, v: f64) {
        let bits = if v == 0.0 {
            0.0f64.to_bits()
        } else if v.is_nan() {
            f64::NAN.to_bits()
        } else {
            v.to_bits()
        };
        self.write_u64(bits);
    }

    #[inline]
    fn write_str_len(&mut self, s: &str) {
        self.write_usize(s.len());
        self.write_bytes(s.as_bytes());
    }

    #[inline]
    fn write_opt_str(&mut self, s: Option<&str>) {
        match s {
            Some(v) => {
                self.write_u8(1);
                self.write_str_len(v);
            }
            None => self.write_u8(0),
        }
    }

    #[inline]
    fn write_opt_rgba(&mut self, c: Option<[u8; 4]>) {
        match c {
            Some(v) => {
                self.write_u8(1);
                self.write_bytes(&v);
            }
            None => self.write_u8(0),
        }
    }

    #[inline]
    fn write_str_slice(&mut self, items: &[String]) {
        self.write_usize(items.len());
        for s in items {
            self.write_str_len(s);
        }
    }

    #[inline]
    fn write_f32x2(&mut self, v: [f32; 2]) {
        self.write_f32(v[0]);
        self.write_f32(v[1]);
    }

    #[inline]
    fn write_f32x3(&mut self, v: [f32; 3]) {
        self.write_f32(v[0]);
        self.write_f32(v[1]);
        self.write_f32(v[2]);
    }

    #[inline]
    fn write_f64x3(&mut self, v: [f64; 3]) {
        self.write_f64(v[0]);
        self.write_f64(v[1]);
        self.write_f64(v[2]);
    }

    #[inline]
    fn write_u8x4(&mut self, v: [u8; 4]) {
        self.write_bytes(&v);
    }

    #[inline]
    fn write_discriminant<T>(&mut self, v: &T) {
        std::mem::discriminant(v).hash(self);
    }
}

impl std::hash::Hasher for DualHashWriter {
    #[inline]
    fn finish(&self) -> u64 {
        self.sip.finish()
    }

    #[inline]
    fn write(&mut self, bytes: &[u8]) {
        self.write_bytes(bytes);
    }
}

#[inline]
pub(crate) fn canon_f32_bits(v: f32) -> u32 {
    if v == 0.0 {
        0.0f32.to_bits()
    } else if v.is_nan() {
        f32::NAN.to_bits()
    } else {
        v.to_bits()
    }
}

fn node_supports_inplace_transform_with_e5(
    node: &TwinSceneNode,
    ignore_e5_clip: bool,
    decal_targets: &HashSet<&str>,
    clip_targets: &HashSet<&str>,
) -> bool {
    if node.id.is_empty()
        || decal_targets.contains(node.id.as_str())
        || clip_targets.contains(node.id.as_str())
    {
        return false;
    }
    if node.extra_props.contains_key("mapMeshPart")
        || node.extra_props.contains_key("mapVizPart")
        || node.extra_props.contains_key("targetMeshId")
        || node.extra_props.contains_key("decalTargetId")
        || node.extra_props.contains_key("roomVolume")
        || node.extra_props.contains_key("room-volume")
        || matches!(
            node.extra_props.get("gltfSubMesh"),
            Some(TwinPropValue::Bool(true))
        )
        || matches!(
            node.extra_props.get("isMap3d"),
            Some(TwinPropValue::Bool(true))
        )
        || matches!(
            node.extra_props.get("isMap3dChild"),
            Some(TwinPropValue::Bool(true))
        )
        || (!ignore_e5_clip
            && matches!(
                node.extra_props
                    .get("clip")
                    .or_else(|| node.extra_props.get("clippingEnabled")),
                Some(TwinPropValue::Bool(true))
            ))
        || matches!(
            node.extra_props
                .get("kitPieceType")
                .or_else(|| node.extra_props.get("pieceType")),
            Some(TwinPropValue::Str(s))
                if matches!(
                    s.as_str(),
                    "enclosure-wall" | "ao-region" | "walk-patrol" | "decal" | "water-producer"
                )
        )
        || node.extra_props.contains_key("stateTransitionSec")
        || node.extra_props.contains_key("state-transition-sec")
    {
        return false;
    }
    if node.kind == TwinNodeKind::TransformGroup && crate::fx::constraints::is_constraint_node(node)
    {
        return false;
    }
    matches!(
        node.kind,
        TwinNodeKind::GltfModel
            | TwinNodeKind::TransformGroup
            | TwinNodeKind::Primitive
            | TwinNodeKind::SpotLight
            | TwinNodeKind::PointLight
    )
}

#[inline]
fn is_editor_only_brush_ui_prop(key: &str) -> bool {
    matches!(
        key,
        "brushActive"
            | "brushType"
            | "brushShape"
            | "brush-shape"
            | "brushSize"
            | "brushRadius"
            | "brush-radius"
            | "brushStrength"
            | "brushSoftness"
            | "density"
            | "paint-density"
            | "paint-base-size"
            | "enable-random-paint-size"
            | "paint-size-bias"
            | "paint-rotation"
            | "enable-random-paint-rotation"
            | "sizeMin"
            | "sizeMax"
            | "rotMinDeg"
            | "rotMaxDeg"
            | "instancePathNodeIds"
            | "sculptMode"
            | "sculptDirection"
            | "eraseMode"
            | "materialToolMode"
            | "paintActive"
            | "vegetationToolMode"
    )
}

#[inline]
fn is_e5_clip_prop_key(key: &str) -> bool {
    matches!(
        key,
        "clip" | "clippingEnabled" | "affect-targets" | "clippingTargetId" | "clipping_target_id"
    )
}

fn hash_prop_value(w: &mut DualHashWriter, val: &TwinPropValue) {
    match val {
        TwinPropValue::Bool(b) => {
            w.write_u8(0);
            w.write_bool(*b);
        }
        TwinPropValue::Int(i) => {
            w.write_u8(1);
            w.write_i64(*i);
        }
        TwinPropValue::Float(f) => {
            w.write_u8(2);
            w.write_f64(*f);
        }
        TwinPropValue::Str(s) => {
            w.write_u8(3);
            w.write_str_len(s);
        }
        TwinPropValue::Vec3(v) => {
            w.write_u8(4);
            w.write_f32x3(*v);
        }
        TwinPropValue::StrList(items) => {
            w.write_u8(5);
            w.write_str_slice(items);
        }
        TwinPropValue::FloatList(items) => {
            w.write_u8(6);
            w.write_usize(items.len());
            for &f in items {
                w.write_f64(f);
            }
        }
    }
}

fn is_pbr_material_prop_key(key: &str) -> bool {
    matches!(
        key,
        "color"
            | "albedoColor"
            | "albedo_color"
            | "albedoStrength"
            | "albedo_strength"
            | "roughness"
            | "perceptualRoughness"
            | "metallic"
            | "metalness"
            | "emissive"
            | "emissiveColor"
            | "emissive_color"
            | "emissiveIntensity"
            | "emissive_intensity"
            | "emissiveNightOnly"
            | "alpha"
            | "opacity"
            | "alphaCutoff"
            | "alpha_cutoff"
            | "alphaMode"
            | "alpha_mode"
            | "transparencyMode"
            | "ior"
            | "f0Coeff"
            | "f0_coeff"
            | "reflectivityColor"
            | "reflectivity_color"
            | "ssrEnabled"
            | "ssr_enabled"
            | "unlit"
            | "lit"
            | "disableLighting"
            | "disable_lighting"
            | "backfaceCulling"
            | "backface_culling"
            | "twoSidedLighting"
            | "two_sided_lighting"
            | "clearcoat"
            | "clearcoatRoughness"
            | "wireframe"
            | "depthOffset"
            | "depth_offset"
            | "depthWrite"
            | "depth_write"
            | "receivePuddles"
            | "receive-puddles"
            | "receive_puddles"
            | "receiveWater"
            | "receive-water"
            | "receive_water"
            | "receiveSnow"
            | "receive-snow"
            | "receive_snow"
            | "receiveAoRegion"
            | "receive-ao-region"
            | "receiveAoArea"
            | "receive-ao-area"
            | "reflectionAtDaytime"
            | "reflection-at-daytime"
            | "albedoUvScale"
            | "albedoUvOffset"
            | "normalStrength"
            | "normal_strength"
    )
}

fn hash_prop_map_filtered(
    w: &mut DualHashWriter,
    props: &std::collections::BTreeMap<String, TwinPropValue>,
    skip_e5_keys: bool,
    skip_editor_brush_ui: bool,
) {
    hash_prop_map_filtered_ex(w, props, skip_e5_keys, skip_editor_brush_ui, false);
}

fn hash_prop_map_filtered_ex(
    w: &mut DualHashWriter,
    props: &std::collections::BTreeMap<String, TwinPropValue>,
    skip_e5_keys: bool,
    skip_editor_brush_ui: bool,
    skip_pbr_props: bool,
) {
    let keep_key = |k: &str| {
        !(skip_e5_keys && is_e5_clip_prop_key(k))
            && !(skip_editor_brush_ui && is_editor_only_brush_ui_prop(k))
            && !(skip_pbr_props && is_pbr_material_prop_key(k))
    };
    let count = props.keys().filter(|k| keep_key(k.as_str())).count();
    w.write_usize(count);
    for (k, v) in props {
        if !keep_key(k.as_str()) {
            continue;
        }
        w.write_str_len(k);
        hash_prop_value(w, v);
    }
}

fn hash_node_payload(
    w: &mut DualHashWriter,
    payload: Option<&TwinNodePayload>,
    skip_e5_clip_target: bool,
) {
    let Some(p) = payload else {
        w.write_u8(0);
        return;
    };
    w.write_u8(1);
    w.write_discriminant(p);
    match p {
        TwinNodePayload::TransformGroup {
            kit_piece_type,
            collapsed,
        } => {
            w.write_opt_str(kit_piece_type.as_deref());
            w.write_bool(*collapsed);
        }
        TwinNodePayload::GltfModel {
            model_url,
            show_sub_elements,
            clipping_enabled,
            clipping_normal,
            clipping_distance,
            animation_clips,
            active_clip,
        } => {
            w.write_str_len(model_url);
            w.write_bool(*show_sub_elements);
            w.write_bool(*clipping_enabled);
            w.write_f32x3(*clipping_normal);
            w.write_f32(*clipping_distance);
            w.write_str_slice(animation_clips);
            w.write_opt_str(active_clip.as_deref());
        }
        TwinNodePayload::Primitive {
            shape,
            radius,
            hemisphere_ratio,
            width,
            height,
            depth,
            subdivisions,
            polygon_points,
            use_independent_origin,
            follow_path_rotation,
            receive_decals,
            face_camera,
            skip_shallow_water,
            use_vertex_colors,
            alpha_index,
            reflection_thickness,
            vr_ground,
            heat_distortion,
            is_room,
            clipping_target_id,
        } => {
            w.write_discriminant(shape);
            w.write_f32(*radius);
            w.write_f32(*hemisphere_ratio);
            w.write_f32(*width);
            w.write_f32(*height);
            w.write_f32(*depth);
            w.write_u32(*subdivisions);
            w.write_usize(polygon_points.len());
            for pt in polygon_points {
                w.write_f32x2(*pt);
            }
            w.write_bool(*use_independent_origin);
            w.write_bool(*follow_path_rotation);
            w.write_bool(*receive_decals);
            w.write_discriminant(face_camera);
            w.write_bool(*skip_shallow_water);
            w.write_bool(*use_vertex_colors);
            w.write_i32(*alpha_index);
            w.write_f32(*reflection_thickness);
            w.write_bool(*vr_ground);
            w.write_bool(*heat_distortion);
            w.write_bool(*is_room);
            let effective_clip_target = if skip_e5_clip_target {
                None
            } else {
                clipping_target_id.as_deref()
            };
            w.write_opt_str(effective_clip_target);
        }
        TwinNodePayload::InstancedMesh {
            source_model_url,
            instances,
            lod_distance,
        } => {
            w.write_str_len(source_model_url);
            w.write_usize(instances.len());
            for inst in instances {
                w.write_f32x3(inst.position);
                w.write_f32x3(inst.rotation_deg);
                w.write_f32x3(inst.scale);
            }
            w.write_f32(*lod_distance);
        }
        TwinNodePayload::ParametricLine {
            line_kind,
            points,
            segments,
            color,
            width,
            dash_size,
            gap_size,
        } => {
            w.write_discriminant(line_kind);
            w.write_usize(points.len());
            for pt in points {
                w.write_f32x3(*pt);
            }
            w.write_usize(segments.len());
            for seg in segments {
                w.write_f32x3(seg.start);
                w.write_f32x3(seg.end);
            }
            w.write_str_len(color);
            w.write_f32(*width);
            w.write_f32(*dash_size);
            w.write_f32(*gap_size);
        }
        TwinNodePayload::GisImagery {
            provider,
            preset_id,
            url_template,
            wmts_layer,
            wmts_style,
            wmts_tile_matrix_set,
            asset_id,
            projection,
            max_lod,
            level0_tiles_x,
            level0_tiles_y,
            west_deg,
            south_deg,
            east_deg,
            north_deg,
            opacity,
            brightness,
            contrast,
            hue,
            saturation,
            is_test_imagery,
        } => {
            w.write_discriminant(provider);
            w.write_opt_str(preset_id.as_deref());
            w.write_opt_str(url_template.as_deref());
            w.write_opt_str(wmts_layer.as_deref());
            w.write_opt_str(wmts_style.as_deref());
            w.write_opt_str(wmts_tile_matrix_set.as_deref());
            w.write_opt_str(asset_id.as_deref());
            w.write_discriminant(projection);
            w.write_u8(*max_lod);
            w.write_u8(*level0_tiles_x);
            w.write_u8(*level0_tiles_y);
            w.write_f64(*west_deg);
            w.write_f64(*south_deg);
            w.write_f64(*east_deg);
            w.write_f64(*north_deg);
            w.write_f32(*opacity);
            w.write_f32(*brightness);
            w.write_f32(*contrast);
            w.write_f32(*hue);
            w.write_f32(*saturation);
            w.write_bool(*is_test_imagery);
        }
        TwinNodePayload::GisTerrain {
            provider,
            preset_id,
            url,
            asset_id,
            flatten_zones,
        } => {
            w.write_discriminant(provider);
            w.write_opt_str(preset_id.as_deref());
            w.write_opt_str(url.as_deref());
            w.write_opt_str(asset_id.as_deref());
            w.write_usize(flatten_zones.len());
            for z in flatten_zones {
                w.write_str_len(&z.id);
                w.write_str_len(&z.name);
                w.write_usize(z.polygon.len());
                for pt in &z.polygon {
                    w.write_f64x3(*pt);
                }
                w.write_f64(z.height_offset);
            }
        }
        TwinNodePayload::Tiles3d {
            tileset_url,
            lon_offset,
            lat_offset,
            height_offset,
            opacity,
            exposure,
            independent_lighting,
            env_intensity,
            sun_intensity,
            brightness,
            contrast,
            hue,
            value,
            saturation,
            skip_levels,
            prefer_leaf_tiles,
            preload_hidden,
            image_roughness,
            cache_mb,
            color_rules,
            monomers,
        } => {
            w.write_str_len(tileset_url);
            w.write_f64(*lon_offset);
            w.write_f64(*lat_offset);
            w.write_f64(*height_offset);
            w.write_f32(*opacity);
            w.write_f32(*exposure);
            w.write_bool(*independent_lighting);
            w.write_f32(*env_intensity);
            w.write_f32(*sun_intensity);
            w.write_f32(*brightness);
            w.write_f32(*contrast);
            w.write_f32(*hue);
            w.write_f32(*value);
            w.write_f32(*saturation);
            w.write_bool(*skip_levels);
            w.write_bool(*prefer_leaf_tiles);
            w.write_bool(*preload_hidden);
            w.write_f32(*image_roughness);
            w.write_u32(*cache_mb);
            w.write_usize(color_rules.len());
            for r in color_rules {
                w.write_str_len(&r.expression);
                w.write_str_len(&r.color);
            }
            w.write_usize(monomers.len());
            for m in monomers {
                w.write_str_len(&m.id);
                w.write_str_len(&m.name);
                w.write_usize(m.polygon.len());
                for pt in &m.polygon {
                    w.write_f64x3(*pt);
                }
                w.write_str_len(&m.overlay_color);
                w.write_bool(m.cull);
                w.write_bool(m.flatten);
                w.write_f64(m.height_offset);
                w.write_bool(m.listen_hover);
                w.write_f32(m.cull_precision);
                w.write_opt_str(m.popup_panel_uid.as_deref());
            }
        }
        TwinNodePayload::GisVector {
            format,
            url,
            overlay_color,
            clickable,
            selected_color,
            decimal_precision,
            height_property,
            show_label,
            label_template,
            disable_depth_test,
            extrude_scale,
        } => {
            w.write_discriminant(format);
            w.write_str_len(url);
            w.write_str_len(overlay_color);
            w.write_bool(*clickable);
            w.write_str_len(selected_color);
            w.write_u8(*decimal_precision);
            w.write_opt_str(height_property.as_deref());
            w.write_bool(*show_label);
            w.write_opt_str(label_template.as_deref());
            w.write_bool(*disable_depth_test);
            w.write_f32(*extrude_scale);
        }
        TwinNodePayload::Water {
            water_kind,
            wave_kind,
            size_x,
            size_z,
            subdivisions,
            use_curve,
            points,
            width_ratio,
            smoothness,
            closed,
            ssr_thickness,
        } => {
            w.write_discriminant(water_kind);
            w.write_discriminant(wave_kind);
            w.write_f32(*size_x);
            w.write_f32(*size_z);
            w.write_u32(*subdivisions);
            w.write_bool(*use_curve);
            w.write_usize(points.len());
            for pt in points {
                w.write_f32x3(*pt);
            }
            w.write_f32(*width_ratio);
            w.write_f32(*smoothness);
            w.write_bool(*closed);
            w.write_f32(*ssr_thickness);
        }
        TwinNodePayload::ShallowWater {
            sim_width,
            sim_length,
            precision,
            update_speed,
            running,
            refraction_color,
            scatter_color,
            max_transparent_depth,
            foam_enabled,
            outflow_points,
        } => {
            w.write_f32(*sim_width);
            w.write_f32(*sim_length);
            w.write_f32(*precision);
            w.write_f32(*update_speed);
            w.write_bool(*running);
            w.write_str_len(refraction_color);
            w.write_str_len(scatter_color);
            w.write_f32(*max_transparent_depth);
            w.write_bool(*foam_enabled);
            w.write_usize(outflow_points.len());
            for pt in outflow_points {
                w.write_f32x3(pt.position);
                w.write_f32(pt.radius);
                w.write_f32(pt.flow_rate);
            }
        }
        TwinNodePayload::Terrain {
            width,
            height,
            subdivisions,
            heightmap_url,
            flatten_zones,
        } => {
            w.write_f32(*width);
            w.write_f32(*height);
            w.write_u32(*subdivisions);
            w.write_opt_str(heightmap_url.as_deref());
            w.write_usize(flatten_zones.len());
            for z in flatten_zones {
                w.write_str_len(&z.id);
                w.write_str_len(&z.name);
                w.write_usize(z.polygon.len());
                for pt in &z.polygon {
                    w.write_f64x3(*pt);
                }
                w.write_f64(z.height_offset);
            }
        }
        TwinNodePayload::VegetationBrush {
            brush_radius: _,
            density: _,
            size_min: _,
            size_max: _,
            rot_min_deg: _,
            rot_max_deg: _,
            lod_distance,
            cull_distance,
            instances,
        } => {
            w.write_f32(*lod_distance);
            w.write_f32(*cull_distance);
            w.write_usize(instances.len());
            for inst in instances {
                w.write_f32x3(inst.position);
                w.write_f32(inst.rotation_y_deg);
                w.write_f32(inst.scale);
                w.write_str_len(&inst.model_url);
            }
        }
        TwinNodePayload::MaterialBrush {
            brush_radius,
            target_material_id,
            strokes,
        } => {
            w.write_f32(*brush_radius);
            w.write_opt_str(target_material_id.as_deref());
            w.write_usize(strokes.len());
            for st in strokes {
                w.write_usize(st.points.len());
                for pt in &st.points {
                    w.write_f32x3(*pt);
                }
                w.write_f32(st.radius);
                w.write_f32(st.strength);
            }
        }
        TwinNodePayload::Marker {
            marker_key,
            simultaneous_select,
            click_to_deselect,
            hide_unselected_on_select,
            position_tween,
            auto_select,
            carousel_interval_sec,
            disable_lighting,
            self_lit,
            lod_distance,
            states,
            items,
        } => {
            w.write_str_len(marker_key);
            w.write_bool(*simultaneous_select);
            w.write_bool(*click_to_deselect);
            w.write_bool(*hide_unselected_on_select);
            w.write_bool(*position_tween);
            w.write_discriminant(auto_select);
            w.write_f32(*carousel_interval_sec);
            w.write_bool(*disable_lighting);
            w.write_bool(*self_lit);
            w.write_f32(*lod_distance);
            w.write_usize(states.len());
            for st in states {
                w.write_str_len(&st.state_id);
                w.write_str_len(&st.label);
                w.write_u8(st.body_kind);
                w.write_opt_str(st.body_url.as_deref());
                w.write_str_len(&st.text_color);
                w.write_f32(st.text_size);
            }
            w.write_usize(items.len());
            for it in items {
                w.write_str_len(&it.key);
                w.write_str_len(&it.name);
                w.write_f32x3(it.position);
                w.write_f64x3(it.lon_lat_alt);
                w.write_bool(it.use_geo);
                w.write_str_len(&it.state_id);
                w.write_opt_str(it.popup_panel_uid.as_deref());
            }
        }
        TwinNodePayload::Flyline {
            pairs,
            straight,
            thickness,
            y_offset,
            base_texture_url,
            emissive_texture_url,
            uv_speed,
            tessellation,
            emissive_intensity,
            emissive_at_night,
            albedo_color,
            emissive_color,
            uv_direction,
        } => {
            w.write_usize(pairs.len());
            for pair in pairs {
                w.write_str_len(&pair.id);
                w.write_f32x3(pair.start);
                w.write_f32x3(pair.end);
                w.write_f64x3(pair.start_geo);
                w.write_f64x3(pair.end_geo);
                w.write_bool(pair.use_geo);
                w.write_f32(pair.speed);
                w.write_f32(pair.curvature);
            }
            w.write_bool(*straight);
            w.write_f32(*thickness);
            w.write_f32(*y_offset);
            w.write_opt_str(base_texture_url.as_deref());
            w.write_opt_str(emissive_texture_url.as_deref());
            w.write_f32(*uv_speed);
            w.write_i32(*tessellation);
            w.write_f32(*emissive_intensity);
            w.write_bool(*emissive_at_night);
            w.write_opt_str(albedo_color.as_deref());
            w.write_opt_str(emissive_color.as_deref());
            w.write_opt_str(uv_direction.as_deref());
        }
        TwinNodePayload::Fence {
            points,
            straight,
            height,
            y_offset,
            base_texture_url,
            emissive_texture_url,
            uv_speed,
            has_pipe,
            pipe_radius,
            offset,
            closed,
            emissive_intensity,
            emissive_at_night,
            pipe_y_offset,
            albedo_color,
            emissive_color,
            uv_direction,
        } => {
            w.write_usize(points.len());
            for pt in points {
                w.write_f32x3(*pt);
            }
            w.write_bool(*straight);
            w.write_f32(*height);
            w.write_f32(*y_offset);
            w.write_opt_str(base_texture_url.as_deref());
            w.write_opt_str(emissive_texture_url.as_deref());
            w.write_f32(*uv_speed);
            w.write_bool(*has_pipe);
            w.write_f32(*pipe_radius);
            w.write_f32x3(*offset);
            w.write_bool(*closed);
            w.write_f32(*emissive_intensity);
            w.write_bool(*emissive_at_night);
            w.write_f32(*pipe_y_offset);
            w.write_opt_str(albedo_color.as_deref());
            w.write_opt_str(emissive_color.as_deref());
            w.write_opt_str(uv_direction.as_deref());
        }
        TwinNodePayload::Pipeline {
            points,
            radius,
            offset,
            lod_distance,
            connect_segments,
            base_texture_url,
            alpha_texture_url,
            emissive_texture_url,
            rough_metal_texture_url,
            uv_speed,
            disable_lighting,
            unlit,
            emissive_intensity,
            emissive_at_night,
            metallic,
            albedo_color,
            emissive_color,
        } => {
            w.write_usize(points.len());
            for pt in points {
                w.write_f32x3(*pt);
            }
            w.write_f32(*radius);
            w.write_f32x3(*offset);
            w.write_f32(*lod_distance);
            w.write_bool(*connect_segments);
            w.write_opt_str(base_texture_url.as_deref());
            w.write_opt_str(alpha_texture_url.as_deref());
            w.write_opt_str(emissive_texture_url.as_deref());
            w.write_opt_str(rough_metal_texture_url.as_deref());
            w.write_f32(*uv_speed);
            w.write_bool(*disable_lighting);
            w.write_bool(*unlit);
            w.write_f32(*emissive_intensity);
            w.write_bool(*emissive_at_night);
            w.write_f32(*metallic);
            w.write_opt_str(albedo_color.as_deref());
            w.write_opt_str(emissive_color.as_deref());
        }
        TwinNodePayload::Streamer {
            points,
            width,
            offset,
            smoothness,
            speed,
            direction,
            texture_url,
            gradient_colors,
            emissive_intensity,
        } => {
            w.write_usize(points.len());
            for pt in points {
                w.write_f32x3(*pt);
            }
            w.write_f32(*width);
            w.write_f32x3(*offset);
            w.write_f32(*smoothness);
            w.write_f32(*speed);
            w.write_discriminant(direction);
            w.write_opt_str(texture_url.as_deref());
            w.write_str_slice(gradient_colors);
            w.write_f32(*emissive_intensity);
        }
        TwinNodePayload::Polygon {
            points,
            curved,
            thickness,
            color,
            texture_url,
            offset,
            outline_color,
            disable_lighting,
            unlit,
        } => {
            w.write_usize(points.len());
            for pt in points {
                w.write_f32x3(*pt);
            }
            w.write_bool(*curved);
            w.write_f32(*thickness);
            w.write_str_len(color);
            w.write_opt_str(texture_url.as_deref());
            w.write_f32x3(*offset);
            w.write_opt_str(outline_color.as_deref());
            w.write_bool(*disable_lighting);
            w.write_bool(*unlit);
        }
        TwinNodePayload::Heatmap {
            mode,
            radius,
            intensity,
            precision,
            gradient_colors,
            max_threshold,
            max_height,
            wireframe,
            alpha_index,
            alpha_mode,
            points,
            render_mode,
            blur,
            divisions,
            bar_size,
            bar_min_height,
            bar_bloom_weight,
            bar_gradient_weight,
            position_offset,
            rotation_y_offset,
            bump_texture_url,
            opacity_texture_url,
        } => {
            w.write_discriminant(mode);
            w.write_f32(*radius);
            w.write_f32(*intensity);
            w.write_f32(*precision);
            w.write_str_slice(gradient_colors);
            w.write_f64(*max_threshold);
            w.write_f32(*max_height);
            w.write_bool(*wireframe);
            w.write_i32(*alpha_index);
            w.write_discriminant(alpha_mode);
            w.write_usize(points.len());
            for pt in points {
                w.write_f32x3(pt.position);
                w.write_f64x3(pt.lon_lat_alt);
                w.write_bool(pt.use_geo);
                w.write_f64(pt.value);
            }
            w.write_opt_str(render_mode.as_deref());
            w.write_f32(*blur);
            w.write_i32(*divisions);
            w.write_f32(*bar_size);
            w.write_f32(*bar_min_height);
            w.write_f32(*bar_bloom_weight);
            w.write_f32(*bar_gradient_weight);
            w.write_f32x3(*position_offset);
            w.write_f32(*rotation_y_offset);
            w.write_opt_str(bump_texture_url.as_deref());
            w.write_opt_str(opacity_texture_url.as_deref());
        }
        TwinNodePayload::VideoFusion {
            kind,
            target_node_ids,
            fov,
            size,
            near,
            far,
            depth_bias,
            video_url,
            alpha,
            alpha_map_url,
            camera_pose,
            protocol_type,
            hls_url,
            rtsp_url,
            rtsp_transport,
            allow_h265,
            plane_distance,
            back_face_culling,
        } => {
            w.write_discriminant(kind);
            w.write_str_slice(target_node_ids);
            w.write_f32(*fov);
            w.write_f32x2(*size);
            w.write_f32(*near);
            w.write_f32(*far);
            w.write_f32(*depth_bias);
            w.write_str_len(video_url);
            w.write_f32(*alpha);
            w.write_opt_str(alpha_map_url.as_deref());
            match camera_pose {
                Some(cp) => {
                    w.write_u8(1);
                    w.write_f32x3(cp.position);
                    w.write_f32x3(cp.target);
                }
                None => w.write_u8(0),
            }
            w.write_opt_str(protocol_type.as_deref());
            w.write_opt_str(hls_url.as_deref());
            w.write_opt_str(rtsp_url.as_deref());
            w.write_opt_str(rtsp_transport.as_deref());
            w.write_bool(*allow_h265);
            w.write_f32(*plane_distance);
            w.write_bool(*back_face_culling);
        }
        TwinNodePayload::MilitaryPlot {
            symbol_kind,
            points,
            color,
            fill_color,
            stroke_width,
            animated,
            clamp_to_ground,
            solid_height,
            active_outline_color,
        } => {
            w.write_str_len(symbol_kind);
            w.write_usize(points.len());
            for pt in points {
                w.write_f32x3(*pt);
            }
            w.write_str_len(color);
            w.write_str_len(fill_color);
            w.write_f32(*stroke_width);
            w.write_bool(*animated);
            w.write_bool(*clamp_to_ground);
            w.write_f32(*solid_height);
            w.write_opt_str(active_outline_color.as_deref());
        }
        TwinNodePayload::PathAnimation {
            target_node_id,
            waypoints,
            trail_kind,
            trail_size,
            passed_texture_url,
            unpassed_texture_url,
            playing,
            loop_anim,
            speed,
            start_frame,
            end_frame,
            ext,
        } => {
            w.write_str_len(target_node_id);
            w.write_usize(waypoints.len());
            for pt in waypoints {
                w.write_f32x3(*pt);
            }
            w.write_discriminant(trail_kind);
            w.write_f32(*trail_size);
            w.write_opt_str(passed_texture_url.as_deref());
            w.write_opt_str(unpassed_texture_url.as_deref());
            w.write_bool(*playing);
            w.write_bool(*loop_anim);
            w.write_f32(*speed);
            w.write_f32(*start_frame);
            w.write_f32(*end_frame);
            w.write_bool(ext.show_trail);
            w.write_bool(ext.hide_passed);
            w.write_bool(ext.hide_unpassed);
            w.write_f32(ext.passed_uv_scale);
            w.write_f32(ext.unpassed_uv_scale);
            w.write_f32(ext.trail_alpha);
            w.write_u8(ext.transparency_mode);
            w.write_str_len(&ext.alpha_mode_name);
            w.write_f32(ext.curve_smooth);
            w.write_f32x3(ext.offset);
            w.write_f32(ext.up_down_angle);
            w.write_bool(ext.use_node_rotation);
            w.write_bool(ext.closed);
            w.write_str_len(&ext.movement_tracks_type);
            w.write_bool(ext.is_walk_animation);
            w.write_bool(ext.enable_animation_blending);
            w.write_str_len(&ext.idle_animation);
            w.write_str_len(&ext.walk_animation);
            w.write_f32(ext.walk_speed_threshold);
            w.write_str_len(&ext.run_animation);
            w.write_f32(ext.run_speed_threshold);
        }
        TwinNodePayload::LayerAnimation {
            target_building_id,
            expand_speed,
            collapse_speed,
            expand_distance,
            select_mode,
            select_speed,
            reset_speed,
            easing,
            select_distance,
            ext,
        } => {
            w.write_str_len(target_building_id);
            w.write_f32(*expand_speed);
            w.write_f32(*collapse_speed);
            w.write_f32(*expand_distance);
            w.write_discriminant(select_mode);
            w.write_f32(*select_speed);
            w.write_f32(*reset_speed);
            w.write_discriminant(easing);
            w.write_f32(*select_distance);
            w.write_bool(ext.enable);
            w.write_bool(ext.allow_click);
            w.write_bool(ext.click_anim_enabled);
            w.write_str_slice(&ext.floor_bindings);
            w.write_f32x2(ext.pull_distance_xz);
            w.write_str_len(&ext.lift_easing_name);
            w.write_str_len(&ext.pull_easing_name);
            w.write_str_len(&ext.push_easing_name);
            w.write_str_len(&ext.relationship_field);
            w.write_str_slice(&ext.relationship_values);
        }
        TwinNodePayload::ExplodeAnimation {
            target_group_id,
            explode_speed,
            gather_speed,
            distance_factor,
            ext,
        } => {
            w.write_str_len(target_group_id);
            w.write_f32(*explode_speed);
            w.write_f32(*gather_speed);
            w.write_f32(*distance_factor);
            w.write_str_slice(&ext.fragment_bindings);
            w.write_str_len(&ext.explode_easing_name);
            w.write_str_len(&ext.gather_easing_name);
        }
        TwinNodePayload::CarouselAnimation {
            target_node_ids,
            interval_sec,
            duration_sec,
            loop_anim,
            playing,
            ext,
        } => {
            w.write_str_slice(target_node_ids);
            w.write_f32(*interval_sec);
            w.write_f32(*duration_sec);
            w.write_bool(*loop_anim);
            w.write_bool(*playing);
            w.write_bool(ext.switch_perspective);
            w.write_opt_str(ext.select_camera_id.as_deref());
            w.write_usize(ext.groups.len());
            for g in &ext.groups {
                w.write_str_slice(&g.target_node_ids);
                w.write_u8(g.perspective_kind);
                w.write_usize(g.perspective_values.len());
                for &v in &g.perspective_values {
                    w.write_f32(v);
                }
            }
        }
        TwinNodePayload::ParticleSystem {
            use_gpu,
            capacity,
            texture_url,
            update_speed,
            gravity,
            blend_mode,
            emitter_shape,
            emit_rate,
            min_power,
            max_power,
            min_size,
            max_size,
            min_life,
            max_life,
            color_start,
            color_end,
            fluid_render,
            ext,
        } => {
            w.write_bool(*use_gpu);
            w.write_u32(*capacity);
            w.write_opt_str(texture_url.as_deref());
            w.write_f32(*update_speed);
            w.write_f32x3(*gravity);
            w.write_discriminant(blend_mode);
            w.write_discriminant(emitter_shape);
            w.write_u32(*emit_rate);
            w.write_f32(*min_power);
            w.write_f32(*max_power);
            w.write_f32(*min_size);
            w.write_f32(*max_size);
            w.write_f32(*min_life);
            w.write_f32(*max_life);
            w.write_str_len(color_start);
            w.write_str_len(color_end);
            w.write_bool(*fluid_render);
            w.write_u8(ext.particle_role);
            w.write_bool(ext.emitting);
            w.write_opt_str(ext.follow_mesh_id.as_deref());
            w.write_u8(ext.emit_mode);
            w.write_u32(ext.manual_emit_count);
            w.write_f32x3(ext.noise_strength);
            w.write_f32x2(ext.min_scale);
            w.write_f32x2(ext.max_scale);
            w.write_f32x2(ext.sprite_cell);
            w.write_f32(ext.cone_angle);
            w.write_f32(ext.cone_radius);
            w.write_f32(ext.cone_radius_range);
            w.write_f32(ext.cone_height_range);
            w.write_bool(ext.emit_from_spawn_point_only);
            w.write_f32(ext.direction_randomizer);
            w.write_u32(ext.pre_warm_cycles);
            w.write_f32(ext.min_initial_rotation);
            w.write_f32(ext.max_initial_rotation);
            w.write_bool(ext.is_billboard_based);
            w.write_str_len(&ext.billboard_mode);
            w.write_str_len(&ext.fluid_color);
            w.write_str_len(&ext.color_dead);
        }
        TwinNodePayload::SpotLight {
            enabled,
            night_only,
            intensity,
            volumetric_god_ray,
            shadow_strength,
            color,
            range_m,
            light_radius,
            cone_radius,
            direction,
        } => {
            w.write_bool(*enabled);
            w.write_bool(*night_only);
            w.write_f32(*intensity);
            w.write_bool(*volumetric_god_ray);
            w.write_f32(*shadow_strength);
            w.write_str_len(color);
            w.write_f32(*range_m);
            w.write_f32(*light_radius);
            w.write_f32(*cone_radius);
            w.write_f32x3(*direction);
        }
        TwinNodePayload::PointLight {
            enabled,
            night_only,
            intensity,
            volumetric_god_ray,
            shadow_strength,
            color,
            range_m,
        } => {
            w.write_bool(*enabled);
            w.write_bool(*night_only);
            w.write_f32(*intensity);
            w.write_bool(*volumetric_god_ray);
            w.write_f32(*shadow_strength);
            w.write_str_len(color);
            w.write_f32(*range_m);
        }
        TwinNodePayload::VolumetricCloud {
            enabled,
            cloud_speed,
            cloud_density,
            cloud_scale,
            cloud_color,
        } => {
            w.write_bool(*enabled);
            w.write_f32(*cloud_speed);
            w.write_f32(*cloud_density);
            w.write_f32(*cloud_scale);
            w.write_str_len(cloud_color);
        }
        TwinNodePayload::Panorama {
            enabled,
            texture_mode,
            media_type,
            preset_id,
            texture_url,
            video_url,
            cube_faces,
            panorama_color,
            skybox_color,
            intensity,
            follow_camera_id,
            allow_pick,
        } => {
            w.write_bool(*enabled);
            w.write_str_len(texture_mode);
            w.write_str_len(media_type);
            w.write_str_len(preset_id);
            w.write_opt_str(texture_url.as_deref());
            w.write_opt_str(video_url.as_deref());
            for face in cube_faces {
                w.write_opt_str(face.as_deref());
            }
            w.write_str_len(panorama_color);
            w.write_str_len(skybox_color);
            w.write_f32(*intensity);
            w.write_opt_str(follow_camera_id.as_deref());
            w.write_bool(*allow_pick);
        }
    }
}

fn hash_twin_node(
    w: &mut DualHashWriter,
    node: &TwinSceneNode,
    include_transform: bool,
    needs_e5_norm: bool,
) {
    hash_twin_node_ex(w, node, include_transform, needs_e5_norm, false);
}

fn hash_twin_node_ex(
    w: &mut DualHashWriter,
    node: &TwinSceneNode,
    include_transform: bool,
    needs_e5_norm: bool,
    skip_pbr_props: bool,
) {
    w.write_str_len(&node.id);
    w.write_str_len(&node.name);
    w.write_opt_str(node.parent_id.as_deref());
    w.write_discriminant(&node.kind);
    w.write_bool(node.visible);
    w.write_bool(node.night_only);
    w.write_bool(node.selectable);
    w.write_bool(node.highlight_on_pick);
    w.write_opt_str(node.highlight_color.as_deref());
    if include_transform {
        w.write_f32x3(node.position);
        w.write_f32x3(node.rotation_deg);
        w.write_f32x3(node.scale);
    } else {
        w.write_f32x3([0.0, 0.0, 0.0]);
        w.write_f32x3([0.0, 0.0, 0.0]);
        w.write_f32x3([1.0, 1.0, 1.0]);
    }
    match &node.independent_origin {
        Some(io) => {
            w.write_u8(1);
            w.write_bool(io.enabled);
            w.write_f64(io.lon);
            w.write_f64(io.lat);
            w.write_f64(io.alt);
        }
        None => w.write_u8(0),
    }
    if skip_pbr_props {
        w.write_opt_str(None);
    } else {
        w.write_opt_str(node.material_id.as_deref());
    }
    w.write_bool(node.cast_shadows);
    w.write_bool(node.receive_shadows);
    w.write_f32(if skip_pbr_props { 1.0 } else { node.opacity });
    w.write_bool(node.collision);
    match &node.popup {
        Some(p) => {
            w.write_u8(1);
            w.write_bool(p.enabled);
            w.write_opt_str(p.panel_uid.as_deref());
            w.write_discriminant(&p.mode);
            w.write_f32x2(p.size);
            w.write_f32x3(p.offset);
            match &p.face_mode {
                Some(fm) => {
                    w.write_u8(1);
                    w.write_discriminant(fm);
                }
                None => w.write_u8(0),
            }
            w.write_discriminant(&p.show_mode);
            w.write_bool(p.sync_hover_click);
        }
        None => w.write_u8(0),
    }
    match &node.distance_check {
        Some(dc) => {
            w.write_u8(1);
            w.write_bool(dc.enabled);
            w.write_f32(dc.near_m);
            w.write_f32(dc.far_m);
            w.write_opt_str(dc.camera_id.as_deref());
        }
        None => w.write_u8(0),
    }
    w.write_bool(node.frustum_check);
    w.write_str_slice(&node.children);
    hash_node_payload(w, node.payload.as_ref(), needs_e5_norm);
    hash_prop_map_filtered_ex(w, &node.extra_props, needs_e5_norm, true, skip_pbr_props);
    match &node.physics {
        Some(ph) => {
            w.write_u8(1);
            w.write_bool(ph.enabled);
            w.write_bool(ph.dynamic);
            w.write_bool(ph.disable_sync);
            w.write_f32(ph.mass);
            w.write_str_len(&ph.shape);
        }
        None => w.write_u8(0),
    }
    match &node.constraint {
        Some(c) => {
            w.write_u8(1);
            w.write_str_len(&c.constraint_type);
            w.write_str_len(&c.body_a_node_id);
            w.write_str_len(&c.body_b_node_id);
            w.write_f32(c.min_angle_deg);
            w.write_f32(c.max_angle_deg);
            w.write_f32(c.distance);
            w.write_bool(c.enabled);
        }
        None => w.write_u8(0),
    }
}

fn hash_board_settings(w: &mut DualHashWriter, s: &BoardSettings) {
    w.write_f32(s.width_px);
    w.write_f32(s.height_px);
    w.write_discriminant(&s.display_mode);
    w.write_discriminant(&s.layout_mode);
    w.write_u8x4(s.fill_color);
    w.write_bool(s.background_enabled);
    match s.background_color {
        Some(c) => {
            w.write_u8(1);
            w.write_u8x4(c);
        }
        None => w.write_u8(0),
    }
    w.write_opt_str(s.background_media_key.as_deref());
    w.write_discriminant(&s.background_fill_mode);
    w.write_f32(s.background_blur_px);
    w.write_bool(s.carousel_enabled);
    w.write_discriminant(&s.carousel_animation);
    w.write_f32(s.carousel_duration_sec);
    w.write_f32(s.carousel_interval_sec);
}

fn hash_node_ext(w: &mut DualHashWriter, ext: &TwinNodeExt) {
    match &ext.node_kind {
        Some(k) => {
            w.write_u8(1);
            w.write_discriminant(k);
        }
        None => w.write_u8(0),
    }
    w.write_opt_str(ext.material_id.as_deref());
    hash_node_payload(w, ext.payload.as_ref(), false);
    hash_prop_map_filtered(w, &ext.extra_props, false, false);
}

fn hash_layer_node(w: &mut DualHashWriter, layer: &LayerNode, include_transform: bool, depth: u8) {
    w.write_str_len(&layer.id);
    w.write_str_len(&layer.name);
    w.write_opt_str(layer.group_id.as_deref());
    w.write_opt_str(layer.parent_id.as_deref());
    w.write_discriminant(&layer.category);
    w.write_opt_str(layer.preset_id.as_deref());
    if include_transform {
        w.write_f32x3(layer.center);
    } else {
        w.write_f32x3([0.0, 0.0, 0.0]);
    }
    w.write_f32x3(layer.size);
    w.write_f32x3(layer.color);
    w.write_bool(layer.hidden);
    w.write_bool(layer.locked);
    w.write_f32(if include_transform {
        layer.style.rotation_deg
    } else {
        0.0
    });
    w.write_f32(layer.style.opacity);
    w.write_f32(layer.style.border_radius);
    w.write_f32(layer.style.border_width);
    match layer.style.border_color {
        Some(c) => {
            w.write_u8(1);
            w.write_u8x4(c);
        }
        None => w.write_u8(0),
    }
    match layer.style.panel_background {
        Some(c) => {
            w.write_u8(1);
            w.write_u8x4(c);
        }
        None => w.write_u8(0),
    }
    w.write_opt_str(layer.style.panel_background_gradient_css.as_deref());
    w.write_f32(layer.style.font_size);
    w.write_discriminant(&layer.style.border_style);
    w.write_opt_str(layer.style.panel_background_media_key.as_deref());
    w.write_discriminant(&layer.style.panel_background_fill_mode);
    w.write_f32(layer.style.panel_background_blur_px);
    w.write_f32(if include_transform {
        layer.style.rotate_x_deg
    } else {
        0.0
    });
    w.write_f32(if include_transform {
        layer.style.rotate_y_deg
    } else {
        0.0
    });
    match layer.style.panel_background_nine_patch {
        Some([top, right, bottom, left]) => {
            w.write_u8(1);
            w.write_f32(top);
            w.write_f32(right);
            w.write_f32(bottom);
            w.write_f32(left);
        }
        None => w.write_u8(0),
    }

    let wc = &layer.widget_config;
    w.write_opt_str(wc.title.as_deref());
    w.write_opt_str(wc.subtitle.as_deref());
    w.write_opt_str(wc.value.as_deref());
    w.write_opt_str(wc.unit.as_deref());
    w.write_opt_str(wc.trend.as_deref());
    w.write_opt_str(wc.content.as_deref());
    w.write_discriminant(&wc.text_align);
    w.write_str_slice(&wc.options);
    w.write_usize(wc.active_option);
    w.write_bool(wc.checked);
    w.write_opt_str(wc.button_text.as_deref());
    w.write_opt_str(wc.time_format.as_deref());
    w.write_bool(wc.animate);
    w.write_str_slice(&wc.text_columns);
    w.write_usize(wc.text_rows.len());
    for row in &wc.text_rows {
        w.write_str_slice(row);
    }
    w.write_usize(wc.text_words.len());
    for word in &wc.text_words {
        w.write_str_len(&word.label);
        w.write_f64(word.weight);
    }
    w.write_bool(wc.text_show_value);
    w.write_bool(wc.mouse_through);
    w.write_bool(wc.should_load);
    w.write_opt_str(wc.cover_media_key.as_deref());
    w.write_opt_str(wc.font_family.as_deref());
    w.write_f32(wc.font_spacing);
    w.write_f32(wc.font_indent);
    w.write_bool(wc.italic);
    w.write_opt_str(wc.text_overflow.as_deref());
    w.write_opt_str(wc.v_align.as_deref());
    w.write_opt_rgba(wc.glow_color);
    w.write_f32(wc.glow_blur);
    w.write_f32(wc.glow_offset_x);
    w.write_f32(wc.glow_offset_y);
    w.write_opt_rgba(wc.shadow_color);
    w.write_f32(wc.shadow_blur);
    w.write_f32(wc.shadow_offset_x);
    w.write_f32(wc.shadow_offset_y);
    w.write_bool(wc.play_animation);
    w.write_opt_str(wc.animation_type.as_deref());
    w.write_f32(wc.animation_duration_sec);
    w.write_f32(wc.animation_delay_sec);
    w.write_bool(wc.animation_loop);
    w.write_f32(wc.line_height);
    w.write_opt_rgba(wc.text_color);
    w.write_opt_rgba(wc.title_color);
    w.write_f32(wc.title_font_size);
    w.write_opt_rgba(wc.unit_color);
    w.write_f32(wc.unit_font_size);
    w.write_opt_str(wc.unit_position.as_deref());
    w.write_bool(wc.number_grouping);
    w.write_i32(wc.number_decimals);
    w.write_opt_str(wc.number_prefix.as_deref());
    w.write_opt_str(wc.number_suffix.as_deref());
    w.write_opt_rgba(wc.trend_up_color);
    w.write_opt_rgba(wc.trend_flat_color);
    w.write_opt_rgba(wc.trend_down_color);
    w.write_opt_str(wc.trend_up_icon.as_deref());
    w.write_opt_str(wc.trend_flat_icon.as_deref());
    w.write_opt_str(wc.trend_down_icon.as_deref());
    w.write_opt_str(wc.table_index_header.as_deref());
    w.write_i32(wc.table_index_start);
    w.write_f32(wc.table_index_width);
    w.write_opt_rgba(wc.table_header_bg);
    w.write_opt_rgba(wc.table_header_color);
    w.write_opt_rgba(wc.table_row_bg);
    w.write_opt_rgba(wc.table_odd_row_bg);
    w.write_opt_rgba(wc.table_row_color);
    w.write_opt_rgba(wc.table_border_color);
    w.write_bool(wc.table_show_grid);
    w.write_bool(wc.table_show_summary);
    w.write_opt_str(wc.table_summary_label.as_deref());
    w.write_bool(wc.table_show_checkbox);
    w.write_opt_str(wc.table_action_label.as_deref());
    w.write_usize(wc.table_page_size);
    w.write_usize(wc.table_current_page);
    w.write_f32(wc.table_active_row as f32);
    w.write_opt_rgba(wc.selection_highlight_color);
    w.write_usize(wc.table_col_aligns.len());
    for a in &wc.table_col_aligns {
        w.write_discriminant(a);
    }
    w.write_usize(wc.report_merges.len());
    for m in &wc.report_merges {
        w.write_usize(m.row);
        w.write_usize(m.col);
        w.write_usize(m.row_span);
        w.write_usize(m.col_span);
    }
    w.write_usize(wc.report_cell_styles.len());
    for s in &wc.report_cell_styles {
        w.write_usize(s.row);
        w.write_usize(s.col);
        w.write_opt_rgba(s.bg);
        w.write_opt_rgba(s.color);
        w.write_bool(s.bold);
        w.write_discriminant(&s.text_align);
    }
    w.write_usize(wc.cloud_colors.len());
    for c in &wc.cloud_colors {
        w.write_opt_rgba(Some(*c));
    }
    w.write_opt_str(wc.cloud_shape.as_deref());
    w.write_f32(wc.cloud_padding);
    w.write_bool(wc.cloud_show_tooltip);
    w.write_opt_str(wc.cloud_angle_mode.as_deref());
    w.write_opt_rgba(wc.flip_card_bg);
    w.write_opt_rgba(wc.flip_card_border);
    w.write_f32(wc.flip_card_radius);
    w.write_f32(wc.flip_card_gap);
    w.write_usize(wc.flip_anim_duration_ms as usize);
    w.write_bool(wc.flip_show_card);
    w.write_bool(layer.has_chart);

    match &layer.twin_scene {
        Some(sub) if depth < 4 => {
            w.write_u8(1);
            w.write_str_len(&sub.id);
            w.write_str_len(&sub.name);
            w.write_discriminant(&sub.view);
            w.write_f32x3(sub.camera.position);
            w.write_f32x3(sub.camera.target);
            hash_board_settings(w, &sub.settings);
            w.write_usize(sub.layers.len());
            for child in &sub.layers {
                hash_layer_node(w, child, true, depth + 1);
            }
            match &sub.twin_scene_doc {
                Some(doc) => {
                    w.write_u8(1);
                    hash_materials_and_origin_header(w, doc);
                    w.write_usize(doc.nodes.len());
                    for n in &doc.nodes {
                        hash_twin_node(w, n, true, false);
                    }
                }
                None => w.write_u8(0),
            }
        }
        Some(_) => w.write_u8(2),
        None => w.write_u8(0),
    }

    match &layer.node_ext {
        Some(ext) => {
            w.write_u8(1);
            hash_node_ext(w, ext);
        }
        None => w.write_u8(0),
    }
}

fn hash_world_origin(w: &mut DualHashWriter, origin: &TwinWorldOriginSettings) {
    w.write_bool(origin.adaptive);
    w.write_f64(origin.lon);
    w.write_f64(origin.lat);
    w.write_f64(origin.alt);
    match origin.active_preset_index {
        Some(idx) => {
            w.write_u8(1);
            w.write_u32(idx);
        }
        None => w.write_u8(0),
    }
    w.write_usize(origin.presets.len());
    for p in &origin.presets {
        w.write_str_len(&p.name);
        w.write_f64(p.lon);
        w.write_f64(p.lat);
        w.write_f64(p.alt);
    }
}

fn hash_material_def(w: &mut DualHashWriter, mat: &TwinMaterialDef) {
    w.write_str_len(&mat.id);
    w.write_str_len(&mat.name);
    w.write_discriminant(&mat.kind);
    match &mat.pbr {
        Some(pbr) => {
            w.write_u8(1);
            w.write_bool(pbr.lit);
            w.write_f32(pbr.ior);
            w.write_bool(pbr.unlit);
            w.write_bool(pbr.disable_lighting);
            w.write_bool(pbr.backface_culling);
            w.write_bool(pbr.two_sided_lighting);
            w.write_bool(pbr.receive_video_fusion);
            w.write_bool(pbr.receive_snow);
            w.write_bool(pbr.receive_water);
            w.write_bool(pbr.receive_ao_region);
            w.write_str_len(&pbr.albedo_color);
            w.write_opt_str(pbr.albedo_texture_url.as_deref());
            w.write_f32x2(pbr.albedo_uv_scale);
            w.write_f32x2(pbr.albedo_uv_offset);
            w.write_u8(pbr.albedo_uv_set);
            w.write_f32(pbr.albedo_strength);
            w.write_bool(pbr.albedo_alpha_channel);
            w.write_f32(pbr.roughness);
            w.write_f32(pbr.metallic);
            w.write_opt_str(pbr.roughness_metallic_texture_url.as_deref());
            w.write_u8(pbr.roughness_metallic_uv_set);
            w.write_opt_str(pbr.normal_texture_url.as_deref());
            w.write_u8(pbr.normal_uv_set);
            w.write_f32(pbr.normal_strength);
            w.write_discriminant(&pbr.normal_space);
            w.write_str_len(&pbr.emissive_color);
            w.write_bool(pbr.emissive_night_only);
            w.write_opt_str(pbr.emissive_texture_url.as_deref());
            w.write_f32(pbr.emissive_intensity);
            w.write_opt_str(pbr.lightmap_texture_url.as_deref());
            w.write_bool(pbr.lightmap_night_only);
            w.write_f32(pbr.alpha);
            w.write_discriminant(&pbr.transparency_mode);
            w.write_discriminant(&pbr.alpha_mode);
            w.write_opt_str(pbr.alpha_texture_url.as_deref());
            w.write_bool(pbr.ssr_enabled);
            w.write_str_len(&pbr.reflectivity_color);
            w.write_f32(pbr.f0_coeff);
            w.write_opt_str(pbr.ao_texture_url.as_deref());
            w.write_opt_str(pbr.sss_color.as_deref());
            w.write_f32(pbr.depth_offset);
            w.write_bool(pbr.depth_write);
            w.write_f32(pbr.alpha_cutoff);
        }
        None => w.write_u8(0),
    }
    match &mat.water {
        Some(water) => {
            w.write_u8(1);
            w.write_bool(water.wireframe);
            w.write_f32(water.foam_width);
            w.write_f32(water.anim_speed);
            w.write_f32x2(water.flow_dir);
            w.write_bool(water.use_flow_map);
            w.write_opt_str(water.flow_map_url.as_deref());
            w.write_f32x2(water.flow_uv_scale);
            w.write_f32x2(water.flow_uv_offset);
            w.write_f32(water.main_dir_ratio);
            w.write_bool(water.adaptive_bloom);
            w.write_f32(water.depth_alpha_factor);
            w.write_str_len(&water.refraction_color);
            w.write_str_len(&water.scatter_color);
            w.write_f32(water.max_transparent_depth);
            w.write_discriminant(&water.waveshape_type);
            w.write_discriminant(&water.water_type);
            w.write_bool(water.use_vertex_displacement);
            w.write_f32(water.crest_foam_strength);
            w.write_f32(water.bankside_foam_strength);
            w.write_f32x3(water.wave_strength);
            w.write_bool(water.foam_enabled);
        }
        None => w.write_u8(0),
    }
    match &mat.ao_region {
        Some(ao) => {
            w.write_u8(1);
            w.write_f32x3(ao.center);
            w.write_f32x3(ao.size);
            w.write_f32(ao.intensity);
            w.write_f32(ao.radius);
        }
        None => w.write_u8(0),
    }
    hash_prop_map_filtered(w, &mat.extra_props, false, false);
}

fn hash_origin_header(w: &mut DualHashWriter, twin_doc: &TwinSceneDocument) {
    hash_world_origin(w, &twin_doc.scene_settings.world_origin);
    w.write_f32(twin_doc.scene_settings.plot_scale);
}

fn hash_materials_and_origin_header(w: &mut DualHashWriter, twin_doc: &TwinSceneDocument) {
    w.write_usize(twin_doc.materials.len());
    for mat in &twin_doc.materials {
        hash_material_def(w, mat);
    }
    hash_origin_header(w, twin_doc);
}

/// Cached per-node visual fingerprints for a synced canvas slot.
#[derive(Clone, Debug, PartialEq, Eq, Default)]
pub struct SlotNodeFingerprintCache {
    pub layers_header_fp: (u64, u64),
    pub doc_header_fp: (u64, u64),
    pub origin_header_fp: (u64, u64),
    pub ordered_material_ids: Vec<String>,
    pub material_fps: HashMap<String, (u64, u64)>,
    pub ordered_node_ids: Vec<String>,
    pub node_visual_fps: HashMap<String, (u64, u64)>,
    pub node_pbr_geom_fps: HashMap<String, (u64, u64)>,
    pub node_parent_ids: HashMap<String, Option<String>>,
}

fn collect_paired_layer_ids(twin_doc: Option<&TwinSceneDocument>) -> HashSet<&str> {
    twin_doc
        .map(|doc| {
            doc.nodes
                .iter()
                .filter_map(|n| match n.extra_props.get("sourceLayerId") {
                    Some(TwinPropValue::Str(sid)) if !sid.is_empty() => Some(sid.as_str()),
                    _ => None,
                })
                .collect()
        })
        .unwrap_or_default()
}

#[inline]
fn should_spawn_legacy_board_layer(
    layer: &LayerNode,
    paired_layer_ids: &HashSet<&str>,
    light3d_active: bool,
) -> bool {
    if layer.hidden || paired_layer_ids.contains(layer.id.as_str()) {
        return false;
    }
    if light3d_active {
        return layer
            .preset_id
            .as_deref()
            .is_some_and(|p| p.contains("marker") || p.contains("plot"));
    }
    true
}

fn compute_effective_scene_fingerprints_and_cache(
    board_3d: &BoardLayerStack,
) -> ((u64, u64), (u64, u64), SlotNodeFingerprintCache) {
    let mut w = DualHashWriter::new();
    let mut ws = DualHashWriter::new();
    let mut w_layers_hdr = DualHashWriter::new();
    let mut w_doc_hdr = DualHashWriter::new();
    let mut w_origin_hdr = DualHashWriter::new();

    let paired_layer_ids = collect_paired_layer_ids(board_3d.twin_scene_doc.as_ref());

    let mut decal_targets: HashSet<&str> = HashSet::new();
    let mut clip_targets: HashSet<&str> = HashSet::new();
    if let Some(twin_doc) = board_3d.twin_scene_doc.as_ref() {
        for n in &twin_doc.nodes {
            for key in ["targetMeshId", "decalTargetId"] {
                if let Some(TwinPropValue::Str(tid)) = n.extra_props.get(key) {
                    let t = tid.trim();
                    if !t.is_empty() {
                        decal_targets.insert(t);
                    }
                }
            }
            if let Some(TwinNodePayload::Primitive {
                clipping_target_id: Some(cid),
                ..
            }) = &n.payload
            {
                let t = cid.trim();
                if !t.is_empty() {
                    clip_targets.insert(t);
                }
            }
            for key in ["clippingTargetId", "clipping_target_id", "affect-targets"] {
                if let Some(TwinPropValue::Str(cid)) = n.extra_props.get(key) {
                    let t = cid.trim();
                    if !t.is_empty() {
                        clip_targets.insert(t);
                    }
                }
            }
        }
    }

    for layer in &board_3d.layers {
        if !should_spawn_legacy_board_layer(layer, &paired_layer_ids, false) {
            continue;
        }
        hash_layer_node(&mut w_layers_hdr, layer, true, 0);
        hash_layer_node(&mut w, layer, true, 0);
        let preset = layer.preset_id.as_deref().unwrap_or("");
        let is_ground_slab = preset == "3d-ground"
            || (layer.size[1] <= 0.6
                && layer.center[1] <= 0.15
                && layer.size[0] >= 4.0
                && layer.size[2] >= 4.0);
        let explicit_cast_shadows = layer.node_ext.as_ref().and_then(|ext| {
            ext.extra_props.get("castShadows").and_then(|v| match v {
                TwinPropValue::Bool(b) => Some(*b),
                TwinPropValue::Str(s) => Some(s == "true" || s == "1"),
                TwinPropValue::Int(i) => Some(*i != 0),
                _ => None,
            })
        });
        let suppress_shadows = explicit_cast_shadows == Some(false)
            || (is_ground_slab
                && ((explicit_cast_shadows.is_none() && layer.center[1].abs() <= 0.5)
                    || (explicit_cast_shadows == Some(true) && layer.center[1].abs() <= 1e-4)));
        hash_layer_node(&mut ws, layer, false, 0);
        ws.write_bool(suppress_shadows);
    }

    let mut ordered_material_ids = Vec::new();
    let mut material_fps = HashMap::new();
    let mut ordered_node_ids = Vec::new();
    let mut node_visual_fps = HashMap::new();
    let mut node_pbr_geom_fps = HashMap::new();
    let mut node_parent_ids = HashMap::new();

    if let Some(twin_doc) = board_3d.twin_scene_doc.as_ref() {
        hash_origin_header(&mut w_origin_hdr, twin_doc);
        hash_materials_and_origin_header(&mut w_doc_hdr, twin_doc);
        hash_materials_and_origin_header(&mut w, twin_doc);
        hash_materials_and_origin_header(&mut ws, twin_doc);

        ordered_material_ids.reserve(twin_doc.materials.len());
        material_fps.reserve(twin_doc.materials.len());
        for mat in &twin_doc.materials {
            let mut mw = DualHashWriter::new();
            hash_material_def(&mut mw, mat);
            ordered_material_ids.push(mat.id.clone());
            if !mat.id.is_empty() {
                material_fps.insert(mat.id.clone(), mw.finish());
            }
        }

        ordered_node_ids.reserve(twin_doc.nodes.len());
        node_visual_fps.reserve(twin_doc.nodes.len());
        node_pbr_geom_fps.reserve(twin_doc.nodes.len());
        node_parent_ids.reserve(twin_doc.nodes.len());

        for node in &twin_doc.nodes {
            let is_hidden_meta = node.id == "__scene_meta__"
                || node.id == "__sky_meta__"
                || node.id.starts_with("__cam_meta_");
            if is_hidden_meta {
                let mut nw = DualHashWriter::new();
                nw.write_bytes(node.id.as_bytes());
                let node_v_fp = nw.finish();
                w.write_u64(node_v_fp.0);
                w.write_u64(node_v_fp.1);
                ws.write_u64(node_v_fp.0);
                ws.write_u64(node_v_fp.1);
                ordered_node_ids.push(node.id.clone());
                if !node.id.is_empty() {
                    node_visual_fps.insert(node.id.clone(), node_v_fp);
                    node_pbr_geom_fps.insert(node.id.clone(), node_v_fp);
                    node_parent_ids.insert(node.id.clone(), None);
                }
                continue;
            }

            let needs_e5_norm = node.kind == TwinNodeKind::Primitive
                && resolve_valid_primitive_clipping_target(node, &twin_doc.nodes).is_none()
                && (matches!(
                    &node.payload,
                    Some(TwinNodePayload::Primitive {
                        clipping_target_id: Some(_),
                        ..
                    })
                ) || node
                    .extra_props
                    .keys()
                    .any(|k| is_e5_clip_prop_key(k.as_str())));

            let mut nw = DualHashWriter::new();
            hash_twin_node(&mut nw, node, true, needs_e5_norm);
            let node_v_fp = nw.finish();

            let mut pgw = DualHashWriter::new();
            hash_twin_node_ex(&mut pgw, node, true, needs_e5_norm, true);
            let node_pg_fp = pgw.finish();

            w.write_u64(node_v_fp.0);
            w.write_u64(node_v_fp.1);

            ordered_node_ids.push(node.id.clone());
            if !node.id.is_empty() {
                node_visual_fps.insert(node.id.clone(), node_v_fp);
                node_pbr_geom_fps.insert(node.id.clone(), node_pg_fp);
                let norm_parent = node
                    .parent_id
                    .as_deref()
                    .map(str::trim)
                    .filter(|p| !p.is_empty() && *p != node.id.as_str())
                    .map(str::to_owned);
                node_parent_ids.insert(node.id.clone(), norm_parent);
            }

            if node_supports_inplace_transform_with_e5(
                node,
                needs_e5_norm,
                &decal_targets,
                &clip_targets,
            ) {
                let neg_det = (node.scale[0] * node.scale[1] * node.scale[2]) < 0.0;
                let suppress_shadow = should_suppress_shadow_casting(node);
                let is_ground_plane = matches!(
                    &node.payload,
                    Some(TwinNodePayload::Primitive {
                        shape: TwinPrimitiveShape::Plane,
                        ..
                    })
                ) && node.position[1] <= 0.5;
                hash_twin_node(&mut ws, node, false, needs_e5_norm);
                ws.write_bool(neg_det);
                ws.write_bool(suppress_shadow);
                ws.write_bool(is_ground_plane);
            } else {
                ws.write_u64(node_v_fp.0);
                ws.write_u64(node_v_fp.1);
            }
        }
    }

    let cache = SlotNodeFingerprintCache {
        layers_header_fp: w_layers_hdr.finish(),
        doc_header_fp: w_doc_hdr.finish(),
        origin_header_fp: w_origin_hdr.finish(),
        ordered_material_ids,
        material_fps,
        ordered_node_ids,
        node_visual_fps,
        node_pbr_geom_fps,
        node_parent_ids,
    };
    (w.finish(), ws.finish(), cache)
}

#[cfg(test)]
fn compute_effective_scene_fingerprints(board_3d: &BoardLayerStack) -> ((u64, u64), (u64, u64)) {
    let (scene_fp, structure_fp, _) = compute_effective_scene_fingerprints_and_cache(board_3d);
    (scene_fp, structure_fp)
}

fn push_non_empty_url<'a>(urls: &mut std::collections::BTreeSet<&'a str>, url: Option<&'a str>) {
    if let Some(trimmed) = url.map(str::trim).filter(|u| !u.is_empty()) {
        urls.insert(trimmed);
    }
}

fn collect_extra_prop_texture_urls<'a>(
    extra_props: &'a std::collections::BTreeMap<String, TwinPropValue>,
    urls: &mut std::collections::BTreeSet<&'a str>,
) {
    for key in [
        "albedoTextureUrl",
        "albedo_texture_url",
        "albedo-texture",
        "roughnessMetallicTextureUrl",
        "roughness_metallic_texture_url",
        "normalTextureUrl",
        "normal_texture_url",
        "bump-texture",
        "emissiveTextureUrl",
        "emissive_texture_url",
        "lightmapTextureUrl",
        "lightmap_texture_url",
        "alphaTextureUrl",
        "alpha_texture_url",
        "aoTextureUrl",
        "ao_texture_url",
        "flowMapUrl",
        "flow_map_url",
        "modelUrl",
        "model_url",
        "gltfUrl",
        "model",
        "matricesJsonUrl",
        "thinInstance-matrices-json",
        "matricesUrl",
        "imageAddress",
        "image-address",
        "url",
        "baseMapUrl",
        "demTextureUrl",
        "dem_texture_url",
        "heightmapUrl",
        "heightmap_url",
        "terrain-json-path",
        "terrainJsonPath",
        "mark-texture",
        "markTexture",
    ] {
        if let Some(TwinPropValue::Str(url)) = extra_props.get(key) {
            push_non_empty_url(urls, Some(url.as_str()));
        }
    }
}

fn collect_node_payload_asset_urls<'a>(
    payload: Option<&'a TwinNodePayload>,
    urls: &mut std::collections::BTreeSet<&'a str>,
) {
    match payload {
        Some(TwinNodePayload::GltfModel { model_url, .. }) => {
            push_non_empty_url(urls, Some(model_url.as_str()));
        }
        Some(TwinNodePayload::InstancedMesh {
            source_model_url, ..
        }) => {
            push_non_empty_url(urls, Some(source_model_url.as_str()));
        }
        Some(TwinNodePayload::GisImagery { url_template, .. }) => {
            push_non_empty_url(urls, url_template.as_deref());
        }
        Some(TwinNodePayload::GisTerrain { url, .. }) => {
            push_non_empty_url(urls, url.as_deref());
        }
        Some(TwinNodePayload::Terrain { heightmap_url, .. }) => {
            push_non_empty_url(urls, heightmap_url.as_deref());
        }
        Some(TwinNodePayload::GisVector { url, .. }) => {
            push_non_empty_url(urls, Some(url.as_str()));
        }
        Some(TwinNodePayload::VegetationBrush { instances, .. }) => {
            for inst in instances {
                push_non_empty_url(urls, Some(inst.model_url.as_str()));
            }
        }
        _ => {}
    }
}

fn compute_material_asset_fingerprint(
    board_3d: &BoardLayerStack,
    binary_hub: Option<&BinaryAssetHub>,
    is_night: bool,
) -> (u64, u64) {
    use std::collections::BTreeSet;

    let Some(hub) = binary_hub else {
        return (0, 0);
    };

    let paired_layer_ids = collect_paired_layer_ids(board_3d.twin_scene_doc.as_ref());

    let mut active_material_ids: HashSet<&str> = HashSet::new();
    let mut active_urls: BTreeSet<&str> = BTreeSet::new();

    for layer in &board_3d.layers {
        if !should_spawn_legacy_board_layer(layer, &paired_layer_ids, false) {
            continue;
        }
        if let Some(ext) = layer.node_ext.as_deref() {
            if let Some(mid) = ext
                .material_id
                .as_deref()
                .map(str::trim)
                .filter(|s| !s.is_empty())
            {
                active_material_ids.insert(mid);
            }
            collect_extra_prop_texture_urls(&ext.extra_props, &mut active_urls);
        }
    }

    if let Some(twin_doc) = board_3d.twin_scene_doc.as_ref() {
        for node in &twin_doc.nodes {
            if !node.visible
                || node.id.starts_with("__cam_meta_")
                || node.id == "__scene_meta__"
                || node.id == "__sky_meta__"
                || is_node_night_hidden(node, is_night)
            {
                continue;
            }
            if let Some(mid) = node
                .material_id
                .as_deref()
                .map(str::trim)
                .filter(|s| !s.is_empty())
            {
                active_material_ids.insert(mid);
            }
            if let Some(TwinPropValue::StrList(bound_ids)) =
                node.extra_props.get("boundMaterialIds")
            {
                for raw_id in bound_ids {
                    let trimmed = raw_id.trim();
                    if !trimmed.is_empty() {
                        active_material_ids.insert(trimmed);
                    }
                }
            }
            collect_extra_prop_texture_urls(&node.extra_props, &mut active_urls);
            collect_node_payload_asset_urls(node.payload.as_ref(), &mut active_urls);
        }

        for mat in &twin_doc.materials {
            if !active_material_ids.contains(mat.id.trim()) {
                continue;
            }
            if let Some(pbr) = mat.pbr.as_ref() {
                push_non_empty_url(&mut active_urls, pbr.albedo_texture_url.as_deref());
                push_non_empty_url(
                    &mut active_urls,
                    pbr.roughness_metallic_texture_url.as_deref(),
                );
                push_non_empty_url(&mut active_urls, pbr.normal_texture_url.as_deref());
                push_non_empty_url(&mut active_urls, pbr.emissive_texture_url.as_deref());
                push_non_empty_url(&mut active_urls, pbr.lightmap_texture_url.as_deref());
                push_non_empty_url(&mut active_urls, pbr.alpha_texture_url.as_deref());
                push_non_empty_url(&mut active_urls, pbr.ao_texture_url.as_deref());
            }
            if let Some(water) = mat.water.as_ref()
                && water.use_flow_map
            {
                push_non_empty_url(&mut active_urls, water.flow_map_url.as_deref());
            }
        }
    }

    if active_urls.is_empty() {
        return (0, 0);
    }

    let mut w = DualHashWriter::new();
    for url in active_urls {
        let is_streaming_video = matches!(
            crate::asset_hub::extract_clean_extension(url).as_deref(),
            Some("webm" | "mp4" | "mov" | "m4v" | "m3u8")
        );
        let raw_rgba_rev = hub
            .resolve_rgba_with_revision(url)
            .map_or(0_u64, |(_, rev)| rev);
        let rgba_rev = if is_streaming_video {
            u64::from(raw_rgba_rev > 0)
        } else {
            raw_rgba_rev
        };
        let mem_loaded = u8::from(
            hub.resolve_image(url, false).is_some() || hub.resolve_image(url, true).is_some(),
        );
        let gltf_loaded = u8::from(hub.resolve_gltf(url).is_some());
        let json_len = hub.get_json_blob(url).map_or(0_usize, <[u8]>::len);
        let geom_len = hub.geometry_blob_len(url).unwrap_or(0_usize);
        w.write_str_len(url);
        w.write_u64(rgba_rev);
        w.write_u8(mem_loaded);
        w.write_u8(gltf_loaded);
        w.write_usize(json_len);
        w.write_usize(geom_len);
    }
    w.finish()
}

/// Outcome returned by a 3D subsystem plugin's `spawn_node` hook.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum NodeSpawnOutcome {
    /// Subsystem handled spawning/registering this node; coordinator skips placeholder fallback.
    Handled,
    /// Subsystem deferred or did not handle this node; coordinator spawns M2 fallback proxy.
    FallbackProxy,
}

/// Shared mutable context passed from [`sync_slot_3d_with_context`] to subsystem `spawn_node` hooks.
pub struct NodeSpawnContext<'w, 's, 'a> {
    /// Canvas slot index (`0..31`).
    pub slot: usize,
    /// Render layer isolating this slot's 3D entities.
    pub render_layer: RenderLayers,
    /// Scene node currently being spawned.
    pub node: &'a TwinSceneNode,
    /// Parent [`TwinSceneDocument`] for origin/camera/settings lookup.
    pub twin_doc: &'a TwinSceneDocument,
    /// Material definitions indexed by ID.
    pub material_map: &'a HashMap<&'a str, &'a TwinMaterialDef>,
    /// Resolved parent Bevy entity (`ChildOf`), if `node.parent_id` exists in this slot.
    pub parent_entity: Option<Entity>,
    /// Resolved local [`Transform`] (relative to `parent_entity`, or ENU world transform for roots).
    pub local_transform: Transform,
    /// Resolved world [`Transform`] accumulated through ancestors.
    pub world_transform: Transform,
    /// True when `SceneRuntimeClock` is in night phase.
    pub is_night: bool,
    /// Effective plotting scale multiplier from `scene_settings`.
    pub plot_scale: f32,
    /// Active weather surface wetness/snow modifiers.
    pub weather_mods: SlotSurfaceModifiers,
    /// True when this node is selected.
    pub selected: bool,
    /// True when this node is hovered.
    pub hovered: bool,
    /// Bevy command buffer.
    pub commands: &'a mut Commands<'w, 's>,
    /// Mesh asset storage.
    pub meshes: &'a mut Assets<Mesh>,
    /// Standard material asset storage.
    pub materials: &'a mut Assets<StandardMaterial>,
    /// Optional binary asset hub for `mem://` GLTF/images/blobs.
    pub binary_hub: Option<&'a BinaryAssetHub>,
    /// Per-slot node entity/bounds registry.
    pub visual_registry: &'a mut NodeVisualRegistry,
    /// Optional F14 diagnostic collector (`E6`).
    pub fx_diagnostics: Option<&'a mut crate::fx::FxDiagnostics>,
}

/// Grouped inputs for [`sync_slot_3d_with_context`] to keep the coordinator API ergonomic.
pub struct Scene3dSyncContext<'w, 's, 'qw, 'qs, 'q, 'a> {
    /// Canvas slot index (`0..31`).
    pub slot: usize,
    /// Immutable surface state for the slot.
    pub state: &'a TwinSurfaceState,
    /// Logical window size in CSS/logical pixels.
    pub window_logical_size: Vec2,
    /// Physical window size in device pixels.
    pub window_phys_size: UVec2,
    /// Window DPI scale factor.
    pub scale_factor: f32,
    /// Day/night clock resource.
    pub clock: &'a SceneRuntimeClock,
    /// Light-3D fallback evaluator resource.
    pub light3d: &'a Light3dRuntimeState,
    /// Active weather surface wetness/snow modifiers.
    pub weather_mods: SlotSurfaceModifiers,
    /// Slot revision cache.
    pub revisions: &'a mut SyncedRevisions,
    /// Bevy command buffer.
    pub commands: &'a mut Commands<'w, 's>,
    /// Mesh asset storage.
    pub meshes: &'a mut Assets<Mesh>,
    /// Standard material asset storage.
    pub materials: &'a mut Assets<StandardMaterial>,
    /// Localized cloud shader materials.
    pub local_cloud_materials: &'a mut Assets<LocalizedCloudMaterial>,
    /// Query over existing spawned 3D entities.
    pub existing: &'a Query<'qw, 'qs, (Entity, &'q TwinSceneEntity)>,
    /// Optional in-memory binary asset hub.
    pub binary_hub: Option<&'a BinaryAssetHub>,
    /// Optional per-slot node visual registry.
    pub visual_registry: Option<&'a mut NodeVisualRegistry>,
    /// Optional F14 diagnostic collector (`E6`).
    pub fx_diagnostics: Option<&'a mut crate::fx::FxDiagnostics>,
    /// Slot 3D camera transform.
    pub cam_transform: &'a mut Transform,
    /// Slot 3D camera component.
    pub cam_component: &'a mut Camera,
}

type Active3dTarget<'a> = (
    Option<String>,
    &'a BoardLayerStack,
    Option<Viewport>,
    bool,
    &'a [String],
    Option<String>,
);

/// Per-slot runtime state for O(K) live node patches and automatic static primitive/marker chunks.
#[derive(Default)]
pub(crate) struct SlotLiveSyncState {
    pub(crate) last_applied_patch_seq: u64,
    pub(crate) fp_stale_from_live_patch: bool,
    pub(crate) vis_patched_node_ids: HashSet<String>,
    pub(crate) static_batches: crate::models::static_batch::SlotStaticBatchState,
    pub(crate) marker_batches: crate::plotting::markers::SlotMarkerBatchState,
    pub(crate) node_index_cache: Option<(usize, usize, HashMap<String, usize>)>,
}

/// Tracks the last synced revision per canvas slot so 3D entities stay in sync cleanly
/// and caches per-node transforms and visual fingerprints for zero-despawn incremental updates.
#[derive(Default)]
pub struct SyncedRevisions(
    pub HashMap<usize, SlotRevisionKey>,
    pub HashMap<usize, HashMap<String, (Transform, Transform)>>,
    pub HashMap<usize, SlotNodeFingerprintCache>,
    pub(crate) HashMap<usize, SlotLiveSyncState>,
);

impl SyncedRevisions {
    /// Removes all cached revision, transform, and node-fingerprint state for `slot`.
    pub fn remove_slot(&mut self, slot: usize) {
        self.0.remove(&slot);
        self.1.remove(&slot);
        self.2.remove(&slot);
        self.3.remove(&slot);
    }
}

fn compute_node_local_and_world_transform(
    node: &TwinSceneNode,
    parent_world: Option<Transform>,
    world_origin: &TwinWorldOriginSettings,
) -> (Transform, Transform) {
    let rot = Quat::from_euler(
        EulerRot::YXZ,
        node.rotation_deg[1].to_radians(),
        node.rotation_deg[0].to_radians(),
        node.rotation_deg[2].to_radians(),
    );
    let uses_independent_origin = node
        .independent_origin
        .as_ref()
        .is_some_and(|origin| origin.enabled);
    let uses_enu_root = uses_independent_origin || is_origin_compared_node(node);

    let local_pos = if parent_world.is_some() && !uses_enu_root {
        Vec3::from_array(node.position)
    } else {
        resolve_node_enu_position(node, world_origin)
    };
    let local_scale = match node.kind {
        TwinNodeKind::TransformGroup | TwinNodeKind::GltfModel | TwinNodeKind::Primitive => {
            crate::models::sanitized_node_scale(node.scale)
        }
        TwinNodeKind::Terrain => Vec3::new(
            if node.scale[0].is_finite() && node.scale[0].abs() > 1e-4 {
                node.scale[0]
            } else {
                1.0
            },
            if node.scale[1].is_finite() && node.scale[1].abs() > 1e-4 {
                node.scale[1]
            } else {
                1.0
            },
            if node.scale[2].is_finite() && node.scale[2].abs() > 1e-4 {
                node.scale[2]
            } else {
                1.0
            },
        ),
        _ => Vec3::ONE,
    };
    let mut local_transform = Transform::from_translation(local_pos)
        .with_rotation(rot)
        .with_scale(local_scale);
    let world_transform = match parent_world {
        Some(pw) if !uses_independent_origin => pw * local_transform,
        _ => local_transform,
    };
    if node.kind == TwinNodeKind::SpotLight
        && let Some(TwinNodePayload::SpotLight { direction, .. }) = &node.payload
    {
        let sync_rotation = node
            .extra_props
            .get("sync-rotation")
            .or_else(|| node.extra_props.get("syncRotation"))
            .is_none_or(|v| match v {
                TwinPropValue::Bool(b) => *b,
                TwinPropValue::Int(i) => *i != 0,
                TwinPropValue::Str(s) => s != "false" && s != "0",
                _ => true,
            });
        if sync_rotation {
            local_transform.rotation *= Quat::from_rotation_x(-std::f32::consts::FRAC_PI_2);
        } else {
            let dir = if direction.iter().all(|v| v.is_finite()) {
                Vec3::from_array(*direction).normalize_or(Vec3::NEG_Y)
            } else {
                Vec3::NEG_Y
            };
            let up = if dir.dot(Vec3::Y).abs() > 0.999 {
                Vec3::Z
            } else {
                Vec3::Y
            };
            local_transform.rotation = Transform::from_translation(Vec3::ZERO)
                .looking_to(dir, up)
                .rotation;
        }
    }
    (local_transform, world_transform)
}

fn compute_slot_root_transforms(
    board_3d: &BoardLayerStack,
    is_night: bool,
    light3d_active: bool,
) -> HashMap<String, (Transform, Transform)> {
    let mut out = HashMap::new();
    let paired_layer_ids = collect_paired_layer_ids(board_3d.twin_scene_doc.as_ref());

    for layer in &board_3d.layers {
        if !should_spawn_legacy_board_layer(layer, &paired_layer_ids, light3d_active) {
            continue;
        }
        let rotation = Quat::from_euler(
            EulerRot::YXZ,
            -layer.style.rotation_deg.to_radians(),
            layer.style.rotate_x_deg.to_radians(),
            layer.style.rotate_y_deg.to_radians(),
        );
        let tf =
            Transform::from_translation(Vec3::from_array(layer.center)).with_rotation(rotation);
        out.insert(layer.id.clone(), (tf, tf));
    }

    if let Some(twin_doc) = board_3d.twin_scene_doc.as_ref() {
        // DEF-TWIN-02: never cull 3D nodes when the scene has no valid pre-rendered Light-3D snapshot.
        let effective_light3d =
            light3d_active && twin_doc_has_valid_light3d_snapshot(twin_doc, None);
        let mut world_transforms: HashMap<&str, Transform> =
            HashMap::with_capacity(twin_doc.nodes.len());
        let mut suppressed_ids: HashSet<&str> = HashSet::new();
        let topo_indices = topological_node_indices(&twin_doc.nodes);

        for &idx in &topo_indices {
            let node = &twin_doc.nodes[idx];
            let parent_id = node
                .parent_id
                .as_deref()
                .map(str::trim)
                .filter(|p| !p.is_empty() && *p != node.id.as_str());
            if parent_id.is_some_and(|pid| suppressed_ids.contains(pid)) {
                if !node.id.is_empty() {
                    suppressed_ids.insert(node.id.as_str());
                }
                continue;
            }
            if !node.visible || out.contains_key(node.id.as_str()) {
                if !node.visible && !node.id.is_empty() {
                    suppressed_ids.insert(node.id.as_str());
                }
                continue;
            }
            if node.id.starts_with("__cam_meta_")
                || node.id == "__scene_meta__"
                || node.id == "__sky_meta__"
                || matches!(
                    node.extra_props.get("kitPieceType"),
                    Some(TwinPropValue::Str(s)) if s.eq_ignore_ascii_case("walk-patrol")
                )
            {
                continue;
            }
            if is_node_night_hidden(node, is_night)
                || !matches_city_origin(node, &twin_doc.scene_settings.world_origin)
            {
                if !node.id.is_empty() {
                    suppressed_ids.insert(node.id.as_str());
                }
                continue;
            }
            if should_cull_node_for_light3d(effective_light3d, node.kind)
                && !legacy_prefab_preset(node)
                    .is_some_and(|preset| preset.contains("marker") || preset.contains("plot"))
            {
                continue;
            }

            let parent_world = parent_id.and_then(|pid| world_transforms.get(pid).copied());
            let (local_transform, world_transform) = compute_node_local_and_world_transform(
                node,
                parent_world,
                &twin_doc.scene_settings.world_origin,
            );
            if !node.id.is_empty() {
                world_transforms.insert(node.id.as_str(), world_transform);
                out.insert(node.id.clone(), (local_transform, world_transform));
            }
        }
    }

    out
}

fn transforms_differ(a: Transform, b: Transform) -> bool {
    a.translation.distance_squared(b.translation) > 1e-10
        || a.rotation.dot(b.rotation).abs() < 0.999_999_5
        || a.scale.distance_squared(b.scale) > 1e-10
}

/// Constructs a camera [`Transform`] from `pos` looking at `target`, guarding against
/// zero-distance and collinear vertical (`±Y`) view directions.
#[must_use]
pub fn look_at_stable(pos: Vec3, target: Vec3) -> Transform {
    let diff = target - pos;
    if !diff.is_finite() || diff.length_squared() < 1e-8 {
        return Transform::from_translation(if pos.is_finite() { pos } else { Vec3::ZERO });
    }
    let dir = diff.normalize();
    // Keep `Vec3::Y` across the entire `clamp_arc_rotate` pitch range (`[0.5°, 179.5°]`,
    // `cos(0.5°) ≈ 0.999962`) so pitching near top-down preserves yaw smoothly instead of
    // snapping discontinuously to world `-Z` at `acos(0.999) ≈ 2.56°`.
    let up = if dir.dot(Vec3::Y).abs() > 0.999_995 {
        if dir.y < 0.0 { Vec3::NEG_Z } else { Vec3::Z }
    } else {
        Vec3::Y
    };
    Transform::from_translation(pos).looking_at(target, up)
}

/// Computes a parent-before-child topological traversal order over `nodes`.
///
/// Preserves original slice ordering for siblings and safely breaks missing, self-referential,
/// or cyclic `parent_id` links without dropping nodes or looping infinitely.
#[must_use]
pub fn topological_node_indices(nodes: &[TwinSceneNode]) -> Vec<usize> {
    let mut id_to_idx: HashMap<&str, usize> = HashMap::with_capacity(nodes.len());
    for (idx, node) in nodes.iter().enumerate() {
        if !node.id.is_empty() {
            id_to_idx.entry(node.id.as_str()).or_insert(idx);
        }
    }

    let mut visited = vec![false; nodes.len()];
    let mut order = Vec::with_capacity(nodes.len());

    while order.len() < nodes.len() {
        let mut progressed = false;
        for (idx, node) in nodes.iter().enumerate() {
            if visited[idx] {
                continue;
            }
            let parent_idx = node
                .parent_id
                .as_deref()
                .and_then(|pid| id_to_idx.get(pid).copied())
                .filter(|&p| p != idx);
            if parent_idx.is_none_or(|p| visited[p]) {
                visited[idx] = true;
                order.push(idx);
                progressed = true;
            }
        }
        if !progressed {
            if let Some(cycle_idx) = visited.iter().position(|&v| !v) {
                visited[cycle_idx] = true;
                order.push(cycle_idx);
            } else {
                break;
            }
        }
    }

    order
}

/// Returns the default base [`Color`] for a [`TwinSceneNode`] when no albedo hex is configured.
#[must_use]
pub fn default_node_base_color(node: &TwinSceneNode) -> Color {
    match node.kind {
        TwinNodeKind::Water | TwinNodeKind::ShallowWater => Color::srgba(0.12, 0.56, 0.85, 0.78),
        TwinNodeKind::VolumetricCloud => Color::srgba(0.82, 0.90, 1.0, 0.52),
        TwinNodeKind::GisImagery | TwinNodeKind::GisTerrain | TwinNodeKind::Terrain => {
            Color::srgb(0.22, 0.45, 0.36)
        }
        TwinNodeKind::Pipeline | TwinNodeKind::Flyline | TwinNodeKind::Streamer => {
            Color::srgb(0.18, 0.78, 0.96)
        }
        _ => Color::srgba(0.34, 0.64, 0.92, node.opacity.clamp(0.1, 1.0)),
    }
}

/// Merges runtime interaction action selection/highlight state (`select-node` / `highlight-node`)
/// from `twin_doc` nodes into the slot selection list when running in Preview or Published mode.
#[must_use]
fn merge_runtime_action_selection(
    base_ids: Vec<String>,
    twin_doc: Option<&TwinSceneDocument>,
    is_editor: bool,
) -> Vec<String> {
    if is_editor {
        return base_ids;
    }
    let Some(doc) = twin_doc else {
        return base_ids;
    };
    let mut ids = base_ids;
    for node in &doc.nodes {
        if node.id.is_empty() || !node.visible {
            continue;
        }
        let prop_selected = matches!(
            node.extra_props.get("selected"),
            Some(TwinPropValue::Bool(true))
        );
        let prop_highlighted = matches!(
            node.extra_props.get("highlighted"),
            Some(TwinPropValue::Bool(true))
        );
        if (prop_selected || prop_highlighted) && !ids.iter().any(|id| id == &node.id) {
            ids.push(node.id.clone());
        }
    }
    ids
}

/// Synchronizes Bevy 3D scene hierarchies, subsystem plugins, [`NodeVisualRegistry`], grid, and camera.
pub fn sync_slot_3d_with_context(ctx: Scene3dSyncContext<'_, '_, '_, '_, '_, '_>) {
    let Scene3dSyncContext {
        slot,
        state,
        window_logical_size,
        window_phys_size,
        scale_factor,
        clock,
        light3d,
        weather_mods,
        revisions,
        commands,
        meshes,
        materials,
        local_cloud_materials,
        existing,
        binary_hub,
        visual_registry,
        mut fx_diagnostics,
        cam_transform,
        cam_component,
    } = ctx;

    let embedded = if state.doc.active_board.view == SceneView::Board {
        let vp_w = window_logical_size.x.max(1.0);
        let vp_h = window_logical_size.y.max(1.0);
        let settings = &state.doc.active_board.settings;
        let transform = compute_artboard_viewport(
            [vp_w, vp_h],
            [settings.width_px, settings.height_px],
            state.doc.mode,
            settings.display_mode,
            state.doc.zoom,
            state.doc.pan_offset,
        );
        find_embedded_twin(
            &state.doc,
            Rect::from_min_size(Pos2::ZERO, vec2(vp_w, vp_h)),
            transform,
        )
        .and_then(|(layer, twin, hole)| {
            let max_w = window_phys_size.x as f32;
            let max_h = window_phys_size.y as f32;
            let x0 = (hole.left() * scale_factor).floor().clamp(0.0, max_w) as u32;
            let y0 = (hole.top() * scale_factor).floor().clamp(0.0, max_h) as u32;
            let x1 = (hole.right() * scale_factor).ceil().clamp(0.0, max_w) as u32;
            let y1 = (hole.bottom() * scale_factor).ceil().clamp(0.0, max_h) as u32;
            let pw = x1.saturating_sub(x0);
            let ph = y1.saturating_sub(y0);
            if pw >= 2 && ph >= 2 {
                Some((
                    layer.id.clone(),
                    twin,
                    Viewport {
                        physical_position: UVec2::new(x0, y0),
                        physical_size: UVec2::new(pw, ph),
                        depth: 0.0..1.0,
                    },
                ))
            } else {
                None
            }
        })
    } else {
        None
    };

    let is_editor = state.doc.mode == RenderMode::Editor;
    let embedded_sel: Vec<String> = embedded
        .as_ref()
        .map(|(twin_layer_id, twin_board, _)| {
            merge_runtime_action_selection(
                state.embedded_selection_for(twin_layer_id),
                twin_board.twin_scene_doc.as_ref(),
                is_editor,
            )
        })
        .unwrap_or_default();
    let embedded_hover: Option<String> = embedded
        .as_ref()
        .and_then(|(twin_layer_id, _, _)| state.embedded_hover_for(twin_layer_id));

    let scene_sel_combined = if state.doc.active_board.view == SceneView::Scene {
        if is_editor {
            let mut ids = state.doc.selected_ids.clone();
            for nid in state.scene_selection_ids() {
                if !ids.contains(&nid) {
                    ids.push(nid);
                }
            }
            ids
        } else {
            merge_runtime_action_selection(
                state.scene_selection_ids(),
                state.doc.active_board.twin_scene_doc.as_ref(),
                false,
            )
        }
    } else {
        Vec::new()
    };
    let runtime_scene_hover = (state.doc.active_board.view == SceneView::Scene
        && state.doc.mode != RenderMode::Editor)
        .then(|| state.scene_hover_id())
        .flatten();

    let active_3d: Option<Active3dTarget<'_>> = if state.doc.active_board.view == SceneView::Scene {
        let twin_grid = state
            .doc
            .active_board
            .twin_scene_doc
            .as_ref()
            .is_none_or(|t| t.scene_settings.grid.enabled);
        let hover_val = if state.doc.mode == RenderMode::Editor {
            state
                .overlay
                .hovered_id
                .clone()
                .or_else(|| state.scene_hover_id())
        } else {
            runtime_scene_hover
        };
        Some((
            None,
            &state.doc.active_board,
            None,
            state.doc.show_grid && twin_grid,
            scene_sel_combined.as_slice(),
            hover_val,
        ))
    } else if let Some((twin_layer_id, twin_board, viewport)) = embedded {
        Some((
            Some(twin_layer_id),
            twin_board,
            Some(viewport),
            false,
            embedded_sel.as_slice(),
            embedded_hover,
        ))
    } else {
        None
    };

    let is_3d = active_3d.is_some();
    if cam_component.is_active != is_3d {
        cam_component.is_active = is_3d;
    }

    if let Some((_, board_3d, viewport, _, _, _)) = &active_3d {
        let viewport_changed = match (&cam_component.viewport, viewport) {
            (None, None) => false,
            (Some(a), Some(b)) => {
                a.physical_position != b.physical_position
                    || a.physical_size != b.physical_size
                    || a.depth != b.depth
            }
            _ => true,
        };
        if viewport_changed {
            cam_component.viewport = viewport.clone();
        }
        let bg_color = board_3d
            .twin_scene_doc
            .as_ref()
            .and_then(|t| t.scene_settings.background.as_deref())
            .and_then(parse_hex_color)
            .unwrap_or_else(|| {
                let [bg_r, bg_g, bg_b, _] = board_3d
                    .settings
                    .background_color
                    .unwrap_or([0x13, 0x18, 0x20, 255]);
                Color::srgb(
                    f32::from(bg_r) / 255.0,
                    f32::from(bg_g) / 255.0,
                    f32::from(bg_b) / 255.0,
                )
            });
        if !matches!(cam_component.clear_color, ClearColorConfig::Custom(c) if c == bg_color) {
            cam_component.clear_color = ClearColorConfig::Custom(bg_color);
        }
        let cam_pose = board_3d.camera;
        let next_cam_tf = look_at_stable(
            Vec3::from_array(cam_pose.position),
            Vec3::from_array(cam_pose.target),
        );
        if *cam_transform != next_cam_tf {
            *cam_transform = next_cam_tf;
        }
    } else if cam_component.viewport.is_some() {
        cam_component.viewport = None;
    }

    let is_night = clock.is_night(slot);
    let active_cam_id = state
        .active_camera_id
        .as_deref()
        .or(state.camera_solver.active_camera_id.as_deref());
    // DEF-TWIN-02: never activate Light-3D node culling unless a valid pre-rendered snapshot exists.
    let has_valid_light3d_snapshot = active_3d
        .as_ref()
        .and_then(|(_, b, _, _, _, _)| b.twin_scene_doc.as_ref())
        .is_some_and(|doc| twin_doc_has_valid_light3d_snapshot(doc, active_cam_id));
    let light3d_active = light3d.is_active(slot) && has_valid_light3d_snapshot;
    let wetness_q = (weather_mods.wetness.clamp(0.0, 1.0) * 20.0).round() as u8;
    let snow_q = (weather_mods.snow_cover.clamp(0.0, 1.0) * 20.0).round() as u8;
    let (grid_size, grid_step, plot_scale) = active_3d
        .as_ref()
        .and_then(|(_, b, _, _, _, _)| b.twin_scene_doc.as_ref())
        .map_or((100.0_f32, 1.0_f32, 1.0_f32), |t| {
            (
                t.scene_settings.grid.size,
                t.scene_settings.grid.step,
                effective_plot_scale(&t.scene_settings),
            )
        });

    let track_selection_in_revision = false;
    let hub_generation = binary_hub.map_or(0, BinaryAssetHub::asset_generation);
    let SyncedRevisions(rev_keys, rev_tfs, rev_caches, rev_live) = revisions;
    let slot_live = rev_live.entry(slot).or_default();
    let prev_key = rev_keys.get(&slot).cloned();

    let mut reg_buf = visual_registry;
    let frame_promoted_ids = if let Some(reg) = reg_buf.as_deref_mut() {
        if let Some((_, board_3d, _, _, sel, hovered)) = &active_3d {
            reg.set_slot_interaction(
                slot,
                sel,
                hovered.clone(),
                state.doc.mode == RenderMode::Editor,
            );
            reg.set_slot_transform_targets(slot, state.live_transform_targets());
            if let Some(twin_doc) = board_3d.twin_scene_doc.as_ref() {
                reg.set_gis_layer_config(slot, crate::gis::GisLayerConfig::from_twin_doc(twin_doc));
            } else {
                reg.clear_gis_layer_config(slot);
            }

            let mut frame_promoted_ids: HashSet<String> = HashSet::new();
            if board_3d.twin_scene_doc.is_some()
                && !slot_live.static_batches.is_empty()
                && reg.slot_has_active_highlight(slot)
            {
                let mut split_targets: Vec<String> = Vec::new();
                let mut collect_hl_split = |raw_id: &str| {
                    if !slot_live.static_batches.contains_target(raw_id) {
                        return;
                    }
                    let resolved = slot_live
                        .static_batches
                        .resolve_member_or_ancestor_target(raw_id);
                    let needs_hl = if let Some(members) =
                        slot_live.static_batches.ancestor_to_members.get(resolved)
                    {
                        members.iter().any(|mid| {
                            reg.resolve_live_highlight(slot, mid)
                                .is_some_and(|(rim, _)| rim.abs() > 1e-5)
                        })
                    } else {
                        reg.resolve_live_highlight(slot, resolved)
                            .is_some_and(|(rim, _)| rim.abs() > 1e-5)
                    };
                    if needs_hl {
                        split_targets.push(raw_id.to_owned());
                    }
                };
                for id in *sel {
                    collect_hl_split(id);
                }
                if let Some(h) = hovered.as_deref() {
                    collect_hl_split(h);
                }
                if !split_targets.is_empty() {
                    let render_layer = RenderLayers::layer(slot);
                    let promoted = crate::models::static_batch::split_nodes_out_of_static_batch(
                        slot,
                        &split_targets,
                        &render_layer,
                        commands,
                        meshes,
                        reg,
                        &mut slot_live.static_batches,
                    );
                    if !promoted.is_empty() {
                        frame_promoted_ids.extend(promoted.iter().cloned());
                        spawn_promoted_static_nodes(StaticPromotedSpawnArgs {
                            slot,
                            board_3d,
                            promoted_ids: &promoted,
                            is_night,
                            light3d_active,
                            plot_scale,
                            weather_mods,
                            is_editor_mode: state.doc.mode == RenderMode::Editor,
                            sel_ids: sel,
                            hovered_id: hovered,
                            commands: &mut *commands,
                            meshes: &mut *meshes,
                            materials: &mut *materials,
                            local_cloud_materials: &mut *local_cloud_materials,
                            binary_hub,
                            visual_registry: reg,
                            fx_diagnostics: fx_diagnostics.as_deref_mut(),
                        });
                        if let Some(twin_doc) = board_3d.twin_scene_doc.as_ref() {
                            let idx_map = ensure_slot_node_index_cache(
                                &mut slot_live.node_index_cache,
                                twin_doc,
                            );
                            sync_promoted_rev_tfs(slot, &promoted, twin_doc, idx_map, rev_tfs, reg);
                        }
                    }
                }
            }
            if board_3d.twin_scene_doc.is_some() && !slot_live.marker_batches.is_empty() {
                let render_layer = RenderLayers::layer(slot);
                let mut item_targets: Vec<(String, String)> = Vec::new();
                for (node_id, keys) in &state.selected_markers {
                    for key in keys {
                        if slot_live.marker_batches.contains_item(node_id, key) {
                            item_targets.push((node_id.clone(), key.clone()));
                        }
                    }
                }
                if let Some((node_id, key)) = &state.hovered_marker
                    && slot_live.marker_batches.contains_item(node_id, key)
                {
                    item_targets.push((node_id.clone(), key.clone()));
                }
                if !item_targets.is_empty() {
                    let _ = crate::plotting::markers::split_marker_items_out_of_batch(
                        &item_targets,
                        &mut crate::plotting::markers::MarkerBatchSplitParams {
                            slot,
                            render_layer: &render_layer,
                            commands: &mut *commands,
                            meshes: &mut *meshes,
                            materials: &mut *materials,
                            visual_registry: reg,
                            state: &mut slot_live.marker_batches,
                        },
                    );
                }

                let mut node_targets: Vec<String> = Vec::new();
                for id in *sel {
                    if slot_live.marker_batches.contains_node_or_ancestor(id) {
                        node_targets.push(id.clone());
                    }
                }
                if let Some(h) = hovered.as_deref()
                    && slot_live.marker_batches.contains_node_or_ancestor(h)
                {
                    node_targets.push(h.to_owned());
                }
                if !node_targets.is_empty() {
                    let _ = crate::plotting::markers::split_marker_nodes_out_of_batch(
                        &node_targets,
                        crate::plotting::markers::MarkerNodeSplitOptions {
                            spawn_standalone: true,
                            selected_node_ids: sel,
                            hovered_node_id: hovered.as_deref(),
                        },
                        &mut crate::plotting::markers::MarkerBatchSplitParams {
                            slot,
                            render_layer: &render_layer,
                            commands: &mut *commands,
                            meshes: &mut *meshes,
                            materials: &mut *materials,
                            visual_registry: reg,
                            state: &mut slot_live.marker_batches,
                        },
                    );
                }
            }
            frame_promoted_ids
        } else {
            reg.clear_slot_interaction(slot);
            reg.clear_slot_transform_targets(slot);
            reg.clear_gis_layer_config(slot);
            HashSet::new()
        }
    } else {
        HashSet::new()
    };

    let can_reuse_base = active_3d.as_ref().is_some_and(|(twin_id, _, _, _, _, _)| {
        prev_key.as_ref().is_some_and(|prev| {
            prev.active && prev.revision == state.scene_revision && prev.twin_id == *twin_id
        })
    });

    let mut force_resync = false;
    if can_reuse_base
        && state.live_node_patch_seq() != slot_live.last_applied_patch_seq
        && let Some((twin_id, board_3d, _, _, sel, hovered)) = &active_3d
        && let Some(reg) = reg_buf.as_deref_mut()
    {
        force_resync = apply_pending_live_node_patches(LivePatchApplyArgs {
            slot,
            state,
            twin_id: twin_id.as_deref(),
            board_3d,
            is_night,
            light3d_active,
            plot_scale,
            weather_mods,
            sel_ids: sel,
            hovered_id: hovered,
            frame_promoted_ids: &frame_promoted_ids,
            commands: &mut *commands,
            meshes: &mut *meshes,
            materials: &mut *materials,
            local_cloud_materials: &mut *local_cloud_materials,
            existing,
            binary_hub,
            visual_registry: reg,
            fx_diagnostics: fx_diagnostics.as_deref_mut(),
            rev_tfs,
            slot_live,
        });
    }

    let can_reuse_scene_fp = can_reuse_base && !force_resync;
    let (was_fp_stale, was_vis_ids) = if !can_reuse_scene_fp {
        (
            std::mem::take(&mut slot_live.fp_stale_from_live_patch),
            std::mem::take(&mut slot_live.vis_patched_node_ids),
        )
    } else {
        (false, HashSet::new())
    };

    let (current_key, mut next_node_fp_cache) = match &active_3d {
        Some((twin_id, board_3d, _, show_grid, sel, hovered)) => {
            // Reuse cached 128-bit fingerprints in O(1) when neither `scene_revision` nor the
            // active embedded twin ID changed, avoiding per-frame Debug-formatting of large
            // 3D map GeoJSON polygons during camera orbit/pan/zoom.
            let (scene_fingerprint, structure_fingerprint, next_node_fp_cache) =
                if can_reuse_scene_fp {
                    prev_key.as_ref().map_or(((0, 0), (0, 0), None), |prev| {
                        (
                            prev.scene_fingerprint,
                            prev.structure_fingerprint,
                            rev_caches.get(&slot).cloned(),
                        )
                    })
                } else {
                    let (sfp, tfp, cache) =
                        compute_effective_scene_fingerprints_and_cache(board_3d);
                    (sfp, tfp, Some(cache))
                };
            let material_asset_fingerprint = if can_reuse_scene_fp
                && prev_key.as_ref().is_some_and(|prev| {
                    prev.is_night == is_night && prev.binary_hub_generation == hub_generation
                }) {
                prev_key
                    .as_ref()
                    .map_or((0, 0), |prev| prev.material_asset_fingerprint)
            } else {
                compute_material_asset_fingerprint(board_3d, binary_hub, is_night)
            };
            (
                SlotRevisionKey {
                    revision: state.scene_revision,
                    active: true,
                    show_grid: *show_grid,
                    grid_size_bits: grid_size.to_bits(),
                    grid_step_bits: grid_step.to_bits(),
                    plot_scale_bits: plot_scale.to_bits(),
                    is_night,
                    light3d_active,
                    wetness_q,
                    snow_q,
                    twin_id: twin_id.clone(),
                    selected: if track_selection_in_revision {
                        (*sel).to_vec()
                    } else {
                        Vec::new()
                    },
                    hovered: if track_selection_in_revision {
                        hovered.clone()
                    } else {
                        None
                    },
                    scene_fingerprint,
                    structure_fingerprint,
                    material_asset_fingerprint,
                    binary_hub_generation: hub_generation,
                },
                next_node_fp_cache,
            )
        }
        None => (
            SlotRevisionKey {
                revision: state.scene_revision,
                active: false,
                show_grid: false,
                grid_size_bits: 0,
                grid_step_bits: 0,
                plot_scale_bits: 0,
                is_night: false,
                light3d_active: false,
                wetness_q: 0,
                snow_q: 0,
                twin_id: None,
                selected: Vec::new(),
                hovered: None,
                scene_fingerprint: (0, 0),
                structure_fingerprint: (0, 0),
                material_asset_fingerprint: (0, 0),
                binary_hub_generation: hub_generation,
            },
            None,
        ),
    };

    if !was_fp_stale
        && was_vis_ids.is_empty()
        && let Some(prev) = prev_key.as_ref()
        && prev.same_visual_state(&current_key)
    {
        if prev.revision != current_key.revision
            || prev.binary_hub_generation != current_key.binary_hub_generation
        {
            rev_keys.insert(slot, current_key);
        }
        if let Some(cache) = next_node_fp_cache.take() {
            rev_caches.entry(slot).or_insert(cache);
        }
        return;
    }

    // Zero-despawn in-place transform fast path: when only transforms of existing 3D nodes/models
    // changed (e.g. Gizmo3D drags or Inspector XYZ/rot/scale edits), patch only those entities'
    // `Transform` components so unaffected sibling GLTF models never despawn or flicker.
    if was_vis_ids.is_empty()
        && let Some(prev) = prev_key.as_ref()
        && prev.same_structural_state(&current_key)
        && let Some((_, board_3d, _, _, sel_ids, hovered_id)) = &active_3d
        && let Some(prev_tfs) = rev_tfs.get(&slot)
        && let Some(reg) = reg_buf.as_deref_mut()
    {
        let next_tfs = compute_slot_root_transforms(board_3d, is_night, light3d_active);
        let keys_match =
            prev_tfs.len() == next_tfs.len() && next_tfs.keys().all(|k| prev_tfs.contains_key(k));
        if keys_match {
            let mut local_changed: Vec<(&str, Transform, Entity)> = Vec::new();
            let mut batched_moved: Vec<String> = Vec::new();
            let mut marker_batched_moved: Vec<String> = Vec::new();
            let mut world_changed: Vec<(&str, Transform, Transform, Option<Entity>)> = Vec::new();
            let mut all_present = true;
            for (id, (next_local, next_world)) in &next_tfs {
                let (prev_local, prev_world) = prev_tfs[id];
                let root_ent = reg
                    .get(slot, id)
                    .and_then(|r| r.root_entity)
                    .filter(|&e| existing.get(e).is_ok());
                if transforms_differ(prev_local, *next_local) {
                    let in_static_batch = slot_live.static_batches.contains_target(id);
                    let in_marker_batch = slot_live.marker_batches.contains_node_or_ancestor(id);
                    if let Some(ent) = root_ent {
                        local_changed.push((id.as_str(), *next_local, ent));
                    }
                    if in_static_batch {
                        batched_moved.push(id.clone());
                    }
                    if in_marker_batch {
                        marker_batched_moved.push(id.clone());
                    }
                    if !in_static_batch && !in_marker_batch && root_ent.is_none() {
                        all_present = false;
                        break;
                    }
                }
                if transforms_differ(prev_world, *next_world) {
                    world_changed.push((id.as_str(), prev_world, *next_world, root_ent));
                }
            }
            if all_present {
                let mut promoted_set: HashSet<String> = HashSet::new();
                if !batched_moved.is_empty() {
                    let render_layer = RenderLayers::layer(slot);
                    let promoted = crate::models::static_batch::split_nodes_out_of_static_batch(
                        slot,
                        &batched_moved,
                        &render_layer,
                        commands,
                        meshes,
                        reg,
                        &mut slot_live.static_batches,
                    );
                    if !promoted.is_empty() {
                        promoted_set.extend(promoted.iter().cloned());
                        spawn_promoted_static_nodes(StaticPromotedSpawnArgs {
                            slot,
                            board_3d,
                            promoted_ids: &promoted,
                            is_night,
                            light3d_active,
                            plot_scale,
                            weather_mods,
                            is_editor_mode: state.doc.mode == RenderMode::Editor,
                            sel_ids,
                            hovered_id,
                            commands: &mut *commands,
                            meshes: &mut *meshes,
                            materials: &mut *materials,
                            local_cloud_materials: &mut *local_cloud_materials,
                            binary_hub,
                            visual_registry: reg,
                            fx_diagnostics: fx_diagnostics.as_deref_mut(),
                        });
                    }
                }
                if !marker_batched_moved.is_empty() {
                    let render_layer = RenderLayers::layer(slot);
                    let _ = crate::plotting::markers::split_marker_nodes_out_of_batch(
                        &marker_batched_moved,
                        crate::plotting::markers::MarkerNodeSplitOptions {
                            spawn_standalone: true,
                            selected_node_ids: sel_ids,
                            hovered_node_id: hovered_id.as_deref(),
                        },
                        &mut crate::plotting::markers::MarkerBatchSplitParams {
                            slot,
                            render_layer: &render_layer,
                            commands: &mut *commands,
                            meshes: &mut *meshes,
                            materials: &mut *materials,
                            visual_registry: reg,
                            state: &mut slot_live.marker_batches,
                        },
                    );
                }
                for (_, next_local, ent) in local_changed {
                    commands.entity(ent).insert(next_local);
                }
                let mut bounds_sync_ids: HashSet<String> = HashSet::new();
                for (id, prev_world, next_world, root_opt) in &world_changed {
                    reg.update_terrain_collider_transform(slot, id, next_world.compute_affine());
                    if !promoted_set.contains(*id)
                        && let Some(old_b) = reg.get(slot, id).and_then(|r| r.world_bounds)
                    {
                        let prev_s = prev_world.scale.abs().max(Vec3::splat(1e-4));
                        let ratio = next_world.scale.abs() / prev_s;
                        let new_center = (Vec3::from_array(old_b.center)
                            + (next_world.translation - prev_world.translation))
                            .to_array();
                        let new_size = [
                            (old_b.size[0].abs() * ratio.x).max(0.05),
                            (old_b.size[1].abs() * ratio.y).max(0.05),
                            (old_b.size[2].abs() * ratio.z).max(0.05),
                        ];
                        reg.set_world_bounds(
                            slot,
                            id,
                            NodeWorldBounds {
                                center: new_center,
                                size: new_size,
                            },
                        );
                    }
                    if let Some(ent) = root_opt {
                        let skip_sync = board_3d
                            .twin_scene_doc
                            .as_ref()
                            .and_then(|doc| doc.nodes.iter().find(|n| n.id == *id))
                            .is_some_and(|n| {
                                matches!(
                                    n.kind,
                                    TwinNodeKind::TransformGroup
                                        | TwinNodeKind::SpotLight
                                        | TwinNodeKind::PointLight
                                )
                            });
                        if !skip_sync && bounds_sync_ids.insert((*id).to_owned()) {
                            commands
                                .entity(*ent)
                                .insert(crate::models::NeedsBoundsSync {
                                    slot,
                                    node_id: (*id).to_owned(),
                                });
                        }
                    }
                }
                if let Some(twin_doc) = board_3d.twin_scene_doc.as_ref() {
                    let node_map: HashMap<&str, &TwinSceneNode> = twin_doc
                        .nodes
                        .iter()
                        .filter(|n| !n.id.is_empty())
                        .map(|n| (n.id.as_str(), n))
                        .collect();
                    let changed_ids: HashSet<&str> =
                        world_changed.iter().map(|(id, _, _, _)| *id).collect();
                    for (id, prev_world, next_world, _) in &world_changed {
                        let mut cur_pid = node_map.get(id).and_then(|n| n.parent_id.as_deref());
                        let mut depth = 0_u8;
                        while let Some(pid) = cur_pid
                            && depth < 16
                        {
                            depth += 1;
                            if let Some(anc) = node_map.get(pid) {
                                let is_map3d = matches!(
                                    anc.extra_props.get("isMap3d"),
                                    Some(TwinPropValue::Bool(true))
                                );
                                if !is_map3d
                                    && matches!(
                                        anc.kind,
                                        TwinNodeKind::TransformGroup | TwinNodeKind::GltfModel
                                    )
                                    && !changed_ids.contains(anc.id.as_str())
                                    && let Some(old_b) =
                                        reg.get(slot, &anc.id).and_then(|r| r.world_bounds)
                                {
                                    // Shift ancestor bounds immediately for 0-lag framing/picking.
                                    let delta = next_world.translation - prev_world.translation;
                                    let mut min_p = Vec3::from_array(old_b.center)
                                        - Vec3::from_array(old_b.size) * 0.5;
                                    let mut max_p = Vec3::from_array(old_b.center)
                                        + Vec3::from_array(old_b.size) * 0.5;
                                    if let Some(child_b) =
                                        reg.get(slot, id).and_then(|r| r.world_bounds)
                                    {
                                        let ch = Vec3::from_array(child_b.size).abs() * 0.5;
                                        let cc = Vec3::from_array(child_b.center);
                                        min_p = min_p.min(cc - ch);
                                        max_p = max_p.max(cc + ch);
                                    } else {
                                        min_p += delta;
                                        max_p += delta;
                                    }
                                    reg.set_world_bounds(
                                        slot,
                                        &anc.id,
                                        NodeWorldBounds {
                                            center: ((min_p + max_p) * 0.5).to_array(),
                                            size: (max_p - min_p).max(Vec3::splat(0.05)).to_array(),
                                        },
                                    );
                                    if let Some(anc_ent) = reg
                                        .get(slot, &anc.id)
                                        .and_then(|r| r.root_entity)
                                        .filter(|&e| existing.get(e).is_ok())
                                        && bounds_sync_ids.insert(anc.id.clone())
                                    {
                                        commands.entity(anc_ent).insert(
                                            crate::models::NeedsBoundsSync {
                                                slot,
                                                node_id: anc.id.clone(),
                                            },
                                        );
                                    }
                                }
                                cur_pid = anc.parent_id.as_deref();
                            } else {
                                break;
                            }
                        }
                    }
                }
                rev_keys.insert(slot, current_key);
                rev_tfs.insert(slot, next_tfs);
                if let Some(cache) = next_node_fp_cache.take() {
                    rev_caches.insert(slot, cache);
                }
                slot_live.last_applied_patch_seq = state.live_node_patch_seq();
                return;
            }
        }
    }

    let resolved_next_cache = next_node_fp_cache.take().or_else(|| {
        active_3d.as_ref().map(|(_, board_3d, _, _, _, _)| {
            compute_effective_scene_fingerprints_and_cache(board_3d).2
        })
    });

    if was_vis_ids.is_empty()
        && let Some(prev) = prev_key.as_ref()
        && prev.active
        && current_key.active
        && prev.show_grid == current_key.show_grid
        && prev.grid_size_bits == current_key.grid_size_bits
        && prev.grid_step_bits == current_key.grid_step_bits
        && prev.plot_scale_bits == current_key.plot_scale_bits
        && prev.is_night == current_key.is_night
        && prev.light3d_active == current_key.light3d_active
        && prev.wetness_q == current_key.wetness_q
        && prev.snow_q == current_key.snow_q
        && prev.twin_id == current_key.twin_id
        && (prev.material_asset_fingerprint == current_key.material_asset_fingerprint
            || prev.binary_hub_generation == current_key.binary_hub_generation)
        && let Some((_, board_3d, _, _, sel_ids, hovered_id)) = &active_3d
        && let Some(prev_cache) = rev_caches.get(&slot)
        && let Some(next_cache) = resolved_next_cache.as_ref()
        && let Some(reg) = reg_buf.as_deref_mut()
        && let Some(next_tfs) = try_in_place_terrain_update(IncrementalLeafContext {
            slot,
            board_3d,
            is_night,
            light3d_active,
            plot_scale,
            weather_mods,
            is_editor_mode: state.doc.mode == RenderMode::Editor,
            sel_ids,
            hovered_id,
            prev_cache,
            next_cache,
            commands: &mut *commands,
            meshes: &mut *meshes,
            materials: &mut *materials,
            local_cloud_materials: &mut *local_cloud_materials,
            existing,
            binary_hub,
            registry: reg,
            fx_diagnostics: fx_diagnostics.as_deref_mut(),
            static_batches: None,
            marker_batches: None,
        })
    {
        rev_keys.insert(slot, current_key);
        rev_tfs.insert(slot, next_tfs);
        if let Some(cache) = resolved_next_cache {
            rev_caches.insert(slot, cache);
        }
        slot_live.last_applied_patch_seq = state.live_node_patch_seq();
        return;
    }

    if was_vis_ids.is_empty()
        && let Some(prev) = prev_key.as_ref()
        && prev.active
        && current_key.active
        && prev.show_grid == current_key.show_grid
        && prev.grid_size_bits == current_key.grid_size_bits
        && prev.grid_step_bits == current_key.grid_step_bits
        && prev.plot_scale_bits == current_key.plot_scale_bits
        && prev.is_night == current_key.is_night
        && prev.light3d_active == current_key.light3d_active
        && prev.wetness_q == current_key.wetness_q
        && prev.snow_q == current_key.snow_q
        && prev.twin_id == current_key.twin_id
        && (prev.material_asset_fingerprint == current_key.material_asset_fingerprint
            || prev.binary_hub_generation == current_key.binary_hub_generation)
        && let Some((_, board_3d, _, _, sel_ids, hovered_id)) = &active_3d
        && let Some(prev_cache) = rev_caches.get(&slot)
        && let Some(next_cache) = resolved_next_cache.as_ref()
        && let Some(reg) = reg_buf.as_deref_mut()
        && let Some(next_tfs) = try_in_place_water_update(IncrementalLeafContext {
            slot,
            board_3d,
            is_night,
            light3d_active,
            plot_scale,
            weather_mods,
            is_editor_mode: state.doc.mode == RenderMode::Editor,
            sel_ids,
            hovered_id,
            prev_cache,
            next_cache,
            commands: &mut *commands,
            meshes: &mut *meshes,
            materials: &mut *materials,
            local_cloud_materials: &mut *local_cloud_materials,
            existing,
            binary_hub,
            registry: reg,
            fx_diagnostics: fx_diagnostics.as_deref_mut(),
            static_batches: None,
            marker_batches: None,
        })
    {
        rev_keys.insert(slot, current_key);
        rev_tfs.insert(slot, next_tfs);
        if let Some(cache) = resolved_next_cache {
            rev_caches.insert(slot, cache);
        }
        slot_live.last_applied_patch_seq = state.live_node_patch_seq();
        return;
    }

    if was_vis_ids.is_empty()
        && let Some(prev) = prev_key.as_ref()
        && prev.active
        && current_key.active
        && prev.show_grid == current_key.show_grid
        && prev.grid_size_bits == current_key.grid_size_bits
        && prev.grid_step_bits == current_key.grid_step_bits
        && prev.plot_scale_bits == current_key.plot_scale_bits
        && prev.is_night == current_key.is_night
        && prev.light3d_active == current_key.light3d_active
        && prev.wetness_q == current_key.wetness_q
        && prev.snow_q == current_key.snow_q
        && prev.twin_id == current_key.twin_id
        && (prev.material_asset_fingerprint == current_key.material_asset_fingerprint
            || prev.binary_hub_generation == current_key.binary_hub_generation)
        && let Some((_, board_3d, _, _, sel_ids, hovered_id)) = &active_3d
        && let Some(prev_cache) = rev_caches.get(&slot)
        && let Some(next_cache) = resolved_next_cache.as_ref()
        && let Some(reg) = reg_buf.as_deref_mut()
        && let Some(next_tfs) = try_in_place_vegetation_update(IncrementalLeafContext {
            slot,
            board_3d,
            is_night,
            light3d_active,
            plot_scale,
            weather_mods,
            is_editor_mode: state.doc.mode == RenderMode::Editor,
            sel_ids,
            hovered_id,
            prev_cache,
            next_cache,
            commands: &mut *commands,
            meshes: &mut *meshes,
            materials: &mut *materials,
            local_cloud_materials: &mut *local_cloud_materials,
            existing,
            binary_hub,
            registry: reg,
            fx_diagnostics: fx_diagnostics.as_deref_mut(),
            static_batches: None,
            marker_batches: None,
        })
    {
        rev_keys.insert(slot, current_key);
        rev_tfs.insert(slot, next_tfs);
        if let Some(cache) = resolved_next_cache {
            rev_caches.insert(slot, cache);
        }
        slot_live.last_applied_patch_seq = state.live_node_patch_seq();
        return;
    }

    if was_vis_ids.is_empty()
        && let Some(prev) = prev_key.as_ref()
        && prev.active
        && current_key.active
        && prev.show_grid == current_key.show_grid
        && prev.grid_size_bits == current_key.grid_size_bits
        && prev.grid_step_bits == current_key.grid_step_bits
        && prev.plot_scale_bits == current_key.plot_scale_bits
        && prev.is_night == current_key.is_night
        && prev.light3d_active == current_key.light3d_active
        && prev.wetness_q == current_key.wetness_q
        && prev.snow_q == current_key.snow_q
        && prev.twin_id == current_key.twin_id
        && (prev.material_asset_fingerprint == current_key.material_asset_fingerprint
            || prev.binary_hub_generation == current_key.binary_hub_generation)
        && let Some((_, board_3d, _, _, sel_ids, hovered_id)) = &active_3d
        && let Some(prev_cache) = rev_caches.get(&slot)
        && let Some(next_cache) = resolved_next_cache.as_ref()
        && let Some(reg) = reg_buf.as_deref_mut()
        && let Some(next_tfs) = try_in_place_scene_lights_and_ao_update(IncrementalLeafContext {
            slot,
            board_3d,
            is_night,
            light3d_active,
            plot_scale,
            weather_mods,
            is_editor_mode: state.doc.mode == RenderMode::Editor,
            sel_ids,
            hovered_id,
            prev_cache,
            next_cache,
            commands: &mut *commands,
            meshes: &mut *meshes,
            materials: &mut *materials,
            local_cloud_materials: &mut *local_cloud_materials,
            existing,
            binary_hub,
            registry: reg,
            fx_diagnostics: fx_diagnostics.as_deref_mut(),
            static_batches: None,
            marker_batches: None,
        })
    {
        rev_keys.insert(slot, current_key);
        rev_tfs.insert(slot, next_tfs);
        if let Some(cache) = resolved_next_cache {
            rev_caches.insert(slot, cache);
        }
        slot_live.last_applied_patch_seq = state.live_node_patch_seq();
        return;
    }

    if was_vis_ids.is_empty()
        && let Some(prev) = prev_key.as_ref()
        && prev.active
        && current_key.active
        && prev.show_grid == current_key.show_grid
        && prev.grid_size_bits == current_key.grid_size_bits
        && prev.grid_step_bits == current_key.grid_step_bits
        && prev.plot_scale_bits == current_key.plot_scale_bits
        && prev.is_night == current_key.is_night
        && prev.light3d_active == current_key.light3d_active
        && prev.wetness_q == current_key.wetness_q
        && prev.snow_q == current_key.snow_q
        && prev.twin_id == current_key.twin_id
        && (prev.material_asset_fingerprint == current_key.material_asset_fingerprint
            || prev.binary_hub_generation == current_key.binary_hub_generation)
        && let Some((_, board_3d, _, _, sel_ids, hovered_id)) = &active_3d
        && let Some(prev_cache) = rev_caches.get(&slot)
        && let Some(next_cache) = resolved_next_cache.as_ref()
        && let Some(reg) = reg_buf.as_deref_mut()
        && let Some(next_tfs) = try_in_place_particle_update(IncrementalLeafContext {
            slot,
            board_3d,
            is_night,
            light3d_active,
            plot_scale,
            weather_mods,
            is_editor_mode: state.doc.mode == RenderMode::Editor,
            sel_ids,
            hovered_id,
            prev_cache,
            next_cache,
            commands: &mut *commands,
            meshes: &mut *meshes,
            materials: &mut *materials,
            local_cloud_materials: &mut *local_cloud_materials,
            existing,
            binary_hub,
            registry: reg,
            fx_diagnostics: fx_diagnostics.as_deref_mut(),
            static_batches: None,
            marker_batches: None,
        })
    {
        rev_keys.insert(slot, current_key);
        rev_tfs.insert(slot, next_tfs);
        if let Some(cache) = resolved_next_cache {
            rev_caches.insert(slot, cache);
        }
        slot_live.last_applied_patch_seq = state.live_node_patch_seq();
        return;
    }

    if was_vis_ids.is_empty()
        && let Some(prev) = prev_key.as_ref()
        && prev.active
        && current_key.active
        && prev.show_grid == current_key.show_grid
        && prev.grid_size_bits == current_key.grid_size_bits
        && prev.grid_step_bits == current_key.grid_step_bits
        && prev.plot_scale_bits == current_key.plot_scale_bits
        && prev.is_night == current_key.is_night
        && prev.light3d_active == current_key.light3d_active
        && prev.wetness_q == current_key.wetness_q
        && prev.snow_q == current_key.snow_q
        && prev.twin_id == current_key.twin_id
        && (prev.material_asset_fingerprint == current_key.material_asset_fingerprint
            || prev.binary_hub_generation == current_key.binary_hub_generation)
        && let Some((_, board_3d, _, _, sel_ids, hovered_id)) = &active_3d
        && let Some(prev_cache) = rev_caches.get(&slot)
        && let Some(next_cache) = resolved_next_cache.as_ref()
        && let Some(reg) = reg_buf.as_deref_mut()
        && let Some(next_tfs) = try_in_place_path_animation_update(IncrementalLeafContext {
            slot,
            board_3d,
            is_night,
            light3d_active,
            plot_scale,
            weather_mods,
            is_editor_mode: state.doc.mode == RenderMode::Editor,
            sel_ids,
            hovered_id,
            prev_cache,
            next_cache,
            commands: &mut *commands,
            meshes: &mut *meshes,
            materials: &mut *materials,
            local_cloud_materials: &mut *local_cloud_materials,
            existing,
            binary_hub,
            registry: reg,
            fx_diagnostics: fx_diagnostics.as_deref_mut(),
            static_batches: None,
            marker_batches: None,
        })
    {
        rev_keys.insert(slot, current_key);
        rev_tfs.insert(slot, next_tfs);
        if let Some(cache) = resolved_next_cache {
            rev_caches.insert(slot, cache);
        }
        slot_live.last_applied_patch_seq = state.live_node_patch_seq();
        return;
    }

    if was_vis_ids.is_empty()
        && let Some(prev) = prev_key.as_ref()
        && prev.active
        && current_key.active
        && prev.show_grid == current_key.show_grid
        && prev.grid_size_bits == current_key.grid_size_bits
        && prev.grid_step_bits == current_key.grid_step_bits
        && prev.plot_scale_bits == current_key.plot_scale_bits
        && prev.is_night == current_key.is_night
        && prev.light3d_active == current_key.light3d_active
        && prev.wetness_q == current_key.wetness_q
        && prev.snow_q == current_key.snow_q
        && prev.twin_id == current_key.twin_id
        && (prev.material_asset_fingerprint == current_key.material_asset_fingerprint
            || prev.binary_hub_generation == current_key.binary_hub_generation)
        && let Some((_, board_3d, _, _, sel_ids, hovered_id)) = &active_3d
        && let Some(prev_cache) = rev_caches.get(&slot)
        && let Some(next_cache) = resolved_next_cache.as_ref()
        && let Some(reg) = reg_buf.as_deref_mut()
        && let Some(next_tfs) = try_in_place_pbr_material_update(IncrementalLeafContext {
            slot,
            board_3d,
            is_night,
            light3d_active,
            plot_scale,
            weather_mods,
            is_editor_mode: state.doc.mode == RenderMode::Editor,
            sel_ids,
            hovered_id,
            prev_cache,
            next_cache,
            commands: &mut *commands,
            meshes: &mut *meshes,
            materials: &mut *materials,
            local_cloud_materials: &mut *local_cloud_materials,
            existing,
            binary_hub,
            registry: reg,
            fx_diagnostics: fx_diagnostics.as_deref_mut(),
            static_batches: Some(&mut slot_live.static_batches),
            marker_batches: None,
        })
    {
        rev_keys.insert(slot, current_key);
        rev_tfs.insert(slot, next_tfs);
        if let Some(cache) = resolved_next_cache {
            rev_caches.insert(slot, cache);
        }
        slot_live.last_applied_patch_seq = state.live_node_patch_seq();
        return;
    }

    if !was_vis_ids.is_empty()
        && let Some(prev_cache) = rev_caches.get_mut(&slot)
    {
        for vid in &was_vis_ids {
            if let Some(fp) = prev_cache.node_visual_fps.get_mut(vid) {
                fp.0 ^= 1;
            }
        }
    }

    // Environmental lighting is updated each frame. At a pure phase change, refresh
    // only leaves with phase-dependent visibility or appearance.
    let only_phase_changed = !force_resync
        && !was_fp_stale
        && was_vis_ids.is_empty()
        && prev_key.as_ref().is_some_and(|prev| {
            prev.is_night != current_key.is_night
                && prev.scene_fingerprint == current_key.scene_fingerprint
        });
    if let Some(prev) = prev_key.as_ref()
        && prev.active
        && current_key.active
        && prev.show_grid == current_key.show_grid
        && prev.grid_size_bits == current_key.grid_size_bits
        && prev.grid_step_bits == current_key.grid_step_bits
        && prev.plot_scale_bits == current_key.plot_scale_bits
        && (prev.is_night == current_key.is_night || only_phase_changed)
        && prev.light3d_active == current_key.light3d_active
        && prev.wetness_q == current_key.wetness_q
        && prev.snow_q == current_key.snow_q
        && prev.twin_id == current_key.twin_id
        && (prev.material_asset_fingerprint == current_key.material_asset_fingerprint
            || (only_phase_changed && prev.binary_hub_generation == hub_generation))
        && let Some((_, board_3d, _, _, sel_ids, hovered_id)) = &active_3d
        && let Some(prev_cache) = rev_caches.get(&slot)
        && let Some(next_cache) = resolved_next_cache.as_ref()
        && let Some(reg) = reg_buf.as_deref_mut()
        && try_incremental_leaf_respawn(
            IncrementalLeafContext {
                slot,
                board_3d,
                is_night,
                light3d_active,
                plot_scale,
                weather_mods,
                is_editor_mode: state.doc.mode == RenderMode::Editor,
                sel_ids,
                hovered_id,
                prev_cache,
                next_cache,
                commands: &mut *commands,
                meshes: &mut *meshes,
                materials: &mut *materials,
                local_cloud_materials: &mut *local_cloud_materials,
                existing,
                binary_hub,
                registry: reg,
                fx_diagnostics: fx_diagnostics.as_deref_mut(),
                static_batches: Some(&mut slot_live.static_batches),
                marker_batches: Some(&mut slot_live.marker_batches),
            },
            only_phase_changed,
        )
    {
        rev_keys.insert(slot, current_key);
        rev_tfs.insert(
            slot,
            compute_slot_root_transforms(board_3d, is_night, light3d_active),
        );
        if let Some(cache) = resolved_next_cache {
            rev_caches.insert(slot, cache);
        }
        slot_live.last_applied_patch_seq = state.live_node_patch_seq();
        return;
    }

    if prev_key
        .as_ref()
        .is_none_or(|p| p.twin_id != current_key.twin_id)
        || !current_key.active
    {
        slot_live.static_batches.clear_all();
        slot_live.marker_batches.clear_all();
    } else {
        slot_live.static_batches.clear_chunks();
        slot_live.marker_batches.clear_chunks();
    }
    slot_live.fp_stale_from_live_patch = false;
    slot_live.vis_patched_node_ids.clear();
    slot_live.node_index_cache = None;
    slot_live.last_applied_patch_seq = state.live_node_patch_seq();

    rev_keys.insert(slot, current_key.clone());

    let has_existing_grid = existing
        .iter()
        .any(|(_, m)| m.slot == slot && m.layer_id == "__grid__");
    let reuse_grid = has_existing_grid
        && prev_key.as_ref().is_some_and(|p| {
            p.active
                && current_key.active
                && p.show_grid
                && current_key.show_grid
                && p.grid_size_bits == current_key.grid_size_bits
                && p.grid_step_bits == current_key.grid_step_bits
        });

    // Despawn previous 3D entities belonging to this slot (`try_despawn` handles `ChildOf` cascade safely),
    // preserving unchanged `TwinGridEntity` meshes to eliminate MSAA sub-pixel jitter across edits.
    for (entity, marker) in existing.iter() {
        if marker.slot == slot && !(reuse_grid && marker.layer_id == "__grid__") {
            commands.entity(entity).try_despawn();
        }
    }
    if let Some(diag) = fx_diagnostics.as_deref_mut() {
        diag.clear_slot(slot);
    }

    let mut fallback_registry = NodeVisualRegistry::default();
    let registry = match reg_buf {
        Some(reg) => {
            reg.clear_slot(slot);
            reg
        }
        None => &mut fallback_registry,
    };

    let Some((_, board_3d, _, show_grid, sel_ids, hovered_id)) = active_3d else {
        rev_tfs.remove(&slot);
        rev_caches.remove(&slot);
        return;
    };

    let render_layer = RenderLayers::layer(slot);

    if show_grid && !reuse_grid {
        spawn_grid_meshes(
            slot,
            render_layer.clone(),
            grid_size,
            grid_step,
            commands,
            meshes,
            materials,
        );
    }

    let mut spawned_ids = HashSet::new();
    let material_map: HashMap<&str, &TwinMaterialDef> = board_3d
        .twin_scene_doc
        .as_ref()
        .map(|doc| doc.materials.iter().map(|m| (m.id.as_str(), m)).collect())
        .unwrap_or_default();
    let paired_layer_ids = collect_paired_layer_ids(board_3d.twin_scene_doc.as_ref());
    let is_editor_mode = state.doc.mode == RenderMode::Editor;
    for layer in &board_3d.layers {
        if !should_spawn_legacy_board_layer(layer, &paired_layer_ids, light3d_active) {
            continue;
        }
        spawned_ids.insert(layer.id.as_str());
        // Shanhaibi 1:1 editor parity: do not apply yellow selection/hover wash in Editor mode.
        registry.set_highlight_meta(
            slot,
            &layer.id,
            NodeHighlightMeta {
                source_layer_id: None,
                ancestor_ids: Vec::new(),
                editor_allow_highlight: false,
                runtime_allow_highlight: false,
                own_highlight_color: Vec4::ZERO,
                inherited_highlight_color: Vec4::ZERO,
            },
        );
        let selected = !is_editor_mode && sel_ids.iter().any(|id| id == &layer.id);
        let hovered =
            !is_editor_mode && !selected && hovered_id.as_deref() == Some(layer.id.as_str());
        spawn_layer_prefab(
            slot,
            render_layer.clone(),
            layer,
            &material_map,
            is_night,
            weather_mods,
            selected,
            hovered,
            binary_hub,
            commands,
            meshes,
            materials,
            registry,
        );
    }

    if let Some(twin_doc) = board_3d.twin_scene_doc.as_ref() {
        sync_twin_doc_nodes(TwinDocSyncContext {
            slot,
            render_layer: &render_layer,
            twin_doc,
            material_map: &material_map,
            spawned_ids: &spawned_ids,
            is_night,
            light3d_active,
            plot_scale,
            weather_mods,
            is_editor_mode,
            sel_ids,
            hovered_id: &hovered_id,
            only_spawn_ids: None,
            commands: &mut *commands,
            meshes: &mut *meshes,
            materials: &mut *materials,
            local_cloud_materials: &mut *local_cloud_materials,
            binary_hub,
            visual_registry: &mut *registry,
            fx_diagnostics,
            static_batch_state: Some(&mut slot_live.static_batches),
            marker_batch_state: Some(&mut slot_live.marker_batches),
            selected_markers: &state.selected_markers,
            hovered_marker: state.hovered_marker.as_ref(),
        });
    }

    rev_tfs.insert(
        slot,
        compute_slot_root_transforms(board_3d, is_night, light3d_active),
    );
    if let Some(cache) = resolved_next_cache {
        rev_caches.insert(slot, cache);
    }
}

struct StaticPromotedSpawnArgs<'a, 'cw, 'cs> {
    slot: usize,
    board_3d: &'a BoardLayerStack,
    promoted_ids: &'a [String],
    is_night: bool,
    light3d_active: bool,
    plot_scale: f32,
    weather_mods: SlotSurfaceModifiers,
    is_editor_mode: bool,
    sel_ids: &'a [String],
    hovered_id: &'a Option<String>,
    commands: &'a mut Commands<'cw, 'cs>,
    meshes: &'a mut Assets<Mesh>,
    materials: &'a mut Assets<StandardMaterial>,
    local_cloud_materials: &'a mut Assets<LocalizedCloudMaterial>,
    binary_hub: Option<&'a BinaryAssetHub>,
    visual_registry: &'a mut NodeVisualRegistry,
    fx_diagnostics: Option<&'a mut crate::fx::FxDiagnostics>,
}

fn sync_promoted_rev_tfs(
    slot: usize,
    promoted_ids: &[String],
    twin_doc: &TwinSceneDocument,
    idx_map: &HashMap<String, usize>,
    rev_tfs: &mut HashMap<usize, HashMap<String, (Transform, Transform)>>,
    visual_registry: &mut NodeVisualRegistry,
) {
    for pid in promoted_ids {
        let Some(&idx) = idx_map.get(pid) else {
            continue;
        };
        let pnode = &twin_doc.nodes[idx];
        let p_world = pnode
            .parent_id
            .as_deref()
            .map(str::trim)
            .filter(|id| !id.is_empty() && *id != pnode.id.as_str())
            .and_then(|id| resolve_parent_world_indexed(id, idx_map, twin_doc, rev_tfs.get(&slot)));
        let pair = compute_node_local_and_world_transform(
            pnode,
            p_world,
            &twin_doc.scene_settings.world_origin,
        );
        rev_tfs.entry(slot).or_default().insert(pid.clone(), pair);
        visual_registry.update_terrain_collider_transform(slot, &pnode.id, pair.1.compute_affine());
    }
}

fn spawn_promoted_static_nodes(args: StaticPromotedSpawnArgs<'_, '_, '_>) {
    let Some(twin_doc) = args.board_3d.twin_scene_doc.as_ref() else {
        return;
    };
    let paired_layer_ids = collect_paired_layer_ids(Some(twin_doc));
    let mut spawned_ids: HashSet<&str> = HashSet::new();
    for layer in &args.board_3d.layers {
        if should_spawn_legacy_board_layer(layer, &paired_layer_ids, args.light3d_active) {
            spawned_ids.insert(layer.id.as_str());
        }
    }
    let only_ids: HashSet<&str> = args.promoted_ids.iter().map(String::as_str).collect();
    if only_ids.is_empty() {
        return;
    }
    let material_map: HashMap<&str, &TwinMaterialDef> = twin_doc
        .materials
        .iter()
        .map(|m| (m.id.as_str(), m))
        .collect();
    let render_layer = RenderLayers::layer(args.slot);
    let empty_selected_markers: HashMap<String, Vec<String>> = HashMap::new();
    sync_twin_doc_nodes(TwinDocSyncContext {
        slot: args.slot,
        render_layer: &render_layer,
        twin_doc,
        material_map: &material_map,
        spawned_ids: &spawned_ids,
        is_night: args.is_night,
        light3d_active: args.light3d_active,
        plot_scale: args.plot_scale,
        weather_mods: args.weather_mods,
        is_editor_mode: args.is_editor_mode,
        sel_ids: args.sel_ids,
        hovered_id: args.hovered_id,
        only_spawn_ids: Some(&only_ids),
        commands: args.commands,
        meshes: args.meshes,
        materials: args.materials,
        local_cloud_materials: args.local_cloud_materials,
        binary_hub: args.binary_hub,
        visual_registry: args.visual_registry,
        fx_diagnostics: args.fx_diagnostics,
        static_batch_state: None,
        marker_batch_state: None,
        selected_markers: &empty_selected_markers,
        hovered_marker: None,
    });
}

struct LivePatchApplyArgs<'a, 'cw, 'cs, 'qw, 'qs, 'qt> {
    slot: usize,
    state: &'a TwinSurfaceState,
    twin_id: Option<&'a str>,
    board_3d: &'a BoardLayerStack,
    is_night: bool,
    light3d_active: bool,
    plot_scale: f32,
    weather_mods: SlotSurfaceModifiers,
    sel_ids: &'a [String],
    hovered_id: &'a Option<String>,
    frame_promoted_ids: &'a HashSet<String>,
    commands: &'a mut Commands<'cw, 'cs>,
    meshes: &'a mut Assets<Mesh>,
    materials: &'a mut Assets<StandardMaterial>,
    local_cloud_materials: &'a mut Assets<LocalizedCloudMaterial>,
    existing: &'a Query<'qw, 'qs, (Entity, &'qt TwinSceneEntity)>,
    binary_hub: Option<&'a BinaryAssetHub>,
    visual_registry: &'a mut NodeVisualRegistry,
    fx_diagnostics: Option<&'a mut crate::fx::FxDiagnostics>,
    rev_tfs: &'a mut HashMap<usize, HashMap<String, (Transform, Transform)>>,
    slot_live: &'a mut SlotLiveSyncState,
}

fn ensure_slot_node_index_cache<'a>(
    cache: &'a mut Option<(usize, usize, HashMap<String, usize>)>,
    twin_doc: &TwinSceneDocument,
) -> &'a HashMap<String, usize> {
    let doc_ptr = std::ptr::from_ref(twin_doc) as usize;
    let nodes_len = twin_doc.nodes.len();
    let valid = cache
        .as_ref()
        .is_some_and(|(p, l, _)| *p == doc_ptr && *l == nodes_len);
    if !valid {
        let mut map = HashMap::with_capacity(nodes_len);
        for (i, n) in twin_doc.nodes.iter().enumerate() {
            if !n.id.is_empty() {
                map.entry(n.id.clone()).or_insert(i);
            }
        }
        *cache = Some((doc_ptr, nodes_len, map));
    }
    cache
        .as_ref()
        .map(|(_, _, m)| m)
        .expect("node index cache initialized")
}

fn resolve_parent_world_indexed(
    start_pid: &str,
    idx_map: &HashMap<String, usize>,
    twin_doc: &TwinSceneDocument,
    slot_tfs: Option<&HashMap<String, (Transform, Transform)>>,
) -> Option<Transform> {
    if let Some(tf) = slot_tfs.and_then(|m| m.get(start_pid)).map(|(_, w)| *w) {
        return Some(tf);
    }
    let mut chain: [Option<usize>; 16] = [None; 16];
    let mut len = 0_usize;
    let mut cur_id = Some(start_pid);
    while let Some(id) = cur_id
        && len < chain.len()
    {
        let &idx = idx_map.get(id)?;
        chain[len] = Some(idx);
        len += 1;
        cur_id = twin_doc.nodes[idx]
            .parent_id
            .as_deref()
            .map(str::trim)
            .filter(|pid| !pid.is_empty() && *pid != id);
    }
    let mut acc: Option<Transform> = None;
    for i in (0..len).rev() {
        let idx = chain[i]?;
        let n = &twin_doc.nodes[idx];
        let (_, w) =
            compute_node_local_and_world_transform(n, acc, &twin_doc.scene_settings.world_origin);
        acc = Some(w);
    }
    acc
}

fn is_suppressed_with_ancestors_indexed(
    start_id: &str,
    idx_map: &HashMap<String, usize>,
    twin_doc: &TwinSceneDocument,
    is_night: bool,
) -> bool {
    let world_origin = &twin_doc.scene_settings.world_origin;
    let mut cur = Some(start_id);
    for _ in 0..32 {
        let Some(id) = cur else {
            return false;
        };
        let Some(&idx) = idx_map.get(id) else {
            return false;
        };
        let node = &twin_doc.nodes[idx];
        if !node.visible
            || is_node_night_hidden(node, is_night)
            || !matches_city_origin(node, world_origin)
        {
            return true;
        }
        cur = node
            .parent_id
            .as_deref()
            .filter(|pid| !pid.is_empty() && *pid != node.id);
    }
    false
}

fn apply_pending_live_node_patches(args: LivePatchApplyArgs<'_, '_, '_, '_, '_, '_>) -> bool {
    let Some(twin_doc) = args.board_3d.twin_scene_doc.as_ref() else {
        return false;
    };
    let last_seq = args.slot_live.last_applied_patch_seq;
    let pending = args
        .state
        .collect_live_node_patches_since(last_seq, args.twin_id);
    if pending.is_empty() {
        return false;
    }

    let mut promoted_just_spawned: HashSet<String> = args.frame_promoted_ids.clone();
    let mut newly_split_promoted: Vec<String> = Vec::new();
    if !args.slot_live.static_batches.is_empty() {
        let split_targets: Vec<String> = pending
            .iter()
            .filter(|rec| {
                args.slot_live
                    .static_batches
                    .contains_target(&rec.patch.node_id)
            })
            .map(|rec| rec.patch.node_id.clone())
            .collect();
        if !split_targets.is_empty() {
            let render_layer = RenderLayers::layer(args.slot);
            let promoted = crate::models::static_batch::split_nodes_out_of_static_batch(
                args.slot,
                &split_targets,
                &render_layer,
                args.commands,
                args.meshes,
                args.visual_registry,
                &mut args.slot_live.static_batches,
            );
            if !promoted.is_empty() {
                promoted_just_spawned.extend(promoted.iter().cloned());
                spawn_promoted_static_nodes(StaticPromotedSpawnArgs {
                    slot: args.slot,
                    board_3d: args.board_3d,
                    promoted_ids: &promoted,
                    is_night: args.is_night,
                    light3d_active: args.light3d_active,
                    plot_scale: args.plot_scale,
                    weather_mods: args.weather_mods,
                    is_editor_mode: args.state.doc.mode == RenderMode::Editor,
                    sel_ids: args.sel_ids,
                    hovered_id: args.hovered_id,
                    commands: &mut *args.commands,
                    meshes: &mut *args.meshes,
                    materials: &mut *args.materials,
                    local_cloud_materials: &mut *args.local_cloud_materials,
                    binary_hub: args.binary_hub,
                    visual_registry: args.visual_registry,
                    fx_diagnostics: args.fx_diagnostics,
                });
                newly_split_promoted = promoted;
            }
        }
    }
    if !args.slot_live.marker_batches.is_empty() {
        let marker_targets: Vec<String> = pending
            .iter()
            .filter(|rec| {
                args.slot_live
                    .marker_batches
                    .contains_node_or_ancestor(&rec.patch.node_id)
            })
            .map(|rec| rec.patch.node_id.clone())
            .collect();
        if !marker_targets.is_empty() {
            let render_layer = RenderLayers::layer(args.slot);
            let _ = crate::plotting::markers::split_marker_nodes_out_of_batch(
                &marker_targets,
                crate::plotting::markers::MarkerNodeSplitOptions {
                    spawn_standalone: true,
                    selected_node_ids: args.sel_ids,
                    hovered_node_id: args.hovered_id.as_deref(),
                },
                &mut crate::plotting::markers::MarkerBatchSplitParams {
                    slot: args.slot,
                    render_layer: &render_layer,
                    commands: &mut *args.commands,
                    meshes: &mut *args.meshes,
                    materials: &mut *args.materials,
                    visual_registry: args.visual_registry,
                    state: &mut args.slot_live.marker_batches,
                },
            );
        }
    }

    let idx_map = ensure_slot_node_index_cache(&mut args.slot_live.node_index_cache, twin_doc);
    if !newly_split_promoted.is_empty() {
        sync_promoted_rev_tfs(
            args.slot,
            &newly_split_promoted,
            twin_doc,
            idx_map,
            args.rev_tfs,
            args.visual_registry,
        );
    }
    let mut applied_any = !newly_split_promoted.is_empty();

    for rec in pending {
        let Some(&idx) = idx_map.get(&rec.patch.node_id) else {
            continue;
        };
        let node = &twin_doc.nodes[idx];
        // `GisImagery` and `GisTerrain` bake `scale` / `imagePosition` into mesh geometry and
        // synchronize draping/visibility through `PendingImageryTile` / `PendingGisTerrain` /
        // `GisLayerConfig`. Bypassing resync via `patch_3d_nodes` would explode baked scale,
        // clobber `center_offset`, or let `sync_gis_imagery_terrain_draping` revert visibility.
        if matches!(
            node.kind,
            TwinNodeKind::GisImagery | TwinNodeKind::GisTerrain
        ) || crate::gis::is_gis_layer_folder_node(node)
        {
            args.slot_live.fp_stale_from_live_patch = true;
            return true;
        }
        if rec.visible_seq > last_seq {
            args.slot_live.vis_patched_node_ids.insert(node.id.clone());
        }
        let root_ent = args
            .visual_registry
            .get(args.slot, &node.id)
            .and_then(|r| r.root_entity)
            .filter(|&e| args.existing.get(e).is_ok());

        let suppressed =
            is_suppressed_with_ancestors_indexed(&node.id, idx_map, twin_doc, args.is_night)
                || should_cull_node_for_light3d(args.light3d_active, node.kind);

        let Some(ent) = root_ent else {
            if suppressed || promoted_just_spawned.contains(&node.id) {
                applied_any = true;
                continue;
            }
            args.slot_live.fp_stale_from_live_patch = true;
            return true;
        };

        if rec.transform_seq > last_seq {
            let parent_world = node
                .parent_id
                .as_deref()
                .map(str::trim)
                .filter(|pid| !pid.is_empty() && *pid != node.id.as_str())
                .and_then(|pid| {
                    resolve_parent_world_indexed(
                        pid,
                        idx_map,
                        twin_doc,
                        args.rev_tfs.get(&args.slot),
                    )
                });
            let (next_local, next_world) = compute_node_local_and_world_transform(
                node,
                parent_world,
                &twin_doc.scene_settings.world_origin,
            );
            args.commands.entity(ent).insert(next_local);
            let prev_pair = args
                .rev_tfs
                .get(&args.slot)
                .and_then(|m| m.get(&node.id).copied());
            args.rev_tfs
                .entry(args.slot)
                .or_default()
                .insert(node.id.clone(), (next_local, next_world));
            args.visual_registry.update_terrain_collider_transform(
                args.slot,
                &node.id,
                next_world.compute_affine(),
            );

            let rot_or_scale_changed = match prev_pair {
                Some((_, prev_world)) => {
                    prev_world.rotation.dot(next_world.rotation).abs() < 0.999_999_5
                        || prev_world.scale.distance_squared(next_world.scale) > 1e-10
                }
                None => true,
            };
            if let Some((_, prev_world)) = prev_pair
                && let Some(old_b) = args
                    .visual_registry
                    .get(args.slot, &node.id)
                    .and_then(|r| r.world_bounds)
            {
                let prev_s = prev_world.scale.abs().max(Vec3::splat(1e-4));
                let ratio = next_world.scale.abs() / prev_s;
                let new_center = (Vec3::from_array(old_b.center)
                    + (next_world.translation - prev_world.translation))
                    .to_array();
                let new_size = [
                    (old_b.size[0].abs() * ratio.x).max(0.05),
                    (old_b.size[1].abs() * ratio.y).max(0.05),
                    (old_b.size[2].abs() * ratio.z).max(0.05),
                ];
                args.visual_registry.set_world_bounds(
                    args.slot,
                    &node.id,
                    NodeWorldBounds {
                        center: new_center,
                        size: new_size,
                    },
                );
            }
            let skip_sync = matches!(
                node.kind,
                TwinNodeKind::TransformGroup | TwinNodeKind::SpotLight | TwinNodeKind::PointLight
            );
            if rot_or_scale_changed && !skip_sync {
                args.commands
                    .entity(ent)
                    .insert(crate::models::NeedsBoundsSync {
                        slot: args.slot,
                        node_id: node.id.clone(),
                    });
            }
            applied_any = true;
        }

        if rec.visible_seq > last_seq {
            args.commands.entity(ent).insert(if suppressed {
                Visibility::Hidden
            } else {
                Visibility::Inherited
            });
            applied_any = true;
        }
    }

    if applied_any {
        args.slot_live.fp_stale_from_live_patch = true;
    }
    args.slot_live.last_applied_patch_seq = args.state.live_node_patch_seq();
    false
}

struct TwinDocSyncContext<'a, 'cw, 'cs> {
    slot: usize,
    render_layer: &'a RenderLayers,
    twin_doc: &'a TwinSceneDocument,
    material_map: &'a HashMap<&'a str, &'a TwinMaterialDef>,
    spawned_ids: &'a HashSet<&'a str>,
    is_night: bool,
    light3d_active: bool,
    plot_scale: f32,
    weather_mods: SlotSurfaceModifiers,
    is_editor_mode: bool,
    sel_ids: &'a [String],
    hovered_id: &'a Option<String>,
    only_spawn_ids: Option<&'a HashSet<&'a str>>,
    commands: &'a mut Commands<'cw, 'cs>,
    meshes: &'a mut Assets<Mesh>,
    materials: &'a mut Assets<StandardMaterial>,
    local_cloud_materials: &'a mut Assets<LocalizedCloudMaterial>,
    binary_hub: Option<&'a BinaryAssetHub>,
    visual_registry: &'a mut NodeVisualRegistry,
    fx_diagnostics: Option<&'a mut crate::fx::FxDiagnostics>,
    static_batch_state: Option<&'a mut crate::models::static_batch::SlotStaticBatchState>,
    marker_batch_state: Option<&'a mut crate::plotting::markers::SlotMarkerBatchState>,
    selected_markers: &'a HashMap<String, Vec<String>>,
    hovered_marker: Option<&'a (String, String)>,
}

struct IncrementalLeafContext<'a, 'cw, 'cs, 'qw, 'qs, 'qt> {
    slot: usize,
    board_3d: &'a BoardLayerStack,
    is_night: bool,
    light3d_active: bool,
    plot_scale: f32,
    weather_mods: SlotSurfaceModifiers,
    is_editor_mode: bool,
    sel_ids: &'a [String],
    hovered_id: &'a Option<String>,
    prev_cache: &'a SlotNodeFingerprintCache,
    next_cache: &'a SlotNodeFingerprintCache,
    commands: &'a mut Commands<'cw, 'cs>,
    meshes: &'a mut Assets<Mesh>,
    materials: &'a mut Assets<StandardMaterial>,
    local_cloud_materials: &'a mut Assets<LocalizedCloudMaterial>,
    existing: &'a Query<'qw, 'qs, (Entity, &'qt TwinSceneEntity)>,
    binary_hub: Option<&'a BinaryAssetHub>,
    registry: &'a mut NodeVisualRegistry,
    fx_diagnostics: Option<&'a mut crate::fx::FxDiagnostics>,
    static_batches: Option<&'a mut crate::models::static_batch::SlotStaticBatchState>,
    marker_batches: Option<&'a mut crate::plotting::markers::SlotMarkerBatchState>,
}

fn is_node_or_ancestor_suppressed(
    start_id: &str,
    node_by_id: &HashMap<&str, &TwinSceneNode>,
    is_night: bool,
    world_origin: &TwinWorldOriginSettings,
) -> bool {
    let mut cur = Some(start_id);
    for _ in 0..32 {
        let Some(id) = cur else {
            return false;
        };
        let Some(&node) = node_by_id.get(id) else {
            return false;
        };
        if !node.visible
            || is_node_night_hidden(node, is_night)
            || !matches_city_origin(node, world_origin)
        {
            return true;
        }
        cur = node
            .parent_id
            .as_deref()
            .filter(|pid| !pid.is_empty() && *pid != node.id);
    }
    false
}

struct IncrementalTopology<'a> {
    has_children_ids: &'a HashSet<&'a str>,
    coupled_target_ids: &'a HashSet<&'a str>,
    spawned_ids: &'a HashSet<&'a str>,
    node_by_id: &'a HashMap<&'a str, &'a TwinSceneNode>,
}

fn is_isolated_incremental_leaf(
    node: &TwinSceneNode,
    twin_doc: &TwinSceneDocument,
    topology: &IncrementalTopology<'_>,
    ctx: &IncrementalLeafContext<'_, '_, '_, '_, '_, '_>,
    phase_changed: bool,
) -> bool {
    let IncrementalTopology {
        has_children_ids,
        coupled_target_ids,
        spawned_ids,
        node_by_id,
    } = *topology;
    let phase_only_light = phase_changed
        && matches!(
            node.kind,
            TwinNodeKind::SpotLight | TwinNodeKind::PointLight
        );
    if !phase_only_light
        && !matches!(
            node.kind,
            TwinNodeKind::Primitive
                | TwinNodeKind::ParametricLine
                | TwinNodeKind::InstancedMesh
                | TwinNodeKind::Marker
                | TwinNodeKind::Flyline
                | TwinNodeKind::Fence
                | TwinNodeKind::Pipeline
                | TwinNodeKind::Streamer
                | TwinNodeKind::Polygon
                | TwinNodeKind::Heatmap
                | TwinNodeKind::MilitaryPlot
        )
    {
        return false;
    }
    let cid = node.id.as_str();
    if cid.is_empty()
        || has_children_ids.contains(cid)
        || !node.children.is_empty()
        || coupled_target_ids.contains(cid)
        || spawned_ids.contains(cid)
    {
        return false;
    }
    if crate::plotting::is_delegated_plotting_child(node, &twin_doc.nodes).is_some() {
        return false;
    }
    for forbidden_key in [
        "mapMeshPart",
        "mapVizPart",
        "isMap3d",
        "isMap3dChild",
        "gltfSubMesh",
        "targetMeshId",
        "decalTargetId",
        "roomVolume",
        "room-volume",
        "clip",
        "clippingEnabled",
        "clippingTargetId",
        "clipping_target_id",
        "affect-targets",
        "stateTransitionSec",
        "state-transition-sec",
    ] {
        if node.extra_props.contains_key(forbidden_key) {
            return false;
        }
    }
    if matches!(
        node.extra_props
            .get("kitPieceType")
            .or_else(|| node.extra_props.get("pieceType")),
        Some(TwinPropValue::Str(s))
            if s.eq_ignore_ascii_case("enclosure-wall")
                || s.eq_ignore_ascii_case("ao-region")
                || s.eq_ignore_ascii_case("walk-patrol")
                || s.eq_ignore_ascii_case("decal")
                || s.eq_ignore_ascii_case("water-producer")
                || s.eq_ignore_ascii_case("sky")
    ) {
        return false;
    }
    if matches!(
        &node.payload,
        Some(TwinNodePayload::Primitive { is_room: true, .. })
            | Some(TwinNodePayload::Primitive {
                clipping_target_id: Some(_),
                ..
            })
    ) {
        return false;
    }
    if let Some(pid) = node
        .parent_id
        .as_deref()
        .filter(|p| !p.is_empty() && *p != node.id)
        && let Some(&parent) = node_by_id.get(pid)
    {
        if parent.kind != TwinNodeKind::TransformGroup {
            return false;
        }
        if !is_node_or_ancestor_suppressed(
            pid,
            node_by_id,
            ctx.is_night,
            &twin_doc.scene_settings.world_origin,
        ) && !ctx
            .registry
            .get(ctx.slot, pid)
            .and_then(|r| r.root_entity)
            .is_some_and(|e| ctx.existing.get(e).is_ok())
        {
            return false;
        }
    }
    true
}

fn push_trimmed_target<'d>(set: &mut HashSet<&'d str>, raw: &'d str) {
    let t = raw.trim();
    if !t.is_empty() {
        set.insert(t);
    }
}

/// Zero-despawn in-place update fast path when only `TwinNodeKind::Terrain` node(s) and/or their
/// `pbr-material-proxy` / `terrain-material-layer` descendants changed. Keeps all scene entities
/// (and the terrain's existing high-res mesh handle) alive to completely eliminate canvas flicker
/// during sculpting, smoothing, flattening, hole carving, material-layer painting, and presets.
fn try_in_place_terrain_update(
    ctx: IncrementalLeafContext<'_, '_, '_, '_, '_, '_>,
) -> Option<HashMap<String, (Transform, Transform)>> {
    let twin_doc = ctx.board_3d.twin_scene_doc.as_ref()?;
    if ctx.prev_cache.layers_header_fp != ctx.next_cache.layers_header_fp
        || ctx.prev_cache.doc_header_fp != ctx.next_cache.doc_header_fp
        || ctx.prev_cache.ordered_node_ids != ctx.next_cache.ordered_node_ids
        || ctx.next_cache.node_visual_fps.len() != twin_doc.nodes.len()
    {
        return None;
    }

    let mut node_by_id: HashMap<&str, &TwinSceneNode> =
        HashMap::with_capacity(twin_doc.nodes.len());
    let mut changed_ids: Vec<&str> = Vec::new();
    for node in &twin_doc.nodes {
        if node.id.is_empty() || node_by_id.insert(node.id.as_str(), node).is_some() {
            return None;
        }
        if ctx.prev_cache.node_visual_fps.get(&node.id)
            != ctx.next_cache.node_visual_fps.get(&node.id)
        {
            changed_ids.push(node.id.as_str());
        }
    }
    if changed_ids.is_empty() || changed_ids.len() > 64 {
        return None;
    }

    let mut affected_terrain_ids: HashSet<&str> = HashSet::new();
    let validate_live_terrain = |t_node: &TwinSceneNode| -> Option<Entity> {
        if t_node.kind != TwinNodeKind::Terrain
            || !t_node.visible
            || !matches!(&t_node.payload, Some(TwinNodePayload::Terrain { .. }))
            || should_cull_node_for_light3d(ctx.light3d_active, t_node.kind)
            || is_node_or_ancestor_suppressed(
                t_node.id.as_str(),
                &node_by_id,
                ctx.is_night,
                &twin_doc.scene_settings.world_origin,
            )
            || !t_node.scale.iter().all(|s| !s.is_finite() || *s > 0.0)
        {
            return None;
        }
        ctx.registry
            .get(ctx.slot, t_node.id.as_str())
            .and_then(|r| r.root_entity)
            .filter(|&e| ctx.existing.get(e).is_ok())
    };

    for &cid in &changed_ids {
        if ctx.prev_cache.node_parent_ids.get(cid) != ctx.next_cache.node_parent_ids.get(cid) {
            return None;
        }
        let &node = node_by_id.get(cid)?;
        if node.kind == TwinNodeKind::Terrain {
            validate_live_terrain(node)?;
            affected_terrain_ids.insert(cid);
            continue;
        }
        let is_terrain_layer_meta = node.kind == TwinNodeKind::TransformGroup
            && matches!(
                node.extra_props.get("kitPieceType"),
                Some(TwinPropValue::Str(s))
                    if s == "pbr-material-proxy" || s == "terrain-material-layer"
            );
        if !is_terrain_layer_meta {
            return None;
        }
        let mut cursor = node.parent_id.as_deref().map(str::trim);
        let mut owner_terrain_id: Option<&str> = None;
        for _ in 0..3 {
            let Some(pid) = cursor.filter(|p| !p.is_empty()) else {
                break;
            };
            let Some(&parent) = node_by_id.get(pid) else {
                break;
            };
            if parent.kind == TwinNodeKind::Terrain {
                validate_live_terrain(parent)?;
                owner_terrain_id = Some(parent.id.as_str());
                break;
            }
            if parent.kind == TwinNodeKind::TransformGroup
                && matches!(
                    parent.extra_props.get("kitPieceType"),
                    Some(TwinPropValue::Str(s)) if s == "pbr-material-proxy"
                )
            {
                cursor = parent.parent_id.as_deref().map(str::trim);
                continue;
            }
            break;
        }
        affected_terrain_ids.insert(owner_terrain_id?);
    }

    if affected_terrain_ids.is_empty() {
        return None;
    }

    let next_tfs = compute_slot_root_transforms(ctx.board_3d, ctx.is_night, ctx.light3d_active);
    let mut updates: Vec<(&TwinSceneNode, Entity, Transform, Transform)> =
        Vec::with_capacity(affected_terrain_ids.len());
    for tid in &affected_terrain_ids {
        let &node = node_by_id.get(tid)?;
        let entity = validate_live_terrain(node)?;
        let &(local_tf, world_tf) = next_tfs.get(*tid)?;
        updates.push((node, entity, local_tf, world_tf));
    }

    let material_map: HashMap<&str, &TwinMaterialDef> = twin_doc
        .materials
        .iter()
        .map(|m| (m.id.as_str(), m))
        .collect();
    let render_layer = RenderLayers::layer(ctx.slot);
    let IncrementalLeafContext {
        slot,
        is_night,
        plot_scale,
        weather_mods,
        sel_ids,
        hovered_id,
        commands,
        meshes,
        materials,
        binary_hub,
        registry,
        mut fx_diagnostics,
        ..
    } = ctx;

    for (node, entity, local_transform, world_transform) in updates {
        let paired_src_id = match node.extra_props.get("sourceLayerId") {
            Some(TwinPropValue::Str(s)) if !s.is_empty() => Some(s.as_str()),
            _ => None,
        };
        let selected = sel_ids
            .iter()
            .any(|id| id == &node.id || paired_src_id == Some(id.as_str()));
        let hovered = !selected
            && hovered_id
                .as_deref()
                .is_some_and(|h| h == node.id.as_str() || paired_src_id == Some(h));
        let mut spawn_ctx = NodeSpawnContext {
            slot,
            render_layer: render_layer.clone(),
            twin_doc,
            material_map: &material_map,
            node,
            local_transform,
            world_transform,
            parent_entity: None,
            is_night,
            plot_scale,
            weather_mods,
            selected,
            hovered,
            commands,
            meshes,
            materials,
            binary_hub,
            visual_registry: registry,
            fx_diagnostics: fx_diagnostics.as_deref_mut(),
        };
        if !crate::materials::terrain::queue_terrain_in_place_update(entity, &mut spawn_ctx) {
            return None;
        }
    }

    Some(next_tfs)
}

fn node_references_changed_material<'a>(
    node: &'a TwinSceneNode,
    changed_materials: &HashSet<&str>,
) -> Option<&'a str> {
    if let Some(mid) = node.material_id.as_deref()
        && changed_materials.contains(mid)
    {
        return Some(mid);
    }
    if let Some(TwinNodePayload::MaterialBrush {
        target_material_id: Some(tid),
        ..
    }) = &node.payload
        && changed_materials.contains(tid.as_str())
    {
        return Some(tid.as_str());
    }
    for key in ["materialId", "waterMaterialId", "nonWaterMaterialId"] {
        if let Some(TwinPropValue::Str(mid)) = node.extra_props.get(key)
            && changed_materials.contains(mid.as_str())
        {
            return Some(mid.as_str());
        }
    }
    for key in ["strokeMaterialIds", "boundMaterialIds"] {
        if let Some(TwinPropValue::StrList(list)) = node.extra_props.get(key) {
            for mid in list {
                if changed_materials.contains(mid.as_str()) {
                    return Some(mid.as_str());
                }
            }
        }
    }
    None
}

fn resolve_water_family_owner<'a>(
    node: &'a TwinSceneNode,
    node_by_id: &HashMap<&'a str, &'a TwinSceneNode>,
) -> Option<&'a TwinSceneNode> {
    let mut cursor = node.parent_id.as_deref().map(str::trim);
    for _ in 0..3 {
        let pid = cursor.filter(|p| !p.is_empty())?;
        let &parent = node_by_id.get(pid)?;
        if matches!(
            parent.kind,
            TwinNodeKind::Water | TwinNodeKind::ShallowWater | TwinNodeKind::MaterialBrush
        ) {
            return Some(parent);
        }
        if parent.kind == TwinNodeKind::TransformGroup
            && matches!(
                parent.extra_props.get("kitPieceType"),
                Some(TwinPropValue::Str(s)) if s == "pbr-material-proxy"
            )
        {
            cursor = parent.parent_id.as_deref().map(str::trim);
            continue;
        }
        break;
    }
    None
}

/// Zero-despawn in-place update fast path when only water-family nodes (`Water`, `ShallowWater`,
/// `water-producer`, `MaterialBrush`, and their `pbr-material-proxy` / `terrain-material-layer`
/// children) and/or their `TwinMaterialKind::Water` / `MaterialBrush` materials changed.
///
/// Mutates live meshes, water uniforms, shallow-water simulation parameters, and material brush
/// splats on the exact same `Entity` IDs to eliminate all canvas flicker while editing water.
#[allow(clippy::too_many_lines)]
fn try_in_place_water_update(
    ctx: IncrementalLeafContext<'_, '_, '_, '_, '_, '_>,
) -> Option<HashMap<String, (Transform, Transform)>> {
    let twin_doc = ctx.board_3d.twin_scene_doc.as_ref()?;
    if ctx.prev_cache.layers_header_fp != ctx.next_cache.layers_header_fp
        || ctx.prev_cache.origin_header_fp != ctx.next_cache.origin_header_fp
        || ctx.prev_cache.ordered_node_ids != ctx.next_cache.ordered_node_ids
        || ctx.prev_cache.ordered_material_ids != ctx.next_cache.ordered_material_ids
        || ctx.next_cache.node_visual_fps.len() != twin_doc.nodes.len()
        || ctx.next_cache.material_fps.len() != twin_doc.materials.len()
    {
        return None;
    }

    let mut material_map: HashMap<&str, &TwinMaterialDef> =
        HashMap::with_capacity(twin_doc.materials.len());
    let mut changed_material_ids: HashSet<&str> = HashSet::new();
    for mat in &twin_doc.materials {
        if mat.id.is_empty() || material_map.insert(mat.id.as_str(), mat).is_some() {
            return None;
        }
        if ctx.prev_cache.material_fps.get(&mat.id) != ctx.next_cache.material_fps.get(&mat.id) {
            changed_material_ids.insert(mat.id.as_str());
        }
    }

    let mut node_by_id: HashMap<&str, &TwinSceneNode> =
        HashMap::with_capacity(twin_doc.nodes.len());
    let mut changed_node_ids: Vec<&str> = Vec::new();
    for node in &twin_doc.nodes {
        if node.id.is_empty() || node_by_id.insert(node.id.as_str(), node).is_some() {
            return None;
        }
        if ctx.prev_cache.node_visual_fps.get(&node.id)
            != ctx.next_cache.node_visual_fps.get(&node.id)
        {
            changed_node_ids.push(node.id.as_str());
        }
    }

    if (changed_material_ids.is_empty() && changed_node_ids.is_empty())
        || changed_node_ids.len() > 64
        || changed_material_ids.len() > 32
    {
        return None;
    }

    let validate_live_entity = |node: &TwinSceneNode| -> Option<Entity> {
        let ancestor_suppressed = node
            .parent_id
            .as_deref()
            .map(str::trim)
            .filter(|pid| !pid.is_empty() && *pid != node.id.as_str())
            .is_some_and(|pid| {
                is_node_or_ancestor_suppressed(
                    pid,
                    &node_by_id,
                    ctx.is_night,
                    &twin_doc.scene_settings.world_origin,
                )
            });
        if should_cull_node_for_light3d(ctx.light3d_active, node.kind)
            || ancestor_suppressed
            || !matches_city_origin(node, &twin_doc.scene_settings.world_origin)
            || !node.scale.iter().all(|s| !s.is_finite() || *s > 0.0)
        {
            return None;
        }
        ctx.registry
            .get(ctx.slot, node.id.as_str())
            .and_then(|r| r.root_entity)
            .filter(|&e| ctx.existing.get(e).is_ok())
    };

    let mut affected_water_ids: HashSet<&str> = HashSet::new();
    let mut affected_shallow_ids: HashSet<&str> = HashSet::new();
    let mut affected_brush_ids: HashSet<&str> = HashSet::new();
    let mut affected_water_prim_ids: HashSet<&str> = HashSet::new();
    let mut affected_producer_ids: HashSet<&str> = HashSet::new();

    if !changed_material_ids.is_empty() {
        let mut matched_changed_mats: HashSet<&str> = HashSet::new();
        for node in &twin_doc.nodes {
            let Some(ref_mid) = node_references_changed_material(node, &changed_material_ids)
            else {
                continue;
            };
            let &mat_def = material_map.get(ref_mid)?;
            let is_water_mat = mat_def.kind == digitaltwin_scene::TwinMaterialKind::Water;
            matched_changed_mats.insert(ref_mid);
            match node.kind {
                TwinNodeKind::Water => {
                    if !matches!(&node.payload, Some(TwinNodePayload::Water { .. })) {
                        return None;
                    }
                    validate_live_entity(node)?;
                    affected_water_ids.insert(node.id.as_str());
                }
                TwinNodeKind::ShallowWater => {
                    if !matches!(&node.payload, Some(TwinNodePayload::ShallowWater { .. })) {
                        return None;
                    }
                    validate_live_entity(node)?;
                    affected_shallow_ids.insert(node.id.as_str());
                }
                TwinNodeKind::MaterialBrush => {
                    if !matches!(&node.payload, Some(TwinNodePayload::MaterialBrush { .. })) {
                        return None;
                    }
                    validate_live_entity(node)?;
                    affected_brush_ids.insert(node.id.as_str());
                }
                TwinNodeKind::Primitive if is_water_mat => {
                    validate_live_entity(node)?;
                    affected_water_prim_ids.insert(node.id.as_str());
                }
                TwinNodeKind::TransformGroup
                    if matches!(
                        node.extra_props.get("kitPieceType"),
                        Some(TwinPropValue::Str(s))
                            if s == "pbr-material-proxy" || s == "terrain-material-layer"
                    ) =>
                {
                    let owner = resolve_water_family_owner(node, &node_by_id)?;
                    validate_live_entity(owner)?;
                    match owner.kind {
                        TwinNodeKind::Water => {
                            affected_water_ids.insert(owner.id.as_str());
                        }
                        TwinNodeKind::ShallowWater => {
                            affected_shallow_ids.insert(owner.id.as_str());
                        }
                        TwinNodeKind::MaterialBrush => {
                            affected_brush_ids.insert(owner.id.as_str());
                        }
                        _ => return None,
                    }
                }
                _ => return None,
            }
        }
        // Only permit unreferenced changed materials when they are Water materials (e.g. edited
        // in the Material Library before binding); any unreferenced non-water material falls back.
        for &mid in &changed_material_ids {
            if !matched_changed_mats.contains(mid)
                && material_map
                    .get(mid)
                    .is_none_or(|m| m.kind != digitaltwin_scene::TwinMaterialKind::Water)
            {
                return None;
            }
        }
    }

    for &cid in &changed_node_ids {
        if ctx.prev_cache.node_parent_ids.get(cid) != ctx.next_cache.node_parent_ids.get(cid) {
            return None;
        }
        let &node = node_by_id.get(cid)?;
        match node.kind {
            TwinNodeKind::Water => {
                if !matches!(&node.payload, Some(TwinNodePayload::Water { .. })) {
                    return None;
                }
                validate_live_entity(node)?;
                affected_water_ids.insert(cid);
            }
            TwinNodeKind::ShallowWater => {
                if !matches!(&node.payload, Some(TwinNodePayload::ShallowWater { .. })) {
                    return None;
                }
                validate_live_entity(node)?;
                affected_shallow_ids.insert(cid);
            }
            TwinNodeKind::MaterialBrush => {
                if !matches!(&node.payload, Some(TwinNodePayload::MaterialBrush { .. })) {
                    return None;
                }
                validate_live_entity(node)?;
                affected_brush_ids.insert(cid);
            }
            TwinNodeKind::TransformGroup
                if matches!(
                    node.extra_props
                        .get("kitPieceType")
                        .or_else(|| node.extra_props.get("pieceType")),
                    Some(TwinPropValue::Str(s)) if s.eq_ignore_ascii_case("water-producer")
                ) =>
            {
                validate_live_entity(node)?;
                affected_producer_ids.insert(cid);
                if let Some(pid) = node.parent_id.as_deref().map(str::trim)
                    && let Some(&parent) = node_by_id.get(pid)
                    && parent.kind == TwinNodeKind::ShallowWater
                {
                    validate_live_entity(parent)?;
                    affected_shallow_ids.insert(parent.id.as_str());
                }
            }
            TwinNodeKind::TransformGroup
                if matches!(
                    node.extra_props.get("kitPieceType"),
                    Some(TwinPropValue::Str(s))
                        if s == "pbr-material-proxy" || s == "terrain-material-layer"
                ) =>
            {
                let owner = resolve_water_family_owner(node, &node_by_id)?;
                validate_live_entity(owner)?;
                match owner.kind {
                    TwinNodeKind::Water => {
                        affected_water_ids.insert(owner.id.as_str());
                    }
                    TwinNodeKind::ShallowWater => {
                        affected_shallow_ids.insert(owner.id.as_str());
                    }
                    TwinNodeKind::MaterialBrush => {
                        affected_brush_ids.insert(owner.id.as_str());
                    }
                    _ => return None,
                }
            }
            _ => return None,
        }
    }

    if affected_water_ids.is_empty()
        && affected_shallow_ids.is_empty()
        && affected_brush_ids.is_empty()
        && affected_water_prim_ids.is_empty()
        && affected_producer_ids.is_empty()
    {
        if changed_material_ids.is_empty() {
            return None;
        }
        // Unreferenced water material edited in library: no 3D entity needs respawning.
        return Some(compute_slot_root_transforms(
            ctx.board_3d,
            ctx.is_night,
            ctx.light3d_active,
        ));
    }

    let next_tfs = compute_slot_root_transforms(ctx.board_3d, ctx.is_night, ctx.light3d_active);
    let resolve_node_tfs = |node: &TwinSceneNode| -> Option<(Transform, Transform)> {
        if let Some(&pair) = next_tfs.get(node.id.as_str()) {
            return Some(pair);
        }
        if node.visible && !is_node_night_hidden(node, ctx.is_night) {
            return None;
        }
        // Hidden/night-culled water leaf still updates its live entity's Visibility::Hidden in place.
        let rot = Quat::from_euler(
            EulerRot::YXZ,
            node.rotation_deg[1].to_radians(),
            node.rotation_deg[0].to_radians(),
            node.rotation_deg[2].to_radians(),
        );
        let local_tf = Transform::from_translation(Vec3::from_array(node.position))
            .with_rotation(rot)
            .with_scale(Vec3::new(
                if node.scale[0].is_finite() && node.scale[0].abs() > 1e-4 {
                    node.scale[0]
                } else {
                    1.0
                },
                if node.scale[1].is_finite() && node.scale[1].abs() > 1e-4 {
                    node.scale[1]
                } else {
                    1.0
                },
                if node.scale[2].is_finite() && node.scale[2].abs() > 1e-4 {
                    node.scale[2]
                } else {
                    1.0
                },
            ));
        let parent_world = node
            .parent_id
            .as_deref()
            .map(str::trim)
            .filter(|pid| !pid.is_empty() && *pid != node.id.as_str())
            .and_then(|pid| next_tfs.get(pid).map(|(_, w)| *w))
            .unwrap_or(Transform::IDENTITY);
        Some((local_tf, parent_world * local_tf))
    };

    let mut water_updates: Vec<(&TwinSceneNode, Entity, Transform, Transform)> =
        Vec::with_capacity(affected_water_ids.len());
    for wid in &affected_water_ids {
        let &node = node_by_id.get(wid)?;
        let entity = validate_live_entity(node)?;
        let (local_tf, world_tf) = resolve_node_tfs(node)?;
        water_updates.push((node, entity, local_tf, world_tf));
    }
    let mut shallow_updates: Vec<(&TwinSceneNode, Entity, Transform, Transform)> =
        Vec::with_capacity(affected_shallow_ids.len());
    for sid in &affected_shallow_ids {
        let &node = node_by_id.get(sid)?;
        let entity = validate_live_entity(node)?;
        let (local_tf, world_tf) = resolve_node_tfs(node)?;
        shallow_updates.push((node, entity, local_tf, world_tf));
    }
    let mut brush_updates: Vec<(&TwinSceneNode, Entity, Transform, Transform)> =
        Vec::with_capacity(affected_brush_ids.len());
    for bid in &affected_brush_ids {
        let &node = node_by_id.get(bid)?;
        let entity = validate_live_entity(node)?;
        let (local_tf, world_tf) = resolve_node_tfs(node)?;
        brush_updates.push((node, entity, local_tf, world_tf));
    }
    let mut prim_updates: Vec<(&TwinSceneNode, Entity)> =
        Vec::with_capacity(affected_water_prim_ids.len());
    for pid in &affected_water_prim_ids {
        let &node = node_by_id.get(pid)?;
        let entity = validate_live_entity(node)?;
        prim_updates.push((node, entity));
    }
    let mut producer_updates: Vec<(&TwinSceneNode, Entity, Transform, Transform)> =
        Vec::with_capacity(affected_producer_ids.len());
    for prod_id in &affected_producer_ids {
        let &node = node_by_id.get(prod_id)?;
        let entity = validate_live_entity(node)?;
        let (local_tf, world_tf) = resolve_node_tfs(node)?;
        producer_updates.push((node, entity, local_tf, world_tf));
    }

    let render_layer = RenderLayers::layer(ctx.slot);
    let IncrementalLeafContext {
        slot,
        is_night,
        plot_scale,
        weather_mods,
        sel_ids,
        hovered_id,
        commands,
        meshes,
        materials,
        binary_hub,
        registry,
        mut fx_diagnostics,
        ..
    } = ctx;

    for (node, entity, local_transform, world_transform) in water_updates {
        let paired_src_id = match node.extra_props.get("sourceLayerId") {
            Some(TwinPropValue::Str(s)) if !s.is_empty() => Some(s.as_str()),
            _ => None,
        };
        let selected = sel_ids
            .iter()
            .any(|id| id == &node.id || paired_src_id == Some(id.as_str()));
        let hovered = !selected
            && hovered_id
                .as_deref()
                .is_some_and(|h| h == node.id.as_str() || paired_src_id == Some(h));
        let mut spawn_ctx = NodeSpawnContext {
            slot,
            render_layer: render_layer.clone(),
            twin_doc,
            material_map: &material_map,
            node,
            local_transform,
            world_transform,
            parent_entity: None,
            is_night,
            plot_scale,
            weather_mods,
            selected,
            hovered,
            commands,
            meshes,
            materials,
            binary_hub,
            visual_registry: registry,
            fx_diagnostics: fx_diagnostics.as_deref_mut(),
        };
        if !crate::materials::water::queue_water_in_place_update(entity, &mut spawn_ctx) {
            return None;
        }
    }

    for (node, entity, local_transform, world_transform) in shallow_updates {
        let paired_src_id = match node.extra_props.get("sourceLayerId") {
            Some(TwinPropValue::Str(s)) if !s.is_empty() => Some(s.as_str()),
            _ => None,
        };
        let selected = sel_ids
            .iter()
            .any(|id| id == &node.id || paired_src_id == Some(id.as_str()));
        let hovered = !selected
            && hovered_id
                .as_deref()
                .is_some_and(|h| h == node.id.as_str() || paired_src_id == Some(h));
        let mut spawn_ctx = NodeSpawnContext {
            slot,
            render_layer: render_layer.clone(),
            twin_doc,
            material_map: &material_map,
            node,
            local_transform,
            world_transform,
            parent_entity: None,
            is_night,
            plot_scale,
            weather_mods,
            selected,
            hovered,
            commands,
            meshes,
            materials,
            binary_hub,
            visual_registry: registry,
            fx_diagnostics: fx_diagnostics.as_deref_mut(),
        };
        if !crate::materials::shallow_water::queue_shallow_water_in_place_update(
            entity,
            &mut spawn_ctx,
        ) {
            return None;
        }
    }

    for (node, entity, local_transform, world_transform) in brush_updates {
        let paired_src_id = match node.extra_props.get("sourceLayerId") {
            Some(TwinPropValue::Str(s)) if !s.is_empty() => Some(s.as_str()),
            _ => None,
        };
        let selected = sel_ids
            .iter()
            .any(|id| id == &node.id || paired_src_id == Some(id.as_str()));
        let hovered = !selected
            && hovered_id
                .as_deref()
                .is_some_and(|h| h == node.id.as_str() || paired_src_id == Some(h));
        let mut spawn_ctx = NodeSpawnContext {
            slot,
            render_layer: render_layer.clone(),
            twin_doc,
            material_map: &material_map,
            node,
            local_transform,
            world_transform,
            parent_entity: None,
            is_night,
            plot_scale,
            weather_mods,
            selected,
            hovered,
            commands,
            meshes,
            materials,
            binary_hub,
            visual_registry: registry,
            fx_diagnostics: fx_diagnostics.as_deref_mut(),
        };
        if !crate::materials::terrain::queue_material_brush_in_place_update(entity, &mut spawn_ctx)
        {
            return None;
        }
    }

    for (node, entity) in prim_updates {
        let mat_def = node
            .material_id
            .as_deref()
            .and_then(|id| material_map.get(id).copied());
        crate::materials::water::queue_water_material_only_update(
            entity,
            mat_def,
            node,
            digitaltwin_scene::TwinWaterKind::Lake,
            digitaltwin_scene::TwinWaterWaveKind::Gerstner,
            1.0,
            is_night,
            binary_hub,
            commands,
        );
    }

    for (node, entity, local_transform, world_transform) in producer_updates {
        let mut ecmd = commands.entity(entity);
        let vis = if node.visible {
            Visibility::Inherited
        } else {
            Visibility::Hidden
        };
        ecmd.insert((local_transform, vis));
        crate::plotting::attach_trigger_target_if_needed(&mut ecmd, slot, "", node);
        let (w, d) = match node.extra_props.get("water-produce-range-size") {
            Some(TwinPropValue::FloatList(v)) if v.len() >= 2 => {
                ((v[0] as f32).abs().max(0.25), (v[1] as f32).abs().max(0.25))
            }
            _ => (10.0, 10.0),
        };
        let scale = world_transform.scale.abs();
        registry.set_world_bounds(
            slot,
            &node.id,
            NodeWorldBounds {
                center: world_transform.translation.into(),
                size: [
                    (w * scale.x).max(0.25),
                    (1.0 * scale.y).max(0.25),
                    (d * scale.z).max(0.25),
                ],
            },
        );
    }

    Some(next_tfs)
}

/// Zero-despawn in-place update fast path when only `SpotLight`, `PointLight`, `灯光`
/// (`volumetric-layer`), `AO区域` (`ao-region`), `功能区域` (`functionalAreas`), and/or
/// `TwinMaterialKind::AoRegion` materials changed.
///
/// Preserves every root `Entity` ID and keeps all sibling 3D models, terrain, water, and sky
/// untouched so light/AO slider drags and gizmo manipulations produce zero canvas flicker.
#[allow(clippy::too_many_lines)]
fn try_in_place_scene_lights_and_ao_update(
    ctx: IncrementalLeafContext<'_, '_, '_, '_, '_, '_>,
) -> Option<HashMap<String, (Transform, Transform)>> {
    let twin_doc = ctx.board_3d.twin_scene_doc.as_ref()?;
    if ctx.prev_cache.layers_header_fp != ctx.next_cache.layers_header_fp
        || ctx.prev_cache.origin_header_fp != ctx.next_cache.origin_header_fp
        || ctx.prev_cache.ordered_node_ids != ctx.next_cache.ordered_node_ids
        || ctx.prev_cache.ordered_material_ids != ctx.next_cache.ordered_material_ids
        || ctx.next_cache.node_visual_fps.len() != twin_doc.nodes.len()
        || ctx.next_cache.material_fps.len() != twin_doc.materials.len()
    {
        return None;
    }

    let mut material_map: HashMap<&str, &TwinMaterialDef> =
        HashMap::with_capacity(twin_doc.materials.len());
    let mut changed_material_ids: HashSet<&str> = HashSet::new();
    for mat in &twin_doc.materials {
        if mat.id.is_empty() || material_map.insert(mat.id.as_str(), mat).is_some() {
            return None;
        }
        if ctx.prev_cache.material_fps.get(&mat.id) != ctx.next_cache.material_fps.get(&mat.id) {
            if mat.kind != digitaltwin_scene::TwinMaterialKind::AoRegion {
                return None;
            }
            changed_material_ids.insert(mat.id.as_str());
        }
    }

    let mut node_by_id: HashMap<&str, &TwinSceneNode> =
        HashMap::with_capacity(twin_doc.nodes.len());
    let mut changed_node_ids: Vec<&str> = Vec::new();
    for node in &twin_doc.nodes {
        if node.id.is_empty() || node_by_id.insert(node.id.as_str(), node).is_some() {
            return None;
        }
        if ctx.prev_cache.node_visual_fps.get(&node.id)
            != ctx.next_cache.node_visual_fps.get(&node.id)
        {
            changed_node_ids.push(node.id.as_str());
        }
    }

    if (changed_material_ids.is_empty() && changed_node_ids.is_empty())
        || changed_node_ids.len() > 64
        || changed_material_ids.len() > 32
    {
        return None;
    }

    let is_lights_folder = |n: &TwinSceneNode| -> bool {
        n.kind == TwinNodeKind::TransformGroup
            && (n.id == "group-lights"
                || matches!(
                    n.extra_props.get("folderRole"),
                    Some(TwinPropValue::Str(s)) if s == "lights"
                )
                || matches!(
                    n.extra_props.get("kitPieceType"),
                    Some(TwinPropValue::Str(s)) if s == "volumetric-layer"
                ))
    };
    let is_functional_areas_folder = |n: &TwinSceneNode| -> bool {
        n.kind == TwinNodeKind::TransformGroup
            && (n.id == "group-functional-areas"
                || matches!(
                    n.extra_props.get("folderRole"),
                    Some(TwinPropValue::Str(s)) if s == "functionalAreas"
                ))
    };
    let is_ao_region_node = |n: &TwinSceneNode| -> bool {
        n.kind == TwinNodeKind::TransformGroup
            && matches!(
                n.extra_props
                    .get("kitPieceType")
                    .or_else(|| n.extra_props.get("pieceType")),
                Some(TwinPropValue::Str(s)) if s.eq_ignore_ascii_case("ao-region")
            )
    };

    let mut affected_light_ids: HashSet<&str> = HashSet::new();
    let mut affected_ao_ids: HashSet<&str> = HashSet::new();
    let mut affected_folder_ids: HashSet<&str> = HashSet::new();

    for &cid in &changed_node_ids {
        if ctx.prev_cache.node_parent_ids.get(cid) != ctx.next_cache.node_parent_ids.get(cid) {
            return None;
        }
        let &node = node_by_id.get(cid)?;
        if matches!(
            node.kind,
            TwinNodeKind::SpotLight | TwinNodeKind::PointLight
        ) {
            affected_light_ids.insert(cid);
        } else if is_lights_folder(node) {
            affected_folder_ids.insert(cid);
            for candidate in &twin_doc.nodes {
                if matches!(
                    candidate.kind,
                    TwinNodeKind::SpotLight | TwinNodeKind::PointLight
                ) {
                    affected_light_ids.insert(candidate.id.as_str());
                }
            }
        } else if is_ao_region_node(node) {
            affected_ao_ids.insert(cid);
        } else if is_functional_areas_folder(node) {
            affected_folder_ids.insert(cid);
            for candidate in &twin_doc.nodes {
                if is_ao_region_node(candidate) {
                    affected_ao_ids.insert(candidate.id.as_str());
                }
            }
        } else if crate::gis::is_gis_layer_folder_node(node) {
            // `GIS层` (`地图滤镜`, `显示线框`, `地球颜色`, `估算法向`, `启用阴影`, `启用分割线`)
            // is synchronized live via `NodeVisualRegistry::gis_layer_config`, so keep sibling
            // terrain/imagery entities alive without despawn flicker when `group-gis` already exists.
            affected_folder_ids.insert(cid);
        } else {
            return None;
        }
    }

    let validate_live_entity = |node: &TwinSceneNode| -> Option<Entity> {
        if should_cull_node_for_light3d(ctx.light3d_active, node.kind)
            || !matches_city_origin(node, &twin_doc.scene_settings.world_origin)
            || !node.scale.iter().all(|s| !s.is_finite() || *s > 0.0)
        {
            return None;
        }
        ctx.registry
            .get(ctx.slot, node.id.as_str())
            .and_then(|r| r.root_entity)
            .filter(|&e| ctx.existing.get(e).is_ok())
    };

    let next_tfs = compute_slot_root_transforms(ctx.board_3d, ctx.is_night, ctx.light3d_active);
    let resolve_node_tfs = |node: &TwinSceneNode| -> (Transform, Transform) {
        if let Some(&pair) = next_tfs.get(node.id.as_str()) {
            return pair;
        }
        let rot = Quat::from_euler(
            EulerRot::YXZ,
            node.rotation_deg[1].to_radians(),
            node.rotation_deg[0].to_radians(),
            node.rotation_deg[2].to_radians(),
        );
        let local_tf = Transform::from_translation(Vec3::from_array(node.position))
            .with_rotation(rot)
            .with_scale(Vec3::new(
                if node.scale[0].is_finite() && node.scale[0].abs() > 1e-4 {
                    node.scale[0]
                } else {
                    1.0
                },
                if node.scale[1].is_finite() && node.scale[1].abs() > 1e-4 {
                    node.scale[1]
                } else {
                    1.0
                },
                if node.scale[2].is_finite() && node.scale[2].abs() > 1e-4 {
                    node.scale[2]
                } else {
                    1.0
                },
            ));
        let parent_world = node
            .parent_id
            .as_deref()
            .map(str::trim)
            .filter(|pid| !pid.is_empty() && *pid != node.id.as_str())
            .and_then(|pid| next_tfs.get(pid).map(|(_, w)| *w))
            .unwrap_or(Transform::IDENTITY);
        (local_tf, parent_world * local_tf)
    };

    let mut folder_updates: Vec<(&TwinSceneNode, Entity, Transform)> =
        Vec::with_capacity(affected_folder_ids.len());
    for fid in &affected_folder_ids {
        let &node = node_by_id.get(fid)?;
        let entity = validate_live_entity(node)?;
        let (local_tf, _) = resolve_node_tfs(node);
        folder_updates.push((node, entity, local_tf));
    }

    let mut light_updates: Vec<(&TwinSceneNode, Entity, Transform, Transform)> =
        Vec::with_capacity(affected_light_ids.len());
    for lid in &affected_light_ids {
        let &node = node_by_id.get(lid)?;
        let entity = validate_live_entity(node)?;
        let (local_tf, world_tf) = resolve_node_tfs(node);
        light_updates.push((node, entity, local_tf, world_tf));
    }

    let mut ao_updates: Vec<(&TwinSceneNode, Entity, Transform, Transform)> =
        Vec::with_capacity(affected_ao_ids.len());
    for aid in &affected_ao_ids {
        let &node = node_by_id.get(aid)?;
        let entity = validate_live_entity(node)?;
        let (local_tf, world_tf) = resolve_node_tfs(node);
        ao_updates.push((node, entity, local_tf, world_tf));
    }

    let render_layer = RenderLayers::layer(ctx.slot);
    let IncrementalLeafContext {
        slot,
        is_night,
        plot_scale,
        weather_mods,
        is_editor_mode,
        sel_ids,
        hovered_id,
        commands,
        meshes,
        materials,
        binary_hub,
        registry,
        mut fx_diagnostics,
        ..
    } = ctx;

    for (node, entity, local_tf) in folder_updates {
        let gis_enabled = !crate::gis::is_gis_layer_folder_node(node)
            || crate::node_props::prop_bool(node, &["enable", "enabled"], true);
        let vis = if node.visible && gis_enabled {
            Visibility::Inherited
        } else {
            Visibility::Hidden
        };
        commands.entity(entity).insert((local_tf, vis));
    }

    for (node, entity, local_transform, world_transform) in light_updates {
        let paired_src_id = match node.extra_props.get("sourceLayerId") {
            Some(TwinPropValue::Str(s)) if !s.is_empty() => Some(s.as_str()),
            _ => None,
        };
        let selected = sel_ids
            .iter()
            .any(|id| id == &node.id || paired_src_id == Some(id.as_str()));
        let hovered = !selected
            && hovered_id
                .as_deref()
                .is_some_and(|h| h == node.id.as_str() || paired_src_id == Some(h));
        let mut spawn_ctx = NodeSpawnContext {
            slot,
            render_layer: render_layer.clone(),
            twin_doc,
            material_map: &material_map,
            node,
            local_transform,
            world_transform,
            parent_entity: None,
            is_night,
            plot_scale,
            weather_mods,
            selected,
            hovered,
            commands,
            meshes,
            materials,
            binary_hub,
            visual_registry: registry,
            fx_diagnostics: fx_diagnostics.as_deref_mut(),
        };
        if !crate::fx::queue_light_node_in_place_update(entity, &mut spawn_ctx) {
            return None;
        }
        registry.set_world_bounds(
            slot,
            &node.id,
            NodeWorldBounds {
                center: world_transform.translation.into(),
                size: [1.2, 1.2, 1.2],
            },
        );
    }

    for (node, entity, local_transform, world_transform) in ao_updates {
        let ancestor_hidden = node
            .parent_id
            .as_deref()
            .and_then(|pid| node_by_id.get(pid))
            .is_some_and(|p| !p.visible);
        let vis = if node.visible && !ancestor_hidden {
            Visibility::Inherited
        } else {
            Visibility::Hidden
        };
        commands.entity(entity).insert((local_transform, vis));
        let old_children = registry
            .get(slot, &node.id)
            .map(|r| r.child_entities.clone())
            .unwrap_or_default();
        for old_child in old_children {
            commands.entity(old_child).despawn();
        }
        registry.set_children(slot, &node.id, Vec::new());

        let [sx, sy, sz] = match node.extra_props.get("size") {
            Some(TwinPropValue::Vec3(v)) => [v[0], v[1], v[2]],
            Some(TwinPropValue::FloatList(v)) if v.len() >= 3 => {
                [v[0] as f32, v[1] as f32, v[2] as f32]
            }
            _ => [100.0, 100.0, 100.0],
        };
        if node.visible && !ancestor_hidden {
            let enabled = match node
                .extra_props
                .get("enabled")
                .or_else(|| node.extra_props.get("enable"))
            {
                Some(TwinPropValue::Bool(b)) => *b,
                _ => true,
            };
            let source_layer_id = match node.extra_props.get("sourceLayerId") {
                Some(TwinPropValue::Str(s)) if !s.is_empty() => Some(s.clone()),
                _ => None,
            };
            let selected = sel_ids
                .iter()
                .any(|id| id == &node.id || source_layer_id.as_deref() == Some(id.as_str()));
            let helper_alpha = if enabled { 0.035 } else { 0.012 };
            let helper_vis = if is_editor_mode && selected {
                Visibility::Inherited
            } else {
                Visibility::Hidden
            };
            let helper_e = commands
                .spawn((
                    Mesh3d(meshes.add(Cuboid::new(
                        sx.abs().max(0.1),
                        sy.abs().max(0.1),
                        sz.abs().max(0.1),
                    ))),
                    MeshMaterial3d(materials.add(StandardMaterial {
                        base_color: Color::srgba(0.95, 0.72, 0.28, helper_alpha),
                        unlit: true,
                        alpha_mode: AlphaMode::Blend,
                        cull_mode: None,
                        ..default()
                    })),
                    Transform::IDENTITY,
                    helper_vis,
                    render_layer.clone(),
                    NotShadowCaster,
                    NotShadowReceiver,
                    crate::materials::AoRegionHelperMesh,
                    crate::materials::AoRegionHelperVolume {
                        slot,
                        node_id: node.id.clone(),
                        source_layer_id,
                    },
                    TwinSceneEntity {
                        slot,
                        layer_id: node.id.clone(),
                        is_root: false,
                    },
                    ChildOf(entity),
                ))
                .id();
            registry.register_child(slot, &node.id, helper_e);
        }
        let scale = world_transform.scale.abs();
        registry.set_world_bounds(
            slot,
            &node.id,
            NodeWorldBounds {
                center: world_transform.translation.into(),
                size: [
                    (sx.abs() * scale.x).max(0.1),
                    (sy.abs() * scale.y).max(0.1),
                    (sz.abs() * scale.z).max(0.1),
                ],
            },
        );
    }

    Some(next_tfs)
}

/// Zero-despawn in-place update fast path when only `VegetationBrush` nodes (and/or their
/// `model-path` child metadata) changed.
///
/// Preserves sibling scene entities and surviving tree instance `Entity` IDs while spawning newly
/// painted trees directly with cached GLTF primitives so painting, erasing, and parameter sliders
/// produce zero canvas flicker.
fn try_in_place_vegetation_update(
    ctx: IncrementalLeafContext<'_, '_, '_, '_, '_, '_>,
) -> Option<HashMap<String, (Transform, Transform)>> {
    let twin_doc = ctx.board_3d.twin_scene_doc.as_ref()?;
    if ctx.prev_cache.layers_header_fp != ctx.next_cache.layers_header_fp
        || ctx.prev_cache.doc_header_fp != ctx.next_cache.doc_header_fp
        || ctx.prev_cache.ordered_node_ids != ctx.next_cache.ordered_node_ids
        || ctx.next_cache.node_visual_fps.len() != twin_doc.nodes.len()
    {
        return None;
    }

    let mut node_by_id: HashMap<&str, &TwinSceneNode> =
        HashMap::with_capacity(twin_doc.nodes.len());
    let mut changed_ids: Vec<&str> = Vec::new();
    for node in &twin_doc.nodes {
        if node.id.is_empty() || node_by_id.insert(node.id.as_str(), node).is_some() {
            return None;
        }
        if ctx.prev_cache.node_visual_fps.get(&node.id)
            != ctx.next_cache.node_visual_fps.get(&node.id)
        {
            changed_ids.push(node.id.as_str());
        }
    }
    if changed_ids.is_empty() || changed_ids.len() > 64 {
        return None;
    }

    let validate_live_brush = |b_node: &TwinSceneNode| -> Option<Entity> {
        if b_node.kind != TwinNodeKind::VegetationBrush
            || !b_node.visible
            || !matches!(
                &b_node.payload,
                Some(TwinNodePayload::VegetationBrush { .. })
            )
            || should_cull_node_for_light3d(ctx.light3d_active, b_node.kind)
            || is_node_or_ancestor_suppressed(
                b_node.id.as_str(),
                &node_by_id,
                ctx.is_night,
                &twin_doc.scene_settings.world_origin,
            )
            || !b_node.scale.iter().all(|s| !s.is_finite() || *s > 0.0)
        {
            return None;
        }
        ctx.registry
            .get(ctx.slot, b_node.id.as_str())
            .and_then(|r| r.root_entity)
            .filter(|&e| ctx.existing.get(e).is_ok())
    };

    let mut affected_brush_ids: HashSet<&str> = HashSet::new();
    for &cid in &changed_ids {
        if ctx.prev_cache.node_parent_ids.get(cid) != ctx.next_cache.node_parent_ids.get(cid) {
            return None;
        }
        let &node = node_by_id.get(cid)?;
        if node.kind == TwinNodeKind::VegetationBrush {
            validate_live_brush(node)?;
            affected_brush_ids.insert(cid);
            continue;
        }
        let is_veg_model_path = node.kind == TwinNodeKind::TransformGroup
            && matches!(
                node.extra_props.get("kitPieceType"),
                Some(TwinPropValue::Str(s)) if s == "model-path"
            )
            && node.children.is_empty();
        if !is_veg_model_path {
            return None;
        }
        let parent_id = node
            .parent_id
            .as_deref()
            .map(str::trim)
            .filter(|p| !p.is_empty())?;
        let &parent = node_by_id.get(parent_id)?;
        validate_live_brush(parent)?;
        affected_brush_ids.insert(parent.id.as_str());
    }

    if affected_brush_ids.is_empty() {
        return None;
    }

    let next_tfs = compute_slot_root_transforms(ctx.board_3d, ctx.is_night, ctx.light3d_active);
    let mut updates: Vec<(&TwinSceneNode, Entity, Transform, Transform)> =
        Vec::with_capacity(affected_brush_ids.len());
    for bid in &affected_brush_ids {
        let &node = node_by_id.get(bid)?;
        let entity = validate_live_brush(node)?;
        let &(local_tf, world_tf) = next_tfs.get(*bid)?;
        updates.push((node, entity, local_tf, world_tf));
    }

    let material_map: HashMap<&str, &TwinMaterialDef> = twin_doc
        .materials
        .iter()
        .map(|m| (m.id.as_str(), m))
        .collect();
    let render_layer = RenderLayers::layer(ctx.slot);
    let IncrementalLeafContext {
        slot,
        is_night,
        plot_scale,
        weather_mods,
        sel_ids,
        hovered_id,
        commands,
        meshes,
        materials,
        binary_hub,
        registry,
        mut fx_diagnostics,
        ..
    } = ctx;

    for (node, entity, local_transform, world_transform) in updates {
        let paired_src_id = match node.extra_props.get("sourceLayerId") {
            Some(TwinPropValue::Str(s)) if !s.is_empty() => Some(s.as_str()),
            _ => None,
        };
        let selected = sel_ids
            .iter()
            .any(|id| id == &node.id || paired_src_id == Some(id.as_str()));
        let hovered = !selected
            && hovered_id
                .as_deref()
                .is_some_and(|h| h == node.id.as_str() || paired_src_id == Some(h));
        let mut spawn_ctx = NodeSpawnContext {
            slot,
            render_layer: render_layer.clone(),
            twin_doc,
            material_map: &material_map,
            node,
            local_transform,
            world_transform,
            parent_entity: None,
            is_night,
            plot_scale,
            weather_mods,
            selected,
            hovered,
            commands,
            meshes,
            materials,
            binary_hub,
            visual_registry: registry,
            fx_diagnostics: fx_diagnostics.as_deref_mut(),
        };
        if !crate::materials::vegetation::queue_vegetation_in_place_update(entity, &mut spawn_ctx) {
            return None;
        }
    }

    Some(next_tfs)
}

fn collect_node_topology_links(twin_doc: &TwinSceneDocument) -> (HashSet<&str>, HashSet<&str>) {
    let mut has_children_ids: HashSet<&str> = HashSet::new();
    let mut coupled_target_ids: HashSet<&str> = HashSet::new();
    for n in &twin_doc.nodes {
        if let Some(pid) = n
            .parent_id
            .as_deref()
            .filter(|p| !p.is_empty() && *p != n.id)
        {
            has_children_ids.insert(pid);
        }
        for key in [
            "targetMeshId",
            "decalTargetId",
            "clippingTargetId",
            "clipping_target_id",
            "affect-targets",
            "follow-mesh",
            "followMeshId",
            "followMesh",
        ] {
            if let Some(TwinPropValue::Str(s)) = n.extra_props.get(key) {
                push_trimmed_target(&mut coupled_target_ids, s.as_str());
            }
        }
        match &n.payload {
            Some(TwinNodePayload::Primitive {
                clipping_target_id: Some(cid),
                ..
            }) => push_trimmed_target(&mut coupled_target_ids, cid.as_str()),
            Some(TwinNodePayload::VideoFusion {
                target_node_ids, ..
            }) => {
                for id in target_node_ids {
                    push_trimmed_target(&mut coupled_target_ids, id.as_str());
                }
            }
            Some(TwinNodePayload::PathAnimation { target_node_id, .. }) => {
                push_trimmed_target(&mut coupled_target_ids, target_node_id.as_str());
            }
            Some(TwinNodePayload::LayerAnimation {
                target_building_id,
                ext,
                ..
            }) => {
                push_trimmed_target(&mut coupled_target_ids, target_building_id.as_str());
                for id in &ext.floor_bindings {
                    push_trimmed_target(&mut coupled_target_ids, id.as_str());
                }
            }
            Some(TwinNodePayload::ExplodeAnimation {
                target_group_id,
                ext,
                ..
            }) => {
                push_trimmed_target(&mut coupled_target_ids, target_group_id.as_str());
                for id in &ext.fragment_bindings {
                    push_trimmed_target(&mut coupled_target_ids, id.as_str());
                }
            }
            Some(TwinNodePayload::CarouselAnimation {
                target_node_ids,
                ext,
                ..
            }) => {
                for id in target_node_ids {
                    push_trimmed_target(&mut coupled_target_ids, id.as_str());
                }
                for g in &ext.groups {
                    for id in &g.target_node_ids {
                        push_trimmed_target(&mut coupled_target_ids, id.as_str());
                    }
                }
            }
            Some(TwinNodePayload::ParticleSystem { ext, .. }) => {
                if let Some(fid) = ext.follow_mesh_id.as_deref() {
                    push_trimmed_target(&mut coupled_target_ids, fid);
                }
            }
            _ => {}
        }
        if let Some(c) = &n.constraint {
            push_trimmed_target(&mut coupled_target_ids, c.body_a_node_id.as_str());
            push_trimmed_target(&mut coupled_target_ids, c.body_b_node_id.as_str());
        }
    }
    (has_children_ids, coupled_target_ids)
}

/// Zero-despawn in-place update fast path when only [`TwinNodeKind::ParticleSystem`] node(s)
/// changed without structural node/bodyCount changes. Preserves existing entities and live
/// particle state unless `particleResetRevision` / `emitting` / `emitMode` requested reset.
#[allow(clippy::too_many_lines)]
fn try_in_place_particle_update(
    ctx: IncrementalLeafContext<'_, '_, '_, '_, '_, '_>,
) -> Option<HashMap<String, (Transform, Transform)>> {
    let twin_doc = ctx.board_3d.twin_scene_doc.as_ref()?;
    if ctx.prev_cache.layers_header_fp != ctx.next_cache.layers_header_fp
        || ctx.prev_cache.doc_header_fp != ctx.next_cache.doc_header_fp
        || ctx.prev_cache.material_fps != ctx.next_cache.material_fps
        || ctx.prev_cache.ordered_node_ids != ctx.next_cache.ordered_node_ids
        || ctx.next_cache.node_visual_fps.len() != twin_doc.nodes.len()
    {
        return None;
    }

    let mut node_by_id: HashMap<&str, &TwinSceneNode> =
        HashMap::with_capacity(twin_doc.nodes.len());
    let mut changed_ids: Vec<&str> = Vec::new();
    for node in &twin_doc.nodes {
        if node.id.is_empty() || node_by_id.insert(node.id.as_str(), node).is_some() {
            return None;
        }
        if ctx.prev_cache.node_visual_fps.get(&node.id)
            != ctx.next_cache.node_visual_fps.get(&node.id)
        {
            changed_ids.push(node.id.as_str());
        }
    }
    if changed_ids.is_empty() || changed_ids.len() > 64 {
        return None;
    }

    let mut affected_ids: HashSet<&str> = HashSet::new();
    for &cid in &changed_ids {
        if ctx.prev_cache.node_parent_ids.get(cid) != ctx.next_cache.node_parent_ids.get(cid) {
            return None;
        }
        let &node = node_by_id.get(cid)?;
        if node.kind != TwinNodeKind::ParticleSystem
            || !matches!(&node.payload, Some(TwinNodePayload::ParticleSystem { .. }))
        {
            return None;
        }
        affected_ids.insert(cid);
        for child in &twin_doc.nodes {
            if child.kind == TwinNodeKind::ParticleSystem && child.parent_id.as_deref() == Some(cid)
            {
                affected_ids.insert(child.id.as_str());
            }
        }
    }

    let validate_live_entities = |node: &TwinSceneNode| -> Option<Vec<Entity>> {
        let ancestor_suppressed = node
            .parent_id
            .as_deref()
            .map(str::trim)
            .filter(|pid| !pid.is_empty() && *pid != node.id.as_str())
            .is_some_and(|pid| {
                is_node_or_ancestor_suppressed(
                    pid,
                    &node_by_id,
                    ctx.is_night,
                    &twin_doc.scene_settings.world_origin,
                )
            });
        if should_cull_node_for_light3d(ctx.light3d_active, node.kind)
            || ancestor_suppressed
            || !matches_city_origin(node, &twin_doc.scene_settings.world_origin)
            || !node.scale.iter().all(|s| !s.is_finite() || *s > 0.0)
        {
            return None;
        }
        let rec = ctx.registry.get(ctx.slot, node.id.as_str())?;
        let root = rec.root_entity.filter(|&e| ctx.existing.get(e).is_ok())?;
        let mut entities = Vec::with_capacity(1 + rec.child_entities.len());
        entities.push(root);
        for &child_e in &rec.child_entities {
            if ctx.existing.get(child_e).is_err() {
                return None;
            }
            entities.push(child_e);
        }
        let role = match &node.payload {
            Some(TwinNodePayload::ParticleSystem { ext, .. }) => ext.particle_role,
            _ => return None,
        };
        let template_node: &TwinSceneNode = if role == 1 || role == 2 {
            node.parent_id
                .as_deref()
                .and_then(|pid| node_by_id.get(pid).copied())
                .filter(|p| p.kind == TwinNodeKind::ParticleSystem)
                .unwrap_or(node)
        } else {
            node
        };
        let expected_bodies = match template_node.extra_props.get("bodyCount") {
            Some(TwinPropValue::Int(v)) => (*v).clamp(1, 16) as usize,
            Some(TwinPropValue::Float(v)) if v.is_finite() => {
                (v.round() as i64).clamp(1, 16) as usize
            }
            _ => 1,
        };
        if expected_bodies != entities.len() {
            return None;
        }
        Some(entities)
    };

    let next_tfs = compute_slot_root_transforms(ctx.board_3d, ctx.is_night, ctx.light3d_active);
    let resolve_node_tfs = |node: &TwinSceneNode| -> Option<(Transform, Transform)> {
        if let Some(&pair) = next_tfs.get(node.id.as_str()) {
            return Some(pair);
        }
        if node.visible && !is_node_night_hidden(node, ctx.is_night) {
            return None;
        }
        let rot = Quat::from_euler(
            EulerRot::YXZ,
            node.rotation_deg[1].to_radians(),
            node.rotation_deg[0].to_radians(),
            node.rotation_deg[2].to_radians(),
        );
        let local_tf = Transform::from_translation(Vec3::from_array(node.position))
            .with_rotation(rot)
            .with_scale(Vec3::new(
                if node.scale[0].is_finite() && node.scale[0].abs() > 1e-4 {
                    node.scale[0]
                } else {
                    1.0
                },
                if node.scale[1].is_finite() && node.scale[1].abs() > 1e-4 {
                    node.scale[1]
                } else {
                    1.0
                },
                if node.scale[2].is_finite() && node.scale[2].abs() > 1e-4 {
                    node.scale[2]
                } else {
                    1.0
                },
            ));
        let parent_world = node
            .parent_id
            .as_deref()
            .map(str::trim)
            .filter(|pid| !pid.is_empty() && *pid != node.id.as_str())
            .and_then(|pid| next_tfs.get(pid).map(|(_, w)| *w))
            .unwrap_or(Transform::IDENTITY);
        Some((local_tf, parent_world * local_tf))
    };

    let mut updates: Vec<(&TwinSceneNode, Vec<Entity>, Transform, Transform)> =
        Vec::with_capacity(affected_ids.len());
    for pid in &affected_ids {
        let &node = node_by_id.get(pid)?;
        let entities = validate_live_entities(node)?;
        let (local_tf, world_tf) = resolve_node_tfs(node)?;
        updates.push((node, entities, local_tf, world_tf));
    }

    let material_map: HashMap<&str, &TwinMaterialDef> = twin_doc
        .materials
        .iter()
        .map(|m| (m.id.as_str(), m))
        .collect();
    let render_layer = RenderLayers::layer(ctx.slot);
    let IncrementalLeafContext {
        slot,
        is_night,
        plot_scale,
        weather_mods,
        sel_ids,
        hovered_id,
        commands,
        meshes,
        materials,
        binary_hub,
        registry,
        mut fx_diagnostics,
        ..
    } = ctx;

    for (node, entities, local_transform, world_transform) in updates {
        let paired_src_id = match node.extra_props.get("sourceLayerId") {
            Some(TwinPropValue::Str(s)) if !s.is_empty() => Some(s.as_str()),
            _ => None,
        };
        let selected = sel_ids
            .iter()
            .any(|id| id == &node.id || paired_src_id == Some(id.as_str()));
        let hovered = !selected
            && hovered_id
                .as_deref()
                .is_some_and(|h| h == node.id.as_str() || paired_src_id == Some(h));
        let mut spawn_ctx = NodeSpawnContext {
            slot,
            render_layer: render_layer.clone(),
            twin_doc,
            material_map: &material_map,
            node,
            local_transform,
            world_transform,
            parent_entity: None,
            is_night,
            plot_scale,
            weather_mods,
            selected,
            hovered,
            commands,
            meshes,
            materials,
            binary_hub,
            visual_registry: registry,
            fx_diagnostics: fx_diagnostics.as_deref_mut(),
        };
        if !crate::fx::particles::queue_particle_in_place_update(entities, &mut spawn_ctx) {
            return None;
        }
    }

    Some(next_tfs)
}

/// Zero-flicker in-place updater when only `PathAnimation` nodes changed without structural
/// additions/removals. Preserves all scene GLBs and live runner progress across speed, trail,
/// waypoint, offset, and walk-blending edits.
#[allow(clippy::too_many_lines)]
fn try_in_place_path_animation_update(
    ctx: IncrementalLeafContext<'_, '_, '_, '_, '_, '_>,
) -> Option<HashMap<String, (Transform, Transform)>> {
    let twin_doc = ctx.board_3d.twin_scene_doc.as_ref()?;
    if ctx.prev_cache.layers_header_fp != ctx.next_cache.layers_header_fp
        || ctx.prev_cache.doc_header_fp != ctx.next_cache.doc_header_fp
        || ctx.prev_cache.material_fps != ctx.next_cache.material_fps
        || ctx.prev_cache.ordered_node_ids != ctx.next_cache.ordered_node_ids
        || ctx.next_cache.node_visual_fps.len() != twin_doc.nodes.len()
    {
        return None;
    }

    let mut node_by_id: HashMap<&str, &TwinSceneNode> =
        HashMap::with_capacity(twin_doc.nodes.len());
    let mut changed_ids: Vec<&str> = Vec::new();
    for node in &twin_doc.nodes {
        if node.id.is_empty() || node_by_id.insert(node.id.as_str(), node).is_some() {
            return None;
        }
        if ctx.prev_cache.node_visual_fps.get(&node.id)
            != ctx.next_cache.node_visual_fps.get(&node.id)
        {
            changed_ids.push(node.id.as_str());
        }
    }
    if changed_ids.is_empty() || changed_ids.len() > 64 {
        return None;
    }

    let mut updates_meta: Vec<(&TwinSceneNode, Entity)> = Vec::with_capacity(changed_ids.len());
    for &cid in &changed_ids {
        if ctx.prev_cache.node_parent_ids.get(cid) != ctx.next_cache.node_parent_ids.get(cid) {
            return None;
        }
        let &node = node_by_id.get(cid)?;
        if node.kind != TwinNodeKind::PathAnimation
            || !matches!(&node.payload, Some(TwinNodePayload::PathAnimation { .. }))
        {
            return None;
        }
        let ancestor_suppressed = node
            .parent_id
            .as_deref()
            .map(str::trim)
            .filter(|pid| !pid.is_empty() && *pid != node.id.as_str())
            .is_some_and(|pid| {
                is_node_or_ancestor_suppressed(
                    pid,
                    &node_by_id,
                    ctx.is_night,
                    &twin_doc.scene_settings.world_origin,
                )
            });
        if should_cull_node_for_light3d(ctx.light3d_active, node.kind)
            || ancestor_suppressed
            || !matches_city_origin(node, &twin_doc.scene_settings.world_origin)
        {
            return None;
        }
        let rec = ctx.registry.get(ctx.slot, cid)?;
        let root = rec.root_entity.filter(|&e| ctx.existing.get(e).is_ok())?;
        if rec.child_entities.len() < 2
            || rec
                .child_entities
                .iter()
                .any(|&ce| ctx.existing.get(ce).is_err())
        {
            return None;
        }
        updates_meta.push((node, root));
    }

    let next_tfs = compute_slot_root_transforms(ctx.board_3d, ctx.is_night, ctx.light3d_active);
    let material_map: HashMap<&str, &TwinMaterialDef> = twin_doc
        .materials
        .iter()
        .map(|m| (m.id.as_str(), m))
        .collect();
    let render_layer = RenderLayers::layer(ctx.slot);
    let IncrementalLeafContext {
        slot,
        is_night,
        plot_scale,
        weather_mods,
        sel_ids,
        hovered_id,
        commands,
        meshes,
        materials,
        binary_hub,
        registry,
        mut fx_diagnostics,
        ..
    } = ctx;

    for (node, root_entity) in updates_meta {
        let (local_transform, world_transform) = next_tfs
            .get(node.id.as_str())
            .copied()
            .unwrap_or((Transform::IDENTITY, Transform::IDENTITY));
        let selected = sel_ids.iter().any(|id| id == &node.id);
        let hovered = !selected && hovered_id.as_deref() == Some(node.id.as_str());
        let mut spawn_ctx = NodeSpawnContext {
            slot,
            render_layer: render_layer.clone(),
            twin_doc,
            material_map: &material_map,
            node,
            local_transform,
            world_transform,
            parent_entity: None,
            is_night,
            plot_scale,
            weather_mods,
            selected,
            hovered,
            commands,
            meshes,
            materials,
            binary_hub,
            visual_registry: registry,
            fx_diagnostics: fx_diagnostics.as_deref_mut(),
        };
        if !crate::fx::path_anim::queue_path_animation_in_place_update(
            root_entity,
            &mut spawn_ctx,
            Some(&next_tfs),
        ) {
            return None;
        }
    }

    Some(next_tfs)
}

fn inherited_prim_prop_bool_opt_in_doc(
    twin_doc: &TwinSceneDocument,
    node: &TwinSceneNode,
    keys: &[&str],
) -> Option<bool> {
    let parse_v = |n: &TwinSceneNode| -> Option<bool> {
        keys.iter().find_map(|k| match n.extra_props.get(*k) {
            Some(TwinPropValue::Bool(b)) => Some(*b),
            Some(TwinPropValue::Int(i)) => Some(*i != 0),
            Some(TwinPropValue::Str(s)) => {
                let low = s.trim().to_ascii_lowercase();
                if low == "true" || low == "1" || low == "yes" {
                    Some(true)
                } else if low == "false" || low == "0" || low == "no" {
                    Some(false)
                } else {
                    None
                }
            }
            _ => None,
        })
    };
    if let Some(v) = parse_v(node) {
        return Some(v);
    }
    let mut cur_pid = node.parent_id.as_deref().filter(|p| *p != node.id);
    for _ in 0..8 {
        let Some(pid) = cur_pid else {
            break;
        };
        let Some(parent) = twin_doc.nodes.iter().find(|n| n.id == pid) else {
            break;
        };
        if let Some(v) = parse_v(parent) {
            return Some(v);
        }
        cur_pid = parent.parent_id.as_deref().filter(|p| *p != parent.id);
    }
    None
}

fn is_pbr_in_place_eligible_primitive(
    node: &TwinSceneNode,
    has_children_ids: &HashSet<&str>,
    coupled_target_ids: &HashSet<&str>,
    spawned_ids: &HashSet<&str>,
) -> bool {
    if node.kind != TwinNodeKind::Primitive || node.id.is_empty() {
        return false;
    }
    let cid = node.id.as_str();
    if has_children_ids.contains(cid)
        || !node.children.is_empty()
        || coupled_target_ids.contains(cid)
        || spawned_ids.contains(cid)
        || legacy_prefab_preset(node).is_some()
    {
        return false;
    }
    for forbidden_key in [
        "mapMeshPart",
        "mapVizPart",
        "isMap3d",
        "isMap3dChild",
        "gltfSubMesh",
        "targetMeshId",
        "decalTargetId",
        "roomVolume",
        "room-volume",
        "clip",
        "clippingEnabled",
        "clippingTargetId",
        "clipping_target_id",
        "affect-targets",
        "stateTransitionSec",
        "state-transition-sec",
    ] {
        if node.extra_props.contains_key(forbidden_key) {
            return false;
        }
    }
    if matches!(
        node.extra_props
            .get("kitPieceType")
            .or_else(|| node.extra_props.get("pieceType")),
        Some(TwinPropValue::Str(s))
            if s.eq_ignore_ascii_case("enclosure-wall")
                || s.eq_ignore_ascii_case("ao-region")
                || s.eq_ignore_ascii_case("walk-patrol")
                || s.eq_ignore_ascii_case("decal")
                || s.eq_ignore_ascii_case("water-producer")
                || s.eq_ignore_ascii_case("sky")
    ) {
        return false;
    }
    !matches!(
        &node.payload,
        Some(TwinNodePayload::Primitive { is_room: true, .. })
            | Some(TwinNodePayload::Primitive {
                clipping_target_id: Some(_),
                ..
            })
    )
}

/// Zero-despawn in-place update fast path when only PBR material definitions (`TwinMaterialKind::Pbr`
/// or `Standard`) and/or standalone `Primitive` PBR/color/opacity properties changed.
///
/// Updates existing entities' `StandardMaterial` + `PendingPbrExtUpgrade` in-place on the exact
/// same `Entity` IDs (preserving `Mesh3d`, transforms, physics, and all sibling scene entities) so
/// PBR color/roughness/metalness/opacity slider drags produce zero despawns and zero canvas flicker.
#[allow(clippy::too_many_lines)]
fn try_in_place_pbr_material_update(
    ctx: IncrementalLeafContext<'_, '_, '_, '_, '_, '_>,
) -> Option<HashMap<String, (Transform, Transform)>> {
    let twin_doc = ctx.board_3d.twin_scene_doc.as_ref()?;
    if ctx.prev_cache.layers_header_fp != ctx.next_cache.layers_header_fp
        || ctx.prev_cache.origin_header_fp != ctx.next_cache.origin_header_fp
        || ctx.prev_cache.ordered_node_ids != ctx.next_cache.ordered_node_ids
        || ctx.prev_cache.ordered_material_ids != ctx.next_cache.ordered_material_ids
        || ctx.next_cache.node_visual_fps.len() != twin_doc.nodes.len()
        || ctx.next_cache.material_fps.len() != twin_doc.materials.len()
    {
        return None;
    }

    let mut material_map: HashMap<&str, &TwinMaterialDef> =
        HashMap::with_capacity(twin_doc.materials.len());
    let mut changed_material_ids: HashSet<&str> = HashSet::new();
    for mat in &twin_doc.materials {
        if mat.id.is_empty() || material_map.insert(mat.id.as_str(), mat).is_some() {
            return None;
        }
        if ctx.prev_cache.material_fps.get(&mat.id) != ctx.next_cache.material_fps.get(&mat.id) {
            if mat.kind != digitaltwin_scene::TwinMaterialKind::Pbr {
                return None;
            }
            changed_material_ids.insert(mat.id.as_str());
        }
    }

    let mut node_by_id: HashMap<&str, &TwinSceneNode> =
        HashMap::with_capacity(twin_doc.nodes.len());
    let mut changed_node_ids: Vec<&str> = Vec::new();
    for node in &twin_doc.nodes {
        if node.id.is_empty() || node_by_id.insert(node.id.as_str(), node).is_some() {
            return None;
        }
        if ctx.prev_cache.node_visual_fps.get(&node.id)
            != ctx.next_cache.node_visual_fps.get(&node.id)
        {
            if ctx.prev_cache.node_pbr_geom_fps.get(&node.id)
                != ctx.next_cache.node_pbr_geom_fps.get(&node.id)
            {
                return None;
            }
            changed_node_ids.push(node.id.as_str());
        }
    }

    if (changed_material_ids.is_empty() && changed_node_ids.is_empty())
        || changed_node_ids.len() > 64
        || changed_material_ids.len() > 32
    {
        return None;
    }

    let paired_layer_ids = collect_paired_layer_ids(Some(twin_doc));
    let mut spawned_ids: HashSet<&str> = HashSet::new();
    for layer in &ctx.board_3d.layers {
        if should_spawn_legacy_board_layer(layer, &paired_layer_ids, ctx.light3d_active) {
            spawned_ids.insert(layer.id.as_str());
        }
    }
    let (has_children_ids, coupled_target_ids) = collect_node_topology_links(twin_doc);

    let mut affected_prim_ids: HashSet<&str> = HashSet::new();
    for &cid in &changed_node_ids {
        if ctx.prev_cache.node_parent_ids.get(cid) != ctx.next_cache.node_parent_ids.get(cid) {
            return None;
        }
        let &node = node_by_id.get(cid)?;
        if !is_pbr_in_place_eligible_primitive(
            node,
            &has_children_ids,
            &coupled_target_ids,
            &spawned_ids,
        ) {
            return None;
        }
        if let Some(mid) = node.material_id.as_deref()
            && material_map
                .get(mid)
                .is_some_and(|m| m.kind != digitaltwin_scene::TwinMaterialKind::Pbr)
        {
            return None;
        }
        affected_prim_ids.insert(cid);
    }

    if !changed_material_ids.is_empty() {
        for node in &twin_doc.nodes {
            if node_references_changed_material(node, &changed_material_ids).is_none() {
                continue;
            }
            if !is_pbr_in_place_eligible_primitive(
                node,
                &has_children_ids,
                &coupled_target_ids,
                &spawned_ids,
            ) {
                return None;
            }
            affected_prim_ids.insert(node.id.as_str());
        }
    }

    let next_tfs = compute_slot_root_transforms(ctx.board_3d, ctx.is_night, ctx.light3d_active);

    enum TargetResolution {
        Standalone(Entity),
        Batched,
        HiddenOrCulled,
    }
    let mut resolutions: Vec<(&TwinSceneNode, TargetResolution, Transform)> =
        Vec::with_capacity(affected_prim_ids.len());

    for pid in &affected_prim_ids {
        let &node = node_by_id.get(pid)?;
        let suppressed = should_cull_node_for_light3d(ctx.light3d_active, node.kind)
            || is_node_or_ancestor_suppressed(
                node.id.as_str(),
                &node_by_id,
                ctx.is_night,
                &twin_doc.scene_settings.world_origin,
            )
            || !node.scale.iter().all(|s| !s.is_finite() || *s > 0.0);
        if suppressed {
            resolutions.push((node, TargetResolution::HiddenOrCulled, Transform::IDENTITY));
            continue;
        }
        let &(_, world_tf) = next_tfs.get(node.id.as_str())?;
        if ctx
            .static_batches
            .as_deref()
            .is_some_and(|sb| sb.contains_target(node.id.as_str()))
        {
            resolutions.push((node, TargetResolution::Batched, world_tf));
            continue;
        }
        let root_ent = ctx
            .registry
            .get(ctx.slot, node.id.as_str())
            .and_then(|r| r.root_entity)
            .filter(|&e| ctx.existing.get(e).is_ok())?;
        resolutions.push((node, TargetResolution::Standalone(root_ent), world_tf));
    }

    let material_map_owned: HashMap<&str, &TwinMaterialDef> = twin_doc
        .materials
        .iter()
        .map(|m| (m.id.as_str(), m))
        .collect();
    let render_layer = RenderLayers::layer(ctx.slot);
    let IncrementalLeafContext {
        slot,
        is_night,
        light3d_active,
        plot_scale,
        weather_mods,
        is_editor_mode,
        sel_ids,
        hovered_id,
        commands,
        meshes,
        materials,
        local_cloud_materials,
        binary_hub,
        registry,
        fx_diagnostics,
        static_batches,
        ..
    } = ctx;

    let batched_targets: Vec<String> = resolutions
        .iter()
        .filter_map(|(node, res, _)| match res {
            TargetResolution::Batched => Some(node.id.clone()),
            _ => None,
        })
        .collect();
    if !batched_targets.is_empty()
        && let Some(batch_state) = static_batches
    {
        let promoted = crate::models::static_batch::split_nodes_out_of_static_batch(
            slot,
            &batched_targets,
            &render_layer,
            commands,
            meshes,
            registry,
            batch_state,
        );
        if !promoted.is_empty() {
            spawn_promoted_static_nodes(StaticPromotedSpawnArgs {
                slot,
                board_3d: ctx.board_3d,
                promoted_ids: &promoted,
                is_night,
                light3d_active,
                plot_scale,
                weather_mods,
                is_editor_mode,
                sel_ids,
                hovered_id,
                commands: &mut *commands,
                meshes: &mut *meshes,
                materials: &mut *materials,
                local_cloud_materials: &mut *local_cloud_materials,
                binary_hub,
                visual_registry: registry,
                fx_diagnostics,
            });
        }
    }

    for (node, res, world_transform) in resolutions {
        let TargetResolution::Standalone(entity) = res else {
            continue;
        };
        let paired_src_id = match node.extra_props.get("sourceLayerId") {
            Some(TwinPropValue::Str(s)) if !s.is_empty() => Some(s.as_str()),
            _ => None,
        };
        let selected = sel_ids
            .iter()
            .any(|id| id == &node.id || paired_src_id == Some(id.as_str()));
        let hovered = !selected
            && hovered_id
                .as_deref()
                .is_some_and(|h| h == node.id.as_str() || paired_src_id == Some(h));
        let mut ancestor_opacity_mul = 1.0_f32;
        let mut cur_pid = node.parent_id.as_deref().filter(|pid| *pid != node.id);
        let mut seen_anc = 0_u8;
        while let Some(pid) = cur_pid
            && seen_anc < 32
        {
            seen_anc += 1;
            let Some(&anc) = node_by_id.get(pid) else {
                break;
            };
            if anc.kind == TwinNodeKind::TransformGroup {
                ancestor_opacity_mul *= anc.opacity.clamp(0.0, 1.0);
            }
            cur_pid = anc.parent_id.as_deref().filter(|p| *p != anc.id);
        }

        let (skip_shallow_water, receive_decals) = match &node.payload {
            Some(TwinNodePayload::Primitive {
                skip_shallow_water,
                receive_decals,
                ..
            }) => (*skip_shallow_water, *receive_decals),
            _ => (false, false),
        };
        let existing_h_opt = registry
            .get(slot, &node.id)
            .and_then(|r| r.material_handles.first())
            .cloned()
            .filter(|h| materials.contains(h.id()));
        let mut effective_node = std::borrow::Cow::Borrowed(node);
        if (ancestor_opacity_mul - 1.0).abs() > 1e-4 {
            let mut cloned = effective_node.into_owned();
            cloned.opacity = (cloned.opacity * ancestor_opacity_mul).clamp(0.0, 1.0);
            effective_node = std::borrow::Cow::Owned(cloned);
        }
        if skip_shallow_water && existing_h_opt.is_some() {
            let mut cloned = effective_node.into_owned();
            if let Some(TwinNodePayload::Primitive {
                skip_shallow_water: ssw,
                ..
            }) = &mut cloned.payload
            {
                *ssw = false;
            }
            effective_node = std::borrow::Cow::Owned(cloned);
        }

        let mat_input = crate::materials::MaterialResolveInput {
            node: effective_node.as_ref(),
            material_map: &material_map_owned,
            is_night,
            weather_mods,
            selected,
            hovered,
            binary_hub,
        };
        let new_std_h = crate::materials::resolve_node_material(&mat_input, materials);
        if world_transform.scale.x * world_transform.scale.y * world_transform.scale.z < 0.0
            && let Some(mut m) = materials.get_mut(&new_std_h)
        {
            m.cull_mode = match m.cull_mode {
                Some(bevy::render::render_resource::Face::Back) => {
                    Some(bevy::render::render_resource::Face::Front)
                }
                Some(bevy::render::render_resource::Face::Front) => {
                    Some(bevy::render::render_resource::Face::Back)
                }
                None => None,
            };
        }

        let target_h = if let Some(existing_h) = existing_h_opt
            && existing_h != new_std_h
            && let Some(new_mat) = materials.remove(&new_std_h)
            && let Some(mut dst) = materials.get_mut(&existing_h)
        {
            *dst = new_mat;
            existing_h
        } else {
            registry.register_material(slot, &node.id, new_std_h.clone());
            new_std_h
        };

        let eff_receive_ao_area = inherited_prim_prop_bool_opt_in_doc(
            twin_doc,
            node,
            &[
                "receive-ao-area",
                "receiveAoArea",
                "receive-ao-region",
                "receiveAoRegion",
            ],
        )
        .unwrap_or(true);
        let eff_receive_decals = inherited_prim_prop_bool_opt_in_doc(
            twin_doc,
            node,
            &[
                "receive-decal",
                "receiveDecal",
                "receiveDecals",
                "receive_decals",
            ],
        )
        .unwrap_or(receive_decals);
        let mut pbr_ext_upgrade =
            crate::materials::build_pending_pbr_ext_upgrade(slot, &mat_input, &[]);
        if let Some(up) = pbr_ext_upgrade.as_mut() {
            if !eff_receive_ao_area {
                up.extension.uniforms.params1.z = 0.0;
            }
            up.extension.uniforms.decal_meta.x = if eff_receive_decals { 1.0 } else { 0.0 };
        }

        let has_lightmap = pbr_ext_upgrade
            .as_ref()
            .is_some_and(|up| up.lightmap.is_some());
        commands.queue(move |world: &mut World| {
            if let Ok(mut e) = world.get_entity_mut(entity)
                && let Some(backup) = e.take::<crate::shading::ShadingOverrideBackup>()
                && let Some(orig_mesh) = backup.original_mesh
            {
                e.insert(Mesh3d(orig_mesh));
            }
        });
        let mut ecmd = commands.entity(entity);
        ecmd.remove::<MeshMaterial3d<crate::materials::pbr_ext::PbrExtendedMaterial>>()
            .remove::<crate::materials::pbr_ext::SharedPbrExtBatch>()
            .remove::<crate::materials::pbr_ext::PendingPbrExtUpgrade>()
            .insert(MeshMaterial3d(target_h));
        if let Some(up) = pbr_ext_upgrade {
            ecmd.insert(up);
        }
        if !has_lightmap {
            ecmd.remove::<bevy::pbr::Lightmap>();
        }
    }

    Some(next_tfs)
}

fn node_requires_night_sync(node: &TwinSceneNode) -> bool {
    if !node.visible {
        return false;
    }
    if is_node_night_hidden(node, false) || !crate::materials::node_reflection_at_daytime(node) {
        return true;
    }
    let payload_emissive = match &node.payload {
        Some(
            TwinNodePayload::Flyline {
                emissive_at_night, ..
            }
            | TwinNodePayload::Fence {
                emissive_at_night, ..
            }
            | TwinNodePayload::Pipeline {
                emissive_at_night, ..
            },
        ) => Some(*emissive_at_night),
        _ => None,
    };
    if matches!(
        node.kind,
        TwinNodeKind::Flyline | TwinNodeKind::Fence | TwinNodeKind::Pipeline
    ) && payload_emissive
        .unwrap_or_else(|| crate::node_props::prop_bool(node, &["emissive-at-night"], false))
    {
        return true;
    }
    node.kind == TwinNodeKind::Fence
        && crate::node_props::prop_bool(node, &["tube-emissive-at-night"], false)
}

fn try_incremental_leaf_respawn(
    ctx: IncrementalLeafContext<'_, '_, '_, '_, '_, '_>,
    phase_changed: bool,
) -> bool {
    let Some(twin_doc) = ctx.board_3d.twin_scene_doc.as_ref() else {
        return phase_changed;
    };
    if ctx.prev_cache.layers_header_fp != ctx.next_cache.layers_header_fp
        || ctx.prev_cache.doc_header_fp != ctx.next_cache.doc_header_fp
        || ctx.prev_cache.ordered_node_ids != ctx.next_cache.ordered_node_ids
        || ctx.next_cache.node_visual_fps.len() != twin_doc.nodes.len()
    {
        return false;
    }

    let paired_layer_ids = collect_paired_layer_ids(Some(twin_doc));
    if phase_changed {
        // Material bindings may be resolved by a GLTF child or a legacy prefab at spawn.
        // Keep their existing sync path until they can be updated in place.
        if twin_doc
            .materials
            .iter()
            .any(crate::materials::pbr_ext::material_requires_night_sync)
            || ctx.board_3d.layers.iter().any(|layer| {
                should_spawn_legacy_board_layer(layer, &paired_layer_ids, ctx.light3d_active)
                    && layer.node_ext.as_ref().is_some_and(|ext| {
                        ext.material_id.is_some()
                            && crate::node_props::prop_map_bool(
                                &ext.extra_props,
                                &["reflectionAtDaytime", "reflection-at-daytime"],
                            ) == Some(false)
                    })
            })
        {
            return false;
        }
    }

    let mut node_by_id: HashMap<&str, &TwinSceneNode> =
        HashMap::with_capacity(twin_doc.nodes.len());
    let mut changed_ids: HashSet<&str> = HashSet::new();
    for node in &twin_doc.nodes {
        if node.id.is_empty() || node_by_id.insert(node.id.as_str(), node).is_some() {
            return false;
        }
        if (phase_changed && node_requires_night_sync(node))
            || ctx.prev_cache.node_visual_fps.get(&node.id)
                != ctx.next_cache.node_visual_fps.get(&node.id)
        {
            changed_ids.insert(node.id.as_str());
        }
    }
    if changed_ids.is_empty() {
        return phase_changed;
    }
    if changed_ids.len() > 64 {
        return false;
    }

    let mut spawned_ids: HashSet<&str> = HashSet::new();
    for layer in &ctx.board_3d.layers {
        if !should_spawn_legacy_board_layer(layer, &paired_layer_ids, ctx.light3d_active) {
            continue;
        }
        spawned_ids.insert(layer.id.as_str());
    }

    let (has_children_ids, coupled_target_ids) = collect_node_topology_links(twin_doc);

    for &cid in &changed_ids {
        let Some(&node) = node_by_id.get(cid) else {
            return false;
        };
        let topology = IncrementalTopology {
            has_children_ids: &has_children_ids,
            coupled_target_ids: &coupled_target_ids,
            spawned_ids: &spawned_ids,
            node_by_id: &node_by_id,
        };
        if !is_isolated_incremental_leaf(node, twin_doc, &topology, &ctx, phase_changed) {
            return false;
        }
    }

    let render_layer = RenderLayers::layer(ctx.slot);
    if let Some(batch_state) = ctx.static_batches {
        let batched_targets: Vec<String> = changed_ids
            .iter()
            .filter(|cid| batch_state.contains_target(cid))
            .map(|cid| (*cid).to_owned())
            .collect();
        if !batched_targets.is_empty() {
            let _ = crate::models::static_batch::split_nodes_out_of_static_batch(
                ctx.slot,
                &batched_targets,
                &render_layer,
                ctx.commands,
                ctx.meshes,
                ctx.registry,
                batch_state,
            );
        }
    }
    if let Some(marker_state) = ctx.marker_batches {
        let marker_targets: Vec<String> = changed_ids
            .iter()
            .filter(|cid| marker_state.contains_node_or_ancestor(cid))
            .map(|cid| (*cid).to_owned())
            .collect();
        if !marker_targets.is_empty() {
            let _ = crate::plotting::markers::split_marker_nodes_out_of_batch(
                &marker_targets,
                crate::plotting::markers::MarkerNodeSplitOptions {
                    spawn_standalone: false,
                    selected_node_ids: &[],
                    hovered_node_id: None,
                },
                &mut crate::plotting::markers::MarkerBatchSplitParams {
                    slot: ctx.slot,
                    render_layer: &render_layer,
                    commands: ctx.commands,
                    meshes: ctx.meshes,
                    materials: ctx.materials,
                    visual_registry: ctx.registry,
                    state: marker_state,
                },
            );
        }
    }

    for (entity, marker) in ctx.existing.iter() {
        if marker.slot == ctx.slot
            && (changed_ids.contains(marker.layer_id.as_str())
                || changed_ids.iter().any(|cid| {
                    marker
                        .layer_id
                        .strip_prefix(cid)
                        .is_some_and(|rest| rest.starts_with("::"))
                }))
        {
            ctx.commands.entity(entity).try_despawn();
        }
    }

    for &cid in &changed_ids {
        ctx.registry.remove_node(ctx.slot, cid);
    }

    let material_map: HashMap<&str, &TwinMaterialDef> = twin_doc
        .materials
        .iter()
        .map(|m| (m.id.as_str(), m))
        .collect();
    let empty_selected_markers: HashMap<String, Vec<String>> = HashMap::new();
    sync_twin_doc_nodes(TwinDocSyncContext {
        slot: ctx.slot,
        render_layer: &render_layer,
        twin_doc,
        material_map: &material_map,
        spawned_ids: &spawned_ids,
        is_night: ctx.is_night,
        light3d_active: ctx.light3d_active,
        plot_scale: ctx.plot_scale,
        weather_mods: ctx.weather_mods,
        is_editor_mode: ctx.is_editor_mode,
        sel_ids: ctx.sel_ids,
        hovered_id: ctx.hovered_id,
        only_spawn_ids: Some(&changed_ids),
        commands: ctx.commands,
        meshes: ctx.meshes,
        materials: ctx.materials,
        local_cloud_materials: ctx.local_cloud_materials,
        binary_hub: ctx.binary_hub,
        visual_registry: ctx.registry,
        fx_diagnostics: ctx.fx_diagnostics,
        static_batch_state: None,
        marker_batch_state: None,
        selected_markers: &empty_selected_markers,
        hovered_marker: None,
    });
    true
}

fn spawn_node_and_attach_follow_target(
    mut nsc: NodeSpawnContext<'_, '_, '_>,
    local_cloud_materials: &mut Assets<LocalizedCloudMaterial>,
) {
    let slot = nsc.slot;
    let node_id = nsc.node.id.clone();
    let follow_target = if matches!(
        nsc.node.kind,
        TwinNodeKind::GltfModel
            | TwinNodeKind::Primitive
            | TwinNodeKind::InstancedMesh
            | TwinNodeKind::TransformGroup
    ) {
        ["follow-mesh", "followMeshId", "followMesh"]
            .iter()
            .find_map(|k| match nsc.node.extra_props.get(*k) {
                Some(TwinPropValue::Str(s)) if !s.trim().is_empty() => Some(s.trim()),
                _ => None,
            })
            .and_then(|raw_follow| {
                let target_id = match raw_follow {
                    "models" => "group-models".to_owned(),
                    "shapes" => "group-shapes".to_owned(),
                    "plotting" => "group-plotting".to_owned(),
                    "camera" => "__camera__".to_owned(),
                    "sky" => nsc
                        .twin_doc
                        .nodes
                        .iter()
                        .find(|n| {
                            n.id == "sky"
                                || matches!(
                                    n.extra_props.get("kitPieceType"),
                                    Some(TwinPropValue::Str(s)) if s.eq_ignore_ascii_case("sky")
                                )
                        })
                        .map_or_else(|| "sky".to_owned(), |n| n.id.clone()),
                    other => other.to_owned(),
                };
                (!target_id.is_empty() && target_id != node_id).then_some(target_id)
            })
    } else {
        None
    };

    {
        let inner = NodeSpawnContext {
            slot: nsc.slot,
            render_layer: nsc.render_layer,
            node: nsc.node,
            twin_doc: nsc.twin_doc,
            material_map: nsc.material_map,
            parent_entity: nsc.parent_entity,
            local_transform: nsc.local_transform,
            world_transform: nsc.world_transform,
            is_night: nsc.is_night,
            plot_scale: nsc.plot_scale,
            weather_mods: nsc.weather_mods,
            selected: nsc.selected,
            hovered: nsc.hovered,
            commands: &mut *nsc.commands,
            meshes: &mut *nsc.meshes,
            materials: &mut *nsc.materials,
            binary_hub: nsc.binary_hub,
            visual_registry: &mut *nsc.visual_registry,
            fx_diagnostics: nsc.fx_diagnostics.as_deref_mut(),
        };
        spawn_v2_node_coordinated(inner, local_cloud_materials);
    }

    if let Some(target_id) = follow_target
        && let Some(follower_e) = nsc
            .visual_registry
            .get(slot, &node_id)
            .and_then(|r| r.root_entity)
    {
        nsc.commands.entity(follower_e).insert(FollowMeshTarget {
            slot,
            follower_id: node_id,
            target_id,
        });
    }
}

fn sync_twin_doc_nodes(mut sc: TwinDocSyncContext<'_, '_, '_>) {
    let slot = sc.slot;
    let twin_doc = sc.twin_doc;
    let is_night = sc.is_night;
    let light3d_active = sc.light3d_active;
    let is_editor_mode = sc.is_editor_mode;
    let sel_ids = sc.sel_ids;
    let hovered_id = sc.hovered_id;

    sc.visual_registry.set_slot_cameras(
        slot,
        twin_doc.scene_settings.main_camera_id.clone(),
        twin_doc.cameras.clone(),
    );
    let enable_static_batch = sc.only_spawn_ids.is_none()
        && sc.static_batch_state.is_some()
        && twin_doc.nodes.len() >= crate::models::AUTO_BATCH_MIN_BUCKET_NODES;
    let enable_marker_batch = sc.only_spawn_ids.is_none()
        && sc.marker_batch_state.is_some()
        && twin_doc
            .nodes
            .iter()
            .any(|n| n.kind == TwinNodeKind::Marker);
    let (batch_node_by_id, batch_has_children, batch_coupled_targets) = if enable_static_batch {
        let by_id: HashMap<&str, &TwinSceneNode> = twin_doc
            .nodes
            .iter()
            .filter(|n| !n.id.is_empty())
            .map(|n| (n.id.as_str(), n))
            .collect();
        let (children, coupled) = collect_node_topology_links(twin_doc);
        (by_id, children, coupled)
    } else if enable_marker_batch {
        let (_, coupled) = collect_node_topology_links(twin_doc);
        (HashMap::new(), HashSet::new(), coupled)
    } else {
        (HashMap::new(), HashSet::new(), HashSet::new())
    };
    let static_batch_state = sc.static_batch_state.take();
    let marker_batch_state = sc.marker_batch_state.take();
    let empty_unbatched: HashSet<String> = HashSet::new();
    let empty_unbatched_items: HashSet<(String, String)> = HashSet::new();
    let mut static_candidates: Vec<crate::models::static_batch::StaticBatchCandidate<'_>> =
        Vec::new();
    let mut marker_collector = crate::plotting::markers::MarkerBatchCollector::new(
        sc.selected_markers,
        sc.hovered_marker,
        marker_batch_state
            .as_deref()
            .map_or(&empty_unbatched, |s| &s.dynamic_unbatched_nodes),
        marker_batch_state
            .as_deref()
            .map_or(&empty_unbatched_items, |s| &s.dynamic_unbatched_items),
    );

    let mut world_transforms: HashMap<&str, Transform> =
        HashMap::with_capacity(twin_doc.nodes.len());
    let mut suppressed_ids: HashSet<&str> = HashSet::new();
    let mut selected_group_ids: HashSet<&str> = HashSet::new();
    let mut hovered_group_ids: HashSet<&str> = HashSet::new();
    // Inherited highlight `(allow_highlight, custom_highlight_hex)` from ancestor groups.
    let mut group_highlight_cfg: HashMap<&str, (Option<bool>, Option<String>)> = HashMap::new();
    // Non-role-folder ancestor chains for dynamic 60fps zero-respawn group selection/hover inheritance.
    let mut group_ancestor_chains: HashMap<&str, Vec<String>> = HashMap::new();
    // Inherited `(color_hex, opacity_mul)` from ancestor `TransformGroup` (e.g. `switch_node_state` / data overrides).
    let mut group_visual_override: HashMap<&str, (Option<String>, f32)> = HashMap::new();
    let topo_indices = topological_node_indices(&twin_doc.nodes);
    let dynamic_unbatched_ids = static_batch_state
        .as_deref()
        .map_or(&empty_unbatched, |s| &s.dynamic_unbatched_ids);

    for &idx in &topo_indices {
        let node = &twin_doc.nodes[idx];
        let parent_id = node.parent_id.as_deref().filter(|pid| *pid != node.id);
        if parent_id.is_some_and(|pid| suppressed_ids.contains(pid)) {
            if !node.id.is_empty() {
                suppressed_ids.insert(node.id.as_str());
            }
            continue;
        }
        if !node.visible || sc.spawned_ids.contains(node.id.as_str()) {
            if !node.visible && !node.id.is_empty() {
                suppressed_ids.insert(node.id.as_str());
            }
            continue;
        }
        if node.id.starts_with("__cam_meta_")
            || node.id == "__scene_meta__"
            || node.id == "__sky_meta__"
            || matches!(
                node.extra_props.get("kitPieceType"),
                Some(TwinPropValue::Str(s)) if s.eq_ignore_ascii_case("walk-patrol")
            )
        {
            continue;
        }
        if is_node_night_hidden(node, is_night)
            || !matches_city_origin(node, &twin_doc.scene_settings.world_origin)
        {
            if !node.id.is_empty() {
                suppressed_ids.insert(node.id.as_str());
            }
            continue;
        }
        if should_cull_node_for_light3d(light3d_active, node.kind)
            && !legacy_prefab_preset(node)
                .is_some_and(|preset| preset.contains("marker") || preset.contains("plot"))
        {
            continue;
        }

        let parent_entity = parent_id
            .and_then(|pid| sc.visual_registry.get(slot, pid))
            .and_then(|rec| rec.root_entity);
        let parent_world = parent_id.and_then(|pid| world_transforms.get(pid).copied());

        let rot = Quat::from_euler(
            EulerRot::YXZ,
            node.rotation_deg[1].to_radians(),
            node.rotation_deg[0].to_radians(),
            node.rotation_deg[2].to_radians(),
        );
        let uses_independent_origin = node
            .independent_origin
            .as_ref()
            .is_some_and(|origin| origin.enabled);
        let uses_enu_root = uses_independent_origin || is_origin_compared_node(node);

        let local_pos = if parent_entity.is_some() && !uses_enu_root {
            Vec3::from_array(node.position)
        } else {
            resolve_node_enu_position_with_precision(
                node,
                &twin_doc.scene_settings.world_origin,
                twin_doc.scene_settings.quality.high_pos_precision,
            )
        };
        let local_scale = if node.kind == TwinNodeKind::TransformGroup {
            Vec3::new(
                if node.scale[0].is_finite() {
                    node.scale[0]
                } else {
                    1.0
                },
                if node.scale[1].is_finite() {
                    node.scale[1]
                } else {
                    1.0
                },
                if node.scale[2].is_finite() {
                    node.scale[2]
                } else {
                    1.0
                },
            )
        } else {
            Vec3::ONE
        };
        let local_transform = Transform::from_translation(local_pos)
            .with_rotation(rot)
            .with_scale(local_scale);
        let world_transform = match (parent_world, parent_entity) {
            (Some(pw), Some(_)) if !uses_independent_origin => pw * local_transform,
            _ => local_transform,
        };
        if !node.id.is_empty() {
            let mut stored_world = world_transform;
            if node.kind == TwinNodeKind::GltfModel {
                stored_world.scale *= crate::models::sanitized_node_scale(node.scale);
            }
            world_transforms.insert(node.id.as_str(), stored_world);
        }

        let is_role_folder = node.extra_props.contains_key("folderRole")
            || matches!(
                node.id.as_str(),
                "group-models"
                    | "group-shapes"
                    | "group-plotting"
                    | "group-gis"
                    | "group-surfaces"
                    | "group-fx"
                    | "group-animations"
                    | "group-panorama"
            );
        let is_model_container = matches!(
            node.extra_props.get("kitPieceType"),
            Some(TwinPropValue::Str(s)) if matches!(s.as_str(), "model-manager-v2" | "piece-group")
        );
        let skip_group_inherit = is_role_folder || is_model_container;
        let paired_src_id = match node.extra_props.get("sourceLayerId") {
            Some(TwinPropValue::Str(s)) if !s.is_empty() => Some(s.as_str()),
            _ => None,
        };
        let direct_selected = sel_ids
            .iter()
            .any(|id| id == &node.id || paired_src_id == Some(id.as_str()));
        let inherited_selected = parent_id.is_some_and(|pid| selected_group_ids.contains(pid));
        let direct_hovered = !direct_selected
            && hovered_id
                .as_deref()
                .is_some_and(|h| h == node.id.as_str() || paired_src_id == Some(h));
        let inherited_hovered = !direct_selected
            && !inherited_selected
            && parent_id.is_some_and(|pid| hovered_group_ids.contains(pid));

        let is_map3d_luminous = matches!(
            node.extra_props.get("mapMeshPart"),
            Some(TwinPropValue::Str(s)) if matches!(s.as_str(), "border" | "glow")
        );
        let is_map3d_node = node.extra_props.contains_key("mapMeshPart")
            || matches!(
                node.extra_props.get("isMap3d"),
                Some(TwinPropValue::Bool(true))
            )
            || matches!(
                node.extra_props.get("isMap3dChild"),
                Some(TwinPropValue::Bool(true))
            );
        let selected = direct_selected || (inherited_selected && !is_map3d_luminous);
        let hovered = direct_hovered || (inherited_hovered && !is_map3d_luminous);

        if (direct_selected || inherited_selected) && !skip_group_inherit && !node.id.is_empty() {
            selected_group_ids.insert(node.id.as_str());
        }
        if (direct_hovered || inherited_hovered) && !skip_group_inherit && !node.id.is_empty() {
            hovered_group_ids.insert(node.id.as_str());
        }

        let (parent_hl_enabled, parent_hl_color) =
            match parent_id.and_then(|pid| group_highlight_cfg.get(pid)) {
                Some((e, c)) => (*e, c.clone()),
                None => (None, None),
            };
        let own_hl_enabled = match node.extra_props.get("highlight-on-pick") {
            Some(TwinPropValue::Bool(b)) => Some(*b),
            _ => node.highlight_on_pick.then_some(true),
        };
        let own_hl_color = node.highlight_color.clone().or_else(|| {
            match node.extra_props.get("highlight-color") {
                Some(TwinPropValue::Str(s)) if !s.trim().is_empty() => Some(s.clone()),
                _ => None,
            }
        });
        let eff_hl_enabled = if direct_selected || direct_hovered {
            own_hl_enabled.or(parent_hl_enabled)
        } else {
            parent_hl_enabled.or(own_hl_enabled)
        };
        let eff_hl_color = if direct_selected || direct_hovered {
            own_hl_color.clone().or_else(|| parent_hl_color.clone())
        } else {
            parent_hl_color.clone().or_else(|| own_hl_color.clone())
        };
        if matches!(
            node.kind,
            TwinNodeKind::TransformGroup | TwinNodeKind::GltfModel
        ) && !skip_group_inherit
            && !node.id.is_empty()
        {
            if eff_hl_enabled.is_some() || eff_hl_color.is_some() {
                group_highlight_cfg
                    .insert(node.id.as_str(), (eff_hl_enabled, eff_hl_color.clone()));
            }
            let mut chain = parent_id
                .and_then(|pid| group_ancestor_chains.get(pid).cloned())
                .unwrap_or_default();
            chain.push(node.id.clone());
            if let Some(TwinPropValue::Str(src_lid)) = node.extra_props.get("sourceLayerId")
                && !src_lid.is_empty()
                && !chain.contains(src_lid)
            {
                chain.push(src_lid.clone());
            }
            group_ancestor_chains.insert(node.id.as_str(), chain);
            let parent_vis = parent_id.and_then(|pid| group_visual_override.get(pid));
            let own_color = node
                .extra_props
                .get("albedoColorOverride")
                .or_else(|| node.extra_props.get("color"))
                .and_then(|v| match v {
                    TwinPropValue::Str(s) if !s.trim().is_empty() => Some(s.clone()),
                    _ => None,
                });
            let eff_color = own_color.or_else(|| parent_vis.and_then(|(c, _)| c.clone()));
            let eff_opacity =
                (node.opacity.clamp(0.0, 1.0)) * parent_vis.map_or(1.0, |(_, op)| *op);
            if eff_color.is_some() || (eff_opacity - 1.0).abs() > 1e-4 {
                group_visual_override.insert(node.id.as_str(), (eff_color, eff_opacity));
            }
        }

        if sc
            .only_spawn_ids
            .is_some_and(|ids| !ids.contains(node.id.as_str()))
        {
            continue;
        }

        let editor_allow_highlight = is_map3d_node && own_hl_enabled != Some(false);
        let runtime_allow_highlight = eff_hl_enabled == Some(true);
        let is_non_model_overlay_node = matches!(
            node.kind,
            TwinNodeKind::Marker
                | TwinNodeKind::Flyline
                | TwinNodeKind::Fence
                | TwinNodeKind::Pipeline
                | TwinNodeKind::Streamer
                | TwinNodeKind::Polygon
                | TwinNodeKind::Heatmap
                | TwinNodeKind::VideoFusion
                | TwinNodeKind::MilitaryPlot
                | TwinNodeKind::GisImagery
                | TwinNodeKind::GisTerrain
                | TwinNodeKind::Tiles3d
                | TwinNodeKind::GisVector
        ) || matches!(
            node.extra_props
                .get("kitPieceType")
                .or_else(|| node.extra_props.get("pieceType")),
            Some(TwinPropValue::Str(s)) if s.eq_ignore_ascii_case("ao-region")
        );
        let allow_spawn_highlight = if is_editor_mode {
            editor_allow_highlight || is_non_model_overlay_node
        } else {
            runtime_allow_highlight
        };

        let mut candidate_ancestors: Vec<String> = Vec::new();
        if !node.id.is_empty() {
            let to_hl_vec4 = |hex_opt: Option<&str>| -> Vec4 {
                hex_opt.and_then(parse_hex_color).map_or(Vec4::ZERO, |c| {
                    let lin = c.to_linear();
                    Vec4::new(lin.red, lin.green, lin.blue, 1.0)
                })
            };
            let ancestor_ids = if is_map3d_luminous {
                Vec::new()
            } else {
                parent_id
                    .and_then(|pid| group_ancestor_chains.get(pid).cloned())
                    .unwrap_or_default()
            };
            if (enable_static_batch && node.kind == TwinNodeKind::Primitive)
                || (enable_marker_batch && node.kind == TwinNodeKind::Marker)
            {
                candidate_ancestors = ancestor_ids.clone();
            }
            let source_layer_id = match node.extra_props.get("sourceLayerId") {
                Some(TwinPropValue::Str(s)) if !s.is_empty() => Some(s.clone()),
                _ => None,
            };
            sc.visual_registry.set_highlight_meta(
                slot,
                &node.id,
                NodeHighlightMeta {
                    source_layer_id,
                    ancestor_ids,
                    editor_allow_highlight,
                    runtime_allow_highlight,
                    own_highlight_color: to_hl_vec4(own_hl_color.as_deref()),
                    inherited_highlight_color: to_hl_vec4(parent_hl_color.as_deref()),
                },
            );
        }

        let inherited_vis = parent_id.and_then(|pid| group_visual_override.get(pid));
        let needs_highlight_inherit = (inherited_selected || inherited_hovered)
            && !direct_selected
            && !direct_hovered
            && !is_map3d_luminous
            && (eff_hl_enabled.is_some() || eff_hl_color.is_some());
        let needs_vis_inherit = !is_map3d_luminous
            && inherited_vis.is_some_and(|(col, op)| col.is_some() || (*op - 1.0).abs() > 1e-4);

        let effective_node: std::borrow::Cow<'_, TwinSceneNode> =
            if needs_highlight_inherit || needs_vis_inherit {
                let mut cloned = node.clone();
                if needs_highlight_inherit {
                    if let Some(hl_on) = eff_hl_enabled {
                        cloned.highlight_on_pick = hl_on;
                        cloned
                            .extra_props
                            .insert("highlight-on-pick".to_owned(), TwinPropValue::Bool(hl_on));
                    }
                    if let Some(hl_col) = eff_hl_color.as_ref() {
                        cloned.highlight_color = Some(hl_col.clone());
                        cloned.extra_props.insert(
                            "highlight-color".to_owned(),
                            TwinPropValue::Str(hl_col.clone()),
                        );
                    }
                }
                if let Some((col_opt, op_mul)) = inherited_vis
                    && !is_map3d_luminous
                {
                    if let Some(col) = col_opt
                        && !cloned.extra_props.contains_key("albedoColorOverride")
                        && !cloned.extra_props.contains_key("color")
                        && matches!(
                            cloned.extra_props.get("mapMeshPart"),
                            Some(TwinPropValue::Str(s)) if s == "surface"
                        )
                    {
                        cloned.extra_props.insert(
                            "albedoColorOverride".to_owned(),
                            TwinPropValue::Str(col.clone()),
                        );
                    }
                    if (*op_mul - 1.0).abs() > 1e-4 {
                        cloned.opacity = (cloned.opacity * *op_mul).clamp(0.0, 1.0);
                    }
                }
                std::borrow::Cow::Owned(cloned)
            } else {
                std::borrow::Cow::Borrowed(node)
            };

        let spawn_node_opt =
            if enable_static_batch && effective_node.kind == TwinNodeKind::Primitive {
                crate::models::static_batch::classify_static_primitive_candidate(
                    crate::models::static_batch::StaticCandidateContext {
                        node: effective_node,
                        twin_doc,
                        node_by_id: &batch_node_by_id,
                        material_map: sc.material_map,
                        has_children_ids: &batch_has_children,
                        coupled_target_ids: &batch_coupled_targets,
                        dynamic_unbatched_ids,
                        parent_entity,
                        base_local_transform: local_transform,
                        base_world_transform: world_transform,
                        ancestor_ids: std::mem::take(&mut candidate_ancestors),
                        selected: selected && allow_spawn_highlight,
                        hovered: hovered && allow_spawn_highlight,
                    },
                    &mut static_candidates,
                )
                .map(|boxed| *boxed)
            } else {
                Some(effective_node)
            };

        if let Some(spawn_node) = spawn_node_opt {
            if enable_marker_batch
                && spawn_node.kind == TwinNodeKind::Marker
                && crate::plotting::is_delegated_plotting_child(
                    spawn_node.as_ref(),
                    &twin_doc.nodes,
                )
                .is_none()
                && !batch_coupled_targets.contains(spawn_node.id.as_str())
                && !candidate_ancestors
                    .iter()
                    .any(|aid| batch_coupled_targets.contains(aid.as_str()))
            {
                marker_collector.current_ancestors = candidate_ancestors;
                let mut marker_ctx = NodeSpawnContext {
                    slot,
                    render_layer: sc.render_layer.clone(),
                    node: spawn_node.as_ref(),
                    twin_doc,
                    material_map: sc.material_map,
                    parent_entity,
                    local_transform,
                    world_transform,
                    is_night,
                    plot_scale: sc.plot_scale,
                    weather_mods: sc.weather_mods,
                    selected: selected && allow_spawn_highlight,
                    hovered: hovered && allow_spawn_highlight,
                    commands: &mut *sc.commands,
                    meshes: &mut *sc.meshes,
                    materials: &mut *sc.materials,
                    binary_hub: sc.binary_hub,
                    visual_registry: &mut *sc.visual_registry,
                    fx_diagnostics: sc.fx_diagnostics.as_deref_mut(),
                };
                crate::plotting::markers::spawn_marker_node_with_batching(
                    &mut marker_ctx,
                    Some(&mut marker_collector),
                );
            } else {
                spawn_node_and_attach_follow_target(
                    NodeSpawnContext {
                        slot,
                        render_layer: sc.render_layer.clone(),
                        node: spawn_node.as_ref(),
                        twin_doc,
                        material_map: sc.material_map,
                        parent_entity,
                        local_transform,
                        world_transform,
                        is_night,
                        plot_scale: sc.plot_scale,
                        weather_mods: sc.weather_mods,
                        selected: selected && allow_spawn_highlight,
                        hovered: hovered && allow_spawn_highlight,
                        commands: &mut *sc.commands,
                        meshes: &mut *sc.meshes,
                        materials: &mut *sc.materials,
                        binary_hub: sc.binary_hub,
                        visual_registry: &mut *sc.visual_registry,
                        fx_diagnostics: sc.fx_diagnostics.as_deref_mut(),
                    },
                    sc.local_cloud_materials,
                );
            }
        }
    }

    if !static_candidates.is_empty() {
        let leftover = if let Some(batch_state) = static_batch_state {
            let release_cpu_mesh = !is_editor_mode
                && twin_doc.scene_settings.viewport_shading
                    != digitaltwin_scene::TwinViewportShading::Wireframe;
            crate::models::static_batch::spawn_static_primitive_batches(
                static_candidates,
                &mut crate::models::static_batch::StaticBatchSpawnParams {
                    slot,
                    render_layer: sc.render_layer,
                    material_map: sc.material_map,
                    is_night,
                    weather_mods: sc.weather_mods,
                    release_cpu_mesh,
                    binary_hub: sc.binary_hub,
                    commands: &mut *sc.commands,
                    meshes: &mut *sc.meshes,
                    materials: &mut *sc.materials,
                    visual_registry: &mut *sc.visual_registry,
                    state: batch_state,
                },
            )
        } else {
            static_candidates
        };
        for candidate in leftover {
            spawn_node_and_attach_follow_target(
                NodeSpawnContext {
                    slot,
                    render_layer: sc.render_layer.clone(),
                    node: candidate.node.as_ref(),
                    twin_doc,
                    material_map: sc.material_map,
                    parent_entity: candidate.parent_entity,
                    local_transform: candidate.base_local_transform,
                    world_transform: candidate.base_world_transform,
                    is_night,
                    plot_scale: sc.plot_scale,
                    weather_mods: sc.weather_mods,
                    selected: candidate.selected,
                    hovered: candidate.hovered,
                    commands: &mut *sc.commands,
                    meshes: &mut *sc.meshes,
                    materials: &mut *sc.materials,
                    binary_hub: sc.binary_hub,
                    visual_registry: &mut *sc.visual_registry,
                    fx_diagnostics: sc.fx_diagnostics.as_deref_mut(),
                },
                sc.local_cloud_materials,
            );
        }
    }

    let marker_candidates = marker_collector.candidates;
    if !marker_candidates.is_empty()
        && let Some(marker_state) = marker_batch_state
    {
        crate::plotting::markers::spawn_static_marker_batches(
            marker_candidates,
            &mut crate::plotting::markers::MarkerBatchSpawnParams {
                slot,
                render_layer: sc.render_layer,
                commands: &mut *sc.commands,
                meshes: &mut *sc.meshes,
                materials: &mut *sc.materials,
                visual_registry: &mut *sc.visual_registry,
                state: marker_state,
            },
        );
    }

    // Propagate leaf world bounds bottom-up into `TransformGroup` / `GltfModel` containers
    // so region groups carry accurate `NodeWorldBounds` for popups, distance checks, and gizmos.
    let mut children_by_parent: HashMap<&str, Vec<&str>> = HashMap::new();
    for n in &twin_doc.nodes {
        if let Some(pid) = n
            .parent_id
            .as_deref()
            .filter(|p| !p.is_empty() && *p != n.id)
        {
            children_by_parent
                .entry(pid)
                .or_default()
                .push(n.id.as_str());
        }
    }
    for &idx in topo_indices.iter().rev() {
        let node = &twin_doc.nodes[idx];
        if node.id.is_empty()
            || !matches!(
                node.kind,
                TwinNodeKind::TransformGroup | TwinNodeKind::GltfModel
            )
        {
            continue;
        }
        let Some(kids) = children_by_parent.get(node.id.as_str()) else {
            continue;
        };
        let mut min_p = Vec3::splat(f32::INFINITY);
        let mut max_p = Vec3::splat(f32::NEG_INFINITY);
        let is_map3d_container = matches!(
            node.extra_props.get("isMap3d"),
            Some(TwinPropValue::Bool(true))
        );
        if node.kind == TwinNodeKind::GltfModel
            && !is_map3d_container
            && let Some(own_b) = sc
                .visual_registry
                .get(slot, &node.id)
                .and_then(|r| r.world_bounds)
            && own_b
                .center
                .into_iter()
                .chain(own_b.size)
                .all(f32::is_finite)
        {
            let c = Vec3::from_array(own_b.center);
            let h = Vec3::from_array(own_b.size).abs() * 0.5;
            min_p = min_p.min(c - h);
            max_p = max_p.max(c + h);
        }
        for kid_id in kids {
            if let Some(b) = sc
                .visual_registry
                .get(slot, kid_id)
                .and_then(|r| r.world_bounds)
                && b.center.into_iter().chain(b.size).all(f32::is_finite)
            {
                let c = Vec3::from_array(b.center);
                let h = Vec3::from_array(b.size).abs() * 0.5;
                min_p = min_p.min(c - h);
                max_p = max_p.max(c + h);
            }
        }
        if min_p.x.is_finite() && max_p.x.is_finite() {
            let c = (min_p + max_p) * 0.5;
            let sz = (max_p - min_p).max(Vec3::splat(0.05));
            sc.visual_registry.set_world_bounds(
                slot,
                &node.id,
                NodeWorldBounds {
                    center: c.to_array(),
                    size: sz.to_array(),
                },
            );
        }
    }
}

/// Returns `true` when `node` is configured as night-only (`仅在夜晚显示`) and `is_night` is `false`.
#[must_use]
pub fn is_node_night_hidden(node: &TwinSceneNode, is_night: bool) -> bool {
    if is_night {
        return false;
    }
    if node.night_only {
        return true;
    }
    for key in ["only-show-night", "show-at-night", "nightOnly"] {
        match node.extra_props.get(key) {
            Some(TwinPropValue::Bool(true)) => return true,
            Some(TwinPropValue::Int(v)) if *v != 0 => return true,
            Some(TwinPropValue::Str(s)) if s.trim() == "true" || s.trim() == "1" => return true,
            _ => {}
        }
    }
    match &node.payload {
        Some(TwinNodePayload::SpotLight { night_only, .. })
        | Some(TwinNodePayload::PointLight { night_only, .. }) => *night_only,
        _ => false,
    }
}

/// **E1**: Ground/terrain/water/cloud layers must not cast self-shadow moire onto Y=0 planes.
#[must_use]
pub fn should_suppress_shadow_casting(node: &TwinSceneNode) -> bool {
    if !node.cast_shadows {
        return true;
    }
    if matches!(
        node.kind,
        TwinNodeKind::VolumetricCloud | TwinNodeKind::Water | TwinNodeKind::ShallowWater
    ) {
        return true;
    }
    matches!(
        node.kind,
        TwinNodeKind::Terrain | TwinNodeKind::GisImagery | TwinNodeKind::GisTerrain
    ) && node.position[1] <= 0.5
        && node.scale[1].abs() <= 1.5
}

/// Applies weather wetness (puddles) and snow accumulation modifiers to a PBR surface.
#[must_use]
pub fn apply_weather_to_surface(
    base_color: Color,
    roughness: f32,
    reflectance: f32,
    receive_puddles: bool,
    receive_snow: bool,
    weather_mods: SlotSurfaceModifiers,
) -> (Color, f32, f32) {
    let mut srgba = base_color.to_srgba();
    let mut out_rough = roughness;
    let mut out_refl = reflectance;

    if receive_puddles && weather_mods.wetness > 0.01 {
        let w = weather_mods.wetness.clamp(0.0, 1.0);
        let dark = 1.0 - 0.28 * w;
        srgba.red *= dark;
        srgba.green *= dark;
        srgba.blue *= dark;
        out_rough = (out_rough * (1.0 - 0.72 * w)).clamp(0.06, 1.0);
        out_refl = out_refl.max(0.35 + 0.55 * w);
    }

    if receive_snow && weather_mods.snow_cover > 0.01 {
        let s = (weather_mods.snow_cover * 0.80).clamp(0.0, 0.88);
        srgba.red = srgba.red + (0.93 - srgba.red) * s;
        srgba.green = srgba.green + (0.95 - srgba.green) * s;
        srgba.blue = srgba.blue + (0.99 - srgba.blue) * s;
        out_rough = out_rough.max(0.58);
    }

    (
        Color::srgba(srgba.red, srgba.green, srgba.blue, srgba.alpha),
        out_rough,
        out_refl,
    )
}

fn dispatch_node_to_subsystem(ctx: &mut NodeSpawnContext<'_, '_, '_>) -> NodeSpawnOutcome {
    match ctx.node.kind {
        TwinNodeKind::TransformGroup if crate::fx::constraints::is_constraint_node(ctx.node) => {
            crate::fx::spawn_node(ctx)
        }
        TwinNodeKind::TransformGroup
        | TwinNodeKind::GltfModel
        | TwinNodeKind::Primitive
        | TwinNodeKind::InstancedMesh
        | TwinNodeKind::ParametricLine => crate::models::spawn_node(ctx),
        TwinNodeKind::Water
        | TwinNodeKind::ShallowWater
        | TwinNodeKind::Terrain
        | TwinNodeKind::VegetationBrush
        | TwinNodeKind::MaterialBrush => crate::materials::spawn_node(ctx),
        TwinNodeKind::GisImagery
        | TwinNodeKind::GisTerrain
        | TwinNodeKind::Tiles3d
        | TwinNodeKind::GisVector => crate::gis::spawn_node(ctx),
        TwinNodeKind::Marker
        | TwinNodeKind::Flyline
        | TwinNodeKind::Fence
        | TwinNodeKind::Pipeline
        | TwinNodeKind::Streamer
        | TwinNodeKind::Polygon
        | TwinNodeKind::Heatmap
        | TwinNodeKind::VideoFusion
        | TwinNodeKind::MilitaryPlot => crate::plotting::spawn_node(ctx),
        TwinNodeKind::PathAnimation
        | TwinNodeKind::LayerAnimation
        | TwinNodeKind::ExplodeAnimation
        | TwinNodeKind::CarouselAnimation
        | TwinNodeKind::ParticleSystem
        | TwinNodeKind::SpotLight
        | TwinNodeKind::PointLight => crate::fx::spawn_node(ctx),
        TwinNodeKind::VolumetricCloud => NodeSpawnOutcome::FallbackProxy,
        TwinNodeKind::Panorama => NodeSpawnOutcome::Handled,
    }
}

fn compute_fallback_proxy_size(node: &TwinSceneNode, plot_scale: f32) -> [f32; 3] {
    let plot_mul = if is_light3d_plotting_or_helper_node(node.kind)
        && !matches!(
            node.kind,
            TwinNodeKind::TransformGroup | TwinNodeKind::SpotLight | TwinNodeKind::PointLight
        ) {
        plot_scale
    } else {
        1.0
    };
    let sx = (node.scale[0].abs() * plot_mul).max(0.2);
    let sy = (node.scale[1].abs() * plot_mul).max(0.2);
    let sz = (node.scale[2].abs() * plot_mul).max(0.2);
    match &node.payload {
        Some(TwinNodePayload::Primitive {
            shape: TwinPrimitiveShape::Sphere,
            radius,
            ..
        }) => {
            let d = (radius * sx).max(0.15) * 2.0;
            [d, d, d]
        }
        Some(TwinNodePayload::Primitive {
            shape: TwinPrimitiveShape::Cylinder | TwinPrimitiveShape::Cone,
            radius,
            height,
            ..
        }) => {
            let d = (radius * sx).max(0.1) * 2.0;
            [d, (height * sy).max(0.2), d]
        }
        Some(TwinNodePayload::Primitive {
            width,
            height,
            depth,
            ..
        }) => [
            (width * sx).max(0.2),
            (height * sy).max(0.2),
            (depth * sz).max(0.2),
        ],
        _ => match node.kind {
            TwinNodeKind::SpotLight | TwinNodeKind::PointLight | TwinNodeKind::Marker => {
                let d = 0.7 * sx.max(sy).max(sz).clamp(0.5, 4.0);
                [d, d, d]
            }
            _ => [sx, sy, sz],
        },
    }
}

fn spawn_v2_node_coordinated(
    mut ctx: NodeSpawnContext<'_, '_, '_>,
    local_cloud_materials: &mut Assets<LocalizedCloudMaterial>,
) {
    if ctx.node.kind != TwinNodeKind::VolumetricCloud
        && dispatch_node_to_subsystem(&mut ctx) == NodeSpawnOutcome::Handled
    {
        return;
    }

    // TransformGroup spawns a lightweight hierarchy entity (no Mesh3d) so children can attach `ChildOf`.
    if ctx.node.kind == TwinNodeKind::TransformGroup {
        let mut ecmd = ctx.commands.spawn((
            ctx.local_transform,
            Visibility::Inherited,
            ctx.render_layer.clone(),
            TwinSceneEntity {
                slot: ctx.slot,
                layer_id: ctx.node.id.clone(),
                is_root: true,
            },
        ));
        if let Some(parent) = ctx.parent_entity {
            ecmd.insert(ChildOf(parent));
        }
        attach_trigger_target_if_needed(&mut ecmd, ctx.slot, "", ctx.node);
        let entity = ecmd.id();
        ctx.visual_registry
            .register_root(ctx.slot, &ctx.node.id, entity);

        let is_ao_region = matches!(
            ctx.node
                .extra_props
                .get("kitPieceType")
                .or_else(|| ctx.node.extra_props.get("pieceType")),
            Some(TwinPropValue::Str(s)) if s.eq_ignore_ascii_case("ao-region")
        );
        if is_ao_region && ctx.node.visible {
            let enabled = match ctx
                .node
                .extra_props
                .get("enabled")
                .or_else(|| ctx.node.extra_props.get("enable"))
            {
                Some(TwinPropValue::Bool(b)) => *b,
                _ => true,
            };
            let [sx, sy, sz] = match ctx.node.extra_props.get("size") {
                Some(TwinPropValue::Vec3(v)) => [v[0], v[1], v[2]],
                Some(TwinPropValue::FloatList(v)) if v.len() >= 3 => {
                    [v[0] as f32, v[1] as f32, v[2] as f32]
                }
                _ => [100.0, 100.0, 100.0],
            };
            let helper_alpha = if enabled { 0.035 } else { 0.012 };
            let source_layer_id = match ctx.node.extra_props.get("sourceLayerId") {
                Some(TwinPropValue::Str(s)) if !s.is_empty() => Some(s.clone()),
                _ => None,
            };
            let is_editor = ctx
                .visual_registry
                .slot_interaction(ctx.slot)
                .is_none_or(|snap| snap.is_editor);
            let helper_vis = if is_editor && ctx.selected {
                Visibility::Inherited
            } else {
                Visibility::Hidden
            };
            let helper_e = ctx
                .commands
                .spawn((
                    Mesh3d(ctx.meshes.add(Cuboid::new(
                        sx.abs().max(0.1),
                        sy.abs().max(0.1),
                        sz.abs().max(0.1),
                    ))),
                    MeshMaterial3d(ctx.materials.add(StandardMaterial {
                        base_color: Color::srgba(0.95, 0.72, 0.28, helper_alpha),
                        unlit: true,
                        alpha_mode: AlphaMode::Blend,
                        cull_mode: None,
                        ..default()
                    })),
                    Transform::IDENTITY,
                    helper_vis,
                    ctx.render_layer.clone(),
                    NotShadowCaster,
                    NotShadowReceiver,
                    crate::materials::AoRegionHelperMesh,
                    crate::materials::AoRegionHelperVolume {
                        slot: ctx.slot,
                        node_id: ctx.node.id.clone(),
                        source_layer_id,
                    },
                    TwinSceneEntity {
                        slot: ctx.slot,
                        layer_id: ctx.node.id.clone(),
                        is_root: false,
                    },
                    ChildOf(entity),
                ))
                .id();
            ctx.visual_registry
                .register_child(ctx.slot, &ctx.node.id, helper_e);
        }
        return;
    }

    if matches!(
        ctx.node.kind,
        TwinNodeKind::PathAnimation
            | TwinNodeKind::LayerAnimation
            | TwinNodeKind::ExplodeAnimation
            | TwinNodeKind::CarouselAnimation
    ) {
        return;
    }

    let plot_mul = if is_light3d_plotting_or_helper_node(ctx.node.kind)
        && !matches!(
            ctx.node.kind,
            TwinNodeKind::TransformGroup | TwinNodeKind::SpotLight | TwinNodeKind::PointLight
        ) {
        ctx.plot_scale
    } else {
        1.0
    };
    let sx = (ctx.node.scale[0].abs() * plot_mul).max(0.2);
    let sy = (ctx.node.scale[1].abs() * plot_mul).max(0.2);
    let sz = (ctx.node.scale[2].abs() * plot_mul).max(0.2);

    let mesh = match &ctx.node.payload {
        Some(TwinNodePayload::Primitive {
            shape: TwinPrimitiveShape::Sphere,
            radius,
            ..
        }) => ctx.meshes.add(Sphere::new((radius * sx).max(0.15))),
        Some(TwinNodePayload::Primitive {
            shape: TwinPrimitiveShape::Cylinder,
            radius,
            height,
            ..
        }) => ctx.meshes.add(Cylinder::new(
            (radius * sx).max(0.1),
            (height * sy).max(0.2),
        )),
        Some(TwinNodePayload::Primitive {
            shape: TwinPrimitiveShape::Cone,
            radius,
            height,
            ..
        }) => ctx
            .meshes
            .add(Cone::new((radius * sx).max(0.1), (height * sy).max(0.2))),
        Some(TwinNodePayload::Primitive {
            width,
            height,
            depth,
            ..
        }) => ctx.meshes.add(Cuboid::new(
            (width * sx).max(0.2),
            (height * sy).max(0.2),
            (depth * sz).max(0.2),
        )),
        _ => match ctx.node.kind {
            TwinNodeKind::SpotLight | TwinNodeKind::PointLight | TwinNodeKind::Marker => ctx
                .meshes
                .add(Sphere::new(0.35 * sx.max(sy).max(sz).clamp(0.5, 4.0))),
            _ => ctx.meshes.add(Cuboid::new(sx, sy, sz)),
        },
    };

    // Localized volumetric cloud node (`P38` / `F7.1`) uses dedicated drifting cloud shader.
    if ctx.node.kind == TwinNodeKind::VolumetricCloud {
        let (enabled, speed, density, scale, color_hex) = match &ctx.node.payload {
            Some(TwinNodePayload::VolumetricCloud {
                enabled,
                cloud_speed,
                cloud_density,
                cloud_scale,
                cloud_color,
            }) => (
                *enabled,
                *cloud_speed,
                *cloud_density,
                *cloud_scale,
                cloud_color.as_str(),
            ),
            _ => (true, 0.5, 1.0, 3.0, "#8fbbff66"),
        };
        if !enabled {
            return;
        }
        let col = parse_hex_color(color_hex)
            .unwrap_or(Color::srgba(0.56, 0.73, 1.0, 0.45))
            .to_linear();
        let cloud_mat = local_cloud_materials.add(LocalizedCloudMaterial {
            uniforms: LocalizedCloudUniform {
                color: Vec4::new(
                    col.red,
                    col.green,
                    col.blue,
                    (col.alpha * ctx.node.opacity).clamp(0.05, 1.0),
                ),
                params: Vec4::new(speed, density, scale, 0.0),
            },
        });
        let mut ecmd = ctx.commands.spawn((
            Mesh3d(mesh),
            MeshMaterial3d(cloud_mat),
            ctx.local_transform,
            ctx.render_layer,
            NotShadowCaster,
            NotShadowReceiver,
            TwinSceneEntity {
                slot: ctx.slot,
                layer_id: ctx.node.id.clone(),
                is_root: true,
            },
        ));
        if let Some(parent) = ctx.parent_entity {
            ecmd.insert(ChildOf(parent));
        }
        attach_trigger_target_if_needed(&mut ecmd, ctx.slot, "", ctx.node);
        let entity = ecmd.id();
        ctx.visual_registry
            .register_root(ctx.slot, &ctx.node.id, entity);
        ctx.visual_registry.set_world_bounds(
            ctx.slot,
            &ctx.node.id,
            NodeWorldBounds {
                center: ctx.world_transform.translation.into(),
                size: compute_fallback_proxy_size(ctx.node, ctx.plot_scale),
            },
        );
        return;
    }

    let mat_input = MaterialResolveInput {
        node: ctx.node,
        material_map: ctx.material_map,
        is_night: ctx.is_night,
        weather_mods: ctx.weather_mods,
        selected: ctx.selected,
        hovered: ctx.hovered,
        binary_hub: ctx.binary_hub,
    };
    let mat = resolve_node_material(&mat_input, ctx.materials);
    let pbr_upgrade = build_pending_pbr_ext_upgrade(ctx.slot, &mat_input, &[]);

    let mut ecmd = ctx.commands.spawn((
        Mesh3d(mesh),
        MeshMaterial3d(mat.clone()),
        ctx.local_transform,
        ctx.render_layer,
        TwinSceneEntity {
            slot: ctx.slot,
            layer_id: ctx.node.id.clone(),
            is_root: true,
        },
    ));
    if let Some(parent) = ctx.parent_entity {
        ecmd.insert(ChildOf(parent));
    }
    if let Some(up) = pbr_upgrade {
        ecmd.insert(up);
    }
    attach_trigger_target_if_needed(&mut ecmd, ctx.slot, "", ctx.node);
    if should_suppress_shadow_casting(ctx.node) {
        ecmd.insert(NotShadowCaster);
    }
    if !ctx.node.receive_shadows {
        ecmd.insert(NotShadowReceiver);
    }
    let entity = ecmd.id();
    ctx.visual_registry
        .register_root(ctx.slot, &ctx.node.id, entity);
    ctx.visual_registry
        .register_material(ctx.slot, &ctx.node.id, mat);
    ctx.visual_registry.set_world_bounds(
        ctx.slot,
        &ctx.node.id,
        NodeWorldBounds {
            center: ctx.world_transform.translation.into(),
            size: compute_fallback_proxy_size(ctx.node, ctx.plot_scale),
        },
    );
}

#[allow(clippy::too_many_arguments)]
fn spawn_layer_prefab(
    slot: usize,
    render_layer: RenderLayers,
    layer: &LayerNode,
    material_map: &HashMap<&str, &TwinMaterialDef>,
    is_night: bool,
    weather_mods: SlotSurfaceModifiers,
    selected: bool,
    hovered: bool,
    binary_hub: Option<&BinaryAssetHub>,
    commands: &mut Commands,
    meshes: &mut Assets<Mesh>,
    materials: &mut Assets<StandardMaterial>,
    visual_registry: &mut NodeVisualRegistry,
) {
    let [r, g, b] = layer.color;
    let alpha = layer.style.opacity.clamp(0.05, 1.0);
    let emissive = LinearRgba::BLACK;

    let size = Vec3::from_array(layer.size);
    let center = Vec3::from_array(layer.center);
    let rotation = Quat::from_euler(
        EulerRot::YXZ,
        -layer.style.rotation_deg.to_radians(),
        layer.style.rotate_x_deg.to_radians(),
        layer.style.rotate_y_deg.to_radians(),
    );
    let root_transform = Transform::from_translation(center).with_rotation(rotation);
    let preset = layer.preset_id.as_deref().unwrap_or("");
    let is_ground_slab = preset == "3d-ground"
        || (size.y <= 0.6 && center.y <= 0.15 && size.x >= 4.0 && size.z >= 4.0);
    let explicit_cast_shadows = layer.node_ext.as_ref().and_then(|ext| {
        ext.extra_props.get("castShadows").and_then(|v| match v {
            TwinPropValue::Bool(b) => Some(*b),
            TwinPropValue::Str(s) => Some(s == "true" || s == "1"),
            TwinPropValue::Int(i) => Some(*i != 0),
            _ => None,
        })
    });

    let active_state_has_color = layer.node_ext.as_ref().is_some_and(|ext| {
        if let Some(TwinPropValue::Str(active)) = ext.extra_props.get("activeState")
            && active != "default"
        {
            ext.extra_props
                .contains_key(&format!("state:{active}:color"))
        } else {
            false
        }
    });
    let bound_ext = layer.node_ext.as_deref().and_then(|ext| {
        let mat_id = ext.material_id.as_deref()?;
        material_map.contains_key(mat_id).then_some(ext)
    });

    let (body_mat, pbr_upgrade) = if let Some(ext) = bound_ext {
        let mut synthetic_node = TwinSceneNode {
            id: layer.id.clone(),
            name: layer.name.clone(),
            parent_id: layer.parent_id.clone(),
            kind: ext.node_kind.unwrap_or(TwinNodeKind::Primitive),
            visible: !layer.hidden,
            position: layer.center,
            scale: [1.0, 1.0, 1.0],
            material_id: ext.material_id.clone(),
            opacity: alpha,
            payload: ext.payload.clone(),
            extra_props: ext.extra_props.clone(),
            ..TwinSceneNode::default()
        };
        if active_state_has_color {
            let to_u8 = |v: f32| (v.clamp(0.0, 1.0) * 255.0).round() as u8;
            let hex = format!("#{:02x}{:02x}{:02x}", to_u8(r), to_u8(g), to_u8(b));
            synthetic_node
                .extra_props
                .insert("color".to_owned(), TwinPropValue::Str(hex));
        }
        let mat_input = MaterialResolveInput {
            node: &synthetic_node,
            material_map,
            is_night,
            weather_mods,
            selected,
            hovered,
            binary_hub,
        };
        let mat = resolve_node_material(&mat_input, materials);
        let upgrade = build_pending_pbr_ext_upgrade(slot, &mat_input, &[]);
        (mat, upgrade)
    } else {
        let (base_metallic, base_roughness) = legacy_prefab_surface(preset);
        let base_color = Color::srgba(r, g, b, alpha);
        let (final_color, final_roughness, final_reflectance) =
            apply_weather_to_surface(base_color, base_roughness, 0.5, true, true, weather_mods);
        let alpha_mode = if final_color.alpha() < 0.99 {
            AlphaMode::Blend
        } else {
            AlphaMode::Opaque
        };
        let mat = materials.add(StandardMaterial {
            base_color: final_color,
            metallic: base_metallic,
            perceptual_roughness: final_roughness,
            reflectance: final_reflectance,
            emissive,
            alpha_mode,
            ..default()
        });
        let selection_upgrade = (selected || hovered).then(|| PendingPbrExtUpgrade {
            slot,
            node_id: layer.id.clone(),
            extension: PbrSurfaceExtension {
                uniforms: PbrExtUniform {
                    ao_meta: Vec4::new(0.0, 0.0, 0.0, final_color.alpha()),
                    ao_bake_params: Vec4::new(if selected { 1.0 } else { 0.45 }, 0.0, 0.0, 0.0),
                    ..PbrExtUniform::default()
                },
                ..PbrSurfaceExtension::default()
            },
            lightmap: None,
        });
        (mat, selection_upgrade)
    };

    let mut ecmd = commands.spawn((
        Mesh3d(meshes.add(Cuboid::from_size(size))),
        MeshMaterial3d(body_mat.clone()),
        root_transform,
        render_layer.clone(),
        TwinSceneEntity {
            slot,
            layer_id: layer.id.clone(),
            is_root: true,
        },
    ));
    if let Some(up) = pbr_upgrade {
        ecmd.insert(up);
    }
    if let Some(ext) = bound_ext
        && let Some(TwinNodePayload::Primitive { alpha_index, .. }) = &ext.payload
        && *alpha_index != 0
    {
        ecmd.insert(crate::materials::AlphaIndexSortOrder(*alpha_index));
    }
    // E1: suppress shadow casting when explicitly disabled, on default ground slabs near Y = 0,
    // or when `castShadows = true` is set on a Y = 0 ground slab; honor `castShadows = true` when
    // moved off Y = 0 (`center.y.abs() > 1e-4`).
    let suppress_shadows = explicit_cast_shadows == Some(false)
        || (is_ground_slab
            && ((explicit_cast_shadows.is_none() && center.y.abs() <= 0.5)
                || (explicit_cast_shadows == Some(true) && center.y.abs() <= 1e-4)));
    if suppress_shadows {
        ecmd.insert(NotShadowCaster);
    }
    let root_entity = ecmd.id();
    visual_registry.register_root(slot, &layer.id, root_entity);
    visual_registry.register_material(slot, &layer.id, body_mat);
    visual_registry.set_world_bounds(
        slot,
        &layer.id,
        NodeWorldBounds {
            center: layer.center,
            size: layer.size,
        },
    );

    spawn_legacy_prefab_details(
        slot,
        render_layer,
        &layer.id,
        preset,
        size,
        root_entity,
        commands,
        meshes,
        materials,
        visual_registry,
    );
}

pub(crate) fn legacy_prefab_preset(node: &TwinSceneNode) -> Option<&str> {
    match node.extra_props.get("legacyPresetId") {
        Some(TwinPropValue::Str(preset)) => Some(preset),
        _ => None,
    }
}

pub(crate) fn legacy_prefab_surface(preset: &str) -> (f32, f32) {
    let metallic = match preset {
        "3d-equipment" | "3d-sensor-tower" => 0.45,
        "3d-ground" => 0.05,
        _ => 0.18,
    };
    let roughness = match preset {
        "3d-ground" => 0.85,
        "3d-equipment" => 0.35,
        _ => 0.52,
    };
    (metallic, roughness)
}

#[allow(clippy::too_many_arguments)]
pub(crate) fn spawn_legacy_prefab_details(
    slot: usize,
    render_layer: RenderLayers,
    node_id: &str,
    preset: &str,
    size: Vec3,
    root_entity: Entity,
    commands: &mut Commands,
    meshes: &mut Assets<Mesh>,
    materials: &mut Assets<StandardMaterial>,
    visual_registry: &mut NodeVisualRegistry,
) {
    // Procedural twin detail accents matching Shanhaibi 3D prefabs (`ChildOf` root so
    // path/layer animations move the entire building prefab + accents together).
    match preset {
        "3d-building" => {
            let crown_mat = materials.add(StandardMaterial {
                base_color: Color::srgb(0.65, 0.86, 1.0),
                emissive: LinearRgba::rgb(0.18, 0.52, 0.95),
                unlit: false,
                ..default()
            });
            let child_entity = commands
                .spawn((
                    Mesh3d(meshes.add(Cuboid::from_size(Vec3::new(
                        (size.x * 0.92).max(0.1),
                        (size.y * 0.06).clamp(0.06, 0.22),
                        (size.z * 0.92).max(0.1),
                    )))),
                    MeshMaterial3d(crown_mat.clone()),
                    Transform::from_translation(Vec3::new(0.0, size.y * 0.52, 0.0)),
                    render_layer,
                    TwinSceneEntity {
                        slot,
                        layer_id: node_id.to_owned(),
                        is_root: false,
                    },
                    ChildOf(root_entity),
                ))
                .id();
            visual_registry.register_child(slot, node_id, child_entity);
            visual_registry.register_material(slot, node_id, crown_mat);
        }
        "3d-equipment" => {
            let beacon_mat = materials.add(StandardMaterial {
                base_color: Color::srgb(0.15, 0.95, 0.72),
                emissive: LinearRgba::rgb(0.1, 0.85, 0.65),
                ..default()
            });
            let rad = (size.x.min(size.z) * 0.16).clamp(0.06, 0.35);
            let child_entity = commands
                .spawn((
                    Mesh3d(meshes.add(Cylinder::new(rad, (size.y * 0.2).clamp(0.08, 0.4)))),
                    MeshMaterial3d(beacon_mat.clone()),
                    Transform::from_translation(Vec3::new(0.0, size.y * 0.58, 0.0)),
                    render_layer,
                    TwinSceneEntity {
                        slot,
                        layer_id: node_id.to_owned(),
                        is_root: false,
                    },
                    ChildOf(root_entity),
                ))
                .id();
            visual_registry.register_child(slot, node_id, child_entity);
            visual_registry.register_material(slot, node_id, beacon_mat);
        }
        "3d-sensor-tower" => {
            let halo_mat = materials.add(StandardMaterial {
                base_color: Color::srgb(0.2, 0.78, 1.0),
                emissive: LinearRgba::rgb(0.1, 0.65, 1.0),
                ..default()
            });
            let major = (size.x.min(size.z) * 0.42).clamp(0.18, 0.9);
            let child_entity = commands
                .spawn((
                    Mesh3d(meshes.add(Torus::new(major * 0.12, major))),
                    MeshMaterial3d(halo_mat.clone()),
                    Transform::from_translation(Vec3::new(0.0, size.y * 0.54, 0.0)),
                    render_layer,
                    TwinSceneEntity {
                        slot,
                        layer_id: node_id.to_owned(),
                        is_root: false,
                    },
                    ChildOf(root_entity),
                ))
                .id();
            visual_registry.register_child(slot, node_id, child_entity);
            visual_registry.register_material(slot, node_id, halo_mat);
        }
        _ => {}
    }
}

fn spawn_grid_meshes(
    slot: usize,
    render_layer: RenderLayers,
    grid_size: f32,
    grid_step: f32,
    commands: &mut Commands,
    meshes: &mut Assets<Mesh>,
    materials: &mut Assets<StandardMaterial>,
) {
    let step = if grid_step.is_finite() {
        grid_step.clamp(0.1, 100.0)
    } else {
        1.0
    };
    let total_size = if grid_size.is_finite() {
        grid_size.clamp(4.0, 4_000.0)
    } else {
        100.0
    };
    let line_count = ((total_size * 0.5) / step).floor().clamp(1.0, 200.0) as i32;
    let minor_hw = (step * 0.012).clamp(0.008, 0.25);
    let major_hw = (step * 0.026).clamp(0.016, 0.5);

    let minor_mesh = build_grid_quads_mesh(line_count, step, minor_hw, false);
    let major_mesh = build_grid_quads_mesh(line_count, step, major_hw, true);

    let minor_mat = materials.add(StandardMaterial {
        base_color: Color::srgba(0.42, 0.55, 0.68, 0.22),
        unlit: true,
        alpha_mode: AlphaMode::Blend,
        ..default()
    });
    let major_mat = materials.add(StandardMaterial {
        base_color: Color::srgba(0.50, 0.66, 0.80, 0.40),
        unlit: true,
        alpha_mode: AlphaMode::Blend,
        ..default()
    });

    for (mesh, mat) in [(minor_mesh, minor_mat), (major_mesh, major_mat)] {
        commands.spawn((
            Mesh3d(meshes.add(mesh)),
            MeshMaterial3d(mat),
            Transform::from_xyz(0.0, 0.002, 0.0),
            render_layer.clone(),
            NotShadowCaster,
            NotShadowReceiver,
            TwinSceneEntity {
                slot,
                layer_id: "__grid__".into(),
                is_root: false,
            },
            TwinGridEntity { slot },
        ));
    }
}

fn build_grid_quads_mesh(radius_lines: i32, step: f32, half_width: f32, major_only: bool) -> Mesh {
    let extent = (radius_lines as f32) * step;
    let mut positions: Vec<[f32; 3]> = Vec::new();
    let mut normals: Vec<[f32; 3]> = Vec::new();
    let mut uvs: Vec<[f32; 2]> = Vec::new();
    let mut indices: Vec<u32> = Vec::new();

    let mut push_quad = |x0: f32, z0: f32, x1: f32, z1: f32| {
        let base = positions.len() as u32;
        positions.extend_from_slice(&[[x0, 0.0, z0], [x1, 0.0, z0], [x1, 0.0, z1], [x0, 0.0, z1]]);
        normals.extend_from_slice(&[[0.0, 1.0, 0.0]; 4]);
        uvs.extend_from_slice(&[[0.0, 0.0]; 4]);
        indices.extend_from_slice(&[base, base + 2, base + 1, base, base + 3, base + 2]);
    };

    for line in -radius_lines..=radius_lines {
        let is_major = line % 5 == 0;
        if is_major != major_only {
            continue;
        }
        let offset = (line as f32) * step;
        push_quad(offset - half_width, -extent, offset + half_width, extent);
        push_quad(-extent, offset - half_width, extent, offset + half_width);
    }

    Mesh::new(
        PrimitiveTopology::TriangleList,
        RenderAssetUsages::default(),
    )
    .with_inserted_attribute(Mesh::ATTRIBUTE_POSITION, positions)
    .with_inserted_attribute(Mesh::ATTRIBUTE_NORMAL, normals)
    .with_inserted_attribute(Mesh::ATTRIBUTE_UV_0, uvs)
    .with_inserted_indices(Indices::U32(indices))
}

#[cfg(test)]
mod tests {
    use super::*;
    use bevy::{asset::io::memory::Dir, ecs::system::RunSystemOnce};
    use digitaltwin_scene::{
        ActiveRole, BoardSettings, CameraPose, CanvasDocument, RenderMode, SceneView, ZoomMode,
    };
    use rustc_hash::FxHashMap;

    #[test]
    fn e1_suppresses_shadow_casting_for_ground_water_and_clouds() {
        let mut ground = TwinSceneNode {
            kind: TwinNodeKind::Terrain,
            position: [0.0, 0.0, 0.0],
            scale: [100.0, 0.5, 100.0],
            cast_shadows: true,
            ..TwinSceneNode::default()
        };
        assert!(should_suppress_shadow_casting(&ground));

        ground.kind = TwinNodeKind::GltfModel;
        ground.cast_shadows = true;
        assert!(!should_suppress_shadow_casting(&ground));

        ground.cast_shadows = false;
        assert!(should_suppress_shadow_casting(&ground));

        ground.kind = TwinNodeKind::VolumetricCloud;
        ground.cast_shadows = true;
        assert!(should_suppress_shadow_casting(&ground));
    }

    #[test]
    fn weather_surface_modifiers_respect_receive_puddles_and_snow_flags() {
        let mods = SlotSurfaceModifiers {
            wetness: 1.0,
            snow_cover: 1.0,
            ..SlotSurfaceModifiers::default()
        };
        let base = Color::srgb(0.5, 0.5, 0.5);

        let (untouched_c, untouched_r, _) =
            apply_weather_to_surface(base, 0.8, 0.5, false, false, mods);
        assert_eq!(untouched_c.to_srgba().red, base.to_srgba().red);
        assert!((untouched_r - 0.8).abs() < 1e-4);

        let (wet_c, wet_r, wet_refl) = apply_weather_to_surface(
            base,
            0.8,
            0.5,
            true,
            false,
            SlotSurfaceModifiers {
                wetness: 1.0,
                ..SlotSurfaceModifiers::default()
            },
        );
        assert!(wet_c.to_srgba().red < base.to_srgba().red);
        assert!(wet_r < 0.4);
        assert!(wet_refl > 0.8);

        let (snow_c, _, _) = apply_weather_to_surface(
            base,
            0.3,
            0.5,
            false,
            true,
            SlotSurfaceModifiers {
                snow_cover: 1.0,
                ..SlotSurfaceModifiers::default()
            },
        );
        assert!(snow_c.to_srgba().blue > 0.85);
    }

    #[test]
    fn topological_node_indices_orders_parents_first_and_handles_cycles() {
        let nodes = vec![
            TwinSceneNode {
                id: "child".into(),
                parent_id: Some("parent".into()),
                ..TwinSceneNode::default()
            },
            TwinSceneNode {
                id: "parent".into(),
                parent_id: None,
                ..TwinSceneNode::default()
            },
            TwinSceneNode {
                id: "cycle-a".into(),
                parent_id: Some("cycle-b".into()),
                ..TwinSceneNode::default()
            },
            TwinSceneNode {
                id: "cycle-b".into(),
                parent_id: Some("cycle-a".into()),
                ..TwinSceneNode::default()
            },
        ];

        let order = topological_node_indices(&nodes);
        assert_eq!(order.len(), 4);
        let pos_parent = order.iter().position(|&i| nodes[i].id == "parent").unwrap();
        let pos_child = order.iter().position(|&i| nodes[i].id == "child").unwrap();
        assert!(pos_parent < pos_child);
    }

    #[test]
    fn sync_slot_3d_builds_child_of_hierarchy_and_populates_visual_registry() {
        let mut twin_doc = TwinSceneDocument::default();
        twin_doc.nodes.push(TwinSceneNode {
            id: "child-cube".into(),
            parent_id: Some("grp-root".into()),
            kind: TwinNodeKind::Primitive,
            position: [2.0, 3.0, 0.0],
            scale: [2.0, 2.0, 2.0],
            ..TwinSceneNode::default()
        });
        twin_doc.nodes.push(TwinSceneNode {
            id: "grp-root".into(),
            kind: TwinNodeKind::TransformGroup,
            position: [10.0, 0.0, 5.0],
            ..TwinSceneNode::default()
        });
        let doc = CanvasDocument {
            mode: RenderMode::Editor,
            active_role: ActiveRole::Board,
            active_board: BoardLayerStack {
                id: "b-3d".into(),
                name: "3D".into(),
                view: SceneView::Scene,
                camera: CameraPose::default(),
                settings: BoardSettings::default(),
                layers: Vec::new(),
                twin_scene_doc: Some(twin_doc),
            },
            foreboard: None,
            backboard: None,
            transition: None,
            selected_ids: Vec::new(),
            show_grid: false,
            show_rulers: false,
            zoom: ZoomMode::Fit,
            pan_offset: [0.0, 0.0],
        };

        let state = TwinSurfaceState::new(doc, FxHashMap::default(), FxHashMap::default(), 0.0);

        let mut app = App::new();
        app.add_plugins((MinimalPlugins, crate::TwinScene3dPlugin));
        app.insert_resource(Assets::<Mesh>::default());
        app.insert_resource(Assets::<Image>::default());
        app.insert_resource(Assets::<StandardMaterial>::default());
        app.insert_resource(Assets::<LocalizedCloudMaterial>::default());
        app.insert_resource(SceneRuntimeClock::default());
        app.insert_resource(Light3dRuntimeState::default());

        let state = std::sync::Arc::new(state);
        let state_run = state.clone();
        app.world_mut()
            .run_system_once(
                move |mut commands: Commands,
                      mut meshes: ResMut<Assets<Mesh>>,
                      mut materials: ResMut<Assets<StandardMaterial>>,
                      mut clouds: ResMut<Assets<LocalizedCloudMaterial>>,
                      mut registry: ResMut<NodeVisualRegistry>,
                      clock: Res<SceneRuntimeClock>,
                      light3d: Res<Light3dRuntimeState>,
                      binary_hub: Res<BinaryAssetHub>,
                      existing: Query<(Entity, &TwinSceneEntity)>| {
                    let mut revisions = SyncedRevisions::default();
                    let mut cam_xf = Transform::default();
                    let mut cam = Camera::default();
                    sync_slot_3d_with_context(Scene3dSyncContext {
                        slot: 0,
                        state: &state_run,
                        window_logical_size: Vec2::new(800.0, 600.0),
                        window_phys_size: UVec2::new(800, 600),
                        scale_factor: 1.0,
                        clock: &clock,
                        light3d: &light3d,
                        weather_mods: SlotSurfaceModifiers::default(),
                        revisions: &mut revisions,
                        commands: &mut commands,
                        meshes: &mut meshes,
                        materials: &mut materials,
                        local_cloud_materials: &mut clouds,
                        existing: &existing,
                        binary_hub: Some(&binary_hub),
                        visual_registry: Some(&mut registry),
                        fx_diagnostics: None,
                        cam_transform: &mut cam_xf,
                        cam_component: &mut cam,
                    });
                },
            )
            .expect("run sync_slot_3d_with_context");

        let registry = app.world().resource::<NodeVisualRegistry>();
        let grp_entity = registry
            .get(0, "grp-root")
            .and_then(|r| r.root_entity)
            .expect("grp-root registered");
        let child_rec = registry
            .get(0, "child-cube")
            .expect("child-cube registered");
        let child_entity = child_rec.root_entity.expect("child root entity");
        assert!(!child_rec.material_handles.is_empty());
        assert_eq!(
            child_rec.world_bounds,
            Some(NodeWorldBounds {
                center: [12.0, 3.0, 5.0],
                size: [2.0, 2.0, 2.0],
            })
        );

        let child_of = app
            .world()
            .entity(child_entity)
            .get::<ChildOf>()
            .expect("child-cube has ChildOf");
        assert_eq!(child_of.0, grp_entity);
    }

    #[test]
    fn twin_scene_3d_plugin_shares_memory_dir_and_initializes_subsystems() {
        let mem_dir = Dir::default();
        let mut app = App::new();
        app.insert_resource(crate::MemoryAssetDir(mem_dir.clone()));
        app.add_plugins((MinimalPlugins, crate::TwinScene3dPlugin));

        let hub = app.world().resource::<BinaryAssetHub>();
        mem_dir.insert_asset(std::path::Path::new("probe/test.bin"), vec![1, 2, 3]);
        assert!(
            hub.mem_dir()
                .get_asset(std::path::Path::new("probe/test.bin"))
                .is_some()
        );
        assert!(app.world().contains_resource::<NodeVisualRegistry>());
        assert!(app.world().contains_resource::<crate::Pending3dEvents>());

        // Exercise subsystem helpers (`tobj`, `earcutr`, `lyon_tessellation`).
        assert!(crate::models::default_obj_load_options().triangulate);
        let tris =
            crate::gis::triangulate_polygon_2d(&[0.0, 0.0, 1.0, 0.0, 1.0, 1.0, 0.0, 1.0], &[])
                .expect("square polygon triangulates");
        assert_eq!(tris.len(), 6);
        let _tess = crate::plotting::new_fill_tessellator();
    }

    #[test]
    fn legacy_3d_equipment_skips_when_migrated_gltf_exists() {
        let mut twin_doc = TwinSceneDocument::default();
        let mut gltf_node = TwinSceneNode {
            id: "migrated-pump".into(),
            kind: TwinNodeKind::GltfModel,
            ..TwinSceneNode::default()
        };
        gltf_node.extra_props.insert(
            "sourceLayerId".into(),
            TwinPropValue::Str("layer-eq-1".into()),
        );
        twin_doc.nodes.push(gltf_node);

        let doc = CanvasDocument {
            mode: RenderMode::Editor,
            active_role: ActiveRole::Board,
            active_board: BoardLayerStack {
                id: "b-dedup".into(),
                name: "Dedup".into(),
                view: SceneView::Scene,
                camera: CameraPose::default(),
                settings: BoardSettings::default(),
                layers: vec![digitaltwin_scene::LayerNode {
                    id: "layer-eq-1".into(),
                    name: "Pump".into(),
                    group_id: None,
                    parent_id: None,
                    category: digitaltwin_scene::WidgetCategory::ThreeD,
                    preset_id: Some("3d-equipment".into()),
                    center: [0.0, 1.0, 0.0],
                    size: [2.0, 2.0, 2.0],
                    color: [1.0, 1.0, 1.0],
                    hidden: false,
                    locked: false,
                    style: digitaltwin_scene::WidgetStyle::default(),
                    widget_config: digitaltwin_scene::WidgetConfig::default(),
                    has_chart: false,
                    twin_scene: None,
                    node_ext: None,
                }],
                twin_scene_doc: Some(twin_doc),
            },
            foreboard: None,
            backboard: None,
            transition: None,
            selected_ids: Vec::new(),
            show_grid: false,
            show_rulers: false,
            zoom: ZoomMode::Fit,
            pan_offset: [0.0, 0.0],
        };

        let state = TwinSurfaceState::new(doc, FxHashMap::default(), FxHashMap::default(), 0.0);
        let mut app = App::new();
        app.add_plugins((MinimalPlugins, crate::TwinScene3dPlugin));
        app.insert_resource(Assets::<Mesh>::default());
        app.insert_resource(Assets::<Image>::default());
        app.insert_resource(Assets::<StandardMaterial>::default());
        app.insert_resource(Assets::<LocalizedCloudMaterial>::default());
        app.insert_resource(SceneRuntimeClock::default());
        app.insert_resource(Light3dRuntimeState::default());

        let state = std::sync::Arc::new(state);
        let state_run = state.clone();
        app.world_mut()
            .run_system_once(
                move |mut commands: Commands,
                      mut meshes: ResMut<Assets<Mesh>>,
                      mut materials: ResMut<Assets<StandardMaterial>>,
                      mut clouds: ResMut<Assets<LocalizedCloudMaterial>>,
                      mut registry: ResMut<NodeVisualRegistry>,
                      clock: Res<SceneRuntimeClock>,
                      light3d: Res<Light3dRuntimeState>,
                      binary_hub: Res<BinaryAssetHub>,
                      existing: Query<(Entity, &TwinSceneEntity)>| {
                    let mut revisions = SyncedRevisions::default();
                    let mut cam_xf = Transform::default();
                    let mut cam = Camera::default();
                    sync_slot_3d_with_context(Scene3dSyncContext {
                        slot: 0,
                        state: &state_run,
                        window_logical_size: Vec2::new(800.0, 600.0),
                        window_phys_size: UVec2::new(800, 600),
                        scale_factor: 1.0,
                        clock: &clock,
                        light3d: &light3d,
                        weather_mods: SlotSurfaceModifiers::default(),
                        revisions: &mut revisions,
                        commands: &mut commands,
                        meshes: &mut meshes,
                        materials: &mut materials,
                        local_cloud_materials: &mut clouds,
                        existing: &existing,
                        binary_hub: Some(&binary_hub),
                        visual_registry: Some(&mut registry),
                        fx_diagnostics: None,
                        cam_transform: &mut cam_xf,
                        cam_component: &mut cam,
                    });
                },
            )
            .expect("run sync_slot_3d_with_context");

        let spawned_layers: Vec<String> = app
            .world_mut()
            .query::<&TwinSceneEntity>()
            .iter(app.world())
            .map(|e| e.layer_id.clone())
            .collect();
        assert!(
            !spawned_layers.iter().any(|id| id == "layer-eq-1"),
            "legacy 3d-equipment prefab must be skipped when migrated GltfModel references sourceLayerId"
        );
    }

    #[test]
    fn paired_layers_skip_while_unpaired_legacy_layers_still_spawn() {
        let mut twin_doc = TwinSceneDocument::default();
        let mut prim_node = TwinSceneNode {
            id: "node-obj-1".into(),
            kind: TwinNodeKind::Primitive,
            position: [0.0, 1.0, 0.0],
            ..TwinSceneNode::default()
        };
        prim_node
            .extra_props
            .insert("sourceLayerId".into(), TwinPropValue::Str("obj-1".into()));
        let mut anim_node = TwinSceneNode {
            id: "node-obj-2".into(),
            kind: TwinNodeKind::LayerAnimation,
            position: [0.0, 1.5, 0.0],
            ..TwinSceneNode::default()
        };
        anim_node
            .extra_props
            .insert("sourceLayerId".into(), TwinPropValue::Str("obj-2".into()));
        let mut ps_node = TwinSceneNode {
            id: "node-obj-3".into(),
            kind: TwinNodeKind::ParticleSystem,
            position: [2.0, 1.0, 0.0],
            ..TwinSceneNode::default()
        };
        ps_node
            .extra_props
            .insert("sourceLayerId".into(), TwinPropValue::Str("obj-3".into()));
        twin_doc.nodes.extend([prim_node, anim_node, ps_node]);

        let make_layer = |id: &str, preset: &str| digitaltwin_scene::LayerNode {
            id: id.into(),
            name: id.into(),
            group_id: None,
            parent_id: None,
            category: digitaltwin_scene::WidgetCategory::ThreeD,
            preset_id: Some(preset.into()),
            center: [0.0, 1.0, 0.0],
            size: [2.0, 2.0, 2.0],
            color: [1.0, 1.0, 1.0],
            hidden: false,
            locked: false,
            style: digitaltwin_scene::WidgetStyle::default(),
            widget_config: digitaltwin_scene::WidgetConfig::default(),
            has_chart: false,
            twin_scene: None,
            node_ext: None,
        };

        let doc = CanvasDocument {
            mode: RenderMode::Editor,
            active_role: ActiveRole::Board,
            active_board: BoardLayerStack {
                id: "b-dedup-all".into(),
                name: "DedupAll".into(),
                view: SceneView::Scene,
                camera: CameraPose::default(),
                settings: BoardSettings::default(),
                layers: vec![
                    make_layer("obj-1", "3d-model-box"),
                    make_layer("obj-2", "3d-fx-layer-animation"),
                    make_layer("obj-3", "3d-fx-particle-cone"),
                    make_layer("legacy-bldg", "3d-building"),
                ],
                twin_scene_doc: Some(twin_doc),
            },
            foreboard: None,
            backboard: None,
            transition: None,
            selected_ids: Vec::new(),
            show_grid: false,
            show_rulers: false,
            zoom: ZoomMode::Fit,
            pan_offset: [0.0, 0.0],
        };

        let state = TwinSurfaceState::new(doc, FxHashMap::default(), FxHashMap::default(), 0.0);
        let mut app = App::new();
        app.add_plugins((MinimalPlugins, crate::TwinScene3dPlugin));
        app.insert_resource(Assets::<Mesh>::default());
        app.insert_resource(Assets::<Image>::default());
        app.insert_resource(Assets::<StandardMaterial>::default());
        app.insert_resource(Assets::<LocalizedCloudMaterial>::default());
        app.insert_resource(SceneRuntimeClock::default());
        app.insert_resource(Light3dRuntimeState::default());

        let state = std::sync::Arc::new(state);
        let state_run = state.clone();
        app.world_mut()
            .run_system_once(
                move |mut commands: Commands,
                      mut meshes: ResMut<Assets<Mesh>>,
                      mut materials: ResMut<Assets<StandardMaterial>>,
                      mut clouds: ResMut<Assets<LocalizedCloudMaterial>>,
                      mut registry: ResMut<NodeVisualRegistry>,
                      clock: Res<SceneRuntimeClock>,
                      light3d: Res<Light3dRuntimeState>,
                      binary_hub: Res<BinaryAssetHub>,
                      existing: Query<(Entity, &TwinSceneEntity)>| {
                    let mut revisions = SyncedRevisions::default();
                    let mut cam_xf = Transform::default();
                    let mut cam = Camera::default();
                    sync_slot_3d_with_context(Scene3dSyncContext {
                        slot: 0,
                        state: &state_run,
                        window_logical_size: Vec2::new(800.0, 600.0),
                        window_phys_size: UVec2::new(800, 600),
                        scale_factor: 1.0,
                        clock: &clock,
                        light3d: &light3d,
                        weather_mods: SlotSurfaceModifiers::default(),
                        revisions: &mut revisions,
                        commands: &mut commands,
                        meshes: &mut meshes,
                        materials: &mut materials,
                        local_cloud_materials: &mut clouds,
                        existing: &existing,
                        binary_hub: Some(&binary_hub),
                        visual_registry: Some(&mut registry),
                        fx_diagnostics: None,
                        cam_transform: &mut cam_xf,
                        cam_component: &mut cam,
                    });
                },
            )
            .expect("run sync_slot_3d_with_context");

        let spawned_layers: Vec<String> = app
            .world_mut()
            .query::<&TwinSceneEntity>()
            .iter(app.world())
            .map(|e| e.layer_id.clone())
            .collect();
        assert!(!spawned_layers.iter().any(|id| id == "obj-1"));
        assert!(!spawned_layers.iter().any(|id| id == "obj-2"));
        assert!(!spawned_layers.iter().any(|id| id == "obj-3"));
        assert!(
            spawned_layers.iter().any(|id| id == "legacy-bldg"),
            "unpaired legacy v1 layer without sourceLayerId must still spawn"
        );
        assert!(spawned_layers.iter().any(|id| id == "node-obj-1"));
    }

    #[test]
    fn spawn_layer_prefab_registers_visual_registry_and_attaches_child_accents() {
        use std::time::Duration;

        let mut twin_doc = TwinSceneDocument::default();
        twin_doc.nodes.push(TwinSceneNode {
            id: "path-1".into(),
            kind: TwinNodeKind::PathAnimation,
            payload: Some(TwinNodePayload::PathAnimation {
                target_node_id: "办公塔楼 A".into(),
                waypoints: vec![[0.0, 1.6, 0.0], [10.0, 1.6, 0.0]],
                trail_kind: digitaltwin_scene::TwinPathTrailKind::default(),
                trail_size: 0.2,
                passed_texture_url: None,
                unpassed_texture_url: None,
                playing: true,
                loop_anim: false,
                speed: 5.0,
                start_frame: 0.0,
                end_frame: 1.0,
                ext: Default::default(),
            }),
            ..TwinSceneNode::default()
        });

        let doc = CanvasDocument {
            mode: RenderMode::Preview,
            active_role: ActiveRole::Board,
            active_board: BoardLayerStack {
                id: "b-park".into(),
                name: "Park".into(),
                view: SceneView::Scene,
                camera: CameraPose::default(),
                settings: BoardSettings::default(),
                layers: vec![digitaltwin_scene::LayerNode {
                    id: "办公塔楼 A".into(),
                    name: "办公塔楼 A".into(),
                    group_id: None,
                    parent_id: None,
                    category: digitaltwin_scene::WidgetCategory::ThreeD,
                    preset_id: Some("3d-building".into()),
                    center: [-2.8, 1.6, -1.1],
                    size: [1.25, 3.2, 1.4],
                    color: [0.2, 0.66, 0.91],
                    hidden: false,
                    locked: false,
                    style: digitaltwin_scene::WidgetStyle::default(),
                    widget_config: digitaltwin_scene::WidgetConfig::default(),
                    has_chart: false,
                    twin_scene: None,
                    node_ext: None,
                }],
                twin_scene_doc: Some(twin_doc),
            },
            foreboard: None,
            backboard: None,
            transition: None,
            selected_ids: Vec::new(),
            show_grid: false,
            show_rulers: false,
            zoom: ZoomMode::Fit,
            pan_offset: [0.0, 0.0],
        };

        let state = std::sync::Arc::new(TwinSurfaceState::new(
            doc,
            FxHashMap::default(),
            FxHashMap::default(),
            0.0,
        ));
        let mut app = App::new();
        app.add_plugins((MinimalPlugins, crate::TwinScene3dPlugin));
        app.insert_resource(bevy::time::TimeUpdateStrategy::ManualDuration(
            Duration::from_secs_f32(0.5),
        ));
        app.insert_resource(Assets::<Mesh>::default());
        app.insert_resource(Assets::<Image>::default());
        app.insert_resource(Assets::<StandardMaterial>::default());
        app.insert_resource(Assets::<LocalizedCloudMaterial>::default());
        app.insert_resource(SceneRuntimeClock::default());
        app.insert_resource(Light3dRuntimeState::default());

        let state_run = state.clone();
        app.world_mut()
            .run_system_once(
                move |mut commands: Commands,
                      mut meshes: ResMut<Assets<Mesh>>,
                      mut materials: ResMut<Assets<StandardMaterial>>,
                      mut clouds: ResMut<Assets<LocalizedCloudMaterial>>,
                      mut registry: ResMut<NodeVisualRegistry>,
                      clock: Res<SceneRuntimeClock>,
                      light3d: Res<Light3dRuntimeState>,
                      binary_hub: Res<BinaryAssetHub>,
                      existing: Query<(Entity, &TwinSceneEntity)>| {
                    let mut revisions = SyncedRevisions::default();
                    let mut cam_xf = Transform::default();
                    let mut cam = Camera::default();
                    sync_slot_3d_with_context(Scene3dSyncContext {
                        slot: 0,
                        state: &state_run,
                        window_logical_size: Vec2::new(800.0, 600.0),
                        window_phys_size: UVec2::new(800, 600),
                        scale_factor: 1.0,
                        clock: &clock,
                        light3d: &light3d,
                        weather_mods: SlotSurfaceModifiers::default(),
                        revisions: &mut revisions,
                        commands: &mut commands,
                        meshes: &mut meshes,
                        materials: &mut materials,
                        local_cloud_materials: &mut clouds,
                        existing: &existing,
                        binary_hub: Some(&binary_hub),
                        visual_registry: Some(&mut registry),
                        fx_diagnostics: None,
                        cam_transform: &mut cam_xf,
                        cam_component: &mut cam,
                    });
                },
            )
            .expect("sync scene");

        let rec = app
            .world()
            .resource::<NodeVisualRegistry>()
            .get(0, "办公塔楼 A")
            .expect("cuboid root registered in NodeVisualRegistry")
            .clone();
        let root_entity = rec.root_entity.expect("root entity");
        assert!(
            !rec.child_entities.is_empty(),
            "3d-building accent child entity must be registered"
        );
        let child_entity = rec.child_entities[0];
        assert_eq!(
            app.world()
                .entity(child_entity)
                .get::<ChildOf>()
                .map(|c| c.0),
            Some(root_entity),
            "accent entity must attach via ChildOf(root_entity)"
        );

        // Step path animation and confirm cuboid root entity translates along path.
        for _ in 0..3 {
            app.update();
        }
        let root_x = app
            .world()
            .entity(root_entity)
            .get::<Transform>()
            .expect("tf")
            .translation
            .x;
        assert!(
            root_x > 0.5,
            "expected path animation to translate 办公塔楼 A along +X, got {root_x}"
        );
    }

    #[test]
    fn preview_selection_and_deselection_preserve_gltf_and_explode_entities() {
        use crate::fx::ExplodeAnimationRunner;
        use crate::models::gltf_loader::PendingGltfModel;

        let mut twin_doc = TwinSceneDocument::default();
        twin_doc.nodes.push(TwinSceneNode {
            id: "model-1".into(),
            kind: TwinNodeKind::GltfModel,
            selectable: true,
            visible: true,
            payload: Some(TwinNodePayload::GltfModel {
                model_url: "/assets/assembly.glb".into(),
                show_sub_elements: true,
                clipping_enabled: false,
                clipping_normal: [0.0, 1.0, 0.0],
                clipping_distance: 0.0,
                animation_clips: Vec::new(),
                active_clip: None,
            }),
            ..TwinSceneNode::default()
        });
        twin_doc.nodes.push(TwinSceneNode {
            id: "explode-1".into(),
            kind: TwinNodeKind::ExplodeAnimation,
            visible: true,
            payload: Some(TwinNodePayload::ExplodeAnimation {
                target_group_id: "model-1".into(),
                explode_speed: 3.0,
                gather_speed: 3.0,
                distance_factor: 2.0,
                ext: Default::default(),
            }),
            ..TwinSceneNode::default()
        });

        let doc = CanvasDocument {
            mode: RenderMode::Preview,
            active_role: ActiveRole::Board,
            active_board: BoardLayerStack {
                id: "b-prev".into(),
                name: "Preview".into(),
                view: SceneView::Scene,
                camera: CameraPose::default(),
                settings: BoardSettings::default(),
                layers: Vec::new(),
                twin_scene_doc: Some(twin_doc),
            },
            foreboard: None,
            backboard: None,
            transition: None,
            selected_ids: Vec::new(),
            show_grid: false,
            show_rulers: false,
            zoom: ZoomMode::Fit,
            pan_offset: [0.0, 0.0],
        };

        let mut state = TwinSurfaceState::new(doc, FxHashMap::default(), FxHashMap::default(), 0.0);
        state.sync_viewport_size(1280.0, 720.0);
        let mut bounds = super::HashMap::new();
        bounds.insert(
            "model-1".to_owned(),
            NodeWorldBounds {
                center: [0.0, 0.0, 0.0],
                size: [4.0, 4.0, 4.0],
            },
        );
        state.sync_node_world_bounds(bounds);

        let mut app = App::new();
        app.add_plugins((MinimalPlugins, crate::TwinScene3dPlugin));
        app.insert_resource(Assets::<Mesh>::default());
        app.insert_resource(Assets::<Image>::default());
        app.insert_resource(Assets::<StandardMaterial>::default());
        app.insert_resource(Assets::<LocalizedCloudMaterial>::default());
        app.insert_resource(SceneRuntimeClock::default());
        app.insert_resource(Light3dRuntimeState::default());

        let state_res = std::sync::Arc::new(parking_lot::Mutex::new(state));
        let revisions = std::sync::Arc::new(parking_lot::Mutex::new(SyncedRevisions::default()));

        let run_sync = |app: &mut App| {
            let s_arc = state_res.clone();
            let r_arc = revisions.clone();
            app.world_mut()
                .run_system_once(
                    move |mut commands: Commands,
                          mut meshes: ResMut<Assets<Mesh>>,
                          mut materials: ResMut<Assets<StandardMaterial>>,
                          mut clouds: ResMut<Assets<LocalizedCloudMaterial>>,
                          mut registry: ResMut<NodeVisualRegistry>,
                          clock: Res<SceneRuntimeClock>,
                          light3d: Res<Light3dRuntimeState>,
                          binary_hub: Res<BinaryAssetHub>,
                          existing: Query<(Entity, &TwinSceneEntity)>| {
                        let s = s_arc.lock();
                        let mut revs = r_arc.lock();
                        let mut cam_xf = Transform::default();
                        let mut cam = Camera::default();
                        sync_slot_3d_with_context(Scene3dSyncContext {
                            slot: 0,
                            state: &s,
                            window_logical_size: Vec2::new(1280.0, 720.0),
                            window_phys_size: UVec2::new(1280, 720),
                            scale_factor: 1.0,
                            clock: &clock,
                            light3d: &light3d,
                            weather_mods: SlotSurfaceModifiers::default(),
                            revisions: &mut revs,
                            commands: &mut commands,
                            meshes: &mut meshes,
                            materials: &mut materials,
                            local_cloud_materials: &mut clouds,
                            existing: &existing,
                            binary_hub: Some(&binary_hub),
                            visual_registry: Some(&mut registry),
                            fx_diagnostics: None,
                            cam_transform: &mut cam_xf,
                            cam_component: &mut cam,
                        });
                    },
                )
                .expect("sync scene");
        };

        run_sync(&mut app);

        let initial_model_ent = app
            .world()
            .resource::<NodeVisualRegistry>()
            .get(0, "model-1")
            .and_then(|r| r.root_entity)
            .expect("model-1 root");
        let initial_explode_ent = app
            .world()
            .resource::<NodeVisualRegistry>()
            .get(0, "explode-1")
            .and_then(|r| r.root_entity)
            .expect("explode-1 root");
        assert!(
            app.world()
                .entity(initial_model_ent)
                .contains::<PendingGltfModel>()
        );
        assert!(
            app.world()
                .entity(initial_explode_ent)
                .contains::<ExplodeAnimationRunner>()
        );

        // Simulate Preview hover + stationary left-click selection + stationary right-click deselection.
        {
            let mut s = state_res.lock();
            s.dirty_draw = false;
            s.pointer_move(640.0, 360.0, false, false);
            s.pointer_down(640.0, 360.0, 0, false, false, false);
            s.pointer_up(640.0, 360.0, true);
            assert!(s.dirty_draw);
            assert_eq!(s.scene_selected_node_id.as_deref(), Some("model-1"));
            assert_eq!(s.pending_fx_clicks, vec![(0, Some("model-1".to_owned()))]);
        }
        run_sync(&mut app);

        let after_click_model_ent = app
            .world()
            .resource::<NodeVisualRegistry>()
            .get(0, "model-1")
            .and_then(|r| r.root_entity);
        let after_click_explode_ent = app
            .world()
            .resource::<NodeVisualRegistry>()
            .get(0, "explode-1")
            .and_then(|r| r.root_entity);
        assert_eq!(after_click_model_ent, Some(initial_model_ent));
        assert_eq!(after_click_explode_ent, Some(initial_explode_ent));
        assert!(
            app.world()
                .entity(initial_explode_ent)
                .contains::<ExplodeAnimationRunner>()
        );

        // Right-click deselection in Preview must also keep the exact entities alive.
        {
            let mut s = state_res.lock();
            s.pending_fx_clicks.clear();
            s.dirty_draw = false;
            s.pointer_down(640.0, 360.0, 2, false, false, false);
            s.pointer_up(640.0, 360.0, true);
            assert!(s.dirty_draw);
            assert_eq!(s.scene_selected_node_id, None);
            assert_eq!(s.pending_fx_clicks, vec![(2, None)]);
        }
        run_sync(&mut app);

        assert_eq!(
            app.world()
                .resource::<NodeVisualRegistry>()
                .get(0, "model-1")
                .and_then(|r| r.root_entity),
            Some(initial_model_ent)
        );
        assert_eq!(
            app.world()
                .resource::<NodeVisualRegistry>()
                .get(0, "explode-1")
                .and_then(|r| r.root_entity),
            Some(initial_explode_ent)
        );
    }

    #[test]
    fn ground_slab_prefab_honors_explicit_cast_shadows_off_y_zero() {
        let make_ground = |id: &str, y: f32, cast_shadows: Option<bool>| {
            let mut extra_props = std::collections::BTreeMap::new();
            if let Some(cs) = cast_shadows {
                extra_props.insert("castShadows".to_owned(), TwinPropValue::Bool(cs));
            }
            LayerNode {
                id: id.to_owned(),
                name: "场地".to_owned(),
                group_id: None,
                parent_id: None,
                category: digitaltwin_scene::WidgetCategory::ThreeD,
                preset_id: Some("3d-ground".to_owned()),
                center: [0.0, y, 0.0],
                size: [9.5, 0.42, 7.5],
                color: [0.2, 0.3, 0.4],
                hidden: false,
                locked: false,
                style: digitaltwin_scene::WidgetStyle::default(),
                widget_config: digitaltwin_scene::WidgetConfig::default(),
                has_chart: false,
                twin_scene: None,
                node_ext: (!extra_props.is_empty()).then(|| {
                    Box::new(digitaltwin_scene::TwinNodeExt {
                        extra_props,
                        ..digitaltwin_scene::TwinNodeExt::default()
                    })
                }),
            }
        };

        let mut world = World::new();
        let mut meshes = Assets::<Mesh>::default();
        let mut materials = Assets::<StandardMaterial>::default();
        let mut reg = NodeVisualRegistry::default();
        let mat_map = super::HashMap::new();

        let layers = [
            make_ground("g-default", -0.21, None),
            make_ground("g-y0-on", 0.0, Some(true)),
            make_ground("g-y5-on", -5.0, Some(true)),
            make_ground("g-y5-off", -5.0, Some(false)),
        ];

        let mut queue = bevy::ecs::world::CommandQueue::default();
        {
            let mut commands = Commands::new(&mut queue, &world);
            for layer in &layers {
                spawn_layer_prefab(
                    0,
                    RenderLayers::layer(0),
                    layer,
                    &mat_map,
                    false,
                    SlotSurfaceModifiers::default(),
                    false,
                    false,
                    None,
                    &mut commands,
                    &mut meshes,
                    &mut materials,
                    &mut reg,
                );
            }
        }
        queue.apply(&mut world);

        let has_not_caster = |id: &str| {
            let e = reg
                .get(0, id)
                .and_then(|r| r.root_entity)
                .expect("registered root");
            world.entity(e).contains::<NotShadowCaster>()
        };

        assert!(
            has_not_caster("g-default"),
            "default Y=-0.21 ground slab without explicit castShadows must suppress shadows"
        );
        assert!(
            has_not_caster("g-y0-on"),
            "Y=0 ground slab must still suppress self-shadow moire even with castShadows=true"
        );
        assert!(
            !has_not_caster("g-y5-on"),
            "Y=-5 ground slab with explicit castShadows=true must cast shadows"
        );
        assert!(
            has_not_caster("g-y5-off"),
            "Y=-5 ground slab with explicit castShadows=false must suppress shadows"
        );
    }

    #[test]
    fn telemetry_counts_primitives_dedups_instanced_batches_and_includes_tiles3d() {
        use crate::{
            gis::tiles3d::{Tiles3dLightingConfig, Tiles3dNodeRuntime},
            models::InstancedDrawBatchKey,
        };

        let mut app = App::new();
        app.add_plugins(MinimalPlugins);
        app.insert_resource(Assets::<Mesh>::default());

        let cube_mesh = app
            .world_mut()
            .resource_mut::<Assets<Mesh>>()
            .add(Mesh::from(Cuboid::from_size(Vec3::ONE)));
        let cube_verts = app
            .world()
            .resource::<Assets<Mesh>>()
            .get(&cube_mesh)
            .expect("cube")
            .count_vertices();

        // 1,050 separate primitive entities -> 1,050 draw calls (T2-01-06)
        for i in 0..1_050 {
            app.world_mut().spawn((
                Mesh3d(cube_mesh.clone()),
                TwinSceneEntity {
                    slot: 0,
                    layer_id: format!("prim-{i}"),
                    is_root: true,
                },
            ));
        }

        // 50 unmerged instanced children sharing 1 batch key -> 1 draw call (T2-06-04)
        for i in 0..50 {
            app.world_mut().spawn((
                Mesh3d(cube_mesh.clone()),
                TwinSceneEntity {
                    slot: 0,
                    layer_id: format!("inst-{i}"),
                    is_root: false,
                },
                InstancedDrawBatchKey {
                    slot: 0,
                    root_id: "inst-batch".to_owned(),
                    flipped: false,
                },
            ));
        }

        // 1,080 visible Tiles3dNodeRuntime tiles (half with WorldAssetRoot descendant Mesh3d,
        // half awaiting instantiation) + 1 hidden coarse parent + 1 .pnts with direct Mesh3d
        for i in 0..540 {
            let child_mesh = app.world_mut().spawn(Mesh3d(cube_mesh.clone())).id();
            app.world_mut()
                .spawn((
                    Visibility::Inherited,
                    Tiles3dNodeRuntime {
                        slot: 0,
                        node_id: "tiles-1".to_owned(),
                        geometric_error: 10.0,
                        depth: 1,
                        max_depth: 2,
                        skip_levels: false,
                        prefer_leaf_tiles: false,
                        preload_hidden: false,
                        sse_threshold: 16.0,
                        lighting: Tiles3dLightingConfig::default(),
                        material: None,
                        base_tint: Color::WHITE,
                        is_leaf: true,
                    },
                ))
                .add_child(child_mesh);
            let _ = i;
        }
        for _ in 0..540 {
            app.world_mut().spawn((
                Visibility::Inherited,
                Tiles3dNodeRuntime {
                    slot: 0,
                    node_id: "tiles-1".to_owned(),
                    geometric_error: 10.0,
                    depth: 1,
                    max_depth: 2,
                    skip_levels: false,
                    prefer_leaf_tiles: false,
                    preload_hidden: false,
                    sse_threshold: 16.0,
                    lighting: Tiles3dLightingConfig::default(),
                    material: None,
                    base_tint: Color::WHITE,
                    is_leaf: true,
                },
            ));
        }
        // Hidden coarse root tile -> 0 draw calls
        app.world_mut().spawn((
            Visibility::Hidden,
            Tiles3dNodeRuntime {
                slot: 0,
                node_id: "tiles-1".to_owned(),
                geometric_error: 100.0,
                depth: 0,
                max_depth: 2,
                skip_levels: false,
                prefer_leaf_tiles: false,
                preload_hidden: false,
                sse_threshold: 16.0,
                lighting: Tiles3dLightingConfig::default(),
                material: None,
                base_tint: Color::WHITE,
                is_leaf: false,
            },
        ));
        // Direct .pnts tile already carrying TwinSceneEntity + Mesh3d -> counted once, not twice
        app.world_mut().spawn((
            Mesh3d(cube_mesh.clone()),
            Visibility::Inherited,
            ViewVisibility::VISIBLE,
            TwinSceneEntity {
                slot: 0,
                layer_id: "tiles-pnts".to_owned(),
                is_root: false,
            },
            Tiles3dNodeRuntime {
                slot: 0,
                node_id: "tiles-pnts".to_owned(),
                geometric_error: 0.0,
                depth: 0,
                max_depth: 1,
                skip_levels: false,
                prefer_leaf_tiles: false,
                preload_hidden: false,
                sse_threshold: 16.0,
                lighting: Tiles3dLightingConfig::default(),
                material: None,
                base_tint: Color::WHITE,
                is_leaf: true,
            },
        ));

        let (draw_calls, vertices, _) = app
            .world_mut()
            .run_system_once(
                |meshes: Res<Assets<Mesh>>, telemetry_q: SlotDrawTelemetryQueries<'_, '_>| {
                    compute_slot_draw_telemetry(0, &meshes, &telemetry_q)
                },
            )
            .expect("telemetry query");

        // 1,050 primitives + 1 instanced batch + 1,080 tiles3d + 1 .pnts = 2,132
        assert_eq!(draw_calls, 2_132);
        // 1,050 + 50 + 540 + 1 = 1,641 mesh instances contributing vertices
        assert_eq!(vertices, (1_641 * cube_verts) as u32);
    }

    #[test]
    fn e5_non_leaf_clipping_target_preserves_grid_and_primitive_entities() {
        use crate::models::ClipPlaneCutter;

        let make_doc = |clip_enabled: bool, target_id: Option<&str>| {
            let mut plane = TwinSceneNode {
                id: "plane-1".into(),
                kind: TwinNodeKind::Primitive,
                position: [0.0, 0.0, 0.0],
                payload: Some(TwinNodePayload::Primitive {
                    shape: TwinPrimitiveShape::Plane,
                    radius: 1.0,
                    hemisphere_ratio: 1.0,
                    width: 10.0,
                    height: 1.0,
                    depth: 10.0,
                    subdivisions: 1,
                    polygon_points: Vec::new(),
                    use_independent_origin: false,
                    follow_path_rotation: false,
                    receive_decals: false,
                    face_camera: digitaltwin_scene::TwinFaceCameraMode::None,
                    skip_shallow_water: false,
                    use_vertex_colors: false,
                    alpha_index: 0,
                    reflection_thickness: 10.0,
                    vr_ground: false,
                    heat_distortion: false,
                    is_room: false,
                    clipping_target_id: target_id.map(str::to_owned),
                }),
                ..TwinSceneNode::default()
            };
            if clip_enabled {
                plane
                    .extra_props
                    .insert("clip".into(), TwinPropValue::Bool(true));
                plane
                    .extra_props
                    .insert("clippingEnabled".into(), TwinPropValue::Bool(true));
            }
            if let Some(tid) = target_id {
                plane
                    .extra_props
                    .insert("affect-targets".into(), TwinPropValue::Str(tid.to_owned()));
                plane.extra_props.insert(
                    "clippingTargetId".into(),
                    TwinPropValue::Str(tid.to_owned()),
                );
            }
            let twin_doc = TwinSceneDocument {
                nodes: vec![
                    TwinSceneNode {
                        id: "grp-1".into(),
                        kind: TwinNodeKind::TransformGroup,
                        ..TwinSceneNode::default()
                    },
                    TwinSceneNode {
                        id: "box-1".into(),
                        kind: TwinNodeKind::Primitive,
                        position: [0.0, 1.0, 0.0],
                        ..TwinSceneNode::default()
                    },
                    plane,
                ],
                ..TwinSceneDocument::default()
            };
            CanvasDocument {
                mode: RenderMode::Editor,
                active_role: ActiveRole::Board,
                active_board: BoardLayerStack {
                    id: "b-e5".into(),
                    name: "E5".into(),
                    view: SceneView::Scene,
                    camera: CameraPose::default(),
                    settings: BoardSettings::default(),
                    layers: Vec::new(),
                    twin_scene_doc: Some(twin_doc),
                },
                foreboard: None,
                backboard: None,
                transition: None,
                selected_ids: vec!["plane-1".into()],
                show_grid: true,
                show_rulers: false,
                zoom: ZoomMode::Fit,
                pan_offset: [0.0, 0.0],
            }
        };

        let mut app = App::new();
        app.add_plugins((MinimalPlugins, crate::TwinScene3dPlugin));
        app.insert_resource(Assets::<Mesh>::default());
        app.insert_resource(Assets::<Image>::default());
        app.insert_resource(Assets::<StandardMaterial>::default());
        app.insert_resource(Assets::<LocalizedCloudMaterial>::default());
        app.insert_resource(SceneRuntimeClock::default());
        app.insert_resource(Light3dRuntimeState::default());

        let state_res = std::sync::Arc::new(parking_lot::Mutex::new(TwinSurfaceState::new(
            make_doc(false, None),
            FxHashMap::default(),
            FxHashMap::default(),
            0.0,
        )));
        let revisions = std::sync::Arc::new(parking_lot::Mutex::new(SyncedRevisions::default()));

        let run_sync = |app: &mut App| {
            let s_arc = state_res.clone();
            let r_arc = revisions.clone();
            app.world_mut()
                .run_system_once(
                    move |mut commands: Commands,
                          mut meshes: ResMut<Assets<Mesh>>,
                          mut materials: ResMut<Assets<StandardMaterial>>,
                          mut clouds: ResMut<Assets<LocalizedCloudMaterial>>,
                          mut registry: ResMut<NodeVisualRegistry>,
                          clock: Res<SceneRuntimeClock>,
                          light3d: Res<Light3dRuntimeState>,
                          binary_hub: Res<BinaryAssetHub>,
                          existing: Query<(Entity, &TwinSceneEntity)>| {
                        let s = s_arc.lock();
                        let mut revs = r_arc.lock();
                        let mut cam_xf = Transform::default();
                        let mut cam = Camera::default();
                        sync_slot_3d_with_context(Scene3dSyncContext {
                            slot: 0,
                            state: &s,
                            window_logical_size: Vec2::new(800.0, 600.0),
                            window_phys_size: UVec2::new(800, 600),
                            scale_factor: 1.0,
                            clock: &clock,
                            light3d: &light3d,
                            weather_mods: SlotSurfaceModifiers::default(),
                            revisions: &mut revs,
                            commands: &mut commands,
                            meshes: &mut meshes,
                            materials: &mut materials,
                            local_cloud_materials: &mut clouds,
                            existing: &existing,
                            binary_hub: Some(&binary_hub),
                            visual_registry: Some(&mut registry),
                            fx_diagnostics: None,
                            cam_transform: &mut cam_xf,
                            cam_component: &mut cam,
                        });
                    },
                )
                .expect("run sync_slot_3d_with_context");
        };

        run_sync(&mut app);

        let initial_grid_entities: Vec<Entity> = app
            .world_mut()
            .query_filtered::<Entity, With<TwinGridEntity>>()
            .iter(app.world())
            .collect();
        assert_eq!(initial_grid_entities.len(), 2);
        let initial_plane_e = app
            .world()
            .resource::<NodeVisualRegistry>()
            .get(0, "plane-1")
            .and_then(|r| r.root_entity)
            .expect("plane-1 spawned");
        let initial_box_e = app
            .world()
            .resource::<NodeVisualRegistry>()
            .get(0, "box-1")
            .and_then(|r| r.root_entity)
            .expect("box-1 spawned");
        assert!(
            app.world()
                .entity(initial_plane_e)
                .get::<ClipPlaneCutter>()
                .is_none()
        );

        // Target TransformGroup (invalid non-leaf E5 target): entities & grid must stay identical!
        {
            let mut s = state_res.lock();
            s.update_document(
                make_doc(true, Some("grp-1")),
                FxHashMap::default(),
                FxHashMap::default(),
                FxHashMap::default(),
                FxHashMap::default(),
            );
        }
        run_sync(&mut app);

        let group_grid_entities: Vec<Entity> = app
            .world_mut()
            .query_filtered::<Entity, With<TwinGridEntity>>()
            .iter(app.world())
            .collect();
        assert_eq!(group_grid_entities, initial_grid_entities);
        assert_eq!(
            app.world()
                .resource::<NodeVisualRegistry>()
                .get(0, "plane-1")
                .and_then(|r| r.root_entity),
            Some(initial_plane_e)
        );
        assert_eq!(
            app.world()
                .resource::<NodeVisualRegistry>()
                .get(0, "box-1")
                .and_then(|r| r.root_entity),
            Some(initial_box_e)
        );
        assert!(
            app.world()
                .entity(initial_plane_e)
                .get::<ClipPlaneCutter>()
                .is_none(),
            "ClipPlaneCutter must NOT attach when targeting TransformGroup"
        );

        // Re-target leaf box-1: ClipPlaneCutter attaches, while grid entities still stay stable!
        {
            let mut s = state_res.lock();
            s.update_document(
                make_doc(true, Some("box-1")),
                FxHashMap::default(),
                FxHashMap::default(),
                FxHashMap::default(),
                FxHashMap::default(),
            );
        }
        run_sync(&mut app);

        let leaf_grid_entities: Vec<Entity> = app
            .world_mut()
            .query_filtered::<Entity, With<TwinGridEntity>>()
            .iter(app.world())
            .collect();
        assert_eq!(leaf_grid_entities, initial_grid_entities);
        let new_plane_e = app
            .world()
            .resource::<NodeVisualRegistry>()
            .get(0, "plane-1")
            .and_then(|r| r.root_entity)
            .expect("plane-1 respawned for leaf cutter");
        let cutter = app
            .world()
            .entity(new_plane_e)
            .get::<ClipPlaneCutter>()
            .expect("ClipPlaneCutter must attach for leaf box-1");
        assert_eq!(cutter.target_node_id, "box-1");
    }

    #[test]
    fn spawn_layer_prefab_with_material_id_upgrades_to_full_pbr_ext_with_textures() {
        use bevy::asset::io::memory::Dir;
        use digitaltwin_scene::{TwinMaterialKind, TwinNodeExt, TwinPbrMaterialConfig};

        use crate::materials::PbrExtendedMaterial;

        let mut app = App::new();
        app.add_plugins((MinimalPlugins, crate::TwinScene3dPlugin));
        app.insert_resource(Assets::<Mesh>::default());
        app.insert_resource(Assets::<Image>::default());
        app.insert_resource(Assets::<StandardMaterial>::default());
        app.insert_resource(Assets::<LocalizedCloudMaterial>::default());
        app.insert_resource(SceneRuntimeClock::default());
        app.insert_resource(Light3dRuntimeState::default());

        let mut hub = BinaryAssetHub::with_dir(Dir::default());
        let mut pending_rgba = super::HashMap::new();
        for key in [
            "/kits/materials/textures/brick_albedo.webp",
            "/kits/materials/textures/brick_normal.webp",
            "/kits/materials/textures/brick_rm.webp",
            "/kits/materials/textures/brick_alpha.webp",
        ] {
            pending_rgba.insert(key.to_owned(), (2, 2, vec![200; 16]));
        }
        hub.ingest_pending_assets(
            &mut super::HashMap::new(),
            &pending_rgba,
            None,
            &mut app.world_mut().resource_mut::<Assets<Image>>(),
        );
        app.insert_resource(hub);

        let mut twin_doc = TwinSceneDocument::default();
        twin_doc.materials.push(TwinMaterialDef {
            id: "mat-brick-1".to_owned(),
            name: "Brick".to_owned(),
            kind: TwinMaterialKind::Pbr,
            pbr: Some(TwinPbrMaterialConfig {
                albedo_color: "#e2e8f0".to_owned(),
                albedo_texture_url: Some("/kits/materials/textures/brick_albedo.webp".to_owned()),
                normal_texture_url: Some("/kits/materials/textures/brick_normal.webp".to_owned()),
                roughness_metallic_texture_url: Some(
                    "/kits/materials/textures/brick_rm.webp".to_owned(),
                ),
                alpha_texture_url: Some("/kits/materials/textures/brick_alpha.webp".to_owned()),
                albedo_uv_scale: [3.0, 2.0],
                albedo_strength: 1.5,
                normal_strength: 2.2,
                roughness: 0.22,
                metallic: 0.05,
                ior: 1.5,
                ..TwinPbrMaterialConfig::default()
            }),
            ..TwinMaterialDef::default()
        });

        let doc = CanvasDocument {
            mode: RenderMode::Editor,
            active_role: ActiveRole::Board,
            active_board: BoardLayerStack {
                id: "b-cuboid-pbr".into(),
                name: "CuboidPbr".into(),
                view: SceneView::Scene,
                camera: CameraPose::default(),
                settings: BoardSettings::default(),
                layers: vec![
                    LayerNode {
                        id: "legacy-textured-cuboid".into(),
                        name: "TexturedCuboid".into(),
                        group_id: None,
                        parent_id: None,
                        category: digitaltwin_scene::WidgetCategory::ThreeD,
                        preset_id: Some("3d-building".into()),
                        center: [0.0, 1.5, 0.0],
                        size: [3.0, 3.0, 3.0],
                        color: [0.5, 0.5, 0.5],
                        hidden: false,
                        locked: false,
                        style: digitaltwin_scene::WidgetStyle::default(),
                        widget_config: digitaltwin_scene::WidgetConfig::default(),
                        has_chart: false,
                        twin_scene: None,
                        node_ext: Some(Box::new(TwinNodeExt {
                            material_id: Some("mat-brick-1".to_owned()),
                            ..TwinNodeExt::default()
                        })),
                    },
                    LayerNode {
                        id: "legacy-plain-cuboid".into(),
                        name: "PlainCuboid".into(),
                        group_id: None,
                        parent_id: None,
                        category: digitaltwin_scene::WidgetCategory::ThreeD,
                        preset_id: Some("3d-equipment".into()),
                        center: [5.0, 1.0, 0.0],
                        size: [1.0, 2.0, 1.0],
                        color: [0.2, 0.4, 0.8],
                        hidden: false,
                        locked: false,
                        style: digitaltwin_scene::WidgetStyle::default(),
                        widget_config: digitaltwin_scene::WidgetConfig::default(),
                        has_chart: false,
                        twin_scene: None,
                        node_ext: None,
                    },
                ],
                twin_scene_doc: Some(twin_doc),
            },
            foreboard: None,
            backboard: None,
            transition: None,
            selected_ids: Vec::new(),
            show_grid: false,
            show_rulers: false,
            zoom: ZoomMode::Fit,
            pan_offset: [0.0, 0.0],
        };

        let state = std::sync::Arc::new(TwinSurfaceState::new(
            doc,
            FxHashMap::default(),
            FxHashMap::default(),
            0.0,
        ));
        let state_run = state.clone();
        app.world_mut()
            .run_system_once(
                move |mut commands: Commands,
                      mut meshes: ResMut<Assets<Mesh>>,
                      mut materials: ResMut<Assets<StandardMaterial>>,
                      mut clouds: ResMut<Assets<LocalizedCloudMaterial>>,
                      mut registry: ResMut<NodeVisualRegistry>,
                      clock: Res<SceneRuntimeClock>,
                      light3d: Res<Light3dRuntimeState>,
                      binary_hub: Res<BinaryAssetHub>,
                      existing: Query<(Entity, &TwinSceneEntity)>| {
                    let mut revisions = SyncedRevisions::default();
                    let mut cam_xf = Transform::default();
                    let mut cam = Camera::default();
                    sync_slot_3d_with_context(Scene3dSyncContext {
                        slot: 0,
                        state: &state_run,
                        window_logical_size: Vec2::new(800.0, 600.0),
                        window_phys_size: UVec2::new(800, 600),
                        scale_factor: 1.0,
                        clock: &clock,
                        light3d: &light3d,
                        weather_mods: SlotSurfaceModifiers::default(),
                        revisions: &mut revisions,
                        commands: &mut commands,
                        meshes: &mut meshes,
                        materials: &mut materials,
                        local_cloud_materials: &mut clouds,
                        existing: &existing,
                        binary_hub: Some(&binary_hub),
                        visual_registry: Some(&mut registry),
                        fx_diagnostics: None,
                        cam_transform: &mut cam_xf,
                        cam_component: &mut cam,
                    });
                },
            )
            .expect("sync_slot_3d_with_context");

        let textured_e = app
            .world()
            .resource::<NodeVisualRegistry>()
            .get(0, "legacy-textured-cuboid")
            .and_then(|r| r.root_entity)
            .expect("textured cuboid spawned");
        let plain_e = app
            .world()
            .resource::<NodeVisualRegistry>()
            .get(0, "legacy-plain-cuboid")
            .and_then(|r| r.root_entity)
            .expect("plain cuboid spawned");

        app.update();

        let ext_h = app
            .world()
            .entity(textured_e)
            .get::<MeshMaterial3d<PbrExtendedMaterial>>()
            .expect("textured cuboid upgraded to PbrExtendedMaterial")
            .clone();
        let ext_mat = app
            .world()
            .resource::<Assets<PbrExtendedMaterial>>()
            .get(&ext_h.0)
            .expect("PbrExtendedMaterial asset exists");
        assert!(ext_mat.base.base_color_texture.is_some());
        assert!(ext_mat.base.normal_map_texture.is_some());
        assert!(ext_mat.base.metallic_roughness_texture.is_some());
        assert!(ext_mat.extension.alpha_texture.is_some());
        assert_eq!(
            ext_mat.base.uv_transform,
            bevy::math::Affine2::from_scale(Vec2::new(3.0, 2.0))
        );
        assert!(ext_mat.base.clearcoat > 0.5);
        assert!((ext_mat.extension.uniforms.params0.x - 1.5).abs() < 1e-5);
        assert!((ext_mat.extension.uniforms.params0.y - 2.2).abs() < 1e-5);

        let cuboid_mesh_h = app
            .world()
            .entity(textured_e)
            .get::<Mesh3d>()
            .expect("Mesh3d")
            .0
            .clone();
        assert!(
            app.world()
                .resource::<Assets<Mesh>>()
                .get(&cuboid_mesh_h)
                .expect("cuboid mesh")
                .attribute(Mesh::ATTRIBUTE_TANGENT)
                .is_some(),
            "upgraded cuboid with normal map must receive generated tangents"
        );

        let plain_mat_h = app
            .world()
            .entity(plain_e)
            .get::<MeshMaterial3d<StandardMaterial>>()
            .expect("unassigned legacy cuboid keeps StandardMaterial")
            .clone();
        let plain_mat = app
            .world()
            .resource::<Assets<StandardMaterial>>()
            .get(&plain_mat_h.0)
            .expect("plain standard material");
        assert!((plain_mat.metallic - 0.45).abs() < 1e-5);
    }

    #[test]
    fn slot_revision_key_respawns_once_when_active_material_rgba_arrives_without_churn() {
        use digitaltwin_scene::{
            TwinMaterialKind, TwinNodeExt, TwinPbrMaterialConfig, TwinWaterMaterialConfig,
            TwinWaterWaveshape,
        };

        use crate::materials::{PbrExtendedMaterial, water::WaterExtendedMaterial};

        let mut app = App::new();
        app.add_plugins((MinimalPlugins, crate::TwinScene3dPlugin));
        app.insert_resource(Assets::<Mesh>::default());
        app.insert_resource(Assets::<Image>::default());
        app.insert_resource(Assets::<StandardMaterial>::default());
        app.insert_resource(Assets::<LocalizedCloudMaterial>::default());
        app.insert_resource(SceneRuntimeClock::default());
        app.insert_resource(Light3dRuntimeState::default());
        app.insert_resource(BinaryAssetHub::default());

        let albedo_url = "/kits/materials/textures/white_brick_albedo.webp";
        let normal_url = "/kits/materials/textures/white_brick_normal.webp";
        let water_n_url = "/kits/materials/textures/river_normal.webp";

        let mut twin_doc = TwinSceneDocument::default();
        twin_doc.materials.push(TwinMaterialDef {
            id: "mat-white-brick".to_owned(),
            name: "白墙砖".to_owned(),
            kind: TwinMaterialKind::Pbr,
            pbr: Some(TwinPbrMaterialConfig {
                albedo_texture_url: Some(albedo_url.to_owned()),
                normal_texture_url: Some(normal_url.to_owned()),
                albedo_uv_scale: [250.0, 250.0],
                ..TwinPbrMaterialConfig::default()
            }),
            ..TwinMaterialDef::default()
        });
        twin_doc.materials.push(TwinMaterialDef {
            id: "mat-river".to_owned(),
            name: "小河".to_owned(),
            kind: TwinMaterialKind::Water,
            water: Some(TwinWaterMaterialConfig {
                anim_speed: 0.2,
                depth_alpha_factor: 0.08,
                waveshape_type: TwinWaterWaveshape::NormalMap,
                ..TwinWaterMaterialConfig::default()
            }),
            pbr: Some(TwinPbrMaterialConfig {
                albedo_color: "#2b8ca6".to_owned(),
                normal_texture_url: Some(water_n_url.to_owned()),
                albedo_uv_scale: [4.0, 4.0],
                ..TwinPbrMaterialConfig::default()
            }),
            ..TwinMaterialDef::default()
        });
        twin_doc.materials.push(TwinMaterialDef {
            id: "mat-unused".to_owned(),
            name: "Unused".to_owned(),
            kind: TwinMaterialKind::Pbr,
            pbr: Some(TwinPbrMaterialConfig {
                albedo_texture_url: Some("/kits/materials/textures/unused.webp".to_owned()),
                ..TwinPbrMaterialConfig::default()
            }),
            ..TwinMaterialDef::default()
        });
        twin_doc.nodes.push(TwinSceneNode {
            id: "river-plane".to_owned(),
            kind: TwinNodeKind::Primitive,
            material_id: Some("mat-river".to_owned()),
            payload: Some(TwinNodePayload::Primitive {
                shape: TwinPrimitiveShape::Plane,
                radius: 0.5,
                hemisphere_ratio: 1.0,
                width: 10.0,
                height: 1.0,
                depth: 10.0,
                subdivisions: 1,
                polygon_points: Vec::new(),
                use_independent_origin: false,
                follow_path_rotation: false,
                receive_decals: false,
                face_camera: digitaltwin_scene::TwinFaceCameraMode::None,
                skip_shallow_water: false,
                use_vertex_colors: false,
                alpha_index: 0,
                reflection_thickness: 1.0,
                vr_ground: false,
                heat_distortion: false,
                is_room: false,
                clipping_target_id: None,
            }),
            ..TwinSceneNode::default()
        });

        let doc = CanvasDocument {
            mode: RenderMode::Editor,
            active_role: ActiveRole::Board,
            active_board: BoardLayerStack {
                id: "b-async-mat".into(),
                name: "AsyncMat".into(),
                view: SceneView::Scene,
                camera: CameraPose::default(),
                settings: BoardSettings::default(),
                layers: vec![LayerNode {
                    id: "ground-plane".into(),
                    name: "平面".into(),
                    group_id: None,
                    parent_id: None,
                    category: digitaltwin_scene::WidgetCategory::ThreeD,
                    preset_id: Some("3d-model-box".into()),
                    center: [0.0, 0.0, 0.0],
                    size: [20.0, 0.2, 20.0],
                    color: [1.0, 1.0, 1.0],
                    hidden: false,
                    locked: false,
                    style: digitaltwin_scene::WidgetStyle::default(),
                    widget_config: digitaltwin_scene::WidgetConfig::default(),
                    has_chart: false,
                    twin_scene: None,
                    node_ext: Some(Box::new(TwinNodeExt {
                        material_id: Some("mat-white-brick".to_owned()),
                        ..TwinNodeExt::default()
                    })),
                }],
                twin_scene_doc: Some(twin_doc),
            },
            foreboard: None,
            backboard: None,
            transition: None,
            selected_ids: Vec::new(),
            show_grid: false,
            show_rulers: false,
            zoom: ZoomMode::Fit,
            pan_offset: [0.0, 0.0],
        };

        let state = std::sync::Arc::new(TwinSurfaceState::new(
            doc,
            FxHashMap::default(),
            FxHashMap::default(),
            0.0,
        ));
        let revisions_res =
            std::sync::Arc::new(parking_lot::Mutex::new(SyncedRevisions::default()));

        let run_sync = |app: &mut App| {
            let state_run = state.clone();
            let rev_arc = revisions_res.clone();
            app.world_mut()
                .run_system_once(
                    move |mut commands: Commands,
                          mut meshes: ResMut<Assets<Mesh>>,
                          mut materials: ResMut<Assets<StandardMaterial>>,
                          mut clouds: ResMut<Assets<LocalizedCloudMaterial>>,
                          mut registry: ResMut<NodeVisualRegistry>,
                          clock: Res<SceneRuntimeClock>,
                          light3d: Res<Light3dRuntimeState>,
                          binary_hub: Res<BinaryAssetHub>,
                          existing: Query<(Entity, &TwinSceneEntity)>| {
                        let mut rev_guard = rev_arc.lock();
                        let mut cam_xf = Transform::default();
                        let mut cam = Camera::default();
                        sync_slot_3d_with_context(Scene3dSyncContext {
                            slot: 0,
                            state: &state_run,
                            window_logical_size: Vec2::new(800.0, 600.0),
                            window_phys_size: UVec2::new(800, 600),
                            scale_factor: 1.0,
                            clock: &clock,
                            light3d: &light3d,
                            weather_mods: SlotSurfaceModifiers::default(),
                            revisions: &mut rev_guard,
                            commands: &mut commands,
                            meshes: &mut meshes,
                            materials: &mut materials,
                            local_cloud_materials: &mut clouds,
                            existing: &existing,
                            binary_hub: Some(&binary_hub),
                            visual_registry: Some(&mut registry),
                            fx_diagnostics: None,
                            cam_transform: &mut cam_xf,
                            cam_component: &mut cam,
                        });
                    },
                )
                .expect("sync_slot_3d_with_context");
            app.update();
        };

        // 1. Initial sync before async `register_image` completes: textures are None.
        run_sync(&mut app);
        let pbr_e1 = app
            .world()
            .resource::<NodeVisualRegistry>()
            .get(0, "ground-plane")
            .and_then(|r| r.root_entity)
            .expect("ground-plane spawned");
        let water_e1 = app
            .world()
            .resource::<NodeVisualRegistry>()
            .get(0, "river-plane")
            .and_then(|r| r.root_entity)
            .expect("river-plane spawned");

        let pbr_h1 = app
            .world()
            .entity(pbr_e1)
            .get::<MeshMaterial3d<PbrExtendedMaterial>>()
            .expect("PBR upgraded")
            .clone();
        let pbr_m1 = app
            .world()
            .resource::<Assets<PbrExtendedMaterial>>()
            .get(&pbr_h1.0)
            .expect("PBR asset");
        assert!(pbr_m1.base.base_color_texture.is_none());
        assert!(pbr_m1.base.normal_map_texture.is_none());

        // 2. Static frame & unrelated `pending_rgba` (video / unused mat): zero respawns.
        {
            let mut images = std::mem::take(&mut *app.world_mut().resource_mut::<Assets<Image>>());
            let mut unrelated = super::HashMap::new();
            unrelated.insert("video://cam1".to_owned(), (2, 2, vec![10; 16]));
            unrelated.insert(
                "/kits/materials/textures/unused.webp".to_owned(),
                (2, 2, vec![40; 16]),
            );
            app.world_mut()
                .resource_mut::<BinaryAssetHub>()
                .ingest_pending_assets(&mut super::HashMap::new(), &unrelated, None, &mut images);
            *app.world_mut().resource_mut::<Assets<Image>>() = images;
        }
        run_sync(&mut app);
        assert_eq!(
            app.world()
                .resource::<NodeVisualRegistry>()
                .get(0, "ground-plane")
                .and_then(|r| r.root_entity),
            Some(pbr_e1)
        );
        assert_eq!(
            app.world()
                .resource::<NodeVisualRegistry>()
                .get(0, "river-plane")
                .and_then(|r| r.root_entity),
            Some(water_e1)
        );

        // 3. Active material RGBA textures arrive asynchronously: single respawn binds both.
        {
            let mut images = std::mem::take(&mut *app.world_mut().resource_mut::<Assets<Image>>());
            let mut loaded = super::HashMap::new();
            loaded.insert(albedo_url.to_owned(), (2, 2, vec![210; 16]));
            loaded.insert(normal_url.to_owned(), (2, 2, vec![128; 16]));
            loaded.insert(water_n_url.to_owned(), (2, 2, vec![128; 16]));
            app.world_mut()
                .resource_mut::<BinaryAssetHub>()
                .ingest_pending_assets(&mut super::HashMap::new(), &loaded, None, &mut images);
            *app.world_mut().resource_mut::<Assets<Image>>() = images;
        }
        run_sync(&mut app);
        let pbr_e2 = app
            .world()
            .resource::<NodeVisualRegistry>()
            .get(0, "ground-plane")
            .and_then(|r| r.root_entity)
            .expect("ground-plane respawned");
        let water_e2 = app
            .world()
            .resource::<NodeVisualRegistry>()
            .get(0, "river-plane")
            .and_then(|r| r.root_entity)
            .expect("river-plane respawned");
        assert_ne!(pbr_e2, pbr_e1);
        assert_ne!(water_e2, water_e1);

        let pbr_h2 = app
            .world()
            .entity(pbr_e2)
            .get::<MeshMaterial3d<PbrExtendedMaterial>>()
            .expect("respawned PBR material")
            .clone();
        let pbr_m2 = app
            .world()
            .resource::<Assets<PbrExtendedMaterial>>()
            .get(&pbr_h2.0)
            .expect("respawned PBR asset");
        let albedo_tex = pbr_m2
            .base
            .base_color_texture
            .as_ref()
            .expect("albedo bound after async register_image");
        let normal_tex = pbr_m2
            .base
            .normal_map_texture
            .as_ref()
            .expect("normal bound after async register_image");
        let images = app.world().resource::<Assets<Image>>();
        assert_eq!(
            images
                .get(albedo_tex)
                .expect("albedo img")
                .texture_descriptor
                .format,
            bevy::render::render_resource::TextureFormat::Rgba8UnormSrgb
        );
        assert_eq!(
            images
                .get(normal_tex)
                .expect("normal img")
                .texture_descriptor
                .format,
            bevy::render::render_resource::TextureFormat::Rgba8Unorm
        );

        let water_h2 = app
            .world()
            .entity(water_e2)
            .get::<MeshMaterial3d<WaterExtendedMaterial>>()
            .expect("respawned water material")
            .clone();
        let water_m2 = app
            .world()
            .resource::<Assets<WaterExtendedMaterial>>()
            .get(&water_h2.0)
            .expect("respawned water asset");
        let water_n_tex = water_m2
            .extension
            .normal_texture
            .as_ref()
            .expect("water normal bound after async register_image");
        assert_eq!(
            images
                .get(water_n_tex)
                .expect("water normal img")
                .texture_descriptor
                .format,
            bevy::render::render_resource::TextureFormat::Rgba8Unorm
        );

        // 4. Subsequent static frames produce zero redundant respawns.
        run_sync(&mut app);
        assert_eq!(
            app.world()
                .resource::<NodeVisualRegistry>()
                .get(0, "ground-plane")
                .and_then(|r| r.root_entity),
            Some(pbr_e2)
        );
        assert_eq!(
            app.world()
                .resource::<NodeVisualRegistry>()
                .get(0, "river-plane")
                .and_then(|r| r.root_entity),
            Some(water_e2)
        );
    }

    #[test]
    fn look_at_stable_preserves_yaw_near_top_down_clamp() {
        let r = 18.0_f32;
        let alpha = 2.4_f32; // ~137.5° yaw
        let beta_near_pole = 0.6_f32.to_radians(); // inside clamp_arc_rotate [0.5°, 179.5°]
        let pos_steep = Vec3::new(
            r * beta_near_pole.sin() * alpha.cos(),
            r * beta_near_pole.cos(),
            r * beta_near_pole.sin() * alpha.sin(),
        );
        let beta_mid = 15.0_f32.to_radians();
        let pos_mid = Vec3::new(
            r * beta_mid.sin() * alpha.cos(),
            r * beta_mid.cos(),
            r * beta_mid.sin() * alpha.sin(),
        );
        let tf_steep = look_at_stable(pos_steep, Vec3::ZERO);
        let tf_mid = look_at_stable(pos_mid, Vec3::ZERO);
        // Camera right vector must remain continuously aligned with the same azimuth (dot > 0.99),
        // rather than snapping discontinuously to world +X/-X (dot << 0.9) near the pole.
        let right_dot = tf_steep.right().as_vec3().dot(tf_mid.right().as_vec3());
        assert!(
            right_dot > 0.99,
            "expected continuous yaw near top-down clamp, got right_dot={right_dot}"
        );
    }

    #[test]
    fn material_asset_fingerprint_invalidates_on_async_json_and_image_ingest() {
        let mut veg_node = TwinSceneNode {
            id: "node-bldg-a-trees".to_owned(),
            name: "鸟瞰树".to_owned(),
            kind: TwinNodeKind::VegetationBrush,
            visible: true,
            ..TwinSceneNode::default()
        };
        veg_node.extra_props.insert(
            "matricesJsonUrl".to_owned(),
            TwinPropValue::Str("/kits/whaletwin/assets/building-a-trees.json".to_owned()),
        );
        veg_node.extra_props.insert(
            "modelUrl".to_owned(),
            TwinPropValue::Str("/kits/whaletwin/assets/tree-aerial-v7.glb".to_owned()),
        );

        let mut gis_node = TwinSceneNode {
            id: "gis-imagery-arcgis".to_owned(),
            name: "ArcGIS影像".to_owned(),
            kind: TwinNodeKind::GisImagery,
            visible: true,
            ..TwinSceneNode::default()
        };
        gis_node.extra_props.insert(
            "imageAddress".to_owned(),
            TwinPropValue::Str("/kits/whaletwin/assets/gis-base-arcgis-120-30.webp".to_owned()),
        );

        let stack = BoardLayerStack {
            id: "b-wt-fp".to_owned(),
            name: "WhaleTwinFp".to_owned(),
            view: SceneView::Scene,
            camera: CameraPose::default(),
            settings: BoardSettings::default(),
            layers: Vec::new(),
            twin_scene_doc: Some(TwinSceneDocument {
                nodes: vec![veg_node, gis_node],
                ..TwinSceneDocument::default()
            }),
        };

        let mut hub = BinaryAssetHub::default();
        let fp_initial = compute_material_asset_fingerprint(&stack, Some(&hub), false);
        assert_ne!(fp_initial, (0, 0));

        let mut images = Assets::<Image>::default();
        let mut pending = super::HashMap::new();
        pending.insert(
            "/kits/whaletwin/assets/building-a-trees.json".to_owned(),
            (
                "application/json".to_owned(),
                b"[[10.0, 0.0, -5.0, 45.0, 1.0]]".to_vec(),
            ),
        );
        let pending_rgba = super::HashMap::new();
        hub.ingest_pending_assets(&mut pending, &pending_rgba, None, &mut images);

        let fp_after_json = compute_material_asset_fingerprint(&stack, Some(&hub), false);
        assert_ne!(
            fp_after_json, fp_initial,
            "async matricesJsonUrl ingest must change fingerprint so VegetationBrush respawns"
        );
    }

    #[test]
    fn sync_slot_light3d_backdrop_spawns_updates_and_hides_unlit_quad() {
        use bevy::ecs::system::RunSystemOnce;
        use digitaltwin_scene::{TwinCameraDef, TwinFast3dSnapshot};

        let mut world = World::new();
        world.insert_resource(Assets::<Mesh>::default());
        world.insert_resource(Assets::<StandardMaterial>::default());
        let mut images = Assets::<Image>::default();
        let mut hub = BinaryAssetHub::default();
        let mut pending = super::HashMap::new();
        let mut pending_rgba = super::HashMap::new();
        pending_rgba.insert("/snap/v1.webp".to_owned(), (2_u32, 2_u32, vec![255_u8; 16]));
        pending_rgba.insert("/snap/v2.webp".to_owned(), (2_u32, 2_u32, vec![128_u8; 16]));
        hub.ingest_pending_assets(&mut pending, &pending_rgba, None, &mut images);
        world.insert_resource(images);
        world.insert_resource(hub);

        let make_doc = |active_idx: i32| TwinSceneDocument {
            cameras: vec![TwinCameraDef {
                id: "cam-1".to_owned(),
                fast3d_index: Some(active_idx),
                fast3d_snapshots: vec![
                    TwinFast3dSnapshot {
                        name: "视角1".to_owned(),
                        images: vec!["/snap/v1.webp".to_owned()],
                        viewpoint: Some("0,20,40|0,0,0|45".to_owned()),
                    },
                    TwinFast3dSnapshot {
                        name: "视角2".to_owned(),
                        images: vec!["/snap/v2.webp".to_owned()],
                        viewpoint: Some("30,20,30|0,0,0|45".to_owned()),
                    },
                ],
                ..TwinCameraDef::default()
            }],
            ..TwinSceneDocument::default()
        };

        // 1. Spawn when light3d_active is true.
        let doc1 = make_doc(0);
        world
            .run_system_once(
                move |mut commands: Commands,
                      mut meshes: ResMut<Assets<Mesh>>,
                      mut materials: ResMut<Assets<StandardMaterial>>,
                      hub: Res<BinaryAssetHub>,
                      mut backdrops_q: Query<(
                    Entity,
                    &mut Light3dBackdropQuad,
                    &mut Transform,
                    &mut Visibility,
                )>| {
                    sync_slot_light3d_backdrop(
                        Light3dBackdropSyncInput {
                            slot: 0,
                            active_3d: true,
                            light3d_active: true,
                            twin_doc: Some(&doc1),
                            active_camera_id: Some("cam-1"),
                            cam_transform: &Transform::from_xyz(0.0, 20.0, 40.0)
                                .looking_at(Vec3::ZERO, Vec3::Y),
                            projection: &Projection::Perspective(PerspectiveProjection::default()),
                            binary_hub: Some(&hub),
                        },
                        &mut commands,
                        &mut meshes,
                        &mut materials,
                        &mut backdrops_q,
                    );
                },
            )
            .expect("spawn backdrop");

        let mut q = world.query::<(&Light3dBackdropQuad, &Visibility)>();
        let items: Vec<_> = q.iter(&world).collect();
        assert_eq!(items.len(), 1);
        assert_eq!(items[0].0.image_url, "/snap/v1.webp");
        assert_eq!(*items[0].1, Visibility::Visible);

        // 2. Switch snapshot index -> updates texture URL in place without duplicating entity.
        let doc2 = make_doc(1);
        world
            .run_system_once(
                move |mut commands: Commands,
                      mut meshes: ResMut<Assets<Mesh>>,
                      mut materials: ResMut<Assets<StandardMaterial>>,
                      hub: Res<BinaryAssetHub>,
                      mut backdrops_q: Query<(
                    Entity,
                    &mut Light3dBackdropQuad,
                    &mut Transform,
                    &mut Visibility,
                )>| {
                    sync_slot_light3d_backdrop(
                        Light3dBackdropSyncInput {
                            slot: 0,
                            active_3d: true,
                            light3d_active: true,
                            twin_doc: Some(&doc2),
                            active_camera_id: Some("cam-1"),
                            cam_transform: &Transform::from_xyz(30.0, 20.0, 30.0)
                                .looking_at(Vec3::ZERO, Vec3::Y),
                            projection: &Projection::Perspective(PerspectiveProjection::default()),
                            binary_hub: Some(&hub),
                        },
                        &mut commands,
                        &mut meshes,
                        &mut materials,
                        &mut backdrops_q,
                    );
                },
            )
            .expect("update backdrop");

        let items2: Vec<_> = q.iter(&world).collect();
        assert_eq!(items2.len(), 1);
        assert_eq!(items2[0].0.image_url, "/snap/v2.webp");
        assert_eq!(*items2[0].1, Visibility::Visible);

        // 3. Disable light3d_active -> hides backdrop quad.
        let doc3 = make_doc(1);
        world
            .run_system_once(
                move |mut commands: Commands,
                      mut meshes: ResMut<Assets<Mesh>>,
                      mut materials: ResMut<Assets<StandardMaterial>>,
                      hub: Res<BinaryAssetHub>,
                      mut backdrops_q: Query<(
                    Entity,
                    &mut Light3dBackdropQuad,
                    &mut Transform,
                    &mut Visibility,
                )>| {
                    sync_slot_light3d_backdrop(
                        Light3dBackdropSyncInput {
                            slot: 0,
                            active_3d: true,
                            light3d_active: false,
                            twin_doc: Some(&doc3),
                            active_camera_id: Some("cam-1"),
                            cam_transform: &Transform::IDENTITY,
                            projection: &Projection::Perspective(PerspectiveProjection::default()),
                            binary_hub: Some(&hub),
                        },
                        &mut commands,
                        &mut meshes,
                        &mut materials,
                        &mut backdrops_q,
                    );
                },
            )
            .expect("hide backdrop");

        let items3: Vec<_> = q.iter(&world).collect();
        assert_eq!(items3.len(), 1);
        assert_eq!(*items3[0].1, Visibility::Hidden);
    }

    #[test]
    fn streaming_webm_video_texture_updates_do_not_churn_material_asset_fingerprint() {
        use digitaltwin_scene::{BoardSettings, CameraPose, TwinPbrMaterialConfig};

        let hud_url = "/kits/whaletwin/assets/map-realistic-hud.webm".to_owned();
        let mat = TwinMaterialDef {
            id: "mat-hud".to_owned(),
            name: "平面材质".to_owned(),
            pbr: Some(TwinPbrMaterialConfig {
                albedo_texture_url: Some(hud_url.clone()),
                ..TwinPbrMaterialConfig::default()
            }),
            ..TwinMaterialDef::default()
        };
        let node = TwinSceneNode {
            id: "node-hud".to_owned(),
            kind: TwinNodeKind::Primitive,
            visible: true,
            material_id: Some("mat-hud".to_owned()),
            ..TwinSceneNode::default()
        };
        let stack = BoardLayerStack {
            id: "b-hud".to_owned(),
            name: "HudTest".to_owned(),
            view: SceneView::Scene,
            camera: CameraPose::default(),
            settings: BoardSettings::default(),
            layers: Vec::new(),
            twin_scene_doc: Some(TwinSceneDocument {
                nodes: vec![node],
                materials: vec![mat],
                ..TwinSceneDocument::default()
            }),
        };

        let mut hub = BinaryAssetHub::default();
        let mut images = Assets::<Image>::default();
        let fp_before = compute_material_asset_fingerprint(&stack, Some(&hub), false);

        let mut frame1 = super::HashMap::new();
        frame1.insert(hud_url.clone(), (2_u32, 2_u32, vec![180_u8; 16]));
        hub.ingest_pending_assets(&mut super::HashMap::new(), &frame1, None, &mut images);
        let fp_frame1 = compute_material_asset_fingerprint(&stack, Some(&hub), false);
        assert_ne!(fp_frame1, fp_before, "first video frame must bind handle");

        let mut frame2 = super::HashMap::new();
        frame2.insert(hud_url, (2_u32, 2_u32, vec![90_u8; 16]));
        hub.ingest_pending_assets(&mut super::HashMap::new(), &frame2, None, &mut images);
        let fp_frame2 = compute_material_asset_fingerprint(&stack, Some(&hub), false);
        assert_eq!(
            fp_frame2, fp_frame1,
            "subsequent in-place video frames must keep fingerprint stable to avoid 3D respawn"
        );
    }

    #[test]
    fn material_asset_fingerprint_invalidates_for_secondary_bound_material_ids() {
        use digitaltwin_scene::{TwinMaterialKind, TwinPbrMaterialConfig};
        let secondary_tex = "/kits/materials/textures/rock_pale_shear_albedo.webp".to_owned();
        let mat_primary = TwinMaterialDef {
            id: "mat-rock-0".to_owned(),
            name: "brown_rock".to_owned(),
            kind: TwinMaterialKind::Pbr,
            pbr: Some(TwinPbrMaterialConfig::default()),
            ..TwinMaterialDef::default()
        };
        let mat_secondary = TwinMaterialDef {
            id: "mat-rock-1".to_owned(),
            name: "pale_shear".to_owned(),
            kind: TwinMaterialKind::Pbr,
            pbr: Some(TwinPbrMaterialConfig {
                albedo_texture_url: Some(secondary_tex.clone()),
                ..TwinPbrMaterialConfig::default()
            }),
            ..TwinMaterialDef::default()
        };
        let mut rock_leaf = TwinSceneNode {
            id: "node-rock-5-leaf".to_owned(),
            kind: TwinNodeKind::TransformGroup,
            visible: true,
            material_id: Some("mat-rock-0".to_owned()),
            ..TwinSceneNode::default()
        };
        rock_leaf.extra_props.insert(
            "boundMaterialIds".to_owned(),
            TwinPropValue::StrList(vec!["mat-rock-0".to_owned(), "mat-rock-1".to_owned()]),
        );
        let stack = BoardLayerStack {
            id: "b-rock".to_owned(),
            name: "RockTest".to_owned(),
            view: SceneView::Scene,
            camera: CameraPose::default(),
            settings: BoardSettings::default(),
            layers: Vec::new(),
            twin_scene_doc: Some(TwinSceneDocument {
                nodes: vec![rock_leaf],
                materials: vec![mat_primary, mat_secondary],
                ..TwinSceneDocument::default()
            }),
        };

        let mut hub = BinaryAssetHub::default();
        let mut images = Assets::<Image>::default();
        let fp_before = compute_material_asset_fingerprint(&stack, Some(&hub), false);

        let mut pending = super::HashMap::new();
        pending.insert(secondary_tex, (2_u32, 2_u32, vec![210_u8; 16]));
        hub.ingest_pending_assets(&mut super::HashMap::new(), &pending, None, &mut images);
        let fp_after = compute_material_asset_fingerprint(&stack, Some(&hub), false);
        assert_ne!(
            fp_after, fp_before,
            "async texture arrival on secondary boundMaterialIds material must invalidate fingerprint"
        );
    }

    #[test]
    fn water_producer_transform_group_registers_bounds_and_frustum_trigger_target() {
        use crate::plotting::triggers::PlottingTriggerTarget;

        let mut app = App::new();
        app.add_plugins(MinimalPlugins);
        app.init_resource::<Assets<Mesh>>();
        app.init_resource::<Assets<StandardMaterial>>();
        app.init_resource::<Assets<LocalizedCloudMaterial>>();
        app.init_resource::<NodeVisualRegistry>();

        let mut producer = TwinSceneNode {
            id: "wp-node-1".to_owned(),
            name: "出水点".to_owned(),
            kind: TwinNodeKind::TransformGroup,
            visible: true,
            position: [12.0, 1.0, -8.0],
            frustum_check: true,
            ..TwinSceneNode::default()
        };
        producer.extra_props.insert(
            "kitPieceType".to_owned(),
            TwinPropValue::Str("water-producer".to_owned()),
        );
        producer.extra_props.insert(
            "water-produce-range-size".to_owned(),
            TwinPropValue::FloatList(vec![14.0, 9.0]),
        );

        let twin_doc = TwinSceneDocument {
            nodes: vec![producer],
            ..TwinSceneDocument::default()
        };

        let mut sys = IntoSystem::into_system(
            move |mut commands: Commands,
                  mut meshes: ResMut<Assets<Mesh>>,
                  mut materials: ResMut<Assets<StandardMaterial>>,
                  mut cloud_mats: ResMut<Assets<LocalizedCloudMaterial>>,
                  mut registry: ResMut<NodeVisualRegistry>| {
                let ctx = NodeSpawnContext {
                    slot: 0,
                    node: &twin_doc.nodes[0],
                    twin_doc: &twin_doc,
                    parent_entity: None,
                    local_transform: Transform::from_xyz(12.0, 1.0, -8.0),
                    world_transform: Transform::from_xyz(12.0, 1.0, -8.0),
                    render_layer: RenderLayers::layer(0),
                    material_map: &super::HashMap::new(),
                    is_night: false,
                    weather_mods: SlotSurfaceModifiers::default(),
                    selected: false,
                    hovered: false,
                    binary_hub: None,
                    plot_scale: 1.0,
                    commands: &mut commands,
                    meshes: &mut meshes,
                    materials: &mut materials,
                    visual_registry: &mut registry,
                    fx_diagnostics: None,
                };
                spawn_v2_node_coordinated(ctx, &mut cloud_mats);
            },
        );
        sys.initialize(app.world_mut());
        sys.run((), app.world_mut()).expect("run spawn system");
        sys.apply_deferred(app.world_mut());

        let reg = app.world().resource::<NodeVisualRegistry>();
        let rec = reg
            .get(0, "wp-node-1")
            .expect("water-producer must register in NodeVisualRegistry");
        let root_entity = rec.root_entity.expect("root entity");
        let bounds = rec
            .world_bounds
            .expect("water-producer must populate world_bounds for frustum triggers");
        assert_eq!(bounds.center, [12.0, 1.0, -8.0]);
        assert_eq!(bounds.size, [14.0, 1.0, 9.0]);

        let trigger = app
            .world()
            .entity(root_entity)
            .get::<PlottingTriggerTarget>()
            .expect("water-producer with frustum_check=true must attach PlottingTriggerTarget");
        assert!(trigger.frustum_enabled);
    }

    #[test]
    fn editor_mode_suppresses_yellow_highlight_on_regular_models_while_preserving_runtime_and_map3d()
     {
        let mut app = App::new();
        app.insert_resource(Assets::<Mesh>::default());
        app.insert_resource(Assets::<StandardMaterial>::default());
        app.insert_resource(Assets::<LocalizedCloudMaterial>::default());
        app.insert_resource(NodeVisualRegistry::default());
        app.insert_resource(SceneRuntimeClock::default());
        app.insert_resource(Light3dRuntimeState::default());

        let twin_doc = TwinSceneDocument {
            nodes: vec![
                TwinSceneNode {
                    id: "piece-regular".into(),
                    name: "路灯 1".into(),
                    kind: TwinNodeKind::Primitive,
                    visible: true,
                    selectable: false,
                    highlight_on_pick: true,
                    highlight_color: Some("#ffff00".into()),
                    extra_props: std::collections::BTreeMap::from([(
                        "kitPieceType".to_owned(),
                        TwinPropValue::Str("model-piece-v2".to_owned()),
                    )]),
                    ..TwinSceneNode::default()
                },
                TwinSceneNode {
                    id: "map-surface".into(),
                    name: "地图面".into(),
                    kind: TwinNodeKind::Primitive,
                    visible: true,
                    selectable: true,
                    highlight_on_pick: true,
                    highlight_color: Some("#38bdf8".into()),
                    extra_props: std::collections::BTreeMap::from([
                        ("isMap3dChild".to_owned(), TwinPropValue::Bool(true)),
                        (
                            "mapMeshPart".to_owned(),
                            TwinPropValue::Str("surface".to_owned()),
                        ),
                    ]),
                    ..TwinSceneNode::default()
                },
            ],
            ..TwinSceneDocument::default()
        };
        let doc = CanvasDocument {
            mode: RenderMode::Editor,
            active_role: ActiveRole::Board,
            active_board: BoardLayerStack {
                id: "b1".into(),
                name: "场景".into(),
                view: SceneView::Scene,
                camera: CameraPose::default(),
                settings: BoardSettings::default(),
                layers: Vec::new(),
                twin_scene_doc: Some(twin_doc),
            },
            foreboard: None,
            backboard: None,
            transition: None,
            selected_ids: vec!["piece-regular".into(), "map-surface".into()],
            show_grid: false,
            show_rulers: false,
            zoom: ZoomMode::Fit,
            pan_offset: [0.0, 0.0],
        };
        let state = std::sync::Arc::new(TwinSurfaceState::new(
            doc,
            FxHashMap::default(),
            FxHashMap::default(),
            0.0,
        ));
        let rev_arc = std::sync::Arc::new(parking_lot::Mutex::new(SyncedRevisions::default()));
        app.world_mut()
            .run_system_once(
                move |mut commands: Commands,
                      mut meshes: ResMut<Assets<Mesh>>,
                      mut materials: ResMut<Assets<StandardMaterial>>,
                      mut clouds: ResMut<Assets<LocalizedCloudMaterial>>,
                      mut registry: ResMut<NodeVisualRegistry>,
                      clock: Res<SceneRuntimeClock>,
                      light3d: Res<Light3dRuntimeState>,
                      existing: Query<(Entity, &TwinSceneEntity)>| {
                    let mut rev_guard = rev_arc.lock();
                    let mut cam_xf = Transform::default();
                    let mut cam = Camera::default();
                    sync_slot_3d_with_context(Scene3dSyncContext {
                        slot: 0,
                        state: &state,
                        window_logical_size: Vec2::new(800.0, 600.0),
                        window_phys_size: UVec2::new(800, 600),
                        scale_factor: 1.0,
                        clock: &clock,
                        light3d: &light3d,
                        weather_mods: SlotSurfaceModifiers::default(),
                        revisions: &mut rev_guard,
                        commands: &mut commands,
                        meshes: &mut meshes,
                        materials: &mut materials,
                        local_cloud_materials: &mut clouds,
                        existing: &existing,
                        binary_hub: None,
                        visual_registry: Some(&mut registry),
                        fx_diagnostics: None,
                        cam_transform: &mut cam_xf,
                        cam_component: &mut cam,
                    });
                },
            )
            .expect("run sync_slot_3d_with_context");

        let mut reg = app.world_mut().resource_mut::<NodeVisualRegistry>();
        reg.set_slot_interaction(
            0,
            &["piece-regular".to_owned(), "map-surface".to_owned()],
            None,
            true,
        );
        // Editor mode: regular 3D model gets 0.0 rim (no yellow wash); 3D Map keeps highlight.
        let (reg_rim_editor, _) = reg
            .resolve_live_highlight(0, "piece-regular")
            .expect("regular highlight meta");
        assert_eq!(reg_rim_editor, 0.0);
        let (map_rim_editor, _) = reg
            .resolve_live_highlight(0, "map-surface")
            .expect("map3d highlight meta");
        assert_eq!(map_rim_editor, 1.0);

        // Runtime mode: regular 3D model with highlight_on_pick=true keeps runtime pick highlight.
        reg.set_slot_interaction(0, &["piece-regular".to_owned()], None, false);
        let (reg_rim_runtime, reg_col_runtime) = reg
            .resolve_live_highlight(0, "piece-regular")
            .expect("runtime highlight meta");
        assert_eq!(reg_rim_runtime, 1.0);
        assert!(reg_col_runtime.w > 0.5);
    }

    #[test]
    fn sync_slot_3d_inplace_transform_moves_only_dragged_model_without_despawning_siblings() {
        let mut app = App::new();
        app.insert_resource(Assets::<Mesh>::default());
        app.insert_resource(Assets::<StandardMaterial>::default());
        app.insert_resource(Assets::<LocalizedCloudMaterial>::default());
        app.insert_resource(NodeVisualRegistry::default());
        app.insert_resource(SceneRuntimeClock::default());
        app.insert_resource(Light3dRuntimeState::default());

        let mk_doc = |a_pos: [f32; 3], a_rot: [f32; 3], a_scale: [f32; 3]| CanvasDocument {
            mode: RenderMode::Editor,
            active_role: ActiveRole::Board,
            active_board: BoardLayerStack {
                id: "b1".into(),
                name: "场景".into(),
                view: SceneView::Scene,
                camera: CameraPose::default(),
                settings: BoardSettings::default(),
                layers: Vec::new(),
                twin_scene_doc: Some(TwinSceneDocument {
                    nodes: vec![
                        TwinSceneNode {
                            id: "model-a".into(),
                            name: "A".into(),
                            kind: TwinNodeKind::GltfModel,
                            visible: true,
                            selectable: true,
                            position: a_pos,
                            rotation_deg: a_rot,
                            scale: a_scale,
                            payload: Some(TwinNodePayload::GltfModel {
                                model_url: "/kits/models/a.glb".into(),
                                show_sub_elements: true,
                                clipping_enabled: false,
                                clipping_normal: [0.0, 1.0, 0.0],
                                clipping_distance: 0.0,
                                animation_clips: Vec::new(),
                                active_clip: None,
                            }),
                            ..TwinSceneNode::default()
                        },
                        TwinSceneNode {
                            id: "model-b".into(),
                            name: "B".into(),
                            kind: TwinNodeKind::GltfModel,
                            visible: true,
                            selectable: true,
                            position: [8.0, 0.0, 2.0],
                            payload: Some(TwinNodePayload::GltfModel {
                                model_url: "/kits/models/b.glb".into(),
                                show_sub_elements: true,
                                clipping_enabled: false,
                                clipping_normal: [0.0, 1.0, 0.0],
                                clipping_distance: 0.0,
                                animation_clips: Vec::new(),
                                active_clip: None,
                            }),
                            ..TwinSceneNode::default()
                        },
                        TwinSceneNode {
                            id: "prim-c".into(),
                            name: "C".into(),
                            kind: TwinNodeKind::Primitive,
                            visible: true,
                            selectable: true,
                            position: [-5.0, 1.0, 0.0],
                            payload: Some(TwinNodePayload::Primitive {
                                shape: TwinPrimitiveShape::Box,
                                radius: 0.5,
                                hemisphere_ratio: 1.0,
                                width: 2.0,
                                height: 2.0,
                                depth: 2.0,
                                subdivisions: 12,
                                polygon_points: Vec::new(),
                                follow_path_rotation: false,
                                clipping_target_id: None,
                                receive_decals: false,
                                face_camera: digitaltwin_scene::TwinFaceCameraMode::None,
                                skip_shallow_water: false,
                                use_vertex_colors: false,
                                alpha_index: 0,
                                reflection_thickness: 10.0,
                                vr_ground: false,
                                heat_distortion: false,
                                is_room: false,
                                use_independent_origin: false,
                            }),
                            ..TwinSceneNode::default()
                        },
                    ],
                    ..TwinSceneDocument::default()
                }),
            },
            foreboard: None,
            backboard: None,
            transition: None,
            selected_ids: vec!["model-a".into()],
            show_grid: false,
            show_rulers: false,
            zoom: ZoomMode::Fit,
            pan_offset: [0.0, 0.0],
        };

        let mut state = TwinSurfaceState::new(
            mk_doc([0.0, 0.0, 0.0], [0.0, 0.0, 0.0], [1.0, 1.0, 1.0]),
            FxHashMap::default(),
            FxHashMap::default(),
            0.0,
        );
        let mut revisions = SyncedRevisions::default();

        let run_sync = |app: &mut App, st: &TwinSurfaceState, revs: &mut SyncedRevisions| {
            let st_ptr = st as *const TwinSurfaceState as usize;
            let revs_ptr = revs as *mut SyncedRevisions as usize;
            app.world_mut()
                .run_system_once(
                    move |mut commands: Commands,
                          mut meshes: ResMut<Assets<Mesh>>,
                          mut materials: ResMut<Assets<StandardMaterial>>,
                          mut clouds: ResMut<Assets<LocalizedCloudMaterial>>,
                          mut registry: ResMut<NodeVisualRegistry>,
                          clock: Res<SceneRuntimeClock>,
                          light3d: Res<Light3dRuntimeState>,
                          existing: Query<(Entity, &TwinSceneEntity)>| {
                        // SAFETY: synchronous single-threaded unit-test closure within `run_sync`.
                        let st_ref = unsafe { &*(st_ptr as *const TwinSurfaceState) };
                        // SAFETY: synchronous single-threaded unit-test closure within `run_sync`.
                        let revs_mut = unsafe { &mut *(revs_ptr as *mut SyncedRevisions) };
                        let mut cam_xf = Transform::default();
                        let mut cam = Camera::default();
                        sync_slot_3d_with_context(Scene3dSyncContext {
                            slot: 0,
                            state: st_ref,
                            window_logical_size: Vec2::new(800.0, 600.0),
                            window_phys_size: UVec2::new(800, 600),
                            scale_factor: 1.0,
                            clock: &clock,
                            light3d: &light3d,
                            weather_mods: SlotSurfaceModifiers::default(),
                            revisions: revs_mut,
                            commands: &mut commands,
                            meshes: &mut meshes,
                            materials: &mut materials,
                            local_cloud_materials: &mut clouds,
                            existing: &existing,
                            binary_hub: None,
                            visual_registry: Some(&mut registry),
                            fx_diagnostics: None,
                            cam_transform: &mut cam_xf,
                            cam_component: &mut cam,
                        });
                    },
                )
                .expect("run sync_slot_3d_with_context");
        };

        run_sync(&mut app, &state, &mut revisions);
        let (ent_a, ent_b, ent_c) = {
            let reg = app.world().resource::<NodeVisualRegistry>();
            (
                reg.get(0, "model-a").and_then(|r| r.root_entity).unwrap(),
                reg.get(0, "model-b").and_then(|r| r.root_entity).unwrap(),
                reg.get(0, "prim-c").and_then(|r| r.root_entity).unwrap(),
            )
        };

        // Drag / rotate / positive-scale `model-a` across revision bump.
        state.update_document(
            mk_doc([4.5, 2.25, -1.5], [0.0, 45.0, 0.0], [1.5, 1.5, 1.5]),
            FxHashMap::default(),
            FxHashMap::default(),
            FxHashMap::default(),
            FxHashMap::default(),
        );
        run_sync(&mut app, &state, &mut revisions);

        let reg = app.world().resource::<NodeVisualRegistry>();
        assert_eq!(
            reg.get(0, "model-a").and_then(|r| r.root_entity),
            Some(ent_a),
            "dragged model-a entity must update in-place without despawn"
        );
        assert_eq!(
            reg.get(0, "model-b").and_then(|r| r.root_entity),
            Some(ent_b),
            "sibling GLTF model-b must NEVER despawn or flicker when model-a is dragged"
        );
        assert_eq!(
            reg.get(0, "prim-c").and_then(|r| r.root_entity),
            Some(ent_c),
            "sibling primitive prim-c must NEVER despawn when model-a is dragged"
        );
        let bounds_a = reg
            .get(0, "model-a")
            .and_then(|r| r.world_bounds)
            .expect("model-a bounds");
        assert!((bounds_a.center[0] - 4.5).abs() < 1e-3);
        assert!((bounds_a.center[1] - 2.25).abs() < 1e-3);
        assert!((bounds_a.center[2] + 1.5).abs() < 1e-3);

        let tf_a = app.world().entity(ent_a).get::<Transform>().unwrap();
        assert!((tf_a.translation - Vec3::new(4.5, 2.25, -1.5)).length() < 1e-4);
        assert!((tf_a.scale - Vec3::splat(1.5)).length() < 1e-4);
        assert!(
            app.world()
                .entity(ent_a)
                .get::<crate::models::NeedsBoundsSync>()
                .is_some(),
            "moved GLTF entity should schedule tight PostUpdate bounds sync"
        );
        let tf_b = app.world().entity(ent_b).get::<Transform>().unwrap();
        assert!((tf_b.translation - Vec3::new(8.0, 0.0, 2.0)).length() < 1e-4);
    }

    #[test]
    fn sync_slot_3d_negative_scale_sign_flip_triggers_rebuild() {
        let mut app = App::new();
        app.insert_resource(Assets::<Mesh>::default());
        app.insert_resource(Assets::<StandardMaterial>::default());
        app.insert_resource(Assets::<LocalizedCloudMaterial>::default());
        app.insert_resource(NodeVisualRegistry::default());
        app.insert_resource(SceneRuntimeClock::default());
        app.insert_resource(Light3dRuntimeState::default());

        let mk_board = |sx: f32| BoardLayerStack {
            id: "b1".into(),
            name: "场景".into(),
            view: SceneView::Scene,
            camera: CameraPose::default(),
            settings: BoardSettings::default(),
            layers: Vec::new(),
            twin_scene_doc: Some(TwinSceneDocument {
                nodes: vec![TwinSceneNode {
                    id: "model-a".into(),
                    name: "A".into(),
                    kind: TwinNodeKind::GltfModel,
                    visible: true,
                    scale: [sx, 1.0, 1.0],
                    ..TwinSceneNode::default()
                }],
                ..TwinSceneDocument::default()
            }),
        };

        let b_pos = mk_board(1.0);
        let b_neg = mk_board(-1.0);
        let (_, struct_pos) = compute_effective_scene_fingerprints(&b_pos);
        let (_, struct_neg) = compute_effective_scene_fingerprints(&b_neg);
        assert_ne!(
            struct_pos, struct_neg,
            "flipping scale determinant sign must change structure_fingerprint so cull_mode rebuilds"
        );
    }

    #[test]
    fn editor_brush_ui_props_do_not_invalidate_scene_fingerprint_and_parent_group_move_updates_terrain_collider()
     {
        let mk_terrain_board =
            |group_pos: [f32; 3], brush_size: f64, sculpt_mode: &str, stamps: Vec<f64>| {
                let mut terrain = TwinSceneNode {
                    id: "terrain-1".into(),
                    name: "地形".into(),
                    kind: TwinNodeKind::Terrain,
                    parent_id: Some("grp-surface".into()),
                    visible: true,
                    payload: Some(TwinNodePayload::Terrain {
                        width: 100.0,
                        height: 100.0,
                        subdivisions: 8,
                        heightmap_url: None,
                        flatten_zones: Vec::new(),
                    }),
                    ..TwinSceneNode::default()
                };
                terrain
                    .extra_props
                    .insert("terrainMode".into(), TwinPropValue::Str("flat".into()));
                terrain
                    .extra_props
                    .insert("brushActive".into(), TwinPropValue::Bool(true));
                terrain
                    .extra_props
                    .insert("brushSize".into(), TwinPropValue::Float(brush_size));
                terrain
                    .extra_props
                    .insert("sculptMode".into(), TwinPropValue::Str(sculpt_mode.into()));
                if !stamps.is_empty() {
                    terrain
                        .extra_props
                        .insert("sculptStamps".into(), TwinPropValue::FloatList(stamps));
                }
                BoardLayerStack {
                    id: "b-terrain".into(),
                    name: "场景".into(),
                    view: SceneView::Scene,
                    camera: CameraPose::default(),
                    settings: BoardSettings::default(),
                    layers: Vec::new(),
                    twin_scene_doc: Some(TwinSceneDocument {
                        nodes: vec![
                            TwinSceneNode {
                                id: "grp-surface".into(),
                                name: "地表".into(),
                                kind: TwinNodeKind::TransformGroup,
                                visible: true,
                                position: group_pos,
                                children: vec!["terrain-1".into()],
                                ..TwinSceneNode::default()
                            },
                            terrain,
                        ],
                        ..TwinSceneDocument::default()
                    }),
                }
            };

        // 1. Changing editor-only brush UI props (size, mode) must NOT change scene or structure fingerprint
        let b1 = mk_terrain_board([0.0, 0.0, 0.0], 100.0, "raise", Vec::new());
        let b2 = mk_terrain_board([0.0, 0.0, 0.0], 240.0, "smooth", Vec::new());
        assert_eq!(
            compute_effective_scene_fingerprints(&b1),
            compute_effective_scene_fingerprints(&b2),
            "editor-only brush UI changes must never despawn/rebuild 3D terrain"
        );

        // 2. Changing real geometry props (sculptStamps) MUST change scene fingerprint
        let b3 = mk_terrain_board(
            [0.0, 0.0, 0.0],
            240.0,
            "smooth",
            vec![0.0, 0.0, 20.0, 12.0, 0.2, 0.0],
        );
        assert_ne!(
            compute_effective_scene_fingerprints(&b2).0,
            compute_effective_scene_fingerprints(&b3).0,
            "sculptStamps mutations must still trigger terrain rebuild"
        );

        // 3. Moving parent TransformGroup on in-place fast path updates TerrainHeightfieldCollider world transform
        let b_moved = mk_terrain_board([40.0, 12.0, -25.0], 100.0, "raise", Vec::new());
        let (_, struct_b1) = compute_effective_scene_fingerprints(&b1);
        let (_, struct_moved) = compute_effective_scene_fingerprints(&b_moved);
        assert_eq!(
            struct_b1, struct_moved,
            "moving parent TransformGroup must preserve structure_fingerprint for in-place fast path"
        );
        let tfs_moved = compute_slot_root_transforms(&b_moved, false, false);
        let (_, terrain_world) = tfs_moved.get("terrain-1").expect("terrain world transform");
        assert!(
            (terrain_world.translation - Vec3::new(40.0, 12.0, -25.0)).length() < 1e-4,
            "expected moved terrain world translation [40, 12, -25], got {:?}",
            terrain_world.translation
        );
    }

    #[test]
    fn incremental_leaf_respawn_preserves_untouched_entities_on_marker_and_primitive_updates() {
        use digitaltwin_scene::{TwinAutoSelectMode, TwinMarkerItem, TwinMarkerState};

        let mut app = App::new();
        app.add_plugins((MinimalPlugins, AssetPlugin::default()));
        app.init_asset::<Mesh>()
            .init_asset::<StandardMaterial>()
            .init_asset::<LocalizedCloudMaterial>();
        app.init_resource::<NodeVisualRegistry>()
            .init_resource::<SceneRuntimeClock>()
            .init_resource::<Light3dRuntimeState>();

        let mk_box = |id: &str, x: f32, width: f32| TwinSceneNode {
            id: id.to_owned(),
            name: id.to_owned(),
            kind: TwinNodeKind::Primitive,
            position: [x, 0.0, 0.0],
            payload: Some(TwinNodePayload::Primitive {
                shape: TwinPrimitiveShape::Box,
                radius: 0.5,
                hemisphere_ratio: 1.0,
                width,
                height: 1.0,
                depth: 1.0,
                subdivisions: 12,
                polygon_points: Vec::new(),
                use_independent_origin: false,
                follow_path_rotation: false,
                receive_decals: false,
                face_camera: digitaltwin_scene::TwinFaceCameraMode::None,
                skip_shallow_water: false,
                use_vertex_colors: false,
                alpha_index: 0,
                reflection_thickness: 10.0,
                vr_ground: false,
                heat_distortion: false,
                is_room: false,
                clipping_target_id: None,
            }),
            ..TwinSceneNode::default()
        };

        let mk_marker = |item_keys: &[&str]| TwinSceneNode {
            id: "m1".to_owned(),
            name: "Markers".to_owned(),
            kind: TwinNodeKind::Marker,
            payload: Some(TwinNodePayload::Marker {
                marker_key: "default".to_owned(),
                simultaneous_select: false,
                click_to_deselect: false,
                hide_unselected_on_select: false,
                position_tween: false,
                auto_select: TwinAutoSelectMode::None,
                carousel_interval_sec: 3.0,
                disable_lighting: false,
                self_lit: true,
                lod_distance: 0.0,
                states: vec![TwinMarkerState::default()],
                items: item_keys
                    .iter()
                    .enumerate()
                    .map(|(i, k)| TwinMarkerItem {
                        key: (*k).to_owned(),
                        name: (*k).to_owned(),
                        position: [i as f32 * 2.0, 0.0, 3.0],
                        ..TwinMarkerItem::default()
                    })
                    .collect(),
            }),
            ..TwinSceneNode::default()
        };

        let mk_doc = |box_b_width: f32, marker_keys: &[&str]| CanvasDocument {
            mode: RenderMode::Editor,
            active_role: digitaltwin_scene::ActiveRole::Board,
            active_board: BoardLayerStack {
                id: "b1".to_owned(),
                name: "3D".to_owned(),
                view: SceneView::Scene,
                camera: CameraPose::default(),
                settings: BoardSettings::default(),
                layers: Vec::new(),
                twin_scene_doc: Some(TwinSceneDocument {
                    nodes: vec![
                        mk_box("box-a", 0.0, 2.0),
                        mk_box("box-b", 5.0, box_b_width),
                        mk_marker(marker_keys),
                    ],
                    ..TwinSceneDocument::default()
                }),
            },
            foreboard: None,
            backboard: None,
            transition: None,
            selected_ids: Vec::new(),
            show_grid: false,
            show_rulers: false,
            zoom: ZoomMode::Fit,
            pan_offset: [0.0, 0.0],
        };

        let mut state = TwinSurfaceState::new(
            mk_doc(1.0, &["old", "keep"]),
            FxHashMap::default(),
            FxHashMap::default(),
            0.0,
        );
        let mut revisions = SyncedRevisions::default();

        let run_sync = |app: &mut App, st: &TwinSurfaceState, revs: &mut SyncedRevisions| {
            let st_ptr = st as *const TwinSurfaceState as usize;
            let revs_ptr = revs as *mut SyncedRevisions as usize;
            app.world_mut()
                .run_system_once(
                    move |mut commands: Commands,
                          mut meshes: ResMut<Assets<Mesh>>,
                          mut materials: ResMut<Assets<StandardMaterial>>,
                          mut clouds: ResMut<Assets<LocalizedCloudMaterial>>,
                          mut registry: ResMut<NodeVisualRegistry>,
                          clock: Res<SceneRuntimeClock>,
                          light3d: Res<Light3dRuntimeState>,
                          existing: Query<(Entity, &TwinSceneEntity)>| {
                        // SAFETY: synchronous single-threaded unit-test closure.
                        let st_ref = unsafe { &*(st_ptr as *const TwinSurfaceState) };
                        // SAFETY: synchronous single-threaded unit-test closure.
                        let revs_mut = unsafe { &mut *(revs_ptr as *mut SyncedRevisions) };
                        let mut cam_xf = Transform::default();
                        let mut cam = Camera::default();
                        sync_slot_3d_with_context(Scene3dSyncContext {
                            slot: 0,
                            state: st_ref,
                            window_logical_size: Vec2::new(800.0, 600.0),
                            window_phys_size: UVec2::new(800, 600),
                            scale_factor: 1.0,
                            clock: &clock,
                            light3d: &light3d,
                            weather_mods: SlotSurfaceModifiers::default(),
                            revisions: revs_mut,
                            commands: &mut commands,
                            meshes: &mut meshes,
                            materials: &mut materials,
                            local_cloud_materials: &mut clouds,
                            existing: &existing,
                            binary_hub: None,
                            visual_registry: Some(&mut registry),
                            fx_diagnostics: None,
                            cam_transform: &mut cam_xf,
                            cam_component: &mut cam,
                        });
                    },
                )
                .expect("run sync");
            app.update();
        };

        run_sync(&mut app, &state, &mut revisions);
        let (ent_a1, ent_b1) = {
            let reg = app.world().resource::<NodeVisualRegistry>();
            assert!(reg.slot_bounds_snapshot(0).contains_key("m1::old"));
            (
                reg.get(0, "box-a")
                    .and_then(|r| r.root_entity)
                    .expect("box-a"),
                reg.get(0, "box-b")
                    .and_then(|r| r.root_entity)
                    .expect("box-b"),
            )
        };

        // Edit box-b width and m1 items while keeping box-a untouched.
        state.update_document(
            mk_doc(4.0, &["keep", "new"]),
            FxHashMap::default(),
            FxHashMap::default(),
            FxHashMap::default(),
            FxHashMap::default(),
        );
        run_sync(&mut app, &state, &mut revisions);

        let reg = app.world().resource::<NodeVisualRegistry>();
        let ent_a2 = reg
            .get(0, "box-a")
            .and_then(|r| r.root_entity)
            .expect("box-a preserved");
        let ent_b2 = reg
            .get(0, "box-b")
            .and_then(|r| r.root_entity)
            .expect("box-b respawned");
        assert_eq!(ent_a1, ent_a2, "untouched box-a must keep the same Entity");
        assert_ne!(ent_b1, ent_b2, "modified box-b must respawn");
        assert!(app.world().get_entity(ent_a2).is_ok());
        assert!(app.world().get_entity(ent_b1).is_err());

        let bounds = reg.slot_bounds_snapshot(0);
        assert!(!bounds.contains_key("m1::old"));
        assert!(bounds.contains_key("m1::keep"));
        assert!(bounds.contains_key("m1::new"));
        assert!((bounds["box-b"].size[0] - 4.0).abs() < 1e-3);
    }

    #[test]
    fn sync_slot_3d_inplace_terrain_sculpt_and_layer_edits_avoid_despawn_and_preview_flicker() {
        use crate::materials::terrain::{
            TerrainAsyncConfig, TerrainAsyncMode, TerrainFrameSliceBudgetState,
            TerrainSurfaceRuntime, resolve_pending_terrain_heightmaps,
        };
        use crate::shading::SlotViewportShading;
        use bevy::ecs::system::RunSystemOnce;
        use digitaltwin_scene::{
            BoardLayerStack, BoardSettings, CameraPose, CanvasDocument, SceneView, TwinNodeKind,
            TwinNodePayload, TwinPrimitiveShape, TwinPropValue, TwinSceneDocument, TwinSceneNode,
            ZoomMode,
        };

        let mut app = App::new();
        app.init_resource::<Assets<Mesh>>();
        app.init_resource::<Assets<Image>>();
        app.init_resource::<Assets<StandardMaterial>>();
        app.init_resource::<Assets<LocalizedCloudMaterial>>();
        app.init_resource::<NodeVisualRegistry>();
        app.init_resource::<SceneRuntimeClock>();
        app.init_resource::<Light3dRuntimeState>();
        app.init_resource::<SlotViewportShading>();
        app.init_resource::<TerrainFrameSliceBudgetState>();
        app.insert_resource(TerrainAsyncConfig {
            frame_slice_vertex_budget: 4_096,
            mode: TerrainAsyncMode::FrameSliced,
        });
        app.add_systems(PostUpdate, resolve_pending_terrain_heightmaps);

        let mk_doc =
            |terrain_mode: &str, terrain_seed: i64, sculpt_stamps: Vec<f64>, land_visible: bool| {
                let mut terrain_props = std::collections::BTreeMap::new();
                terrain_props.insert(
                    "terrainMode".to_owned(),
                    TwinPropValue::Str(terrain_mode.to_owned()),
                );
                terrain_props.insert("terrainSeed".to_owned(), TwinPropValue::Int(terrain_seed));
                terrain_props.insert("heightmapMaxHeight".to_owned(), TwinPropValue::Float(100.0));
                if !sculpt_stamps.is_empty() {
                    terrain_props.insert(
                        "sculptStamps".to_owned(),
                        TwinPropValue::FloatList(sculpt_stamps),
                    );
                }
                let mut proxy_props = std::collections::BTreeMap::new();
                proxy_props.insert(
                    "kitPieceType".to_owned(),
                    TwinPropValue::Str("pbr-material-proxy".to_owned()),
                );
                let mut grass_props = std::collections::BTreeMap::new();
                grass_props.insert(
                    "kitPieceType".to_owned(),
                    TwinPropValue::Str("terrain-material-layer".to_owned()),
                );
                grass_props.insert(
                    "albedo-texture".to_owned(),
                    TwinPropValue::Str("builtin://terrain-grass".to_owned()),
                );
                let mut land_props = std::collections::BTreeMap::new();
                land_props.insert(
                    "kitPieceType".to_owned(),
                    TwinPropValue::Str("terrain-material-layer".to_owned()),
                );
                land_props.insert(
                    "albedo-texture".to_owned(),
                    TwinPropValue::Str("builtin://terrain-land".to_owned()),
                );
                let doc = TwinSceneDocument {
                    nodes: vec![
                        TwinSceneNode {
                            id: "plane-1".to_owned(),
                            name: "平面".to_owned(),
                            kind: TwinNodeKind::Primitive,
                            visible: true,
                            payload: Some(TwinNodePayload::Primitive {
                                shape: TwinPrimitiveShape::Plane,
                                width: 100.0,
                                height: 1.0,
                                depth: 100.0,
                                radius: 1.0,
                                subdivisions: 1,
                                hemisphere_ratio: 1.0,
                                polygon_points: Vec::new(),
                                use_independent_origin: false,
                                follow_path_rotation: false,
                                receive_decals: false,
                                face_camera: digitaltwin_scene::TwinFaceCameraMode::None,
                                skip_shallow_water: false,
                                use_vertex_colors: false,
                                alpha_index: 0,
                                reflection_thickness: 10.0,
                                vr_ground: false,
                                heat_distortion: false,
                                is_room: false,
                                clipping_target_id: None,
                            }),
                            ..TwinSceneNode::default()
                        },
                        TwinSceneNode {
                            id: "group-surface".to_owned(),
                            name: "地表".to_owned(),
                            kind: TwinNodeKind::TransformGroup,
                            visible: true,
                            ..TwinSceneNode::default()
                        },
                        TwinSceneNode {
                            id: "terrain-1".to_owned(),
                            name: "地形".to_owned(),
                            kind: TwinNodeKind::Terrain,
                            parent_id: Some("group-surface".to_owned()),
                            visible: true,
                            payload: Some(TwinNodePayload::Terrain {
                                width: 200.0,
                                height: 200.0,
                                subdivisions: 64,
                                heightmap_url: None,
                                flatten_zones: Vec::new(),
                            }),
                            extra_props: terrain_props,
                            ..TwinSceneNode::default()
                        },
                        TwinSceneNode {
                            id: "terrain-proxy".to_owned(),
                            name: "地形材质".to_owned(),
                            kind: TwinNodeKind::TransformGroup,
                            parent_id: Some("terrain-1".to_owned()),
                            visible: true,
                            extra_props: proxy_props,
                            ..TwinSceneNode::default()
                        },
                        TwinSceneNode {
                            id: "terrain-grass".to_owned(),
                            name: "草地".to_owned(),
                            kind: TwinNodeKind::TransformGroup,
                            parent_id: Some("terrain-proxy".to_owned()),
                            visible: true,
                            extra_props: grass_props,
                            ..TwinSceneNode::default()
                        },
                        TwinSceneNode {
                            id: "terrain-land".to_owned(),
                            name: "土地".to_owned(),
                            kind: TwinNodeKind::TransformGroup,
                            parent_id: Some("terrain-proxy".to_owned()),
                            visible: land_visible,
                            extra_props: land_props,
                            ..TwinSceneNode::default()
                        },
                    ],
                    ..Default::default()
                };
                CanvasDocument {
                    mode: RenderMode::Editor,
                    active_board: BoardLayerStack {
                        id: "terrain-inplace".to_owned(),
                        name: "terrain-inplace".to_owned(),
                        view: SceneView::Scene,
                        settings: BoardSettings::default(),
                        camera: CameraPose::default(),
                        layers: Vec::new(),
                        twin_scene_doc: Some(doc),
                    },
                    foreboard: None,
                    backboard: None,
                    transition: None,
                    active_role: digitaltwin_scene::ActiveRole::Board,
                    selected_ids: Vec::new(),
                    show_grid: false,
                    show_rulers: false,
                    zoom: ZoomMode::Fit,
                    pan_offset: [0.0, 0.0],
                }
            };

        let mut state = TwinSurfaceState::new(
            mk_doc("flat", 0, Vec::new(), true),
            FxHashMap::default(),
            FxHashMap::default(),
            0.0,
        );
        let mut revisions = SyncedRevisions::default();

        let run_sync = |app: &mut App, st: &TwinSurfaceState, revs: &mut SyncedRevisions| {
            let st_ptr = st as *const TwinSurfaceState as usize;
            let revs_ptr = revs as *mut SyncedRevisions as usize;
            app.world_mut()
                .run_system_once(
                    move |mut commands: Commands,
                          mut meshes: ResMut<Assets<Mesh>>,
                          mut materials: ResMut<Assets<StandardMaterial>>,
                          mut clouds: ResMut<Assets<LocalizedCloudMaterial>>,
                          mut registry: ResMut<NodeVisualRegistry>,
                          clock: Res<SceneRuntimeClock>,
                          light3d: Res<Light3dRuntimeState>,
                          existing: Query<(Entity, &TwinSceneEntity)>| {
                        // SAFETY: synchronous single-threaded unit-test closure.
                        let st_ref = unsafe { &*(st_ptr as *const TwinSurfaceState) };
                        // SAFETY: synchronous single-threaded unit-test closure.
                        let revs_mut = unsafe { &mut *(revs_ptr as *mut SyncedRevisions) };
                        let mut cam_xf = Transform::default();
                        let mut cam = Camera::default();
                        sync_slot_3d_with_context(Scene3dSyncContext {
                            slot: 0,
                            state: st_ref,
                            window_logical_size: Vec2::new(800.0, 600.0),
                            window_phys_size: UVec2::new(800, 600),
                            scale_factor: 1.0,
                            clock: &clock,
                            light3d: &light3d,
                            weather_mods: SlotSurfaceModifiers::default(),
                            revisions: revs_mut,
                            commands: &mut commands,
                            meshes: &mut meshes,
                            materials: &mut materials,
                            local_cloud_materials: &mut clouds,
                            existing: &existing,
                            binary_hub: None,
                            visual_registry: Some(&mut registry),
                            fx_diagnostics: None,
                            cam_transform: &mut cam_xf,
                            cam_component: &mut cam,
                        });
                    },
                )
                .expect("run sync");
            app.update();
        };

        // Initial spawn + finish FrameSliced 64x64 build.
        run_sync(&mut app, &state, &mut revisions);
        let (plane_ent_0, terrain_ent_0) = {
            let reg = app.world().resource::<NodeVisualRegistry>();
            (
                reg.get(0, "plane-1")
                    .and_then(|r| r.root_entity)
                    .expect("plane-1"),
                reg.get(0, "terrain-1")
                    .and_then(|r| r.root_entity)
                    .expect("terrain-1"),
            )
        };
        for _ in 0..16 {
            let done = app
                .world()
                .entity(terrain_ent_0)
                .get::<TerrainSurfaceRuntime>()
                .is_some_and(|rt| rt.applied);
            if done {
                break;
            }
            app.update();
        }
        let (mesh_id_0, mat_id_0, rev_0) = {
            let ent = app.world().entity(terrain_ent_0);
            let rt = ent
                .get::<TerrainSurfaceRuntime>()
                .expect("TerrainSurfaceRuntime");
            assert!(rt.applied);
            assert_eq!(rt.current_subdivisions, 64);
            let mat = ent
                .get::<MeshMaterial3d<StandardMaterial>>()
                .expect("MeshMaterial3d");
            (rt.mesh_handle.id(), mat.0.id(), rt.mesh_revision)
        };

        // 1. Sculpt peak in-place: ZERO entity despawn, ZERO 16x16 preview downgrade, SAME-FRAME 64x64 commit.
        state.update_document(
            mk_doc("flat", 0, vec![0.0, 0.0, 40.0, 35.0, 0.3, 0.0], true),
            FxHashMap::default(),
            FxHashMap::default(),
            FxHashMap::default(),
            FxHashMap::default(),
        );
        run_sync(&mut app, &state, &mut revisions);
        {
            let reg = app.world().resource::<NodeVisualRegistry>();
            assert_eq!(
                reg.get(0, "plane-1").and_then(|r| r.root_entity),
                Some(plane_ent_0),
                "sibling plane must never despawn during terrain sculpt"
            );
            assert_eq!(
                reg.get(0, "terrain-1").and_then(|r| r.root_entity),
                Some(terrain_ent_0),
                "terrain entity must update in-place without despawn"
            );
            let colliders = reg.slot_terrain_colliders_snapshot(0);
            let h = colliders
                .first()
                .and_then(|c| c.sample_world_height(0.0, 0.0, false))
                .expect("sculpted terrain collider height");
            assert!(
                h > 25.0,
                "sculpted peak height must commit on the very first frame, got {h}"
            );
        }
        {
            let ent = app.world().entity(terrain_ent_0);
            let rt = ent
                .get::<TerrainSurfaceRuntime>()
                .expect("TerrainSurfaceRuntime");
            let mat = ent
                .get::<MeshMaterial3d<StandardMaterial>>()
                .expect("MeshMaterial3d");
            assert!(
                rt.applied,
                "<=128 terrain edit must finish synchronously in the same frame"
            );
            assert_eq!(
                rt.current_subdivisions, 64,
                "must never downgrade to 16x16 preview"
            );
            assert_eq!(rt.mesh_handle.id(), mesh_id_0);
            assert_eq!(
                mat.0.id(),
                mat_id_0,
                "pure sculpt must not churn MeshMaterial3d"
            );
            assert!(rt.mesh_revision > rev_0);
        }

        // 2. Alpine preset + child layer visibility toggle: still ZERO entity despawn & SAME-FRAME commit.
        state.update_document(
            mk_doc("alpine", 7, Vec::new(), false),
            FxHashMap::default(),
            FxHashMap::default(),
            FxHashMap::default(),
            FxHashMap::default(),
        );
        run_sync(&mut app, &state, &mut revisions);
        {
            let reg = app.world().resource::<NodeVisualRegistry>();
            assert_eq!(
                reg.get(0, "plane-1").and_then(|r| r.root_entity),
                Some(plane_ent_0)
            );
            assert_eq!(
                reg.get(0, "terrain-1").and_then(|r| r.root_entity),
                Some(terrain_ent_0)
            );
        }
        {
            let ent = app.world().entity(terrain_ent_0);
            let rt = ent
                .get::<TerrainSurfaceRuntime>()
                .expect("TerrainSurfaceRuntime");
            assert!(rt.applied);
            assert_eq!(rt.current_subdivisions, 64);
            assert!(!rt.flat_datum);
            assert_eq!(rt.terrain_seed, 7);
            assert_eq!(rt.layer_visibility, vec![true, false]);
        }

        // 3. Reset flat: still ZERO entity despawn & SAME-FRAME commit back to y = 0.
        state.update_document(
            mk_doc("flat", 0, Vec::new(), true),
            FxHashMap::default(),
            FxHashMap::default(),
            FxHashMap::default(),
            FxHashMap::default(),
        );
        run_sync(&mut app, &state, &mut revisions);
        {
            let reg = app.world().resource::<NodeVisualRegistry>();
            assert_eq!(
                reg.get(0, "plane-1").and_then(|r| r.root_entity),
                Some(plane_ent_0)
            );
            assert_eq!(
                reg.get(0, "terrain-1").and_then(|r| r.root_entity),
                Some(terrain_ent_0)
            );
            let colliders = reg.slot_terrain_colliders_snapshot(0);
            let h = colliders
                .first()
                .and_then(|c| c.sample_world_height(0.0, 0.0, false))
                .expect("reset flat height");
            assert!(
                h.abs() < 1e-2,
                "reset flat must commit y=0 in the same frame, got {h}"
            );
        }
    }

    #[test]
    fn in_place_water_fast_path_preserves_entities_across_material_geometry_shallow_and_brush_edits()
     {
        use crate::materials::{
            shallow_water::{
                ShallowWaterSimState, ShallowWaterSkipRegistry, step_shallow_water_simulations,
            },
            terrain::{MaterialBrushRuntime, apply_pending_material_brush_updates},
            water::{
                WaterExtendedMaterial, WaterStandardMaterialRegistry, WaterSurfaceRuntime,
                upgrade_pending_water_materials,
            },
        };
        use bevy::ecs::system::RunSystemOnce;
        use digitaltwin_scene::{
            BoardSettings, CameraPose, CanvasDocument, RenderMode, SceneView, TwinBrushStroke,
            TwinMaterialDef, TwinMaterialKind, TwinNodePayload, TwinOutflowPoint,
            TwinPbrMaterialConfig, TwinPrimitiveShape, TwinPropValue, TwinSceneDocument,
            TwinSceneNode, TwinWaterKind, TwinWaterMaterialConfig, TwinWaterSurfaceType,
            TwinWaterWaveKind, TwinWaterWaveshape, ZoomMode,
        };

        let mut app = App::new();
        app.init_resource::<Assets<Mesh>>();
        app.init_resource::<Assets<Image>>();
        app.init_resource::<Assets<StandardMaterial>>();
        app.init_resource::<Assets<WaterExtendedMaterial>>();
        app.init_resource::<Assets<LocalizedCloudMaterial>>();
        app.init_resource::<NodeVisualRegistry>();
        app.init_resource::<SceneRuntimeClock>();
        app.init_resource::<Light3dRuntimeState>();
        app.init_resource::<WaterStandardMaterialRegistry>();
        app.init_resource::<ShallowWaterSkipRegistry>();
        app.add_systems(
            PostUpdate,
            (
                apply_pending_material_brush_updates.before(upgrade_pending_water_materials),
                upgrade_pending_water_materials,
                step_shallow_water_simulations,
            ),
        );

        #[derive(Clone)]
        struct WaterSceneCfg {
            waveshape: TwinWaterWaveshape,
            ocean_refract: &'static str,
            ocean_spec: f64,
            ocean_irr_frag: bool,
            ocean_visible: bool,
            river_pts: Vec<[f32; 3]>,
            river_widths: Vec<f64>,
            river_pos: [f32; 3],
            sw_running: bool,
            sw_heatmap: bool,
            sw_refract: &'static str,
            sw_visible: bool,
            producer_pos: [f32; 3],
            brush_strokes: Vec<TwinBrushStroke>,
            brush_grass_hex: &'static str,
            brush_visible: bool,
        }

        let mk_doc = |cfg: &WaterSceneCfg| {
            let mut ocean_mat_extra = std::collections::BTreeMap::new();
            ocean_mat_extra.insert(
                "specular-intensity".to_owned(),
                TwinPropValue::Float(cfg.ocean_spec),
            );
            ocean_mat_extra.insert(
                "compute-irradiance-fragment".to_owned(),
                TwinPropValue::Bool(cfg.ocean_irr_frag),
            );
            let mut river_props = std::collections::BTreeMap::new();
            river_props.insert(
                "widths".to_owned(),
                TwinPropValue::FloatList(cfg.river_widths.clone()),
            );
            let mut sw_props = std::collections::BTreeMap::new();
            sw_props.insert(
                "heatmap-enabled".to_owned(),
                TwinPropValue::Bool(cfg.sw_heatmap),
            );
            sw_props.insert("heatmap-max-speed".to_owned(), TwinPropValue::Float(1.5));
            let mut prod_props = std::collections::BTreeMap::new();
            prod_props.insert(
                "kitPieceType".to_owned(),
                TwinPropValue::Str("water-producer".to_owned()),
            );
            prod_props.insert(
                "water-produce-range-size".to_owned(),
                TwinPropValue::FloatList(vec![10.0, 10.0]),
            );

            let mut doc = TwinSceneDocument {
                materials: vec![
                    TwinMaterialDef {
                        id: "mat-ocean".to_owned(),
                        name: "海洋材质".to_owned(),
                        kind: TwinMaterialKind::Water,
                        water: Some(TwinWaterMaterialConfig {
                            waveshape_type: cfg.waveshape,
                            water_type: TwinWaterSurfaceType::Ocean,
                            use_vertex_displacement: false,
                            refraction_color: cfg.ocean_refract.to_owned(),
                            scatter_color: "#338c8c".to_owned(),
                            max_transparent_depth: 15.0,
                            foam_enabled: true,
                            ..TwinWaterMaterialConfig::default()
                        }),
                        extra_props: ocean_mat_extra,
                        ..TwinMaterialDef::default()
                    },
                    TwinMaterialDef {
                        id: "mat-river".to_owned(),
                        name: "河流材质".to_owned(),
                        kind: TwinMaterialKind::Water,
                        water: Some(TwinWaterMaterialConfig {
                            waveshape_type: TwinWaterWaveshape::Gerstner,
                            water_type: TwinWaterSurfaceType::River,
                            refraction_color: "#008099".to_owned(),
                            scatter_color: "#338c8c".to_owned(),
                            max_transparent_depth: 15.0,
                            foam_enabled: true,
                            ..TwinWaterMaterialConfig::default()
                        }),
                        ..TwinMaterialDef::default()
                    },
                    TwinMaterialDef {
                        id: "mat-shallow".to_owned(),
                        name: "浅水模拟材质".to_owned(),
                        kind: TwinMaterialKind::Water,
                        water: Some(TwinWaterMaterialConfig {
                            refraction_color: cfg.sw_refract.to_owned(),
                            scatter_color: "#338c8c".to_owned(),
                            max_transparent_depth: 15.0,
                            foam_enabled: true,
                            ..TwinWaterMaterialConfig::default()
                        }),
                        ..TwinMaterialDef::default()
                    },
                    TwinMaterialDef {
                        id: "mat-brush-water".to_owned(),
                        name: "水体材质".to_owned(),
                        kind: TwinMaterialKind::Water,
                        water: Some(TwinWaterMaterialConfig {
                            waveshape_type: TwinWaterWaveshape::NormalMap,
                            refraction_color: "#008099".to_owned(),
                            scatter_color: "#338c8c".to_owned(),
                            max_transparent_depth: 15.0,
                            foam_enabled: true,
                            ..TwinWaterMaterialConfig::default()
                        }),
                        ..TwinMaterialDef::default()
                    },
                    TwinMaterialDef {
                        id: "mat-brush-grass".to_owned(),
                        name: "非水体材质".to_owned(),
                        kind: TwinMaterialKind::Pbr,
                        pbr: Some(TwinPbrMaterialConfig {
                            albedo_color: cfg.brush_grass_hex.to_owned(),
                            ..TwinPbrMaterialConfig::default()
                        }),
                        ..TwinMaterialDef::default()
                    },
                ],
                ..Default::default()
            };
            doc.nodes = vec![
                TwinSceneNode {
                    id: "sibling-cube".to_owned(),
                    name: "立方体".to_owned(),
                    kind: TwinNodeKind::Primitive,
                    visible: true,
                    payload: Some(TwinNodePayload::Primitive {
                        shape: TwinPrimitiveShape::Box,
                        width: 4.0,
                        height: 4.0,
                        depth: 4.0,
                        radius: 1.0,
                        subdivisions: 1,
                        hemisphere_ratio: 1.0,
                        polygon_points: Vec::new(),
                        use_independent_origin: false,
                        follow_path_rotation: false,
                        receive_decals: false,
                        face_camera: digitaltwin_scene::TwinFaceCameraMode::None,
                        skip_shallow_water: false,
                        use_vertex_colors: false,
                        alpha_index: 0,
                        reflection_thickness: 10.0,
                        vr_ground: false,
                        heat_distortion: false,
                        is_room: false,
                        clipping_target_id: None,
                    }),
                    position: [30.0, 2.0, 0.0],
                    scale: [1.0, 1.0, 1.0],
                    ..TwinSceneNode::default()
                },
                TwinSceneNode {
                    id: "ocean-1".to_owned(),
                    name: "海洋".to_owned(),
                    kind: TwinNodeKind::Water,
                    visible: cfg.ocean_visible,
                    material_id: Some("mat-ocean".to_owned()),
                    payload: Some(TwinNodePayload::Water {
                        water_kind: TwinWaterKind::Ocean,
                        wave_kind: TwinWaterWaveKind::Gerstner,
                        size_x: 100.0,
                        size_z: 100.0,
                        subdivisions: 16,
                        use_curve: false,
                        points: Vec::new(),
                        width_ratio: 1.0,
                        smoothness: 0.5,
                        closed: false,
                        ssr_thickness: 1.0,
                    }),
                    scale: [1.0, 1.0, 1.0],
                    ..TwinSceneNode::default()
                },
                TwinSceneNode {
                    id: "river-1".to_owned(),
                    name: "河流".to_owned(),
                    kind: TwinNodeKind::Water,
                    visible: true,
                    material_id: Some("mat-river".to_owned()),
                    payload: Some(TwinNodePayload::Water {
                        water_kind: TwinWaterKind::River,
                        wave_kind: TwinWaterWaveKind::Gerstner,
                        size_x: 90.0,
                        size_z: 10.0,
                        subdivisions: 32,
                        use_curve: true,
                        points: cfg.river_pts.clone(),
                        width_ratio: 1.0,
                        smoothness: 0.5,
                        closed: false,
                        ssr_thickness: 1.0,
                    }),
                    position: cfg.river_pos,
                    scale: [1.0, 1.0, 1.0],
                    extra_props: river_props,
                    ..TwinSceneNode::default()
                },
                TwinSceneNode {
                    id: "shallow-1".to_owned(),
                    name: "浅水模拟".to_owned(),
                    kind: TwinNodeKind::ShallowWater,
                    visible: cfg.sw_visible,
                    material_id: Some("mat-shallow".to_owned()),
                    payload: Some(TwinNodePayload::ShallowWater {
                        sim_width: 32.0,
                        sim_length: 32.0,
                        precision: 2.0,
                        update_speed: 3.0,
                        running: cfg.sw_running,
                        refraction_color: cfg.sw_refract.to_owned(),
                        scatter_color: "#338c8c".to_owned(),
                        max_transparent_depth: 15.0,
                        foam_enabled: true,
                        outflow_points: vec![TwinOutflowPoint {
                            position: cfg.producer_pos,
                            radius: 6.0,
                            flow_rate: 8.0,
                        }],
                    }),
                    scale: [1.0, 1.0, 1.0],
                    extra_props: sw_props,
                    ..TwinSceneNode::default()
                },
                TwinSceneNode {
                    id: "prod-1".to_owned(),
                    name: "出水点".to_owned(),
                    kind: TwinNodeKind::TransformGroup,
                    parent_id: Some("shallow-1".to_owned()),
                    visible: true,
                    position: cfg.producer_pos,
                    scale: [1.0, 1.0, 1.0],
                    extra_props: prod_props,
                    ..TwinSceneNode::default()
                },
                TwinSceneNode {
                    id: "brush-1".to_owned(),
                    name: "材质笔刷".to_owned(),
                    kind: TwinNodeKind::MaterialBrush,
                    visible: cfg.brush_visible,
                    material_id: Some("mat-brush-water".to_owned()),
                    payload: Some(TwinNodePayload::MaterialBrush {
                        brush_radius: 4.0,
                        target_material_id: Some("mat-brush-grass".to_owned()),
                        strokes: cfg.brush_strokes.clone(),
                    }),
                    scale: [1.0, 1.0, 1.0],
                    ..TwinSceneNode::default()
                },
            ];

            CanvasDocument {
                mode: RenderMode::Editor,
                active_board: BoardLayerStack {
                    id: "water-inplace".to_owned(),
                    name: "water-inplace".to_owned(),
                    view: SceneView::Scene,
                    settings: BoardSettings::default(),
                    camera: CameraPose::default(),
                    layers: Vec::new(),
                    twin_scene_doc: Some(doc),
                },
                foreboard: None,
                backboard: None,
                transition: None,
                active_role: digitaltwin_scene::ActiveRole::Board,
                selected_ids: Vec::new(),
                show_grid: false,
                show_rulers: false,
                zoom: ZoomMode::Fit,
                pan_offset: [0.0, 0.0],
            }
        };

        let mut cfg = WaterSceneCfg {
            waveshape: TwinWaterWaveshape::Gerstner,
            ocean_refract: "#008099",
            ocean_spec: 1.0,
            ocean_irr_frag: false,
            ocean_visible: true,
            river_pts: vec![[-10.0, 0.0, 0.0], [10.0, 0.0, 0.0]],
            river_widths: vec![8.0, 12.0],
            river_pos: [0.0, 0.0, 20.0],
            sw_running: true,
            sw_heatmap: false,
            sw_refract: "#008099",
            sw_visible: true,
            producer_pos: [0.0, 1.0, 0.0],
            brush_strokes: vec![TwinBrushStroke {
                points: vec![[0.0, 0.0, 0.0], [5.0, 0.0, 0.0]],
                radius: 4.0,
                strength: 1.0,
            }],
            brush_grass_hex: "#44aa44",
            brush_visible: true,
        };

        let mut state = TwinSurfaceState::new(
            mk_doc(&cfg),
            FxHashMap::default(),
            FxHashMap::default(),
            0.0,
        );
        let mut revisions = SyncedRevisions::default();

        let run_sync = |app: &mut App, st: &TwinSurfaceState, revs: &mut SyncedRevisions| {
            let st_ptr = st as *const TwinSurfaceState as usize;
            let revs_ptr = revs as *mut SyncedRevisions as usize;
            app.world_mut()
                .run_system_once(
                    move |mut commands: Commands,
                          mut meshes: ResMut<Assets<Mesh>>,
                          mut materials: ResMut<Assets<StandardMaterial>>,
                          mut clouds: ResMut<Assets<LocalizedCloudMaterial>>,
                          mut registry: ResMut<NodeVisualRegistry>,
                          clock: Res<SceneRuntimeClock>,
                          light3d: Res<Light3dRuntimeState>,
                          existing: Query<(Entity, &TwinSceneEntity)>| {
                        // SAFETY: synchronous single-threaded unit-test closure.
                        let st_ref = unsafe { &*(st_ptr as *const TwinSurfaceState) };
                        // SAFETY: synchronous single-threaded unit-test closure.
                        let revs_mut = unsafe { &mut *(revs_ptr as *mut SyncedRevisions) };
                        let mut cam_xf = Transform::default();
                        let mut cam = Camera::default();
                        sync_slot_3d_with_context(Scene3dSyncContext {
                            slot: 0,
                            state: st_ref,
                            window_logical_size: Vec2::new(800.0, 600.0),
                            window_phys_size: UVec2::new(800, 600),
                            scale_factor: 1.0,
                            clock: &clock,
                            light3d: &light3d,
                            weather_mods: SlotSurfaceModifiers::default(),
                            revisions: revs_mut,
                            commands: &mut commands,
                            meshes: &mut meshes,
                            materials: &mut materials,
                            local_cloud_materials: &mut clouds,
                            existing: &existing,
                            binary_hub: None,
                            visual_registry: Some(&mut registry),
                            fx_diagnostics: None,
                            cam_transform: &mut cam_xf,
                            cam_component: &mut cam,
                        });
                    },
                )
                .expect("run sync");
            app.update();
        };

        // Initial spawn + upgrade to GPU WaterExtendedMaterial + step shallow water.
        run_sync(&mut app, &state, &mut revisions);
        app.update();

        let (cube_ent, ocean_ent, river_ent, shallow_ent, prod_ent, brush_ent) = {
            let reg = app.world().resource::<NodeVisualRegistry>();
            (
                reg.get(0, "sibling-cube")
                    .and_then(|r| r.root_entity)
                    .expect("cube"),
                reg.get(0, "ocean-1")
                    .and_then(|r| r.root_entity)
                    .expect("ocean"),
                reg.get(0, "river-1")
                    .and_then(|r| r.root_entity)
                    .expect("river"),
                reg.get(0, "shallow-1")
                    .and_then(|r| r.root_entity)
                    .expect("shallow"),
                reg.get(0, "prod-1")
                    .and_then(|r| r.root_entity)
                    .expect("prod"),
                reg.get(0, "brush-1")
                    .and_then(|r| r.root_entity)
                    .expect("brush"),
            )
        };
        let (ocean_mesh_0, ocean_mat_0) = {
            let rt = app
                .world()
                .entity(ocean_ent)
                .get::<WaterSurfaceRuntime>()
                .expect("ocean runtime");
            assert!(rt.upgraded, "ocean should upgrade to WaterExtendedMaterial");
            (
                rt.mesh_handle.id(),
                rt.water_mat_handle.as_ref().expect("ocean mat handle").id(),
            )
        };
        // Seed a non-zero live animation phase to prove in-place material edits preserve it.
        {
            let mat_handle = app
                .world()
                .entity(ocean_ent)
                .get::<WaterSurfaceRuntime>()
                .unwrap()
                .water_mat_handle
                .clone()
                .unwrap();
            app.world_mut()
                .resource_mut::<Assets<WaterExtendedMaterial>>()
                .get_mut(&mat_handle)
                .unwrap()
                .extension
                .uniforms
                .time_and_foam
                .x = 42.5;
        }
        let (sw_count_0, sw_vol_0) = {
            let sim = app
                .world()
                .entity(shallow_ent)
                .get::<ShallowWaterSimState>()
                .expect("shallow sim");
            assert!(sim.material_upgraded);
            assert!(sim.update_count > 0 && sim.total_water_volume() > 0.0);
            (sim.update_count, sim.total_water_volume())
        };

        let assert_all_entities_unchanged = |app: &App, phase: &str| {
            let reg = app.world().resource::<NodeVisualRegistry>();
            assert_eq!(
                reg.get(0, "sibling-cube").and_then(|r| r.root_entity),
                Some(cube_ent),
                "{phase}: cube respawned"
            );
            assert_eq!(
                reg.get(0, "ocean-1").and_then(|r| r.root_entity),
                Some(ocean_ent),
                "{phase}: ocean respawned"
            );
            assert_eq!(
                reg.get(0, "river-1").and_then(|r| r.root_entity),
                Some(river_ent),
                "{phase}: river respawned"
            );
            assert_eq!(
                reg.get(0, "shallow-1").and_then(|r| r.root_entity),
                Some(shallow_ent),
                "{phase}: shallow respawned"
            );
            assert_eq!(
                reg.get(0, "prod-1").and_then(|r| r.root_entity),
                Some(prod_ent),
                "{phase}: prod respawned"
            );
            assert_eq!(
                reg.get(0, "brush-1").and_then(|r| r.root_entity),
                Some(brush_ent),
                "{phase}: brush respawned"
            );
        };

        // 1. Water material slider/mode edit: ZERO despawn, SAME handles, preserved phase, mutated uniforms.
        cfg.waveshape = TwinWaterWaveshape::Fft;
        cfg.ocean_refract = "#114488";
        cfg.ocean_spec = 1.8;
        cfg.ocean_irr_frag = true;
        state.update_document(
            mk_doc(&cfg),
            FxHashMap::default(),
            FxHashMap::default(),
            FxHashMap::default(),
            FxHashMap::default(),
        );
        run_sync(&mut app, &state, &mut revisions);
        assert_all_entities_unchanged(&app, "ocean material edit");
        {
            let rt = app
                .world()
                .entity(ocean_ent)
                .get::<WaterSurfaceRuntime>()
                .unwrap();
            assert_eq!(rt.mesh_handle.id(), ocean_mesh_0);
            let mat_handle = rt.water_mat_handle.as_ref().unwrap();
            assert_eq!(
                mat_handle.id(),
                ocean_mat_0,
                "WaterExtendedMaterial handle must mutate in place"
            );
            let ext = app
                .world()
                .resource::<Assets<WaterExtendedMaterial>>()
                .get(mat_handle)
                .unwrap();
            assert_eq!(
                ext.extension.uniforms.surface_params.z, 1.0,
                "waveshape must switch to FFT"
            );
            assert!(
                (ext.extension.uniforms.optical_ext.x - 1.8).abs() < 1e-4,
                "specular intensity updated"
            );
            assert_eq!(
                ext.extension.uniforms.optical_ext.y, 1.0,
                "compute-irradiance-fragment updated"
            );
            assert!(
                (ext.extension.uniforms.time_and_foam.x - 42.5).abs() < 1e-4,
                "animation phase must be preserved"
            );
        }

        // 2. River geometry + widths + position edit: ZERO despawn, mesh mutated in place.
        let river_mesh_0 = app
            .world()
            .entity(river_ent)
            .get::<WaterSurfaceRuntime>()
            .unwrap()
            .mesh_handle
            .id();
        cfg.river_pts = vec![[-10.0, 0.0, 0.0], [0.0, 0.0, 8.0], [15.0, 0.0, 2.0]];
        cfg.river_widths = vec![6.0, 22.0, 10.0];
        cfg.river_pos = [2.0, 0.5, 22.0];
        state.update_document(
            mk_doc(&cfg),
            FxHashMap::default(),
            FxHashMap::default(),
            FxHashMap::default(),
            FxHashMap::default(),
        );
        run_sync(&mut app, &state, &mut revisions);
        assert_all_entities_unchanged(&app, "river geometry edit");
        {
            let rt = app
                .world()
                .entity(river_ent)
                .get::<WaterSurfaceRuntime>()
                .unwrap();
            assert_eq!(
                rt.mesh_handle.id(),
                river_mesh_0,
                "river mesh handle must mutate in place"
            );
            let tf = app.world().entity(river_ent).get::<Transform>().unwrap();
            assert!((tf.translation - Vec3::new(2.0, 0.5, 22.0)).length() < 1e-4);
        }

        // 3. ShallowWater pause + heatmap + material + producer move: ZERO despawn & preserves fluid volume!
        cfg.sw_running = false;
        cfg.sw_heatmap = true;
        cfg.sw_refract = "#22aabb";
        cfg.producer_pos = [3.0, 1.0, -2.0];
        state.update_document(
            mk_doc(&cfg),
            FxHashMap::default(),
            FxHashMap::default(),
            FxHashMap::default(),
            FxHashMap::default(),
        );
        run_sync(&mut app, &state, &mut revisions);
        assert_all_entities_unchanged(&app, "shallow water + producer edit");
        {
            let sim = app
                .world()
                .entity(shallow_ent)
                .get::<ShallowWaterSimState>()
                .unwrap();
            assert!(!sim.running);
            assert!(
                sim.update_count >= sw_count_0,
                "fluid step count must be preserved"
            );
            assert!(
                sim.total_water_volume() >= sw_vol_0 * 0.9,
                "fluid volume must be preserved"
            );
            let mat_handle = sim.water_mat_handle.as_ref().expect("shallow mat handle");
            let ext = app
                .world()
                .resource::<Assets<WaterExtendedMaterial>>()
                .get(mat_handle)
                .unwrap();
            assert!(
                (ext.extension.uniforms.sun_dir_and_heatmap.w - 1.5).abs() < 1e-4,
                "heatmap enabled in place"
            );
        }

        // 4. MaterialBrush stroke + non-water PBR material edit: ZERO despawn!
        cfg.brush_strokes.push(TwinBrushStroke {
            points: vec![[2.0, 0.0, 2.0], [8.0, 0.0, 6.0]],
            radius: 5.0,
            strength: 1.0,
        });
        cfg.brush_grass_hex = "#88cc33";
        state.update_document(
            mk_doc(&cfg),
            FxHashMap::default(),
            FxHashMap::default(),
            FxHashMap::default(),
            FxHashMap::default(),
        );
        run_sync(&mut app, &state, &mut revisions);
        assert_all_entities_unchanged(&app, "material brush stroke + PBR edit");
        {
            let br = app
                .world()
                .entity(brush_ent)
                .get::<MaterialBrushRuntime>()
                .unwrap();
            assert_eq!(br.strokes.len(), 2, "brush strokes updated in place");
        }

        // 5. Visibility toggle (`true -> false -> true`) on Ocean, ShallowWater, and MaterialBrush:
        // ZERO despawn and `Visibility::Hidden` must persist across `update_water_uniforms` ticks.
        cfg.ocean_visible = false;
        cfg.sw_visible = false;
        cfg.brush_visible = false;
        state.update_document(
            mk_doc(&cfg),
            FxHashMap::default(),
            FxHashMap::default(),
            FxHashMap::default(),
            FxHashMap::default(),
        );
        run_sync(&mut app, &state, &mut revisions);
        app.world_mut()
            .run_system_once(crate::materials::water::update_water_uniforms)
            .unwrap();
        assert_all_entities_unchanged(&app, "water visibility hide");
        assert_eq!(
            app.world().entity(ocean_ent).get::<Visibility>(),
            Some(&Visibility::Hidden)
        );
        assert_eq!(
            app.world().entity(shallow_ent).get::<Visibility>(),
            Some(&Visibility::Hidden)
        );
        assert_eq!(
            app.world().entity(brush_ent).get::<Visibility>(),
            Some(&Visibility::Hidden)
        );

        cfg.ocean_visible = true;
        cfg.sw_visible = true;
        cfg.brush_visible = true;
        state.update_document(
            mk_doc(&cfg),
            FxHashMap::default(),
            FxHashMap::default(),
            FxHashMap::default(),
            FxHashMap::default(),
        );
        run_sync(&mut app, &state, &mut revisions);
        app.world_mut()
            .run_system_once(crate::materials::water::update_water_uniforms)
            .unwrap();
        assert_all_entities_unchanged(&app, "water visibility show");
        assert_eq!(
            app.world().entity(ocean_ent).get::<Visibility>(),
            Some(&Visibility::Inherited)
        );
        assert_eq!(
            app.world().entity(shallow_ent).get::<Visibility>(),
            Some(&Visibility::Inherited)
        );
        assert_eq!(
            app.world().entity(brush_ent).get::<Visibility>(),
            Some(&Visibility::Inherited)
        );
    }

    #[derive(Resource)]
    struct LivePatchTestHarness(TwinSurfaceState, SyncedRevisions);

    fn make_live_test_box(id: &str, pos: [f32; 3], highlight_on_pick: bool) -> TwinSceneNode {
        TwinSceneNode {
            id: id.to_owned(),
            name: id.to_owned(),
            kind: TwinNodeKind::Primitive,
            visible: true,
            selectable: true,
            highlight_on_pick,
            position: pos,
            scale: [1.0, 1.0, 1.0],
            payload: Some(TwinNodePayload::Primitive {
                shape: digitaltwin_scene::TwinPrimitiveShape::Box,
                radius: 0.5,
                hemisphere_ratio: 1.0,
                width: 1.0,
                height: 1.0,
                depth: 1.0,
                subdivisions: 1,
                polygon_points: Vec::new(),
                use_independent_origin: false,
                follow_path_rotation: false,
                receive_decals: false,
                face_camera: digitaltwin_scene::TwinFaceCameraMode::None,
                skip_shallow_water: false,
                use_vertex_colors: false,
                alpha_index: 0,
                reflection_thickness: 10.0,
                vr_ground: false,
                heat_distortion: false,
                is_room: false,
                clipping_target_id: None,
            }),
            ..TwinSceneNode::default()
        }
    }

    fn build_live_patch_test_app(
        nodes: Vec<TwinSceneNode>,
        mode: digitaltwin_scene::RenderMode,
    ) -> App {
        use digitaltwin_scene::{
            BoardLayerStack, BoardSettings, CameraPose, CanvasDocument, SceneView,
            TwinSceneDocument, ZoomMode,
        };
        let mut app = App::new();
        app.init_resource::<Assets<Mesh>>();
        app.init_resource::<Assets<Image>>();
        app.init_resource::<Assets<StandardMaterial>>();
        app.init_resource::<Assets<LocalizedCloudMaterial>>();
        app.init_resource::<NodeVisualRegistry>();
        app.init_resource::<SceneRuntimeClock>();
        app.init_resource::<Light3dRuntimeState>();
        let doc = CanvasDocument {
            mode,
            active_board: BoardLayerStack {
                id: "live-patch-test".to_owned(),
                name: "live-patch-test".to_owned(),
                view: SceneView::Scene,
                settings: BoardSettings::default(),
                camera: CameraPose::default(),
                layers: Vec::new(),
                twin_scene_doc: Some(TwinSceneDocument {
                    nodes,
                    ..TwinSceneDocument::default()
                }),
            },
            foreboard: None,
            backboard: None,
            transition: None,
            active_role: digitaltwin_scene::ActiveRole::Board,
            selected_ids: Vec::new(),
            show_grid: false,
            show_rulers: false,
            zoom: ZoomMode::Fit,
            pan_offset: [0.0, 0.0],
        };
        let mut state = TwinSurfaceState::new(doc, FxHashMap::default(), FxHashMap::default(), 0.0);
        state.sync_viewport_size(800.0, 600.0);
        app.insert_resource(LivePatchTestHarness(state, SyncedRevisions::default()));
        app
    }

    fn run_live_patch_sync(app: &mut App) {
        use bevy::ecs::system::RunSystemOnce;
        app.world_mut()
            .run_system_once(
                |mut harness: ResMut<LivePatchTestHarness>,
                 mut commands: Commands,
                 mut meshes: ResMut<Assets<Mesh>>,
                 mut materials: ResMut<Assets<StandardMaterial>>,
                 mut clouds: ResMut<Assets<LocalizedCloudMaterial>>,
                 mut registry: ResMut<NodeVisualRegistry>,
                 clock: Res<SceneRuntimeClock>,
                 light3d: Res<Light3dRuntimeState>,
                 existing: Query<(Entity, &TwinSceneEntity)>| {
                    let LivePatchTestHarness(state, revisions) = &mut *harness;
                    let mut cam_xf = Transform::default();
                    let mut cam = Camera::default();
                    sync_slot_3d_with_context(Scene3dSyncContext {
                        slot: 0,
                        state,
                        window_logical_size: Vec2::new(800.0, 600.0),
                        window_phys_size: UVec2::new(800, 600),
                        scale_factor: 1.0,
                        clock: &clock,
                        light3d: &light3d,
                        weather_mods: SlotSurfaceModifiers::default(),
                        revisions,
                        commands: &mut commands,
                        meshes: &mut meshes,
                        materials: &mut materials,
                        local_cloud_materials: &mut clouds,
                        existing: &existing,
                        binary_hub: None,
                        visual_registry: Some(&mut registry),
                        fx_diagnostics: None,
                        cam_transform: &mut cam_xf,
                        cam_component: &mut cam,
                    });
                },
            )
            .expect("run live patch sync");
        app.update();
    }

    #[test]
    fn patch_3d_nodes_updates_transforms_and_visibility_in_place_without_respawn_and_handles_revert()
     {
        use crate::surface::{
            NODE_PATCH_OPACITY, NODE_PATCH_POSITION, NODE_PATCH_ROTATION_DEG, NODE_PATCH_SCALE,
            NODE_PATCH_VISIBLE, NodeLivePatch,
        };

        let initial_nodes = vec![
            make_live_test_box("b0", [0.0, 0.0, 0.0], false),
            make_live_test_box("b1", [4.0, 0.0, 0.0], false),
            make_live_test_box("b2", [8.0, 0.0, 0.0], false),
        ];
        let mut app =
            build_live_patch_test_app(initial_nodes, digitaltwin_scene::RenderMode::Editor);
        let initial_doc = app.world().resource::<LivePatchTestHarness>().0.doc.clone();
        run_live_patch_sync(&mut app);

        let (rev0, e0, e1, e2) = {
            let reg = app.world().resource::<NodeVisualRegistry>();
            let h = app.world().resource::<LivePatchTestHarness>();
            (
                h.0.scene_revision,
                reg.get(0, "b0").and_then(|r| r.root_entity).expect("e0"),
                reg.get(0, "b1").and_then(|r| r.root_entity).expect("e1"),
                reg.get(0, "b2").and_then(|r| r.root_entity).expect("e2"),
            )
        };

        // 1. In-place transform + visibility patch: no revision bump, no entity respawn.
        let patched = app
            .world_mut()
            .resource_mut::<LivePatchTestHarness>()
            .0
            .patch_3d_nodes(
                "",
                &[NodeLivePatch {
                    node_id: "b0".to_owned(),
                    flags: NODE_PATCH_POSITION
                        | NODE_PATCH_ROTATION_DEG
                        | NODE_PATCH_SCALE
                        | NODE_PATCH_VISIBLE,
                    position: [10.0, 2.0, -3.0],
                    rotation_deg: [0.0, 45.0, 0.0],
                    scale: [2.0, 3.0, 4.0],
                    visible: false,
                    opacity: 1.0,
                }],
            )
            .expect("patch b0");
        assert_eq!(patched, 1);
        assert_eq!(
            app.world()
                .resource::<LivePatchTestHarness>()
                .0
                .scene_revision,
            rev0
        );
        run_live_patch_sync(&mut app);

        {
            let reg = app.world().resource::<NodeVisualRegistry>();
            assert_eq!(reg.get(0, "b0").and_then(|r| r.root_entity), Some(e0));
            assert_eq!(reg.get(0, "b1").and_then(|r| r.root_entity), Some(e1));
            assert_eq!(reg.get(0, "b2").and_then(|r| r.root_entity), Some(e2));
            let tf0 = app.world().entity(e0).get::<Transform>().expect("tf0");
            assert!((tf0.translation - Vec3::new(10.0, 2.0, -3.0)).length() < 1e-4);
            assert!((tf0.scale - Vec3::new(2.0, 3.0, 4.0)).length() < 1e-4);
            let expected_rot = Quat::from_euler(EulerRot::YXZ, 45.0_f32.to_radians(), 0.0, 0.0);
            assert!(tf0.rotation.dot(expected_rot).abs() > 0.9999);
            assert_eq!(
                app.world().entity(e0).get::<Visibility>(),
                Some(&Visibility::Hidden)
            );
        }

        // 2. Reject NaN / Inf values silently.
        let bad_count = app
            .world_mut()
            .resource_mut::<LivePatchTestHarness>()
            .0
            .patch_3d_nodes(
                "",
                &[NodeLivePatch {
                    node_id: "b1".to_owned(),
                    flags: NODE_PATCH_POSITION | NODE_PATCH_ROTATION_DEG,
                    position: [f32::NAN, 0.0, 0.0],
                    rotation_deg: [0.0, f32::INFINITY, 0.0],
                    scale: [1.0, 1.0, 1.0],
                    visible: true,
                    opacity: 1.0,
                }],
            )
            .expect("bad patch");
        assert_eq!(bad_count, 0);

        // 3. Opacity change bumps `scene_revision` so material alpha updates.
        let op_count = app
            .world_mut()
            .resource_mut::<LivePatchTestHarness>()
            .0
            .patch_3d_nodes(
                "",
                &[NodeLivePatch {
                    node_id: "b2".to_owned(),
                    flags: NODE_PATCH_OPACITY,
                    position: [0.0; 3],
                    rotation_deg: [0.0; 3],
                    scale: [1.0; 3],
                    visible: true,
                    opacity: 0.45,
                }],
            )
            .expect("opacity patch");
        assert_eq!(op_count, 1);
        assert_ne!(
            app.world()
                .resource::<LivePatchTestHarness>()
                .0
                .scene_revision,
            rev0
        );
        run_live_patch_sync(&mut app);

        // 4. Subsequent `update_document` reverting BOTH position and visibility restores both.
        app.world_mut()
            .resource_mut::<LivePatchTestHarness>()
            .0
            .update_document(
                initial_doc,
                FxHashMap::default(),
                FxHashMap::default(),
                FxHashMap::default(),
                FxHashMap::default(),
            );
        run_live_patch_sync(&mut app);
        let reverted_e0 = app
            .world()
            .resource::<NodeVisualRegistry>()
            .get(0, "b0")
            .and_then(|r| r.root_entity)
            .expect("reverted b0");
        let rev_tf = app
            .world()
            .entity(reverted_e0)
            .get::<Transform>()
            .expect("rev tf");
        assert!(
            rev_tf.translation.length() < 1e-4,
            "reverted pos = {:?}",
            rev_tf.translation
        );
        assert!(
            (rev_tf.scale - Vec3::ONE).length() < 1e-4,
            "reverted scale = {:?}",
            rev_tf.scale
        );
        assert_eq!(
            app.world().entity(reverted_e0).get::<Visibility>(),
            Some(&Visibility::Inherited)
        );
    }

    #[test]
    fn static_batch_targeted_split_on_live_patch_and_runtime_highlight() {
        use crate::models::static_batch::StaticBatchChunk;
        use crate::surface::{NODE_PATCH_POSITION, NODE_PATCH_VISIBLE, NodeLivePatch};

        let nodes: Vec<TwinSceneNode> = (0..200)
            .map(|i| {
                make_live_test_box(
                    &format!("box_{i:03}"),
                    [(i as f32) * 3.0, 0.0, 0.0],
                    i == 150,
                )
            })
            .collect();
        let mut app = build_live_patch_test_app(nodes, digitaltwin_scene::RenderMode::Published);
        run_live_patch_sync(&mut app);

        let chunks: Vec<(Entity, u64)> = app
            .world_mut()
            .query::<(Entity, &StaticBatchChunk)>()
            .iter(app.world())
            .map(|(e, c)| (e, c.chunk_id))
            .collect();
        assert_eq!(chunks.len(), 2, "200 boxes must form 2 chunks");

        let box5_chunk_ent = app
            .world()
            .resource::<NodeVisualRegistry>()
            .get(0, "box_005")
            .and_then(|r| r.static_batch_chunk)
            .expect("box_005 chunk");
        let untouched_chunk_ent = chunks
            .iter()
            .find(|(e, _)| *e != box5_chunk_ent)
            .map(|(e, _)| *e)
            .expect("second chunk");
        let other_member = (0..200)
            .map(|i| format!("box_{i:03}"))
            .find(|id| {
                let reg = app.world().resource::<NodeVisualRegistry>();
                reg.get(0, id).and_then(|r| r.static_batch_chunk) == Some(untouched_chunk_ent)
                    && id == "box_150"
            })
            .or_else(|| {
                (0..200).map(|i| format!("box_{i:03}")).find(|id| {
                    app.world()
                        .resource::<NodeVisualRegistry>()
                        .get(0, id)
                        .and_then(|r| r.static_batch_chunk)
                        == Some(untouched_chunk_ent)
                })
            })
            .expect("member in second chunk");

        // 1. Live patch `box_005` splits ONLY its own chunk; the other chunk Entity stays intact.
        app.world_mut()
            .resource_mut::<LivePatchTestHarness>()
            .0
            .patch_3d_nodes(
                "",
                &[NodeLivePatch {
                    node_id: "box_005".to_owned(),
                    flags: NODE_PATCH_POSITION,
                    position: [5.0, 10.0, 0.0],
                    rotation_deg: [0.0; 3],
                    scale: [1.0; 3],
                    visible: true,
                    opacity: 1.0,
                }],
            )
            .expect("patch box_005 first move");
        run_live_patch_sync(&mut app);

        assert!(
            app.world().entities().contains(untouched_chunk_ent),
            "untouched chunk must stay alive"
        );
        let promoted_ent = {
            let reg = app.world().resource::<NodeVisualRegistry>();
            assert!(!reg.is_static_batched(0, "box_005"));
            let rec = reg.get(0, "box_005").expect("box_005 record");
            let b = rec.world_bounds.expect("box_005 bounds");
            assert!((Vec3::from_array(b.center) - Vec3::new(5.0, 10.0, 0.0)).length() < 1e-3);
            rec.root_entity.expect("promoted standalone entity")
        };
        assert!(
            (app.world()
                .entity(promoted_ent)
                .get::<Transform>()
                .expect("tf")
                .translation
                - Vec3::new(5.0, 10.0, 0.0))
            .length()
                < 1e-4
        );

        // 2. Second live patch on promoted `box_005` moves it in-place without double-shifting bounds.
        app.world_mut()
            .resource_mut::<LivePatchTestHarness>()
            .0
            .patch_3d_nodes(
                "",
                &[NodeLivePatch {
                    node_id: "box_005".to_owned(),
                    flags: NODE_PATCH_POSITION,
                    position: [15.0, 20.0, 0.0],
                    rotation_deg: [0.0; 3],
                    scale: [1.0; 3],
                    visible: true,
                    opacity: 1.0,
                }],
            )
            .expect("patch box_005 second move");
        run_live_patch_sync(&mut app);
        {
            let reg = app.world().resource::<NodeVisualRegistry>();
            assert_eq!(
                reg.get(0, "box_005").and_then(|r| r.root_entity),
                Some(promoted_ent)
            );
            let b = reg
                .get(0, "box_005")
                .and_then(|r| r.world_bounds)
                .expect("bounds");
            assert!((Vec3::from_array(b.center) - Vec3::new(15.0, 20.0, 0.0)).length() < 1e-3);
        }

        // 3. `visible: false -> true` round-trip via live patches works cleanly on promoted node.
        for vis in [false, true] {
            app.world_mut()
                .resource_mut::<LivePatchTestHarness>()
                .0
                .patch_3d_nodes(
                    "",
                    &[NodeLivePatch {
                        node_id: "box_005".to_owned(),
                        flags: NODE_PATCH_VISIBLE,
                        position: [0.0; 3],
                        rotation_deg: [0.0; 3],
                        scale: [1.0; 3],
                        visible: vis,
                        opacity: 1.0,
                    }],
                )
                .expect("toggle vis");
            run_live_patch_sync(&mut app);
            assert_eq!(
                app.world().entity(promoted_ent).get::<Visibility>(),
                Some(if vis {
                    &Visibility::Inherited
                } else {
                    &Visibility::Hidden
                })
            );
        }

        // 4. Selecting a runtime-highlightable batched node splits it out cleanly with active highlight rim.
        let hl_target = if app
            .world()
            .resource::<NodeVisualRegistry>()
            .is_static_batched(0, "box_150")
        {
            "box_150".to_owned()
        } else {
            // Ensure highlight-on-pick on `other_member` if chunk ordering differed.
            other_member
        };
        app.world_mut()
            .resource_mut::<LivePatchTestHarness>()
            .0
            .set_selected_3d_nodes("", std::slice::from_ref(&hl_target));
        run_live_patch_sync(&mut app);
        let reg = app.world().resource::<NodeVisualRegistry>();
        assert!(!reg.is_static_batched(0, &hl_target));
        assert!(reg.get(0, &hl_target).and_then(|r| r.root_entity).is_some());
        let (rim, _) = reg
            .resolve_live_highlight(0, &hl_target)
            .expect("active highlight");
        assert!(rim > 0.0, "expected active highlight rim > 0, got {rim}");
    }

    #[test]
    fn sync_slot_3d_inplace_vegetation_brush_paint_erase_and_params_avoid_despawn() {
        use crate::materials::vegetation::{VegetationBrushRuntime, VegetationInstanceRuntime};
        use crate::shading::SlotViewportShading;
        use bevy::ecs::system::RunSystemOnce;
        use digitaltwin_scene::{
            BoardLayerStack, BoardSettings, CameraPose, CanvasDocument, SceneView, TwinNodeKind,
            TwinNodePayload, TwinPrimitiveShape, TwinPropValue, TwinSceneDocument, TwinSceneNode,
            TwinVegetationInstance, ZoomMode,
        };

        let mut app = App::new();
        app.init_resource::<Assets<Mesh>>();
        app.init_resource::<Assets<Image>>();
        app.init_resource::<Assets<StandardMaterial>>();
        app.init_resource::<Assets<LocalizedCloudMaterial>>();
        app.init_resource::<NodeVisualRegistry>();
        app.init_resource::<SceneRuntimeClock>();
        app.init_resource::<Light3dRuntimeState>();
        app.init_resource::<SlotViewportShading>();

        let mk_doc = |instances: Vec<[f32; 3]>,
                      brush_radius: f32,
                      lod_distance: f32,
                      wind_speed: f64,
                      diff_enabled: bool,
                      warm_strength: f64| {
            let mut veg_props = std::collections::BTreeMap::new();
            veg_props.insert(
                "kitPieceType".into(),
                TwinPropValue::Str("tree-manager".into()),
            );
            veg_props.insert(
                "brush-radius".into(),
                TwinPropValue::Float(brush_radius as f64),
            );
            veg_props.insert("paint-density".into(), TwinPropValue::Float(40.0));
            veg_props.insert("tree-wind-speed".into(), TwinPropValue::Float(wind_speed));
            veg_props.insert(
                "tree-differentiation".into(),
                TwinPropValue::Bool(diff_enabled),
            );
            veg_props.insert("warm-strength".into(), TwinPropValue::Float(warm_strength));

            let doc = TwinSceneDocument {
                nodes: vec![
                    TwinSceneNode {
                        id: "sibling-box".into(),
                        name: "正方体".into(),
                        kind: TwinNodeKind::Primitive,
                        visible: true,
                        payload: Some(TwinNodePayload::Primitive {
                            shape: TwinPrimitiveShape::Box,
                            width: 2.0,
                            height: 2.0,
                            depth: 2.0,
                            radius: 1.0,
                            subdivisions: 1,
                            hemisphere_ratio: 1.0,
                            polygon_points: Vec::new(),
                            use_independent_origin: false,
                            follow_path_rotation: false,
                            receive_decals: false,
                            face_camera: digitaltwin_scene::TwinFaceCameraMode::None,
                            skip_shallow_water: false,
                            use_vertex_colors: false,
                            alpha_index: 0,
                            reflection_thickness: 10.0,
                            vr_ground: false,
                            heat_distortion: false,
                            is_room: false,
                            clipping_target_id: None,
                        }),
                        ..TwinSceneNode::default()
                    },
                    TwinSceneNode {
                        id: "veg-group".into(),
                        name: "植被".into(),
                        kind: TwinNodeKind::TransformGroup,
                        visible: true,
                        children: vec!["veg-pine".into()],
                        ..TwinSceneNode::default()
                    },
                    TwinSceneNode {
                        id: "veg-pine".into(),
                        name: "鸟瞰松".into(),
                        parent_id: Some("veg-group".into()),
                        kind: TwinNodeKind::VegetationBrush,
                        visible: true,
                        payload: Some(TwinNodePayload::VegetationBrush {
                            brush_radius,
                            density: 40.0,
                            size_min: 0.8,
                            size_max: 1.2,
                            rot_min_deg: 0.0,
                            rot_max_deg: 360.0,
                            lod_distance,
                            cull_distance: 5000.0,
                            instances: instances
                                .into_iter()
                                .map(|pos| TwinVegetationInstance {
                                    position: pos,
                                    rotation_y_deg: 15.0,
                                    scale: 1.0,
                                    model_url: String::new(),
                                })
                                .collect(),
                        }),
                        extra_props: veg_props,
                        ..TwinSceneNode::default()
                    },
                ],
                ..Default::default()
            };
            CanvasDocument {
                mode: RenderMode::Editor,
                active_board: BoardLayerStack {
                    id: "board-3d".into(),
                    name: "3D".into(),
                    view: SceneView::Scene,
                    camera: CameraPose {
                        position: [12.0, 10.0, 14.0],
                        target: [0.0, 0.0, 0.0],
                    },
                    settings: BoardSettings::default(),
                    layers: Vec::new(),
                    twin_scene_doc: Some(doc),
                },
                foreboard: None,
                backboard: None,
                transition: None,
                active_role: digitaltwin_scene::ActiveRole::Board,
                selected_ids: Vec::new(),
                show_grid: false,
                show_rulers: false,
                zoom: ZoomMode::Fit,
                pan_offset: [0.0, 0.0],
            }
        };

        let mut state = TwinSurfaceState::new(
            mk_doc(
                vec![[0.0, 0.0, 0.0], [4.0, 0.0, 2.0]],
                10.0,
                30.0,
                1.0,
                true,
                0.18,
            ),
            FxHashMap::default(),
            FxHashMap::default(),
            0.0,
        );
        let mut revisions = SyncedRevisions::default();

        let run_sync = |app: &mut App, st: &TwinSurfaceState, revs: &mut SyncedRevisions| {
            let st_ptr = st as *const TwinSurfaceState as usize;
            let revs_ptr = revs as *mut SyncedRevisions as usize;
            app.world_mut()
                .run_system_once(
                    move |mut commands: Commands,
                          mut meshes: ResMut<Assets<Mesh>>,
                          mut materials: ResMut<Assets<StandardMaterial>>,
                          mut clouds: ResMut<Assets<LocalizedCloudMaterial>>,
                          mut registry: ResMut<NodeVisualRegistry>,
                          clock: Res<SceneRuntimeClock>,
                          light3d: Res<Light3dRuntimeState>,
                          existing: Query<(Entity, &TwinSceneEntity)>| {
                        // SAFETY: synchronous single-threaded unit-test closure.
                        let st_ref = unsafe { &*(st_ptr as *const TwinSurfaceState) };
                        // SAFETY: synchronous single-threaded unit-test closure.
                        let revs_mut = unsafe { &mut *(revs_ptr as *mut SyncedRevisions) };
                        let mut cam_xf = Transform::default();
                        let mut cam = Camera::default();
                        sync_slot_3d_with_context(Scene3dSyncContext {
                            slot: 0,
                            state: st_ref,
                            window_logical_size: Vec2::new(800.0, 600.0),
                            window_phys_size: UVec2::new(800, 600),
                            scale_factor: 1.0,
                            clock: &clock,
                            light3d: &light3d,
                            weather_mods: SlotSurfaceModifiers::default(),
                            revisions: revs_mut,
                            commands: &mut commands,
                            meshes: &mut meshes,
                            materials: &mut materials,
                            local_cloud_materials: &mut clouds,
                            existing: &existing,
                            binary_hub: None,
                            visual_registry: Some(&mut registry),
                            fx_diagnostics: None,
                            cam_transform: &mut cam_xf,
                            cam_component: &mut cam,
                        });
                    },
                )
                .expect("run sync");
            app.update();
        };

        // 0. Initial spawn with 2 trees.
        run_sync(&mut app, &state, &mut revisions);
        let (box_ent_0, brush_ent_0, tree_0, tree_1) = {
            let reg = app.world().resource::<NodeVisualRegistry>();
            let box_e = reg
                .get(0, "sibling-box")
                .and_then(|r| r.root_entity)
                .expect("sibling-box");
            let brush_e = reg
                .get(0, "veg-pine")
                .and_then(|r| r.root_entity)
                .expect("veg-pine");
            let rt = app
                .world()
                .get::<VegetationBrushRuntime>(brush_e)
                .expect("VegetationBrushRuntime");
            assert_eq!(rt.child_entities.len(), 2);
            (box_e, brush_e, rt.child_entities[0], rt.child_entities[1])
        };

        // 1. Changing editor-only brush UI slider (brush_radius) triggers zero despawn AND no-op hash.
        state.update_document(
            mk_doc(
                vec![[0.0, 0.0, 0.0], [4.0, 0.0, 2.0]],
                25.0,
                30.0,
                1.0,
                true,
                0.18,
            ),
            FxHashMap::default(),
            FxHashMap::default(),
            FxHashMap::default(),
            FxHashMap::default(),
        );
        run_sync(&mut app, &state, &mut revisions);
        assert_eq!(
            app.world()
                .resource::<NodeVisualRegistry>()
                .get(0, "sibling-box")
                .and_then(|r| r.root_entity),
            Some(box_ent_0)
        );
        assert_eq!(
            app.world()
                .get::<VegetationBrushRuntime>(brush_ent_0)
                .expect("rt")
                .child_entities,
            vec![tree_0, tree_1]
        );

        // 2. Painting a 3rd tree updates in-place: sibling box, brush root, and first 2 trees keep exact Entity IDs!
        state.update_document(
            mk_doc(
                vec![[0.0, 0.0, 0.0], [4.0, 0.0, 2.0], [8.0, 0.0, -3.0]],
                25.0,
                30.0,
                1.0,
                true,
                0.18,
            ),
            FxHashMap::default(),
            FxHashMap::default(),
            FxHashMap::default(),
            FxHashMap::default(),
        );
        run_sync(&mut app, &state, &mut revisions);
        {
            let reg = app.world().resource::<NodeVisualRegistry>();
            assert_eq!(
                reg.get(0, "sibling-box").and_then(|r| r.root_entity),
                Some(box_ent_0)
            );
            assert_eq!(
                reg.get(0, "veg-pine").and_then(|r| r.root_entity),
                Some(brush_ent_0)
            );
            let rt = app
                .world()
                .get::<VegetationBrushRuntime>(brush_ent_0)
                .expect("rt");
            assert_eq!(rt.child_entities.len(), 3);
            assert_eq!(rt.child_entities[0], tree_0);
            assert_eq!(rt.child_entities[1], tree_1);
            assert_eq!(reg.get(0, "veg-pine").expect("rec").child_entities.len(), 3);
        }

        // 3. Tweaking LOD, wind speed, and differentiation warm_strength (up to 2.8) updates in-place!
        state.update_document(
            mk_doc(
                vec![[0.0, 0.0, 0.0], [4.0, 0.0, 2.0], [8.0, 0.0, -3.0]],
                25.0,
                80.0,
                6.5,
                true,
                2.8,
            ),
            FxHashMap::default(),
            FxHashMap::default(),
            FxHashMap::default(),
            FxHashMap::default(),
        );
        run_sync(&mut app, &state, &mut revisions);
        {
            let rt = app
                .world()
                .get::<VegetationBrushRuntime>(brush_ent_0)
                .expect("rt");
            assert_eq!(rt.child_entities.len(), 3);
            assert_eq!(rt.child_entities[0], tree_0);
            assert_eq!(rt.child_entities[1], tree_1);
            assert!((rt.lod_distance - 80.0).abs() < 1e-4);
            assert!((rt.wind_speed - 6.5).abs() < 1e-4);
            let inst0 = app
                .world()
                .get::<VegetationInstanceRuntime>(tree_0)
                .expect("inst0");
            assert!((inst0.lod_distance - 80.0).abs() < 1e-4);
        }

        // 4. Erasing back down to 1 tree keeps tree_0 alive and despawns removed trees cleanly.
        state.update_document(
            mk_doc(vec![[0.0, 0.0, 0.0]], 25.0, 80.0, 6.5, true, 2.8),
            FxHashMap::default(),
            FxHashMap::default(),
            FxHashMap::default(),
            FxHashMap::default(),
        );
        run_sync(&mut app, &state, &mut revisions);
        {
            let reg = app.world().resource::<NodeVisualRegistry>();
            assert_eq!(
                reg.get(0, "sibling-box").and_then(|r| r.root_entity),
                Some(box_ent_0)
            );
            let rt = app
                .world()
                .get::<VegetationBrushRuntime>(brush_ent_0)
                .expect("rt");
            assert_eq!(rt.child_entities, vec![tree_0]);
            assert!(app.world().get_entity(tree_1).is_err());
        }
    }

    #[test]
    fn runtime_select_and_highlight_actions_drive_live_highlight_in_preview_and_publish() {
        let mut node = TwinSceneNode {
            id: "node-action-mesh".to_owned(),
            name: "动作验证网格".to_owned(),
            kind: TwinNodeKind::Primitive,
            visible: true,
            selectable: true,
            highlight_on_pick: true,
            highlight_color: Some("#f59e0b".to_owned()),
            ..TwinSceneNode::default()
        };
        node.extra_props
            .insert("highlighted".to_owned(), TwinPropValue::Bool(true));

        let doc = TwinSceneDocument {
            nodes: vec![node],
            ..TwinSceneDocument::default()
        };

        // Editor mode ignores runtime action selection so editor gizmo/selection owns highlight.
        assert!(super::merge_runtime_action_selection(Vec::new(), Some(&doc), true).is_empty());

        // Preview/Publish mode merges runtime highlighted/selected nodes into live selection.
        let merged = super::merge_runtime_action_selection(Vec::new(), Some(&doc), false);
        assert_eq!(merged, vec!["node-action-mesh".to_owned()]);

        // Unselected / unhighlighted node clears cleanly.
        let mut cleared_doc = doc.clone();
        cleared_doc.nodes[0]
            .extra_props
            .insert("highlighted".to_owned(), TwinPropValue::Bool(false));
        cleared_doc.nodes[0]
            .extra_props
            .insert("selected".to_owned(), TwinPropValue::Bool(false));
        assert!(
            super::merge_runtime_action_selection(Vec::new(), Some(&cleared_doc), false).is_empty()
        );
    }

    #[test]
    fn in_place_scene3d_sync_keeps_building_and_light_entities_alive_across_light_ao_and_camera_meta_edits()
     {
        use crate::postfx::{Light3dRuntimeState, SceneRuntimeClock};
        use digitaltwin_scene::{
            BoardLayerStack, BoardSettings, CameraPose, CanvasDocument, SceneView,
            TwinAoRegionConfig, TwinDayNightMode, TwinDayNightSettings, TwinMaterialDef,
            TwinMaterialKind, TwinNodeKind, TwinNodePayload, TwinPrimitiveShape, TwinPropValue,
            TwinSceneDocument, TwinSceneNode, ZoomMode,
        };

        let mut app = App::new();
        app.init_resource::<Assets<Mesh>>();
        app.init_resource::<Assets<Image>>();
        app.init_resource::<Assets<StandardMaterial>>();
        app.init_resource::<Assets<LocalizedCloudMaterial>>();
        app.init_resource::<NodeVisualRegistry>();
        app.init_resource::<SceneRuntimeClock>();
        app.init_resource::<Light3dRuntimeState>();
        app.init_resource::<crate::SlotViewportShading>();

        // Force night clock so night-only SpotLight & PointLight emit actively
        {
            let mut clock = app.world_mut().resource_mut::<SceneRuntimeClock>();
            let dn = TwinDayNightSettings {
                mode: TwinDayNightMode::Manual,
                hour: 0.0,
                ..TwinDayNightSettings::default()
            };
            let _ = clock.update_slot(0, &dn, 0.016, 0.0);
        }

        let mk_doc = |cam_model_x: f32,
                      spot_intensity: f32,
                      tyndall: f64,
                      gizmo_scale: f64,
                      ao_intensity: f32,
                      ao_size: f32| {
            let mut doc = TwinSceneDocument::default();
            doc.scene_settings.day_night.mode = TwinDayNightMode::Manual;
            doc.scene_settings.day_night.hour = 0.0;
            doc.materials.push(TwinMaterialDef {
                id: "mat-ao-1".into(),
                name: "AO区域材质".into(),
                kind: TwinMaterialKind::AoRegion,
                ao_region: Some(TwinAoRegionConfig {
                    center: [0.0, 0.0, 0.0],
                    size: [ao_size, ao_size, ao_size],
                    intensity: ao_intensity,
                    radius: 2.0,
                }),
                ..TwinMaterialDef::default()
            });
            doc.nodes = vec![
                TwinSceneNode {
                    id: "building-1".into(),
                    name: "大楼".into(),
                    kind: TwinNodeKind::Primitive,
                    visible: true,
                    payload: Some(TwinNodePayload::Primitive {
                        shape: TwinPrimitiveShape::Box,
                        width: 6.0,
                        height: 12.0,
                        depth: 6.0,
                        radius: 1.0,
                        subdivisions: 1,
                        hemisphere_ratio: 1.0,
                        polygon_points: Vec::new(),
                        use_independent_origin: false,
                        follow_path_rotation: false,
                        receive_decals: false,
                        face_camera: digitaltwin_scene::TwinFaceCameraMode::None,
                        skip_shallow_water: false,
                        use_vertex_colors: false,
                        alpha_index: 0,
                        reflection_thickness: 10.0,
                        vr_ground: false,
                        heat_distortion: false,
                        is_room: false,
                        clipping_target_id: None,
                    }),
                    ..TwinSceneNode::default()
                },
                TwinSceneNode {
                    id: "__cam_meta_cam-tp".into(),
                    kind: TwinNodeKind::TransformGroup,
                    visible: false,
                    extra_props: std::collections::BTreeMap::from([(
                        "modelPosition".to_owned(),
                        TwinPropValue::Vec3([cam_model_x, 0.0, 0.0]),
                    )]),
                    ..TwinSceneNode::default()
                },
                TwinSceneNode {
                    id: "group-lights".into(),
                    name: "灯光".into(),
                    kind: TwinNodeKind::TransformGroup,
                    visible: true,
                    children: vec!["spot-1".into(), "point-1".into()],
                    extra_props: std::collections::BTreeMap::from([
                        ("folderRole".to_owned(), TwinPropValue::Str("lights".into())),
                        (
                            "kitPieceType".to_owned(),
                            TwinPropValue::Str("volumetric-layer".into()),
                        ),
                        ("enable".to_owned(), TwinPropValue::Bool(true)),
                        (
                            "light-gizmo-scaling".to_owned(),
                            TwinPropValue::Float(gizmo_scale),
                        ),
                    ]),
                    ..TwinSceneNode::default()
                },
                TwinSceneNode {
                    id: "spot-1".into(),
                    name: "聚光灯".into(),
                    parent_id: Some("group-lights".into()),
                    kind: TwinNodeKind::SpotLight,
                    visible: true,
                    position: [0.0, 8.0, 0.0],
                    payload: Some(TwinNodePayload::SpotLight {
                        enabled: true,
                        night_only: true,
                        intensity: spot_intensity,
                        volumetric_god_ray: tyndall > 0.0,
                        shadow_strength: 1.0,
                        color: "#ffffff".into(),
                        range_m: 12.0,
                        light_radius: 1.0,
                        cone_radius: 5.0,
                        direction: [0.0, -1.0, 0.0],
                    }),
                    extra_props: std::collections::BTreeMap::from([(
                        "tyndallIntensity".to_owned(),
                        TwinPropValue::Float(tyndall),
                    )]),
                    ..TwinSceneNode::default()
                },
                TwinSceneNode {
                    id: "point-1".into(),
                    name: "点光源".into(),
                    parent_id: Some("group-lights".into()),
                    kind: TwinNodeKind::PointLight,
                    visible: true,
                    position: [4.0, 0.0, 0.0],
                    payload: Some(TwinNodePayload::PointLight {
                        enabled: true,
                        night_only: true,
                        intensity: 1.0,
                        volumetric_god_ray: false,
                        shadow_strength: 1.0,
                        color: "#ffe4a8".into(),
                        range_m: 10.0,
                    }),
                    ..TwinSceneNode::default()
                },
                TwinSceneNode {
                    id: "group-functional-areas".into(),
                    name: "功能区域".into(),
                    kind: TwinNodeKind::TransformGroup,
                    visible: true,
                    children: vec!["ao-1".into()],
                    extra_props: std::collections::BTreeMap::from([(
                        "folderRole".to_owned(),
                        TwinPropValue::Str("functionalAreas".into()),
                    )]),
                    ..TwinSceneNode::default()
                },
                TwinSceneNode {
                    id: "ao-1".into(),
                    name: "AO区域".into(),
                    parent_id: Some("group-functional-areas".into()),
                    kind: TwinNodeKind::TransformGroup,
                    material_id: Some("mat-ao-1".into()),
                    visible: true,
                    extra_props: std::collections::BTreeMap::from([
                        (
                            "kitPieceType".to_owned(),
                            TwinPropValue::Str("ao-region".into()),
                        ),
                        (
                            "size".to_owned(),
                            TwinPropValue::Vec3([ao_size, ao_size, ao_size]),
                        ),
                        (
                            "intensity".to_owned(),
                            TwinPropValue::Float(f64::from(ao_intensity)),
                        ),
                    ]),
                    ..TwinSceneNode::default()
                },
            ];
            CanvasDocument {
                mode: RenderMode::Editor,
                active_board: BoardLayerStack {
                    id: "board-3d".into(),
                    name: "3D".into(),
                    view: SceneView::Scene,
                    camera: CameraPose::default(),
                    settings: BoardSettings::default(),
                    layers: Vec::new(),
                    twin_scene_doc: Some(doc),
                },
                foreboard: None,
                backboard: None,
                transition: None,
                active_role: digitaltwin_scene::ActiveRole::Board,
                selected_ids: Vec::new(),
                show_grid: false,
                show_rulers: false,
                zoom: ZoomMode::Fit,
                pan_offset: [0.0, 0.0],
            }
        };

        let mut state = TwinSurfaceState::new(
            mk_doc(0.0, 1.0, 0.0, 1.0, 1.0, 100.0),
            FxHashMap::default(),
            FxHashMap::default(),
            0.0,
        );
        let mut revisions = SyncedRevisions::default();
        let run_sync = |app: &mut App, st: &TwinSurfaceState, revs: &mut SyncedRevisions| {
            let st_ptr = st as *const TwinSurfaceState as usize;
            let revs_ptr = revs as *mut SyncedRevisions as usize;
            app.world_mut()
                .run_system_once(
                    move |mut commands: Commands,
                          mut meshes: ResMut<Assets<Mesh>>,
                          mut materials: ResMut<Assets<StandardMaterial>>,
                          mut clouds: ResMut<Assets<LocalizedCloudMaterial>>,
                          mut registry: ResMut<NodeVisualRegistry>,
                          clock: Res<SceneRuntimeClock>,
                          light3d: Res<Light3dRuntimeState>,
                          existing: Query<(Entity, &TwinSceneEntity)>| {
                        // SAFETY: `st_ptr` points to the stack-local `TwinSurfaceState` borrowed
                        // immutably for the entire synchronous `run_system_once` invocation.
                        let st_ref = unsafe { &*(st_ptr as *const TwinSurfaceState) };
                        // SAFETY: `revs_ptr` points to the stack-local `SyncedRevisions` accessed
                        // exclusively by this single synchronous `run_system_once` invocation.
                        let revs_mut = unsafe { &mut *(revs_ptr as *mut SyncedRevisions) };
                        let mut cam_xf = Transform::default();
                        let mut cam = Camera::default();
                        sync_slot_3d_with_context(Scene3dSyncContext {
                            slot: 0,
                            state: st_ref,
                            window_logical_size: Vec2::new(800.0, 600.0),
                            window_phys_size: UVec2::new(800, 600),
                            scale_factor: 1.0,
                            clock: &clock,
                            light3d: &light3d,
                            weather_mods: SlotSurfaceModifiers::default(),
                            revisions: revs_mut,
                            commands: &mut commands,
                            meshes: &mut meshes,
                            materials: &mut materials,
                            local_cloud_materials: &mut clouds,
                            existing: &existing,
                            binary_hub: None,
                            visual_registry: Some(&mut registry),
                            fx_diagnostics: None,
                            cam_transform: &mut cam_xf,
                            cam_component: &mut cam,
                        });
                    },
                )
                .expect("run sync");
            app.update();
        };

        run_sync(&mut app, &state, &mut revisions);
        let (bldg_e, spot_e, point_e, ao_e) = {
            let reg = app.world().resource::<NodeVisualRegistry>();
            (
                reg.get(0, "building-1")
                    .and_then(|r| r.root_entity)
                    .expect("bldg"),
                reg.get(0, "spot-1")
                    .and_then(|r| r.root_entity)
                    .expect("spot"),
                reg.get(0, "point-1")
                    .and_then(|r| r.root_entity)
                    .expect("point"),
                reg.get(0, "ao-1").and_then(|r| r.root_entity).expect("ao"),
            )
        };

        // 1. Editing `__cam_meta_cam-tp` (`modelPosition`) -> ZERO despawn!
        state.update_document(
            mk_doc(15.0, 1.0, 0.0, 1.0, 1.0, 100.0),
            FxHashMap::default(),
            FxHashMap::default(),
            FxHashMap::default(),
            FxHashMap::default(),
        );
        run_sync(&mut app, &state, &mut revisions);

        // 2. Editing SpotLight intensity & Tyndall + `灯光` gizmo scale -> ZERO despawn!
        state.update_document(
            mk_doc(15.0, 3.2, 2.5, 2.0, 1.0, 100.0),
            FxHashMap::default(),
            FxHashMap::default(),
            FxHashMap::default(),
            FxHashMap::default(),
        );
        run_sync(&mut app, &state, &mut revisions);

        // 3. Editing `AO区域` size & intensity (+ `TwinMaterialKind::AoRegion`) -> ZERO despawn!
        state.update_document(
            mk_doc(15.0, 3.2, 2.5, 2.0, 0.75, 60.0),
            FxHashMap::default(),
            FxHashMap::default(),
            FxHashMap::default(),
            FxHashMap::default(),
        );
        run_sync(&mut app, &state, &mut revisions);

        let reg = app.world().resource::<NodeVisualRegistry>();
        assert_eq!(
            reg.get(0, "building-1").and_then(|r| r.root_entity),
            Some(bldg_e)
        );
        assert_eq!(
            reg.get(0, "spot-1").and_then(|r| r.root_entity),
            Some(spot_e)
        );
        assert_eq!(
            reg.get(0, "point-1").and_then(|r| r.root_entity),
            Some(point_e)
        );
        assert_eq!(reg.get(0, "ao-1").and_then(|r| r.root_entity), Some(ao_e));

        // Crossing the phase boundary should update only the night-only lights.
        for is_night in [false, true] {
            let settings = TwinDayNightSettings {
                hour: if is_night { 0.0 } else { 12.0 },
                ..Default::default()
            };
            {
                let mut clock = app.world_mut().resource_mut::<SceneRuntimeClock>();
                for _ in 0..6 {
                    clock.update_slot(0, &settings, 0.1, 0.0);
                }
                assert_eq!(clock.is_night(0), is_night);
            }
            run_sync(&mut app, &state, &mut revisions);
            let registry = app.world().resource::<NodeVisualRegistry>();
            assert_eq!(
                registry.get(0, "building-1").and_then(|r| r.root_entity),
                Some(bldg_e)
            );
            assert_eq!(registry.get(0, "spot-1").is_some(), is_night);
            assert_eq!(registry.get(0, "point-1").is_some(), is_night);
        }
    }

    #[test]
    fn in_place_pbr_material_and_opacity_edits_preserve_entities_without_respawn() {
        use crate::materials::pbr_ext::PbrExtendedMaterial;
        use crate::postfx::{Light3dRuntimeState, SceneRuntimeClock};
        use crate::surface::{NODE_PATCH_OPACITY, NodeLivePatch};
        use digitaltwin_scene::{
            BoardLayerStack, BoardSettings, CanvasDocument, SceneView, TwinMaterialDef,
            TwinMaterialKind, TwinNodeKind, TwinNodePayload, TwinPbrMaterialConfig,
            TwinPrimitiveShape, TwinPropValue, TwinSceneDocument, TwinSceneNode, ZoomMode,
        };

        let mut app = App::new();
        app.init_resource::<Assets<Mesh>>();
        app.init_resource::<Assets<Image>>();
        app.init_resource::<Assets<StandardMaterial>>();
        app.init_resource::<Assets<PbrExtendedMaterial>>();
        app.init_resource::<Assets<LocalizedCloudMaterial>>();
        app.init_resource::<NodeVisualRegistry>();
        app.init_resource::<SceneRuntimeClock>();
        app.init_resource::<Light3dRuntimeState>();
        app.init_resource::<crate::SlotViewportShading>();

        let mk_doc =
            |albedo: &str, roughness: f32, metallic: f32, node_opacity: f32, prim_color: &str| {
                let mut doc = TwinSceneDocument {
                    materials: vec![
                        TwinMaterialDef {
                            id: "mat-pbr-1".into(),
                            name: "金属面板".into(),
                            kind: TwinMaterialKind::Pbr,
                            pbr: Some(TwinPbrMaterialConfig {
                                albedo_color: albedo.to_owned(),
                                roughness,
                                metallic,
                                ..TwinPbrMaterialConfig::default()
                            }),
                            ..TwinMaterialDef::default()
                        },
                        TwinMaterialDef {
                            id: "mat-unused".into(),
                            name: "未绑定材质".into(),
                            kind: TwinMaterialKind::Pbr,
                            pbr: Some(TwinPbrMaterialConfig {
                                albedo_color: "#22c55e".to_owned(),
                                roughness: 0.4,
                                metallic: 0.1,
                                ..TwinPbrMaterialConfig::default()
                            }),
                            ..TwinMaterialDef::default()
                        },
                    ],
                    ..Default::default()
                };
                let mut prim_props = std::collections::BTreeMap::new();
                prim_props.insert("color".into(), TwinPropValue::Str(prim_color.to_owned()));
                doc.nodes = vec![
                    TwinSceneNode {
                        id: "prim-mat".into(),
                        name: "材质盒子".into(),
                        kind: TwinNodeKind::Primitive,
                        material_id: Some("mat-pbr-1".into()),
                        visible: true,
                        opacity: node_opacity,
                        position: [0.0, 1.0, 0.0],
                        payload: Some(TwinNodePayload::Primitive {
                            shape: TwinPrimitiveShape::Box,
                            width: 2.0,
                            height: 2.0,
                            depth: 2.0,
                            radius: 1.0,
                            subdivisions: 1,
                            hemisphere_ratio: 1.0,
                            polygon_points: Vec::new(),
                            use_independent_origin: false,
                            follow_path_rotation: false,
                            receive_decals: false,
                            face_camera: digitaltwin_scene::TwinFaceCameraMode::None,
                            skip_shallow_water: false,
                            use_vertex_colors: false,
                            alpha_index: 0,
                            reflection_thickness: 1.0,
                            vr_ground: false,
                            heat_distortion: false,
                            is_room: false,
                            clipping_target_id: None,
                        }),
                        ..TwinSceneNode::default()
                    },
                    TwinSceneNode {
                        id: "prim-direct".into(),
                        name: "直调色块".into(),
                        kind: TwinNodeKind::Primitive,
                        visible: true,
                        opacity: 1.0,
                        position: [5.0, 1.0, 0.0],
                        payload: Some(TwinNodePayload::Primitive {
                            shape: TwinPrimitiveShape::Box,
                            width: 2.0,
                            height: 2.0,
                            depth: 2.0,
                            radius: 1.0,
                            subdivisions: 1,
                            hemisphere_ratio: 1.0,
                            polygon_points: Vec::new(),
                            use_independent_origin: false,
                            follow_path_rotation: false,
                            receive_decals: false,
                            face_camera: digitaltwin_scene::TwinFaceCameraMode::None,
                            skip_shallow_water: false,
                            use_vertex_colors: false,
                            alpha_index: 0,
                            reflection_thickness: 1.0,
                            vr_ground: false,
                            heat_distortion: false,
                            is_room: false,
                            clipping_target_id: None,
                        }),
                        extra_props: prim_props,
                        ..TwinSceneNode::default()
                    },
                    TwinSceneNode {
                        id: "sibling-box".into(),
                        name: "旁观节点".into(),
                        kind: TwinNodeKind::Primitive,
                        visible: true,
                        position: [-5.0, 1.0, 0.0],
                        payload: Some(TwinNodePayload::Primitive {
                            shape: TwinPrimitiveShape::Box,
                            width: 1.0,
                            height: 1.0,
                            depth: 1.0,
                            radius: 1.0,
                            subdivisions: 1,
                            hemisphere_ratio: 1.0,
                            polygon_points: Vec::new(),
                            use_independent_origin: false,
                            follow_path_rotation: false,
                            receive_decals: false,
                            face_camera: digitaltwin_scene::TwinFaceCameraMode::None,
                            skip_shallow_water: false,
                            use_vertex_colors: false,
                            alpha_index: 0,
                            reflection_thickness: 1.0,
                            vr_ground: false,
                            heat_distortion: false,
                            is_room: false,
                            clipping_target_id: None,
                        }),
                        ..TwinSceneNode::default()
                    },
                ];
                CanvasDocument {
                    mode: RenderMode::Editor,
                    active_board: BoardLayerStack {
                        id: "board-pbr".into(),
                        name: "3D".into(),
                        view: SceneView::Scene,
                        camera: CameraPose::default(),
                        settings: BoardSettings::default(),
                        layers: Vec::new(),
                        twin_scene_doc: Some(doc),
                    },
                    foreboard: None,
                    backboard: None,
                    transition: None,
                    active_role: digitaltwin_scene::ActiveRole::Board,
                    selected_ids: Vec::new(),
                    show_grid: false,
                    show_rulers: false,
                    zoom: ZoomMode::Fit,
                    pan_offset: [0.0, 0.0],
                }
            };

        let mut state = TwinSurfaceState::new(
            mk_doc("#3b82f6", 0.5, 0.2, 1.0, "#f97316"),
            FxHashMap::default(),
            FxHashMap::default(),
            0.0,
        );
        let mut revisions = SyncedRevisions::default();
        let run_sync = |app: &mut App, st: &TwinSurfaceState, revs: &mut SyncedRevisions| {
            let st_ptr = st as *const TwinSurfaceState as usize;
            let revs_ptr = revs as *mut SyncedRevisions as usize;
            app.world_mut()
                .run_system_once(
                    move |mut commands: Commands,
                          mut meshes: ResMut<Assets<Mesh>>,
                          mut materials: ResMut<Assets<StandardMaterial>>,
                          mut clouds: ResMut<Assets<LocalizedCloudMaterial>>,
                          mut registry: ResMut<NodeVisualRegistry>,
                          clock: Res<SceneRuntimeClock>,
                          light3d: Res<Light3dRuntimeState>,
                          existing: Query<(Entity, &TwinSceneEntity)>| {
                        // SAFETY: `st_ptr` points to the stack-local `TwinSurfaceState` borrowed
                        // immutably for the entire synchronous `run_system_once` invocation.
                        let st_ref = unsafe { &*(st_ptr as *const TwinSurfaceState) };
                        // SAFETY: `revs_ptr` points to the stack-local `SyncedRevisions` accessed
                        // exclusively by this single synchronous `run_system_once` invocation.
                        let revs_mut = unsafe { &mut *(revs_ptr as *mut SyncedRevisions) };
                        let mut cam_xf = Transform::default();
                        let mut cam = Camera::default();
                        sync_slot_3d_with_context(Scene3dSyncContext {
                            slot: 0,
                            state: st_ref,
                            window_logical_size: Vec2::new(800.0, 600.0),
                            window_phys_size: UVec2::new(800, 600),
                            scale_factor: 1.0,
                            clock: &clock,
                            light3d: &light3d,
                            weather_mods: SlotSurfaceModifiers::default(),
                            revisions: revs_mut,
                            commands: &mut commands,
                            meshes: &mut meshes,
                            materials: &mut materials,
                            local_cloud_materials: &mut clouds,
                            existing: &existing,
                            binary_hub: None,
                            visual_registry: Some(&mut registry),
                            fx_diagnostics: None,
                            cam_transform: &mut cam_xf,
                            cam_component: &mut cam,
                        });
                    },
                )
                .expect("run sync");
            app.update();
        };

        run_sync(&mut app, &state, &mut revisions);
        let (e_mat, e_dir, e_sib, h_mat_0) = {
            let reg = app.world().resource::<NodeVisualRegistry>();
            (
                reg.get(0, "prim-mat")
                    .and_then(|r| r.root_entity)
                    .expect("e_mat"),
                reg.get(0, "prim-direct")
                    .and_then(|r| r.root_entity)
                    .expect("e_dir"),
                reg.get(0, "sibling-box")
                    .and_then(|r| r.root_entity)
                    .expect("e_sib"),
                reg.get(0, "prim-mat")
                    .and_then(|r| r.material_handles.first().cloned())
                    .expect("h_mat_0"),
            )
        };

        // 1. Edit PBR material color, roughness, and metallic -> ZERO entity despawn!
        state.update_document(
            mk_doc("#ef4444", 0.15, 0.92, 1.0, "#f97316"),
            FxHashMap::default(),
            FxHashMap::default(),
            FxHashMap::default(),
            FxHashMap::default(),
        );
        run_sync(&mut app, &state, &mut revisions);
        {
            let reg = app.world().resource::<NodeVisualRegistry>();
            assert_eq!(
                reg.get(0, "prim-mat").and_then(|r| r.root_entity),
                Some(e_mat)
            );
            assert_eq!(
                reg.get(0, "prim-direct").and_then(|r| r.root_entity),
                Some(e_dir)
            );
            assert_eq!(
                reg.get(0, "sibling-box").and_then(|r| r.root_entity),
                Some(e_sib)
            );
            let rec_mat = reg.get(0, "prim-mat").expect("rec_mat");
            assert_eq!(
                rec_mat.material_handles.len(),
                1,
                "material handle reused without growth"
            );
            assert_eq!(rec_mat.material_handles[0], h_mat_0);
            let std_mat = app
                .world()
                .resource::<Assets<StandardMaterial>>()
                .get(&h_mat_0)
                .expect("updated std mat");
            assert!((std_mat.perceptual_roughness - 0.15).abs() < 1e-4);
            assert!((std_mat.metallic - 0.92).abs() < 1e-4);
        }

        // 2. Edit node-level color directly on `prim-direct` -> ZERO entity despawn!
        state.update_document(
            mk_doc("#ef4444", 0.15, 0.92, 1.0, "#a855f7"),
            FxHashMap::default(),
            FxHashMap::default(),
            FxHashMap::default(),
            FxHashMap::default(),
        );
        run_sync(&mut app, &state, &mut revisions);
        {
            let reg = app.world().resource::<NodeVisualRegistry>();
            assert_eq!(
                reg.get(0, "prim-mat").and_then(|r| r.root_entity),
                Some(e_mat)
            );
            assert_eq!(
                reg.get(0, "prim-direct").and_then(|r| r.root_entity),
                Some(e_dir)
            );
            assert_eq!(
                reg.get(0, "sibling-box").and_then(|r| r.root_entity),
                Some(e_sib)
            );
        }

        // 3. Patch node opacity via `patch_3d_nodes` -> ZERO entity despawn!
        let applied = state
            .patch_3d_nodes(
                "",
                &[NodeLivePatch {
                    node_id: "prim-mat".to_owned(),
                    flags: NODE_PATCH_OPACITY,
                    position: [0.0; 3],
                    rotation_deg: [0.0; 3],
                    scale: [1.0; 3],
                    visible: true,
                    opacity: 0.42,
                }],
            )
            .expect("opacity live patch");
        assert_eq!(applied, 1);
        run_sync(&mut app, &state, &mut revisions);
        {
            let reg = app.world().resource::<NodeVisualRegistry>();
            assert_eq!(
                reg.get(0, "prim-mat").and_then(|r| r.root_entity),
                Some(e_mat)
            );
            assert_eq!(
                reg.get(0, "prim-direct").and_then(|r| r.root_entity),
                Some(e_dir)
            );
            assert_eq!(
                reg.get(0, "sibling-box").and_then(|r| r.root_entity),
                Some(e_sib)
            );
            let std_mat = app
                .world()
                .resource::<Assets<StandardMaterial>>()
                .get(&h_mat_0)
                .expect("opacity updated std mat");
            assert!((std_mat.base_color.alpha() - 0.42).abs() < 1e-4);
        }
    }

    #[test]
    fn vis_patched_node_is_never_stuck_hidden_when_subsequent_doc_also_edits_pbr() {
        use crate::materials::pbr_ext::PbrExtendedMaterial;
        use crate::postfx::{Light3dRuntimeState, SceneRuntimeClock};
        use crate::surface::{NODE_PATCH_VISIBLE, NodeLivePatch};
        use digitaltwin_scene::{
            BoardLayerStack, BoardSettings, CanvasDocument, SceneView, TwinMaterialDef,
            TwinMaterialKind, TwinNodeKind, TwinNodePayload, TwinPbrMaterialConfig,
            TwinPrimitiveShape, TwinSceneDocument, TwinSceneNode, ZoomMode,
        };

        let mut app = App::new();
        app.init_resource::<Assets<Mesh>>();
        app.init_resource::<Assets<Image>>();
        app.init_resource::<Assets<StandardMaterial>>();
        app.init_resource::<Assets<PbrExtendedMaterial>>();
        app.init_resource::<Assets<LocalizedCloudMaterial>>();
        app.init_resource::<NodeVisualRegistry>();
        app.init_resource::<SceneRuntimeClock>();
        app.init_resource::<Light3dRuntimeState>();
        app.init_resource::<crate::SlotViewportShading>();

        let mk_doc = |b0_visible: bool, roughness: f32| {
            let mut doc = TwinSceneDocument::default();
            doc.materials.push(TwinMaterialDef {
                id: "mat-pbr".into(),
                name: "PBR".into(),
                kind: TwinMaterialKind::Pbr,
                pbr: Some(TwinPbrMaterialConfig {
                    albedo_color: "#60a5fa".into(),
                    roughness,
                    metallic: 0.2,
                    ..TwinPbrMaterialConfig::default()
                }),
                ..TwinMaterialDef::default()
            });
            doc.nodes = vec![
                TwinSceneNode {
                    id: "b0".into(),
                    name: "B0".into(),
                    kind: TwinNodeKind::Primitive,
                    visible: b0_visible,
                    position: [0.0, 1.0, 0.0],
                    payload: Some(TwinNodePayload::Primitive {
                        shape: TwinPrimitiveShape::Box,
                        width: 1.0,
                        height: 1.0,
                        depth: 1.0,
                        radius: 0.5,
                        subdivisions: 1,
                        hemisphere_ratio: 1.0,
                        polygon_points: Vec::new(),
                        use_independent_origin: false,
                        follow_path_rotation: false,
                        receive_decals: false,
                        face_camera: digitaltwin_scene::TwinFaceCameraMode::None,
                        skip_shallow_water: false,
                        use_vertex_colors: false,
                        alpha_index: 0,
                        reflection_thickness: 1.0,
                        vr_ground: false,
                        heat_distortion: false,
                        is_room: false,
                        clipping_target_id: None,
                    }),
                    ..TwinSceneNode::default()
                },
                TwinSceneNode {
                    id: "b1".into(),
                    name: "B1".into(),
                    kind: TwinNodeKind::Primitive,
                    material_id: Some("mat-pbr".into()),
                    visible: true,
                    position: [4.0, 1.0, 0.0],
                    payload: Some(TwinNodePayload::Primitive {
                        shape: TwinPrimitiveShape::Box,
                        width: 1.0,
                        height: 1.0,
                        depth: 1.0,
                        radius: 0.5,
                        subdivisions: 1,
                        hemisphere_ratio: 1.0,
                        polygon_points: Vec::new(),
                        use_independent_origin: false,
                        follow_path_rotation: false,
                        receive_decals: false,
                        face_camera: digitaltwin_scene::TwinFaceCameraMode::None,
                        skip_shallow_water: false,
                        use_vertex_colors: false,
                        alpha_index: 0,
                        reflection_thickness: 1.0,
                        vr_ground: false,
                        heat_distortion: false,
                        is_room: false,
                        clipping_target_id: None,
                    }),
                    ..TwinSceneNode::default()
                },
            ];
            CanvasDocument {
                mode: RenderMode::Editor,
                active_board: BoardLayerStack {
                    id: "board-vis".into(),
                    name: "3D".into(),
                    view: SceneView::Scene,
                    camera: CameraPose::default(),
                    settings: BoardSettings::default(),
                    layers: Vec::new(),
                    twin_scene_doc: Some(doc),
                },
                foreboard: None,
                backboard: None,
                transition: None,
                active_role: digitaltwin_scene::ActiveRole::Board,
                selected_ids: Vec::new(),
                show_grid: false,
                show_rulers: false,
                zoom: ZoomMode::Fit,
                pan_offset: [0.0, 0.0],
            }
        };

        let mut state = TwinSurfaceState::new(
            mk_doc(true, 0.5),
            FxHashMap::default(),
            FxHashMap::default(),
            0.0,
        );
        let mut revisions = SyncedRevisions::default();
        let run_sync = |app: &mut App, st: &TwinSurfaceState, revs: &mut SyncedRevisions| {
            let st_ptr = st as *const TwinSurfaceState as usize;
            let revs_ptr = revs as *mut SyncedRevisions as usize;
            app.world_mut()
                .run_system_once(
                    move |mut commands: Commands,
                          mut meshes: ResMut<Assets<Mesh>>,
                          mut materials: ResMut<Assets<StandardMaterial>>,
                          mut clouds: ResMut<Assets<LocalizedCloudMaterial>>,
                          mut registry: ResMut<NodeVisualRegistry>,
                          clock: Res<SceneRuntimeClock>,
                          light3d: Res<Light3dRuntimeState>,
                          existing: Query<(Entity, &TwinSceneEntity)>| {
                        // SAFETY: `st_ptr` points to the stack-local `TwinSurfaceState` borrowed
                        // immutably for the entire synchronous `run_system_once` invocation.
                        let st_ref = unsafe { &*(st_ptr as *const TwinSurfaceState) };
                        // SAFETY: `revs_ptr` points to the stack-local `SyncedRevisions` accessed
                        // exclusively by this single synchronous `run_system_once` invocation.
                        let revs_mut = unsafe { &mut *(revs_ptr as *mut SyncedRevisions) };
                        let mut cam_xf = Transform::default();
                        let mut cam = Camera::default();
                        sync_slot_3d_with_context(Scene3dSyncContext {
                            slot: 0,
                            state: st_ref,
                            window_logical_size: Vec2::new(800.0, 600.0),
                            window_phys_size: UVec2::new(800, 600),
                            scale_factor: 1.0,
                            clock: &clock,
                            light3d: &light3d,
                            weather_mods: SlotSurfaceModifiers::default(),
                            revisions: revs_mut,
                            commands: &mut commands,
                            meshes: &mut meshes,
                            materials: &mut materials,
                            local_cloud_materials: &mut clouds,
                            existing: &existing,
                            binary_hub: None,
                            visual_registry: Some(&mut registry),
                            fx_diagnostics: None,
                            cam_transform: &mut cam_xf,
                            cam_component: &mut cam,
                        });
                    },
                )
                .expect("run sync");
            app.update();
        };

        run_sync(&mut app, &state, &mut revisions);
        let e_b0 = app
            .world()
            .resource::<NodeVisualRegistry>()
            .get(0, "b0")
            .and_then(|r| r.root_entity)
            .expect("e_b0");

        // 1. Hide `b0` via `patch_3d_nodes` -> `vis_patched_node_ids` records `"b0"`.
        let patched = state
            .patch_3d_nodes(
                "",
                &[NodeLivePatch {
                    node_id: "b0".to_owned(),
                    flags: NODE_PATCH_VISIBLE,
                    position: [0.0; 3],
                    rotation_deg: [0.0; 3],
                    scale: [1.0; 3],
                    visible: false,
                    opacity: 1.0,
                }],
            )
            .expect("hide b0");
        assert_eq!(patched, 1);
        run_sync(&mut app, &state, &mut revisions);
        assert_eq!(
            app.world().entity(e_b0).get::<Visibility>(),
            Some(&Visibility::Hidden)
        );

        // 2. Subsequent `update_document` restores `b0` visible=true AND edits PBR material:
        // `try_in_place_*` must NOT swallow `was_vis_ids`, so `b0` returns to `Visibility::Inherited`.
        state.update_document(
            mk_doc(true, 0.25),
            FxHashMap::default(),
            FxHashMap::default(),
            FxHashMap::default(),
            FxHashMap::default(),
        );
        run_sync(&mut app, &state, &mut revisions);
        let restored_b0 = app
            .world()
            .resource::<NodeVisualRegistry>()
            .get(0, "b0")
            .and_then(|r| r.root_entity)
            .expect("restored b0");
        assert_eq!(
            app.world().entity(restored_b0).get::<Visibility>(),
            Some(&Visibility::Inherited)
        );
    }

    #[test]
    fn in_place_pbr_update_handles_wireframe_solid_to_rendered_ancestor_opacity_lightmap_and_skip_shallow()
     {
        use crate::materials::{MaterialsPlugin, pbr_ext::PbrExtendedMaterial};
        use crate::postfx::{Light3dRuntimeState, SceneRuntimeClock};
        use crate::shading::{ShadingOverrideBackup, SlotViewportShading, sync_viewport_shading};
        use bevy::pbr::Lightmap;
        use digitaltwin_scene::{
            BoardLayerStack, BoardSettings, CanvasDocument, SceneView, TwinMaterialDef,
            TwinMaterialKind, TwinNodeKind, TwinNodePayload, TwinPbrMaterialConfig,
            TwinPrimitiveShape, TwinSceneDocument, TwinSceneNode, TwinViewportShading, ZoomMode,
        };

        let mut app = App::new();
        app.add_plugins(MinimalPlugins)
            .init_resource::<Assets<Mesh>>()
            .init_resource::<Assets<Image>>()
            .init_resource::<Assets<StandardMaterial>>()
            .init_resource::<Assets<crate::materials::water::WaterExtendedMaterial>>()
            .init_resource::<Assets<crate::models::ClippableStandardMaterial>>()
            .init_resource::<Assets<LocalizedCloudMaterial>>()
            .init_resource::<NodeVisualRegistry>()
            .init_resource::<SceneRuntimeClock>()
            .init_resource::<Light3dRuntimeState>()
            .init_resource::<SlotViewportShading>()
            .init_resource::<crate::plotting::video_fusion::VideoFusionRegistry>()
            .init_resource::<crate::materials::AoRegionRegistry>()
            .init_resource::<crate::materials::water::WaterStandardMaterialRegistry>()
            .init_resource::<crate::materials::AoBakeCache>()
            .init_resource::<crate::env::WeatherRuntimeState>()
            .add_plugins(MaterialsPlugin)
            .add_systems(
                PostUpdate,
                sync_viewport_shading.after(crate::materials::MaterialUpgradeSystems),
            );

        let lm_url = "mem://test-lightmap.png";
        let hub = BinaryAssetHub::default();
        app.insert_resource(hub);

        let mk_doc = |albedo: &str, roughness: f32, with_lightmap: bool| {
            let mut doc = TwinSceneDocument::default();
            doc.materials.push(TwinMaterialDef {
                id: "mat-pbr".into(),
                name: "PBR".into(),
                kind: TwinMaterialKind::Pbr,
                pbr: Some(TwinPbrMaterialConfig {
                    albedo_color: albedo.into(),
                    roughness,
                    metallic: 0.3,
                    lightmap_texture_url: with_lightmap.then(|| lm_url.to_owned()),
                    ..TwinPbrMaterialConfig::default()
                }),
                ..TwinMaterialDef::default()
            });
            doc.nodes = vec![
                TwinSceneNode {
                    id: "grp-parent".into(),
                    name: "ParentGroup".into(),
                    kind: TwinNodeKind::TransformGroup,
                    visible: true,
                    opacity: 0.5,
                    children: vec!["prim-child".into()],
                    ..TwinSceneNode::default()
                },
                TwinSceneNode {
                    id: "prim-child".into(),
                    name: "ChildPrim".into(),
                    parent_id: Some("grp-parent".into()),
                    kind: TwinNodeKind::Primitive,
                    material_id: Some("mat-pbr".into()),
                    visible: true,
                    opacity: 0.8,
                    payload: Some(TwinNodePayload::Primitive {
                        shape: TwinPrimitiveShape::Box,
                        width: 2.0,
                        height: 2.0,
                        depth: 2.0,
                        radius: 1.0,
                        subdivisions: 1,
                        hemisphere_ratio: 1.0,
                        polygon_points: Vec::new(),
                        use_independent_origin: false,
                        follow_path_rotation: false,
                        receive_decals: false,
                        face_camera: digitaltwin_scene::TwinFaceCameraMode::None,
                        skip_shallow_water: true,
                        use_vertex_colors: false,
                        alpha_index: 0,
                        reflection_thickness: 1.0,
                        vr_ground: false,
                        heat_distortion: false,
                        is_room: false,
                        clipping_target_id: None,
                    }),
                    ..TwinSceneNode::default()
                },
            ];
            CanvasDocument {
                mode: RenderMode::Editor,
                active_board: BoardLayerStack {
                    id: "board-shading".into(),
                    name: "3D".into(),
                    view: SceneView::Scene,
                    camera: CameraPose::default(),
                    settings: BoardSettings::default(),
                    layers: Vec::new(),
                    twin_scene_doc: Some(doc),
                },
                foreboard: None,
                backboard: None,
                transition: None,
                active_role: digitaltwin_scene::ActiveRole::Board,
                selected_ids: Vec::new(),
                show_grid: false,
                show_rulers: false,
                zoom: ZoomMode::Fit,
                pan_offset: [0.0, 0.0],
            }
        };

        let mut state = TwinSurfaceState::new(
            mk_doc("#3b82f6", 0.6, true),
            FxHashMap::default(),
            FxHashMap::default(),
            0.0,
        );
        let mut revisions = SyncedRevisions::default();
        let run_sync = |app: &mut App, st: &TwinSurfaceState, revs: &mut SyncedRevisions| {
            let st_ptr = st as *const TwinSurfaceState as usize;
            let revs_ptr = revs as *mut SyncedRevisions as usize;
            app.world_mut()
                .run_system_once(
                    move |mut commands: Commands,
                          mut meshes: ResMut<Assets<Mesh>>,
                          mut materials: ResMut<Assets<StandardMaterial>>,
                          mut clouds: ResMut<Assets<LocalizedCloudMaterial>>,
                          mut registry: ResMut<NodeVisualRegistry>,
                          clock: Res<SceneRuntimeClock>,
                          light3d: Res<Light3dRuntimeState>,
                          hub: Res<BinaryAssetHub>,
                          existing: Query<(Entity, &TwinSceneEntity)>| {
                        // SAFETY: `st_ptr` points to the stack-local `TwinSurfaceState` borrowed
                        // immutably for the entire synchronous `run_system_once` invocation.
                        let st_ref = unsafe { &*(st_ptr as *const TwinSurfaceState) };
                        // SAFETY: `revs_ptr` points to the stack-local `SyncedRevisions` accessed
                        // exclusively by this single synchronous `run_system_once` invocation.
                        let revs_mut = unsafe { &mut *(revs_ptr as *mut SyncedRevisions) };
                        let mut cam_xf = Transform::default();
                        let mut cam = Camera::default();
                        sync_slot_3d_with_context(Scene3dSyncContext {
                            slot: 0,
                            state: st_ref,
                            window_logical_size: Vec2::new(800.0, 600.0),
                            window_phys_size: UVec2::new(800, 600),
                            scale_factor: 1.0,
                            clock: &clock,
                            light3d: &light3d,
                            weather_mods: SlotSurfaceModifiers::default(),
                            revisions: revs_mut,
                            commands: &mut commands,
                            meshes: &mut meshes,
                            materials: &mut materials,
                            local_cloud_materials: &mut clouds,
                            existing: &existing,
                            binary_hub: Some(&hub),
                            visual_registry: Some(&mut registry),
                            fx_diagnostics: None,
                            cam_transform: &mut cam_xf,
                            cam_component: &mut cam,
                        });
                    },
                )
                .expect("run sync");
            app.update();
        };

        // Initial Rendered sync + ingest pending lightmap RGBA image.
        run_sync(&mut app, &state, &mut revisions);
        let e_child = app
            .world()
            .resource::<NodeVisualRegistry>()
            .get(0, "prim-child")
            .and_then(|r| r.root_entity)
            .expect("e_child");
        // Ensure UV_1 exists on the mesh so Lightmap attaches on tick 1.
        let orig_mesh_h = app
            .world()
            .entity(e_child)
            .get::<Mesh3d>()
            .expect("mesh3d")
            .0
            .clone();
        {
            let mut meshes = app.world_mut().resource_mut::<Assets<Mesh>>();
            let mut mesh = meshes.get_mut(&orig_mesh_h).expect("mesh asset");
            let vcount = mesh.count_vertices();
            mesh.insert_attribute(Mesh::ATTRIBUTE_UV_1, vec![[0.0_f32, 0.0_f32]; vcount]);
        }
        // Re-insert Lightmap manually via re-sync on UV_1 mesh or verify clearing works after attaching.
        app.world_mut().entity_mut(e_child).insert(Lightmap {
            image: Handle::default(),
            uv_rect: bevy::math::Rect::new(0.0, 0.0, 1.0, 1.0),
            bicubic_sampling: false,
        });

        // Switch viewport shading to Wireframe.
        app.world_mut()
            .resource_mut::<SlotViewportShading>()
            .set_slot_mode(0, TwinViewportShading::Wireframe);
        app.update();
        assert_eq!(
            app.world()
                .entity(e_child)
                .get::<ShadingOverrideBackup>()
                .map(|b| b.applied_mode),
            Some(TwinViewportShading::Wireframe)
        );
        assert_ne!(
            app.world()
                .entity(e_child)
                .get::<Mesh3d>()
                .map(|m| m.0.clone()),
            Some(orig_mesh_h.clone())
        );

        // Edit PBR material (roughness 0.12, new albedo, AND clear lightmap) while in Wireframe mode!
        state.update_document(
            mk_doc("#22c55e", 0.12, false),
            FxHashMap::default(),
            FxHashMap::default(),
            FxHashMap::default(),
            FxHashMap::default(),
        );
        run_sync(&mut app, &state, &mut revisions);
        // Entity preserved, material_handles did NOT grow (still 1), and Wireframe shading remains active!
        {
            let reg = app.world().resource::<NodeVisualRegistry>();
            let rec = reg.get(0, "prim-child").expect("rec");
            assert_eq!(rec.root_entity, Some(e_child));
            assert_eq!(rec.material_handles.len(), 1);
            assert_eq!(
                app.world()
                    .entity(e_child)
                    .get::<ShadingOverrideBackup>()
                    .map(|b| b.applied_mode),
                Some(TwinViewportShading::Wireframe)
            );
            assert!(app.world().entity(e_child).get::<Lightmap>().is_none());
        }

        // Switch back to Rendered -> must restore orig_mesh_h AND the NEW PbrExtendedMaterial (0.12 roughness, 0.5*0.8=0.4 alpha)!
        app.world_mut()
            .resource_mut::<SlotViewportShading>()
            .set_slot_mode(0, TwinViewportShading::Rendered);
        app.update();
        assert!(
            app.world()
                .entity(e_child)
                .get::<ShadingOverrideBackup>()
                .is_none()
        );
        assert_eq!(
            app.world()
                .entity(e_child)
                .get::<Mesh3d>()
                .map(|m| m.0.clone()),
            Some(orig_mesh_h)
        );
        let ext_h = app
            .world()
            .entity(e_child)
            .get::<MeshMaterial3d<PbrExtendedMaterial>>()
            .expect("restored PbrExtendedMaterial")
            .0
            .clone();
        let ext_mat = app
            .world()
            .resource::<Assets<PbrExtendedMaterial>>()
            .get(&ext_h)
            .expect("ext mat asset");
        assert!((ext_mat.base.perceptual_roughness - 0.12).abs() < 1e-4);
        assert!(
            (ext_mat.base.base_color.alpha() - 0.4).abs() < 1e-4,
            "ancestor group opacity 0.5 * child 0.8 = 0.4, got {}",
            ext_mat.base.base_color.alpha()
        );
    }

    #[test]
    fn in_place_path_animation_sync_preserves_vehicle_and_runner_entities_without_respawn() {
        use crate::fx::PathAnimationRunner;
        use digitaltwin_scene::{
            BoardLayerStack, BoardSettings, CameraPose, CanvasDocument, RenderMode, SceneView,
            TwinNodeKind, TwinNodePayload, TwinPathAnimationExt, TwinPathTrailKind,
            TwinSceneDocument, TwinSceneNode, ZoomMode,
        };

        let mut app = App::new();
        app.add_plugins((MinimalPlugins, AssetPlugin::default(), TransformPlugin));
        app.init_asset::<Mesh>();
        app.init_asset::<StandardMaterial>();
        app.init_asset::<LocalizedCloudMaterial>();
        app.init_asset::<Image>();
        app.init_resource::<NodeVisualRegistry>();
        app.init_resource::<SceneRuntimeClock>();
        app.init_resource::<Light3dRuntimeState>();
        app.init_resource::<BinaryAssetHub>();

        let mk_doc = |speed: f32, show_trail: bool, trail_size: f32| -> CanvasDocument {
            let car = TwinSceneNode {
                id: "car-1".to_owned(),
                name: "黑色轿车1".to_owned(),
                kind: TwinNodeKind::GltfModel,
                visible: true,
                children: vec!["path-1".to_owned()],
                payload: Some(TwinNodePayload::GltfModel {
                    model_url: "/kits/modellib/glb/vehicles/sedan-black.glb".to_owned(),
                    show_sub_elements: true,
                    clipping_enabled: false,
                    clipping_normal: [0.0, 1.0, 0.0],
                    clipping_distance: 0.0,
                    animation_clips: Vec::new(),
                    active_clip: None,
                }),
                ..TwinSceneNode::default()
            };
            let path = TwinSceneNode {
                id: "path-1".to_owned(),
                name: "路径动画1".to_owned(),
                parent_id: Some("car-1".to_owned()),
                kind: TwinNodeKind::PathAnimation,
                visible: true,
                payload: Some(TwinNodePayload::PathAnimation {
                    target_node_id: "car-1".to_owned(),
                    waypoints: vec![[0.0, 0.0, 0.0], [10.0, 0.0, 0.0], [10.0, 0.0, 10.0]],
                    trail_kind: TwinPathTrailKind::Pipe,
                    trail_size,
                    passed_texture_url: None,
                    unpassed_texture_url: None,
                    playing: true,
                    loop_anim: true,
                    speed,
                    start_frame: 0.0,
                    end_frame: 600.0,
                    ext: Box::new(TwinPathAnimationExt {
                        show_trail,
                        ..TwinPathAnimationExt::default()
                    }),
                }),
                ..TwinSceneNode::default()
            };
            CanvasDocument {
                mode: RenderMode::Editor,
                active_board: BoardLayerStack {
                    id: "b-path-inplace".to_owned(),
                    name: "Path In-Place".to_owned(),
                    view: SceneView::Scene,
                    camera: CameraPose::default(),
                    settings: BoardSettings::default(),
                    layers: Vec::new(),
                    twin_scene_doc: Some(TwinSceneDocument {
                        nodes: vec![car, path],
                        ..TwinSceneDocument::default()
                    }),
                },
                foreboard: None,
                backboard: None,
                transition: None,
                active_role: digitaltwin_scene::ActiveRole::Board,
                selected_ids: Vec::new(),
                show_grid: false,
                show_rulers: false,
                zoom: ZoomMode::Fit,
                pan_offset: [0.0, 0.0],
            }
        };

        let mut state = TwinSurfaceState::new(
            mk_doc(2.0, false, 1.0),
            FxHashMap::default(),
            FxHashMap::default(),
            0.0,
        );
        let mut revisions = SyncedRevisions::default();
        let run_sync = |app: &mut App, st: &TwinSurfaceState, revs: &mut SyncedRevisions| {
            let st_ptr = st as *const TwinSurfaceState as usize;
            let revs_ptr = revs as *mut SyncedRevisions as usize;
            app.world_mut()
                .run_system_once(
                    move |mut commands: Commands,
                          mut meshes: ResMut<Assets<Mesh>>,
                          mut materials: ResMut<Assets<StandardMaterial>>,
                          mut clouds: ResMut<Assets<LocalizedCloudMaterial>>,
                          mut registry: ResMut<NodeVisualRegistry>,
                          clock: Res<SceneRuntimeClock>,
                          light3d: Res<Light3dRuntimeState>,
                          hub: Res<BinaryAssetHub>,
                          existing: Query<(Entity, &TwinSceneEntity)>| {
                        // SAFETY: `st_ptr` points to the stack-local `TwinSurfaceState` borrowed
                        // immutably for the entire synchronous `run_system_once` invocation.
                        let st_ref = unsafe { &*(st_ptr as *const TwinSurfaceState) };
                        // SAFETY: `revs_ptr` points to the stack-local `SyncedRevisions` accessed
                        // exclusively by this single synchronous `run_system_once` invocation.
                        let revs_mut = unsafe { &mut *(revs_ptr as *mut SyncedRevisions) };
                        let mut cam_xf = Transform::default();
                        let mut cam = Camera::default();
                        sync_slot_3d_with_context(Scene3dSyncContext {
                            slot: 0,
                            state: st_ref,
                            window_logical_size: Vec2::new(800.0, 600.0),
                            window_phys_size: UVec2::new(800, 600),
                            scale_factor: 1.0,
                            clock: &clock,
                            light3d: &light3d,
                            weather_mods: SlotSurfaceModifiers::default(),
                            revisions: revs_mut,
                            commands: &mut commands,
                            meshes: &mut meshes,
                            materials: &mut materials,
                            local_cloud_materials: &mut clouds,
                            existing: &existing,
                            binary_hub: Some(&hub),
                            visual_registry: Some(&mut registry),
                            fx_diagnostics: None,
                            cam_transform: &mut cam_xf,
                            cam_component: &mut cam,
                        });
                    },
                )
                .expect("run sync");
            app.update();
        };

        run_sync(&mut app, &state, &mut revisions);
        let (car_e, runner_e) = {
            let reg = app.world().resource::<NodeVisualRegistry>();
            (
                reg.get(0, "car-1")
                    .and_then(|r| r.root_entity)
                    .expect("car entity"),
                reg.get(0, "path-1")
                    .and_then(|r| r.root_entity)
                    .expect("runner entity"),
            )
        };
        app.world_mut()
            .entity_mut(runner_e)
            .get_mut::<PathAnimationRunner>()
            .expect("runner")
            .progress = 0.42;

        // Edit path speed, enable trail, and widen trail -> MUST update in-place with ZERO respawn!
        state.update_document(
            mk_doc(5.5, true, 1.8),
            FxHashMap::default(),
            FxHashMap::default(),
            FxHashMap::default(),
            FxHashMap::default(),
        );
        run_sync(&mut app, &state, &mut revisions);

        let (car_e_after, runner_e_after) = {
            let reg = app.world().resource::<NodeVisualRegistry>();
            (
                reg.get(0, "car-1")
                    .and_then(|r| r.root_entity)
                    .expect("car entity"),
                reg.get(0, "path-1")
                    .and_then(|r| r.root_entity)
                    .expect("runner entity"),
            )
        };
        assert_eq!(
            car_e_after, car_e,
            "vehicle GltfModel entity must NOT respawn/flicker"
        );
        assert_eq!(
            runner_e_after, runner_e,
            "PathAnimationRunner entity must update in-place"
        );
        let runner = app
            .world()
            .entity(runner_e)
            .get::<PathAnimationRunner>()
            .unwrap();
        assert!(
            (runner.progress - 0.42).abs() < 1e-4,
            "live progress must be preserved"
        );
        assert_eq!(runner.speed, 5.5);
        assert!(runner.show_trail);
        assert_eq!(runner.trail_size, 1.8);
    }

    #[test]
    fn patch_3d_nodes_on_gis_imagery_and_terrain_forces_clean_resync_without_scale_explosion_or_vis_revert()
     {
        use crate::gis::{GisPlugin, PendingGisTerrain, PendingImageryTile};
        use crate::surface::{NODE_PATCH_POSITION, NODE_PATCH_VISIBLE, NodeLivePatch};
        use digitaltwin_scene::{
            TwinGisImageryProvider, TwinGisProjection, TwinGisTerrainProvider, TwinNodePayload,
        };
        use std::collections::BTreeMap;

        let mut app = App::new();
        app.add_plugins((MinimalPlugins, GisPlugin));
        app.init_resource::<Assets<Mesh>>();
        app.init_resource::<Assets<StandardMaterial>>();
        app.init_resource::<Assets<Image>>();
        app.init_resource::<Assets<LocalizedCloudMaterial>>();
        app.init_resource::<NodeVisualRegistry>();
        app.init_resource::<SceneRuntimeClock>();
        app.init_resource::<Light3dRuntimeState>();
        app.init_resource::<BinaryAssetHub>();

        let mut img_props = BTreeMap::new();
        img_props.insert(
            "imageSize".to_owned(),
            TwinPropValue::Vec3([3200.0, 3200.0, 0.0]),
        );
        img_props.insert(
            "imagePosition".to_owned(),
            TwinPropValue::Vec3([0.0, 0.0, -320.0]),
        );
        let img_node = TwinSceneNode {
            id: "gis-imagery-arcgis".to_owned(),
            name: "ArcGIS影像".to_owned(),
            kind: TwinNodeKind::GisImagery,
            visible: true,
            position: [0.0, 0.0, 0.0],
            scale: [12.0, 1.0, 12.0],
            extra_props: img_props,
            payload: Some(TwinNodePayload::GisImagery {
                provider: TwinGisImageryProvider::ArcGis,
                preset_id: Some("arcgis".to_owned()),
                url_template: None,
                wmts_layer: None,
                wmts_style: None,
                wmts_tile_matrix_set: None,
                asset_id: None,
                projection: TwinGisProjection::WebMercator,
                max_lod: 18,
                level0_tiles_x: 1,
                level0_tiles_y: 1,
                west_deg: -180.0,
                south_deg: -85.0,
                east_deg: 180.0,
                north_deg: 85.0,
                opacity: 1.0,
                brightness: 1.0,
                contrast: 1.0,
                hue: 0.0,
                saturation: 1.0,
                is_test_imagery: false,
            }),
            ..TwinSceneNode::default()
        };
        let terr_node = TwinSceneNode {
            id: "gis-terrain-cesium".to_owned(),
            name: "Cesium全球地形".to_owned(),
            kind: TwinNodeKind::GisTerrain,
            visible: true,
            position: [0.0, -2.5, -320.0],
            scale: [1.0, 1.0, 1.0],
            payload: Some(TwinNodePayload::GisTerrain {
                provider: TwinGisTerrainProvider::CesiumTerrain,
                preset_id: None,
                url: None,
                asset_id: None,
                flatten_zones: Vec::new(),
            }),
            ..TwinSceneNode::default()
        };

        let doc = CanvasDocument {
            mode: RenderMode::Editor,
            active_board: BoardLayerStack {
                id: "b-gis-live-patch".to_owned(),
                name: "GIS Live Patch".to_owned(),
                view: SceneView::Scene,
                camera: CameraPose::default(),
                settings: BoardSettings::default(),
                layers: Vec::new(),
                twin_scene_doc: Some(TwinSceneDocument {
                    nodes: vec![img_node, terr_node],
                    ..TwinSceneDocument::default()
                }),
            },
            foreboard: None,
            backboard: None,
            transition: None,
            active_role: digitaltwin_scene::ActiveRole::Board,
            selected_ids: Vec::new(),
            show_grid: false,
            show_rulers: false,
            zoom: ZoomMode::Fit,
            pan_offset: [0.0, 0.0],
        };

        let mut state = TwinSurfaceState::new(doc, FxHashMap::default(), FxHashMap::default(), 0.0);
        let mut revisions = SyncedRevisions::default();

        let run_sync = |app: &mut App, st: &TwinSurfaceState, revs: &mut SyncedRevisions| {
            let st_ptr = st as *const TwinSurfaceState as usize;
            let revs_ptr = revs as *mut SyncedRevisions as usize;
            app.world_mut()
                .run_system_once(
                    move |mut commands: Commands,
                          mut meshes: ResMut<Assets<Mesh>>,
                          mut materials: ResMut<Assets<StandardMaterial>>,
                          mut clouds: ResMut<Assets<LocalizedCloudMaterial>>,
                          mut registry: ResMut<NodeVisualRegistry>,
                          clock: Res<SceneRuntimeClock>,
                          light3d: Res<Light3dRuntimeState>,
                          hub: Res<BinaryAssetHub>,
                          existing: Query<(Entity, &TwinSceneEntity)>| {
                        // SAFETY: `st_ptr` points to the stack-local `TwinSurfaceState` borrowed
                        // immutably for the entire synchronous `run_system_once` invocation.
                        let st_ref = unsafe { &*(st_ptr as *const TwinSurfaceState) };
                        // SAFETY: `revs_ptr` points to the stack-local `SyncedRevisions` accessed
                        // exclusively by this single synchronous `run_system_once` invocation.
                        let revs_mut = unsafe { &mut *(revs_ptr as *mut SyncedRevisions) };
                        let mut cam_xf = Transform::default();
                        let mut cam = Camera::default();
                        sync_slot_3d_with_context(Scene3dSyncContext {
                            slot: 0,
                            state: st_ref,
                            window_logical_size: Vec2::new(800.0, 600.0),
                            window_phys_size: UVec2::new(800, 600),
                            scale_factor: 1.0,
                            clock: &clock,
                            light3d: &light3d,
                            weather_mods: SlotSurfaceModifiers::default(),
                            revisions: revs_mut,
                            commands: &mut commands,
                            meshes: &mut meshes,
                            materials: &mut materials,
                            local_cloud_materials: &mut clouds,
                            existing: &existing,
                            binary_hub: Some(&hub),
                            visual_registry: Some(&mut registry),
                            fx_diagnostics: None,
                            cam_transform: &mut cam_xf,
                            cam_component: &mut cam,
                        });
                    },
                )
                .expect("run sync");
            app.update();
            app.update();
        };

        run_sync(&mut app, &state, &mut revisions);

        // 1. Live-patch ArcGIS影像 position by +10m on X -> must NOT explode scale to [12, 1, 12]
        //    and must preserve its `imagePosition: [0, 0, -320]` offset.
        state
            .patch_3d_nodes(
                "",
                &[NodeLivePatch {
                    node_id: "gis-imagery-arcgis".to_owned(),
                    flags: NODE_PATCH_POSITION,
                    position: [10.0, 0.0, 0.0],
                    rotation_deg: [0.0; 3],
                    scale: [12.0, 1.0, 12.0],
                    visible: true,
                    opacity: 1.0,
                }],
            )
            .expect("patch imagery pos");
        run_sync(&mut app, &state, &mut revisions);
        let img_e = app
            .world()
            .resource::<NodeVisualRegistry>()
            .get(0, "gis-imagery-arcgis")
            .and_then(|r| r.root_entity)
            .expect("imagery entity");
        let img_tf = *app
            .world()
            .entity(img_e)
            .get::<Transform>()
            .expect("img tf");
        assert_eq!(
            img_tf.scale,
            Vec3::ONE,
            "GisImagery transform scale must stay Vec3::ONE after position patch"
        );
        assert!(
            (img_tf.translation.x - 10.0).abs() < 1e-3
                && (img_tf.translation.z + 320.0).abs() < 1e-3,
            "GisImagery translation must preserve imagePosition offset: got {:?}",
            img_tf.translation
        );

        // 2. Live-patch Cesium全球地形 visible = false -> terrain must be hidden/despawned across
        //    GisPlugin updates and ArcGIS影像 must undrape & become Inherited!
        state
            .patch_3d_nodes(
                "",
                &[NodeLivePatch {
                    node_id: "gis-terrain-cesium".to_owned(),
                    flags: NODE_PATCH_VISIBLE,
                    position: [0.0; 3],
                    rotation_deg: [0.0; 3],
                    scale: [1.0; 3],
                    visible: false,
                    opacity: 1.0,
                }],
            )
            .expect("hide terrain");
        run_sync(&mut app, &state, &mut revisions);

        let terr_ent_hidden = app
            .world()
            .resource::<NodeVisualRegistry>()
            .get(0, "gis-terrain-cesium")
            .and_then(|r| r.root_entity);
        assert!(
            terr_ent_hidden.is_none_or(|e| {
                app.world().entity(e).get::<Visibility>() == Some(&Visibility::Hidden)
                    && !app
                        .world()
                        .entity(e)
                        .get::<PendingGisTerrain>()
                        .expect("pending terrain")
                        .node_visible
            }),
            "GisTerrain must stay hidden/suppressed after patch_3d_nodes visible=false"
        );
        let img_e2 = app
            .world()
            .resource::<NodeVisualRegistry>()
            .get(0, "gis-imagery-arcgis")
            .and_then(|r| r.root_entity)
            .expect("imagery entity 2");
        assert_eq!(
            *app.world()
                .entity(img_e2)
                .get::<Visibility>()
                .expect("img vis"),
            Visibility::Inherited,
            "GisImagery must reveal when terrain is hidden"
        );
        assert!(
            app.world()
                .entity(img_e2)
                .get::<PendingImageryTile>()
                .expect("pending img")
                .layer_visible
        );

        // 3. Live-patch Cesium全球地形 back to visible = true -> terrain respawns & drapes imagery!
        state
            .patch_3d_nodes(
                "",
                &[NodeLivePatch {
                    node_id: "gis-terrain-cesium".to_owned(),
                    flags: NODE_PATCH_VISIBLE,
                    position: [0.0; 3],
                    rotation_deg: [0.0; 3],
                    scale: [1.0; 3],
                    visible: true,
                    opacity: 1.0,
                }],
            )
            .expect("show terrain");
        run_sync(&mut app, &state, &mut revisions);
        let terr_e3 = app
            .world()
            .resource::<NodeVisualRegistry>()
            .get(0, "gis-terrain-cesium")
            .and_then(|r| r.root_entity)
            .expect("restored terrain entity");
        assert_eq!(
            *app.world()
                .entity(terr_e3)
                .get::<Visibility>()
                .expect("terr vis 3"),
            Visibility::Inherited
        );
        let img_e3 = app
            .world()
            .resource::<NodeVisualRegistry>()
            .get(0, "gis-imagery-arcgis")
            .and_then(|r| r.root_entity)
            .expect("imagery entity 3");
        assert_eq!(
            *app.world()
                .entity(img_e3)
                .get::<Visibility>()
                .expect("img vis 3"),
            Visibility::Hidden,
            "GisImagery flat plane must re-hide once draped onto restored terrain"
        );
    }
}
