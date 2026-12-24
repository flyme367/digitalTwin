//! Volumetric spotlights, point lights, Tyndall god-ray meshes, and WebGPU/WebGL2 coordination (`F14.7`, `P29`, `P30`, `U8.3`).
//!
//! Note on Bevy `0.20.1`: `bevy::light::VolumetricLight` only generates volumetric shafts on
//! `DirectionalLight` (with `shadow_maps_enabled: true`), not `SpotLight` or `PointLight`, and
//! `VolumetricFog` requires WebGPU on Wasm. Accordingly, `SpotLight`/`PointLight` volumetric
//! Tyndall shafts render via additive translucent god-ray cone/halo meshes (`AlphaMode::Add`) on
//! both WebGPU and WebGL2 whenever `volumetric_god_ray && tyndall_intensity > 0.0`.

use bevy::{
    asset::{RenderAssetUsages, uuid_handle},
    camera::visibility::RenderLayers,
    light::{NotShadowCaster, NotShadowReceiver},
    mesh::{Indices, MeshVertexBufferLayoutRef, PrimitiveTopology},
    pbr::{MaterialPipeline, MaterialPipelineKey},
    prelude::*,
    render::render_resource::{
        AsBindGroup, RenderPipelineDescriptor, ShaderType, SpecializedMeshPipelineError,
    },
    shader::ShaderRef,
};
use digitaltwin_scene::{TwinNodeKind, TwinNodePayload, TwinSceneDocument, TwinSceneNode};
use bevy::platform::collections::HashMap;
use std::f32::consts::{FRAC_PI_2, TAU};

/// Internal shader handle for soft Fresnel volumetric Tyndall light shafts (`tyndall_beam.wgsl`).
pub const TYNDALL_BEAM_SHADER_HANDLE: Handle<Shader> =
    uuid_handle!("9c84e2a1-5b3d-4e72-89a4-61f0d3c8e419");

/// GPU uniform driving [`TyndallBeamMaterial`] (`tyndall_beam.wgsl`).
#[derive(ShaderType, Clone, Copy, Debug, PartialEq)]
pub struct TyndallBeamUniform {
    /// Linear RGBA `(r, g, b, peak_alpha)`.
    pub color: Vec4,
    /// `(rim_power, axial_falloff, is_cone, time_sec)`.
    pub params: Vec4,
}

/// Custom additive material for soft-edged volumetric `SpotLight` cones and `PointLight` halos.
#[derive(Asset, TypePath, AsBindGroup, Debug, Clone)]
pub struct TyndallBeamMaterial {
    /// Packed beam uniform parameters.
    #[uniform(0)]
    pub uniforms: TyndallBeamUniform,
}

impl Material for TyndallBeamMaterial {
    fn fragment_shader() -> ShaderRef {
        TYNDALL_BEAM_SHADER_HANDLE.into()
    }

    fn alpha_mode(&self) -> AlphaMode {
        AlphaMode::Add
    }

    fn enable_prepass() -> bool {
        false
    }

    fn enable_shadows() -> bool {
        false
    }

    fn specialize(
        _pipeline: &MaterialPipeline,
        descriptor: &mut RenderPipelineDescriptor,
        _layout: &MeshVertexBufferLayoutRef,
        _key: MaterialPipelineKey<Self>,
    ) -> Result<(), SpecializedMeshPipelineError> {
        descriptor.primitive.cull_mode = None;
        Ok(())
    }
}

/// Queued upgrade component converting volumetric light-shaft child meshes to [`TyndallBeamMaterial`]
/// when `RenderApp` is active (while remaining compatible with headless `StandardMaterial`-only tests).
#[derive(Component, Clone, Copy, Debug)]
pub struct PendingTyndallBeamUpgrade {
    color: Vec4,
    rim_power: f32,
    axial_falloff: f32,
    is_cone: bool,
}

use crate::{
    materials::{AoRegionHelperMesh, AoRegionHelperVolume},
    plotting::triggers::PlottingTriggerTarget,
    postfx::parse_hex_color,
    registry::NodeVisualRegistry,
    scene3d::{NodeSpawnContext, NodeSpawnOutcome, TwinSceneEntity},
};

use super::{FxDiagnosticCode, FxDiagnostics, prop_bool, prop_f32};

/// Marker on editor-only light fixture & influence-area helper meshes so Preview and `/publish/`
/// render pure physical illumination and volumetric shafts without floating studio bulb sockets.
#[derive(Component, Debug, Clone, Copy)]
pub struct FxLightEditorGizmo {
    /// Canvas slot index (`0..31`).
    pub slot: usize,
}

/// Runtime metadata component attached to FX `SpotLight` / `PointLight` entities for
/// camera-distance gating and rotation synchronization (`P29`, `P30`).
#[derive(Component, Debug, Clone)]
pub struct FxLightController {
    /// Canvas slot index (`0..31`).
    pub slot: usize,
    /// Light node ID.
    pub node_id: String,
    /// Maximum camera distance check in meters (`None` = always visible).
    pub max_camera_distance: Option<f32>,
    /// Whether this light is emitting under the current enabled/night/intensity state.
    pub active: bool,
    /// Whether this light's fixture and guide meshes remain visible in the scene (even when night-only in daytime).
    pub visible_in_scene: bool,
    /// Whether this light emits volumetric Tyndall god-rays.
    pub volumetric: bool,
    /// Whether rotation derives from parent node hierarchy (`sync-rotation`).
    pub sync_rotation: bool,
}

#[inline]
fn is_lights_folder(candidate: &TwinSceneNode) -> bool {
    candidate.id == "group-lights"
        || (!candidate.extra_props.is_empty()
            && (matches!(
                candidate.extra_props.get("folderRole"),
                Some(digitaltwin_scene::TwinPropValue::Str(s)) if s == "lights"
            ) || matches!(
                candidate.extra_props.get("kitPieceType"),
                Some(digitaltwin_scene::TwinPropValue::Str(s)) if s == "volumetric-layer"
            )))
}

#[inline]
fn lights_folder_enabled(folder: &TwinSceneNode) -> bool {
    folder.visible && prop_bool(folder, &["enable", "enabled"], true)
}

/// Resolves parent `灯光` (`volumetric-layer` / `group-lights`) folder settings for a light node.
///
/// Returns `(layer_enabled, gizmo_scale, show_affected_area)`.
#[must_use]
pub fn resolve_volumetric_layer_settings(
    doc: &TwinSceneDocument,
    node: &TwinSceneNode,
) -> (bool, f32, bool) {
    let direct_parent = node
        .parent_id
        .as_deref()
        .and_then(|pid| doc.nodes.iter().find(|n| n.id == pid))
        .filter(|p| is_lights_folder(p));
    let folder = direct_parent.or_else(|| {
        if prop_bool(node, &["isLibraryModel"], false) {
            None
        } else {
            doc.nodes.iter().find(|n| is_lights_folder(n))
        }
    });
    let Some(folder) = folder else {
        return (true, 1.0, false);
    };
    let layer_enabled = lights_folder_enabled(folder);
    let gizmo_scale = prop_f32(
        folder,
        &["light-gizmo-scaling", "auxScale", "gizmoScale"],
        1.0,
    )
    .clamp(0.05, 50.0);
    let show_affected_area = prop_bool(
        folder,
        &["affected-area", "showInfluenceArea", "show-influence-area"],
        false,
    );
    (layer_enabled, gizmo_scale, show_affected_area)
}

#[inline]
fn node_is_candidate_volumetric_light(node: &TwinSceneNode, is_night: bool) -> bool {
    if !node.visible || (node.night_only && !is_night) {
        return false;
    }
    match &node.payload {
        Some(TwinNodePayload::SpotLight {
            enabled,
            night_only,
            volumetric_god_ray,
            intensity,
            ..
        })
        | Some(TwinNodePayload::PointLight {
            enabled,
            night_only,
            volumetric_god_ray,
            intensity,
            ..
        }) => {
            *enabled
                && (!*night_only || is_night)
                && intensity.is_finite()
                && *intensity > 0.0
                && (*volumetric_god_ray
                    || prop_bool(node, &["volumetric-god-ray", "volumetricGodRay"], false)
                    || prop_f32(node, &["tyndall-intensity", "tyndallIntensity"], 0.0) > 0.0)
        }
        _ => {
            matches!(
                node.kind,
                TwinNodeKind::SpotLight | TwinNodeKind::PointLight
            ) && prop_bool(node, &["enabled", "enable"], true)
                && prop_bool(node, &["volumetric-god-ray", "volumetricGodRay"], false)
        }
    }
}

struct LightsFolderIndex<'a> {
    default_enabled: Option<bool>,
    by_id: HashMap<&'a str, (usize, bool)>,
}

/// Returns `true` when `doc` contains at least one enabled volumetric `SpotLight` or `PointLight`
/// allowed under the current `is_night` phase (`U8.3`).
#[must_use]
pub fn slot_has_active_volumetric_light(doc: &TwinSceneDocument, is_night: bool) -> bool {
    let mut folder_cache: Option<LightsFolderIndex<'_>> = None;
    for node in &doc.nodes {
        if !node_is_candidate_volumetric_light(node, is_night) {
            continue;
        }
        let folders = folder_cache.get_or_insert_with(|| {
            let mut default_enabled = None;
            let mut by_id: HashMap<&str, (usize, bool)> = HashMap::new();
            let mut max_folder_idx = 0_usize;
            for (idx, candidate) in doc.nodes.iter().enumerate() {
                if is_lights_folder(candidate) {
                    let enabled = lights_folder_enabled(candidate);
                    if default_enabled.is_none() {
                        default_enabled = Some(enabled);
                    }
                    by_id.entry(candidate.id.as_str()).or_insert_with(|| {
                        max_folder_idx = max_folder_idx.max(idx);
                        (idx, enabled)
                    });
                }
            }
            if !by_id.is_empty() && max_folder_idx > 0 {
                // Match `doc.nodes.iter().find(|n| n.id == pid).filter(is_lights_folder)`:
                // any earlier non-lights-folder node with the same ID shadows a later lights folder.
                for (idx, candidate) in doc.nodes[..max_folder_idx].iter().enumerate() {
                    if by_id
                        .get(candidate.id.as_str())
                        .is_some_and(|&(folder_idx, _)| idx < folder_idx)
                    {
                        by_id.remove(candidate.id.as_str());
                    }
                }
            }
            LightsFolderIndex {
                default_enabled,
                by_id,
            }
        });
        let layer_enabled = node
            .parent_id
            .as_deref()
            .and_then(|pid| folders.by_id.get(pid).map(|&(_, enabled)| enabled))
            .unwrap_or_else(|| {
                if prop_bool(node, &["isLibraryModel"], false) {
                    true
                } else {
                    folders.default_enabled.unwrap_or(true)
                }
            });
        if layer_enabled {
            return true;
        }
    }
    false
}

#[must_use]
fn build_z_frustum_mesh(
    segments: usize,
    z0: f32,
    r0: f32,
    z1: f32,
    r1: f32,
    cap_z0: bool,
    cap_z1: bool,
) -> Mesh {
    let segs = segments.max(8);
    let len_z = (z1 - z0).abs().max(0.001);
    let slope_sign = if z1 >= z0 { 1.0 } else { -1.0 };
    let dr = (r0 - r1) / len_z;

    let mut positions = Vec::with_capacity(segs * 2 + 4);
    let mut normals = Vec::with_capacity(segs * 2 + 4);
    let mut uvs = Vec::with_capacity(segs * 2 + 4);
    let mut indices = Vec::with_capacity(segs * 12);

    for i in 0..segs {
        let ang = (i as f32 / segs as f32) * TAU;
        let (c, s) = (ang.cos(), ang.sin());
        let n = Vec3::new(c, s, slope_sign * dr).normalize_or(Vec3::X);
        let u = i as f32 / segs as f32;

        positions.push([c * r0, s * r0, z0]);
        normals.push([n.x, n.y, n.z]);
        uvs.push([u, 0.0]);

        positions.push([c * r1, s * r1, z1]);
        normals.push([n.x, n.y, n.z]);
        uvs.push([u, 1.0]);
    }

    for i in 0..segs {
        let next = (i + 1) % segs;
        let a = (i * 2) as u32;
        let b = (next * 2) as u32;
        let c = a + 1;
        let d = b + 1;
        if z1 >= z0 {
            indices.extend_from_slice(&[a, b, c, b, d, c]);
        } else {
            indices.extend_from_slice(&[a, c, b, b, c, d]);
        }
    }

    let push_cap = |positions: &mut Vec<[f32; 3]>,
                    normals: &mut Vec<[f32; 3]>,
                    uvs: &mut Vec<[f32; 2]>,
                    indices: &mut Vec<u32>,
                    z: f32,
                    r: f32,
                    nz: f32| {
        if r <= 0.0005 {
            return;
        }
        let center_idx = positions.len() as u32;
        positions.push([0.0, 0.0, z]);
        normals.push([0.0, 0.0, nz]);
        uvs.push([0.5, 0.5]);
        let ring_start = positions.len() as u32;
        for i in 0..segs {
            let ang = (i as f32 / segs as f32) * TAU;
            let (c, s) = (ang.cos(), ang.sin());
            positions.push([c * r, s * r, z]);
            normals.push([0.0, 0.0, nz]);
            uvs.push([0.5 + 0.5 * c, 0.5 + 0.5 * s]);
        }
        for i in 0..segs {
            let next = (i + 1) % segs;
            let v1 = ring_start + i as u32;
            let v2 = ring_start + next as u32;
            if nz >= 0.0 {
                indices.extend_from_slice(&[center_idx, v1, v2]);
            } else {
                indices.extend_from_slice(&[center_idx, v2, v1]);
            }
        }
    };

    if cap_z0 {
        let nz = if z0 <= z1 { -1.0 } else { 1.0 };
        push_cap(
            &mut positions,
            &mut normals,
            &mut uvs,
            &mut indices,
            z0,
            r0,
            nz,
        );
    }
    if cap_z1 {
        let nz = if z1 >= z0 { 1.0 } else { -1.0 };
        push_cap(
            &mut positions,
            &mut normals,
            &mut uvs,
            &mut indices,
            z1,
            r1,
            nz,
        );
    }

    let mut mesh = Mesh::new(
        PrimitiveTopology::TriangleList,
        RenderAssetUsages::default(),
    );
    mesh.insert_attribute(Mesh::ATTRIBUTE_POSITION, positions);
    mesh.insert_attribute(Mesh::ATTRIBUTE_NORMAL, normals);
    mesh.insert_attribute(Mesh::ATTRIBUTE_UV_0, uvs);
    mesh.insert_indices(Indices::U32(indices));
    mesh
}

