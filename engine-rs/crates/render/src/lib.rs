//! Unified Bevy 0.20.1 renderer for Shanhaibi 2D dashboards and 3D digital-twin scenes.

pub mod asset_hub;
pub mod avatar_meshes;
pub mod camera3d;
pub mod env;
pub mod events3d;
pub mod fx;
pub mod gis;
pub mod gizmo;
pub(crate) mod key_ref;
pub mod materials;
pub mod models;
pub(crate) mod node_props;
pub mod overlay2d;
pub mod plotting;
pub mod postfx;
pub mod registry;
pub mod scene3d;
pub mod scripting_bridge;
pub mod shading;
pub mod surface;

use bevy::{
    core_pipeline::tonemapping::Tonemapping,
    prelude::*,
    render::{Render, RenderApp, RenderSystems, extract_component::ExtractComponentPlugin},
};
use digitaltwin_scene::Scene;

pub use asset_hub::{
    AssetDecodeState, AssetDecodeSummary, BinaryAssetCategory, BinaryAssetHub, MemoryAssetDir,
    canonical_extension_for_mime, classify_binary_asset, compute_scene_image_telemetry_stats,
    extract_clean_extension, normalize_obj3_bytes, sanitize_mem_rel_path,
};
pub use camera3d::{
    AvatarPartRole, TwinAvatarMesh, TwinAvatarPart, TwinEditorCameraGizmo, TwinThirdPersonAvatar,
    sync_camera_projection, sync_scene_cameras_and_avatars,
    sync_scene_cameras_and_avatars_with_live, sync_third_person_avatar,
};
pub use env::{
    EnvAtmospherePlugin, EnvSyncParams, HdrCubemapRegistry, LocalizedCloudMaterial,
    LocalizedCloudUniform, SlotEnvSyncInput, SlotSurfaceModifiers, SunShadowRuntimeState,
    WeatherRuntimeState, sync_slot_env,
};
pub use events3d::{Pending3dEvents, Slot3dEvent};
pub use fx::{CarouselFocusQueue, CarouselFocusRequest, FxInteractionSignals, FxPlugin};
pub use gis::GisPlugin;
pub use materials::{
    ALPHA_INDEX_SORT_STRIDE, AlphaIndexSortOrder, AoRegionRegistry, MaterialResolveInput,
    MaterialsPlugin, TerrainAsyncBuildTask, TerrainAsyncConfig, TerrainAsyncMode,
    TerrainFrameSliceBudgetState, apply_alpha_index_to_transparent_3d,
    compute_alpha_index_sort_depth_bias, resolve_node_material,
};
pub use models::{ModelsPlugin, register_gltf_reflect_types};
pub use overlay2d::{
    is_3d_only_map_rgba_key, paint_surface_2d, paint_surface_2d_split, project_3d_gizmo,
    project_selected_3d_boxes,
};
pub use plotting::PlottingPlugin;
pub use postfx::{
    BackdropBlurRect, BackdropBlurUniform, BinaryLutRegistry, CameraPostFxSyncInput,
    ForeboardBackdropBlurSettings, Light3dEvalContext, Light3dRuntimeState, PostFxPlugin,
    PostFxRenderSettings, PrepassRuntimeState, SceneRuntimeClock, SlotPrepassStatus,
    is_mobile_browser_ua, resolve_foreboard_backdrop_blur, sync_camera_postfx_and_quality,
};
pub use registry::{NodeHighlightMeta, NodeVisualRecord, NodeVisualRegistry, NodeWorldBounds};
pub use scene3d::{
    Light3dBackdropQuad, Light3dBackdropSyncInput, NodeSpawnContext, NodeSpawnOutcome,
    Scene3dSyncContext, SlotDrawTelemetryQueries, SlotRevisionKey, SyncedRevisions, TwinGridEntity,
    TwinSceneEntity, compute_slot_draw_telemetry, look_at_stable, sync_slot_3d_with_context,
    sync_slot_light3d_backdrop, topological_node_indices,
};
pub use scripting_bridge::{
    ScriptAlarmRecord, ScriptEmittedEvent, ScriptFaultRecord, ScriptLogRecord,
    ScriptSurfaceApplyOutcome, apply_script_commands_to_surface, extract_lua_scripts_from_state,
    extract_node_snapshots_for_slot,
};
pub use shading::{
    ShadingOriginalMaterial, ShadingOverrideBackup, SlotViewportShading,
    build_wireframe_edges_mesh, sync_viewport_shading,
};
pub use surface::{
    CameraFlyToState, EmbeddedInteractionState, FrameTelemetryInput, InputKeyState,
    LiveNodePatchRecord, NODE_PATCH_OPACITY, NODE_PATCH_POSITION, NODE_PATCH_ROTATION_DEG,
    NODE_PATCH_SCALE, NODE_PATCH_VISIBLE, NODE_PATCH_VISIBLE_VALUE, NodeLivePatch,
    TwinSurfaceState, classify_gpu_adapter,
};

