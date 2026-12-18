//! Water material extension (`WaterExtension`) and Ocean/Lake/Pool/River mesh synthesis (`F11.1`, `F13.2`).

use std::{
    collections::HashMap,
    sync::{Mutex, OnceLock},
};

use bevy::{
    asset::{AssetId, RenderAssetUsages, uuid_handle},
    light::{NotShadowCaster, NotShadowReceiver},
    math::Affine2,
    mesh::{Indices, PrimitiveTopology},
    pbr::{ExtendedMaterial, MaterialExtension, StandardMaterial},
    prelude::*,
    render::render_resource::{AsBindGroup, ShaderType},
    shader::ShaderRef,
};
use digitaltwin_scene::{
    TwinMaterialDef, TwinNodePayload, TwinPrimitiveShape, TwinPropValue, TwinSceneNode,
    TwinWaterKind, TwinWaterMaterialConfig, TwinWaterSurfaceType, TwinWaterWaveKind,
    TwinWaterWaveshape,
};

use crate::{
    asset_hub::BinaryAssetHub,
    gis::triangulate_polygon_2d,
    materials::node_prop_bool,
    postfx::{SceneRuntimeClock, parse_hex_color},
    registry::NodeWorldBounds,
    scene3d::{
        NodeSpawnContext, NodeSpawnOutcome, TwinSceneEntity, should_suppress_shadow_casting,
    },
};

/// Internal WESL shader handle for [`WaterExtension`].
pub const WATER_SHADER_HANDLE: Handle<Shader> =
    uuid_handle!("3d7a1c92-84b5-4f62-9e1a-55c92b0d8102");

/// Strictly 16-byte `Vec4`-aligned uniform buffer for [`WaterExtension`] (WebGPU + WebGL2 safe).
#[derive(ShaderType, Clone, Copy, Debug, PartialEq)]
pub struct WaterExtensionUniform {
    /// `(time_sec * anim_speed, foam_width, depth_alpha_factor, max_transparent_depth)`.
    pub time_and_foam: Vec4,
    /// `(flow_dir.x, flow_dir.y, main_dir_ratio, wave_amplitude)`.
    pub flow_and_wave: Vec4,
    /// `(flow_uv_scale.x, flow_uv_scale.y, flow_uv_offset.x, flow_uv_offset.y)`.
    pub flow_uv: Vec4,
    /// `(water_kind_id, wave_kind_id, map_mode [0=None,1=FlowMap,2=ShallowSim], adaptive_bloom)`.
    pub mode_flags: Vec4,
    /// `(refraction_r, refraction_g, refraction_b, ssr_thickness)`.
    pub refraction_color: Vec4,
    /// `(scatter_r, scatter_g, scatter_b, wireframe)`.
    pub scatter_color: Vec4,
    /// `(crest_foam_strength, bankside_foam_strength, waveshape_id [0=Gerstner,1=Fft,2=NormalMap], flags [bit0=foam_enabled, bit1=use_vertex_displacement])`.
    pub surface_params: Vec4,
    /// `(wave_strength.x, wave_strength.y, wave_strength.z, water_type_id [0=Ocean,1=River,2=Stream,3=Pool])`.
    pub wave_strength: Vec4,
    /// `(normal_uv_scale.x, normal_uv_scale.y, normal_uv_offset.x, normal_uv_offset.y)`.
    pub normal_uv: Vec4,
    /// `(has_normal_tex [0/1], normal_strength, effective_opacity, is_night [0/1])`.
    pub optical_params: Vec4,
    /// `(sun_dir.x, sun_dir.y, sun_dir.z, shallow_heatmap_max_speed [0=off])`.
    pub sun_dir_and_heatmap: Vec4,
    /// `(heatmap_start_r, heatmap_start_g, heatmap_start_b, twilight_warmth [0..1])`.
    pub heatmap_start_color: Vec4,
    /// `(heatmap_end_r, heatmap_end_g, heatmap_end_b, reserved)`.
    pub heatmap_end_color: Vec4,
    /// `(reflection_r, reflection_g, reflection_b, ssr_enabled [0/1])`.
    pub reflection_params: Vec4,
    /// `(reflectance_r, reflectance_g, reflectance_b, f0_coeff [0..1])`.
    pub specular_params: Vec4,
    /// `(specular_intensity [0..2], compute_irradiance_frag [0/1], bankside_foam_thickness_m, has_metric_edge [0/1])`.
    pub optical_ext: Vec4,
}

impl Default for WaterExtensionUniform {
    fn default() -> Self {
        Self {
            time_and_foam: Vec4::new(0.0, 1.0, 0.72, 15.0),
            flow_and_wave: Vec4::new(1.0, 0.0, 0.7, 0.12),
            flow_uv: Vec4::new(1.0, 1.0, 0.0, 0.0),
            mode_flags: Vec4::new(1.0, 0.0, 0.0, 1.0),
            refraction_color: Vec4::new(0.0, 0.216, 0.319, 1.0),
            scatter_color: Vec4::new(0.033, 0.262, 0.262, 0.0),
            surface_params: Vec4::new(1.0, 1.0, 0.0, 1.0),
            wave_strength: Vec4::new(1.0, 1.0, 1.0, 0.0),
            normal_uv: Vec4::new(1.0, 1.0, 0.0, 0.0),
            optical_params: Vec4::new(0.0, 1.0, 1.0, 0.0),
            sun_dir_and_heatmap: Vec4::new(0.35, 0.78, 0.52, 0.0),
            heatmap_start_color: Vec4::new(0.02, 0.65, 0.85, 0.0),
            heatmap_end_color: Vec4::new(0.92, 0.12, 0.12, 0.0),
            reflection_params: Vec4::new(1.0, 1.0, 1.0, 1.0),
            specular_params: Vec4::new(1.0, 1.0, 1.0, 1.0),
            optical_ext: Vec4::new(1.0, 0.0, 1.0, 0.0),
        }
    }
}

/// Custom Bevy [`MaterialExtension`] for animated water surfaces and shallow-water rendering.
#[derive(Asset, TypePath, AsBindGroup, Debug, Clone, Default)]
pub struct WaterExtension {
    /// 16-byte aligned water simulation, flow, wave, and depth shading parameters.
    #[uniform(100)]
    pub uniforms: WaterExtensionUniform,
    /// Optional flow map (`use_flow_map`) or packed shallow-water state texture (`Rgba8Unorm`).
    #[texture(101)]
    #[sampler(102)]
    pub flow_map: Option<Handle<Image>>,
    /// Optional animated water ripple normal map (`TwinPbrMaterialConfig::normal_texture_url`).
    #[texture(103)]
    #[sampler(104)]
    pub normal_texture: Option<Handle<Image>>,
}

/// Extended water material combining [`StandardMaterial`] with [`WaterExtension`].
pub type WaterExtendedMaterial = ExtendedMaterial<StandardMaterial, WaterExtension>;

impl MaterialExtension for WaterExtension {
    fn vertex_shader() -> ShaderRef {
        WATER_SHADER_HANDLE.into()
    }

    fn fragment_shader() -> ShaderRef {
        WATER_SHADER_HANDLE.into()
    }

    fn deferred_fragment_shader() -> ShaderRef {
        WATER_SHADER_HANDLE.into()
    }
}

/// Resolved water material parameters used to build or upgrade water surfaces.
#[derive(Debug, Clone)]
pub struct WaterUpgradeSpec {
    /// Material configuration from `TwinMaterialDef::water` (or defaults).
    pub config: TwinWaterMaterialConfig,
    /// Body preset (`Ocean`, `Lake`, `Pool`, `River`).
    pub water_kind: TwinWaterKind,
    /// Wave spectrum model (`Gerstner`, `Fft`).
    pub wave_kind: TwinWaterWaveKind,
    /// SSR raymarch thickness parameter.
    pub ssr_thickness: f32,
    /// When true, water surface only renders during night phase.
    pub only_at_night: bool,
    /// Current night flag at spawn/resolve time.
    pub is_night: bool,
    /// Effective opacity multiplier (`node.opacity`).
    pub opacity: f32,
    /// Optional water ripple normal map URL (`TwinPbrMaterialConfig::normal_texture_url`).
    pub normal_texture_url: Option<String>,
    /// Optional water albedo color (`TwinPbrMaterialConfig::albedo_color`).
    pub albedo_color: Option<String>,
    /// UV tiling scale for surface normal/albedo maps (`TwinPbrMaterialConfig::albedo_uv_scale`).
    pub albedo_uv_scale: [f32; 2],
    /// UV offset for surface normal/albedo maps (`TwinPbrMaterialConfig::albedo_uv_offset`).
    pub albedo_uv_offset: [f32; 2],
    /// Normal map relief multiplier (`TwinPbrMaterialConfig::normal_strength`).
    pub normal_strength: f32,
    /// Base PBR alpha multiplier (`TwinPbrMaterialConfig::alpha`).
    pub pbr_alpha: f32,
    /// Screen-space reflection toggle (`ssr-enabled`).
    pub ssr_enabled: bool,
    /// Reflection color tint (`reflection-color` / `reflectivity_color`).
    pub reflection_color: Option<String>,
    /// F0 reflectance color tint (`reflectance-color` / `reflectivity_color`).
    pub reflectance_color: Option<String>,
    /// Fresnel F0 coefficient (`f0-factor`, `0.0..=1.0`).
    pub f0_coeff: f32,
    /// Specular glint intensity (`specular-intensity`, `0.0..=2.0`).
    pub specular_intensity: f32,
    /// Fragment normal irradiance coupling (`compute-irradiance-fragment`).
    pub compute_irradiance_fragment: bool,
    /// True when the mesh stores metric distance-to-boundary in `UV_1.x`.
    pub has_metric_edge_dist: bool,
    /// Effective node visibility (`node.visible && !surfaceAuthoringHidden`) preserved across ticks.
    pub node_visible: bool,
}

impl Default for WaterUpgradeSpec {
    fn default() -> Self {
        Self {
            config: TwinWaterMaterialConfig::default(),
            water_kind: TwinWaterKind::Lake,
            wave_kind: TwinWaterWaveKind::Gerstner,
            ssr_thickness: 1.0,
            only_at_night: false,
            is_night: false,
            opacity: 1.0,
            normal_texture_url: None,
            albedo_color: None,
            albedo_uv_scale: [1.0, 1.0],
            albedo_uv_offset: [0.0, 0.0],
            normal_strength: 1.0,
            pbr_alpha: 1.0,
            ssr_enabled: true,
            reflection_color: None,
            reflectance_color: None,
            f0_coeff: 1.0,
            specular_intensity: 1.0,
            compute_irradiance_fragment: false,
            has_metric_edge_dist: false,
            node_visible: true,
        }
    }
}

/// Scales unit water UV tiling (`<= 2.0`) proportionally to Shanhaibi's `[10.0, 10.0]` scale on
/// large `1000×1000` ground planes while preserving explicit multi-tile UVs such as `[10.0, 10.0]`.
#[must_use]
pub(crate) fn scale_water_uv_for_large_plane(
    node: &TwinSceneNode,
    base_scale: [f32; 2],
) -> [f32; 2] {
    let Some(TwinNodePayload::Primitive {
        shape: TwinPrimitiveShape::Plane,
        width,
        depth,
        ..
    }) = &node.payload
    else {
        return base_scale;
    };
    if !width.is_finite() || !depth.is_finite() || *width < 50.0 || *depth < 50.0 {
        return base_scale;
    }
    if base_scale[0].abs() > 2.0 || base_scale[1].abs() > 2.0 {
        return base_scale;
    }
    let scale_axis = |raw: f32, extent: f32| -> f32 {
        let sign = if raw.is_finite() && raw < 0.0 {
            -1.0
        } else {
            1.0
        };
        sign * (extent / 100.0).clamp(4.0, 16.0)
    };
    [
        scale_axis(base_scale[0], *width),
        scale_axis(base_scale[1], *depth),
    ]
}

fn read_material_extra_vec2(def: Option<&TwinMaterialDef>, key: &str) -> Option<[f32; 2]> {
    let val = def?.extra_props.get(key)?;
    match val {
        TwinPropValue::FloatList(list) if list.len() >= 2 => {
            let x = list[0] as f32;
            let y = list[1] as f32;
            if x.is_finite() && y.is_finite() {
                Some([x, y])
            } else {
                None
            }
        }
        TwinPropValue::Vec3(v) if v[0].is_finite() && v[1].is_finite() => Some([v[0], v[1]]),
        _ => None,
    }
}

fn read_material_extra_str<'a>(def: Option<&'a TwinMaterialDef>, keys: &[&str]) -> Option<&'a str> {
    let extra = &def?.extra_props;
    for key in keys {
        if let Some(TwinPropValue::Str(s)) = extra.get(*key) {
            let trimmed = s.trim();
            if !trimmed.is_empty() {
                return Some(trimmed);
            }
        }
    }
    None
}

fn read_material_extra_f32(def: Option<&TwinMaterialDef>, keys: &[&str]) -> Option<f32> {
    let extra = &def?.extra_props;
    for key in keys {
        match extra.get(*key) {
            Some(TwinPropValue::Float(v)) if v.is_finite() => return Some(*v as f32),
            Some(TwinPropValue::Int(i)) => return Some(*i as f32),
            _ => {}
        }
    }
    None
}

fn read_material_extra_bool(
    def: Option<&TwinMaterialDef>,
    keys: &[&str],
    default_val: bool,
) -> bool {
    let Some(extra) = def.map(|m| &m.extra_props) else {
        return default_val;
    };
    for key in keys {
        if let Some(TwinPropValue::Bool(b)) = extra.get(*key) {
            return *b;
        }
    }
    default_val
}

fn read_node_river_widths(node: &TwinSceneNode) -> Option<Vec<f32>> {
    let list = match node.extra_props.get("widths") {
        Some(TwinPropValue::FloatList(v)) if !v.is_empty() => v,
        _ => return None,
    };
    let widths: Vec<f32> = list
        .iter()
        .map(|&v| {
            let f = v as f32;
            if f.is_finite() && f > 0.05 {
                f.clamp(0.5, MAX_WATER_COORD)
            } else {
                10.0
            }
        })
        .collect();
    if widths.is_empty() {
        None
    } else {
        Some(widths)
    }
}

impl WaterUpgradeSpec {
    /// Constructs a [`WaterUpgradeSpec`] from an optional [`TwinMaterialDef`] (combining `water`
    /// and `pbr` library fields such as `normal_texture_url`, `albedo_color`, `albedo_uv_scale`,
    /// `ssr_enabled`, `f0_coeff`, `specular_intensity`, and `alpha`) together with node-level settings.
    #[must_use]
    pub fn from_material_def(
        def: Option<&TwinMaterialDef>,
        node: &TwinSceneNode,
        water_kind: TwinWaterKind,
        wave_kind: TwinWaterWaveKind,
        ssr_thickness: f32,
        is_night: bool,
    ) -> Self {
        let config = def.and_then(|m| m.water.clone()).unwrap_or_default();
        let pbr = def.and_then(|m| m.pbr.as_ref());
        let uv_scale = read_material_extra_vec2(def, "bump-texture-uvScale")
            .unwrap_or_else(|| pbr.map_or([1.0, 1.0], |p| p.albedo_uv_scale));
        let uv_offset = read_material_extra_vec2(def, "bump-texture-uvOffset")
            .unwrap_or_else(|| pbr.map_or([0.0, 0.0], |p| p.albedo_uv_offset));
        let reflection_color =
            read_material_extra_str(def, &["reflectionColor", "reflection-color"])
                .map(str::to_owned)
                .or_else(|| {
                    pbr.map(|p| p.reflectivity_color.trim())
                        .filter(|s| !s.is_empty())
                        .map(str::to_owned)
                });
        let reflectance_color =
            read_material_extra_str(def, &["reflectanceColor", "reflectance-color"])
                .map(str::to_owned)
                .or_else(|| reflection_color.clone());
        let f0_coeff = read_material_extra_f32(def, &["f0-factor", "f0Coeff"])
            .or_else(|| pbr.map(|p| p.f0_coeff))
            .unwrap_or(1.0);
        let specular_intensity =
            read_material_extra_f32(def, &["specularIntensity", "specular-intensity"])
                .unwrap_or(1.0);
        let compute_irradiance_fragment = read_material_extra_bool(
            def,
            &["compute-irradiance-fragment", "computeIrradianceFragment"],
            false,
        );
        let ssr_enabled = read_material_extra_bool(
            def,
            &["ssr-enabled", "ssrEnabled"],
            pbr.is_none_or(|p| p.ssr_enabled),
        );
        let has_metric_edge_dist = matches!(node.payload, Some(TwinNodePayload::Water { .. }));
        let authoring_hidden = node_prop_bool(node, &["surfaceAuthoringHidden"], false);
        let node_visible = node.visible && !authoring_hidden;
        Self {
            config,
            water_kind,
            wave_kind,
            ssr_thickness,
            only_at_night: is_water_only_at_night(node),
            is_night,
            opacity: node.opacity,
            normal_texture_url: pbr
                .and_then(|p| p.normal_texture_url.as_deref())
                .map(str::trim)
                .filter(|u| !u.is_empty())
                .map(str::to_owned),
            albedo_color: pbr.map(|p| p.albedo_color.clone()),
            albedo_uv_scale: scale_water_uv_for_large_plane(node, uv_scale),
            albedo_uv_offset: uv_offset,
            normal_strength: pbr.map_or(1.0, |p| p.normal_strength),
            pbr_alpha: pbr.map_or(1.0, |p| p.alpha),
            ssr_enabled,
            reflection_color,
            reflectance_color,
            f0_coeff,
            specular_intensity,
            compute_irradiance_fragment,
            has_metric_edge_dist,
            node_visible,
        }
    }
}

type PendingWaterQueue = Mutex<Vec<(AssetId<StandardMaterial>, WaterUpgradeSpec)>>;

fn pending_water_queue() -> &'static PendingWaterQueue {
    static QUEUE: OnceLock<PendingWaterQueue> = OnceLock::new();
    QUEUE.get_or_init(|| Mutex::new(Vec::new()))
}

/// Enqueues a `StandardMaterial` created for a `TwinMaterialKind::Water` reference so
/// `MaterialsPlugin`'s `PostUpdate` pass can promote `Primitive` water meshes (e.g. `spring-blue-060`).
pub fn enqueue_water_standard_material(id: AssetId<StandardMaterial>, spec: WaterUpgradeSpec) {
    let mut guard = pending_water_queue()
        .lock()
        .unwrap_or_else(std::sync::PoisonError::into_inner);
    if guard.len() >= 1024 {
        guard.drain(0..512);
    }
    guard.push((id, spec));
}

/// Registry mapping `StandardMaterial` asset IDs produced by `resolve_node_material`
/// for `TwinMaterialKind::Water` into full [`WaterUpgradeSpec`] parameters.
#[derive(Resource, Default, Debug)]
pub struct WaterStandardMaterialRegistry {
    specs: HashMap<AssetId<StandardMaterial>, WaterUpgradeSpec>,
}

