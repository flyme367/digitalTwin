//! M3.5 Animations, Particles & Volumetric Lights subsystem (`F14.1`–`F14.7`, `P13`, `P29`–`P32`, `E6`).

pub mod building_anim;
pub mod carousel_anim;
pub mod constraints;
pub mod explode_anim;
pub mod gltf_anim;
pub mod lights;
pub mod particles;
pub mod path_anim;

use bevy::{
    animation::{AnimationClip, graph::AnimationGraph},
    platform::collections::HashMap,
    prelude::*,
    transform::TransformSystems,
};
use digitaltwin_scene::{TwinEasingKind, TwinNodeKind, TwinPropValue, TwinSceneNode};

use crate::scene3d::{NodeSpawnContext, NodeSpawnOutcome};

pub use building_anim::{BuildingAnimationRunner, eval_easing};
pub use carousel_anim::{CarouselAnimationRunner, CarouselFocusQueue, CarouselFocusRequest};
pub use explode_anim::ExplodeAnimationRunner;
pub use gltf_anim::{GltfAnimConfig, attach_gltf_animation_config};
pub use lights::{
    FxLightController, FxLightEditorGizmo, TYNDALL_BEAM_SHADER_HANDLE, TyndallBeamMaterial,
    TyndallBeamUniform, promote_and_animate_tyndall_beams, queue_light_node_in_place_update,
    resolve_volumetric_layer_settings, slot_has_active_volumetric_light,
};
pub use particles::{MeshSurfaceSampler, ParticleEmitMode, ParticleEmitterRunner};
pub use path_anim::PathAnimationRunner;

/// Diagnostic classification codes emitted by F14 animation/particle/light runners (`E6`).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum FxDiagnosticCode {
    /// Requested glTF clip name missing or glTF contains no clips.
    GltfAnimMissingClip,
    /// Invalid subframe frame bounds (`animation-from` / `animation-to`).
    GltfAnimInvalidRange,
    /// Sub-meshes under an `ExplodeAnimation` share `(0,0,0)` pivots.
    ExplodeAnimZeroPivots,
    /// `PathAnimation` defines fewer than 2 valid waypoints.
    PathAnimInsufficientWaypoints,
    /// `LayerAnimation` matched zero floor nodes under target building.
    BuildingAnimNoFloors,
    /// `ParticleSystem` capacity outside valid range (`1..=20000`).
    ParticleInvalidCapacity,
    /// `SpotLight` / `PointLight` range non-positive.
    LightInvalidRange,
    /// `GltfModel` binary asset failed to load or contained no renderable geometry.
    GltfLoadFailed,
}

/// Recorded F14 diagnostic warning entry (`E6`).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct FxDiagnostic {
    /// Canvas slot index.
    pub slot: usize,
    /// Offending scene node ID.
    pub node_id: String,
    /// Diagnostic code.
    pub code: FxDiagnosticCode,
    /// Human-readable message.
    pub message: String,
}

/// Resource capturing F14 runtime warnings (`E6`) alongside `tracing::warn!`.
#[derive(Resource, Default, Debug)]
pub struct FxDiagnostics {
    /// Bounded recent diagnostic records (up to 256).
    pub entries: Vec<FxDiagnostic>,
    /// Unsent diagnostic records queued for `DTEV` emission per slot.
    pub pending_events: Vec<FxDiagnostic>,
}

impl FxDiagnostics {
    /// Records an F14 **E6** diagnostic entry (`self.entries`) and queues it for `DTEV` emission.
    pub fn record(
        &mut self,
        slot: usize,
        node_id: &str,
        code: FxDiagnosticCode,
        message: impl Into<String>,
    ) {
        let diag = FxDiagnostic {
            slot,
            node_id: node_id.to_owned(),
            code,
            message: message.into(),
        };
        if self.entries.len() >= 256 {
            self.entries.remove(0);
        }
        self.entries.push(diag.clone());
        if self.pending_events.len() >= 256 {
            self.pending_events.remove(0);
        }
        self.pending_events.push(diag);
    }

    /// Clears recorded entries for `slot` (e.g. before a scene revision rebuild).
    pub fn clear_slot(&mut self, slot: usize) {
        self.entries.retain(|d| d.slot != slot);
    }