#[must_use]
fn build_tyndall_beam_cone_mesh(
    range_m: f32,
    top_radius: f32,
    bottom_radius: f32,
    peak_alpha: f32,
) -> Mesh {
    let segments: usize = 48;
    let rings: usize = 20;
    let r0 = top_radius.max(0.05);
    let r1 = bottom_radius.max(r0 + 0.15);
    let len = range_m.max(1.0);
    let z_start = -0.04_f32;
    let ring_stride = rings + 1;
    let dr_dz = (r1 - r0) / len;

    let mut positions = Vec::with_capacity(segments * ring_stride);
    let mut normals = Vec::with_capacity(segments * ring_stride);
    let mut uvs = Vec::with_capacity(segments * ring_stride);
    let mut colors = Vec::with_capacity(segments * ring_stride);
    let mut indices = Vec::with_capacity(segments * rings * 6);

    for i in 0..segments {
        let ang = (i as f32 / segments as f32) * TAU;
        let (c, s) = (ang.cos(), ang.sin());
        let n = Vec3::new(c, s, dr_dz).normalize_or(Vec3::X);
        let u = i as f32 / segments as f32;
        for step in 0..=rings {
            let t = step as f32 / rings as f32;
            let r = r0 + (r1 - r0) * t;
            let z = z_start - len * t;
            let aperture_fade = (t / 0.018).clamp(0.0, 1.0);
            let smooth_in = aperture_fade * aperture_fade * (3.0 - 2.0 * aperture_fade);
            let source_core = 1.0 + 0.45 * (-t * 4.5).exp();
            let alpha =
                (peak_alpha * smooth_in * source_core * (1.0 - t).powf(1.55)).clamp(0.0, 1.0);
            positions.push([c * r, s * r, z]);
            normals.push([n.x, n.y, n.z]);
            uvs.push([u, t]);
            colors.push([1.0, 1.0, 1.0, alpha]);
        }
    }

    for i in 0..segments {
        let next = (i + 1) % segments;
        for step in 0..rings {
            let a = (i * ring_stride + step) as u32;
            let b = (next * ring_stride + step) as u32;
            let c = a + 1;
            let d = b + 1;
            indices.extend_from_slice(&[a, c, b, b, c, d]);
        }
    }

    let mut mesh = Mesh::new(
        PrimitiveTopology::TriangleList,
        RenderAssetUsages::default(),
    );
    mesh.insert_attribute(Mesh::ATTRIBUTE_POSITION, positions);
    mesh.insert_attribute(Mesh::ATTRIBUTE_NORMAL, normals);
    mesh.insert_attribute(Mesh::ATTRIBUTE_UV_0, uvs);
    mesh.insert_attribute(Mesh::ATTRIBUTE_COLOR, colors);
    mesh.insert_indices(Indices::U32(indices));
    mesh
}

#[allow(clippy::too_many_arguments)]
fn spawn_light_child_ext(
    ctx: &mut NodeSpawnContext<'_, '_, '_>,
    root_e: Entity,
    mesh: Mesh,
    mat: StandardMaterial,
    transform: Transform,
    editor_only_gizmo: bool,
) -> Entity {
    let vis = if editor_only_gizmo
        && ctx
            .visual_registry
            .slot_interaction(ctx.slot)
            .is_some_and(|snap| !snap.is_editor)
    {
        Visibility::Hidden
    } else {
        Visibility::Inherited
    };
    let mut ecmd = ctx.commands.spawn((
        Mesh3d(ctx.meshes.add(mesh)),
        MeshMaterial3d(ctx.materials.add(mat)),
        transform,
        vis,
        ctx.render_layer.clone(),
        NotShadowCaster,
        NotShadowReceiver,
        AoRegionHelperMesh,
        TwinSceneEntity {
            slot: ctx.slot,
            layer_id: ctx.node.id.clone(),
            is_root: false,
        },
        ChildOf(root_e),
    ));
    if editor_only_gizmo {
        ecmd.insert(FxLightEditorGizmo { slot: ctx.slot });
    }
    let child_e = ecmd.id();
    ctx.visual_registry
        .register_child(ctx.slot, &ctx.node.id, child_e);
    child_e
}

#[allow(clippy::too_many_arguments)]
fn spawn_light_child(
    ctx: &mut NodeSpawnContext<'_, '_, '_>,
    root_e: Entity,
    mesh: Mesh,
    mat: StandardMaterial,
    transform: Transform,
) -> Entity {
    spawn_light_child_ext(ctx, root_e, mesh, mat, transform, false)
}

fn resolve_distance_check(node: &TwinSceneNode) -> Option<f32> {
    if let Some(dc) = &node.distance_check
        && dc.enabled
        && dc.far_m.is_finite()
        && dc.far_m > 0.0
    {
        return Some(dc.far_m);
    }
    let prop_dist = prop_f32(
        node,
        &[
            "camera-distance-check",
            "cameraDistanceCheck",
            "maxDistance",
        ],
        0.0,
    );
    (prop_dist > 0.0).then_some(prop_dist)
}

/// Computes an atmospheric Tyndall scattering gain multiplier (`1.0..=1.85`) from active rain/snow
/// weather wetness and height/volumetric fog density (`在雨天、雾天等场景中调高丁达尔效应可以增加真实感`).
#[must_use]
pub fn compute_weather_tyndall_multiplier(
    weather_mods: &crate::env::SlotSurfaceModifiers,
    fog: &digitaltwin_scene::TwinFogSettings,
) -> f32 {
    let wetness_boost = if weather_mods.wetness.is_finite() {
        weather_mods.wetness.clamp(0.0, 1.0) * 0.42
    } else {
        0.0
    };
    let snow_boost = if weather_mods.snow_cover.is_finite() {
        weather_mods.snow_cover.clamp(0.0, 1.0) * 0.22
    } else {
        0.0
    };
    let fog_boost = if fog.enabled {
        let dens = if fog.density.is_finite() {
            (fog.density * 250.0).clamp(0.0, 1.0)
        } else {
            0.0
        };
        let vol = if fog.volumetric_enabled { 0.15 } else { 0.0 };
        (dens * 0.45 + vol).clamp(0.0, 0.55)
    } else {
        0.0
    };
    (1.0 + wetness_boost.max(snow_boost) + fog_boost).clamp(1.0, 1.85)
}

/// Spawns a volumetric or standard `SpotLight` node (`F14.7`, `P29`, `P30`).
pub fn spawn_spot_light_node(
    ctx: &mut NodeSpawnContext<'_, '_, '_>,
    diagnostics: Option<&mut FxDiagnostics>,
) -> NodeSpawnOutcome {
    let Some(TwinNodePayload::SpotLight {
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
    }) = &ctx.node.payload
    else {
        return NodeSpawnOutcome::FallbackProxy;
    };

    let range = if range_m.is_finite() && *range_m > 0.1 {
        *range_m
    } else {
        if let Some(diag) = diagnostics {
            diag.record(
                ctx.slot,
                &ctx.node.id,
                FxDiagnosticCode::LightInvalidRange,
                format!(
                    "SpotLight '{}' has non-positive range {}; clamping to 50m",
                    ctx.node.id, range_m
                ),
            );
        }
        50.0
    };

    let (layer_enabled, gizmo_scale, show_affected_area) =
        resolve_volumetric_layer_settings(ctx.twin_doc, ctx.node);
    let safe_intensity = if intensity.is_finite() {
        *intensity
    } else {
        0.0
    };
    let node_enabled = layer_enabled && ctx.node.visible && *enabled;
    let active = node_enabled
        && !((ctx.node.night_only || *night_only) && !ctx.is_night)
        && safe_intensity > 0.0;
    let light_col = parse_hex_color(color).unwrap_or(Color::WHITE);
    let sync_rotation = prop_bool(ctx.node, &["sync-rotation", "syncRotation"], true);
    let tyndall_intensity = prop_f32(
        ctx.node,
        &["tyndall-intensity", "tyndallIntensity"],
        if *volumetric_god_ray { 1.0 } else { 0.0 },
    );
    let volumetric = *volumetric_god_ray || tyndall_intensity > 0.0;
    // Physically calibrated for EV100 = 9.7 exposure so default `intensity = 1, range = 10` at `y = 8m`
    // casts a vivid illumination pool while colored spotlights retain rich hue saturation without clipping to pure white.
    let ref_dist = (range * 0.55).clamp(2.0, 75.0);
    let lumens = (safe_intensity * 42_000.0 * ref_dist * ref_dist).clamp(0.0, 28_000_000.0);
    let safe_cone_radius = if cone_radius.is_finite() {
        (*cone_radius).max(0.2)
    } else {
        5.0
    };
    let safe_light_radius = if light_radius.is_finite() {
        light_radius.clamp(0.01, 20.0)
    } else {
        0.5
    };
    let outer_angle = (safe_cone_radius / range.max(1.0))
        .atan()
        .clamp(0.05, FRAC_PI_2 - 0.05);
    let inner_ratio = (safe_light_radius / safe_cone_radius.max(0.2)).clamp(0.10, 0.85);
    let inner_angle = outer_angle * (0.20 + 0.45 * inner_ratio);

    let mut local_tf = ctx.local_transform;
    if sync_rotation {
        // Bevy SpotLight points along local `-Z`; align default `[0,0,0]` node rotation to `-Y`.
        local_tf.rotation *= Quat::from_rotation_x(-FRAC_PI_2);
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
        local_tf.rotation = Transform::from_translation(Vec3::ZERO)
            .looking_to(dir, up)
            .rotation;
    }

    let mut ecmd = ctx.commands.spawn((
        SpotLight {
            color: light_col,
            intensity: if active { lumens } else { 0.0 },
            range,
            radius: safe_light_radius,
            shadow_maps_enabled: active && shadow_strength.is_finite() && *shadow_strength > 0.01,
            outer_angle,
            inner_angle,
            ..default()
        },
        local_tf,
        if node_enabled {
            Visibility::Inherited
        } else {
            Visibility::Hidden
        },
        ctx.render_layer.clone(),
        TwinSceneEntity {
            slot: ctx.slot,
            layer_id: ctx.node.id.clone(),
            is_root: true,
        },
        FxLightController {
            slot: ctx.slot,
            node_id: ctx.node.id.clone(),
            max_camera_distance: resolve_distance_check(ctx.node),
            active,
            visible_in_scene: node_enabled,
            volumetric,
            sync_rotation,
        },
    ));
    if let Some(parent) = ctx.parent_entity {
        ecmd.insert(ChildOf(parent));
    }
    crate::plotting::attach_trigger_target_if_needed(&mut ecmd, ctx.slot, "", ctx.node);

    let root_e = ecmd.id();
    ctx.visual_registry
        .register_root(ctx.slot, &ctx.node.id, root_e);

    let lin = light_col.to_linear();
    let hide_fixture = prop_bool(ctx.node, &["isLibraryModel", "hideLightFixture"], false);
    if !hide_fixture {
        // 3D spotlight lamp fixture gizmo (`spot_gizmo.glb` parity: heatsink cap, flared shade, glowing lens).
        let fixture_tf = Transform::from_scale(Vec3::splat(gizmo_scale));
        let shade_mat = StandardMaterial {
            base_color: Color::srgb(0.21, 0.25, 0.32),
            metallic: 0.76,
            perceptual_roughness: 0.32,
            cull_mode: None,
            ..default()
        };
        let tail_mat = StandardMaterial {
            base_color: Color::srgb(0.14, 0.16, 0.21),
            metallic: 0.82,
            perceptual_roughness: 0.38,
            ..default()
        };
        let lens_emissive_gain = if active { 2.2 } else { 0.2 };
        let lens_mat = StandardMaterial {
            base_color: light_col,
            emissive: LinearRgba::new(
                lin.red * lens_emissive_gain,
                lin.green * lens_emissive_gain,
                lin.blue * lens_emissive_gain,
                1.0,
            ),
            unlit: true,
            ..default()
        };
        spawn_light_child_ext(
            ctx,
            root_e,
            build_z_frustum_mesh(24, 0.08, 0.14, 0.26, 0.13, true, true),
            tail_mat,
            fixture_tf,
            true,
        );
        spawn_light_child_ext(
            ctx,
            root_e,
            build_z_frustum_mesh(24, -0.09, 0.25, 0.08, 0.14, false, false),
            shade_mat,
            fixture_tf,
            true,
        );
        spawn_light_child_ext(
            ctx,
            root_e,
            build_z_frustum_mesh(24, -0.06, 0.215, -0.035, 0.215, true, false),
            lens_mat,
            fixture_tf,
            true,
        );
        if show_affected_area && layer_enabled {
            let guide_mat = StandardMaterial {
                base_color: Color::linear_rgba(lin.red, lin.green, lin.blue, 0.14),
                emissive: LinearRgba::new(lin.red * 0.28, lin.green * 0.28, lin.blue * 0.28, 1.0),
                unlit: true,
                cull_mode: None,
                alpha_mode: AlphaMode::Blend,
                ..default()
            };
            spawn_light_child_ext(
                ctx,
                root_e,
                build_z_frustum_mesh(
                    32,
                    -0.04,
                    safe_light_radius.max(0.1),
                    -range,
                    safe_cone_radius,
                    false,
                    false,
                ),
                guide_mat,
                Transform::IDENTITY,
                true,
            );
        }
    }

    if active && volumetric && tyndall_intensity > 0.0 {
        let base_r0 = safe_light_radius.clamp(0.12, 3.0);
        let base_r1 = safe_cone_radius.max(0.5);
        let parent_rot = ctx.world_transform.rotation * ctx.local_transform.rotation.inverse();
        let world_beam_dir =
            (parent_rot * local_tf.rotation * Vec3::NEG_Z).normalize_or(Vec3::NEG_Y);
        let world_y = ctx.world_transform.translation.y;
        let (cone_len, cone_end_r) =
            if world_y.is_finite() && world_y > 0.35 && world_beam_dir.y < -0.20 {
                let ground_reach = world_y / (-world_beam_dir.y);
                if ground_reach < range {
                    let clipped = (ground_reach + 0.30).clamp(1.0, range);
                    let end_r = base_r0 + (base_r1 - base_r0) * (clipped / range.max(1.0));
                    (clipped, end_r.max(base_r0 + 0.15))
                } else {
                    (range, base_r1)
                }
            } else {
                (range, base_r1)
            };
        let weather_mult =
            compute_weather_tyndall_multiplier(&ctx.weather_mods, &ctx.twin_doc.sky.fog);
        let tyndall_gain = tyndall_intensity.clamp(0.0, 5.0).powf(0.85) * 0.52 * weather_mult;
        let ray_mat_base = StandardMaterial {
            base_color: Color::linear_rgba(lin.red, lin.green, lin.blue, 1.0),
            emissive: LinearRgba::new(lin.red * 0.45, lin.green * 0.45, lin.blue * 0.45, 1.0),
            unlit: true,
            cull_mode: None,
            alpha_mode: AlphaMode::Add,
            ..default()
        };

        for (r0_scale, r1_scale, layer_weight, rim_pow) in [
            (1.0_f32, 1.0_f32, 0.11_f32, 2.5_f32),
            (0.70, 0.72, 0.17, 2.1),
            (0.38, 0.42, 0.25, 1.7),
        ] {
            let peak_alpha = (layer_weight * tyndall_gain).clamp(0.02, 0.44);
            let cone_mesh = build_tyndall_beam_cone_mesh(
                cone_len,
                base_r0 * r0_scale,
                cone_end_r * r1_scale,
                peak_alpha,
            );
            let beam_e = spawn_light_child(
                ctx,
                root_e,
                cone_mesh,
                ray_mat_base.clone(),
                Transform::IDENTITY,
            );
            ctx.commands
                .entity(beam_e)
                .insert(PendingTyndallBeamUpgrade {
                    color: Vec4::new(lin.red, lin.green, lin.blue, peak_alpha),
                    rim_power: rim_pow,
                    axial_falloff: 1.45,
                    is_cone: true,
                });
        }

        let mouth_r = (base_r0 * 0.24).clamp(0.08, 0.28);
        let mouth_mesh = Sphere::new(mouth_r).mesh().uv(18, 10);
        let mouth_alpha = (0.12 * tyndall_gain).clamp(0.02, 0.20);
        let mouth_e = spawn_light_child(
            ctx,
            root_e,
            mouth_mesh,
            StandardMaterial {
                base_color: Color::linear_rgba(lin.red, lin.green, lin.blue, mouth_alpha),
                emissive: LinearRgba::new(lin.red * 0.55, lin.green * 0.55, lin.blue * 0.55, 1.0),
                unlit: true,
                cull_mode: None,
                alpha_mode: AlphaMode::Add,
                ..default()
            },
            Transform::from_xyz(0.0, 0.0, -0.03),
        );
        ctx.commands
            .entity(mouth_e)
            .insert(PendingTyndallBeamUpgrade {
                color: Vec4::new(lin.red, lin.green, lin.blue, mouth_alpha),
                rim_power: 2.8,
                axial_falloff: 1.0,
                is_cone: false,
            });
    }

    NodeSpawnOutcome::Handled
}