impl WaterStandardMaterialRegistry {
    /// Drains all newly queued water material IDs from [`resolve_node_material`].
    pub fn drain_pending(&mut self) {
        let mut guard = pending_water_queue()
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner);
        for (id, spec) in guard.drain(..) {
            self.specs.insert(id, spec);
        }
    }

    /// Drains only queued water material IDs that belong to `std_materials` (preserving entries
    /// queued by other concurrent `App` instances up to a bounded capacity).
    pub fn drain_pending_matching(&mut self, std_materials: Option<&Assets<StandardMaterial>>) {
        let Some(assets) = std_materials else {
            return;
        };
        let mut guard = pending_water_queue()
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner);
        if guard.is_empty() {
            return;
        }
        let mut retained = Vec::new();
        for (id, spec) in guard.drain(..) {
            if assets.get(id).is_some() {
                self.specs.insert(id, spec);
            } else {
                retained.push((id, spec));
            }
        }
        if retained.len() > 1024 {
            let excess = retained.len() - 1024;
            retained.drain(0..excess);
        }
        *guard = retained;
    }

    /// Registers a `StandardMaterial` asset ID explicitly.
    pub fn register(&mut self, id: AssetId<StandardMaterial>, spec: WaterUpgradeSpec) {
        self.specs.insert(id, spec);
    }

    /// Looks up the water upgrade spec for a `StandardMaterial` handle ID.
    #[must_use]
    pub fn get(&self, id: AssetId<StandardMaterial>) -> Option<&WaterUpgradeSpec> {
        self.specs.get(&id)
    }

    /// Returns `true` if `id` is registered as a Water promotion candidate.
    #[must_use]
    pub fn contains(&self, id: AssetId<StandardMaterial>) -> bool {
        self.specs.contains_key(&id)
    }
}

/// Marker/state attached to spawned `Water` entities pending GPU [`WaterExtendedMaterial`] upgrade.
#[derive(Component, Debug, Clone)]
pub struct WaterSurfaceRuntime {
    /// Canvas slot index (`0..31`).
    pub slot: usize,
    /// Full water upgrade parameters.
    pub spec: WaterUpgradeSpec,
    /// Fallback standard material used before upgrade (or in headless mode).
    pub base_standard: StandardMaterial,
    /// Mesh handle owned by this water entity for zero-despawn in-place geometry updates.
    pub mesh_handle: Handle<Mesh>,
    /// Active [`WaterExtendedMaterial`] handle once upgraded, mutated in place on edits.
    pub water_mat_handle: Option<Handle<WaterExtendedMaterial>>,
    /// Hash of mesh-shaping geometry parameters to skip unchanged mesh rebuilds.
    pub geometry_signature: u64,
    /// Whether this entity has already been upgraded to `MeshMaterial3d<WaterExtendedMaterial>`.
    pub upgraded: bool,
}

/// Owned snapshot of water mesh parameters for deferred in-place geometry rebuilds.
#[derive(Debug, Clone)]
pub struct OwnedWaterMeshParams {
    /// Body preset (`Ocean`, `Lake`, `Pool`, `River`).
    pub water_kind: TwinWaterKind,
    /// Plane width (or river fallback width).
    pub size_x: f32,
    /// Plane depth.
    pub size_z: f32,
    /// Grid subdivisions per axis.
    pub subdivisions: u32,
    /// Whether `points` define a river ribbon or closed lake/pool polygon.
    pub use_curve: bool,
    /// Spline / polygon control points.
    pub points: Vec<[f32; 3]>,
    /// Optional per-point river widths in meters (`node.extra_props["widths"]`).
    pub widths: Option<Vec<f32>>,
    /// River width multiplier (`width-scale`).
    pub width_ratio: f32,
    /// Catmull-Rom smoothing factor.
    pub smoothness: f32,
    /// Whether the spline is closed.
    pub closed: bool,
}

impl OwnedWaterMeshParams {
    /// Builds a [`Mesh`] from these owned parameters.
    #[must_use]
    pub fn build_mesh(&self) -> Mesh {
        let params = WaterMeshParams {
            water_kind: self.water_kind,
            size_x: self.size_x,
            size_z: self.size_z,
            subdivisions: self.subdivisions,
            use_curve: self.use_curve,
            points: &self.points,
            width_ratio: self.width_ratio,
            smoothness: self.smoothness,
            closed: self.closed,
        };
        build_water_mesh_with_widths(&params, self.widths.as_deref())
    }
}

/// Queued zero-despawn in-place update for a live `Water` entity (material, transform, or mesh).
#[derive(Component, Debug, Clone)]
pub struct PendingWaterInPlaceUpdate {
    /// Updated water material specification.
    pub spec: WaterUpgradeSpec,
    /// Updated fallback `StandardMaterial` matching `spec`.
    pub base_standard: StandardMaterial,
    /// Signature of the target node geometry; mesh is rebuilt only when this differs.
    pub geometry_signature: u64,
    /// Owned mesh parameters used only if `geometry_signature` changed.
    pub mesh_input: OwnedWaterMeshParams,
}

/// Queued zero-despawn in-place water material update for non-`WaterSurfaceRuntime` entities
/// (e.g. `MaterialBrush` water splats or `Primitive` meshes referencing a `TwinMaterialKind::Water`).
#[derive(Component, Debug, Clone)]
pub struct PendingWaterMaterialOnlyUpdate {
    /// Updated water material specification.
    pub spec: WaterUpgradeSpec,
    /// Updated fallback `StandardMaterial` matching `spec`.
    pub base_standard: StandardMaterial,
}

/// Component attached to active [`WaterExtendedMaterial`] entities for per-frame wave/flow animation.
#[derive(Component, Debug, Clone, Copy)]
pub struct WaterAnimatedMaterial {
    /// Canvas slot index (`0..31`).
    pub slot: usize,
    /// Wave & flow animation speed multiplier.
    pub anim_speed: f32,
    /// Whether this water body is visible only at night (`onlyAtNight`).
    pub only_at_night: bool,
    /// Effective node visibility (`node.visible && !surfaceAuthoringHidden`).
    pub node_visible: bool,
}

/// Returns whether `node` specifies `onlyAtNight` / `only-at-night` / `night_only`.
#[must_use]
pub fn is_water_only_at_night(node: &TwinSceneNode) -> bool {
    node.night_only
        || node_prop_bool(
            node,
            &["onlyAtNight", "only-at-night", "only_at_night"],
            false,
        )
}

fn water_kind_to_id(kind: TwinWaterKind) -> f32 {
    match kind {
        TwinWaterKind::Ocean => 0.0,
        TwinWaterKind::Lake => 1.0,
        TwinWaterKind::Pool => 2.0,
        TwinWaterKind::River => 3.0,
    }
}

fn default_wave_amplitude(kind: TwinWaterKind) -> f32 {
    match kind {
        TwinWaterKind::Ocean => 0.35,
        TwinWaterKind::Lake => 0.12,
        TwinWaterKind::Pool => 0.04,
        TwinWaterKind::River => 0.14,
    }
}

fn resolve_water_uv_pair(scale: [f32; 2], offset: [f32; 2]) -> (Vec2, Vec2) {
    let sx = if scale[0].is_finite() && scale[0].abs() > 1e-4 {
        scale[0]
    } else {
        1.0
    };
    let sy = if scale[1].is_finite() && scale[1].abs() > 1e-4 {
        scale[1]
    } else {
        1.0
    };
    let ox = clamp_finite_range(offset[0], -1000.0, 1000.0, 0.0);
    let oy = clamp_finite_range(offset[1], -1000.0, 1000.0, 0.0);
    (Vec2::new(sx, sy), Vec2::new(ox, oy))
}

fn resolve_water_colors(spec: &WaterUpgradeSpec) -> (Color, Color) {
    let cfg = &spec.config;
    let default_refract = Color::srgb(0.11, 0.42, 0.52);
    let default_scatter = Color::srgb(0.05, 0.30, 0.39);
    let mut refract = parse_hex_color(&cfg.refraction_color).unwrap_or(default_refract);
    let mut scatter = parse_hex_color(&cfg.scatter_color).unwrap_or(default_scatter);
    let refract_trim = cfg.refraction_color.trim();
    let refract_is_default = refract_trim.eq_ignore_ascii_case("#1b6b84")
        || refract_trim.eq_ignore_ascii_case("#1d6f8a")
        || refract_trim.eq_ignore_ascii_case("#008099");
    let scatter_trim = cfg.scatter_color.trim();
    let scatter_is_default = scatter_trim.eq_ignore_ascii_case("#0e4d64")
        || scatter_trim.eq_ignore_ascii_case("#0d3b4c")
        || scatter_trim.eq_ignore_ascii_case("#338c8c");
    let mut refract_customized = !refract_is_default;

    if let Some(albedo_hex) = spec.albedo_color.as_deref().map(str::trim)
        && !albedo_hex.is_empty()
        && let Some(albedo_col) = parse_hex_color(albedo_hex)
    {
        let s = albedo_col.to_srgba();
        let is_near_white = s.red > 0.98 && s.green > 0.98 && s.blue > 0.98;
        if !is_near_white {
            if refract_is_default {
                refract = albedo_col;
                refract_customized = true;
            } else if !cfg.refraction_color.trim().eq_ignore_ascii_case(albedo_hex) {
                let rl = refract.to_linear();
                let al = albedo_col.to_linear();
                refract = Color::LinearRgba(LinearRgba::rgb(
                    (rl.red + al.red) * 0.5,
                    (rl.green + al.green) * 0.5,
                    (rl.blue + al.blue) * 0.5,
                ));
                refract_customized = true;
            }
        }
    }

    if scatter_is_default && refract_customized {
        let rl = refract.to_linear();
        scatter = Color::LinearRgba(LinearRgba::rgb(
            rl.red * 0.38,
            rl.green * 0.38,
            rl.blue * 0.38,
        ));
    }
    (refract, scatter)
}

fn resolve_water_image_url(
    url: Option<&str>,
    binary_hub: Option<&BinaryAssetHub>,
) -> Option<Handle<Image>> {
    url.map(str::trim)
        .filter(|u| !u.is_empty())
        .and_then(|u| binary_hub?.resolve_image(u, true))
}

/// Builds a fallback [`StandardMaterial`] representing a Shanhaibi water material.
#[must_use]
pub fn build_water_standard_material(
    spec: &WaterUpgradeSpec,
    binary_hub: Option<&BinaryAssetHub>,
) -> StandardMaterial {
    let (refract, scatter) = resolve_water_colors(spec);
    let r = refract.to_srgba();
    let s = scatter.to_srgba();
    let depth_alpha_factor = clamp_finite_range(spec.config.depth_alpha_factor, 0.0, 1.0, 0.5);
    let pbr_alpha = clamp_finite_range(spec.pbr_alpha, 0.05, 1.0, 1.0);
    let opacity = clamp_finite_range(spec.opacity, 0.05, 1.0, 1.0) * pbr_alpha;
    let alpha = (0.45 + depth_alpha_factor * 0.42) * opacity;
    let base_color = Color::srgba(
        (r.red * 0.6 + s.red * 0.4).clamp(0.0, 1.0),
        (r.green * 0.6 + s.green * 0.4).clamp(0.0, 1.0),
        (r.blue * 0.6 + s.blue * 0.4).clamp(0.0, 1.0),
        alpha.clamp(0.10, 0.96),
    );
    let normal_tex = if spec.config.waveshape_type == TwinWaterWaveshape::NormalMap {
        resolve_water_image_url(spec.normal_texture_url.as_deref(), binary_hub)
    } else {
        None
    }
    .or_else(|| {
        if spec.config.use_flow_map {
            resolve_water_image_url(spec.config.flow_map_url.as_deref(), binary_hub)
        } else {
            None
        }
    });
    let (uv_scale, uv_offset) = resolve_water_uv_pair(spec.albedo_uv_scale, spec.albedo_uv_offset);

    StandardMaterial {
        base_color,
        perceptual_roughness: 0.38,
        metallic: 0.0,
        reflectance: 0.16,
        ior: 1.333,
        normal_map_texture: normal_tex,
        uv_transform: Affine2::from_scale_angle_translation(uv_scale, 0.0, uv_offset),
        double_sided: true,
        cull_mode: None,
        alpha_mode: AlphaMode::Blend,
        ..default()
    }
}

fn clamp_finite_range(v: f32, min: f32, max: f32, fallback: f32) -> f32 {
    if v.is_finite() {
        v.clamp(min, max)
    } else {
        fallback
    }
}

/// Builds a full [`WaterExtendedMaterial`] from [`WaterUpgradeSpec`] and optional simulation/flow texture.
#[must_use]
pub fn build_water_extended_material(
    spec: &WaterUpgradeSpec,
    base: StandardMaterial,
    flow_map: Option<Handle<Image>>,
    shallow_sim_map: Option<Handle<Image>>,
) -> WaterExtendedMaterial {
    build_water_extended_material_with_normal(spec, base, flow_map, shallow_sim_map, None)
}

/// Builds a full [`WaterExtendedMaterial`] from [`WaterUpgradeSpec`], optional simulation/flow
/// texture, and optional animated surface normal map (`normal_texture_url`).
#[must_use]
pub fn build_water_extended_material_with_normal(
    spec: &WaterUpgradeSpec,
    base: StandardMaterial,
    flow_map: Option<Handle<Image>>,
    shallow_sim_map: Option<Handle<Image>>,
    normal_texture: Option<Handle<Image>>,
) -> WaterExtendedMaterial {
    let cfg = &spec.config;
    let (refract_col, scatter_col) = resolve_water_colors(spec);
    let refract = refract_col.to_linear();
    let scatter = scatter_col.to_linear();

    let (map_mode, bound_tex) = if let Some(sim_tex) = shallow_sim_map {
        (2.0_f32, Some(sim_tex))
    } else if cfg.use_flow_map && flow_map.is_some() {
        (1.0_f32, flow_map)
    } else {
        (0.0_f32, None)
    };

    let flow_len = Vec2::from_array(cfg.flow_dir).length();
    let flow_dir = if flow_len > 1e-4 && cfg.flow_dir[0].is_finite() && cfg.flow_dir[1].is_finite()
    {
        Vec2::from_array(cfg.flow_dir) / flow_len
    } else {
        Vec2::X
    };
    let mut wave_amp = if map_mode > 1.5 || cfg.waveshape_type == TwinWaterWaveshape::NormalMap {
        0.0
    } else {
        default_wave_amplitude(spec.water_kind)
    };
    if wave_amp > 0.0 && cfg.water_type == TwinWaterSurfaceType::Pool {
        wave_amp *= 0.25;
    }

    let mut base_mat = base;
    // Strip the static StandardMaterial normal map so Bevy doesn't freeze a copy under animated waves.
    base_mat.normal_map_texture = None;
    base_mat.double_sided = true;
    base_mat.cull_mode = None;
    base_mat.alpha_mode = AlphaMode::Blend;

    let foam_width = clamp_finite_range(cfg.foam_width, 0.0, 4.0, 0.6);
    let depth_alpha_factor = clamp_finite_range(cfg.depth_alpha_factor, 0.0, 1.0, 0.5);
    let max_transparent_depth = clamp_finite_range(cfg.max_transparent_depth, 0.2, 200.0, 12.0);
    let main_dir_ratio = clamp_finite_range(cfg.main_dir_ratio, 0.0, 1.0, 0.7);
    let ssr_thickness = clamp_finite_range(spec.ssr_thickness, 0.05, 50.0, 1.0);
    let crest_foam_strength = clamp_finite_range(cfg.crest_foam_strength, 0.0, 2.0, 1.0);
    let bankside_foam_strength = clamp_finite_range(cfg.bankside_foam_strength, 0.0, 2.0, 1.0);
    let waveshape_id = match cfg.waveshape_type {
        TwinWaterWaveshape::Gerstner => 0.0,
        TwinWaterWaveshape::Fft => 1.0,
        TwinWaterWaveshape::NormalMap => 2.0,
    };
    let water_type_id = match cfg.water_type {
        TwinWaterSurfaceType::Ocean => 0.0,
        TwinWaterSurfaceType::River => 1.0,
        TwinWaterSurfaceType::Stream => 2.0,
        TwinWaterSurfaceType::Pool => 3.0,
    };
    let surface_flags = (if cfg.foam_enabled { 1.0 } else { 0.0 })
        + (if cfg.use_vertex_displacement {
            2.0
        } else {
            0.0
        });
    let ws_x = clamp_finite_range(cfg.wave_strength[0], 0.0, 4.0, 1.0);
    let ws_y = clamp_finite_range(cfg.wave_strength[1], 0.0, 4.0, 1.0);
    let ws_z = clamp_finite_range(cfg.wave_strength[2], 0.0, 4.0, 1.0);
    let (albedo_scale, albedo_offset) =
        resolve_water_uv_pair(spec.albedo_uv_scale, spec.albedo_uv_offset);
    let (flow_scale, flow_offset) = resolve_water_uv_pair(cfg.flow_uv_scale, cfg.flow_uv_offset);
    let normal_strength = clamp_finite_range(spec.normal_strength, 0.0, 4.0, 1.0);
    let effective_opacity = (clamp_finite_range(spec.pbr_alpha, 0.05, 1.0, 1.0)
        * clamp_finite_range(spec.opacity, 0.05, 1.0, 1.0))
    .clamp(0.05, 1.0);
    let refl_col = spec
        .reflection_color
        .as_deref()
        .and_then(parse_hex_color)
        .unwrap_or(Color::WHITE)
        .to_linear();
    let f0_tint = spec
        .reflectance_color
        .as_deref()
        .and_then(parse_hex_color)
        .unwrap_or(Color::WHITE)
        .to_linear();
    let f0_coeff = clamp_finite_range(spec.f0_coeff, 0.0, 1.0, 1.0);
    let specular_intensity = clamp_finite_range(spec.specular_intensity, 0.0, 2.0, 1.0);
    let bankside_foam_thickness_m = clamp_finite_range(cfg.foam_width, 0.05, 20.0, 1.0);

    WaterExtendedMaterial {
        base: base_mat,
        extension: WaterExtension {
            uniforms: WaterExtensionUniform {
                time_and_foam: Vec4::new(
                    0.0,
                    foam_width,
                    depth_alpha_factor,
                    max_transparent_depth,
                ),
                flow_and_wave: Vec4::new(flow_dir.x, flow_dir.y, main_dir_ratio, wave_amp),
                flow_uv: Vec4::new(
                    flow_scale.x * albedo_scale.x,
                    flow_scale.y * albedo_scale.y,
                    flow_offset.x + albedo_offset.x,
                    flow_offset.y + albedo_offset.y,
                ),
                mode_flags: Vec4::new(
                    water_kind_to_id(spec.water_kind),
                    if cfg.waveshape_type != TwinWaterWaveshape::NormalMap
                        && (spec.wave_kind == TwinWaterWaveKind::Fft
                            || cfg.waveshape_type == TwinWaterWaveshape::Fft)
                    {
                        1.0
                    } else {
                        0.0
                    },
                    map_mode,
                    if cfg.adaptive_bloom { 1.0 } else { 0.0 },
                ),
                refraction_color: Vec4::new(
                    refract.red,
                    refract.green,
                    refract.blue,
                    ssr_thickness,
                ),
                scatter_color: Vec4::new(
                    scatter.red,
                    scatter.green,
                    scatter.blue,
                    if cfg.wireframe { 1.0 } else { 0.0 },
                ),
                surface_params: Vec4::new(
                    crest_foam_strength,
                    bankside_foam_strength,
                    waveshape_id,
                    surface_flags,
                ),
                wave_strength: Vec4::new(ws_x, ws_y, ws_z, water_type_id),
                normal_uv: Vec4::new(
                    albedo_scale.x,
                    albedo_scale.y,
                    albedo_offset.x,
                    albedo_offset.y,
                ),
                optical_params: Vec4::new(
                    if cfg.waveshape_type == TwinWaterWaveshape::NormalMap
                        && normal_texture.is_some()
                    {
                        1.0
                    } else {
                        0.0
                    },
                    normal_strength,
                    effective_opacity,
                    if spec.is_night { 1.0 } else { 0.0 },
                ),
                sun_dir_and_heatmap: Vec4::new(0.35, 0.78, 0.52, 0.0),
                heatmap_start_color: Vec4::new(0.02, 0.65, 0.85, 0.0),
                heatmap_end_color: Vec4::new(0.92, 0.12, 0.12, 0.0),
                reflection_params: Vec4::new(
                    refl_col.red,
                    refl_col.green,
                    refl_col.blue,
                    if spec.ssr_enabled { 1.0 } else { 0.0 },
                ),
                specular_params: Vec4::new(f0_tint.red, f0_tint.green, f0_tint.blue, f0_coeff),
                optical_ext: Vec4::new(
                    specular_intensity,
                    if spec.compute_irradiance_fragment {
                        1.0
                    } else {
                        0.0
                    },
                    bankside_foam_thickness_m,
                    if spec.has_metric_edge_dist && map_mode < 1.5 {
                        1.0
                    } else {
                        0.0
                    },
                ),
            },
            flow_map: bound_tex,
            normal_texture,
        },
    }
}