    /// Drains pending `DTEV` diagnostics belonging to `slot` in FIFO order.
    pub fn drain_pending_for_slot(&mut self, slot: usize) -> Vec<FxDiagnostic> {
        let mut drained = Vec::new();
        let mut remaining = Vec::with_capacity(self.pending_events.len());
        for item in self.pending_events.drain(..) {
            if item.slot == slot {
                drained.push(item);
            } else {
                remaining.push(item);
            }
        }
        self.pending_events = remaining;
        drained
    }
}

/// Per-slot stationary left/right pointer signals forwarded from `TwinSurfaceState` each frame
/// for `F14.3` floor selection/reset and `F14.4` explode/gather triggers.
#[derive(Resource, Default, Debug, Clone)]
pub struct FxInteractionSignals {
    left_clicks: HashMap<usize, Vec<Option<String>>>,
    right_clicks: HashMap<usize, usize>,
}

impl FxInteractionSignals {
    /// Clears pending click signals for `slot`.
    pub fn clear_slot(&mut self, slot: usize) {
        self.left_clicks.remove(&slot);
        self.right_clicks.remove(&slot);
    }

    /// Pushes a stationary left-click (`Some(node_id)` on hit, `None` on empty background).
    pub fn push_left_click(&mut self, slot: usize, target_node_id: Option<String>) {
        self.left_clicks
            .entry(slot)
            .or_default()
            .push(target_node_id);
    }

    /// Pushes a stationary right-click reset trigger for `slot`.
    pub fn push_right_click(&mut self, slot: usize) {
        let count = self.right_clicks.entry(slot).or_default();
        *count += 1;
    }

    /// Returns stationary left-click targets for `slot`.
    #[must_use]
    pub fn left_clicks(&self, slot: usize) -> &[Option<String>] {
        self.left_clicks.get(&slot).map_or(&[], Vec::as_slice)
    }

    /// Returns `true` if a stationary right-click was recorded for `slot` this frame.
    #[must_use]
    pub fn has_right_click(&self, slot: usize) -> bool {
        self.right_clicks.get(&slot).copied().unwrap_or(0) > 0
    }
}

pub(crate) use crate::node_props::{prop_bool, prop_f32, prop_str};

pub(crate) fn prop_str_list(node: &TwinSceneNode, keys: &[&str]) -> Option<Vec<String>> {
    for key in keys {
        match node.extra_props.get(*key) {
            Some(TwinPropValue::StrList(items)) if !items.is_empty() => {
                return Some(items.clone());
            }
            Some(TwinPropValue::Str(s)) if !s.trim().is_empty() => {
                let items: Vec<String> = s
                    .split(',')
                    .map(|p| p.trim().to_owned())
                    .filter(|p| !p.is_empty())
                    .collect();
                if !items.is_empty() {
                    return Some(items);
                }
            }
            _ => {}
        }
    }
    None
}

pub(crate) fn is_non_mesh_fx_child(node: &TwinSceneNode) -> bool {
    if matches!(
        node.kind,
        digitaltwin_scene::TwinNodeKind::PathAnimation
            | digitaltwin_scene::TwinNodeKind::LayerAnimation
            | digitaltwin_scene::TwinNodeKind::ExplodeAnimation
            | digitaltwin_scene::TwinNodeKind::CarouselAnimation
            | digitaltwin_scene::TwinNodeKind::ParticleSystem
    ) {
        return true;
    }
    matches!(
        prop_str(node, &["kitPieceType", "pieceType"])
            .map(|s| s.trim().to_ascii_lowercase())
            .as_deref(),
        Some("animation" | "animation-player" | "physics-constraint" | "ao-region" | "walk-patrol")
    )
}

pub(crate) fn prop_vec3(node: &TwinSceneNode, keys: &[&str], default_val: Vec3) -> Vec3 {
    for key in keys {
        match node.extra_props.get(*key) {
            Some(TwinPropValue::Vec3(v))
                if v[0].is_finite() && v[1].is_finite() && v[2].is_finite() =>
            {
                return Vec3::from_array(*v);
            }
            Some(TwinPropValue::FloatList(items))
                if items.len() >= 3
                    && items[0].is_finite()
                    && items[1].is_finite()
                    && items[2].is_finite() =>
            {
                return Vec3::new(items[0] as f32, items[1] as f32, items[2] as f32);
            }
            _ => {}
        }
    }
    default_val
}