/// Spawns a `PointLight` node with optional volumetric glow (`F14.7`, `P29`, `P30`).
pub fn spawn_point_light_node(
    ctx: &mut NodeSpawnContext<'_, '_, '_>,
    diagnostics: Option<&mut FxDiagnostics>,
) -> NodeSpawnOutcome {
    let Some(TwinNodePayload::PointLight {
        enabled,
        night_only,
        intensity,
        volumetric_god_ray,
        shadow_strength,
        color,
        range_m,
    }) = &ctx.node.payload
    else {
        return NodeSpawnOutcome::FallbackProxy;
    };

    let range = if range_m.is_finite() && *range_m > 0.1 {
        *range_m
    } else {
        if let Some(diag) = diagnostics {
            diag.record(
                ctx.slot,
                &ctx.node.id,
                FxDiagnosticCode::LightInvalidRange,
                format!(
                    "PointLight '{}' has non-positive range {}; clamping to 30m",
                    ctx.node.id, range_m
                ),
            );
        }
        30.0
    };

    let (layer_enabled, gizmo_scale, show_affected_area) =
        resolve_volumetric_layer_settings(ctx.twin_doc, ctx.node);
    let safe_intensity = if intensity.is_finite() {
        *intensity
    } else {
        0.0
    };
    let node_enabled = layer_enabled && ctx.node.visible && *enabled;
    let active = node_enabled
        && !((ctx.node.night_only || *night_only) && !ctx.is_night)
        && safe_intensity > 0.0;
    let light_col = parse_hex_color(color).unwrap_or(Color::WHITE);
    let tyndall_intensity = prop_f32(
        ctx.node,
        &["tyndall-intensity", "tyndallIntensity"],
        if *volumetric_god_ray { 1.0 } else { 0.0 },
    );
    let volumetric = *volumetric_god_ray || tyndall_intensity > 0.0;
    // Physically calibrated for EV100 = 9.7 exposure + surface clearance when resting at `y ≈ 0`
    // so default `[0, 0, 0]` point lights illuminate flat floors/rooftops with `N · L > 0`.
    let ref_dist = (range * 0.35).clamp(1.6, 60.0);
    let lumens = (safe_intensity * 28_800.0 * ref_dist * ref_dist).clamp(0.0, 35_000_000.0);
    let mut local_tf = ctx.local_transform;
    if local_tf.translation.y.abs() < 0.08 {
        local_tf.translation.y += 0.36;
    }

    let mut ecmd = ctx.commands.spawn((
        PointLight {
            color: light_col,
            intensity: if active { lumens } else { 0.0 },
            range,
            radius: prop_f32(ctx.node, &["light-radius", "lightRadius"], 0.5).clamp(0.05, 10.0),
            shadow_maps_enabled: active && shadow_strength.is_finite() && *shadow_strength > 0.01,
            ..default()
        },
        local_tf,
        if node_enabled {
            Visibility::Inherited
        } else {
            Visibility::Hidden
        },
        ctx.render_layer.clone(),
        TwinSceneEntity {
            slot: ctx.slot,
            layer_id: ctx.node.id.clone(),
            is_root: true,
        },
        FxLightController {
            slot: ctx.slot,
            node_id: ctx.node.id.clone(),
            max_camera_distance: resolve_distance_check(ctx.node),
            active,
            visible_in_scene: node_enabled,
            volumetric,
            sync_rotation: true,
        },
    ));
    if let Some(parent) = ctx.parent_entity {
        ecmd.insert(ChildOf(parent));
    }
    crate::plotting::attach_trigger_target_if_needed(&mut ecmd, ctx.slot, "", ctx.node);

    let root_e = ecmd.id();
    ctx.visual_registry
        .register_root(ctx.slot, &ctx.node.id, root_e);

    // 3D point light bulb gizmo (`point_gizmo.glb` parity: metal screw socket + filament core + glass envelope).
    let lin = light_col.to_linear();
    let socket_mat = StandardMaterial {
        base_color: Color::srgb(0.48, 0.52, 0.58),
        metallic: 0.85,
        perceptual_roughness: 0.30,
        ..default()
    };
    let core_gain = if active { 2.6 } else { 0.25 };
    let core_mat = StandardMaterial {
        base_color: Color::srgb(1.0, 0.98, 0.92),
        emissive: LinearRgba::new(
            (lin.red * 0.7 + 0.3) * core_gain,
            (lin.green * 0.7 + 0.3) * core_gain,
            (lin.blue * 0.7 + 0.3) * core_gain,
            1.0,
        ),
        unlit: true,
        ..default()
    };
    let glass_mat = StandardMaterial {
        base_color: Color::linear_rgba(
            lin.red * 0.4 + 0.6,
            lin.green * 0.4 + 0.6,
            lin.blue * 0.4 + 0.6,
            0.38,
        ),
        metallic: 0.05,
        perceptual_roughness: 0.12,
        alpha_mode: AlphaMode::Blend,
        ..default()
    };
    let fixture_tf = Transform::from_scale(Vec3::splat(gizmo_scale));
    spawn_light_child_ext(
        ctx,
        root_e,
        Mesh::from(Cylinder::new(0.085, 0.14)),
        socket_mat,
        Transform::from_xyz(0.0, 0.22 * gizmo_scale, 0.0).with_scale(Vec3::splat(gizmo_scale)),
        true,
    );
    spawn_light_child_ext(
        ctx,
        root_e,
        Sphere::new(0.11).mesh().uv(20, 12),
        core_mat,
        fixture_tf,
        true,
    );
    spawn_light_child_ext(
        ctx,
        root_e,
        Sphere::new(0.18).mesh().uv(24, 14),
        glass_mat,
        fixture_tf,
        true,
    );
    if show_affected_area && layer_enabled {
        let guide_mat = StandardMaterial {
            base_color: Color::linear_rgba(lin.red, lin.green, lin.blue, 0.12),
            emissive: LinearRgba::new(lin.red * 0.24, lin.green * 0.24, lin.blue * 0.24, 1.0),
            unlit: true,
            cull_mode: None,
            alpha_mode: AlphaMode::Blend,
            ..default()
        };
        spawn_light_child_ext(
            ctx,
            root_e,
            Sphere::new(range).mesh().uv(28, 16),
            guide_mat,
            Transform::IDENTITY,
            true,
        );
    }

    if active && volumetric && tyndall_intensity > 0.0 {
        let weather_mult =
            compute_weather_tyndall_multiplier(&ctx.weather_mods, &ctx.twin_doc.sky.fog);
        let max_halo = (range * 0.22).clamp(0.65, 6.5)
            * (0.75 + 0.15 * tyndall_intensity.clamp(0.0, 4.0))
            * (1.0 + (weather_mult - 1.0) * 0.25);
        let halo_gain = tyndall_intensity.clamp(0.0, 5.0).powf(0.85) * 0.65 * weather_mult;
        for (radius_factor, alpha_weight) in [
            (0.18_f32, 0.24_f32),
            (0.40, 0.12),
            (0.68, 0.06),
            (1.0, 0.025),
        ] {
            let shell_r = (max_halo * radius_factor).max(0.2);
            let shell_mesh = Sphere::new(shell_r).mesh().uv(28, 16);
            let alpha = (alpha_weight * halo_gain).clamp(0.015, 0.35);
            let halo_e = spawn_light_child(
                ctx,
                root_e,
                shell_mesh,
                StandardMaterial {
                    base_color: Color::linear_rgba(lin.red, lin.green, lin.blue, alpha),
                    emissive: LinearRgba::new(
                        lin.red * 0.45,
                        lin.green * 0.45,
                        lin.blue * 0.45,
                        1.0,
                    ),
                    unlit: true,
                    cull_mode: None,
                    alpha_mode: AlphaMode::Add,
                    ..default()
                },
                Transform::IDENTITY,
            );
            ctx.commands
                .entity(halo_e)
                .insert(PendingTyndallBeamUpgrade {
                    color: Vec4::new(lin.red, lin.green, lin.blue, alpha),
                    rim_power: 2.9,
                    axial_falloff: 1.0,
                    is_cone: false,
                });
        }
    }

    NodeSpawnOutcome::Handled
}

/// Promotes volumetric light-shaft child entities to [`TyndallBeamMaterial`] and animates air-dust time.
pub fn promote_and_animate_tyndall_beams(
    mut commands: Commands,
    time: Option<Res<Time>>,
    beam_materials: Option<ResMut<Assets<TyndallBeamMaterial>>>,
    pending_q: Query<(Entity, &PendingTyndallBeamUpgrade)>,
    active_beams_q: Query<&MeshMaterial3d<TyndallBeamMaterial>>,
) {
    let Some(mut mats) = beam_materials else {
        return;
    };
    let t_sec = time.map_or(0.0, |t| t.elapsed_secs());
    for (entity, pending) in &pending_q {
        let handle = mats.add(TyndallBeamMaterial {
            uniforms: TyndallBeamUniform {
                color: pending.color,
                params: Vec4::new(
                    pending.rim_power,
                    pending.axial_falloff,
                    if pending.is_cone { 1.0 } else { 0.0 },
                    t_sec,
                ),
            },
        });
        commands
            .entity(entity)
            .remove::<MeshMaterial3d<StandardMaterial>>()
            .remove::<PendingTyndallBeamUpgrade>()
            .insert(MeshMaterial3d(handle));
    }
    for mat_h in &active_beams_q {
        if let Some(mut mat) = mats.get_mut(&mat_h.0)
            && (mat.uniforms.params.w - t_sec).abs() > 1e-3
        {
            mat.uniforms.params.w = t_sec;
        }
    }
}