/// Mutates an existing [`WaterExtendedMaterial`] in place while preserving its live animation phase,
/// sun direction, and shallow-water heatmap/simulation bindings (zero despawn, zero flicker).
pub fn apply_water_spec_to_extended_material(
    existing: &mut WaterExtendedMaterial,
    spec: &WaterUpgradeSpec,
    base: StandardMaterial,
    flow_map: Option<Handle<Image>>,
    shallow_sim_map: Option<Handle<Image>>,
    normal_texture: Option<Handle<Image>>,
) {
    let prev_phase = existing.extension.uniforms.time_and_foam.x;
    let prev_sun = existing.extension.uniforms.sun_dir_and_heatmap;
    let prev_hm_start = existing.extension.uniforms.heatmap_start_color;
    let prev_hm_end = existing.extension.uniforms.heatmap_end_color;
    let mut rebuilt = build_water_extended_material_with_normal(
        spec,
        base,
        flow_map,
        shallow_sim_map,
        normal_texture,
    );
    rebuilt.extension.uniforms.time_and_foam.x = prev_phase;
    rebuilt.extension.uniforms.sun_dir_and_heatmap = prev_sun;
    rebuilt.extension.uniforms.heatmap_start_color = prev_hm_start;
    rebuilt.extension.uniforms.heatmap_end_color = prev_hm_end;
    *existing = rebuilt;
}

/// Evaluates Catmull-Rom spline position for 4 control points and `t` in `[0, 1]`.
#[must_use]
pub fn catmull_rom_vec3(p0: Vec3, p1: Vec3, p2: Vec3, p3: Vec3, t: f32) -> Vec3 {
    let t2 = t * t;
    let t3 = t2 * t;
    0.5 * ((2.0 * p1)
        + (-p0 + p2) * t
        + (2.0 * p0 - 5.0 * p1 + 4.0 * p2 - p3) * t2
        + (-p0 + 3.0 * p1 - 3.0 * p2 + p3) * t3)
}

const MAX_WATER_COORD: f32 = 1.0e7;

fn point_to_segment_dist_2d(px: f32, pz: f32, ax: f32, az: f32, bx: f32, bz: f32) -> f32 {
    let abx = bx - ax;
    let abz = bz - az;
    let ab_len_sq = abx * abx + abz * abz;
    if ab_len_sq <= 1e-10 {
        return ((px - ax).powi(2) + (pz - az).powi(2)).sqrt();
    }
    let t = (((px - ax) * abx + (pz - az) * abz) / ab_len_sq).clamp(0.0, 1.0);
    let cx = ax + abx * t;
    let cz = az + abz * t;
    ((px - cx).powi(2) + (pz - cz).powi(2)).sqrt()
}

fn distance_to_ring_2d(px: f32, pz: f32, ring: &[Vec3]) -> f32 {
    let n = ring.len();
    if n < 2 {
        return 0.0;
    }
    let mut best = f32::INFINITY;
    for i in 0..n {
        let a = ring[i];
        let b = ring[(i + 1) % n];
        let d = point_to_segment_dist_2d(px, pz, a.x, a.z, b.x, b.z);
        if d < best {
            best = d;
        }
    }
    if best.is_finite() { best } else { 0.0 }
}

/// Generates a subdivided horizontal plane mesh (`size_x` x `size_z`) for Ocean/Lake/Pool water.
#[must_use]
pub fn build_subdivided_water_plane(size_x: f32, size_z: f32, subdivisions: u32) -> Mesh {
    let sx = if size_x.is_finite() {
        size_x.abs().clamp(0.5, MAX_WATER_COORD)
    } else {
        10.0
    };
    let sz = if size_z.is_finite() {
        size_z.abs().clamp(0.5, MAX_WATER_COORD)
    } else {
        10.0
    };
    let segs = subdivisions.clamp(1, 192) as usize;
    let cols = segs + 1;
    let rows = segs + 1;
    let vert_count = cols * rows;

    let mut positions = Vec::with_capacity(vert_count);
    let mut normals = Vec::with_capacity(vert_count);
    let mut uv0 = Vec::with_capacity(vert_count);
    let mut uv1 = Vec::with_capacity(vert_count);

    for r in 0..rows {
        let v = r as f32 / segs as f32;
        let z = (v - 0.5) * sz;
        let dz = (0.5 * sz - z.abs()).max(0.0);
        for c in 0..cols {
            let u = c as f32 / segs as f32;
            let x = (u - 0.5) * sx;
            let dx = (0.5 * sx - x.abs()).max(0.0);
            let edge_dist_m = dx.min(dz);
            positions.push([x, 0.0, z]);
            normals.push([0.0, 1.0, 0.0]);
            uv0.push([u, v]);
            uv1.push([edge_dist_m, 0.0]);
        }
    }

    let mut indices = Vec::with_capacity(segs * segs * 6);
    for r in 0..segs {
        for c in 0..segs {
            let i0 = (r * cols + c) as u32;
            let i1 = i0 + 1;
            let i2 = ((r + 1) * cols + c) as u32;
            let i3 = i2 + 1;
            indices.extend_from_slice(&[i0, i2, i1, i1, i2, i3]);
        }
    }

    let mut mesh = Mesh::new(
        PrimitiveTopology::TriangleList,
        RenderAssetUsages::default(),
    );
    mesh.insert_attribute(Mesh::ATTRIBUTE_POSITION, positions);
    mesh.insert_attribute(Mesh::ATTRIBUTE_NORMAL, normals);
    mesh.insert_attribute(Mesh::ATTRIBUTE_UV_0, uv0);
    mesh.insert_attribute(Mesh::ATTRIBUTE_UV_1, uv1);
    mesh.insert_indices(Indices::U32(indices));
    mesh
}

/// Generates a Catmull-Rom ribbon strip mesh for an open `River` water body.
#[must_use]
pub fn build_river_ribbon_mesh(
    points: &[[f32; 3]],
    width_m: f32,
    smoothness: f32,
    subdivisions: u32,
) -> Mesh {
    build_river_ribbon_mesh_ex(points, width_m, smoothness, subdivisions, false)
}

/// Generates a Catmull-Rom ribbon strip mesh for an open or closed-loop `River` water body.
#[must_use]
pub fn build_river_ribbon_mesh_ex(
    points: &[[f32; 3]],
    width_m: f32,
    smoothness: f32,
    subdivisions: u32,
    closed: bool,
) -> Mesh {
    build_river_ribbon_mesh_with_widths(
        points,
        None,
        width_m,
        1.0,
        smoothness,
        subdivisions,
        closed,
    )
}

/// Generates a Catmull-Rom ribbon mesh for an open or closed-loop `River` water body with optional
/// per-control-point widths (`widths`, multiplied by `width_scale`) and cross-section subdivision.
#[must_use]
pub fn build_river_ribbon_mesh_with_widths(
    points: &[[f32; 3]],
    widths: Option<&[f32]>,
    width_m: f32,
    width_scale: f32,
    smoothness: f32,
    subdivisions: u32,
    closed: bool,
) -> Mesh {
    let safe_width = if width_m.is_finite() {
        width_m.abs().clamp(0.5, MAX_WATER_COORD)
    } else {
        10.0
    };
    let safe_scale = if width_scale.is_finite() {
        width_scale.clamp(0.05, 20.0)
    } else {
        1.0
    };

    let mut finite_points: Vec<[f32; 3]> = Vec::with_capacity(points.len());
    let mut point_widths: Vec<f32> = Vec::with_capacity(points.len());
    for (idx, p) in points.iter().enumerate() {
        if p.iter()
            .all(|v| v.is_finite() && v.abs() <= MAX_WATER_COORD)
        {
            finite_points.push(*p);
            let w = widths
                .and_then(|ws| ws.get(idx).or_else(|| ws.last()).copied())
                .filter(|v| v.is_finite() && *v > 0.05)
                .map_or(safe_width, |v| (v * safe_scale).clamp(0.5, MAX_WATER_COORD));
            point_widths.push(w);
        }
    }
    if finite_points.len() < 2 {
        return build_subdivided_water_plane(
            safe_width.max(2.0),
            safe_width.max(2.0) * 4.0,
            subdivisions,
        );
    }

    let safe_smoothness = if smoothness.is_finite() {
        smoothness.clamp(0.0, 10.0)
    } else {
        1.0
    };
    let use_spline = safe_smoothness > 0.05;
    let steps_per_seg = if use_spline {
        ((safe_smoothness * 10.0 + 10.0).round() as usize).clamp(10, 36)
    } else {
        4
    };
    let is_closed_loop = closed && finite_points.len() >= 3;
    let n = finite_points.len();
    let seg_count = if is_closed_loop { n } else { n - 1 };
    let mut spine: Vec<(Vec3, f32)> = Vec::with_capacity(seg_count * steps_per_seg + 1);

    for seg in 0..seg_count {
        let (i0, i1, i2, i3) = if is_closed_loop {
            ((seg + n - 1) % n, seg, (seg + 1) % n, (seg + 2) % n)
        } else {
            (seg.saturating_sub(1), seg, seg + 1, (seg + 2).min(n - 1))
        };
        let p0 = Vec3::from_array(finite_points[i0]);
        let p1 = Vec3::from_array(finite_points[i1]);
        let p2 = Vec3::from_array(finite_points[i2]);
        let p3 = Vec3::from_array(finite_points[i3]);
        let w1 = point_widths[i1];
        let w2 = point_widths[i2];
        let count = if seg + 1 == seg_count {
            steps_per_seg + 1
        } else {
            steps_per_seg
        };
        for step in 0..count {
            let t = step as f32 / steps_per_seg as f32;
            let sample = if use_spline {
                catmull_rom_vec3(p0, p1, p2, p3, t)
            } else {
                p1.lerp(p2, t)
            };
            // Smoothstep interpolation on per-vertex river widths avoids sharp kinks at control points.
            let wt = t * t * (3.0 - 2.0 * t);
            let w_sample = (w1 + (w2 - w1) * wt).clamp(0.5, MAX_WATER_COORD);
            spine.push((sample, w_sample));
        }
    }
    spine.retain(|(v, w)| v.is_finite() && w.is_finite());
    if spine.len() < 2 {
        return build_subdivided_water_plane(
            safe_width.max(2.0),
            safe_width.max(2.0) * 4.0,
            subdivisions,
        );
    }

    let cross_segs: usize = if subdivisions >= 16 { 5 } else { 1 };
    let row_stride = cross_segs + 1;
    let mut positions = Vec::with_capacity(spine.len() * row_stride);
    let mut normals = Vec::with_capacity(spine.len() * row_stride);
    let mut uv0 = Vec::with_capacity(spine.len() * row_stride);
    let mut uv1 = Vec::with_capacity(spine.len() * row_stride);
    let mut accum_len = 0.0_f32;

    for (i, (pos, local_w)) in spine.iter().enumerate() {
        if i > 0 {
            accum_len += pos.distance(spine[i - 1].0);
        }
        let tangent = if is_closed_loop && spine.len() >= 3 && (i == 0 || i + 1 == spine.len()) {
            spine[1].0 - spine[spine.len() - 2].0
        } else if i == 0 {
            spine[1].0 - spine[0].0
        } else if i + 1 == spine.len() {
            spine[i].0 - spine[i - 1].0
        } else {
            spine[i + 1].0 - spine[i - 1].0
        };
        let horiz = Vec3::new(tangent.x, 0.0, tangent.z).normalize_or(Vec3::Z);
        let right = Vec3::new(-horiz.z, 0.0, horiz.x);
        let eff_w = local_w.max(0.5);
        let half_w = eff_w * 0.5;
        let mut neg_half_w = half_w;
        let mut pos_half_w = half_w;

        // Clamp only the concave (inner) bank half-width on sharp bends against the local turning
        // radius so wide rivers never fold or spike inward on acute hairpin turns.
        let prev_idx = if i > 0 {
            Some(i - 1)
        } else if is_closed_loop && spine.len() >= 3 {
            Some(spine.len() - 2)
        } else {
            None
        };
        let next_idx = if i + 1 < spine.len() {
            Some(i + 1)
        } else if is_closed_loop && spine.len() >= 3 {
            Some(1)
        } else {
            None
        };
        if let (Some(pi), Some(ni)) = (prev_idx, next_idx) {
            let prev_seg = Vec3::new(pos.x - spine[pi].0.x, 0.0, pos.z - spine[pi].0.z);
            let next_seg = Vec3::new(spine[ni].0.x - pos.x, 0.0, spine[ni].0.z - pos.z);
            let prev_len = prev_seg.length();
            let next_len = next_seg.length();
            if prev_len > 1e-4 && next_len > 1e-4 {
                let prev_dir = prev_seg / prev_len;
                let next_dir = next_seg / next_len;
                let turn_angle = prev_dir.dot(next_dir).clamp(-1.0, 1.0).acos();
                if turn_angle > 0.04 {
                    let r_curve = prev_len.min(next_len) / turn_angle;
                    let max_inner = (r_curve * 0.88).max(0.25);
                    if max_inner < half_w {
                        let turn_vec = next_dir - prev_dir;
                        let inner_sign = turn_vec.x * right.x + turn_vec.z * right.z;
                        if inner_sign > 0.0 {
                            pos_half_w = max_inner;
                        } else if inner_sign < 0.0 {
                            neg_half_w = max_inner;
                        }
                    }
                }
            }
        }

        let v_norm = i as f32 / (spine.len().saturating_sub(1).max(1) as f32);

        for c in 0..row_stride {
            let u = c as f32 / cross_segs as f32;
            let offset = -neg_half_w + u * (neg_half_w + pos_half_w);
            let p = *pos + right * offset;
            let bank_dist_m = (offset + neg_half_w).min(pos_half_w - offset).max(0.0);
            positions.push([p.x, p.y, p.z]);
            normals.push([0.0, 1.0, 0.0]);
            uv0.push([u, v_norm]);
            uv1.push([bank_dist_m, accum_len / eff_w]);
        }
    }

    // Counter-clockwise upward (+Y) winding matching build_subdivided_water_plane & closed polygons;
    // guard individual triangles against sign inversion on acute hairpin inner bends.
    let mut indices = Vec::with_capacity((spine.len() - 1) * cross_segs * 6);
    for i in 0..(spine.len() - 1) {
        let row0 = i * row_stride;
        let row1 = (i + 1) * row_stride;
        for c in 0..cross_segs {
            let b0 = (row0 + c) as u32;
            let b1 = b0 + 1;
            let b2 = (row1 + c) as u32;
            let b3 = b2 + 1;
            for tri in [[b0, b1, b2], [b1, b3, b2]] {
                let p0 = Vec3::from_array(positions[tri[0] as usize]);
                let p1 = Vec3::from_array(positions[tri[1] as usize]);
                let p2 = Vec3::from_array(positions[tri[2] as usize]);
                if (p1 - p0).cross(p2 - p0).y >= 0.0 {
                    indices.extend_from_slice(&tri);
                } else {
                    indices.extend_from_slice(&[tri[0], tri[2], tri[1]]);
                }
            }
        }
    }

    let mut mesh = Mesh::new(
        PrimitiveTopology::TriangleList,
        RenderAssetUsages::default(),
    );
    mesh.insert_attribute(Mesh::ATTRIBUTE_POSITION, positions);
    mesh.insert_attribute(Mesh::ATTRIBUTE_NORMAL, normals);
    mesh.insert_attribute(Mesh::ATTRIBUTE_UV_0, uv0);
    mesh.insert_attribute(Mesh::ATTRIBUTE_UV_1, uv1);
    mesh.insert_indices(Indices::U32(indices));
    mesh
}