pub(crate) fn prop_int(node: &TwinSceneNode, keys: &[&str], default_val: i64) -> i64 {
    for key in keys {
        match node.extra_props.get(*key) {
            Some(TwinPropValue::Int(v)) => return *v,
            Some(TwinPropValue::Float(v)) if v.is_finite() => return *v as i64,
            Some(TwinPropValue::Str(s)) => {
                if let Ok(v) = s.trim().parse::<i64>() {
                    return v;
                }
            }
            _ => {}
        }
    }
    default_val
}

pub(crate) fn prop_easing(
    node: &TwinSceneNode,
    keys: &[&str],
    default_val: TwinEasingKind,
) -> TwinEasingKind {
    let Some(raw) = prop_str(node, keys) else {
        return default_val;
    };
    match raw.to_ascii_lowercase().as_str() {
        "none" | "linear" => TwinEasingKind::None,
        "expin" | "exp_in" | "exp-in" | "easein" | "ease_in" | "ease-in" => TwinEasingKind::ExpIn,
        "expout" | "exp_out" | "exp-out" | "easeout" | "ease_out" | "ease-out" => {
            TwinEasingKind::ExpOut
        }
        "expinout" | "exp_in_out" | "exp-in-out" | "easeinout" | "ease_in_out" | "ease-in-out" => {
            TwinEasingKind::ExpInOut
        }
        _ => default_val,
    }
}

/// Evaluates named ShanHaiBi easing curves (`Cubic.easeIn`, `Cubic.easeOut`, `Cubic.easeInOut`,
/// `Quad.ease*`, `Linear.easeNone`, `expIn`, `expOut`, `expInOut`), falling back to `fallback`.
pub(crate) fn eval_named_easing(name: &str, fallback: TwinEasingKind, t: f32) -> f32 {
    let x = t.clamp(0.0, 1.0);
    let norm = name.trim().to_ascii_lowercase();
    if norm.is_empty() {
        return building_anim::eval_easing(fallback, x);
    }
    match norm.as_str() {
        "linear.easenone" | "linear" | "none" => x,
        "cubic.easein" | "cubicin" => x * x * x,
        "cubic.easeout" | "cubicout" => {
            let inv = 1.0 - x;
            1.0 - inv * inv * inv
        }
        "cubic.easeinout" | "cubicinout" => {
            if x < 0.5 {
                4.0 * x * x * x
            } else {
                let p = -2.0 * x + 2.0;
                1.0 - p * p * p * 0.5
            }
        }
        "quad.easein" | "quadin" => x * x,
        "quad.easeout" | "quadout" => 1.0 - (1.0 - x) * (1.0 - x),
        "quad.easeinout" | "quadinout" => {
            if x < 0.5 {
                2.0 * x * x
            } else {
                let p = -2.0 * x + 2.0;
                1.0 - p * p * 0.5
            }
        }
        "expin" | "exp_in" | "exp-in" | "easein" | "ease_in" | "ease-in" => {
            building_anim::eval_easing(TwinEasingKind::ExpIn, x)
        }
        "expout" | "exp_out" | "exp-out" | "easeout" | "ease_out" | "ease-out" => {
            building_anim::eval_easing(TwinEasingKind::ExpOut, x)
        }
        "expinout" | "exp_in_out" | "exp-in-out" | "easeinout" | "ease_in_out" | "ease-in-out" => {
            building_anim::eval_easing(TwinEasingKind::ExpInOut, x)
        }
        _ => building_anim::eval_easing(fallback, x),
    }
}

/// Installs M3.5 animation, particle, and volumetric light plugins & systems (`F14.1`–`F14.7`).
pub struct FxPlugin;