/// Queues a zero-despawn in-place update on an existing `SpotLight` or `PointLight` root `entity`,
/// preserving `entity` and keeping the rest of the 3D scene completely untouched (`0` flicker).
#[allow(clippy::too_many_lines)]
pub fn queue_light_node_in_place_update(
    entity: Entity,
    ctx: &mut NodeSpawnContext<'_, '_, '_>,
) -> bool {
    let old_children = ctx
        .visual_registry
        .get(ctx.slot, &ctx.node.id)
        .map(|r| r.child_entities.clone())
        .unwrap_or_default();
    for old_child in old_children {
        ctx.commands.entity(old_child).despawn();
    }
    ctx.visual_registry
        .set_children(ctx.slot, &ctx.node.id, Vec::new());

    match &ctx.node.payload {
        Some(TwinNodePayload::SpotLight {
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
        }) => {
            let range = if range_m.is_finite() && *range_m > 0.1 {
                *range_m
            } else {
                50.0
            };
            let (layer_enabled, gizmo_scale, show_affected_area) =
                resolve_volumetric_layer_settings(ctx.twin_doc, ctx.node);
            let safe_intensity = if intensity.is_finite() {
                *intensity
            } else {
                0.0
            };
            let node_enabled = layer_enabled && ctx.node.visible && *enabled;
            let active = node_enabled
                && !((ctx.node.night_only || *night_only) && !ctx.is_night)
                && safe_intensity > 0.0;
            let light_col = parse_hex_color(color).unwrap_or(Color::WHITE);
            let sync_rotation = prop_bool(ctx.node, &["sync-rotation", "syncRotation"], true);
            let tyndall_intensity = prop_f32(
                ctx.node,
                &["tyndall-intensity", "tyndallIntensity"],
                if *volumetric_god_ray { 1.0 } else { 0.0 },
            );
            let volumetric = *volumetric_god_ray || tyndall_intensity > 0.0;
            let ref_dist = (range * 0.55).clamp(2.0, 75.0);
            let lumens = (safe_intensity * 42_000.0 * ref_dist * ref_dist).clamp(0.0, 28_000_000.0);
            let safe_cone_radius = if cone_radius.is_finite() {
                (*cone_radius).max(0.2)
            } else {
                5.0
            };
            let safe_light_radius = if light_radius.is_finite() {
                light_radius.clamp(0.01, 20.0)
            } else {
                0.5
            };
            let outer_angle = (safe_cone_radius / range.max(1.0))
                .atan()
                .clamp(0.05, FRAC_PI_2 - 0.05);
            let inner_ratio = (safe_light_radius / safe_cone_radius.max(0.2)).clamp(0.10, 0.85);
            let inner_angle = outer_angle * (0.20 + 0.45 * inner_ratio);

            let mut local_tf = ctx.local_transform;
            if sync_rotation {
                local_tf.rotation *= Quat::from_rotation_x(-FRAC_PI_2);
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
                local_tf.rotation = Transform::from_translation(Vec3::ZERO)
                    .looking_to(dir, up)
                    .rotation;
            }

            {
                let mut ecmd = ctx.commands.entity(entity);
                ecmd.remove::<PlottingTriggerTarget>();
                ecmd.insert((
                    SpotLight {
                        color: light_col,
                        intensity: if active { lumens } else { 0.0 },
                        range,
                        radius: safe_light_radius,
                        shadow_maps_enabled: active
                            && shadow_strength.is_finite()
                            && *shadow_strength > 0.01,
                        outer_angle,
                        inner_angle,
                        ..default()
                    },
                    local_tf,
                    if node_enabled {
                        Visibility::Inherited
                    } else {
                        Visibility::Hidden
                    },
                    FxLightController {
                        slot: ctx.slot,
                        node_id: ctx.node.id.clone(),
                        max_camera_distance: resolve_distance_check(ctx.node),
                        active,
                        visible_in_scene: node_enabled,
                        volumetric,
                        sync_rotation,
                    },
                ));
                crate::plotting::attach_trigger_target_if_needed(&mut ecmd, ctx.slot, "", ctx.node);
            }

            let lin = light_col.to_linear();
            let hide_fixture = prop_bool(ctx.node, &["isLibraryModel", "hideLightFixture"], false);
            if !hide_fixture {
                let fixture_tf = Transform::from_scale(Vec3::splat(gizmo_scale));
                let shade_mat = StandardMaterial {
                    base_color: Color::srgb(0.21, 0.25, 0.32),
                    metallic: 0.76,
                    perceptual_roughness: 0.32,
                    cull_mode: None,
                    ..default()
                };
                let tail_mat = StandardMaterial {
                    base_color: Color::srgb(0.14, 0.16, 0.21),
                    metallic: 0.82,
                    perceptual_roughness: 0.38,
                    ..default()
                };
                let lens_emissive_gain = if active { 2.2 } else { 0.2 };
                let lens_mat = StandardMaterial {
                    base_color: light_col,
                    emissive: LinearRgba::new(
                        lin.red * lens_emissive_gain,
                        lin.green * lens_emissive_gain,
                        lin.blue * lens_emissive_gain,
                        1.0,
                    ),
                    unlit: true,
                    ..default()
                };
                spawn_light_child_ext(
                    ctx,
                    entity,
                    build_z_frustum_mesh(24, 0.08, 0.14, 0.26, 0.13, true, true),
                    tail_mat,
                    fixture_tf,
                    true,
                );
                spawn_light_child_ext(
                    ctx,
                    entity,
                    build_z_frustum_mesh(24, -0.09, 0.25, 0.08, 0.14, false, false),
                    shade_mat,
                    fixture_tf,
                    true,
                );
                spawn_light_child_ext(
                    ctx,
                    entity,
                    build_z_frustum_mesh(24, -0.06, 0.215, -0.035, 0.215, true, false),
                    lens_mat,
                    fixture_tf,
                    true,
                );
                if show_affected_area && layer_enabled {
                    let guide_mat = StandardMaterial {
                        base_color: Color::linear_rgba(lin.red, lin.green, lin.blue, 0.14),
                        emissive: LinearRgba::new(
                            lin.red * 0.28,
                            lin.green * 0.28,
                            lin.blue * 0.28,
                            1.0,
                        ),
                        unlit: true,
                        cull_mode: None,
                        alpha_mode: AlphaMode::Blend,
                        ..default()
                    };
                    spawn_light_child_ext(
                        ctx,
                        entity,
                        build_z_frustum_mesh(
                            32,
                            -0.04,
                            safe_light_radius.max(0.1),
                            -range,
                            safe_cone_radius,
                            false,
                            false,
                        ),
                        guide_mat,
                        Transform::IDENTITY,
                        true,
                    );
                }
            }

            if active && volumetric && tyndall_intensity > 0.0 {
                let base_r0 = safe_light_radius.clamp(0.12, 3.0);
                let base_r1 = safe_cone_radius.max(0.5);
                let parent_rot =
                    ctx.world_transform.rotation * ctx.local_transform.rotation.inverse();
                let world_beam_dir =
                    (parent_rot * local_tf.rotation * Vec3::NEG_Z).normalize_or(Vec3::NEG_Y);
                let world_y = ctx.world_transform.translation.y;
                let (cone_len, cone_end_r) =
                    if world_y.is_finite() && world_y > 0.35 && world_beam_dir.y < -0.20 {
                        let ground_reach = world_y / (-world_beam_dir.y);
                        if ground_reach < range {
                            let clipped = (ground_reach + 0.30).clamp(1.0, range);
                            let end_r = base_r0 + (base_r1 - base_r0) * (clipped / range.max(1.0));
                            (clipped, end_r.max(base_r0 + 0.15))
                        } else {
                            (range, base_r1)
                        }
                    } else {
                        (range, base_r1)
                    };
                let weather_mult =
                    compute_weather_tyndall_multiplier(&ctx.weather_mods, &ctx.twin_doc.sky.fog);
                let tyndall_gain =
                    tyndall_intensity.clamp(0.0, 5.0).powf(0.85) * 0.52 * weather_mult;
                let ray_mat_base = StandardMaterial {
                    base_color: Color::linear_rgba(lin.red, lin.green, lin.blue, 1.0),
                    emissive: LinearRgba::new(
                        lin.red * 0.45,
                        lin.green * 0.45,
                        lin.blue * 0.45,
                        1.0,
                    ),
                    unlit: true,
                    cull_mode: None,
                    alpha_mode: AlphaMode::Add,
                    ..default()
                };
                for (r0_scale, r1_scale, layer_weight, rim_pow) in [
                    (1.0_f32, 1.0_f32, 0.11_f32, 2.5_f32),
                    (0.70, 0.72, 0.17, 2.1),
                    (0.38, 0.42, 0.25, 1.7),
                ] {
                    let peak_alpha = (layer_weight * tyndall_gain).clamp(0.02, 0.44);
                    let cone_mesh = build_tyndall_beam_cone_mesh(
                        cone_len,
                        base_r0 * r0_scale,
                        cone_end_r * r1_scale,
                        peak_alpha,
                    );
                    let beam_e = spawn_light_child(
                        ctx,
                        entity,
                        cone_mesh,
                        ray_mat_base.clone(),
                        Transform::IDENTITY,
                    );
                    ctx.commands
                        .entity(beam_e)
                        .insert(PendingTyndallBeamUpgrade {
                            color: Vec4::new(lin.red, lin.green, lin.blue, peak_alpha),
                            rim_power: rim_pow,
                            axial_falloff: 1.45,
                            is_cone: true,
                        });
                }
                let mouth_r = (base_r0 * 0.24).clamp(0.08, 0.28);
                let mouth_mesh = Sphere::new(mouth_r).mesh().uv(18, 10);
                let mouth_alpha = (0.12 * tyndall_gain).clamp(0.02, 0.20);
                let mouth_e = spawn_light_child(
                    ctx,
                    entity,
                    mouth_mesh,
                    StandardMaterial {
                        base_color: Color::linear_rgba(lin.red, lin.green, lin.blue, mouth_alpha),
                        emissive: LinearRgba::new(
                            lin.red * 0.55,
                            lin.green * 0.55,
                            lin.blue * 0.55,
                            1.0,
                        ),
                        unlit: true,
                        cull_mode: None,
                        alpha_mode: AlphaMode::Add,
                        ..default()
                    },
                    Transform::from_xyz(0.0, 0.0, -0.03),
                );
                ctx.commands
                    .entity(mouth_e)
                    .insert(PendingTyndallBeamUpgrade {
                        color: Vec4::new(lin.red, lin.green, lin.blue, mouth_alpha),
                        rim_power: 2.8,
                        axial_falloff: 1.0,
                        is_cone: false,
                    });
            }
            true
        }
        Some(TwinNodePayload::PointLight {
            enabled,
            night_only,
            intensity,
            volumetric_god_ray,
            shadow_strength,
            color,
            range_m,
        }) => {
            let range = if range_m.is_finite() && *range_m > 0.1 {
                *range_m
            } else {
                30.0
            };
            let (layer_enabled, gizmo_scale, show_affected_area) =
                resolve_volumetric_layer_settings(ctx.twin_doc, ctx.node);
            let safe_intensity = if intensity.is_finite() {
                *intensity
            } else {
                0.0
            };
            let node_enabled = layer_enabled && ctx.node.visible && *enabled;
            let active = node_enabled
                && !((ctx.node.night_only || *night_only) && !ctx.is_night)
                && safe_intensity > 0.0;
            let light_col = parse_hex_color(color).unwrap_or(Color::WHITE);
            let tyndall_intensity = prop_f32(
                ctx.node,
                &["tyndall-intensity", "tyndallIntensity"],
                if *volumetric_god_ray { 1.0 } else { 0.0 },
            );
            let volumetric = *volumetric_god_ray || tyndall_intensity > 0.0;
            let ref_dist = (range * 0.35).clamp(1.6, 60.0);
            let lumens = (safe_intensity * 28_800.0 * ref_dist * ref_dist).clamp(0.0, 35_000_000.0);
            let mut local_tf = ctx.local_transform;
            if local_tf.translation.y.abs() < 0.08 {
                local_tf.translation.y += 0.36;
            }

            {
                let mut ecmd = ctx.commands.entity(entity);
                ecmd.remove::<PlottingTriggerTarget>();
                ecmd.insert((
                    PointLight {
                        color: light_col,
                        intensity: if active { lumens } else { 0.0 },
                        range,
                        radius: prop_f32(ctx.node, &["light-radius", "lightRadius"], 0.5)
                            .clamp(0.05, 10.0),
                        shadow_maps_enabled: active
                            && shadow_strength.is_finite()
                            && *shadow_strength > 0.01,
                        ..default()
                    },
                    local_tf,
                    if node_enabled {
                        Visibility::Inherited
                    } else {
                        Visibility::Hidden
                    },
                    FxLightController {
                        slot: ctx.slot,
                        node_id: ctx.node.id.clone(),
                        max_camera_distance: resolve_distance_check(ctx.node),
                        active,
                        visible_in_scene: node_enabled,
                        volumetric,
                        sync_rotation: true,
                    },
                ));
                crate::plotting::attach_trigger_target_if_needed(&mut ecmd, ctx.slot, "", ctx.node);
            }

            let lin = light_col.to_linear();
            let socket_mat = StandardMaterial {
                base_color: Color::srgb(0.48, 0.52, 0.58),
                metallic: 0.85,
                perceptual_roughness: 0.30,
                ..default()
            };
            let core_gain = if active { 2.6 } else { 0.25 };
            let core_mat = StandardMaterial {
                base_color: Color::srgb(1.0, 0.98, 0.92),
                emissive: LinearRgba::new(
                    (lin.red * 0.7 + 0.3) * core_gain,
                    (lin.green * 0.7 + 0.3) * core_gain,
                    (lin.blue * 0.7 + 0.3) * core_gain,
                    1.0,
                ),
                unlit: true,
                ..default()
            };
            let glass_mat = StandardMaterial {
                base_color: Color::linear_rgba(
                    lin.red * 0.4 + 0.6,
                    lin.green * 0.4 + 0.6,
                    lin.blue * 0.4 + 0.6,
                    0.38,
                ),
                metallic: 0.05,
                perceptual_roughness: 0.12,
                alpha_mode: AlphaMode::Blend,
                ..default()
            };
            let fixture_tf = Transform::from_scale(Vec3::splat(gizmo_scale));
            spawn_light_child_ext(
                ctx,
                entity,
                Mesh::from(Cylinder::new(0.085, 0.14)),
                socket_mat,
                Transform::from_xyz(0.0, 0.22 * gizmo_scale, 0.0)
                    .with_scale(Vec3::splat(gizmo_scale)),
                true,
            );
            spawn_light_child_ext(
                ctx,
                entity,
                Sphere::new(0.11).mesh().uv(20, 12),
                core_mat,
                fixture_tf,
                true,
            );
            spawn_light_child_ext(
                ctx,
                entity,
                Sphere::new(0.18).mesh().uv(24, 14),
                glass_mat,
                fixture_tf,
                true,
            );
            if show_affected_area && layer_enabled {
                let guide_mat = StandardMaterial {
                    base_color: Color::linear_rgba(lin.red, lin.green, lin.blue, 0.12),
                    emissive: LinearRgba::new(
                        lin.red * 0.24,
                        lin.green * 0.24,
                        lin.blue * 0.24,
                        1.0,
                    ),
                    unlit: true,
                    cull_mode: None,
                    alpha_mode: AlphaMode::Blend,
                    ..default()
                };
                spawn_light_child_ext(
                    ctx,
                    entity,
                    Sphere::new(range).mesh().uv(28, 16),
                    guide_mat,
                    Transform::IDENTITY,
                    true,
                );
            }
            if active && volumetric && tyndall_intensity > 0.0 {
                let weather_mult =
                    compute_weather_tyndall_multiplier(&ctx.weather_mods, &ctx.twin_doc.sky.fog);
                let max_halo = (range * 0.22).clamp(0.65, 6.5)
                    * (0.75 + 0.15 * tyndall_intensity.clamp(0.0, 4.0))
                    * (1.0 + (weather_mult - 1.0) * 0.25);
                let halo_gain = tyndall_intensity.clamp(0.0, 5.0).powf(0.85) * 0.65 * weather_mult;
                for (radius_factor, alpha_weight) in [
                    (0.18_f32, 0.24_f32),
                    (0.40, 0.12),
                    (0.68, 0.06),
                    (1.0, 0.025),
                ] {
                    let shell_r = (max_halo * radius_factor).max(0.2);
                    let shell_mesh = Sphere::new(shell_r).mesh().uv(28, 16);
                    let alpha = (alpha_weight * halo_gain).clamp(0.015, 0.35);
                    let halo_e = spawn_light_child(
                        ctx,
                        entity,
                        shell_mesh,
                        StandardMaterial {
                            base_color: Color::linear_rgba(lin.red, lin.green, lin.blue, alpha),
                            emissive: LinearRgba::new(
                                lin.red * 0.45,
                                lin.green * 0.45,
                                lin.blue * 0.45,
                                1.0,
                            ),
                            unlit: true,
                            cull_mode: None,
                            alpha_mode: AlphaMode::Add,
                            ..default()
                        },
                        Transform::IDENTITY,
                    );
                    ctx.commands
                        .entity(halo_e)
                        .insert(PendingTyndallBeamUpgrade {
                            color: Vec4::new(lin.red, lin.green, lin.blue, alpha),
                            rim_power: 2.9,
                            axial_falloff: 1.0,
                            is_cone: false,
                        });
                }
            }
            true
        }
        _ => false,
    }
}