/// Generates a triangulated closed-polygon water mesh (`earcutr`) for Lake/Pool splines.
#[must_use]
pub fn build_closed_polygon_water_mesh(
    points: &[[f32; 3]],
    smoothness: f32,
    fallback_sx: f32,
    fallback_sz: f32,
    subdivisions: u32,
) -> Mesh {
    let finite_points: Vec<[f32; 3]> = points
        .iter()
        .copied()
        .filter(|p| {
            p.iter()
                .all(|v| v.is_finite() && v.abs() <= MAX_WATER_COORD)
        })
        .collect();
    if finite_points.len() < 3 {
        return build_subdivided_water_plane(fallback_sx, fallback_sz, subdivisions);
    }

    let safe_smoothness = if smoothness.is_finite() {
        smoothness.clamp(0.0, 5.0)
    } else {
        0.0
    };
    let mut ring: Vec<Vec3> = if safe_smoothness > 0.05 {
        let steps = (safe_smoothness * 6.0 + 6.0).round() as usize;
        let steps = steps.clamp(4, 18);
        let n = finite_points.len();
        let mut out = Vec::with_capacity(n * steps);
        for i in 0..n {
            let p0 = Vec3::from_array(finite_points[(i + n - 1) % n]);
            let p1 = Vec3::from_array(finite_points[i]);
            let p2 = Vec3::from_array(finite_points[(i + 1) % n]);
            let p3 = Vec3::from_array(finite_points[(i + 2) % n]);
            for s in 0..steps {
                out.push(catmull_rom_vec3(p0, p1, p2, p3, s as f32 / steps as f32));
            }
        }
        out
    } else {
        finite_points.iter().map(|p| Vec3::from_array(*p)).collect()
    };
    ring.retain(|v| v.is_finite());
    if ring.len() < 3 {
        return build_subdivided_water_plane(fallback_sx, fallback_sz, subdivisions);
    }

    let mut coords_xy = Vec::with_capacity(ring.len() * 2);
    let mut min_x = f64::INFINITY;
    let mut max_x = f64::NEG_INFINITY;
    let mut min_z = f64::INFINITY;
    let mut max_z = f64::NEG_INFINITY;
    for p in &ring {
        let px = f64::from(p.x);
        let pz = f64::from(p.z);
        coords_xy.push(px);
        coords_xy.push(pz);
        min_x = min_x.min(px);
        max_x = max_x.max(px);
        min_z = min_z.min(pz);
        max_z = max_z.max(pz);
    }
    if coords_xy.len() < 6 || !coords_xy.iter().all(|v| v.is_finite()) {
        return build_subdivided_water_plane(fallback_sx, fallback_sz, subdivisions);
    }

    let Ok(raw_indices) = triangulate_polygon_2d(&coords_xy, &[]) else {
        return build_subdivided_water_plane(fallback_sx, fallback_sz, subdivisions);
    };
    if raw_indices.len() < 3 {
        return build_subdivided_water_plane(fallback_sx, fallback_sz, subdivisions);
    }

    let span_x = (max_x - min_x).max(1e-3);
    let span_z = (max_z - min_z).max(1e-3);
    let mut positions: Vec<[f32; 3]> = ring.iter().map(|p| [p.x, p.y, p.z]).collect();
    let mut uv0: Vec<[f32; 2]> = ring
        .iter()
        .map(|p| {
            [
                ((f64::from(p.x) - min_x) / span_x) as f32,
                ((f64::from(p.z) - min_z) / span_z) as f32,
            ]
        })
        .collect();

    // Ensure upward (+Y) winding for earcutr triangles (computed in f64 to avoid f32 cross overflow).
    let mut indices = Vec::with_capacity(raw_indices.len());
    for tri in raw_indices.as_chunks::<3>().0 {
        let a = ring[tri[0]].as_dvec3();
        let b = ring[tri[1]].as_dvec3();
        let c = ring[tri[2]].as_dvec3();
        let cross_y = (b - a).cross(c - a).y;
        if cross_y >= 0.0 {
            indices.extend_from_slice(&[tri[0] as u32, tri[1] as u32, tri[2] as u32]);
        } else {
            indices.extend_from_slice(&[tri[0] as u32, tri[2] as u32, tri[1] as u32]);
        }
    }

    // Subdivide coarse polygon interiors (1-to-4 midpoint split, up to 3 passes and <= 4096 vertices)
    // so closed Lake/Pool splines carry smooth Gerstner/FFT wave displacement and metric shoreline foam.
    if subdivisions >= 16 {
        for _pass in 0..3 {
            let tri_count = indices.len() / 3;
            if tri_count >= 128 || positions.len() * 4 > 4096 {
                break;
            }
            let mut midpoints: HashMap<(u32, u32), u32> = HashMap::with_capacity(tri_count * 2);
            let mut next_indices = Vec::with_capacity(indices.len() * 4);
            let mut midpoint = |a: u32, b: u32| -> u32 {
                let key = if a < b { (a, b) } else { (b, a) };
                if let Some(&idx) = midpoints.get(&key) {
                    return idx;
                }
                let pa = positions[a as usize];
                let pb = positions[b as usize];
                let ua = uv0[a as usize];
                let ub = uv0[b as usize];
                let new_idx = positions.len() as u32;
                positions.push([
                    (pa[0] + pb[0]) * 0.5,
                    (pa[1] + pb[1]) * 0.5,
                    (pa[2] + pb[2]) * 0.5,
                ]);
                uv0.push([(ua[0] + ub[0]) * 0.5, (ua[1] + ub[1]) * 0.5]);
                midpoints.insert(key, new_idx);
                new_idx
            };
            for tri in indices.as_chunks::<3>().0 {
                let (i0, i1, i2) = (tri[0], tri[1], tri[2]);
                let m01 = midpoint(i0, i1);
                let m12 = midpoint(i1, i2);
                let m20 = midpoint(i2, i0);
                next_indices
                    .extend_from_slice(&[i0, m01, m20, m01, i1, m12, m20, m12, i2, m01, m12, m20]);
            }
            indices = next_indices;
        }
    }

    // Store exact Euclidean metric distance to the closed shoreline polygon in `UV_1.x`.
    let uv1: Vec<[f32; 2]> = positions
        .iter()
        .map(|p| [distance_to_ring_2d(p[0], p[2], &ring), 0.0])
        .collect();
    let normals = vec![[0.0_f32, 1.0, 0.0]; positions.len()];

    let mut mesh = Mesh::new(
        PrimitiveTopology::TriangleList,
        RenderAssetUsages::default(),
    );
    mesh.insert_attribute(Mesh::ATTRIBUTE_POSITION, positions);
    mesh.insert_attribute(Mesh::ATTRIBUTE_NORMAL, normals);
    mesh.insert_attribute(Mesh::ATTRIBUTE_UV_0, uv0);
    mesh.insert_attribute(Mesh::ATTRIBUTE_UV_1, uv1);
    mesh.insert_indices(Indices::U32(indices));
    let _ = mesh.try_compute_normals();
    mesh
}

/// Parameters for [`build_water_mesh`].
#[derive(Debug, Clone, Copy)]
pub struct WaterMeshParams<'a> {
    /// Body preset (`Ocean`, `Lake`, `Pool`, `River`).
    pub water_kind: TwinWaterKind,
    /// Plane width (or river width multiplier).
    pub size_x: f32,
    /// Plane depth.
    pub size_z: f32,
    /// Grid subdivisions per axis.
    pub subdivisions: u32,
    /// Whether `points` define a river ribbon or closed lake/pool polygon.
    pub use_curve: bool,
    /// Spline / polygon control points.
    pub points: &'a [[f32; 3]],
    /// River width multiplier relative to `size_x`.
    pub width_ratio: f32,
    /// Catmull-Rom smoothing factor.
    pub smoothness: f32,
    /// Whether the spline is closed.
    pub closed: bool,
}

/// Builds the appropriate water [`Mesh`] for a [`TwinNodePayload::Water`] configuration.
#[must_use]
pub fn build_water_mesh(params: &WaterMeshParams<'_>) -> Mesh {
    build_water_mesh_with_widths(params, None)
}

/// Builds a water [`Mesh`] honoring optional per-point river widths (`node.extra_props["widths"]`).
#[must_use]
pub fn build_water_mesh_with_widths(params: &WaterMeshParams<'_>, widths: Option<&[f32]>) -> Mesh {
    let sx = if params.size_x.is_finite() {
        params.size_x.abs().clamp(0.5, MAX_WATER_COORD)
    } else {
        10.0
    };
    let sz = if params.size_z.is_finite() {
        params.size_z.abs().clamp(0.5, MAX_WATER_COORD)
    } else {
        10.0
    };
    let ratio = if params.width_ratio.is_finite() {
        params.width_ratio.clamp(0.05, 20.0)
    } else {
        1.0
    };
    let smoothness = if params.smoothness.is_finite() {
        params.smoothness.clamp(0.0, 10.0)
    } else {
        1.0
    };
    if params.water_kind == TwinWaterKind::Ocean || params.points.is_empty() {
        return build_subdivided_water_plane(sx, sz, params.subdivisions);
    }
    let finite_count = params
        .points
        .iter()
        .filter(|p| {
            p.iter()
                .all(|v| v.is_finite() && v.abs() <= MAX_WATER_COORD)
        })
        .count();
    match params.water_kind {
        TwinWaterKind::Ocean => build_subdivided_water_plane(sx, sz, params.subdivisions),
        TwinWaterKind::River => {
            if finite_count < 2 {
                return build_subdivided_water_plane(sx, sz, params.subdivisions);
            }
            let river_width = sx.min(sz).max(2.0) * ratio;
            let river_smooth = if params.use_curve { smoothness } else { 0.0 };
            let width_scale = widths
                .filter(|ws| !ws.is_empty())
                .map(|ws| {
                    let mean = (ws.iter().copied().sum::<f32>() / ws.len() as f32).max(0.5);
                    ((ratio * 10.0) / mean).clamp(0.05, 20.0)
                })
                .unwrap_or(1.0);
            build_river_ribbon_mesh_with_widths(
                params.points,
                widths,
                river_width,
                width_scale,
                river_smooth,
                params.subdivisions,
                params.closed,
            )
        }
        TwinWaterKind::Lake | TwinWaterKind::Pool => {
            if finite_count < 3 {
                return build_subdivided_water_plane(sx, sz, params.subdivisions);
            }
            let poly_smooth = if params.use_curve { smoothness } else { 0.0 };
            build_closed_polygon_water_mesh(params.points, poly_smooth, sx, sz, params.subdivisions)
        }
    }
}

fn fnv1a_mix(mut h: u64, bytes: &[u8]) -> u64 {
    for &b in bytes {
        h ^= u64::from(b);
        h = h.wrapping_mul(0x0000_0100_0000_01B3);
    }
    h
}

/// Computes a deterministic hash of all geometry-affecting fields of a water node so material-only
/// edits can skip mesh regeneration and GPU vertex buffer uploads.
#[must_use]
pub fn compute_water_geometry_signature(
    params: &WaterMeshParams<'_>,
    widths: Option<&[f32]>,
) -> u64 {
    let mut h: u64 = 0xcbf2_9ce4_8422_2325;
    let kind_tag: u8 = match params.water_kind {
        TwinWaterKind::Ocean => 0,
        TwinWaterKind::Lake => 1,
        TwinWaterKind::Pool => 2,
        TwinWaterKind::River => 3,
    };
    h = fnv1a_mix(
        h,
        &[
            kind_tag,
            u8::from(params.use_curve),
            u8::from(params.closed),
        ],
    );
    h = fnv1a_mix(h, &params.size_x.to_bits().to_le_bytes());
    h = fnv1a_mix(h, &params.size_z.to_bits().to_le_bytes());
    h = fnv1a_mix(h, &params.subdivisions.to_le_bytes());
    h = fnv1a_mix(h, &params.width_ratio.to_bits().to_le_bytes());
    h = fnv1a_mix(h, &params.smoothness.to_bits().to_le_bytes());
    h = fnv1a_mix(h, &(params.points.len() as u64).to_le_bytes());
    for p in params.points {
        for c in p {
            h = fnv1a_mix(h, &c.to_bits().to_le_bytes());
        }
    }
    if let Some(ws) = widths {
        h = fnv1a_mix(h, &(ws.len() as u64).to_le_bytes());
        for w in ws {
            h = fnv1a_mix(h, &w.to_bits().to_le_bytes());
        }
    }
    h
}

fn sanitize_water_scale(raw: [f32; 3]) -> Vec3 {
    Vec3::new(
        if raw[0].is_finite() && raw[0].abs() > 1e-4 {
            raw[0]
        } else {
            1.0
        },
        if raw[1].is_finite() && raw[1].abs() > 1e-4 {
            raw[1]
        } else {
            1.0
        },
        if raw[2].is_finite() && raw[2].abs() > 1e-4 {
            raw[2]
        } else {
            1.0
        },
    )
}

fn estimate_water_local_aabb(
    params: &WaterMeshParams<'_>,
    widths: Option<&[f32]>,
) -> Option<(Vec3, Vec3)> {
    if params.water_kind == TwinWaterKind::Ocean || params.points.is_empty() {
        return None;
    }
    let mut min_v = Vec3::splat(f32::INFINITY);
    let mut max_v = Vec3::splat(f32::NEG_INFINITY);
    let mut count = 0usize;
    for p in params.points {
        if p.iter()
            .all(|c| c.is_finite() && c.abs() <= MAX_WATER_COORD)
        {
            let v = Vec3::from_array(*p);
            min_v = min_v.min(v);
            max_v = max_v.max(v);
            count += 1;
        }
    }
    let min_req = if params.water_kind == TwinWaterKind::River {
        2
    } else {
        3
    };
    if count < min_req || !min_v.is_finite() || !max_v.is_finite() {
        return None;
    }
    if params.water_kind == TwinWaterKind::River {
        let ratio = if params.width_ratio.is_finite() {
            params.width_ratio.clamp(0.05, 20.0)
        } else {
            1.0
        };
        let pad = widths
            .and_then(|ws| {
                ws.iter()
                    .copied()
                    .filter(|w| w.is_finite())
                    .reduce(f32::max)
            })
            .map_or_else(
                || params.size_x.abs().min(params.size_z.abs()).max(2.0) * ratio * 0.5,
                |max_w| {
                    let mean = (widths.unwrap_or(&[]).iter().copied().sum::<f32>()
                        / widths.map_or(1, <[f32]>::len).max(1) as f32)
                        .max(0.5);
                    max_w * ((ratio * 10.0) / mean).clamp(0.05, 20.0) * 0.5
                },
            );
        min_v.x -= pad;
        max_v.x += pad;
        min_v.z -= pad;
        max_v.z += pad;
    }
    Some(((min_v + max_v) * 0.5, max_v - min_v))
}

fn compute_water_world_bounds(
    local_aabb: Option<(Vec3, Vec3)>,
    world_transform: Transform,
    scale: Vec3,
    size_x: f32,
    size_z: f32,
) -> NodeWorldBounds {
    let (bounds_center, bounds_size) = if let Some((local_c, local_s)) = local_aabb {
        let world_c = world_transform.transform_point(local_c);
        (
            [world_c.x, world_c.y, world_c.z],
            [
                (local_s.x * scale.x.abs()).max(1.0),
                (local_s.y * scale.y.abs()).max(0.5),
                (local_s.z * scale.z.abs()).max(1.0),
            ],
        )
    } else {
        let world_size_x = (size_x.abs() * scale.x.abs()).max(1.0);
        let world_size_z = (size_z.abs() * scale.z.abs()).max(1.0);
        (
            world_transform.translation.into(),
            [world_size_x, 0.5, world_size_z],
        )
    };
    NodeWorldBounds {
        center: bounds_center,
        size: bounds_size,
    }
}

/// Spawns a `TwinNodeKind::Water` entity with procedural/curved geometry and queued [`WaterExtension`].
pub fn spawn_water_node(ctx: &mut NodeSpawnContext<'_, '_, '_>) -> NodeSpawnOutcome {
    let Some(TwinNodePayload::Water {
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
    }) = &ctx.node.payload
    else {
        return NodeSpawnOutcome::FallbackProxy;
    };

    let mat_def = ctx
        .node
        .material_id
        .as_deref()
        .and_then(|id| ctx.material_map.get(id).copied());
    let spec = WaterUpgradeSpec::from_material_def(
        mat_def,
        ctx.node,
        *water_kind,
        *wave_kind,
        *ssr_thickness,
        ctx.is_night,
    );
    let only_at_night = spec.only_at_night;
    let river_widths = read_node_river_widths(ctx.node);
    let mesh_params = WaterMeshParams {
        water_kind: *water_kind,
        size_x: *size_x,
        size_z: *size_z,
        subdivisions: *subdivisions,
        use_curve: *use_curve,
        points,
        width_ratio: *width_ratio,
        smoothness: *smoothness,
        closed: *closed,
    };
    let geometry_signature =
        compute_water_geometry_signature(&mesh_params, river_widths.as_deref());
    let mesh = build_water_mesh_with_widths(&mesh_params, river_widths.as_deref());
    let mesh_local_aabb = mesh
        .attribute(Mesh::ATTRIBUTE_POSITION)
        .and_then(|attr| match attr {
            bevy::mesh::VertexAttributeValues::Float32x3(verts) if !verts.is_empty() => {
                let mut min_v = Vec3::splat(f32::INFINITY);
                let mut max_v = Vec3::splat(f32::NEG_INFINITY);
                for v in verts {
                    if v.iter().all(|c| c.is_finite()) {
                        let p = Vec3::from_array(*v);
                        min_v = min_v.min(p);
                        max_v = max_v.max(p);
                    }
                }
                if min_v.is_finite() && max_v.is_finite() {
                    Some(((min_v + max_v) * 0.5, max_v - min_v))
                } else {
                    None
                }
            }
            _ => None,
        });
    let mesh_handle = ctx.meshes.add(mesh);

    let base_standard = build_water_standard_material(&spec, ctx.binary_hub);
    let std_handle = ctx.materials.add(base_standard.clone());

    let scale = sanitize_water_scale(ctx.node.scale);
    let mut local_transform = ctx.local_transform;
    local_transform.scale = scale;

    let visible = if !spec.node_visible || (only_at_night && !ctx.is_night) {
        Visibility::Hidden
    } else {
        Visibility::Inherited
    };

    let mut ecmd = ctx.commands.spawn((
        Mesh3d(mesh_handle.clone()),
        MeshMaterial3d(std_handle.clone()),
        local_transform,
        visible,
        ctx.render_layer.clone(),
        TwinSceneEntity {
            slot: ctx.slot,
            layer_id: ctx.node.id.clone(),
            is_root: true,
        },
        WaterSurfaceRuntime {
            slot: ctx.slot,
            spec,
            base_standard,
            mesh_handle,
            water_mat_handle: None,
            geometry_signature,
            upgraded: false,
        },
    ));
    if let Some(parent) = ctx.parent_entity {
        ecmd.insert(ChildOf(parent));
    }
    if should_suppress_shadow_casting(ctx.node) {
        ecmd.insert(NotShadowCaster);
    }
    if !ctx.node.receive_shadows {
        ecmd.insert(NotShadowReceiver);
    }
    crate::plotting::attach_trigger_target_if_needed(&mut ecmd, ctx.slot, "", ctx.node);
    let entity = ecmd.id();

    let world_bounds = compute_water_world_bounds(
        mesh_local_aabb,
        ctx.world_transform,
        scale,
        *size_x,
        *size_z,
    );
    ctx.visual_registry
        .register_root(ctx.slot, &ctx.node.id, entity);
    ctx.visual_registry
        .register_material(ctx.slot, &ctx.node.id, std_handle);
    ctx.visual_registry
        .set_world_bounds(ctx.slot, &ctx.node.id, world_bounds);

    NodeSpawnOutcome::Handled
}

