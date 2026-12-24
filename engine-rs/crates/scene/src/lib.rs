//! Scene data, coordinate geometry, and hit-testing shared across renderers and entry points.

pub mod camera;
pub mod geometry;
pub mod hit_test;
pub mod twin_v2;
pub mod types;

pub use camera::{
    AvatarRigState, CameraColliderAabb, CameraInputSnapshot, CameraProjectionParams,
    CameraRuntimeOutput, CameraSolverEvent, CameraSolverState, CameraTransitionState,
    DEFAULT_BALLOON_INITIAL_ALTITUDE_M, Fast3dViewpointPose, FlyToEasing, ThirdPersonAvatarKind,
    build_scene_colliders, camera_basis_from_pose, default_third_person_initial_y,
    match_fast3d_snapshot_index_for_preset, parse_fast3d_viewpoint, parse_third_person_avatar,
    project_world_to_viewport, resolve_active_camera, resolve_active_light3d_snapshot,
    resolve_earth_or_vector_pose, resolve_editor_camera_world_pose,
    resolve_editor_camera_world_pose_with_live, resolve_projection_params,
    resolve_stationary_third_person_avatar, twin_doc_has_valid_light3d_snapshot,
    unproject_viewport_ray, is_valid_light3d_snapshot_url,
};

pub use geometry::{
    ArtboardTransform, Rect2D, ResizeHandle, SnapAxis, SnapDistanceLine, SnapGuide,
    SnapResizeInput, SnapSolveOutput, board_rect_to_world, compute_artboard_viewport,
    layer_rect_on_board, solve_snap_move, solve_snap_move_ex, solve_snap_resize,
    solve_snap_resize_ex,
};
pub use hit_test::{
    WHALETWIN_DRAG_BAR_BOARD_HEIGHT_PX, hit_test_2d_layers, hit_test_resize_handle,
    hit_test_whaletwin_drag_bar, is_layer_effectively_hidden, ray_aabb_intersect,
    ray_plane_y_intersect, rotate_point_around, whaletwin_drag_bar_rect_viewport,
};
pub use twin_v2::{
    ENU_ORIGIN_WARN_DISTANCE_M, TwinAlphaBlendMode, TwinAmbientLightSettings, TwinAntiAliasingMode,
    TwinAoMode, TwinAoRegionConfig, TwinAoSettings, TwinAtmosphereSettings, TwinAutoRotateSettings,
    TwinAutoSelectMode, TwinBirdFlockSettings, TwinBloomSettings, TwinBrushStroke,
    TwinCameraCollision, TwinCameraDef, TwinCameraInertia, TwinCameraKind, TwinCameraLimits,
    TwinCameraPresetView, TwinCarouselAnimationExt, TwinCarouselGroup, TwinCloudQuality,
    TwinColorGradingSettings, TwinCompassSettings, TwinConstraintConfig,
    TwinContactShadowsSettings, TwinDataBinding, TwinDataBindingMode, TwinDayNightMode,
    TwinDayNightSettings, TwinDistanceCheck, TwinDitheringSettings, TwinDofBlurLevel,
    TwinDofSettings, TwinEasingKind, TwinEmitterShape, TwinExplodeAnimationExt, TwinExposureMode,
    TwinExposureSettings, TwinExtensionScript, TwinFaceCameraMode, TwinFast3dSnapshot,
    TwinFlylinePair, TwinFogSettings, TwinGisGuardSummary, TwinGisImageryProvider,
    TwinGisProjection, TwinGisTerrainProvider, TwinGisVectorFormat, TwinGlowSettings,
    TwinGodRaysSettings, TwinGridSettings, TwinHeatDistortionSettings, TwinHeatmapMode,
    TwinHeatmapPoint, TwinIblSettings, TwinIblSource, TwinIndependentOrigin, TwinInteractionRule,
    TwinLayerAnimationExt, TwinLayerSelectAnimMode, TwinLegacyCuboid, TwinLight3dMode,
    TwinLight3dSettings, TwinLineKind, TwinLineSegment, TwinMarkerItem, TwinMarkerState,
    TwinMaterialDef, TwinMaterialKind, TwinMonomerZone, TwinMotionBlurSettings,
    TwinNightSkySettings, TwinNodeExt, TwinNodeKind, TwinNodePayload, TwinNodePopup,
    TwinNormalSpace, TwinOutflowPoint, TwinParticleSystemExt, TwinPathAnimationExt,
    TwinPathTrailKind, TwinPbrMaterialConfig, TwinPhysicsConfig, TwinPopupMode, TwinPopupShowMode,
    TwinPostProcessSettings, TwinPrimitiveShape, TwinPropValue, TwinRenderQualitySettings,
    TwinResolutionMode, TwinSceneDimensionMode, TwinSceneDocument, TwinSceneNode,
    TwinSceneSettings, TwinShadowKind, TwinShadowRangeMode, TwinSkySettings,
    TwinSkyType, TwinSsrSettings, TwinStreamerDirection, TwinSunSettings, TwinTerrainFlattenZone,
    TwinTilesColorRule, TwinToneMappingKind, TwinTransform3d, TwinTransparencyMode,
    TwinVegetationInstance, TwinVideoFusionKind, TwinViewportShading, TwinVignetteSettings,
    TwinVolumetricCloudSettings, TwinWaterKind, TwinWaterMaterialConfig, TwinWaterSurfaceType,
    TwinWaterWaveKind, TwinWaterWaveshape, TwinWeatherKind, TwinWeatherSettings,
    TwinWorldOriginPreset, TwinWorldOriginSettings, WEB_MERCATOR_MAX_LAT_DEG,
    clamp_twin_web_mercator_bounds, clamp_web_mercator_lat,
    enu_origin_distance_m, inspect_twin_gis_guards, local_origin_distance_m,
    strip_extension_script_pragmas,
};
pub use types::{
    ActiveRole, BOARD_WORLD_HEIGHT, BOARD_WORLD_WIDTH, BackgroundFillMode, BoardLayerStack,
    BoardSettings, BoardTransition, CameraPose, CameraViewPreset, CanvasDocument,
    CarouselAnimation, DisplayMode, GizmoHandle, GizmoMode, GizmoSpace, LayerNode, LayoutMode,
    MAX_BOARD_LAYERS, RenderMode, Scene, SceneCuboid, SceneView, TextAlign, TextReportCellStyle,
    TextReportMerge, TextWord, WidgetBorderStyle, WidgetCategory, WidgetConfig, WidgetStyle,
    ZoomMode,
};