/// Applies camera-distance culling to [`FxLightController`] entities (`cameraDistanceCheck`)
/// and hides editor-only light fixture / AO volume helper meshes outside `RenderMode::Editor`.
#[allow(clippy::type_complexity)]
pub fn step_fx_lights(
    visual_registry: Option<Res<NodeVisualRegistry>>,
    cameras_q: Query<(&Camera, &GlobalTransform, Option<&RenderLayers>), With<Camera3d>>,
    mut lights_q: Query<
        (&FxLightController, &GlobalTransform, &mut Visibility),
        (
            Without<Camera3d>,
            Without<FxLightEditorGizmo>,
            Without<AoRegionHelperVolume>,
        ),
    >,
    mut gizmos_q: Query<
        (&FxLightEditorGizmo, &mut Visibility),
        (
            Without<Camera3d>,
            Without<FxLightController>,
            Without<AoRegionHelperVolume>,
        ),
    >,
    mut ao_helpers_q: Query<
        (&AoRegionHelperVolume, &mut Visibility),
        (
            Without<Camera3d>,
            Without<FxLightController>,
            Without<FxLightEditorGizmo>,
        ),
    >,
) {
    if let Some(reg) = visual_registry.as_deref() {
        for (gizmo, mut vis) in &mut gizmos_q {
            let is_editor = reg
                .slot_interaction(gizmo.slot)
                .is_none_or(|snap| snap.is_editor);
            let desired = if is_editor {
                Visibility::Inherited
            } else {
                Visibility::Hidden
            };
            if *vis != desired {
                *vis = desired;
            }
        }
        for (ao_vol, mut vis) in &mut ao_helpers_q {
            let show = reg.slot_interaction(ao_vol.slot).is_some_and(|snap| {
                snap.is_editor
                    && snap.selected_ids.iter().any(|id| {
                        id == &ao_vol.node_id || ao_vol.source_layer_id.as_deref() == Some(id)
                    })
            });
            let desired = if show {
                Visibility::Inherited
            } else {
                Visibility::Hidden
            };
            if *vis != desired {
                *vis = desired;
            }
        }
    }
    for (ctrl, gt, mut vis) in &mut lights_q {
        if !ctrl.visible_in_scene {
            if *vis != Visibility::Hidden {
                *vis = Visibility::Hidden;
            }
            continue;
        }
        let Some(max_dist) = ctrl.max_camera_distance else {
            continue;
        };
        let cam_pos = cameras_q
            .iter()
            .find(|(cam, _, rl)| {
                cam.is_active
                    && rl.is_none_or(|layers| layers.intersects(&RenderLayers::layer(ctrl.slot)))
            })
            .map(|(_, cgt, _)| cgt.translation());
        let Some(cam_pos) = cam_pos else {
            continue;
        };
        let desired = if gt.translation().distance(cam_pos) > max_dist {
            Visibility::Hidden
        } else {
            Visibility::Inherited
        };
        if *vis != desired {
            *vis = desired;
        }
    }
}

#[cfg(test)]
mod tests {
    use super::{
        FxLightController, PendingTyndallBeamUpgrade, TyndallBeamMaterial,
        slot_has_active_volumetric_light, spawn_point_light_node, spawn_spot_light_node,
        step_fx_lights,
    };
    use crate::env::SlotSurfaceModifiers;
    use crate::registry::NodeVisualRegistry;
    use crate::scene3d::{NodeSpawnContext, NodeSpawnOutcome};
    use bevy::camera::visibility::RenderLayers;
    use bevy::prelude::*;
    use digitaltwin_scene::{TwinNodeKind, TwinNodePayload, TwinSceneDocument, TwinSceneNode};
    use bevy::platform::collections::HashMap;

    #[test]
    fn spot_and_point_lights_respect_night_only_and_volumetric_fog_gate() {
        let spot = TwinSceneNode {
            id: "spot-1".to_owned(),
            kind: TwinNodeKind::SpotLight,
            payload: Some(TwinNodePayload::SpotLight {
                enabled: true,
                night_only: true,
                intensity: 12.0,
                volumetric_god_ray: true,
                shadow_strength: 0.8,
                color: "#ffe4b5".to_owned(),
                range_m: 45.0,
                light_radius: 0.5,
                cone_radius: 12.0,
                direction: [0.0, -1.0, 0.0],
            }),
            ..TwinSceneNode::default()
        };
        let point = TwinSceneNode {
            id: "pt-1".to_owned(),
            kind: TwinNodeKind::PointLight,
            payload: Some(TwinNodePayload::PointLight {
                enabled: false,
                night_only: false,
                intensity: 8.0,
                volumetric_god_ray: true,
                shadow_strength: 0.0,
                color: "#ffffff".to_owned(),
                range_m: 20.0,
            }),
            ..TwinSceneNode::default()
        };
        let doc = TwinSceneDocument {
            nodes: vec![spot.clone(), point.clone()],
            ..TwinSceneDocument::default()
        };
        assert!(!slot_has_active_volumetric_light(&doc, false));
        assert!(slot_has_active_volumetric_light(&doc, true));

        let mut app = App::new();
        app.add_plugins(MinimalPlugins);
        app.init_resource::<Assets<Mesh>>();
        app.init_resource::<Assets<StandardMaterial>>();
        app.init_resource::<NodeVisualRegistry>();

        let mat_map = HashMap::new();
        {
            let world = app.world_mut();
            world.resource_scope(|world, mut meshes: Mut<Assets<Mesh>>| {
                world.resource_scope(|world, mut materials: Mut<Assets<StandardMaterial>>| {
                    world.resource_scope(|world, mut visual_reg: Mut<NodeVisualRegistry>| {
                        let mut cmds = world.commands();
                        let mut ctx_spot = NodeSpawnContext {
                            slot: 0,
                            render_layer: RenderLayers::layer(0),
                            node: &spot,
                            twin_doc: &doc,
                            material_map: &mat_map,
                            parent_entity: None,
                            local_transform: Transform::IDENTITY,
                            world_transform: Transform::IDENTITY,
                            is_night: true,
                            plot_scale: 1.0,
                            weather_mods: SlotSurfaceModifiers::default(),
                            selected: false,
                            hovered: false,
                            commands: &mut cmds,
                            meshes: &mut meshes,
                            materials: &mut materials,
                            binary_hub: None,
                            visual_registry: &mut visual_reg,
                            fx_diagnostics: None,
                        };
                        assert_eq!(
                            spawn_spot_light_node(&mut ctx_spot, None),
                            NodeSpawnOutcome::Handled
                        );

                        let mut ctx_pt = NodeSpawnContext {
                            slot: 0,
                            render_layer: RenderLayers::layer(0),
                            node: &point,
                            twin_doc: &doc,
                            material_map: &mat_map,
                            parent_entity: None,
                            local_transform: Transform::IDENTITY,
                            world_transform: Transform::IDENTITY,
                            is_night: true,
                            plot_scale: 1.0,
                            weather_mods: SlotSurfaceModifiers::default(),
                            selected: false,
                            hovered: false,
                            commands: &mut cmds,
                            meshes: &mut meshes,
                            materials: &mut materials,
                            binary_hub: None,
                            visual_registry: &mut visual_reg,
                            fx_diagnostics: None,
                        };
                        assert_eq!(
                            spawn_point_light_node(&mut ctx_pt, None),
                            NodeSpawnOutcome::Handled
                        );
                    });
                });
            });
            app.world_mut().flush();
        }

        let reg = app.world().resource::<NodeVisualRegistry>();
        let spot_rec = reg.get(0, "spot-1").expect("spot rec");
        let spot_e = spot_rec.root_entity.expect("spot");
        let pt_e = reg.get(0, "pt-1").and_then(|r| r.root_entity).expect("pt");
        assert!(app.world().entity(spot_e).get::<SpotLight>().is_some());
        assert!(
            app.world()
                .entity(spot_e)
                .get::<bevy::light::VolumetricLight>()
                .is_none(),
            "SpotLight should use Tyndall cone mesh rather than DirectionalLight-only VolumetricLight"
        );
        assert!(
            !spot_rec.child_entities.is_empty(),
            "active volumetric SpotLight must spawn Tyndall god-ray cone child on both WebGPU and WebGL2"
        );
        assert_eq!(
            *app.world().entity(spot_e).get::<Visibility>().expect("vis"),
            Visibility::Inherited
        );
        assert_eq!(
            *app.world().entity(pt_e).get::<Visibility>().expect("vis2"),
            Visibility::Hidden
        );

        app.add_systems(Update, step_fx_lights);
        app.world_mut().spawn((
            Camera3d::default(),
            Camera::default(),
            GlobalTransform::from_translation(Vec3::new(0.0, 0.0, 500.0)),
            RenderLayers::layer(0),
        ));
        app.world_mut()
            .entity_mut(spot_e)
            .get_mut::<FxLightController>()
            .expect("ctrl")
            .max_camera_distance = Some(50.0);
        app.update();
        assert_eq!(
            *app.world()
                .entity(spot_e)
                .get::<Visibility>()
                .expect("culled"),
            Visibility::Hidden
        );
    }