/// Coordinates M3.0–M3.5 3D scene resources, registries, event queues, and subsystem plugins.
pub struct TwinScene3dPlugin;

impl Plugin for TwinScene3dPlugin {
    fn build(&self, app: &mut App) {
        register_gltf_reflect_types(app);
        let mem_dir = app
            .world()
            .get_resource::<MemoryAssetDir>()
            .map(|dir| dir.0.clone());
        let hub = match mem_dir {
            Some(dir) => BinaryAssetHub::with_dir(dir),
            None => BinaryAssetHub::default(),
        };
        app.insert_resource(hub)
            .init_resource::<NodeVisualRegistry>()
            .init_resource::<Pending3dEvents>()
            .init_resource::<shading::SlotViewportShading>()
            .add_plugins((
                ModelsPlugin,
                MaterialsPlugin,
                GisPlugin,
                PlottingPlugin,
                FxPlugin,
                ExtractComponentPlugin::<AlphaIndexSortOrder>::default(),
            ))
            .add_systems(
                PostUpdate,
                (
                    shading::sync_viewport_shading
                        .after(models::sync_gltf_world_bounds)
                        .after(materials::MaterialUpgradeSystems)
                        .before(bevy::asset::AssetEventSystems),
                    asset_hub::evict_loaded_mem_assets_system.after(bevy::asset::AssetEventSystems),
                ),
            );

        if let Some(render_app) = app.get_sub_app_mut(RenderApp) {
            render_app.add_systems(
                Render,
                apply_alpha_index_to_transparent_3d.in_set(RenderSystems::QueueSweep),
            );
        }
    }
}

/// Renders the legacy standalone `DTSC` scene when the app starts.
///
/// Add this once after the app has installed Bevy's asset and render plugins.
pub fn add_scene(app: &mut App, scene: Scene) {
    app.insert_resource(ClearColor(Color::srgb(0.04, 0.06, 0.09)));
    app.add_systems(
        Startup,
        move |mut commands: Commands,
              mut meshes: ResMut<Assets<Mesh>>,
              mut materials: ResMut<Assets<StandardMaterial>>| {
            commands.spawn((
                Camera3d::default(),
                Tonemapping::ReinhardLuminance,
                Transform::from_translation(Vec3::from_array(scene.camera.position))
                    .looking_at(Vec3::from_array(scene.camera.target), Vec3::Y),
            ));
            commands.spawn((
                DirectionalLight {
                    illuminance: 4_000.0,
                    ..default()
                },
                Transform::from_rotation(Quat::from_euler(EulerRot::XYZ, -0.85, 0.45, 0.0)),
            ));

            for cuboid in &scene.cuboids {
                let [red, green, blue] = cuboid.color;
                commands.spawn((
                    Mesh3d(meshes.add(Cuboid::from_size(Vec3::from_array(cuboid.size)))),
                    MeshMaterial3d(materials.add(Color::srgb(red, green, blue))),
                    Transform::from_translation(Vec3::from_array(cuboid.center)),
                ));
            }
        },
    );
}