impl Plugin for FxPlugin {
    fn build(&self, app: &mut App) {
        app.init_resource::<FxDiagnostics>()
            .init_resource::<FxInteractionSignals>()
            .init_resource::<carousel_anim::CarouselFocusQueue>();

        if !app.is_plugin_added::<AssetPlugin>() {
            app.init_resource::<Assets<AnimationClip>>();
            app.init_resource::<Assets<AnimationGraph>>();
            app.init_resource::<Assets<bevy::mesh::skinning::SkinnedMeshInverseBindposes>>();
        } else {
            app.init_asset::<AnimationClip>();
            app.init_asset::<AnimationGraph>();
            app.init_asset::<bevy::mesh::skinning::SkinnedMeshInverseBindposes>();
        }

        if app.get_sub_app(bevy::render::RenderApp).is_some() {
            bevy::asset::load_internal_asset!(
                app,
                lights::TYNDALL_BEAM_SHADER_HANDLE,
                "tyndall_beam.wgsl",
                bevy::shader::Shader::from_wesl
            );
            app.add_plugins(MaterialPlugin::<lights::TyndallBeamMaterial>::default());
        }

        app.add_observer(gltf_anim::on_gltf_anim_instance_ready)
            .add_systems(
                PostUpdate,
                (
                    path_anim::step_path_animations,
                    gltf_anim::step_gltf_subframes,
                    building_anim::step_building_animations,
                    explode_anim::step_explode_animations,
                    carousel_anim::step_carousel_animations,
                    constraints::step_physics_constraints
                        .after(crate::models::step_model_rigid_bodies),
                    particles::step_particle_systems,
                    lights::step_fx_lights,
                    lights::promote_and_animate_tyndall_beams,
                )
                    .chain()
                    .before(TransformSystems::Propagate)
                    .before(bevy::asset::AssetEventSystems),
            );
    }
}

/// Routes M3.5 animation, particle, and lighting node kinds (`F14.1`–`F14.7`) to [`FxPlugin`] builders.
pub fn spawn_node(ctx: &mut NodeSpawnContext<'_, '_, '_>) -> NodeSpawnOutcome {
    match ctx.node.kind {
        TwinNodeKind::PathAnimation => path_anim::spawn_path_animation_node(ctx),
        TwinNodeKind::LayerAnimation => building_anim::spawn_layer_animation_node(ctx),
        TwinNodeKind::ExplodeAnimation => explode_anim::spawn_explode_animation_node(ctx),
        TwinNodeKind::CarouselAnimation => carousel_anim::spawn_carousel_animation_node(ctx),
        TwinNodeKind::ParticleSystem => {
            let mut diag = ctx.fx_diagnostics.take();
            let outcome = particles::spawn_particle_system_node(ctx, diag.as_deref_mut());
            ctx.fx_diagnostics = diag;
            outcome
        }
        TwinNodeKind::SpotLight => {
            let mut diag = ctx.fx_diagnostics.take();
            let outcome = lights::spawn_spot_light_node(ctx, diag.as_deref_mut());
            ctx.fx_diagnostics = diag;
            outcome
        }
        TwinNodeKind::PointLight => {
            let mut diag = ctx.fx_diagnostics.take();
            let outcome = lights::spawn_point_light_node(ctx, diag.as_deref_mut());
            ctx.fx_diagnostics = diag;
            outcome
        }
        TwinNodeKind::TransformGroup if constraints::is_constraint_node(ctx.node) => {
            constraints::spawn_constraint_node(ctx)
        }
        _ => NodeSpawnOutcome::FallbackProxy,
    }
}

#[cfg(test)]
mod tests {
    use super::{
        BuildingAnimationRunner, ExplodeAnimationRunner, FxPlugin, PathAnimationRunner, spawn_node,
    };
    use crate::env::SlotSurfaceModifiers;
    use crate::registry::NodeVisualRegistry;
    use crate::scene3d::{NodeSpawnContext, NodeSpawnOutcome};
    use bevy::camera::visibility::RenderLayers;
    use bevy::platform::collections::HashMap;
    use bevy::prelude::*;
    use digitaltwin_scene::{
        TwinAlphaBlendMode, TwinEasingKind, TwinEmitterShape, TwinLayerSelectAnimMode,
        TwinNodeKind, TwinNodePayload, TwinPathTrailKind, TwinPropValue, TwinSceneDocument,
        TwinSceneNode,
    };