    #[test]
    fn spotlight_sync_rotation_points_down_and_spawns_fixtures_with_multilayer_tyndall() {
        let spot = TwinSceneNode {
            id: "spot-down".to_owned(),
            kind: TwinNodeKind::SpotLight,
            payload: Some(TwinNodePayload::SpotLight {
                enabled: true,
                night_only: false,
                intensity: 2.5,
                volumetric_god_ray: true,
                shadow_strength: 1.0,
                color: "#fff8e8".to_owned(),
                range_m: 12.0,
                light_radius: 0.6,
                cone_radius: 4.5,
                direction: [0.0, -1.0, 0.0],
            }),
            ..TwinSceneNode::default()
        };
        let point = TwinSceneNode {
            id: "pt-lit".to_owned(),
            kind: TwinNodeKind::PointLight,
            payload: Some(TwinNodePayload::PointLight {
                enabled: true,
                night_only: false,
                intensity: 2.2,
                volumetric_god_ray: true,
                shadow_strength: 1.0,
                color: "#ffe4a8".to_owned(),
                range_m: 14.0,
            }),
            ..TwinSceneNode::default()
        };
        let doc = TwinSceneDocument {
            nodes: vec![spot.clone(), point.clone()],
            ..TwinSceneDocument::default()
        };

        let mut app = App::new();
        app.add_plugins(MinimalPlugins);
        app.init_resource::<Assets<Mesh>>();
        app.init_resource::<Assets<StandardMaterial>>();
        app.init_resource::<NodeVisualRegistry>();

        let mat_map = HashMap::new();
        {
            let world = app.world_mut();
            world.resource_scope(|world, mut meshes: Mut<Assets<Mesh>>| {
                world.resource_scope(|world, mut materials: Mut<Assets<StandardMaterial>>| {
                    world.resource_scope(|world, mut visual_reg: Mut<NodeVisualRegistry>| {
                        let mut cmds = world.commands();
                        for node in [&spot, &point] {
                            let mut ctx = NodeSpawnContext {
                                slot: 0,
                                render_layer: RenderLayers::layer(0),
                                node,
                                twin_doc: &doc,
                                material_map: &mat_map,
                                parent_entity: None,
                                local_transform: Transform::IDENTITY,
                                world_transform: Transform::IDENTITY,
                                is_night: false,
                                plot_scale: 1.0,
                                weather_mods: SlotSurfaceModifiers::default(),
                                selected: false,
                                hovered: false,
                                commands: &mut cmds,
                                meshes: &mut meshes,
                                materials: &mut materials,
                                binary_hub: None,
                                visual_registry: &mut visual_reg,
                                fx_diagnostics: None,
                            };
                            if node.kind == TwinNodeKind::SpotLight {
                                assert_eq!(
                                    spawn_spot_light_node(&mut ctx, None),
                                    NodeSpawnOutcome::Handled
                                );
                            } else {
                                assert_eq!(
                                    spawn_point_light_node(&mut ctx, None),
                                    NodeSpawnOutcome::Handled
                                );
                            }
                        }
                    });
                });
            });
            app.world_mut().flush();
        }

        let reg = app.world().resource::<NodeVisualRegistry>();
        let spot_rec = reg.get(0, "spot-down").expect("spot rec");
        let spot_e = spot_rec.root_entity.expect("spot root");
        let spot_tf = app.world().entity(spot_e).get::<Transform>().expect("tf");
        let aim_dir = spot_tf.rotation * Vec3::NEG_Z;
        assert!(
            aim_dir.distance(Vec3::NEG_Y) < 1e-4,
            "default sync-rotation SpotLight must point -Y downward, got {aim_dir:?}"
        );
        assert_eq!(
            spot_rec.child_entities.len(),
            7,
            "expected 3 lamp fixture parts + 3 Tyndall layers + 1 mouth glow"
        );

        let pt_rec = reg.get(0, "pt-lit").expect("point rec");
        assert_eq!(
            pt_rec.child_entities.len(),
            7,
            "expected 3 bulb fixture parts + 4 halo shells"
        );
    }

    #[test]
    fn spotlight_sanitizes_nan_radii_and_intensity_inputs() {
        let spot_nan_inactive = TwinSceneNode {
            id: "spot-nan-1".to_owned(),
            kind: TwinNodeKind::SpotLight,
            payload: Some(TwinNodePayload::SpotLight {
                enabled: true,
                night_only: false,
                intensity: f32::NAN,
                volumetric_god_ray: true,
                shadow_strength: f32::NAN,
                color: "#ffffff".to_owned(),
                range_m: f32::NAN,
                light_radius: f32::NAN,
                cone_radius: f32::NAN,
                direction: [f32::NAN, -1.0, 0.0],
            }),
            ..TwinSceneNode::default()
        };
        let spot_nan_active = TwinSceneNode {
            id: "spot-nan-2".to_owned(),
            kind: TwinNodeKind::SpotLight,
            payload: Some(TwinNodePayload::SpotLight {
                enabled: true,
                night_only: false,
                intensity: 2.0,
                volumetric_god_ray: true,
                shadow_strength: 1.0,
                color: "#ffffff".to_owned(),
                range_m: 15.0,
                light_radius: f32::NAN,
                cone_radius: f32::NAN,
                direction: [0.0, -1.0, 0.0],
            }),
            ..TwinSceneNode::default()
        };
        let doc = TwinSceneDocument {
            nodes: vec![spot_nan_inactive.clone(), spot_nan_active.clone()],
            ..TwinSceneDocument::default()
        };

        let mut app = App::new();
        app.add_plugins(MinimalPlugins);
        app.init_resource::<Assets<Mesh>>();
        app.init_resource::<Assets<StandardMaterial>>();
        app.init_resource::<NodeVisualRegistry>();

        let mat_map = HashMap::new();
        {
            let world = app.world_mut();
            world.resource_scope(|world, mut meshes: Mut<Assets<Mesh>>| {
                world.resource_scope(|world, mut materials: Mut<Assets<StandardMaterial>>| {
                    world.resource_scope(|world, mut visual_reg: Mut<NodeVisualRegistry>| {
                        let mut cmds = world.commands();
                        for node in [&spot_nan_inactive, &spot_nan_active] {
                            let mut ctx = NodeSpawnContext {
                                slot: 0,
                                render_layer: RenderLayers::layer(0),
                                node,
                                twin_doc: &doc,
                                material_map: &mat_map,
                                parent_entity: None,
                                local_transform: Transform::IDENTITY,
                                world_transform: Transform::IDENTITY,
                                is_night: true,
                                plot_scale: 1.0,
                                weather_mods: SlotSurfaceModifiers::default(),
                                selected: false,
                                hovered: false,
                                commands: &mut cmds,
                                meshes: &mut meshes,
                                materials: &mut materials,
                                binary_hub: None,
                                visual_registry: &mut visual_reg,
                                fx_diagnostics: None,
                            };
                            assert_eq!(
                                spawn_spot_light_node(&mut ctx, None),
                                NodeSpawnOutcome::Handled
                            );
                        }
                    });
                });
            });
            app.world_mut().flush();
        }

        let reg = app.world().resource::<NodeVisualRegistry>();
        for id in ["spot-nan-1", "spot-nan-2"] {
            let e = reg.get(0, id).and_then(|r| r.root_entity).expect(id);
            let spot = app.world().entity(e).get::<SpotLight>().expect("SpotLight");
            assert!(spot.intensity.is_finite(), "{id} intensity non-finite");
            assert!(spot.range.is_finite(), "{id} range non-finite");
            assert!(spot.radius.is_finite(), "{id} radius non-finite");
            assert!(spot.outer_angle.is_finite(), "{id} outer_angle non-finite");
            assert!(spot.inner_angle.is_finite(), "{id} inner_angle non-finite");
        }
    }

    #[test]
    fn rain_and_fog_amplify_tyndall_multiplier_and_lights_attach_distance_triggers() {
        use super::compute_weather_tyndall_multiplier;
        use crate::plotting::triggers::PlottingTriggerTarget;
        use digitaltwin_scene::{
            TwinDistanceCheck, TwinFogSettings, TwinSkySettings, TwinWeatherKind,
        };

        let clear_mult = compute_weather_tyndall_multiplier(
            &SlotSurfaceModifiers::default(),
            &TwinFogSettings::default(),
        );
        assert!((clear_mult - 1.0).abs() < 1e-6);

        let rainy_mods = SlotSurfaceModifiers {
            wetness: 0.85,
            snow_cover: 0.0,
            lightning_flash: 0.0,
            wind_vec: Vec2::new(3.0, 1.0),
            weather_type: TwinWeatherKind::Rain,
        };
        let foggy = TwinFogSettings {
            enabled: true,
            density: 0.004,
            volumetric_enabled: true,
            ..TwinFogSettings::default()
        };
        let storm_mult = compute_weather_tyndall_multiplier(&rainy_mods, &foggy);
        assert!(storm_mult > 1.5 && storm_mult <= 1.85);

        let spot_with_dc = TwinSceneNode {
            id: "spot-dc".to_owned(),
            kind: TwinNodeKind::SpotLight,
            distance_check: Some(TwinDistanceCheck {
                enabled: true,
                near_m: 15.0,
                far_m: 60.0,
                camera_id: None,
            }),
            payload: Some(TwinNodePayload::SpotLight {
                enabled: true,
                night_only: false,
                intensity: 2.0,
                volumetric_god_ray: true,
                shadow_strength: 0.5,
                color: "#ffffff".to_owned(),
                range_m: 40.0,
                light_radius: 0.5,
                cone_radius: 6.0,
                direction: [0.0, -1.0, 0.0],
            }),
            ..TwinSceneNode::default()
        };
        let doc = TwinSceneDocument {
            sky: TwinSkySettings {
                fog: foggy,
                ..TwinSkySettings::default()
            },
            nodes: vec![spot_with_dc.clone()],
            ..TwinSceneDocument::default()
        };
        let mut app = App::new();
        app.add_plugins(MinimalPlugins);
        app.init_resource::<Assets<Mesh>>();
        app.init_resource::<Assets<StandardMaterial>>();
        app.init_resource::<NodeVisualRegistry>();

        let mat_map = bevy::platform::collections::HashMap::new();
        {
            let world = app.world_mut();
            world.resource_scope(|world, mut meshes: Mut<Assets<Mesh>>| {
                world.resource_scope(|world, mut materials: Mut<Assets<StandardMaterial>>| {
                    world.resource_scope(|world, mut visual_reg: Mut<NodeVisualRegistry>| {
                        let mut cmds = world.commands();
                        let mut ctx = NodeSpawnContext {
                            slot: 0,
                            render_layer: RenderLayers::layer(0),
                            node: &spot_with_dc,
                            twin_doc: &doc,
                            material_map: &mat_map,
                            parent_entity: None,
                            local_transform: Transform::IDENTITY,
                            world_transform: Transform::IDENTITY,
                            is_night: true,
                            plot_scale: 1.0,
                            weather_mods: rainy_mods,
                            selected: false,
                            hovered: false,
                            commands: &mut cmds,
                            meshes: &mut meshes,
                            materials: &mut materials,
                            binary_hub: None,
                            visual_registry: &mut visual_reg,
                            fx_diagnostics: None,
                        };
                        assert_eq!(
                            spawn_spot_light_node(&mut ctx, None),
                            NodeSpawnOutcome::Handled
                        );
                    });
                });
            });
            app.world_mut().flush();
        }
        let root_e = app
            .world()
            .resource::<NodeVisualRegistry>()
            .get(0, "spot-dc")
            .and_then(|r| r.root_entity)
            .expect("spot-dc root");
        let trig = app
            .world()
            .entity(root_e)
            .get::<PlottingTriggerTarget>()
            .expect("SpotLight attaches PlottingTriggerTarget when distance_check is enabled");
        assert!(trig.distance_enabled);
        assert!(!trig.frustum_enabled);
        assert!((trig.near_m - 15.0).abs() < 1e-4);
        assert!((trig.far_m - 60.0).abs() < 1e-4);
    }

    #[test]
    fn library_lamp_child_spotlight_omits_fixture_mesh_and_honors_night_only() {
        use digitaltwin_scene::TwinPropValue;
        let mut spot_lamp = TwinSceneNode {
            id: "lamp-spot".to_owned(),
            name: "路灯体积光".to_owned(),
            kind: TwinNodeKind::SpotLight,
            visible: true,
            night_only: true,
            payload: Some(TwinNodePayload::SpotLight {
                enabled: true,
                night_only: true,
                intensity: 0.8,
                volumetric_god_ray: false,
                shadow_strength: 1.0,
                color: "#FFB169".to_owned(),
                range_m: 15.0,
                light_radius: 1.0,
                cone_radius: 40.0,
                direction: [0.0, -1.0, 0.0],
            }),
            ..TwinSceneNode::default()
        };
        spot_lamp
            .extra_props
            .insert("isLibraryModel".to_owned(), TwinPropValue::Bool(true));

        let mut app = App::new();
        app.add_plugins((MinimalPlugins, AssetPlugin::default()));
        app.init_resource::<NodeVisualRegistry>();
        app.init_asset::<Mesh>();
        app.init_asset::<StandardMaterial>();

        let doc = TwinSceneDocument::default();
        let mat_map = HashMap::new();
        app.world_mut()
            .resource_scope(|world, mut meshes: Mut<Assets<Mesh>>| {
                world.resource_scope(|world, mut materials: Mut<Assets<StandardMaterial>>| {
                    world.resource_scope(|world, mut visual_reg: Mut<NodeVisualRegistry>| {
                        let mut cmds = world.commands();
                        let mut ctx = NodeSpawnContext {
                            slot: 0,
                            render_layer: RenderLayers::layer(0),
                            node: &spot_lamp,
                            twin_doc: &doc,
                            material_map: &mat_map,
                            parent_entity: None,
                            local_transform: Transform::IDENTITY,
                            world_transform: Transform::IDENTITY,
                            is_night: true,
                            plot_scale: 1.0,
                            weather_mods: SlotSurfaceModifiers::default(),
                            selected: false,
                            hovered: false,
                            commands: &mut cmds,
                            meshes: &mut meshes,
                            materials: &mut materials,
                            binary_hub: None,
                            visual_registry: &mut visual_reg,
                            fx_diagnostics: None,
                        };
                        assert_eq!(
                            spawn_spot_light_node(&mut ctx, None),
                            NodeSpawnOutcome::Handled
                        );
                    });
                });
            });
        app.world_mut().flush();

        let root_e = app
            .world()
            .resource::<NodeVisualRegistry>()
            .get(0, "lamp-spot")
            .and_then(|r| r.root_entity)
            .expect("lamp-spot root");
        let spot = app
            .world()
            .entity(root_e)
            .get::<SpotLight>()
            .expect("SpotLight component");
        assert!(spot.intensity > 20_000.0);
        assert!((spot.range - 15.0).abs() < 1e-4);
        assert!(
            app.world().entity(root_e).get::<Children>().is_none(),
            "library lamp child spotlight should omit studio spotlight fixture meshes"
        );
    }