/// Queues a zero-despawn in-place update on an existing `TwinNodeKind::Water` entity.
///
/// Updates `Transform`, `Visibility`, shadow flags, and `visual_registry` world bounds immediately,
/// and attaches [`PendingWaterInPlaceUpdate`] so [`upgrade_pending_water_materials`] mutates the
/// live `Mesh` (only when geometry changed) and [`WaterExtendedMaterial`] in place without flicker.
pub fn queue_water_in_place_update(entity: Entity, ctx: &mut NodeSpawnContext<'_, '_, '_>) -> bool {
    let Some(TwinNodePayload::Water {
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
    }) = &ctx.node.payload
    else {
        return false;
    };

    let mat_def = ctx
        .node
        .material_id
        .as_deref()
        .and_then(|id| ctx.material_map.get(id).copied());
    let spec = WaterUpgradeSpec::from_material_def(
        mat_def,
        ctx.node,
        *water_kind,
        *wave_kind,
        *ssr_thickness,
        ctx.is_night,
    );
    let only_at_night = spec.only_at_night;
    let river_widths = read_node_river_widths(ctx.node);
    let mesh_params = WaterMeshParams {
        water_kind: *water_kind,
        size_x: *size_x,
        size_z: *size_z,
        subdivisions: *subdivisions,
        use_curve: *use_curve,
        points,
        width_ratio: *width_ratio,
        smoothness: *smoothness,
        closed: *closed,
    };
    let geometry_signature =
        compute_water_geometry_signature(&mesh_params, river_widths.as_deref());
    let base_standard = build_water_standard_material(&spec, ctx.binary_hub);

    let scale = sanitize_water_scale(ctx.node.scale);
    let mut local_transform = ctx.local_transform;
    local_transform.scale = scale;
    let visible = if !spec.node_visible || (only_at_night && !ctx.is_night) {
        Visibility::Hidden
    } else {
        Visibility::Inherited
    };

    let mut ecmd = ctx.commands.entity(entity);
    ecmd.insert((
        local_transform,
        visible,
        PendingWaterInPlaceUpdate {
            spec,
            base_standard,
            geometry_signature,
            mesh_input: OwnedWaterMeshParams {
                water_kind: *water_kind,
                size_x: *size_x,
                size_z: *size_z,
                subdivisions: *subdivisions,
                use_curve: *use_curve,
                points: points.clone(),
                widths: river_widths.clone(),
                width_ratio: *width_ratio,
                smoothness: *smoothness,
                closed: *closed,
            },
        },
    ));
    if should_suppress_shadow_casting(ctx.node) {
        ecmd.insert(NotShadowCaster);
    } else {
        ecmd.remove::<NotShadowCaster>();
    }
    if !ctx.node.receive_shadows {
        ecmd.insert(NotShadowReceiver);
    } else {
        ecmd.remove::<NotShadowReceiver>();
    }

    let local_aabb = estimate_water_local_aabb(&mesh_params, river_widths.as_deref());
    let world_bounds =
        compute_water_world_bounds(local_aabb, ctx.world_transform, scale, *size_x, *size_z);
    ctx.visual_registry
        .set_world_bounds(ctx.slot, &ctx.node.id, world_bounds);
    true
}

/// Queues a zero-despawn in-place water material update on a non-`WaterSurfaceRuntime` entity
/// (such as a `Primitive` mesh referencing a `TwinMaterialKind::Water` or a `MaterialBrush` water splat).
#[allow(clippy::too_many_arguments)]
pub fn queue_water_material_only_update(
    entity: Entity,
    mat_def: Option<&TwinMaterialDef>,
    node: &TwinSceneNode,
    water_kind: TwinWaterKind,
    wave_kind: TwinWaterWaveKind,
    ssr_thickness: f32,
    is_night: bool,
    binary_hub: Option<&BinaryAssetHub>,
    commands: &mut Commands,
) {
    let spec = WaterUpgradeSpec::from_material_def(
        mat_def,
        node,
        water_kind,
        wave_kind,
        ssr_thickness,
        is_night,
    );
    let base_standard = build_water_standard_material(&spec, binary_hub);
    commands
        .entity(entity)
        .insert(PendingWaterMaterialOnlyUpdate {
            spec,
            base_standard,
        });
}

/// Returns `true` when Bevy's async embedded PBR shader libraries (`mesh_bindings.wesl`,
/// `pbr_fragment.wesl`, `mesh_functions.wesl`) have finished loading into `Assets<Shader>`, or
/// when `Assets<Shader>` is absent (headless unit tests).
pub(crate) fn pbr_shader_libs_ready(shaders: Option<&Assets<Shader>>) -> bool {
    let Some(shaders) = shaders else {
        return true;
    };
    let mut has_mesh_bindings = false;
    let mut has_pbr_fragment = false;
    let mut has_mesh_functions = false;
    for (_, shader) in shaders.iter() {
        if shader.path.ends_with("mesh_bindings.wesl") {
            has_mesh_bindings = true;
        } else if shader.path.ends_with("pbr_fragment.wesl") {
            has_pbr_fragment = true;
        } else if shader.path.ends_with("mesh_functions.wesl") {
            has_mesh_functions = true;
        }
        if has_mesh_bindings && has_pbr_fragment && has_mesh_functions {
            return true;
        }
    }
    false
}

fn resolve_water_textures(
    spec: &WaterUpgradeSpec,
    binary_hub: Option<&BinaryAssetHub>,
) -> (Option<Handle<Image>>, Option<Handle<Image>>) {
    let flow_map = if spec.config.use_flow_map {
        resolve_water_image_url(spec.config.flow_map_url.as_deref(), binary_hub)
    } else {
        None
    };
    let normal_texture = resolve_water_image_url(spec.normal_texture_url.as_deref(), binary_hub);
    (flow_map, normal_texture)
}

/// Promotes pending `Water` nodes and `Primitive` meshes referencing `TwinMaterialKind::Water`
/// into GPU [`WaterExtendedMaterial`] assets inside `PostUpdate`, and applies zero-despawn
/// [`PendingWaterInPlaceUpdate`] / [`PendingWaterMaterialOnlyUpdate`] mutations in place.
#[allow(clippy::too_many_arguments, clippy::type_complexity)]
pub fn upgrade_pending_water_materials(
    mut commands: Commands,
    mut water_registry: ResMut<WaterStandardMaterialRegistry>,
    binary_hub: Option<Res<BinaryAssetHub>>,
    shaders: Option<Res<Assets<Shader>>>,
    mut meshes: Option<ResMut<Assets<Mesh>>>,
    std_materials: Option<Res<Assets<StandardMaterial>>>,
    mut water_materials: Option<ResMut<Assets<WaterExtendedMaterial>>>,
    mut water_nodes: Query<(
        Entity,
        &mut WaterSurfaceRuntime,
        Option<&PendingWaterInPlaceUpdate>,
    )>,
    pending_mat_only: Query<
        (
            Entity,
            &PendingWaterMaterialOnlyUpdate,
            Option<&MeshMaterial3d<WaterExtendedMaterial>>,
            Option<&MeshMaterial3d<StandardMaterial>>,
            Option<&TwinSceneEntity>,
        ),
        Without<WaterSurfaceRuntime>,
    >,
    pending_std_meshes: Query<
        (
            Entity,
            &MeshMaterial3d<StandardMaterial>,
            Option<&TwinSceneEntity>,
        ),
        Without<WaterSurfaceRuntime>,
    >,
) {
    water_registry.drain_pending_matching(std_materials.as_deref());
    let shaders_ready = pbr_shader_libs_ready(shaders.as_deref());

    for (entity, mut runtime, pending_update) in &mut water_nodes {
        if let Some(pending) = pending_update {
            if pending.geometry_signature != runtime.geometry_signature {
                if let Some(mesh_assets) = meshes.as_deref_mut()
                    && let Some(mut mesh_asset) = mesh_assets.get_mut(&runtime.mesh_handle)
                {
                    *mesh_asset = pending.mesh_input.build_mesh();
                }
                runtime.geometry_signature = pending.geometry_signature;
            }
            runtime.spec = pending.spec.clone();
            runtime.base_standard = pending.base_standard.clone();
            if runtime.upgraded
                && let Some(mat_handle) = runtime.water_mat_handle.as_ref()
                && let Some(water_mats) = water_materials.as_deref_mut()
                && let Some(mut existing_mat) = water_mats.get_mut(mat_handle)
            {
                let (flow_map, normal_texture) =
                    resolve_water_textures(&runtime.spec, binary_hub.as_deref());
                apply_water_spec_to_extended_material(
                    &mut existing_mat,
                    &runtime.spec,
                    runtime.base_standard.clone(),
                    flow_map,
                    None,
                    normal_texture,
                );
                commands.entity(entity).insert(WaterAnimatedMaterial {
                    slot: runtime.slot,
                    anim_speed: runtime.spec.config.anim_speed,
                    only_at_night: runtime.spec.only_at_night,
                    node_visible: runtime.spec.node_visible,
                });
            }
            commands
                .entity(entity)
                .remove::<PendingWaterInPlaceUpdate>();
        }

        if runtime.upgraded || !shaders_ready {
            continue;
        }
        let Some(water_mats) = water_materials.as_deref_mut() else {
            continue;
        };
        let (flow_map, normal_texture) =
            resolve_water_textures(&runtime.spec, binary_hub.as_deref());
        let ext_mat = build_water_extended_material_with_normal(
            &runtime.spec,
            runtime.base_standard.clone(),
            flow_map,
            None,
            normal_texture,
        );
        let handle = water_mats.add(ext_mat);
        let anim_speed = runtime.spec.config.anim_speed;
        let only_at_night = runtime.spec.only_at_night;
        let node_visible = runtime.spec.node_visible;
        let slot = runtime.slot;
        runtime.water_mat_handle = Some(handle.clone());
        runtime.upgraded = true;
        commands
            .entity(entity)
            .remove::<MeshMaterial3d<StandardMaterial>>()
            .insert((
                MeshMaterial3d(handle),
                WaterAnimatedMaterial {
                    slot,
                    anim_speed,
                    only_at_night,
                    node_visible,
                },
            ));
    }

    for (entity, pending, ext_mat_comp, std_mat_comp, twin_entity) in &pending_mat_only {
        if let Some(ext_handle) = ext_mat_comp
            && let Some(water_mats) = water_materials.as_deref_mut()
            && let Some(mut existing_mat) = water_mats.get_mut(&ext_handle.0)
        {
            let (flow_map, normal_texture) =
                resolve_water_textures(&pending.spec, binary_hub.as_deref());
            apply_water_spec_to_extended_material(
                &mut existing_mat,
                &pending.spec,
                pending.base_standard.clone(),
                flow_map,
                None,
                normal_texture,
            );
            commands.entity(entity).insert(WaterAnimatedMaterial {
                slot: twin_entity.map_or(0, |e| e.slot),
                anim_speed: pending.spec.config.anim_speed,
                only_at_night: pending.spec.only_at_night,
                node_visible: pending.spec.node_visible,
            });
        } else if let Some(std_handle) = std_mat_comp {
            water_registry.register(std_handle.0.id(), pending.spec.clone());
        }
        commands
            .entity(entity)
            .remove::<PendingWaterMaterialOnlyUpdate>();
    }

    if !shaders_ready {
        return;
    }

    let Some(mut water_mats) = water_materials else {
        return;
    };

    for (entity, std_mat_comp, twin_entity) in &pending_std_meshes {
        let Some(spec) = water_registry.get(std_mat_comp.0.id()) else {
            continue;
        };
        let base_std = std_materials
            .as_deref()
            .and_then(|assets| assets.get(&std_mat_comp.0))
            .cloned()
            .unwrap_or_else(|| build_water_standard_material(spec, binary_hub.as_deref()));
        let (flow_map, normal_texture) = resolve_water_textures(spec, binary_hub.as_deref());
        let ext_mat = build_water_extended_material_with_normal(
            spec,
            base_std,
            flow_map,
            None,
            normal_texture,
        );
        let handle = water_mats.add(ext_mat);
        commands
            .entity(entity)
            .remove::<MeshMaterial3d<StandardMaterial>>()
            .insert((
                MeshMaterial3d(handle),
                WaterAnimatedMaterial {
                    slot: twin_entity.map_or(0, |e| e.slot),
                    anim_speed: spec.config.anim_speed,
                    only_at_night: spec.only_at_night,
                    node_visible: spec.node_visible,
                },
            ));
    }
}