    #[test]
    fn fx_plugin_builds_headless_and_handles_all_seven_node_kinds() {
        let mut app = App::new();
        app.add_plugins((MinimalPlugins, FxPlugin));
        app.init_resource::<NodeVisualRegistry>();
        app.init_resource::<Assets<Mesh>>();
        app.init_resource::<Assets<StandardMaterial>>();

        let nodes = vec![
            TwinSceneNode {
                id: "fx-path".to_owned(),
                kind: TwinNodeKind::PathAnimation,
                payload: Some(TwinNodePayload::PathAnimation {
                    target_node_id: "t1".to_owned(),
                    waypoints: vec![[0.0, 0.0, 0.0], [5.0, 0.0, 0.0]],
                    trail_kind: TwinPathTrailKind::Pipe,
                    trail_size: 0.4,
                    passed_texture_url: None,
                    unpassed_texture_url: None,
                    playing: true,
                    loop_anim: true,
                    speed: 2.0,
                    start_frame: 0.0,
                    end_frame: 100.0,
                    ext: Default::default(),
                }),
                ..TwinSceneNode::default()
            },
            TwinSceneNode {
                id: "fx-layer".to_owned(),
                kind: TwinNodeKind::LayerAnimation,
                payload: Some(TwinNodePayload::LayerAnimation {
                    target_building_id: "b1".to_owned(),
                    expand_speed: 2.0,
                    collapse_speed: 2.0,
                    expand_distance: 2.0,
                    select_mode: TwinLayerSelectAnimMode::VerticalLift,
                    select_speed: 2.0,
                    reset_speed: 2.0,
                    easing: TwinEasingKind::ExpOut,
                    select_distance: 4.0,
                    ext: Default::default(),
                }),
                ..TwinSceneNode::default()
            },
            TwinSceneNode {
                id: "fx-explode".to_owned(),
                kind: TwinNodeKind::ExplodeAnimation,
                payload: Some(TwinNodePayload::ExplodeAnimation {
                    target_group_id: "g1".to_owned(),
                    explode_speed: 3.0,
                    gather_speed: 3.0,
                    distance_factor: 1.5,
                    ext: Default::default(),
                }),
                ..TwinSceneNode::default()
            },
            TwinSceneNode {
                id: "fx-carousel".to_owned(),
                kind: TwinNodeKind::CarouselAnimation,
                payload: Some(TwinNodePayload::CarouselAnimation {
                    target_node_ids: vec!["n1".to_owned(), "n2".to_owned()],
                    interval_sec: 2.0,
                    duration_sec: 0.5,
                    loop_anim: true,
                    playing: true,
                    ext: Default::default(),
                }),
                ..TwinSceneNode::default()
            },
            TwinSceneNode {
                id: "fx-ps".to_owned(),
                kind: TwinNodeKind::ParticleSystem,
                payload: Some(TwinNodePayload::ParticleSystem {
                    use_gpu: true,
                    capacity: 64,
                    texture_url: None,
                    update_speed: 0.01,
                    gravity: [0.0, -9.8, 0.0],
                    blend_mode: TwinAlphaBlendMode::Add,
                    emitter_shape: TwinEmitterShape::Sphere,
                    emit_rate: 16,
                    min_power: 1.0,
                    max_power: 2.0,
                    min_size: 0.2,
                    max_size: 0.4,
                    min_life: 0.5,
                    max_life: 1.5,
                    color_start: "#ffffff".to_owned(),
                    color_end: "#00ffff".to_owned(),
                    fluid_render: false,
                    ext: Default::default(),
                }),
                ..TwinSceneNode::default()
            },
            TwinSceneNode {
                id: "fx-spot".to_owned(),
                kind: TwinNodeKind::SpotLight,
                payload: Some(TwinNodePayload::SpotLight {
                    enabled: true,
                    night_only: false,
                    intensity: 10.0,
                    volumetric_god_ray: true,
                    shadow_strength: 0.5,
                    color: "#ffffff".to_owned(),
                    range_m: 30.0,
                    light_radius: 0.5,
                    cone_radius: 8.0,
                    direction: [0.0, -1.0, 0.0],
                }),
                ..TwinSceneNode::default()
            },
            TwinSceneNode {
                id: "fx-pt".to_owned(),
                kind: TwinNodeKind::PointLight,
                payload: Some(TwinNodePayload::PointLight {
                    enabled: true,
                    night_only: false,
                    intensity: 10.0,
                    volumetric_god_ray: false,
                    shadow_strength: 0.0,
                    color: "#ffaa55".to_owned(),
                    range_m: 20.0,
                }),
                ..TwinSceneNode::default()
            },
        ];

        let doc = TwinSceneDocument {
            nodes: nodes.clone(),
            ..TwinSceneDocument::default()
        };
        let mat_map = HashMap::new();
        let world = app.world_mut();
        world.resource_scope(|world, mut meshes: Mut<Assets<Mesh>>| {
            world.resource_scope(|world, mut materials: Mut<Assets<StandardMaterial>>| {
                world.resource_scope(|world, mut reg: Mut<NodeVisualRegistry>| {
                    let mut cmds = world.commands();
                    for node in &nodes {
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
                            visual_registry: &mut reg,
                            fx_diagnostics: None,
                        };
                        assert_eq!(spawn_node(&mut ctx), NodeSpawnOutcome::Handled);
                    }
                });
            });
        });
        app.update();
    }

    #[test]
    fn spawn_node_records_particle_and_light_diagnostics() {
        use super::{FxDiagnosticCode, FxDiagnostics};

        let mut app = App::new();
        app.add_plugins((MinimalPlugins, crate::TwinScene3dPlugin));
        app.insert_resource(Assets::<Mesh>::default());
        app.insert_resource(Assets::<StandardMaterial>::default());

        let nodes = vec![
            TwinSceneNode {
                id: "bad-particle".into(),
                name: "bad-particle".into(),
                kind: TwinNodeKind::ParticleSystem,
                payload: Some(TwinNodePayload::ParticleSystem {
                    use_gpu: true,
                    capacity: 0,
                    texture_url: None,
                    update_speed: 0.01,
                    gravity: [0.0, -9.8, 0.0],
                    blend_mode: TwinAlphaBlendMode::Add,
                    emitter_shape: TwinEmitterShape::Box,
                    emit_rate: 10,
                    min_power: 1.0,
                    max_power: 2.0,
                    min_size: 0.2,
                    max_size: 0.4,
                    min_life: 0.5,
                    max_life: 1.5,
                    color_start: "#ffffff".into(),
                    color_end: "#ffffff".into(),
                    fluid_render: false,
                    ext: Default::default(),
                }),
                ..TwinSceneNode::default()
            },
            TwinSceneNode {
                id: "bad-spot".into(),
                name: "bad-spot".into(),
                kind: TwinNodeKind::SpotLight,
                payload: Some(TwinNodePayload::SpotLight {
                    enabled: true,
                    night_only: false,
                    intensity: 100.0,
                    volumetric_god_ray: false,
                    shadow_strength: 0.0,
                    color: "#ffffff".into(),
                    range_m: -5.0,
                    light_radius: 0.5,
                    cone_radius: 5.0,
                    direction: [0.0, -1.0, 0.0],
                }),
                ..TwinSceneNode::default()
            },
        ];
        let doc = TwinSceneDocument {
            nodes: nodes.clone(),
            ..TwinSceneDocument::default()
        };
        let mat_map = HashMap::new();
        let mut diag = FxDiagnostics::default();
        let world = app.world_mut();
        world.resource_scope(|world, mut meshes: Mut<Assets<Mesh>>| {
            world.resource_scope(|world, mut materials: Mut<Assets<StandardMaterial>>| {
                world.resource_scope(|world, mut reg: Mut<NodeVisualRegistry>| {
                    let mut cmds = world.commands();
                    for node in &nodes {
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
                            visual_registry: &mut reg,
                            fx_diagnostics: Some(&mut diag),
                        };
                        assert_eq!(spawn_node(&mut ctx), NodeSpawnOutcome::Handled);
                    }
                });
            });
        });

        assert!(diag.entries.iter().any(|entry| {
            entry.node_id == "bad-particle"
                && entry.code == FxDiagnosticCode::ParticleInvalidCapacity
        }));
        assert!(diag.entries.iter().any(|entry| {
            entry.node_id == "bad-spot" && entry.code == FxDiagnosticCode::LightInvalidRange
        }));

        let drained_slot0 = diag.drain_pending_for_slot(0);
        assert_eq!(drained_slot0.len(), 2);
        assert!(diag.drain_pending_for_slot(0).is_empty());
        assert_eq!(diag.entries.len(), 2);
    }

    #[test]
    fn fx_runners_honor_editor_preview_progress_and_floor_index() {
        let mut app = App::new();
        app.add_plugins((MinimalPlugins, FxPlugin))
            .init_resource::<Assets<Mesh>>()
            .init_resource::<Assets<StandardMaterial>>()
            .init_resource::<NodeVisualRegistry>();

        let mut path_props = std::collections::BTreeMap::new();
        path_props.insert("previewProgress".into(), TwinPropValue::Float(0.65));

        let mut layer_props = std::collections::BTreeMap::new();
        layer_props.insert("previewProgress".into(), TwinPropValue::Float(0.45));
        layer_props.insert("previewFloorIndex".into(), TwinPropValue::Int(1));

        let mut explode_props = std::collections::BTreeMap::new();
        explode_props.insert("previewProgress".into(), TwinPropValue::Float(0.75));

        let nodes = vec![
            TwinSceneNode {
                id: "bldg-root".into(),
                kind: TwinNodeKind::TransformGroup,
                children: vec!["f1".into(), "f2".into()],
                ..TwinSceneNode::default()
            },
            TwinSceneNode {
                id: "f1".into(),
                parent_id: Some("bldg-root".into()),
                kind: TwinNodeKind::Primitive,
                position: [0.0, 0.0, 0.0],
                ..TwinSceneNode::default()
            },
            TwinSceneNode {
                id: "f2".into(),
                parent_id: Some("bldg-root".into()),
                kind: TwinNodeKind::Primitive,
                position: [0.0, 4.0, 0.0],
                ..TwinSceneNode::default()
            },
            TwinSceneNode {
                id: "path-preview".into(),
                kind: TwinNodeKind::PathAnimation,
                extra_props: path_props,
                payload: Some(TwinNodePayload::PathAnimation {
                    target_node_id: "f1".into(),
                    waypoints: vec![[0.0, 0.0, 0.0], [10.0, 0.0, 0.0]],
                    trail_kind: TwinPathTrailKind::Pipe,
                    trail_size: 0.5,
                    passed_texture_url: None,
                    unpassed_texture_url: None,
                    playing: false,
                    loop_anim: true,
                    speed: 2.0,
                    start_frame: 0.0,
                    end_frame: 100.0,
                    ext: Default::default(),
                }),
                ..TwinSceneNode::default()
            },
            TwinSceneNode {
                id: "layer-preview".into(),
                kind: TwinNodeKind::LayerAnimation,
                extra_props: layer_props,
                payload: Some(TwinNodePayload::LayerAnimation {
                    target_building_id: "bldg-root".into(),
                    expand_speed: 2.0,
                    collapse_speed: 2.0,
                    expand_distance: 4.0,
                    select_mode: TwinLayerSelectAnimMode::DrawerPull,
                    select_speed: 2.0,
                    reset_speed: 2.0,
                    easing: TwinEasingKind::None,
                    select_distance: 5.0,
                    ext: Default::default(),
                }),
                ..TwinSceneNode::default()
            },
            TwinSceneNode {
                id: "explode-preview".into(),
                kind: TwinNodeKind::ExplodeAnimation,
                extra_props: explode_props,
                payload: Some(TwinNodePayload::ExplodeAnimation {
                    target_group_id: "bldg-root".into(),
                    explode_speed: 2.0,
                    gather_speed: 2.0,
                    distance_factor: 1.5,
                    ext: Default::default(),
                }),
                ..TwinSceneNode::default()
            },
        ];

        let doc = TwinSceneDocument {
            nodes: nodes.clone(),
            ..TwinSceneDocument::default()
        };
        let mat_map = HashMap::new();
        let world = app.world_mut();
        world.resource_scope(|world, mut meshes: Mut<Assets<Mesh>>| {
            world.resource_scope(|world, mut materials: Mut<Assets<StandardMaterial>>| {
                world.resource_scope(|world, mut reg: Mut<NodeVisualRegistry>| {
                    let mut cmds = world.commands();
                    for node in &nodes[3..] {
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
                            visual_registry: &mut reg,
                            fx_diagnostics: None,
                        };
                        assert_eq!(spawn_node(&mut ctx), NodeSpawnOutcome::Handled);
                    }
                });
            });
        });
        app.world_mut().flush();

        let path_runner = app
            .world_mut()
            .query::<&PathAnimationRunner>()
            .single(app.world())
            .expect("path runner");
        assert!((path_runner.progress - 0.65).abs() < 1e-4);

        let layer_runner = app
            .world_mut()
            .query::<&BuildingAnimationRunner>()
            .single(app.world())
            .expect("layer runner");
        assert!((layer_runner.expand_t - 0.45).abs() < 1e-4);
        assert_eq!(layer_runner.selected_floor, Some(1));
        assert!((layer_runner.select_t - 1.0).abs() < 1e-4);

        let explode_runner = app
            .world_mut()
            .query::<&ExplodeAnimationRunner>()
            .single(app.world())
            .expect("explode runner");
        assert!((explode_runner.alpha - 0.75).abs() < 1e-4);
    }
}