    #[test]
    fn volumetric_layer_parent_gates_lights_scales_gizmo_and_spawns_influence_area() {
        use digitaltwin_scene::TwinPropValue;

        let mut lights_folder = TwinSceneNode {
            id: "group-lights".to_owned(),
            name: "灯光".to_owned(),
            kind: TwinNodeKind::TransformGroup,
            visible: true,
            ..TwinSceneNode::default()
        };
        lights_folder.extra_props.insert(
            "folderRole".to_owned(),
            TwinPropValue::Str("lights".to_owned()),
        );
        lights_folder.extra_props.insert(
            "kitPieceType".to_owned(),
            TwinPropValue::Str("volumetric-layer".to_owned()),
        );
        lights_folder
            .extra_props
            .insert("enable".to_owned(), TwinPropValue::Bool(true));
        lights_folder
            .extra_props
            .insert("light-gizmo-scaling".to_owned(), TwinPropValue::Float(2.5));
        lights_folder
            .extra_props
            .insert("affected-area".to_owned(), TwinPropValue::Bool(true));

        let spot = TwinSceneNode {
            id: "spot-parented".to_owned(),
            parent_id: Some("group-lights".to_owned()),
            kind: TwinNodeKind::SpotLight,
            visible: true,
            night_only: true,
            payload: Some(TwinNodePayload::SpotLight {
                enabled: true,
                night_only: true,
                intensity: 1.0,
                volumetric_god_ray: false,
                shadow_strength: 1.0,
                color: "#ffffff".to_owned(),
                range_m: 10.0,
                light_radius: 1.0,
                cone_radius: 5.0,
                direction: [0.0, -1.0, 0.0],
            }),
            ..TwinSceneNode::default()
        };

        let doc = TwinSceneDocument {
            nodes: vec![lights_folder.clone(), spot.clone()],
            ..TwinSceneDocument::default()
        };
        let (layer_en, scale, show_area) = super::resolve_volumetric_layer_settings(&doc, &spot);
        assert!(layer_en);
        assert!((scale - 2.5).abs() < 1e-4);
        assert!(show_area);

        let mut app = App::new();
        app.add_plugins((MinimalPlugins, AssetPlugin::default()));
        app.init_resource::<NodeVisualRegistry>();
        app.init_asset::<Mesh>();
        app.init_asset::<StandardMaterial>();
        let mat_map = HashMap::new();
        app.world_mut()
            .resource_scope(|world, mut meshes: Mut<Assets<Mesh>>| {
                world.resource_scope(|world, mut materials: Mut<Assets<StandardMaterial>>| {
                    world.resource_scope(|world, mut visual_reg: Mut<NodeVisualRegistry>| {
                        let mut cmds = world.commands();
                        let mut ctx = NodeSpawnContext {
                            slot: 0,
                            render_layer: RenderLayers::layer(0),
                            node: &spot,
                            twin_doc: &doc,
                            material_map: &mat_map,
                            parent_entity: None,
                            local_transform: Transform::IDENTITY,
                            world_transform: Transform::IDENTITY,
                            is_night: true,
                            plot_scale: 1.0,
                            weather_mods: SlotSurfaceModifiers::default(),
                            selected: false,
                            hovered: false,
                            commands: &mut cmds,
                            meshes: &mut meshes,
                            materials: &mut materials,
                            binary_hub: None,
                            visual_registry: &mut visual_reg,
                            fx_diagnostics: None,
                        };
                        assert_eq!(
                            spawn_spot_light_node(&mut ctx, None),
                            NodeSpawnOutcome::Handled
                        );
                    });
                });
            });
        app.world_mut().flush();

        let root_e = app
            .world()
            .resource::<NodeVisualRegistry>()
            .get(0, "spot-parented")
            .and_then(|r| r.root_entity)
            .expect("spot-parented root");
        let children = app
            .world()
            .entity(root_e)
            .get::<Children>()
            .expect("spot children");
        // 3 fixture meshes + 1 influence-area guide shell = 4 children
        assert_eq!(children.len(), 4);
        let first_tf = app
            .world()
            .entity(children[0])
            .get::<Transform>()
            .expect("fixture transform");
        assert!((first_tf.scale.x - 2.5).abs() < 1e-4);

        // Disabling parent volumetric-layer turns off slot volumetric lights too
        let mut disabled_folder = lights_folder;
        disabled_folder
            .extra_props
            .insert("enable".to_owned(), TwinPropValue::Bool(false));
        let mut vol_spot = spot;
        if let Some(TwinNodePayload::SpotLight {
            volumetric_god_ray, ..
        }) = &mut vol_spot.payload
        {
            *volumetric_god_ray = true;
        }
        let disabled_doc = TwinSceneDocument {
            nodes: vec![disabled_folder, vol_spot],
            ..TwinSceneDocument::default()
        };
        assert!(!slot_has_active_volumetric_light(&disabled_doc, true));
    }

    #[test]
    fn night_only_lights_keep_fixture_and_affected_area_visible_in_daytime_without_emitting() {
        use digitaltwin_scene::TwinPropValue;

        let mut lights_folder = TwinSceneNode {
            id: "group-lights".to_owned(),
            name: "灯光".to_owned(),
            kind: TwinNodeKind::TransformGroup,
            visible: true,
            ..TwinSceneNode::default()
        };
        lights_folder.extra_props.insert(
            "folderRole".to_owned(),
            TwinPropValue::Str("lights".to_owned()),
        );
        lights_folder.extra_props.insert(
            "kitPieceType".to_owned(),
            TwinPropValue::Str("volumetric-layer".to_owned()),
        );
        lights_folder
            .extra_props
            .insert("enable".to_owned(), TwinPropValue::Bool(true));
        lights_folder
            .extra_props
            .insert("affected-area".to_owned(), TwinPropValue::Bool(true));

        let spot = TwinSceneNode {
            id: "spot-day".to_owned(),
            parent_id: Some("group-lights".to_owned()),
            kind: TwinNodeKind::SpotLight,
            visible: true,
            night_only: true,
            payload: Some(TwinNodePayload::SpotLight {
                enabled: true,
                night_only: true,
                intensity: 1.0,
                volumetric_god_ray: true,
                shadow_strength: 1.0,
                color: "#ffffff".to_owned(),
                range_m: 10.0,
                light_radius: 1.0,
                cone_radius: 5.0,
                direction: [0.0, -1.0, 0.0],
            }),
            ..TwinSceneNode::default()
        };
        let point = TwinSceneNode {
            id: "point-day".to_owned(),
            parent_id: Some("group-lights".to_owned()),
            kind: TwinNodeKind::PointLight,
            visible: true,
            night_only: true,
            payload: Some(TwinNodePayload::PointLight {
                enabled: true,
                night_only: true,
                intensity: 1.0,
                volumetric_god_ray: true,
                shadow_strength: 1.0,
                color: "#ffffff".to_owned(),
                range_m: 10.0,
            }),
            ..TwinSceneNode::default()
        };
        let doc = TwinSceneDocument {
            nodes: vec![lights_folder, spot.clone(), point.clone()],
            ..TwinSceneDocument::default()
        };

        let mut app = App::new();
        app.add_plugins((MinimalPlugins, AssetPlugin::default()));
        app.init_resource::<NodeVisualRegistry>();
        app.init_asset::<Mesh>();
        app.init_asset::<StandardMaterial>();
        app.add_systems(Update, step_fx_lights);

        let mat_map = HashMap::new();
        app.world_mut()
            .resource_scope(|world, mut meshes: Mut<Assets<Mesh>>| {
                world.resource_scope(|world, mut materials: Mut<Assets<StandardMaterial>>| {
                    world.resource_scope(|world, mut visual_reg: Mut<NodeVisualRegistry>| {
                        let mut cmds = world.commands();
                        for (n, is_spot) in [(&spot, true), (&point, false)] {
                            let mut ctx = NodeSpawnContext {
                                slot: 0,
                                render_layer: RenderLayers::layer(0),
                                node: n,
                                twin_doc: &doc,
                                material_map: &mat_map,
                                parent_entity: None,
                                local_transform: Transform::IDENTITY,
                                world_transform: Transform::IDENTITY,
                                is_night: false,
                                plot_scale: 1.0,
                                weather_mods: SlotSurfaceModifiers::default(),
                                selected: false,
                                hovered: false,
                                commands: &mut cmds,
                                meshes: &mut meshes,
                                materials: &mut materials,
                                binary_hub: None,
                                visual_registry: &mut visual_reg,
                                fx_diagnostics: None,
                            };
                            let outcome = if is_spot {
                                spawn_spot_light_node(&mut ctx, None)
                            } else {
                                spawn_point_light_node(&mut ctx, None)
                            };
                            assert_eq!(outcome, NodeSpawnOutcome::Handled);
                        }
                    });
                });
            });
        app.world_mut().flush();
        app.update();

        let reg = app.world().resource::<NodeVisualRegistry>();
        let spot_e = reg
            .get(0, "spot-day")
            .and_then(|r| r.root_entity)
            .expect("spot-day root");
        let point_e = reg
            .get(0, "point-day")
            .and_then(|r| r.root_entity)
            .expect("point-day root");

        assert_eq!(
            *app.world().entity(spot_e).get::<Visibility>().expect("vis"),
            Visibility::Inherited,
            "daytime night-only spotlight fixture must remain visible"
        );
        assert_eq!(
            *app.world()
                .entity(point_e)
                .get::<Visibility>()
                .expect("vis"),
            Visibility::Inherited,
            "daytime night-only pointlight fixture must remain visible"
        );
        assert_eq!(
            app.world()
                .entity(spot_e)
                .get::<SpotLight>()
                .expect("spot")
                .intensity,
            0.0
        );
        assert_eq!(
            app.world()
                .entity(point_e)
                .get::<PointLight>()
                .expect("point")
                .intensity,
            0.0
        );
        // 3 fixture meshes + 1 affected-area guide shell (0 Tyndall shafts in daytime) = 4 children
        assert_eq!(
            app.world()
                .entity(spot_e)
                .get::<Children>()
                .expect("spot children")
                .len(),
            4
        );
        assert_eq!(
            app.world()
                .entity(point_e)
                .get::<Children>()
                .expect("point children")
                .len(),
            4
        );
    }