/// Advances animated wave/flow phase and updates `only_at_night` visibility in `PostUpdate`.
pub fn update_water_uniforms(
    time: Option<Res<Time>>,
    clock: Option<Res<SceneRuntimeClock>>,
    water_materials: Option<ResMut<Assets<WaterExtendedMaterial>>>,
    mut query: Query<(
        &WaterAnimatedMaterial,
        &MeshMaterial3d<WaterExtendedMaterial>,
        Option<&mut Visibility>,
    )>,
) {
    let elapsed = time.as_deref().map_or(0.0, Time::elapsed_secs);
    let Some(mut water_mats) = water_materials else {
        return;
    };

    for (anim, mat_handle, vis) in &mut query {
        let is_night = clock.as_deref().is_some_and(|c| c.is_night(anim.slot));
        let hidden = !anim.node_visible || (anim.only_at_night && !is_night);
        if let Some(mut vis) = vis {
            let target_vis = if hidden {
                Visibility::Hidden
            } else {
                Visibility::Inherited
            };
            if *vis != target_vis {
                *vis = target_vis;
            }
        }
        if hidden {
            continue;
        }
        if let Some(mut mat) = water_mats.get_mut(&mat_handle.0) {
            let speed = if anim.anim_speed.is_finite() {
                anim.anim_speed
            } else {
                1.0
            };
            let phase = elapsed * speed;
            if phase.is_finite() && (mat.extension.uniforms.time_and_foam.x - phase).abs() > 1e-4 {
                mat.extension.uniforms.time_and_foam.x = phase;
            }
            let night_flag = if is_night { 1.0 } else { 0.0 };
            if (mat.extension.uniforms.optical_params.w - night_flag).abs() > 1e-4 {
                mat.extension.uniforms.optical_params.w = night_flag;
            }
            if let Some(clk) = clock.as_deref() {
                let hour = clk.solar_hour(anim.slot);
                let elev = clk.solar_elevation_rad(anim.slot);
                let eff_elev = if is_night {
                    0.42_f32
                } else {
                    elev.clamp(0.08, 1.35)
                };
                let azim = ((hour - 6.0) / 24.0) * std::f32::consts::TAU;
                let to_sun = Vec3::new(
                    azim.cos() * eff_elev.cos(),
                    eff_elev.sin(),
                    azim.sin() * eff_elev.cos(),
                )
                .normalize_or_zero();
                if to_sun.length_squared() > 0.5 {
                    let prev_hm = mat.extension.uniforms.sun_dir_and_heatmap.w;
                    let next_sun = Vec4::new(to_sun.x, to_sun.y, to_sun.z, prev_hm);
                    if (mat.extension.uniforms.sun_dir_and_heatmap - next_sun).length_squared()
                        > 1e-5
                    {
                        mat.extension.uniforms.sun_dir_and_heatmap = next_sun;
                    }
                }
                let twilight = if is_night {
                    0.0
                } else {
                    ((-elev.abs() * 4.2).exp()).clamp(0.0, 1.0)
                };
                if (mat.extension.uniforms.heatmap_start_color.w - twilight).abs() > 1e-3 {
                    mat.extension.uniforms.heatmap_start_color.w = twilight;
                }
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn water_extension_uniform_is_webgl2_16_byte_aligned() {
        WaterExtensionUniform::assert_uniform_compat();
    }

    #[test]
    fn water_mesh_builders_generate_valid_plane_river_and_polygon_geometry() {
        let plane = build_water_mesh(&WaterMeshParams {
            water_kind: TwinWaterKind::Ocean,
            size_x: 100.0,
            size_z: 80.0,
            subdivisions: 16,
            use_curve: false,
            points: &[],
            width_ratio: 1.0,
            smoothness: 1.0,
            closed: false,
        });
        assert_eq!(plane.count_vertices(), 17 * 17);
        assert!(plane.indices().is_some_and(|i| i.len() == 16 * 16 * 6));

        let river = build_water_mesh(&WaterMeshParams {
            water_kind: TwinWaterKind::River,
            size_x: 12.0,
            size_z: 10.0,
            subdivisions: 8,
            use_curve: true,
            points: &[[0.0, 0.0, 0.0], [10.0, 0.0, 5.0], [24.0, 0.0, 2.0]],
            width_ratio: 0.8,
            smoothness: 2.0,
            closed: false,
        });
        assert!(river.count_vertices() >= 10);
        assert!(river.indices().is_some_and(|i| !i.is_empty()));

        let lake = build_water_mesh(&WaterMeshParams {
            water_kind: TwinWaterKind::Lake,
            size_x: 20.0,
            size_z: 20.0,
            subdivisions: 8,
            use_curve: true,
            points: &[
                [-10.0, 0.0, -10.0],
                [10.0, 0.0, -10.0],
                [12.0, 0.0, 10.0],
                [-8.0, 0.0, 12.0],
            ],
            width_ratio: 1.0,
            smoothness: 0.0,
            closed: true,
        });
        assert_eq!(lake.count_vertices(), 4);
        assert_eq!(lake.indices().map(Indices::len), Some(6));

        let subdivided_lake = build_water_mesh(&WaterMeshParams {
            water_kind: TwinWaterKind::Lake,
            size_x: 20.0,
            size_z: 20.0,
            subdivisions: 100,
            use_curve: true,
            points: &[
                [-10.0, 0.0, -10.0],
                [10.0, 0.0, -10.0],
                [12.0, 0.0, 10.0],
                [-8.0, 0.0, 12.0],
            ],
            width_ratio: 1.0,
            smoothness: 0.0,
            closed: true,
        });
        assert!(subdivided_lake.count_vertices() > 25);
        assert!(
            subdivided_lake
                .indices()
                .is_some_and(|i| i.len() >= 128 * 3)
        );
    }

    #[test]
    fn water_wgsl_uses_bevy_pbr_render_paths_and_prepass_guards() {
        let src = include_str!("water.wgsl");
        assert!(src.contains("bevy_pbr::render::"));
        assert!(src.contains("@if(PREPASS_PIPELINE)"));
        assert!(src.contains("@if(!PREPASS_PIPELINE)"));
        assert!(src.contains("constants::MATERIAL_BIND_GROUP"));
        assert!(src.contains("@binding(100)"));
        assert!(src.contains("let orig_xz = world_pos.xz;"));
        assert!(src.contains("world_pos.y += wave.y;"));
        assert!(src.contains("evaluate_wave_normal(orig_xz, t)"));
    }

    #[test]
    fn water_wgsl_supports_vertex_alpha_feathering_for_material_brush_splats() {
        use bevy::{
            asset::uuid::Uuid,
            mesh::VertexAttributeValues,
            shader::{ShaderCache, ShaderCacheSource, ShaderDefVal, ValidateShader},
        };

        let src = include_str!("water.wgsl");

        // Compile `water.wgsl` through Bevy's real WESL compiler (`ShaderCache` -> `wesl::compile`)
        // across WebGPU, WebGL2, and `PREPASS_PIPELINE` permutations with/without `VERTEX_COLORS`.
        let mut cache: ShaderCache<String, ()> = ShaderCache::new(
            (),
            |_dev, source, _validate: &ValidateShader| match source {
                ShaderCacheSource::Wgsl(wgsl) => Ok(wgsl),
                ShaderCacheSource::SpirV(_) => Ok(String::new()),
            },
        );
        let stub_modules: &[(&str, &str)] = &[
            (
                "embedded://bevy_pbr/render/pbr_types.wesl",
                r#"
const STANDARD_MATERIAL_FLAGS_UNLIT_BIT: u32 = 1u;
struct StandardMaterial {
    base_color: vec4<f32>,
    emissive: vec4<f32>,
    perceptual_roughness: f32,
    reflectance: vec3<f32>,
    flags: u32,
    alpha_cutoff: f32,
}
struct PbrInput {
    material: StandardMaterial,
    N: vec3<f32>,
    V: vec3<f32>,
}
"#,
            ),
            (
                "embedded://bevy_pbr/render/pbr_functions.wesl",
                r#"
import bevy_pbr::render::pbr_types::PbrInput;
fn alpha_discard(flags: u32, alpha_cutoff: f32, color: vec4<f32>) -> vec4<f32> { return color; }
fn apply_pbr_lighting(in_pbr: PbrInput) -> vec4<f32> { return in_pbr.material.base_color; }
fn main_pass_post_lighting_processing(in_pbr: PbrInput, color: vec4<f32>) -> vec4<f32> { return color; }
"#,
            ),
            (
                "embedded://bevy_pbr/render/forward_io.wesl",
                r#"
struct Vertex {
    @builtin(instance_index) instance_index: u32,
    @location(0) position: vec3<f32>,
    @if(VERTEX_NORMALS) @location(1) normal: vec3<f32>,
    @if(VERTEX_UVS_A) @location(2) uv: vec2<f32>,
    @if(VERTEX_UVS_B) @location(3) uv_b: vec2<f32>,
    @if(VERTEX_TANGENTS) @location(4) tangent: vec4<f32>,
    @if(VERTEX_COLORS) @location(5) color: vec4<f32>,
    @if(SKINNED) @location(6) joint_indices: vec4<u32>,
    @if(SKINNED) @location(7) joint_weights: vec4<f32>,
}
struct VertexOutput {
    @builtin(position) position: vec4<f32>,
    @location(0) world_position: vec4<f32>,
    @location(1) world_normal: vec3<f32>,
    @if(VERTEX_UVS_A) @location(2) uv: vec2<f32>,
    @if(VERTEX_UVS_B) @location(3) uv_b: vec2<f32>,
    @if(VERTEX_TANGENTS) @location(4) world_tangent: vec4<f32>,
    @if(VERTEX_COLORS) @location(5) color: vec4<f32>,
    @if(VERTEX_OUTPUT_INSTANCE_INDEX) @location(6) @interpolate(flat) instance_index: u32,
    @if(VISIBILITY_RANGE_DITHER) @location(7) @interpolate(flat) visibility_range_dither: i32,
}
struct FragmentOutput {
    @location(0) color: vec4<f32>,
}
fn decompress_vertex(v: Vertex, instance_index: u32) -> Vertex { return v; }
"#,
            ),
            (
                "embedded://bevy_pbr/prepass/io.wesl",
                r#"
struct VertexOutput {
    @builtin(position) position: vec4<f32>,
    @if(VERTEX_UVS_A) @location(0) uv: vec2<f32>,
    @location(4) world_position: vec4<f32>,
    @if(VERTEX_COLORS) @location(8) color: vec4<f32>,
}
struct FragmentOutput {
    @location(2) deferred: vec4<u32>,
}
"#,
            ),
            (
                "embedded://bevy_pbr/render/pbr_fragment.wesl",
                r#"
import bevy_pbr::render::pbr_types::PbrInput;
@if(PREPASS_PIPELINE)
import bevy_pbr::prepass::io::VertexOutput;
@else
import bevy_pbr::render::forward_io::VertexOutput;
fn pbr_input_from_standard_material(in_v: VertexOutput, is_front: bool) -> PbrInput {
    var out: PbrInput;
    return out;
}
"#,
            ),
            (
                "embedded://bevy_pbr/decal/clustered.wesl",
                r#"
import bevy_pbr::render::pbr_types::PbrInput;
fn apply_decals(pbr_input: ptr<function, PbrInput>) {}
"#,
            ),
            (
                "embedded://bevy_pbr/deferred/functions.wesl",
                r#"
import bevy_pbr::render::pbr_types::PbrInput;
import bevy_pbr::prepass::io::{VertexOutput, FragmentOutput};
fn deferred_output(in_v: VertexOutput, pbr_input: PbrInput) -> FragmentOutput {
    var out: FragmentOutput;
    return out;
}
"#,
            ),
            (
                "embedded://bevy_pbr/render/mesh_functions.wesl",
                r#"
fn get_world_from_local(instance_index: u32) -> mat4x4<f32> { return mat4x4<f32>(); }
fn mesh_position_local_to_world(world_from_local: mat4x4<f32>, pos: vec4<f32>) -> vec4<f32> { return pos; }
fn mesh_normal_local_to_world(normal: vec3<f32>, instance_index: u32) -> vec3<f32> { return normal; }
fn mesh_tangent_local_to_world(world_from_local: mat4x4<f32>, tangent: vec4<f32>, instance_index: u32) -> vec4<f32> { return tangent; }
fn get_visibility_range_dither_level(instance_index: u32, pos: vec4<f32>) -> i32 { return 0; }
"#,
            ),
            (
                "embedded://bevy_pbr/render/skinning.wesl",
                r#"
fn skin_model(indices: vec4<u32>, weights: vec4<f32>, instance_index: u32) -> mat4x4<f32> { return mat4x4<f32>(); }
fn skin_normals(world_from_local: mat4x4<f32>, normal: vec3<f32>) -> vec3<f32> { return normal; }
"#,
            ),
            (
                "embedded://bevy_pbr/render/view_transformations.wesl",
                r#"
fn position_world_to_clip(world_position: vec3<f32>) -> vec4<f32> { return vec4<f32>(world_position, 1.0); }
"#,
            ),
        ];
        for (idx, (path, stub_src)) in stub_modules.iter().enumerate() {
            let id = AssetId::Uuid {
                uuid: Uuid::from_u128(0x7761_7465_725f_7374_7562_0000_0000_0001 + idx as u128),
            };
            cache.set_shader(id, Shader::from_wesl(*stub_src, *path));
        }
        let water_id = WATER_SHADER_HANDLE.id();
        cache.set_shader(water_id, Shader::from_wesl(src, "materials/water.wgsl"));

        let compile_variant = |cache: &mut ShaderCache<String, ()>,
                               pipeline_id: usize,
                               defs: &[ShaderDefVal]|
         -> String {
            (*cache
                .get(pipeline_id, water_id, defs)
                .unwrap_or_else(|err| panic!("WESL compile failed for defs {defs:?}: {err}")))
            .clone()
        };

        let base_defs = || {
            vec![
                ShaderDefVal::UInt("MATERIAL_BIND_GROUP".into(), 2),
                ShaderDefVal::from("VERTEX_POSITIONS"),
                ShaderDefVal::from("VERTEX_NORMALS"),
                ShaderDefVal::from("VERTEX_UVS_A"),
            ]
        };

        // 1. Regular water bodies (no VERTEX_COLORS): vertex_alpha defaults to 1.0, no color attribute refs.
        let regular_wgsl = compile_variant(&mut cache, 1, &base_defs());
        assert!(
            regular_wgsl.contains("let vertex_alpha = 1.0;"),
            "regular water WESL compilation must default vertex_alpha to 1.0"
        );
        assert!(
            !regular_wgsl.contains("in.color") && !regular_wgsl.contains("vertex.color"),
            "regular water WESL compilation must omit in.color/vertex.color when VERTEX_COLORS is off"
        );

        // 2. MaterialBrush water splat (WebGPU + VERTEX_COLORS): forwards color and feathers alpha, emissive, wireframe.
        let mut brush_webgpu_defs = base_defs();
        brush_webgpu_defs.push(ShaderDefVal::from("VERTEX_COLORS"));
        let brush_webgpu_wgsl = compile_variant(&mut cache, 2, &brush_webgpu_defs);
        assert!(
            brush_webgpu_wgsl.contains("out.color = vertex.color;"),
            "VERTEX_COLORS vertex shader must forward vertex.color"
        );
        assert!(
            brush_webgpu_wgsl.contains("let vertex_alpha = clamp(in.color.a, 0.0, 1.0);"),
            "VERTEX_COLORS fragment shader must derive vertex_alpha from clamp(in.color.a, 0.0, 1.0)"
        );
        assert!(
            brush_webgpu_wgsl.contains("base_alpha *= vertex_alpha;"),
            "VERTEX_COLORS fragment shader must scale base_alpha by vertex_alpha"
        );
        assert!(
            brush_webgpu_wgsl.contains("* vertex_alpha")
                && brush_webgpu_wgsl.contains("pbr_input.material.emissive.a"),
            "VERTEX_COLORS fragment shader must scale emissive RGB by vertex_alpha while preserving exposure weight"
        );
        assert!(
            brush_webgpu_wgsl
                .contains("(1.0 - clamp(min(grid_uv.x, grid_uv.y), 0.0, 1.0)) * vertex_alpha"),
            "VERTEX_COLORS wireframe overlay must mask line alpha by vertex_alpha"
        );

        // 3. MaterialBrush water splat (WebGL2 + VERTEX_COLORS).
        let mut brush_webgl2_defs = brush_webgpu_defs.clone();
        brush_webgl2_defs.push(ShaderDefVal::from("WEBGL2"));
        let brush_webgl2_wgsl = compile_variant(&mut cache, 3, &brush_webgl2_defs);
        assert!(
            brush_webgl2_wgsl.contains("let vertex_alpha = clamp(in.color.a, 0.0, 1.0);"),
            "WebGL2 VERTEX_COLORS variant must compile with vertex_alpha feathering"
        );

        // 4. Deferred / PREPASS_PIPELINE + VERTEX_COLORS.
        let mut prepass_defs = brush_webgpu_defs;
        prepass_defs.push(ShaderDefVal::from("PREPASS_PIPELINE"));
        let prepass_wgsl = compile_variant(&mut cache, 4, &prepass_defs);
        assert!(
            prepass_wgsl.contains("let vertex_alpha = clamp(in.color.a, 0.0, 1.0);")
                && prepass_wgsl.contains("deferred_output")
                && !prepass_wgsl.contains("@vertex"),
            "PREPASS_PIPELINE + VERTEX_COLORS variant must compile deferred fragment path without forward @vertex"
        );

        // Regular water bodies must remain free of ATTRIBUTE_COLOR so VERTEX_COLORS stays off.
        let pts = [
            [-10.0, 0.0, -10.0],
            [10.0, 0.0, -10.0],
            [10.0, 0.0, 10.0],
            [-10.0, 0.0, 10.0],
        ];
        for (label, kind, closed) in [
            ("ocean", TwinWaterKind::Ocean, true),
            ("lake", TwinWaterKind::Lake, true),
            ("pool", TwinWaterKind::Pool, true),
            ("river", TwinWaterKind::River, false),
        ] {
            let mesh = build_water_mesh(&WaterMeshParams {
                water_kind: kind,
                size_x: 20.0,
                size_z: 20.0,
                subdivisions: 8,
                use_curve: true,
                points: &pts,
                width_ratio: 1.0,
                smoothness: 0.5,
                closed,
            });
            assert!(
                mesh.attribute(Mesh::ATTRIBUTE_COLOR).is_none(),
                "{label} mesh must not attach ATTRIBUTE_COLOR"
            );
        }

        let shallow_sim = crate::materials::shallow_water::ShallowWaterSimState::new(
            0,
            "shallow-test".to_owned(),
            20.0,
            20.0,
            0.5,
            1.0,
            true,
            true,
            "#1b6b84".to_owned(),
            "#0e4d64".to_owned(),
            4.0,
            vec![],
            Vec3::ZERO,
            Handle::default(),
            StandardMaterial::default(),
        );
        assert!(
            shallow_sim
                .build_mesh()
                .attribute(Mesh::ATTRIBUTE_COLOR)
                .is_none(),
            "shallowWater mesh must not attach ATTRIBUTE_COLOR"
        );

        // MaterialBrush splat meshes attach feathered vertex alpha in ATTRIBUTE_COLOR.
        let strokes = [digitaltwin_scene::TwinBrushStroke {
            points: vec![[0.0, 0.0, 0.0], [3.0, 0.0, 0.0]],
            radius: 2.5,
            strength: 1.0,
        }];
        let (brush_mesh, _, _) =
            crate::materials::terrain::build_material_brush_mesh(2.5, &strokes);
        let Some(VertexAttributeValues::Float32x4(colors)) =
            brush_mesh.attribute(Mesh::ATTRIBUTE_COLOR)
        else {
            panic!("MaterialBrush mesh must attach Float32x4 ATTRIBUTE_COLOR for splat feathering");
        };
        let min_alpha = colors.iter().map(|c| c[3]).fold(f32::INFINITY, f32::min);
        let max_alpha = colors
            .iter()
            .map(|c| c[3])
            .fold(f32::NEG_INFINITY, f32::max);
        assert!(
            min_alpha <= 0.01 && max_alpha >= 0.75,
            "MaterialBrush vertex alpha must feather from <=0.01 at outer quad corners to >=0.75 at stroke interior (got {min_alpha}..{max_alpha})"
        );
    }

    #[test]
    fn water_uniforms_sanitize_non_finite_values_and_registry_isolates_apps() {
        let spec = WaterUpgradeSpec {
            config: TwinWaterMaterialConfig {
                foam_width: f32::NAN,
                depth_alpha_factor: f32::INFINITY,
                max_transparent_depth: f32::NEG_INFINITY,
                main_dir_ratio: f32::NAN,
                flow_dir: [f32::NAN, f32::NAN],
                flow_uv_scale: [f32::NAN, 0.0],
                flow_uv_offset: [f32::INFINITY, f32::NAN],
                ..TwinWaterMaterialConfig::default()
            },
            water_kind: TwinWaterKind::Ocean,
            wave_kind: TwinWaterWaveKind::Fft,
            ssr_thickness: f32::NAN,
            only_at_night: false,
            is_night: false,
            opacity: f32::NAN,
            ..WaterUpgradeSpec::default()
        };
        let std_mat = build_water_standard_material(&spec, None);
        assert!(std_mat.base_color.to_srgba().alpha.is_finite());
        let ext = build_water_extended_material(&spec, std_mat, None, None);
        let u = ext.extension.uniforms;
        assert!(u.time_and_foam.is_finite());
        assert!(u.flow_and_wave.is_finite());
        assert!(u.flow_uv.is_finite());
        assert!(u.mode_flags.is_finite());
        assert!(u.refraction_color.is_finite());
        assert!(u.scatter_color.is_finite());
        assert!(u.surface_params.is_finite());
        assert!(u.wave_strength.is_finite());
        assert!(u.normal_uv.is_finite());
        assert!(u.optical_params.is_finite());

        // Cross-App isolation: App B's Assets<StandardMaterial> must not steal App A's UUID handle.
        let mut mats_a = Assets::<StandardMaterial>::default();
        let mats_b = Assets::<StandardMaterial>::default();
        let uuid_a = bevy::asset::uuid::Uuid::from_u64_pair(0x5741_5445_5200_0001, 9001);
        let id_a = AssetId::Uuid { uuid: uuid_a };
        let _ = mats_a.insert(id_a, StandardMaterial::default());
        enqueue_water_standard_material(id_a, spec);

        let mut reg_b = WaterStandardMaterialRegistry::default();
        reg_b.drain_pending_matching(Some(&mats_b));
        assert!(reg_b.get(id_a).is_none());

        let mut reg_a = WaterStandardMaterialRegistry::default();
        reg_a.drain_pending_matching(Some(&mats_a));
        assert!(reg_a.get(id_a).is_some());
    }

    #[test]
    fn water_surface_params_reflect_waveshape_water_type_and_foam_flags() {
        let ocean_spec = WaterUpgradeSpec {
            config: TwinWaterMaterialConfig::default(),
            water_kind: TwinWaterKind::Ocean,
            wave_kind: TwinWaterWaveKind::Gerstner,
            ..WaterUpgradeSpec::default()
        };
        let ocean_u =
            build_water_extended_material(&ocean_spec, StandardMaterial::default(), None, None)
                .extension
                .uniforms;

        let normal_map_spec = WaterUpgradeSpec {
            config: TwinWaterMaterialConfig {
                waveshape_type: TwinWaterWaveshape::NormalMap,
                use_vertex_displacement: true,
                crest_foam_strength: 0.4,
                bankside_foam_strength: 1.6,
                wave_strength: [0.5, 2.0, 0.5],
                foam_enabled: false,
                ..TwinWaterMaterialConfig::default()
            },
            water_kind: TwinWaterKind::Ocean,
            wave_kind: TwinWaterWaveKind::Gerstner,
            ..WaterUpgradeSpec::default()
        };
        let nm_u = build_water_extended_material(
            &normal_map_spec,
            StandardMaterial::default(),
            None,
            None,
        )
        .extension
        .uniforms;
        assert_eq!(nm_u.flow_and_wave.w, 0.0);
        assert_eq!(nm_u.surface_params.z, 2.0);
        // foam_enabled=false (bit 0 = 0), use_vertex_displacement=true (bit 1 = 2) -> flags == 2.0
        assert_eq!(nm_u.surface_params.w, 2.0);
        assert!((nm_u.surface_params.x - 0.4).abs() < 1e-5);
        assert!((nm_u.surface_params.y - 1.6).abs() < 1e-5);
        assert_eq!(nm_u.wave_strength, Vec4::new(0.5, 2.0, 0.5, 0.0));

        let pool_spec = WaterUpgradeSpec {
            config: TwinWaterMaterialConfig {
                water_type: TwinWaterSurfaceType::Pool,
                ..TwinWaterMaterialConfig::default()
            },
            water_kind: TwinWaterKind::Ocean,
            wave_kind: TwinWaterWaveKind::Gerstner,
            ..WaterUpgradeSpec::default()
        };
        let pool_u =
            build_water_extended_material(&pool_spec, StandardMaterial::default(), None, None)
                .extension
                .uniforms;
        assert!((pool_u.flow_and_wave.w - ocean_u.flow_and_wave.w * 0.25).abs() < 1e-5);
        assert_eq!(pool_u.wave_strength.w, 3.0);
    }

    #[test]
    fn water_mesh_builders_sanitize_non_finite_points_and_params() {
        use bevy::mesh::VertexAttributeValues;

        let assert_mesh_finite = |mesh: &Mesh, label: &str| {
            let Some(VertexAttributeValues::Float32x3(positions)) =
                mesh.attribute(Mesh::ATTRIBUTE_POSITION)
            else {
                panic!("{label}: missing Float32x3 positions");
            };
            assert!(
                !positions.is_empty(),
                "{label}: expected non-empty vertex positions"
            );
            let non_finite = positions
                .iter()
                .filter(|p| !p.iter().all(|v| v.is_finite()))
                .count();
            assert_eq!(non_finite, 0, "{label}: expected 0 non-finite vertices");
        };

        let all_bad_pts = [
            [f32::NAN, 0.0, 0.0],
            [10.0, f32::INFINITY, 5.0],
            [20.0, 0.0, f32::NEG_INFINITY],
        ];
        let mixed_river_pts = [
            [0.0, 0.0, 0.0],
            [f32::NAN, 0.0, 0.0],
            [10.0, 0.0, 5.0],
            [20.0, f32::INFINITY, 2.0],
        ];
        let mixed_lake_pts = [
            [-10.0, 0.0, -10.0],
            [f32::NAN, 0.0, 0.0],
            [10.0, 0.0, -10.0],
            [12.0, 0.0, 10.0],
            [0.0, 0.0, f32::NEG_INFINITY],
        ];

        for (label, params) in [
            (
                "river-all-non-finite",
                WaterMeshParams {
                    water_kind: TwinWaterKind::River,
                    size_x: f32::NAN,
                    size_z: f32::INFINITY,
                    subdivisions: 8,
                    use_curve: true,
                    points: &all_bad_pts,
                    width_ratio: f32::NAN,
                    smoothness: f32::INFINITY,
                    closed: false,
                },
            ),
            (
                "lake-all-non-finite",
                WaterMeshParams {
                    water_kind: TwinWaterKind::Lake,
                    size_x: f32::NEG_INFINITY,
                    size_z: f32::NAN,
                    subdivisions: 8,
                    use_curve: true,
                    points: &all_bad_pts,
                    width_ratio: f32::NAN,
                    smoothness: f32::NAN,
                    closed: true,
                },
            ),
            (
                "river-mixed-non-finite",
                WaterMeshParams {
                    water_kind: TwinWaterKind::River,
                    size_x: 12.0,
                    size_z: 10.0,
                    subdivisions: 8,
                    use_curve: true,
                    points: &mixed_river_pts,
                    width_ratio: 1.0,
                    smoothness: 1.5,
                    closed: false,
                },
            ),
            (
                "lake-mixed-non-finite",
                WaterMeshParams {
                    water_kind: TwinWaterKind::Lake,
                    size_x: 20.0,
                    size_z: 20.0,
                    subdivisions: 16,
                    use_curve: true,
                    points: &mixed_lake_pts,
                    width_ratio: 1.0,
                    smoothness: 0.0,
                    closed: true,
                },
            ),
        ] {
            let mesh = build_water_mesh(&params);
            assert_mesh_finite(&mesh, label);
        }

        let huge_pts = [[1e38_f32, 0.0, 0.0], [-1e38, 0.0, 1e38], [0.0, 0.0, -1e38]];
        for (label, kind, closed) in [
            ("huge-1e38-river", TwinWaterKind::River, false),
            ("huge-1e38-lake", TwinWaterKind::Lake, true),
            ("huge-1e38-ocean", TwinWaterKind::Ocean, true),
        ] {
            let mesh = build_water_mesh(&WaterMeshParams {
                water_kind: kind,
                size_x: 1e38,
                size_z: 1e38,
                subdivisions: 8,
                use_curve: true,
                points: &huge_pts,
                width_ratio: 1.0,
                smoothness: 1.0,
                closed,
            });
            assert_mesh_finite(&mesh, label);
        }
    }

    #[test]
    fn library_water_material_binds_normal_tex_uv_scale_color_and_anim_onto_plane() {
        use std::time::Duration;

        use bevy::asset::io::memory::Dir;
        use digitaltwin_scene::{
            TwinMaterialDef, TwinMaterialKind, TwinNodeKind, TwinPbrMaterialConfig,
        };

        use crate::materials::{MaterialResolveInput, MaterialsPlugin, resolve_node_material};

        let src = include_str!("water.wgsl");
        assert!(src.contains("water_normal_texture"));
        assert!(src.contains("water_ext.normal_uv"));
        assert!(src.contains("water_ext.optical_params"));

        let mut app = App::new();
        app.add_plugins((MinimalPlugins, MaterialsPlugin));
        app.insert_resource(bevy::time::TimeUpdateStrategy::ManualDuration(
            Duration::from_secs_f32(0.5),
        ));
        app.init_resource::<Assets<Mesh>>();
        app.init_resource::<Assets<StandardMaterial>>();
        app.init_resource::<Assets<Image>>();

        let dir = Dir::default();
        let mut hub = BinaryAssetHub::with_dir(dir);
        let mut pending_rgba = HashMap::new();
        pending_rgba.insert(
            "/kits/materials/textures/water_n.webp".to_owned(),
            (
                2,
                2,
                vec![
                    128, 128, 255, 255, 160, 140, 255, 255, 100, 128, 255, 255, 128, 160, 255, 255,
                ],
            ),
        );
        hub.ingest_pending_assets(
            &mut HashMap::new(),
            &pending_rgba,
            None,
            &mut app.world_mut().resource_mut::<Assets<Image>>(),
        );
        app.insert_resource(hub);

        let water_def = TwinMaterialDef {
            id: "lib-water-river".to_owned(),
            name: "小河".to_owned(),
            kind: TwinMaterialKind::Water,
            water: Some(TwinWaterMaterialConfig {
                anim_speed: 2.25,
                depth_alpha_factor: 0.35,
                waveshape_type: TwinWaterWaveshape::NormalMap,
                ..TwinWaterMaterialConfig::default()
            }),
            pbr: Some(TwinPbrMaterialConfig {
                albedo_color: "#2b8ca6".to_owned(),
                normal_texture_url: Some("/kits/materials/textures/water_n.webp".to_owned()),
                albedo_uv_scale: [6.0, 4.0],
                albedo_uv_offset: [0.15, 0.25],
                normal_strength: 1.8,
                alpha: 0.85,
                ..TwinPbrMaterialConfig::default()
            }),
            ..TwinMaterialDef::default()
        };
        let mut mat_map = HashMap::new();
        mat_map.insert(water_def.id.as_str(), &water_def);

        let plane_node = TwinSceneNode {
            id: "water-plane-1".to_owned(),
            kind: TwinNodeKind::Primitive,
            material_id: Some("lib-water-river".to_owned()),
            ..TwinSceneNode::default()
        };

        let std_handle =
            app.world_mut()
                .resource_scope(|world, mut mats: Mut<Assets<StandardMaterial>>| {
                    let hub_ref = world.resource::<BinaryAssetHub>();
                    resolve_node_material(
                        &MaterialResolveInput {
                            node: &plane_node,
                            material_map: &mat_map,
                            is_night: false,
                            weather_mods: crate::env::SlotSurfaceModifiers::default(),
                            selected: false,
                            hovered: false,
                            binary_hub: Some(hub_ref),
                        },
                        &mut mats,
                    )
                });
        {
            let mats = app.world().resource::<Assets<StandardMaterial>>();
            let std_mat = mats.get(&std_handle).expect("water standard fallback");
            assert!(std_mat.normal_map_texture.is_some());
            assert_eq!(
                std_mat.uv_transform,
                Affine2::from_scale_angle_translation(
                    Vec2::new(6.0, 4.0),
                    0.0,
                    Vec2::new(0.15, 0.25)
                )
            );
        }

        let plane_mesh = app
            .world_mut()
            .resource_mut::<Assets<Mesh>>()
            .add(Plane3d::default().mesh().size(10.0, 10.0).build());
        let entity = app
            .world_mut()
            .spawn((
                Mesh3d(plane_mesh),
                MeshMaterial3d(std_handle),
                TwinSceneEntity {
                    slot: 0,
                    layer_id: "water-plane-1".to_owned(),
                    is_root: true,
                },
            ))
            .id();

        // Update twice so MinimalPlugins Time advances and `update_water_uniforms` steps phase.
        app.update();
        app.update();

        let ext_h = app
            .world()
            .entity(entity)
            .get::<MeshMaterial3d<WaterExtendedMaterial>>()
            .expect("primitive water upgraded to WaterExtendedMaterial")
            .clone();
        let anim = app
            .world()
            .entity(entity)
            .get::<WaterAnimatedMaterial>()
            .expect("WaterAnimatedMaterial attached");
        assert!((anim.anim_speed - 2.25).abs() < 1e-5);

        let water_mat = app
            .world()
            .resource::<Assets<WaterExtendedMaterial>>()
            .get(&ext_h.0)
            .expect("WaterExtendedMaterial asset exists");
        assert!(water_mat.base.normal_map_texture.is_none());
        assert!(water_mat.extension.normal_texture.is_some());
        let u = water_mat.extension.uniforms;
        assert!(u.time_and_foam.x > 0.0, "animated phase must advance");
        assert!((u.time_and_foam.z - 0.35).abs() < 1e-5);
        assert_eq!(u.normal_uv, Vec4::new(6.0, 4.0, 0.15, 0.25));
        assert_eq!(u.optical_params.x, 1.0);
        assert!((u.optical_params.y - 1.8).abs() < 1e-5);
        assert!((u.optical_params.z - 0.85).abs() < 1e-5);
        let expected_refract = parse_hex_color("#2b8ca6").expect("hex").to_linear();
        assert!((u.refraction_color.x - expected_refract.red).abs() < 1e-4);
        assert!((u.refraction_color.y - expected_refract.green).abs() < 1e-4);
        assert!((u.refraction_color.z - expected_refract.blue).abs() < 1e-4);
    }

    #[test]
    fn resolve_water_colors_recognizes_editor_and_schema_defaults() {
        let albedo_hex = "#24a889";
        let expected_albedo = parse_hex_color(albedo_hex).expect("valid hex").to_srgba();
        let mut spec = WaterUpgradeSpec {
            config: TwinWaterMaterialConfig {
                refraction_color: "#1d6f8a".to_owned(),
                scatter_color: "#0d3b4c".to_owned(),
                ..TwinWaterMaterialConfig::default()
            },
            water_kind: TwinWaterKind::Ocean,
            albedo_color: Some(albedo_hex.to_owned()),
            ..WaterUpgradeSpec::default()
        };
        let (refract_ocean, scatter_ocean) = resolve_water_colors(&spec);
        assert!(
            (refract_ocean.to_srgba().green - expected_albedo.green).abs() < 1e-3,
            "ocean theme default #1d6f8a must adopt albedo color"
        );
        assert_ne!(
            scatter_ocean.to_srgba(),
            parse_hex_color("#0d3b4c").expect("valid hex").to_srgba(),
            "default scatter #0d3b4c must update alongside albedo"
        );

        spec.water_kind = TwinWaterKind::Lake;
        spec.config.refraction_color = "#008099".to_owned();
        spec.config.scatter_color = "#338c8c".to_owned();
        let (refract_lake, scatter_lake) = resolve_water_colors(&spec);
        assert!(
            (refract_lake.to_srgba().green - expected_albedo.green).abs() < 1e-3,
            "lake schema default #008099 must adopt albedo color"
        );
        assert_ne!(
            scatter_lake.to_srgba(),
            parse_hex_color("#338c8c").expect("valid hex").to_srgba(),
            "schema default scatter #338c8c must update alongside albedo"
        );

        spec.water_kind = TwinWaterKind::Ocean;
        spec.config.refraction_color = "#ff2200".to_owned();
        let (custom_refract, _) = resolve_water_colors(&spec);
        assert!(
            custom_refract.to_linear().red > 0.35,
            "explicit custom refraction color must blend with albedo rather than being replaced"
        );
    }

    #[test]
    fn water_upgrade_spec_scales_uv_for_large_plane_ground() {
        let ground_node = TwinSceneNode {
            payload: Some(TwinNodePayload::Primitive {
                shape: TwinPrimitiveShape::Plane,
                radius: 0.5,
                hemisphere_ratio: 1.0,
                width: 1000.0,
                height: 0.1,
                depth: 1000.0,
                subdivisions: 1,
                polygon_points: Vec::new(),
                use_independent_origin: false,
                follow_path_rotation: false,
                receive_decals: false,
                face_camera: digitaltwin_scene::TwinFaceCameraMode::None,
                skip_shallow_water: false,
                use_vertex_colors: false,
                alpha_index: 0,
                reflection_thickness: 0.0,
                vr_ground: false,
                heat_distortion: false,
                is_room: false,
                clipping_target_id: None,
            }),
            ..TwinSceneNode::default()
        };
        let default_spec = WaterUpgradeSpec::from_material_def(
            None,
            &ground_node,
            TwinWaterKind::River,
            TwinWaterWaveKind::default(),
            0.0,
            false,
        );
        assert_eq!(default_spec.albedo_uv_scale, [10.0, 10.0]);

        let explicit_tiled_def = TwinMaterialDef {
            id: "mat-river".to_owned(),
            name: "小河".to_owned(),
            kind: digitaltwin_scene::TwinMaterialKind::Water,
            pbr: Some(digitaltwin_scene::TwinPbrMaterialConfig {
                albedo_uv_scale: [10.0, 10.0],
                ..digitaltwin_scene::TwinPbrMaterialConfig::default()
            }),
            ..TwinMaterialDef::default()
        };
        let tiled_spec = WaterUpgradeSpec::from_material_def(
            Some(&explicit_tiled_def),
            &ground_node,
            TwinWaterKind::River,
            TwinWaterWaveKind::default(),
            0.0,
            false,
        );
        assert_eq!(tiled_spec.albedo_uv_scale, [10.0, 10.0]);
    }

    #[test]
    fn lake_pool_and_river_build_geometry_from_points_regardless_of_use_curve_and_closed() {
        use bevy::mesh::VertexAttributeValues;

        let assert_positions_finite = |mesh: &Mesh, label: &str| {
            let Some(VertexAttributeValues::Float32x3(pos)) =
                mesh.attribute(Mesh::ATTRIBUTE_POSITION)
            else {
                panic!("{label}: missing positions");
            };
            assert!(!pos.is_empty(), "{label}: empty mesh");
            assert!(
                pos.iter().all(|p| p.iter().all(|v| v.is_finite())),
                "{label}: non-finite vertex"
            );
        };

        let lake_pts = [
            [10.0, 0.0, 10.0],
            [30.0, 0.0, 10.0],
            [25.0, 0.0, 35.0],
            [12.0, 0.0, 28.0],
        ];
        // Straight polygon lake (`use_curve = false`, `closed = false`) must use drawn polygon vertices,
        // NOT fall back to a centered rectangle or river ribbon.
        let straight_lake = build_water_mesh(&WaterMeshParams {
            water_kind: TwinWaterKind::Lake,
            size_x: 100.0,
            size_z: 100.0,
            subdivisions: 8,
            use_curve: false,
            points: &lake_pts,
            width_ratio: 1.0,
            smoothness: 0.5,
            closed: false,
        });
        assert_positions_finite(&straight_lake, "straight_lake");
        let Some(VertexAttributeValues::Float32x3(straight_pos)) =
            straight_lake.attribute(Mesh::ATTRIBUTE_POSITION)
        else {
            panic!("missing positions on straight lake");
        };
        assert_eq!(
            straight_pos.len(),
            4,
            "straight 4-point lake without interior subdivision must keep 4 exact polygon corners"
        );
        assert!(
            straight_pos.iter().all(|p| p[0] >= 9.9 && p[2] >= 9.9),
            "straight lake must stay inside drawn polygon bounds instead of centered fallback plane"
        );

        // Curved pool (`use_curve = true`, `closed = false`) must smooth the closed polygon shore.
        let curved_pool = build_water_mesh(&WaterMeshParams {
            water_kind: TwinWaterKind::Pool,
            size_x: 20.0,
            size_z: 20.0,
            subdivisions: 8,
            use_curve: true,
            points: &lake_pts,
            width_ratio: 1.0,
            smoothness: 0.5,
            closed: false,
        });
        assert_positions_finite(&curved_pool, "curved_pool");
        let Some(VertexAttributeValues::Float32x3(curved_pos)) =
            curved_pool.attribute(Mesh::ATTRIBUTE_POSITION)
        else {
            panic!("missing positions on curved pool");
        };
        assert!(
            curved_pos.len() > straight_pos.len(),
            "curved pool must subdivide shoreline ring beyond straight corners"
        );

        // Open and closed-loop rivers with `use_curve = false` must build ribbon meshes from points.
        let river_pts = [[0.0, 0.0, 0.0], [20.0, 0.0, 0.0], [20.0, 0.0, 20.0]];
        let open_river = build_water_mesh(&WaterMeshParams {
            water_kind: TwinWaterKind::River,
            size_x: 6.0,
            size_z: 6.0,
            subdivisions: 8,
            use_curve: false,
            points: &river_pts,
            width_ratio: 1.5,
            smoothness: 0.5,
            closed: false,
        });
        let closed_river = build_water_mesh(&WaterMeshParams {
            water_kind: TwinWaterKind::River,
            size_x: 6.0,
            size_z: 6.0,
            subdivisions: 8,
            use_curve: false,
            points: &river_pts,
            width_ratio: 1.5,
            smoothness: 0.5,
            closed: true,
        });
        assert_positions_finite(&open_river, "open_river");
        assert_positions_finite(&closed_river, "closed_river");
        assert!(
            closed_river.count_vertices() > open_river.count_vertices(),
            "closed-loop river must generate closing segment vertices"
        );

        // Verify upward (+Y) geometric winding for ALL river triangles & closed-loop seam continuity.
        let check_upward_winding = |mesh: &Mesh, label: &str| {
            let Some(VertexAttributeValues::Float32x3(pos)) =
                mesh.attribute(Mesh::ATTRIBUTE_POSITION)
            else {
                panic!("{label}: missing positions");
            };
            let Some(Indices::U32(idx)) = mesh.indices() else {
                panic!("{label}: missing U32 indices");
            };
            assert!(idx.len() >= 6);
            for tri in idx.as_chunks::<3>().0 {
                let a = Vec3::from_array(pos[tri[0] as usize]);
                let b = Vec3::from_array(pos[tri[1] as usize]);
                let c = Vec3::from_array(pos[tri[2] as usize]);
                let cross_y = (b - a).cross(c - a).y;
                assert!(
                    cross_y > 0.0,
                    "{label}: river triangle {tri:?} must wind upward (+Y), got cross_y={cross_y}"
                );
            }
        };
        check_upward_winding(&open_river, "open_river");
        check_upward_winding(&closed_river, "closed_river");

        // Closed river start & end vertex pairs must share identical tangent/width orientation (zero seam kink).
        if let Some(VertexAttributeValues::Float32x3(closed_pos)) =
            closed_river.attribute(Mesh::ATTRIBUTE_POSITION)
        {
            let n = closed_pos.len();
            let start_l = Vec3::from_array(closed_pos[0]);
            let start_r = Vec3::from_array(closed_pos[1]);
            let end_l = Vec3::from_array(closed_pos[n - 2]);
            let end_r = Vec3::from_array(closed_pos[n - 1]);
            assert!(
                start_l.distance(end_l) < 1e-4 && start_r.distance(end_r) < 1e-4,
                "closed river seam endpoints must meet without tangent twist: start=({start_l:?},{start_r:?}) end=({end_l:?},{end_r:?})"
            );
        }

        // River width uses min(size_x, size_z) * width_ratio (so 90x18 preset yields 18m ribbon, not 90m slab).
        let straight_preset_river = build_water_mesh(&WaterMeshParams {
            water_kind: TwinWaterKind::River,
            size_x: 90.0,
            size_z: 18.0,
            subdivisions: 100,
            use_curve: false,
            points: &[[0.0, 0.0, 0.0], [40.0, 0.0, 0.0]],
            width_ratio: 1.0,
            smoothness: 0.5,
            closed: false,
        });
        if let Some(VertexAttributeValues::Float32x3(pos)) =
            straight_preset_river.attribute(Mesh::ATTRIBUTE_POSITION)
        {
            let min_z = pos.iter().map(|p| p[2]).fold(f32::INFINITY, f32::min);
            let max_z = pos.iter().map(|p| p[2]).fold(f32::NEG_INFINITY, f32::max);
            assert!(
                ((max_z - min_z) - 18.0).abs() < 0.25,
                "90x18 river preset must be ~18m wide, got {}",
                max_z - min_z
            );
        }

        // Toggling `use_curve` ON on River switches from straight segments to curved Catmull-Rom ribbon.
        let curved_river = build_water_mesh(&WaterMeshParams {
            water_kind: TwinWaterKind::River,
            size_x: 6.0,
            size_z: 6.0,
            subdivisions: 8,
            use_curve: true,
            points: &river_pts,
            width_ratio: 1.5,
            smoothness: 1.0,
            closed: false,
        });
        check_upward_winding(&curved_river, "curved_river");
        assert!(
            curved_river.count_vertices() > open_river.count_vertices(),
            "curved river with smoothness=1.0 must subdivide more smoothly than straight river"
        );
    }

    #[test]
    fn spawn_water_node_attaches_frustum_trigger_and_uses_polygon_world_bounds() {
        use crate::registry::NodeVisualRegistry;
        use bevy::camera::visibility::RenderLayers;
        use digitaltwin_scene::{TwinNodeKind, TwinSceneDocument};
        use std::collections::HashMap;

        let lake_node = TwinSceneNode {
            id: "lake-bounds-frustum".to_owned(),
            name: "湖泊".to_owned(),
            kind: TwinNodeKind::Water,
            visible: true,
            frustum_check: true,
            position: [0.0, 0.1, 0.0],
            scale: [1.0, 1.0, 1.0],
            payload: Some(TwinNodePayload::Water {
                water_kind: TwinWaterKind::Lake,
                wave_kind: TwinWaterWaveKind::Gerstner,
                size_x: 60.0,
                size_z: 50.0,
                subdivisions: 16,
                use_curve: false,
                points: vec![[30.0, 0.0, 20.0], [50.0, 0.0, 20.0], [40.0, 0.0, 40.0]],
                width_ratio: 1.0,
                smoothness: 0.5,
                closed: true,
                ssr_thickness: 10.0,
            }),
            ..TwinSceneNode::default()
        };
        let doc = TwinSceneDocument {
            nodes: vec![lake_node.clone()],
            ..TwinSceneDocument::default()
        };
        let mut world = World::new();
        let mut meshes = Assets::<Mesh>::default();
        let mut materials = Assets::<StandardMaterial>::default();
        let mut registry = NodeVisualRegistry::default();
        let mat_map = HashMap::new();
        {
            let mut commands = world.commands();
            let mut ctx = NodeSpawnContext {
                slot: 0,
                render_layer: RenderLayers::layer(0),
                node: &lake_node,
                twin_doc: &doc,
                parent_entity: None,
                local_transform: Transform::from_xyz(0.0, 0.1, 0.0),
                world_transform: Transform::from_xyz(0.0, 0.1, 0.0),
                material_map: &mat_map,
                is_night: false,
                weather_mods: crate::env::SlotSurfaceModifiers::default(),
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
            assert_eq!(spawn_water_node(&mut ctx), NodeSpawnOutcome::Handled);
        }
        world.flush();

        let rec = registry
            .get(0, "lake-bounds-frustum")
            .expect("lake visual record");
        let entity = rec.root_entity.expect("lake entity");
        let trigger = world
            .get::<crate::plotting::triggers::PlottingTriggerTarget>(entity)
            .expect("water node with frustum_check=true must attach PlottingTriggerTarget");
        assert!(trigger.frustum_enabled);
        let bounds = rec.world_bounds.expect("lake bounds");
        assert!(
            (bounds.center[0] - 40.0).abs() < 0.5 && (bounds.center[2] - 30.0).abs() < 0.5,
            "keep-mode lake bounds center must reflect drawn polygon around (40,0.1,30), got {:?}",
            bounds.center
        );
        assert!(
            (bounds.size[0] - 20.0).abs() < 0.5 && (bounds.size[2] - 20.0).abs() < 0.5,
            "lake bounds size must match 20x20 polygon instead of 60x50 fallback, got {:?}",
            bounds.size
        );
    }

    #[test]
    fn water_normal_map_gates_on_waveshape_and_honors_bump_uv_extra_props() {
        let mut images = Assets::<Image>::default();
        let mut hub = BinaryAssetHub::default();
        hub.ensure_builtin_textures(&mut images);
        let bump_handle = hub
            .resolve_image(crate::asset_hub::BUILTIN_WATER_BUMP_URI, true)
            .expect("builtin://water-bump registered");

        let mut extra_props = std::collections::BTreeMap::new();
        extra_props.insert(
            "bump-texture-uvScale".to_owned(),
            TwinPropValue::FloatList(vec![8.0, 6.0]),
        );
        extra_props.insert(
            "bump-texture-uvOffset".to_owned(),
            TwinPropValue::FloatList(vec![0.25, 0.5]),
        );

        let ocean_node = TwinSceneNode {
            id: "ocean-bump-test".to_owned(),
            kind: digitaltwin_scene::TwinNodeKind::Water,
            ..TwinSceneNode::default()
        };

        let gerstner_def = TwinMaterialDef {
            id: "mat-ocean-gerstner".to_owned(),
            name: "海洋材质".to_owned(),
            kind: digitaltwin_scene::TwinMaterialKind::Water,
            water: Some(TwinWaterMaterialConfig {
                waveshape_type: TwinWaterWaveshape::Gerstner,
                ..TwinWaterMaterialConfig::default()
            }),
            pbr: Some(digitaltwin_scene::TwinPbrMaterialConfig {
                normal_texture_url: Some(crate::asset_hub::BUILTIN_WATER_BUMP_URI.to_owned()),
                albedo_uv_scale: [1.0, 1.0],
                albedo_uv_offset: [0.0, 0.0],
                normal_strength: 1.0,
                ..digitaltwin_scene::TwinPbrMaterialConfig::default()
            }),
            extra_props,
            ..TwinMaterialDef::default()
        };
        let gerstner_spec = WaterUpgradeSpec::from_material_def(
            Some(&gerstner_def),
            &ocean_node,
            TwinWaterKind::Ocean,
            TwinWaterWaveKind::Gerstner,
            1.0,
            false,
        );
        let gerstner_std = build_water_standard_material(&gerstner_spec, Some(&hub));
        assert!(
            gerstner_std.normal_map_texture.is_none(),
            "Gerstner ocean with preloaded builtin://water-bump must not activate static normal map"
        );
        let gerstner_ext = build_water_extended_material_with_normal(
            &gerstner_spec,
            gerstner_std,
            None,
            None,
            Some(bump_handle.clone()),
        );
        assert_eq!(
            gerstner_ext.extension.uniforms.optical_params.x, 0.0,
            "Gerstner mode must run procedural Gerstner normals even when builtin://water-bump is preloaded"
        );
        assert_eq!(
            gerstner_ext.extension.uniforms.normal_uv,
            Vec4::new(8.0, 6.0, 0.25, 0.5),
            "bump-texture-uvScale/uvOffset extra_props must override stale pbr albedo_uv"
        );

        let mut normal_map_def = gerstner_def;
        normal_map_def.water = Some(TwinWaterMaterialConfig {
            waveshape_type: TwinWaterWaveshape::NormalMap,
            ..TwinWaterMaterialConfig::default()
        });
        let normal_spec = WaterUpgradeSpec::from_material_def(
            Some(&normal_map_def),
            &ocean_node,
            TwinWaterKind::Ocean,
            TwinWaterWaveKind::Gerstner,
            1.0,
            false,
        );
        let normal_std = build_water_standard_material(&normal_spec, Some(&hub));
        assert!(
            normal_std.normal_map_texture.is_some(),
            "NormalMap mode must bind builtin://water-bump on fallback StandardMaterial"
        );
        let normal_ext = build_water_extended_material_with_normal(
            &normal_spec,
            normal_std,
            None,
            None,
            Some(bump_handle),
        );
        assert_eq!(
            normal_ext.extension.uniforms.optical_params.x, 1.0,
            "NormalMap mode must activate animated builtin://water-bump ripples"
        );
        assert_eq!(
            normal_ext.extension.uniforms.normal_uv,
            Vec4::new(8.0, 6.0, 0.25, 0.5)
        );
        // Switching FFT -> NormalMap must never leave FFT wave flag active even if node wave_kind was Fft.
        let normal_from_fft_spec = WaterUpgradeSpec::from_material_def(
            Some(&normal_map_def),
            &ocean_node,
            TwinWaterKind::Ocean,
            TwinWaterWaveKind::Fft,
            1.0,
            false,
        );
        let normal_from_fft_std = build_water_standard_material(&normal_from_fft_spec, Some(&hub));
        let normal_from_fft_ext = build_water_extended_material_with_normal(
            &normal_from_fft_spec,
            normal_from_fft_std,
            None,
            None,
            None,
        );
        assert_eq!(
            normal_from_fft_ext.extension.uniforms.mode_flags.y, 0.0,
            "NormalMap mode must suppress FFT wave flag even when node wave_kind was Fft"
        );
    }

    #[test]
    fn water_extension_uniform_populates_reflection_specular_and_metric_edge_flags() {
        let mut extra_props = std::collections::BTreeMap::new();
        extra_props.insert("ssr-enabled".to_owned(), TwinPropValue::Bool(false));
        extra_props.insert(
            "reflection-color".to_owned(),
            TwinPropValue::Str("#336699".to_owned()),
        );
        extra_props.insert(
            "reflectance-color".to_owned(),
            TwinPropValue::Str("#ffaa00".to_owned()),
        );
        extra_props.insert("f0-factor".to_owned(), TwinPropValue::Float(0.65));
        extra_props.insert("specular-intensity".to_owned(), TwinPropValue::Float(1.75));
        extra_props.insert(
            "compute-irradiance-fragment".to_owned(),
            TwinPropValue::Bool(true),
        );

        let mat_def = TwinMaterialDef {
            id: "mat-ocean".to_owned(),
            name: "海洋材质".to_owned(),
            kind: digitaltwin_scene::TwinMaterialKind::Water,
            water: Some(TwinWaterMaterialConfig {
                waveshape_type: TwinWaterWaveshape::Gerstner,
                water_type: TwinWaterSurfaceType::Ocean,
                use_vertex_displacement: false,
                crest_foam_strength: 1.0,
                bankside_foam_strength: 1.2,
                foam_width: 2.5,
                foam_enabled: true,
                refraction_color: "#008099".to_owned(),
                scatter_color: "#338c8c".to_owned(),
                max_transparent_depth: 15.0,
                ..TwinWaterMaterialConfig::default()
            }),
            extra_props,
            ..TwinMaterialDef::default()
        };
        let ocean_node = TwinSceneNode {
            id: "ocean-1".to_owned(),
            kind: digitaltwin_scene::TwinNodeKind::Water,
            payload: Some(TwinNodePayload::Water {
                water_kind: TwinWaterKind::Ocean,
                wave_kind: TwinWaterWaveKind::Gerstner,
                size_x: 1000.0,
                size_z: 1000.0,
                subdivisions: 100,
                use_curve: false,
                points: Vec::new(),
                width_ratio: 1.0,
                smoothness: 0.5,
                closed: false,
                ssr_thickness: 1.0,
            }),
            ..TwinSceneNode::default()
        };

        let spec = WaterUpgradeSpec::from_material_def(
            Some(&mat_def),
            &ocean_node,
            TwinWaterKind::Ocean,
            TwinWaterWaveKind::Gerstner,
            1.0,
            false,
        );
        let std_mat = build_water_standard_material(&spec, None);
        let ext = build_water_extended_material_with_normal(&spec, std_mat, None, None, None);
        let u = ext.extension.uniforms;

        assert_eq!(
            u.reflection_params.w, 0.0,
            "ssr-enabled=false must clear flag"
        );
        assert!(
            u.reflection_params.z > u.reflection_params.x,
            "blue reflection tint expected"
        );
        assert!(
            (u.specular_params.w - 0.65).abs() < 1e-4,
            "f0_coeff mismatch"
        );
        assert!(
            (u.optical_ext.x - 1.75).abs() < 1e-4,
            "specular_intensity mismatch"
        );
        assert_eq!(
            u.optical_ext.y, 1.0,
            "compute-irradiance-fragment=true must set flag"
        );
        assert!(
            (u.optical_ext.z - 2.5).abs() < 1e-4,
            "bankside_foam_thickness_m mismatch"
        );
        assert_eq!(
            u.optical_ext.w, 1.0,
            "Water node must advertise metric UV_1.x distances"
        );
        // bit0 = foam_enabled (1.0), bit1 = use_vertex_displacement (0.0) => surface_flags == 1.0
        assert_eq!(
            u.surface_params.w, 1.0,
            "use_vertex_displacement=false must keep bit1 clear"
        );
    }

    #[test]
    fn variable_width_river_and_metric_shoreline_uv1_distances() {
        use bevy::mesh::VertexAttributeValues;

        let river = build_river_ribbon_mesh_with_widths(
            &[[0.0, 0.0, 0.0], [0.0, 0.0, 40.0]],
            Some(&[6.0, 20.0]),
            10.0,
            1.0,
            0.0,
            100,
            false,
        );
        let Some(VertexAttributeValues::Float32x3(pos)) = river.attribute(Mesh::ATTRIBUTE_POSITION)
        else {
            panic!("river missing positions");
        };
        let Some(VertexAttributeValues::Float32x2(uv1)) = river.attribute(Mesh::ATTRIBUTE_UV_1)
        else {
            panic!("river missing UV_1");
        };
        // 5 spine rows (steps_per_seg=4 -> 5 rows) * 6 cross-section columns (cross_segs=5) = 30 verts
        assert_eq!(pos.len(), 30);
        // Row 0 has width 6m (x spans -3..+3); final row has width 20m (x spans -10..+10).
        let start_span = (pos[5][0] - pos[0][0]).abs();
        let end_span = (pos[29][0] - pos[24][0]).abs();
        assert!((start_span - 6.0).abs() < 1e-3, "start span={start_span}");
        assert!((end_span - 20.0).abs() < 1e-3, "end span={end_span}");
        // Left & right bank vertices have metric distance 0m; interior vertices have > 0m up to half width.
        assert!(uv1[0][0].abs() < 1e-4 && uv1[5][0].abs() < 1e-4);
        assert!(uv1[24][0].abs() < 1e-4 && uv1[29][0].abs() < 1e-4);
        assert!(
            uv1[26][0] > 7.5 && uv1[27][0] > 7.5,
            "center bank dist should be ~8m on 20m bank"
        );

        let lake = build_closed_polygon_water_mesh(
            &[
                [-10.0, 0.0, -10.0],
                [10.0, 0.0, -10.0],
                [10.0, 0.0, 10.0],
                [-10.0, 0.0, 10.0],
            ],
            0.0,
            20.0,
            20.0,
            100,
        );
        let Some(VertexAttributeValues::Float32x2(lake_uv1)) = lake.attribute(Mesh::ATTRIBUTE_UV_1)
        else {
            panic!("lake missing UV_1");
        };
        let max_shore_dist = lake_uv1.iter().map(|uv| uv[0]).fold(0.0_f32, f32::max);
        let min_shore_dist = lake_uv1
            .iter()
            .map(|uv| uv[0])
            .fold(f32::INFINITY, f32::min);
        assert!(
            min_shore_dist < 1e-4,
            "boundary verts must have 0m distance"
        );
        assert!(
            max_shore_dist > 4.5,
            "interior verts of 20x20m lake must reach >4.5m from shoreline, got {max_shore_dist}"
        );
    }

    #[test]
    fn hairpin_river_clamps_inner_bank_and_hidden_water_persists_across_ticks() {
        use bevy::mesh::VertexAttributeValues;

        // Acute hairpin bend with wide 40m river: inner concave bank must clamp cleanly against
        // local turning radius and every triangle must retain upward (+Y) winding.
        let hairpin = build_river_ribbon_mesh_with_widths(
            &[
                [0.0, 0.0, 0.0],
                [0.0, 0.0, 12.0],
                [4.0, 0.0, 14.0],
                [4.0, 0.0, 0.0],
            ],
            Some(&[40.0, 40.0, 40.0, 40.0]),
            40.0,
            1.0,
            0.5,
            100,
            false,
        );
        let Some(VertexAttributeValues::Float32x3(pos)) =
            hairpin.attribute(Mesh::ATTRIBUTE_POSITION)
        else {
            panic!("hairpin river missing positions");
        };
        let Some(Indices::U32(indices)) = hairpin.indices() else {
            panic!("hairpin river missing indices");
        };
        assert!(!indices.is_empty());
        // Cross-section at the tight apex row must be clamped narrower than full 40m width.
        let row_stride = 6usize;
        let row_count = pos.len() / row_stride;
        let mut min_row_width = f32::INFINITY;
        for r in 0..row_count {
            let p_left = Vec3::from_array(pos[r * row_stride]);
            let p_right = Vec3::from_array(pos[r * row_stride + row_stride - 1]);
            min_row_width = min_row_width.min(p_left.distance(p_right));
        }
        assert!(
            min_row_width < 36.0,
            "sharp hairpin apex must clamp inner bank width below 40m, got min={min_row_width}"
        );
        for tri in indices.as_chunks::<3>().0 {
            let p0 = Vec3::from_array(pos[tri[0] as usize]);
            let p1 = Vec3::from_array(pos[tri[1] as usize]);
            let p2 = Vec3::from_array(pos[tri[2] as usize]);
            assert!(
                (p1 - p0).cross(p2 - p0).y >= -1e-4,
                "hairpin triangle winding must stay upward (+Y)"
            );
        }

        // Hidden water (`node_visible = false`) must stay `Visibility::Hidden` across `update_water_uniforms`.
        let mut app = App::new();
        app.init_resource::<Assets<WaterExtendedMaterial>>();
        app.add_systems(Update, update_water_uniforms);
        let mat_handle = app
            .world_mut()
            .resource_mut::<Assets<WaterExtendedMaterial>>()
            .add(build_water_extended_material(
                &WaterUpgradeSpec::default(),
                StandardMaterial::default(),
                None,
                None,
            ));
        let ent = app
            .world_mut()
            .spawn((
                MeshMaterial3d(mat_handle),
                Visibility::Hidden,
                WaterAnimatedMaterial {
                    slot: 0,
                    anim_speed: 1.0,
                    only_at_night: false,
                    node_visible: false,
                },
            ))
            .id();
        app.update();
        assert_eq!(
            app.world().entity(ent).get::<Visibility>(),
            Some(&Visibility::Hidden),
            "update_water_uniforms must not overwrite node_visible=false back to Inherited"
        );
    }
}