    #[test]
    fn slot_has_active_volumetric_light_skips_non_lights_and_matches_folder_semantics() {
        use digitaltwin_scene::TwinPropValue;

        // 2,000 non-light primitive boxes without any lights must return false cleanly.
        let mut nodes: Vec<TwinSceneNode> = (0..2_000)
            .map(|i| TwinSceneNode {
                id: format!("box-{i}"),
                kind: TwinNodeKind::Primitive,
                visible: true,
                ..TwinSceneNode::default()
            })
            .collect();
        let boxes_only = TwinSceneDocument {
            nodes: nodes.clone(),
            ..TwinSceneDocument::default()
        };
        assert!(!slot_has_active_volumetric_light(&boxes_only, false));
        assert!(!slot_has_active_volumetric_light(&boxes_only, true));

        // Disabled default lights folder blocks unparented volumetric lights,
        // but allows `isLibraryModel` lights and lights explicitly under an enabled folder.
        let mut disabled_default = TwinSceneNode {
            id: "group-lights".to_owned(),
            kind: TwinNodeKind::TransformGroup,
            visible: true,
            ..TwinSceneNode::default()
        };
        disabled_default
            .extra_props
            .insert("enable".to_owned(), TwinPropValue::Bool(false));

        let mut enabled_folder = TwinSceneNode {
            id: "vol-layer-enabled".to_owned(),
            kind: TwinNodeKind::TransformGroup,
            visible: true,
            ..TwinSceneNode::default()
        };
        enabled_folder.extra_props.insert(
            "kitPieceType".to_owned(),
            TwinPropValue::Str("volumetric-layer".to_owned()),
        );

        let mut unparented_spot = TwinSceneNode {
            id: "spot-unparented".to_owned(),
            kind: TwinNodeKind::SpotLight,
            visible: true,
            ..TwinSceneNode::default()
        };
        unparented_spot
            .extra_props
            .insert("volumetric-god-ray".to_owned(), TwinPropValue::Bool(true));

        nodes.push(disabled_default.clone());
        nodes.push(enabled_folder.clone());
        nodes.push(unparented_spot.clone());
        let doc_disabled = TwinSceneDocument {
            nodes: nodes.clone(),
            ..TwinSceneDocument::default()
        };
        assert!(!slot_has_active_volumetric_light(&doc_disabled, false));

        // Library model light ignores disabled default lights folder.
        let mut lib_light = unparented_spot.clone();
        lib_light.id = "spot-lib".to_owned();
        lib_light
            .extra_props
            .insert("isLibraryModel".to_owned(), TwinPropValue::Bool(true));
        let mut doc_lib = doc_disabled.clone();
        doc_lib.nodes.push(lib_light.clone());
        assert!(slot_has_active_volumetric_light(&doc_lib, false));

        // Direct parent disabled folder still blocks a library model light.
        let mut lib_under_disabled = lib_light;
        lib_under_disabled.parent_id = Some("group-lights".to_owned());
        let mut doc_lib_disabled = doc_disabled.clone();
        doc_lib_disabled.nodes.push(lib_under_disabled);
        assert!(!slot_has_active_volumetric_light(&doc_lib_disabled, false));

        // Direct parent enabled volumetric-layer overrides disabled default folder.
        let mut child_enabled = unparented_spot;
        child_enabled.id = "spot-child-enabled".to_owned();
        child_enabled.parent_id = Some("vol-layer-enabled".to_owned());
        let mut doc_child_enabled = doc_disabled;
        doc_child_enabled.nodes.push(child_enabled);
        assert!(slot_has_active_volumetric_light(&doc_child_enabled, false));

        // Duplicate IDs where a non-lights-folder node precedes a disabled lights folder with
        // the same ID must fall back to the default lights folder, matching
        // `resolve_volumetric_layer_settings`.
        let enabled_default = TwinSceneNode {
            id: "group-lights".to_owned(),
            kind: TwinNodeKind::TransformGroup,
            visible: true,
            ..TwinSceneNode::default()
        };
        let non_folder_dup = TwinSceneNode {
            id: "dup-folder".to_owned(),
            kind: TwinNodeKind::TransformGroup,
            visible: true,
            ..TwinSceneNode::default()
        };
        let mut disabled_folder_dup = TwinSceneNode {
            id: "dup-folder".to_owned(),
            kind: TwinNodeKind::TransformGroup,
            visible: true,
            ..TwinSceneNode::default()
        };
        disabled_folder_dup
            .extra_props
            .insert("folderRole".to_owned(), TwinPropValue::Str("lights".into()));
        disabled_folder_dup
            .extra_props
            .insert("enable".to_owned(), TwinPropValue::Bool(false));
        let mut spot_under_dup = TwinSceneNode {
            id: "spot-under-dup".to_owned(),
            kind: TwinNodeKind::SpotLight,
            parent_id: Some("dup-folder".to_owned()),
            visible: true,
            ..TwinSceneNode::default()
        };
        spot_under_dup
            .extra_props
            .insert("volumetric-god-ray".to_owned(), TwinPropValue::Bool(true));

        let dup_doc = TwinSceneDocument {
            nodes: vec![
                enabled_default,
                non_folder_dup,
                disabled_folder_dup,
                spot_under_dup.clone(),
            ],
            ..TwinSceneDocument::default()
        };
        assert!(
            super::resolve_volumetric_layer_settings(&dup_doc, &spot_under_dup).0,
            "resolve_volumetric_layer_settings must fall back to enabled default lights folder"
        );
        assert!(
            slot_has_active_volumetric_light(&dup_doc, false),
            "slot_has_active_volumetric_light must match resolve_volumetric_layer_settings on shadowed duplicate IDs"
        );

        // Non-finite intensity (+Inf / NaN) must never be reported as an active volumetric light.
        let inf_spot = TwinSceneNode {
            id: "spot-inf".to_owned(),
            kind: TwinNodeKind::SpotLight,
            visible: true,
            payload: Some(TwinNodePayload::SpotLight {
                enabled: true,
                night_only: false,
                volumetric_god_ray: true,
                intensity: f32::INFINITY,
                color: "#ffffff".to_owned(),
                direction: [0.0, -1.0, 0.0],
                range_m: 30.0,
                cone_radius: 5.0,
                light_radius: 0.5,
                shadow_strength: 0.0,
            }),
            ..TwinSceneNode::default()
        };
        let inf_doc = TwinSceneDocument {
            nodes: vec![inf_spot],
            ..TwinSceneDocument::default()
        };
        assert!(!slot_has_active_volumetric_light(&inf_doc, false));
    }

    #[test]
    fn in_place_light_update_preserves_root_entity_and_hides_gizmos_in_runtime() {
        use super::{FxLightEditorGizmo, queue_light_node_in_place_update};

        let mut spot = TwinSceneNode {
            id: "spot-inplace".to_owned(),
            kind: TwinNodeKind::SpotLight,
            visible: true,
            payload: Some(TwinNodePayload::SpotLight {
                enabled: true,
                night_only: false,
                intensity: 1.0,
                volumetric_god_ray: false,
                shadow_strength: 1.0,
                color: "#ffffff".to_owned(),
                range_m: 10.0,
                light_radius: 1.0,
                cone_radius: 5.0,
                direction: [0.0, -1.0, 0.0],
            }),
            ..TwinSceneNode::default()
        };
        let doc = TwinSceneDocument {
            nodes: vec![spot.clone()],
            ..TwinSceneDocument::default()
        };

        let mut app = App::new();
        app.add_plugins((MinimalPlugins, AssetPlugin::default()));
        app.init_resource::<NodeVisualRegistry>();
        app.init_asset::<Mesh>();
        app.init_asset::<StandardMaterial>();
        app.add_systems(Update, step_fx_lights);

        let mat_map = HashMap::new();
        app.world_mut()
            .resource_scope(|world, mut meshes: Mut<Assets<Mesh>>| {
                world.resource_scope(|world, mut materials: Mut<Assets<StandardMaterial>>| {
                    world.resource_scope(|world, mut visual_reg: Mut<NodeVisualRegistry>| {
                        let mut cmds = world.commands();
                        let mut ctx = NodeSpawnContext {
                            slot: 0,
                            render_layer: RenderLayers::layer(0),
                            node: &spot,
                            twin_doc: &doc,
                            material_map: &mat_map,
                            parent_entity: None,
                            local_transform: Transform::from_xyz(0.0, 8.0, 0.0),
                            world_transform: Transform::from_xyz(0.0, 8.0, 0.0),
                            is_night: true,
                            plot_scale: 1.0,
                            weather_mods: SlotSurfaceModifiers::default(),
                            selected: false,
                            hovered: false,
                            commands: &mut cmds,
                            meshes: &mut meshes,
                            materials: &mut materials,
                            binary_hub: None,
                            visual_registry: &mut visual_reg,
                            fx_diagnostics: None,
                        };
                        assert_eq!(
                            spawn_spot_light_node(&mut ctx, None),
                            NodeSpawnOutcome::Handled
                        );
                    });
                });
            });
        app.world_mut().flush();

        let root_e = app
            .world()
            .resource::<NodeVisualRegistry>()
            .get(0, "spot-inplace")
            .and_then(|r| r.root_entity)
            .expect("spot root");
        let initial_lumens = app
            .world()
            .entity(root_e)
            .get::<SpotLight>()
            .expect("spot")
            .intensity;
        assert!(initial_lumens > 1_000_000.0);

        // Mutate intensity + enable Tyndall volumetric beam in-place on `root_e`
        spot.payload = Some(TwinNodePayload::SpotLight {
            enabled: true,
            night_only: false,
            intensity: 2.5,
            volumetric_god_ray: true,
            shadow_strength: 1.0,
            color: "#38bdf8".to_owned(),
            range_m: 18.0,
            light_radius: 1.5,
            cone_radius: 7.0,
            direction: [0.0, -1.0, 0.0],
        });
        let doc2 = TwinSceneDocument {
            nodes: vec![spot.clone()],
            ..TwinSceneDocument::default()
        };
        app.world_mut()
            .resource_scope(|world, mut meshes: Mut<Assets<Mesh>>| {
                world.resource_scope(|world, mut materials: Mut<Assets<StandardMaterial>>| {
                    world.resource_scope(|world, mut visual_reg: Mut<NodeVisualRegistry>| {
                        let mut cmds = world.commands();
                        let mut ctx = NodeSpawnContext {
                            slot: 0,
                            render_layer: RenderLayers::layer(0),
                            node: &spot,
                            twin_doc: &doc2,
                            material_map: &mat_map,
                            parent_entity: None,
                            local_transform: Transform::from_xyz(3.0, 10.0, -2.0),
                            world_transform: Transform::from_xyz(3.0, 10.0, -2.0),
                            is_night: true,
                            plot_scale: 1.0,
                            weather_mods: SlotSurfaceModifiers::default(),
                            selected: false,
                            hovered: false,
                            commands: &mut cmds,
                            meshes: &mut meshes,
                            materials: &mut materials,
                            binary_hub: None,
                            visual_registry: &mut visual_reg,
                            fx_diagnostics: None,
                        };
                        assert!(queue_light_node_in_place_update(root_e, &mut ctx));
                    });
                });
            });
        app.world_mut().flush();

        // Exact same root Entity ID survived and updated lumens + range + Tyndall children!
        assert_eq!(
            app.world()
                .resource::<NodeVisualRegistry>()
                .get(0, "spot-inplace")
                .and_then(|r| r.root_entity),
            Some(root_e)
        );
        let updated_spot = app.world().entity(root_e).get::<SpotLight>().expect("spot");
        assert!(updated_spot.intensity > initial_lumens);
        assert!((updated_spot.range - 18.0).abs() < 1e-4);
        assert_eq!(
            app.world()
                .resource::<NodeVisualRegistry>()
                .get(0, "spot-inplace")
                .expect("rec")
                .child_entities
                .len(),
            7
        );

        // Switching slot 0 to Preview/Publish (`is_editor = false`) hides fixture gizmos while keeping Tyndall beams visible!
        app.world_mut()
            .resource_mut::<NodeVisualRegistry>()
            .set_slot_interaction(0, &[], None, false);
        app.update();
        let hidden_gizmos = app
            .world_mut()
            .query::<(&FxLightEditorGizmo, &Visibility)>()
            .iter(app.world())
            .filter(|(_, v)| **v == Visibility::Hidden)
            .count();
        assert_eq!(
            hidden_gizmos, 3,
            "all 3 fixture gizmo meshes must hide in Preview/Publish"
        );
    }

    #[test]
    fn postupdate_promotes_tyndall_beams_same_frame_and_clips_cone_to_ground_reach() {
        let mut app = App::new();
        app.add_plugins(MinimalPlugins)
            .add_plugins(crate::fx::FxPlugin)
            .init_resource::<Assets<Mesh>>()
            .init_resource::<Assets<StandardMaterial>>()
            .init_resource::<Assets<TyndallBeamMaterial>>()
            .init_resource::<NodeVisualRegistry>();

        let mut spot = TwinSceneNode {
            id: "spot-same-frame".to_owned(),
            kind: TwinNodeKind::SpotLight,
            payload: Some(TwinNodePayload::SpotLight {
                enabled: true,
                night_only: false,
                intensity: 3.2,
                volumetric_god_ray: true,
                shadow_strength: 1.0,
                color: "#38bdf8".to_owned(),
                range_m: 22.0,
                light_radius: 0.5,
                cone_radius: 7.5,
                direction: [0.0, -1.0, 0.0],
            }),
            ..TwinSceneNode::default()
        };
        spot.extra_props.insert(
            "tyndallIntensity".to_owned(),
            digitaltwin_scene::TwinPropValue::Float(2.4),
        );
        let doc = TwinSceneDocument {
            nodes: vec![spot.clone()],
            ..TwinSceneDocument::default()
        };
        let mat_map = HashMap::new();

        app.world_mut()
            .resource_scope(|world, mut meshes: Mut<Assets<Mesh>>| {
                world.resource_scope(|world, mut materials: Mut<Assets<StandardMaterial>>| {
                    world.resource_scope(|world, mut visual_reg: Mut<NodeVisualRegistry>| {
                        let mut cmds = world.commands();
                        let mut ctx = NodeSpawnContext {
                            slot: 0,
                            render_layer: RenderLayers::layer(0),
                            node: &spot,
                            twin_doc: &doc,
                            material_map: &mat_map,
                            parent_entity: None,
                            local_transform: Transform::from_xyz(0.0, 8.5, 0.0),
                            world_transform: Transform::from_xyz(0.0, 8.5, 0.0),
                            is_night: true,
                            plot_scale: 1.0,
                            weather_mods: crate::env::SlotSurfaceModifiers::default(),
                            selected: false,
                            hovered: false,
                            commands: &mut cmds,
                            meshes: &mut meshes,
                            materials: &mut materials,
                            binary_hub: None,
                            visual_registry: &mut visual_reg,
                            fx_diagnostics: None,
                        };
                        assert_eq!(
                            spawn_spot_light_node(&mut ctx, None),
                            NodeSpawnOutcome::Handled
                        );
                    });
                });
            });

        // A single `app.update()` must promote all 4 volumetric children in `PostUpdate` on the SAME frame (0 remaining `PendingTyndallBeamUpgrade`)!
        app.update();
        let remaining_pending = app
            .world_mut()
            .query::<&PendingTyndallBeamUpgrade>()
            .iter(app.world())
            .count();
        assert_eq!(
            remaining_pending, 0,
            "all volumetric Tyndall meshes must promote in PostUpdate on the exact same frame"
        );
        let promoted = app
            .world_mut()
            .query::<&MeshMaterial3d<TyndallBeamMaterial>>()
            .iter(app.world())
            .count();
        assert_eq!(promoted, 4);

        // Verify downward spotlight at y=8.5m with range=22m clips its volumetric cone reach to ~8.8m (not -22m underground).
        let promoted_meshes: Vec<Handle<Mesh>> = app
            .world_mut()
            .query::<(&Mesh3d, &MeshMaterial3d<TyndallBeamMaterial>)>()
            .iter(app.world())
            .map(|(m, _)| m.0.clone())
            .collect();
        let meshes = app.world().resource::<Assets<Mesh>>();
        let mut checked_cone = false;
        for mesh_h in promoted_meshes {
            if let Some(m) = meshes.get(&mesh_h)
                && let Some(pts) = m
                    .attribute(Mesh::ATTRIBUTE_POSITION)
                    .and_then(|a| a.as_float3())
                && pts.len() > 400
            {
                let min_z = pts.iter().map(|p| p[2]).fold(0.0_f32, f32::min);
                assert!(
                    min_z > -9.2 && min_z < -8.2,
                    "downward spotlight at y=8.5m should clip Tyndall cone to ground reach (~-8.84m), got {min_z}"
                );
                checked_cone = true;
            }
        }
        assert!(checked_cone, "expected promoted Tyndall cone mesh");
    }
}
