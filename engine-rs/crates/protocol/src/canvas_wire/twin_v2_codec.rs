//! Pure FlatBuffers encode/decode and bounds validation for `TwinSceneDocument` and `TwinNodeExt`.

use std::collections::BTreeMap;

use digitaltwin_scene::{
    CameraPose, TwinAlphaBlendMode, TwinAmbientLightSettings, TwinAntiAliasingMode, TwinAoMode,
    TwinAoRegionConfig, TwinAoSettings, TwinAtmosphereSettings, TwinAutoRotateSettings,
    TwinAutoSelectMode, TwinBirdFlockSettings, TwinBloomSettings, TwinBrushStroke,
    TwinCameraCollision, TwinCameraDef, TwinCameraInertia, TwinCameraKind, TwinCameraLimits,
    TwinCameraPresetView, TwinCarouselAnimationExt, TwinCarouselGroup, TwinCloudQuality,
    TwinColorGradingSettings, TwinCompassSettings, TwinConstraintConfig,
    TwinContactShadowsSettings, TwinDataBinding, TwinDataBindingMode, TwinDayNightMode,
    TwinDayNightSettings, TwinDistanceCheck, TwinDitheringSettings, TwinDofBlurLevel,
    TwinDofSettings, TwinEasingKind, TwinEmitterShape, TwinExplodeAnimationExt, TwinExposureMode,
    TwinExposureSettings, TwinExtensionScript, TwinFaceCameraMode, TwinFast3dSnapshot,
    TwinFlylinePair, TwinFogSettings, TwinGisImageryProvider, TwinGisProjection,
    TwinGisTerrainProvider, TwinGisVectorFormat, TwinGlowSettings, TwinGodRaysSettings,
    TwinGridSettings, TwinHeatDistortionSettings, TwinHeatmapMode, TwinHeatmapPoint,
    TwinIblSettings, TwinIblSource, TwinIndependentOrigin, TwinInteractionRule,
    TwinLayerAnimationExt, TwinLayerSelectAnimMode, TwinLegacyCuboid, TwinLight3dMode,
    TwinLight3dSettings, TwinLineKind, TwinLineSegment, TwinMarkerItem, TwinMarkerState,
    TwinMaterialDef, TwinMaterialKind, TwinMonomerZone, TwinMotionBlurSettings,
    TwinNightSkySettings, TwinNodeExt, TwinNodeKind, TwinNodePayload, TwinNodePopup,
    TwinNormalSpace, TwinOutflowPoint, TwinParticleSystemExt, TwinPathAnimationExt,
    TwinPathTrailKind, TwinPbrMaterialConfig, TwinPhysicsConfig, TwinPopupMode, TwinPopupShowMode,
    TwinPostProcessSettings, TwinPrimitiveShape, TwinPropValue, TwinRenderQualitySettings,
    TwinResolutionMode, TwinSceneDimensionMode, TwinSceneDocument, TwinSceneNode,
    TwinSceneSettings, TwinShadowKind, TwinShadowRangeMode, TwinSkySettings, TwinSkyType,
    TwinSsrSettings, TwinStreamerDirection, TwinSunSettings, TwinTerrainFlattenZone,
    TwinTilesColorRule, TwinToneMappingKind, TwinTransform3d, TwinTransparencyMode,
    TwinVegetationInstance, TwinVideoFusionKind, TwinViewportShading, TwinVignetteSettings,
    TwinVolumetricCloudSettings, TwinWaterKind, TwinWaterMaterialConfig, TwinWaterSurfaceType,
    TwinWaterWaveKind, TwinWaterWaveshape, TwinWeatherKind, TwinWeatherSettings,
    TwinWorldOriginPreset, TwinWorldOriginSettings,
};
use flatbuffers::{FlatBufferBuilder, ForwardsUOffset, Table, Vector, WIPOffset};

use crate::canvas_document_generated as doc_wire;
use crate::canvas_wire::ProtocolError;

const MAX_V2_CAMERAS: usize = 64;
const MAX_V2_MATERIALS: usize = 512;
const MAX_V2_NODES: usize = 2048;
const MAX_V2_RULES: usize = 2048;
const MAX_CAMERA_POS: f32 = 1_000_000.0;

fn w_vec2([x, y]: [f32; 2]) -> doc_wire::Vec2 {
    doc_wire::Vec2::new(x, y)
}

fn r_vec2(v: Option<&doc_wire::Vec2>, fallback: [f32; 2]) -> [f32; 2] {
    v.map_or(fallback, |p| [p.x(), p.y()])
}

fn w_vec3([x, y, z]: [f32; 3]) -> doc_wire::Vec3 {
    doc_wire::Vec3::new(x, y, z)
}

fn r_vec3(v: Option<&doc_wire::Vec3>, fallback: [f32; 3]) -> [f32; 3] {
    v.map_or(fallback, |p| [p.x(), p.y(), p.z()])
}

fn w_vec3d([x, y, z]: [f64; 3]) -> doc_wire::Vec3d {
    doc_wire::Vec3d::new(x, y, z)
}

fn r_vec3d(v: Option<&doc_wire::Vec3d>, fallback: [f64; 3]) -> [f64; 3] {
    v.map_or(fallback, |p| [p.x(), p.y(), p.z()])
}

fn opt_non_empty(s: Option<&str>) -> Option<String> {
    s.filter(|v| !v.is_empty()).map(str::to_owned)
}

fn str_or(s: Option<&str>, fallback: &str) -> String {
    s.filter(|v| !v.is_empty())
        .map_or_else(|| fallback.to_owned(), str::to_owned)
}

fn create_opt_str<'a>(
    fbb: &mut FlatBufferBuilder<'a>,
    val: Option<&str>,
) -> Option<WIPOffset<&'a str>> {
    val.filter(|s| !s.is_empty()).map(|s| fbb.create_string(s))
}

fn create_str_vec<'a>(
    fbb: &mut FlatBufferBuilder<'a>,
    items: &[String],
) -> Option<WIPOffset<Vector<'a, ForwardsUOffset<&'a str>>>> {
    if items.is_empty() {
        return None;
    }
    let offs: Vec<_> = items.iter().map(|s| fbb.create_string(s)).collect();
    Some(fbb.create_vector(&offs))
}

fn read_str_vec(raw: Option<Vector<'_, ForwardsUOffset<&'_ str>>>) -> Vec<String> {
    raw.map(|v| v.iter().map(str::to_owned).collect())
        .unwrap_or_default()
}

fn read_vec3_list(raw: Option<Vector<'_, doc_wire::Vec3>>) -> Vec<[f32; 3]> {
    raw.map(|v| v.iter().map(|p| [p.x(), p.y(), p.z()]).collect())
        .unwrap_or_default()
}

fn write_vec3_list<'a>(
    fbb: &mut FlatBufferBuilder<'a>,
    pts: &[[f32; 3]],
) -> Option<WIPOffset<Vector<'a, doc_wire::Vec3>>> {
    if pts.is_empty() {
        return None;
    }
    let items: Vec<_> = pts.iter().copied().map(w_vec3).collect();
    Some(fbb.create_vector(&items))
}

fn read_vec3d_list(raw: Option<Vector<'_, doc_wire::Vec3d>>) -> Vec<[f64; 3]> {
    raw.map(|v| v.iter().map(|p| [p.x(), p.y(), p.z()]).collect())
        .unwrap_or_default()
}

fn write_vec3d_list<'a>(
    fbb: &mut FlatBufferBuilder<'a>,
    pts: &[[f64; 3]],
) -> Option<WIPOffset<Vector<'a, doc_wire::Vec3d>>> {
    if pts.is_empty() {
        return None;
    }
    let items: Vec<_> = pts.iter().copied().map(w_vec3d).collect();
    Some(fbb.create_vector(&items))
}

// ---------- Enum mappings ----------

const fn enc_day_night(v: TwinDayNightMode) -> doc_wire::TwinDayNightMode {
    match v {
        TwinDayNightMode::Manual => doc_wire::TwinDayNightMode::Manual,
        TwinDayNightMode::Elapsed => doc_wire::TwinDayNightMode::Elapsed,
        TwinDayNightMode::System => doc_wire::TwinDayNightMode::System,
    }
}

const fn dec_day_night(v: doc_wire::TwinDayNightMode) -> TwinDayNightMode {
    match v {
        doc_wire::TwinDayNightMode::Elapsed => TwinDayNightMode::Elapsed,
        doc_wire::TwinDayNightMode::System => TwinDayNightMode::System,
        _ => TwinDayNightMode::Manual,
    }
}

const fn enc_shading(v: TwinViewportShading) -> doc_wire::TwinViewportShading {
    match v {
        TwinViewportShading::Wireframe => doc_wire::TwinViewportShading::Wireframe,
        TwinViewportShading::Solid => doc_wire::TwinViewportShading::Solid,
        TwinViewportShading::Rendered => doc_wire::TwinViewportShading::Rendered,
    }
}

const fn dec_shading(v: doc_wire::TwinViewportShading) -> TwinViewportShading {
    match v {
        doc_wire::TwinViewportShading::Wireframe => TwinViewportShading::Wireframe,
        doc_wire::TwinViewportShading::Solid => TwinViewportShading::Solid,
        _ => TwinViewportShading::Rendered,
    }
}

const fn enc_dim_mode(v: TwinSceneDimensionMode) -> doc_wire::TwinSceneDimensionMode {
    match v {
        TwinSceneDimensionMode::Only3d => doc_wire::TwinSceneDimensionMode::Only3d,
        TwinSceneDimensionMode::Hybrid25d => doc_wire::TwinSceneDimensionMode::Hybrid25d,
    }
}

const fn dec_dim_mode(v: doc_wire::TwinSceneDimensionMode) -> TwinSceneDimensionMode {
    match v {
        doc_wire::TwinSceneDimensionMode::Hybrid25d => TwinSceneDimensionMode::Hybrid25d,
        _ => TwinSceneDimensionMode::Only3d,
    }
}

const fn enc_light3d(v: TwinLight3dMode) -> doc_wire::TwinLight3dMode {
    match v {
        TwinLight3dMode::Off => doc_wire::TwinLight3dMode::Off,
        TwinLight3dMode::On => doc_wire::TwinLight3dMode::On,
        TwinLight3dMode::MobileOnly => doc_wire::TwinLight3dMode::MobileOnly,
        TwinLight3dMode::PromptBeforeLoad => doc_wire::TwinLight3dMode::PromptBeforeLoad,
        TwinLight3dMode::AutoByPerformance => doc_wire::TwinLight3dMode::AutoByPerformance,
    }
}

const fn dec_light3d(v: doc_wire::TwinLight3dMode) -> TwinLight3dMode {
    match v {
        doc_wire::TwinLight3dMode::On => TwinLight3dMode::On,
        doc_wire::TwinLight3dMode::MobileOnly => TwinLight3dMode::MobileOnly,
        doc_wire::TwinLight3dMode::PromptBeforeLoad => TwinLight3dMode::PromptBeforeLoad,
        doc_wire::TwinLight3dMode::AutoByPerformance => TwinLight3dMode::AutoByPerformance,
        _ => TwinLight3dMode::Off,
    }
}

const fn enc_aa(v: TwinAntiAliasingMode) -> doc_wire::TwinAntiAliasingMode {
    match v {
        TwinAntiAliasingMode::None => doc_wire::TwinAntiAliasingMode::None,
        TwinAntiAliasingMode::Msaa => doc_wire::TwinAntiAliasingMode::Msaa,
        TwinAntiAliasingMode::Taa => doc_wire::TwinAntiAliasingMode::Taa,
    }
}

const fn dec_aa(v: doc_wire::TwinAntiAliasingMode) -> TwinAntiAliasingMode {
    match v {
        doc_wire::TwinAntiAliasingMode::None => TwinAntiAliasingMode::None,
        doc_wire::TwinAntiAliasingMode::Taa => TwinAntiAliasingMode::Taa,
        _ => TwinAntiAliasingMode::Msaa,
    }
}

const fn enc_res_mode(v: TwinResolutionMode) -> doc_wire::TwinResolutionMode {
    match v {
        TwinResolutionMode::Component => doc_wire::TwinResolutionMode::Component,
        TwinResolutionMode::Screen => doc_wire::TwinResolutionMode::Screen,
    }
}

const fn dec_res_mode(v: doc_wire::TwinResolutionMode) -> TwinResolutionMode {
    match v {
        doc_wire::TwinResolutionMode::Screen => TwinResolutionMode::Screen,
        _ => TwinResolutionMode::Component,
    }
}

const fn enc_tone(v: TwinToneMappingKind) -> doc_wire::TwinToneMappingKind {
    match v {
        TwinToneMappingKind::None => doc_wire::TwinToneMappingKind::None,
        TwinToneMappingKind::Aces => doc_wire::TwinToneMappingKind::Aces,
    }
}

const fn dec_tone(v: doc_wire::TwinToneMappingKind) -> TwinToneMappingKind {
    match v {
        doc_wire::TwinToneMappingKind::None => TwinToneMappingKind::None,
        _ => TwinToneMappingKind::Aces,
    }
}

const fn enc_exposure(v: TwinExposureMode) -> doc_wire::TwinExposureMode {
    match v {
        TwinExposureMode::Manual => doc_wire::TwinExposureMode::Manual,
        TwinExposureMode::BasicAuto => doc_wire::TwinExposureMode::BasicAuto,
        TwinExposureMode::HistogramAuto => doc_wire::TwinExposureMode::HistogramAuto,
    }
}

const fn dec_exposure(v: doc_wire::TwinExposureMode) -> TwinExposureMode {
    match v {
        doc_wire::TwinExposureMode::BasicAuto => TwinExposureMode::BasicAuto,
        doc_wire::TwinExposureMode::HistogramAuto => TwinExposureMode::HistogramAuto,
        _ => TwinExposureMode::Manual,
    }
}

const fn enc_ao_mode(v: TwinAoMode) -> doc_wire::TwinAoMode {
    match v {
        TwinAoMode::Off => doc_wire::TwinAoMode::Off,
        TwinAoMode::Ssao => doc_wire::TwinAoMode::Ssao,
        TwinAoMode::Gtao => doc_wire::TwinAoMode::Gtao,
    }
}

const fn dec_ao_mode(v: doc_wire::TwinAoMode) -> TwinAoMode {
    match v {
        doc_wire::TwinAoMode::Ssao => TwinAoMode::Ssao,
        doc_wire::TwinAoMode::Gtao => TwinAoMode::Gtao,
        _ => TwinAoMode::Off,
    }
}

const fn enc_dof_blur(v: TwinDofBlurLevel) -> doc_wire::TwinDofBlurLevel {
    match v {
        TwinDofBlurLevel::Low => doc_wire::TwinDofBlurLevel::Low,
        TwinDofBlurLevel::Medium => doc_wire::TwinDofBlurLevel::Medium,
        TwinDofBlurLevel::High => doc_wire::TwinDofBlurLevel::High,
    }
}

const fn dec_dof_blur(v: doc_wire::TwinDofBlurLevel) -> TwinDofBlurLevel {
    match v {
        doc_wire::TwinDofBlurLevel::Low => TwinDofBlurLevel::Low,
        doc_wire::TwinDofBlurLevel::High => TwinDofBlurLevel::High,
        _ => TwinDofBlurLevel::Medium,
    }
}

const fn enc_sky_type(v: TwinSkyType) -> doc_wire::TwinSkyType {
    match v {
        TwinSkyType::Dynamic => doc_wire::TwinSkyType::Dynamic,
        TwinSkyType::Static => doc_wire::TwinSkyType::Static,
    }
}

const fn dec_sky_type(v: doc_wire::TwinSkyType) -> TwinSkyType {
    match v {
        doc_wire::TwinSkyType::Static => TwinSkyType::Static,
        _ => TwinSkyType::Dynamic,
    }
}

const fn enc_shadow_kind(v: TwinShadowKind) -> doc_wire::TwinShadowKind {
    match v {
        TwinShadowKind::Standard => doc_wire::TwinShadowKind::Standard,
        TwinShadowKind::Cascaded => doc_wire::TwinShadowKind::Cascaded,
    }
}

const fn dec_shadow_kind(v: doc_wire::TwinShadowKind) -> TwinShadowKind {
    match v {
        doc_wire::TwinShadowKind::Standard => TwinShadowKind::Standard,
        _ => TwinShadowKind::Cascaded,
    }
}

const fn enc_ibl(v: TwinIblSource) -> doc_wire::TwinIblSource {
    match v {
        TwinIblSource::Sky => doc_wire::TwinIblSource::Sky,
        TwinIblSource::File => doc_wire::TwinIblSource::File,
        TwinIblSource::Url => doc_wire::TwinIblSource::Url,
        TwinIblSource::Texture => doc_wire::TwinIblSource::Texture,
    }
}

const fn dec_ibl(v: doc_wire::TwinIblSource) -> TwinIblSource {
    match v {
        doc_wire::TwinIblSource::File => TwinIblSource::File,
        doc_wire::TwinIblSource::Url => TwinIblSource::Url,
        doc_wire::TwinIblSource::Texture => TwinIblSource::Texture,
        _ => TwinIblSource::Sky,
    }
}

const fn enc_cloud_q(v: TwinCloudQuality) -> doc_wire::TwinCloudQuality {
    match v {
        TwinCloudQuality::Low => doc_wire::TwinCloudQuality::Low,
        TwinCloudQuality::Medium => doc_wire::TwinCloudQuality::Medium,
        TwinCloudQuality::High => doc_wire::TwinCloudQuality::High,
    }
}

const fn dec_cloud_q(v: doc_wire::TwinCloudQuality) -> TwinCloudQuality {
    match v {
        doc_wire::TwinCloudQuality::Low => TwinCloudQuality::Low,
        doc_wire::TwinCloudQuality::High => TwinCloudQuality::High,
        _ => TwinCloudQuality::Medium,
    }
}

const fn enc_weather(v: TwinWeatherKind) -> doc_wire::TwinWeatherKind {
    match v {
        TwinWeatherKind::None => doc_wire::TwinWeatherKind::None,
        TwinWeatherKind::Rain => doc_wire::TwinWeatherKind::Rain,
        TwinWeatherKind::Snow => doc_wire::TwinWeatherKind::Snow,
    }
}

const fn dec_weather(v: doc_wire::TwinWeatherKind) -> TwinWeatherKind {
    match v {
        doc_wire::TwinWeatherKind::Rain => TwinWeatherKind::Rain,
        doc_wire::TwinWeatherKind::Snow => TwinWeatherKind::Snow,
        _ => TwinWeatherKind::None,
    }
}

const fn enc_cam_kind(v: TwinCameraKind) -> doc_wire::TwinCameraKind {
    match v {
        TwinCameraKind::ArcRotate => doc_wire::TwinCameraKind::ArcRotate,
        TwinCameraKind::Follow => doc_wire::TwinCameraKind::Follow,
        TwinCameraKind::Walk => doc_wire::TwinCameraKind::Walk,
        TwinCameraKind::Fps => doc_wire::TwinCameraKind::Fps,
        TwinCameraKind::ThirdPerson => doc_wire::TwinCameraKind::ThirdPerson,
        TwinCameraKind::Cesium => doc_wire::TwinCameraKind::Cesium,
    }
}

const fn dec_cam_kind(v: doc_wire::TwinCameraKind) -> TwinCameraKind {
    match v {
        doc_wire::TwinCameraKind::Follow => TwinCameraKind::Follow,
        doc_wire::TwinCameraKind::Walk => TwinCameraKind::Walk,
        doc_wire::TwinCameraKind::Fps => TwinCameraKind::Fps,
        doc_wire::TwinCameraKind::ThirdPerson => TwinCameraKind::ThirdPerson,
        doc_wire::TwinCameraKind::Cesium => TwinCameraKind::Cesium,
        _ => TwinCameraKind::ArcRotate,
    }
}

const fn enc_mat_kind(v: TwinMaterialKind) -> doc_wire::TwinMaterialKind {
    match v {
        TwinMaterialKind::Pbr => doc_wire::TwinMaterialKind::Pbr,
        TwinMaterialKind::Water => doc_wire::TwinMaterialKind::Water,
        TwinMaterialKind::AoRegion => doc_wire::TwinMaterialKind::AoRegion,
    }
}

const fn dec_mat_kind(v: doc_wire::TwinMaterialKind) -> TwinMaterialKind {
    match v {
        doc_wire::TwinMaterialKind::Water => TwinMaterialKind::Water,
        doc_wire::TwinMaterialKind::AoRegion => TwinMaterialKind::AoRegion,
        _ => TwinMaterialKind::Pbr,
    }
}

const fn enc_node_kind(v: TwinNodeKind) -> doc_wire::TwinNodeKind {
    match v {
        TwinNodeKind::TransformGroup => doc_wire::TwinNodeKind::TransformGroup,
        TwinNodeKind::GltfModel => doc_wire::TwinNodeKind::GltfModel,
        TwinNodeKind::Primitive => doc_wire::TwinNodeKind::Primitive,
        TwinNodeKind::InstancedMesh => doc_wire::TwinNodeKind::InstancedMesh,
        TwinNodeKind::ParametricLine => doc_wire::TwinNodeKind::ParametricLine,
        TwinNodeKind::GisImagery => doc_wire::TwinNodeKind::GisImagery,
        TwinNodeKind::GisTerrain => doc_wire::TwinNodeKind::GisTerrain,
        TwinNodeKind::Tiles3d => doc_wire::TwinNodeKind::Tiles3d,
        TwinNodeKind::GisVector => doc_wire::TwinNodeKind::GisVector,
        TwinNodeKind::Water => doc_wire::TwinNodeKind::Water,
        TwinNodeKind::ShallowWater => doc_wire::TwinNodeKind::ShallowWater,
        TwinNodeKind::Terrain => doc_wire::TwinNodeKind::Terrain,
        TwinNodeKind::VegetationBrush => doc_wire::TwinNodeKind::VegetationBrush,
        TwinNodeKind::MaterialBrush => doc_wire::TwinNodeKind::MaterialBrush,
        TwinNodeKind::Marker => doc_wire::TwinNodeKind::Marker,
        TwinNodeKind::Flyline => doc_wire::TwinNodeKind::Flyline,
        TwinNodeKind::Fence => doc_wire::TwinNodeKind::Fence,
        TwinNodeKind::Pipeline => doc_wire::TwinNodeKind::Pipeline,
        TwinNodeKind::Streamer => doc_wire::TwinNodeKind::Streamer,
        TwinNodeKind::Polygon => doc_wire::TwinNodeKind::Polygon,
        TwinNodeKind::Heatmap => doc_wire::TwinNodeKind::Heatmap,
        TwinNodeKind::VideoFusion => doc_wire::TwinNodeKind::VideoFusion,
        TwinNodeKind::MilitaryPlot => doc_wire::TwinNodeKind::MilitaryPlot,
        TwinNodeKind::PathAnimation => doc_wire::TwinNodeKind::PathAnimation,
        TwinNodeKind::LayerAnimation => doc_wire::TwinNodeKind::LayerAnimation,
        TwinNodeKind::ExplodeAnimation => doc_wire::TwinNodeKind::ExplodeAnimation,
        TwinNodeKind::CarouselAnimation => doc_wire::TwinNodeKind::CarouselAnimation,
        TwinNodeKind::ParticleSystem => doc_wire::TwinNodeKind::ParticleSystem,
        TwinNodeKind::SpotLight => doc_wire::TwinNodeKind::SpotLight,
        TwinNodeKind::PointLight => doc_wire::TwinNodeKind::PointLight,
        TwinNodeKind::VolumetricCloud => doc_wire::TwinNodeKind::VolumetricCloud,
        TwinNodeKind::Panorama => doc_wire::TwinNodeKind::Panorama,
    }
}

const fn dec_node_kind(v: doc_wire::TwinNodeKind) -> TwinNodeKind {
    match v {
        doc_wire::TwinNodeKind::GltfModel => TwinNodeKind::GltfModel,
        doc_wire::TwinNodeKind::Primitive => TwinNodeKind::Primitive,
        doc_wire::TwinNodeKind::InstancedMesh => TwinNodeKind::InstancedMesh,
        doc_wire::TwinNodeKind::ParametricLine => TwinNodeKind::ParametricLine,
        doc_wire::TwinNodeKind::GisImagery => TwinNodeKind::GisImagery,
        doc_wire::TwinNodeKind::GisTerrain => TwinNodeKind::GisTerrain,
        doc_wire::TwinNodeKind::Tiles3d => TwinNodeKind::Tiles3d,
        doc_wire::TwinNodeKind::GisVector => TwinNodeKind::GisVector,
        doc_wire::TwinNodeKind::Water => TwinNodeKind::Water,
        doc_wire::TwinNodeKind::ShallowWater => TwinNodeKind::ShallowWater,
        doc_wire::TwinNodeKind::Terrain => TwinNodeKind::Terrain,
        doc_wire::TwinNodeKind::VegetationBrush => TwinNodeKind::VegetationBrush,
        doc_wire::TwinNodeKind::MaterialBrush => TwinNodeKind::MaterialBrush,
        doc_wire::TwinNodeKind::Marker => TwinNodeKind::Marker,
        doc_wire::TwinNodeKind::Flyline => TwinNodeKind::Flyline,
        doc_wire::TwinNodeKind::Fence => TwinNodeKind::Fence,
        doc_wire::TwinNodeKind::Pipeline => TwinNodeKind::Pipeline,
        doc_wire::TwinNodeKind::Streamer => TwinNodeKind::Streamer,
        doc_wire::TwinNodeKind::Polygon => TwinNodeKind::Polygon,
        doc_wire::TwinNodeKind::Heatmap => TwinNodeKind::Heatmap,
        doc_wire::TwinNodeKind::VideoFusion => TwinNodeKind::VideoFusion,
        doc_wire::TwinNodeKind::MilitaryPlot => TwinNodeKind::MilitaryPlot,
        doc_wire::TwinNodeKind::PathAnimation => TwinNodeKind::PathAnimation,
        doc_wire::TwinNodeKind::LayerAnimation => TwinNodeKind::LayerAnimation,
        doc_wire::TwinNodeKind::ExplodeAnimation => TwinNodeKind::ExplodeAnimation,
        doc_wire::TwinNodeKind::CarouselAnimation => TwinNodeKind::CarouselAnimation,
        doc_wire::TwinNodeKind::ParticleSystem => TwinNodeKind::ParticleSystem,
        doc_wire::TwinNodeKind::SpotLight => TwinNodeKind::SpotLight,
        doc_wire::TwinNodeKind::PointLight => TwinNodeKind::PointLight,
        doc_wire::TwinNodeKind::VolumetricCloud => TwinNodeKind::VolumetricCloud,
        doc_wire::TwinNodeKind::Panorama => TwinNodeKind::Panorama,
        _ => TwinNodeKind::TransformGroup,
    }
}

const fn enc_shadow_range_mode(v: TwinShadowRangeMode) -> doc_wire::TwinShadowRangeMode {
    match v {
        TwinShadowRangeMode::Default => doc_wire::TwinShadowRangeMode::Default,
        TwinShadowRangeMode::ManualFrustum => doc_wire::TwinShadowRangeMode::ManualFrustum,
        TwinShadowRangeMode::AutoUpdate => doc_wire::TwinShadowRangeMode::AutoUpdate,
        TwinShadowRangeMode::AreaBox => doc_wire::TwinShadowRangeMode::AreaBox,
    }
}

const fn dec_shadow_range_mode(v: doc_wire::TwinShadowRangeMode) -> TwinShadowRangeMode {
    match v {
        doc_wire::TwinShadowRangeMode::ManualFrustum => TwinShadowRangeMode::ManualFrustum,
        doc_wire::TwinShadowRangeMode::AutoUpdate => TwinShadowRangeMode::AutoUpdate,
        doc_wire::TwinShadowRangeMode::AreaBox => TwinShadowRangeMode::AreaBox,
        _ => TwinShadowRangeMode::Default,
    }
}

const fn enc_binding_mode(v: TwinDataBindingMode) -> doc_wire::TwinDataBindingMode {
    match v {
        TwinDataBindingMode::Space => doc_wire::TwinDataBindingMode::Space,
        TwinDataBindingMode::LonLatAlt => doc_wire::TwinDataBindingMode::LonLatAlt,
    }
}

const fn dec_binding_mode(v: doc_wire::TwinDataBindingMode) -> TwinDataBindingMode {
    match v {
        doc_wire::TwinDataBindingMode::LonLatAlt => TwinDataBindingMode::LonLatAlt,
        _ => TwinDataBindingMode::Space,
    }
}

const fn enc_normal_space(v: TwinNormalSpace) -> doc_wire::TwinNormalSpace {
    match v {
        TwinNormalSpace::Tangent => doc_wire::TwinNormalSpace::Tangent,
        TwinNormalSpace::Object => doc_wire::TwinNormalSpace::Object,
    }
}

const fn dec_normal_space(v: doc_wire::TwinNormalSpace) -> TwinNormalSpace {
    match v {
        doc_wire::TwinNormalSpace::Object => TwinNormalSpace::Object,
        _ => TwinNormalSpace::Tangent,
    }
}

const fn enc_transparency(v: TwinTransparencyMode) -> doc_wire::TwinTransparencyMode {
    match v {
        TwinTransparencyMode::Opaque => doc_wire::TwinTransparencyMode::Opaque,
        TwinTransparencyMode::AlphaTest => doc_wire::TwinTransparencyMode::AlphaTest,
        TwinTransparencyMode::AlphaBlend => doc_wire::TwinTransparencyMode::AlphaBlend,
        TwinTransparencyMode::AlphaTestAndBlend => {
            doc_wire::TwinTransparencyMode::AlphaTestAndBlend
        }
    }
}

const fn dec_transparency(v: doc_wire::TwinTransparencyMode) -> TwinTransparencyMode {
    match v {
        doc_wire::TwinTransparencyMode::AlphaTest => TwinTransparencyMode::AlphaTest,
        doc_wire::TwinTransparencyMode::AlphaBlend => TwinTransparencyMode::AlphaBlend,
        doc_wire::TwinTransparencyMode::AlphaTestAndBlend => {
            TwinTransparencyMode::AlphaTestAndBlend
        }
        _ => TwinTransparencyMode::Opaque,
    }
}

const fn enc_alpha_blend(v: TwinAlphaBlendMode) -> doc_wire::TwinAlphaBlendMode {
    match v {
        TwinAlphaBlendMode::Combine => doc_wire::TwinAlphaBlendMode::Combine,
        TwinAlphaBlendMode::OneOne => doc_wire::TwinAlphaBlendMode::OneOne,
        TwinAlphaBlendMode::Add => doc_wire::TwinAlphaBlendMode::Add,
        TwinAlphaBlendMode::Subtract => doc_wire::TwinAlphaBlendMode::Subtract,
        TwinAlphaBlendMode::Multiply => doc_wire::TwinAlphaBlendMode::Multiply,
        TwinAlphaBlendMode::Maximized => doc_wire::TwinAlphaBlendMode::Maximized,
        TwinAlphaBlendMode::PreMultiplied => doc_wire::TwinAlphaBlendMode::PreMultiplied,
        TwinAlphaBlendMode::ScreenMode => doc_wire::TwinAlphaBlendMode::ScreenMode,
        TwinAlphaBlendMode::Disable => doc_wire::TwinAlphaBlendMode::Disable,
        TwinAlphaBlendMode::Interpolate => doc_wire::TwinAlphaBlendMode::Interpolate,
    }
}

const fn dec_alpha_blend(v: doc_wire::TwinAlphaBlendMode) -> TwinAlphaBlendMode {
    match v {
        doc_wire::TwinAlphaBlendMode::OneOne => TwinAlphaBlendMode::OneOne,
        doc_wire::TwinAlphaBlendMode::Add => TwinAlphaBlendMode::Add,
        doc_wire::TwinAlphaBlendMode::Subtract => TwinAlphaBlendMode::Subtract,
        doc_wire::TwinAlphaBlendMode::Multiply => TwinAlphaBlendMode::Multiply,
        doc_wire::TwinAlphaBlendMode::Maximized => TwinAlphaBlendMode::Maximized,
        doc_wire::TwinAlphaBlendMode::PreMultiplied => TwinAlphaBlendMode::PreMultiplied,
        doc_wire::TwinAlphaBlendMode::ScreenMode => TwinAlphaBlendMode::ScreenMode,
        doc_wire::TwinAlphaBlendMode::Disable => TwinAlphaBlendMode::Disable,
        doc_wire::TwinAlphaBlendMode::Interpolate => TwinAlphaBlendMode::Interpolate,
        _ => TwinAlphaBlendMode::Combine,
    }
}

const fn enc_face_camera(v: TwinFaceCameraMode) -> doc_wire::TwinFaceCameraMode {
    match v {
        TwinFaceCameraMode::None => doc_wire::TwinFaceCameraMode::None,
        TwinFaceCameraMode::Always => doc_wire::TwinFaceCameraMode::Always,
        TwinFaceCameraMode::VerticalOnly => doc_wire::TwinFaceCameraMode::VerticalOnly,
    }
}

const fn dec_face_camera(v: doc_wire::TwinFaceCameraMode) -> TwinFaceCameraMode {
    match v {
        doc_wire::TwinFaceCameraMode::Always => TwinFaceCameraMode::Always,
        doc_wire::TwinFaceCameraMode::VerticalOnly => TwinFaceCameraMode::VerticalOnly,
        _ => TwinFaceCameraMode::None,
    }
}

const fn enc_popup_mode(v: TwinPopupMode) -> doc_wire::TwinPopupMode {
    match v {
        TwinPopupMode::ThreeDFollow => doc_wire::TwinPopupMode::ThreeDFollow,
        TwinPopupMode::TwoDFollow => doc_wire::TwinPopupMode::TwoDFollow,
        TwinPopupMode::TwoDFixed => doc_wire::TwinPopupMode::TwoDFixed,
    }
}

const fn dec_popup_mode(v: doc_wire::TwinPopupMode) -> TwinPopupMode {
    match v {
        doc_wire::TwinPopupMode::ThreeDFollow => TwinPopupMode::ThreeDFollow,
        doc_wire::TwinPopupMode::TwoDFixed => TwinPopupMode::TwoDFixed,
        _ => TwinPopupMode::TwoDFollow,
    }
}

const fn enc_popup_show(v: TwinPopupShowMode) -> doc_wire::TwinPopupShowMode {
    match v {
        TwinPopupShowMode::All => doc_wire::TwinPopupShowMode::All,
        TwinPopupShowMode::Carousel => doc_wire::TwinPopupShowMode::Carousel,
        TwinPopupShowMode::Hover => doc_wire::TwinPopupShowMode::Hover,
        TwinPopupShowMode::Click => doc_wire::TwinPopupShowMode::Click,
    }
}

const fn dec_popup_show(v: doc_wire::TwinPopupShowMode) -> TwinPopupShowMode {
    match v {
        doc_wire::TwinPopupShowMode::All => TwinPopupShowMode::All,
        doc_wire::TwinPopupShowMode::Carousel => TwinPopupShowMode::Carousel,
        doc_wire::TwinPopupShowMode::Hover => TwinPopupShowMode::Hover,
        _ => TwinPopupShowMode::Click,
    }
}

// ---------- Scene settings, sky, cameras, materials ----------

fn encode_scene_settings<'a>(
    fbb: &mut FlatBufferBuilder<'a>,
    ss: &TwinSceneSettings,
) -> WIPOffset<doc_wire::TwinSceneSettings<'a>> {
    let presets: Vec<_> = ss
        .world_origin
        .presets
        .iter()
        .map(|p| {
            let name = fbb.create_string(&p.name);
            doc_wire::TwinWorldOriginPreset::create(
                fbb,
                &doc_wire::TwinWorldOriginPresetArgs {
                    name: Some(name),
                    lon: p.lon,
                    lat: p.lat,
                    alt: p.alt,
                },
            )
        })
        .collect();
    let presets_vec = fbb.create_vector(&presets);
    let world_origin = doc_wire::TwinWorldOriginSettings::create(
        fbb,
        &doc_wire::TwinWorldOriginSettingsArgs {
            adaptive: ss.world_origin.adaptive,
            lon: ss.world_origin.lon,
            lat: ss.world_origin.lat,
            alt: ss.world_origin.alt,
            has_active_preset_index: ss.world_origin.active_preset_index.is_some(),
            active_preset_index: ss.world_origin.active_preset_index.unwrap_or(0),
            presets: Some(presets_vec),
        },
    );
    let day_night = doc_wire::TwinDayNightSettings::create(
        fbb,
        &doc_wire::TwinDayNightSettingsArgs {
            mode: enc_day_night(ss.day_night.mode),
            hour: ss.day_night.hour,
            cycle_minutes: ss.day_night.cycle_minutes,
            timezone: ss.day_night.timezone,
        },
    );
    let light3d = doc_wire::TwinLight3dSettings::create(
        fbb,
        &doc_wire::TwinLight3dSettingsArgs {
            mode: enc_light3d(ss.light3d.mode),
            min_gpu_score: ss.light3d.min_gpu_score,
            cache_bytes: ss.light3d.cache_bytes,
        },
    );
    let warmup_file = create_opt_str(fbb, ss.quality.warmup_file.as_deref());
    let quality = doc_wire::TwinRenderQualitySettings::create(
        fbb,
        &doc_wire::TwinRenderQualitySettingsArgs {
            aa: enc_aa(ss.quality.aa),
            msaa_samples: ss.quality.msaa_samples,
            resolution_mode: enc_res_mode(ss.quality.resolution_mode),
            resolution_scale: ss.quality.resolution_scale,
            high_pos_precision: ss.quality.high_pos_precision,
            high_color_precision: ss.quality.high_color_precision,
            disable_prepass: ss.quality.disable_prepass,
            preload_ssr: ss.quality.preload_ssr,
            preload_volumetric_light: ss.quality.preload_volumetric_light,
            preload_ao: ss.quality.preload_ao,
            preload_contact_shadow: ss.quality.preload_contact_shadow,
            warmup_file,
            high_depth_precision: ss.quality.high_depth_precision,
        },
    );
    let post_process = encode_post_process(fbb, &ss.post_process);
    let c_bg = create_opt_str(fbb, ss.compass.background_image.as_deref());
    let c_needle = create_opt_str(fbb, ss.compass.needle_image.as_deref());
    let c_off = w_vec2(ss.compass.offset);
    let c_size = w_vec2(ss.compass.size);
    let compass = doc_wire::TwinCompassSettings::create(
        fbb,
        &doc_wire::TwinCompassSettingsArgs {
            visible: ss.compass.visible,
            offset: Some(&c_off),
            size: Some(&c_size),
            background_image: c_bg,
            needle_image: c_needle,
            scale_compensation: ss.compass.scale_compensation,
        },
    );
    let grid = doc_wire::TwinGridSettings::create(
        fbb,
        &doc_wire::TwinGridSettingsArgs {
            enabled: ss.grid.enabled,
            size: ss.grid.size,
            step: ss.grid.step,
        },
    );
    let main_cam = create_opt_str(fbb, ss.main_camera_id.as_deref());
    let bg = create_opt_str(fbb, ss.background.as_deref());
    doc_wire::TwinSceneSettings::create(
        fbb,
        &doc_wire::TwinSceneSettingsArgs {
            world_origin: Some(world_origin),
            day_night: Some(day_night),
            main_camera_id: main_cam,
            use_cesium_camera: ss.use_cesium_camera,
            viewport_shading: enc_shading(ss.viewport_shading),
            scene_mode: enc_dim_mode(ss.scene_mode),
            light3d: Some(light3d),
            quality: Some(quality),
            post_process: Some(post_process),
            compass: Some(compass),
            axis_helper: ss.axis_helper,
            plot_scale: ss.plot_scale,
            grid: Some(grid),
            background: bg,
            child_selection_exclusive: ss.child_selection_exclusive,
        },
    )
}

fn encode_post_process<'a>(
    fbb: &mut FlatBufferBuilder<'a>,
    pp: &TwinPostProcessSettings,
) -> WIPOffset<doc_wire::TwinPostProcessSettings<'a>> {
    let vig_col = fbb.create_string(&pp.vignette.color);
    let vignette = doc_wire::TwinVignetteSettings::create(
        fbb,
        &doc_wire::TwinVignetteSettingsArgs {
            enabled: pp.vignette.enabled,
            weight: pp.vignette.weight,
            color: Some(vig_col),
        },
    );
    let dithering = doc_wire::TwinDitheringSettings::create(
        fbb,
        &doc_wire::TwinDitheringSettingsArgs {
            enabled: pp.dithering.enabled,
            intensity: pp.dithering.intensity,
        },
    );
    let lut_url = create_opt_str(fbb, pp.color_grading.lut_url.as_deref());
    let color_grading = doc_wire::TwinColorGradingSettings::create(
        fbb,
        &doc_wire::TwinColorGradingSettingsArgs {
            enabled: pp.color_grading.enabled,
            lut_url,
            intensity: pp.color_grading.intensity,
        },
    );
    let exposure = doc_wire::TwinExposureSettings::create(
        fbb,
        &doc_wire::TwinExposureSettingsArgs {
            mode: enc_exposure(pp.exposure.mode),
            value: pp.exposure.value,
            compensation: pp.exposure.compensation,
            speed_up: pp.exposure.speed_up,
            speed_down: pp.exposure.speed_down,
            low_percent: pp.exposure.low_percent,
            high_percent: pp.exposure.high_percent,
        },
    );
    let bloom_tint = create_opt_str(fbb, pp.bloom.tint.as_deref());
    let bloom = doc_wire::TwinBloomSettings::create(
        fbb,
        &doc_wire::TwinBloomSettingsArgs {
            enabled: pp.bloom.enabled,
            weight: pp.bloom.weight,
            texture_ratio: pp.bloom.texture_ratio,
            kernel: pp.bloom.kernel,
            tint: bloom_tint,
        },
    );
    let glow = doc_wire::TwinGlowSettings::create(
        fbb,
        &doc_wire::TwinGlowSettingsArgs {
            enabled: pp.glow.enabled,
            intensity: pp.glow.intensity,
            main_texture_ratio: pp.glow.main_texture_ratio,
        },
    );
    let ssr = doc_wire::TwinSsrSettings::create(
        fbb,
        &doc_wire::TwinSsrSettingsArgs {
            enabled: pp.ssr.enabled,
            strength: pp.ssr.strength,
            attenuation: pp.ssr.attenuation,
            blur_strength: pp.ssr.blur_strength,
            high_precision_edge: pp.ssr.high_precision_edge,
        },
    );
    let ao = doc_wire::TwinAoSettings::create(
        fbb,
        &doc_wire::TwinAoSettingsArgs {
            enabled: pp.ao.enabled,
            mode: enc_ao_mode(pp.ao.mode),
            ssao_strength: pp.ao.ssao_strength,
            ssao_radius: pp.ao.ssao_radius,
            gtao_max_distance: pp.ao.gtao_max_distance,
            gtao_max_pixel: pp.ao.gtao_max_pixel,
            gtao_dark_factor: pp.ao.gtao_dark_factor,
            gtao_steps: pp.ao.gtao_steps,
        },
    );
    let motion_blur = doc_wire::TwinMotionBlurSettings::create(
        fbb,
        &doc_wire::TwinMotionBlurSettingsArgs {
            enabled: pp.motion_blur.enabled,
            strength: pp.motion_blur.strength,
            samples: pp.motion_blur.samples,
            per_object: pp.motion_blur.per_object,
        },
    );
    let dof = doc_wire::TwinDofSettings::create(
        fbb,
        &doc_wire::TwinDofSettingsArgs {
            enabled: pp.dof.enabled,
            factor: pp.dof.factor,
            focus_distance: pp.dof.focus_distance,
            blur_level: enc_dof_blur(pp.dof.blur_level),
        },
    );
    let heat_distortion = doc_wire::TwinHeatDistortionSettings::create(
        fbb,
        &doc_wire::TwinHeatDistortionSettingsArgs {
            enabled: pp.heat_distortion.enabled,
            strength: pp.heat_distortion.strength,
            density: pp.heat_distortion.density,
            frequency: pp.heat_distortion.frequency,
        },
    );
    doc_wire::TwinPostProcessSettings::create(
        fbb,
        &doc_wire::TwinPostProcessSettingsArgs {
            contrast: pp.contrast,
            saturation: pp.saturation,
            hue: pp.hue,
            hue_intensity: pp.hue_intensity,
            brightness: pp.brightness,
            tone_mapping: enc_tone(pp.tone_mapping),
            vignette: Some(vignette),
            dithering: Some(dithering),
            color_grading: Some(color_grading),
            exposure: Some(exposure),
            bloom: Some(bloom),
            glow: Some(glow),
            ssr: Some(ssr),
            ao: Some(ao),
            motion_blur: Some(motion_blur),
            dof: Some(dof),
            heat_distortion: Some(heat_distortion),
        },
    )
}

fn decode_scene_settings(w: doc_wire::TwinSceneSettings<'_>) -> TwinSceneSettings {
    let def = TwinSceneSettings::default();
    let world_origin = w
        .world_origin()
        .map_or_else(TwinWorldOriginSettings::default, |wo| {
            TwinWorldOriginSettings {
                adaptive: wo.adaptive(),
                lon: wo.lon(),
                lat: wo.lat(),
                alt: wo.alt(),
                active_preset_index: wo
                    .has_active_preset_index()
                    .then(|| wo.active_preset_index()),
                presets: wo
                    .presets()
                    .map(|ps| {
                        ps.iter()
                            .map(|p| TwinWorldOriginPreset {
                                name: p.name().unwrap_or_default().to_owned(),
                                lon: p.lon(),
                                lat: p.lat(),
                                alt: p.alt(),
                            })
                            .collect()
                    })
                    .unwrap_or_default(),
            }
        });
    let day_night = w
        .day_night()
        .map_or_else(TwinDayNightSettings::default, |dn| TwinDayNightSettings {
            mode: dec_day_night(dn.mode()),
            hour: dn.hour(),
            cycle_minutes: dn.cycle_minutes(),
            timezone: dn.timezone(),
        });
    let light3d = w
        .light3d()
        .map_or_else(TwinLight3dSettings::default, |l| TwinLight3dSettings {
            mode: dec_light3d(l.mode()),
            min_gpu_score: l.min_gpu_score(),
            cache_bytes: l.cache_bytes(),
        });
    let quality = w
        .quality()
        .map_or_else(TwinRenderQualitySettings::default, |q| {
            TwinRenderQualitySettings {
                aa: dec_aa(q.aa()),
                msaa_samples: q.msaa_samples(),
                resolution_mode: dec_res_mode(q.resolution_mode()),
                resolution_scale: q.resolution_scale(),
                high_pos_precision: q.high_pos_precision(),
                high_color_precision: q.high_color_precision(),
                disable_prepass: q.disable_prepass(),
                preload_ssr: q.preload_ssr(),
                preload_volumetric_light: q.preload_volumetric_light(),
                preload_ao: q.preload_ao(),
                preload_contact_shadow: q.preload_contact_shadow(),
                warmup_file: opt_non_empty(q.warmup_file()),
                high_depth_precision: q.high_depth_precision(),
            }
        });
    let post_process = w
        .post_process()
        .map_or_else(TwinPostProcessSettings::default, decode_post_process);
    let compass = w
        .compass()
        .map_or_else(TwinCompassSettings::default, |c| TwinCompassSettings {
            visible: c.visible(),
            offset: r_vec2(c.offset(), [20.0, 20.0]),
            size: r_vec2(c.size(), [48.0, 48.0]),
            background_image: opt_non_empty(c.background_image()),
            needle_image: opt_non_empty(c.needle_image()),
            scale_compensation: c.scale_compensation(),
        });
    let grid = w
        .grid()
        .map_or_else(TwinGridSettings::default, |g| TwinGridSettings {
            enabled: g.enabled(),
            size: g.size(),
            step: g.step(),
        });
    TwinSceneSettings {
        world_origin,
        day_night,
        main_camera_id: opt_non_empty(w.main_camera_id()),
        use_cesium_camera: w.use_cesium_camera(),
        viewport_shading: dec_shading(w.viewport_shading()),
        scene_mode: dec_dim_mode(w.scene_mode()),
        light3d,
        quality,
        post_process,
        compass,
        axis_helper: w.axis_helper(),
        plot_scale: w.plot_scale(),
        grid,
        background: opt_non_empty(w.background()).or(def.background),
        child_selection_exclusive: w.child_selection_exclusive(),
    }
}

fn decode_post_process(w: doc_wire::TwinPostProcessSettings<'_>) -> TwinPostProcessSettings {
    TwinPostProcessSettings {
        contrast: w.contrast(),
        saturation: w.saturation(),
        hue: w.hue(),
        hue_intensity: w.hue_intensity(),
        brightness: w.brightness(),
        tone_mapping: dec_tone(w.tone_mapping()),
        vignette: w
            .vignette()
            .map_or_else(TwinVignetteSettings::default, |v| TwinVignetteSettings {
                enabled: v.enabled(),
                weight: v.weight(),
                color: str_or(v.color(), "#000000"),
            }),
        dithering: w
            .dithering()
            .map_or_else(TwinDitheringSettings::default, |d| TwinDitheringSettings {
                enabled: d.enabled(),
                intensity: d.intensity(),
            }),
        color_grading: w
            .color_grading()
            .map_or_else(TwinColorGradingSettings::default, |c| {
                TwinColorGradingSettings {
                    enabled: c.enabled(),
                    lut_url: opt_non_empty(c.lut_url()),
                    intensity: c.intensity(),
                }
            }),
        exposure: w
            .exposure()
            .map_or_else(TwinExposureSettings::default, |e| TwinExposureSettings {
                mode: dec_exposure(e.mode()),
                value: e.value(),
                compensation: e.compensation(),
                speed_up: e.speed_up(),
                speed_down: e.speed_down(),
                low_percent: e.low_percent(),
                high_percent: e.high_percent(),
            }),
        bloom: w
            .bloom()
            .map_or_else(TwinBloomSettings::default, |b| TwinBloomSettings {
                enabled: b.enabled(),
                weight: b.weight(),
                texture_ratio: b.texture_ratio(),
                kernel: b.kernel(),
                tint: opt_non_empty(b.tint()),
            }),
        glow: w
            .glow()
            .map_or_else(TwinGlowSettings::default, |g| TwinGlowSettings {
                enabled: g.enabled(),
                intensity: g.intensity(),
                main_texture_ratio: g.main_texture_ratio(),
            }),
        ssr: w
            .ssr()
            .map_or_else(TwinSsrSettings::default, |s| TwinSsrSettings {
                enabled: s.enabled(),
                strength: s.strength(),
                attenuation: s.attenuation(),
                blur_strength: s.blur_strength(),
                high_precision_edge: s.high_precision_edge(),
            }),
        ao: w
            .ao()
            .map_or_else(TwinAoSettings::default, |a| TwinAoSettings {
                enabled: a.enabled(),
                mode: dec_ao_mode(a.mode()),
                ssao_strength: a.ssao_strength(),
                ssao_radius: a.ssao_radius(),
                gtao_max_distance: a.gtao_max_distance(),
                gtao_max_pixel: a.gtao_max_pixel(),
                gtao_dark_factor: a.gtao_dark_factor(),
                gtao_steps: a.gtao_steps(),
            }),
        motion_blur: w
            .motion_blur()
            .map_or_else(TwinMotionBlurSettings::default, |m| {
                TwinMotionBlurSettings {
                    enabled: m.enabled(),
                    strength: m.strength(),
                    samples: m.samples(),
                    per_object: m.per_object(),
                }
            }),
        dof: w
            .dof()
            .map_or_else(TwinDofSettings::default, |d| TwinDofSettings {
                enabled: d.enabled(),
                factor: d.factor(),
                focus_distance: d.focus_distance(),
                blur_level: dec_dof_blur(d.blur_level()),
            }),
        heat_distortion: w.heat_distortion().map_or_else(
            TwinHeatDistortionSettings::default,
            |h| TwinHeatDistortionSettings {
                enabled: h.enabled(),
                strength: h.strength(),
                density: h.density(),
                frequency: h.frequency(),
            },
        ),
    }
}

fn encode_sky_settings<'a>(
    fbb: &mut FlatBufferBuilder<'a>,
    sky: &TwinSkySettings,
) -> WIPOffset<doc_wire::TwinSkySettings<'a>> {
    let god_col = fbb.create_string(&sky.sun.god_rays.color);
    let god_rays = doc_wire::TwinGodRaysSettings::create(
        fbb,
        &doc_wire::TwinGodRaysSettingsArgs {
            enabled: sky.sun.god_rays.enabled,
            intensity: sky.sun.god_rays.intensity,
            max_brightness: sky.sun.god_rays.max_brightness,
            color: Some(god_col),
        },
    );
    let contact_shadows = doc_wire::TwinContactShadowsSettings::create(
        fbb,
        &doc_wire::TwinContactShadowsSettingsArgs {
            enabled: sky.sun.contact_shadows.enabled,
            intensity: sky.sun.contact_shadows.intensity,
            step_count: sky.sun.contact_shadows.step_count,
            ray_length: sky.sun.contact_shadows.ray_length,
        },
    );
    let sun_col = fbb.create_string(&sky.sun.color);
    let shadow_area_center = w_vec3(sky.sun.shadow_area_center);
    let shadow_area_size = sky.sun.shadow_area_size.map(w_vec3);
    let fill_light_color = create_opt_str(fbb, sky.sun.sun_shadow_fill_light_color.as_deref());
    let sun = doc_wire::TwinSunSettings::create(
        fbb,
        &doc_wire::TwinSunSettingsArgs {
            intensity: sky.sun.intensity,
            color: Some(sun_col),
            azimuth_deg: sky.sun.azimuth_deg,
            affect_sky: sky.sun.affect_sky,
            atmosphere_tint: sky.sun.atmosphere_tint,
            shadows_enabled: sky.sun.shadows_enabled,
            shadow_type: enc_shadow_kind(sky.sun.shadow_type),
            cascades: sky.sun.cascades,
            shadow_resolution: sky.sun.shadow_resolution,
            shadow_strength: sky.sun.shadow_strength,
            shadow_bias: sky.sun.shadow_bias,
            spatial_adaptive: sky.sun.spatial_adaptive,
            spatial_size_m: sky.sun.spatial_size_m,
            refresh_interval: sky.sun.refresh_interval,
            cull_outside_frustum: sky.sun.cull_outside_frustum,
            max_building_height: sky.sun.max_building_height,
            god_rays: Some(god_rays),
            contact_shadows: Some(contact_shadows),
            shadow_bias2: sky.sun.shadow_bias2,
            shadow_normal_bias: sky.sun.shadow_normal_bias,
            shadow_normal_bias2: sky.sun.shadow_normal_bias2,
            shadow_range_mode: enc_shadow_range_mode(sky.sun.shadow_range_mode),
            auto_calc_shadow_z_bounds: sky.sun.auto_calc_shadow_z_bounds,
            shadow_area_center: Some(&shadow_area_center),
            shadow_area_size: shadow_area_size.as_ref(),
            shadow_frustum_size: sky.sun.shadow_frustum_size,
            shadow_lambda: sky.sun.shadow_lambda,
            sun_shadow_fill_light_color: fill_light_color,
        },
    );
    let amb_top = fbb.create_string(&sky.ambient.top_color);
    let amb_bot = fbb.create_string(&sky.ambient.bottom_color);
    let ambient = doc_wire::TwinAmbientLightSettings::create(
        fbb,
        &doc_wire::TwinAmbientLightSettingsArgs {
            intensity: sky.ambient.intensity,
            top_color: Some(amb_top),
            bottom_color: Some(amb_bot),
        },
    );
    let ibl_url = create_opt_str(fbb, sky.ibl.url.as_deref());
    let ibl = doc_wire::TwinIblSettings::create(
        fbb,
        &doc_wire::TwinIblSettingsArgs {
            source: enc_ibl(sky.ibl.source),
            url: ibl_url,
            reflection_intensity: sky.ibl.reflection_intensity,
            diffuse_intensity: sky.ibl.diffuse_intensity,
            rotation_deg: sky.ibl.rotation_deg,
        },
    );
    let cloud_type = create_opt_str(fbb, sky.clouds.cloud_type.as_deref());
    let ctrl_mode = create_opt_str(fbb, sky.clouds.control_mode.as_deref());
    let c_col = fbb.create_string(&sky.clouds.color);
    let c_scat = fbb.create_string(&sky.clouds.scatter_color);
    let cir_type = create_opt_str(fbb, sky.clouds.cirrus_type.as_deref());
    let density_map_url = create_opt_str(fbb, sky.clouds.density_map_url.as_deref());
    let clouds = doc_wire::TwinVolumetricCloudSettings::create(
        fbb,
        &doc_wire::TwinVolumetricCloudSettingsArgs {
            enabled: sky.clouds.enabled,
            quality: enc_cloud_q(sky.clouds.quality),
            primary_steps: sky.clouds.primary_steps,
            light_steps: sky.clouds.light_steps,
            cloud_type,
            control_mode: ctrl_mode,
            use_cloud_map: sky.clouds.use_cloud_map,
            density: sky.clouds.density,
            coverage: sky.clouds.coverage,
            repeat: sky.clouds.repeat,
            erosion_strength: sky.clouds.erosion_strength,
            erosion_repeat: sky.clouds.erosion_repeat,
            altitude_m: sky.clouds.altitude_m,
            thickness_m: sky.clouds.thickness_m,
            color: Some(c_col),
            scatter_color: Some(c_scat),
            cirrus_ratio: sky.clouds.cirrus_ratio,
            cirrus_type: cir_type,
            cirrus_density: sky.clouds.cirrus_density,
            independent_wind: sky.clouds.independent_wind,
            wind_speed_kmh: sky.clouds.wind_speed_kmh,
            wind_dir_deg: sky.clouds.wind_dir_deg,
            cast_shadows: sky.clouds.cast_shadows,
            density_map_url,
        },
    );
    let fog_col = fbb.create_string(&sky.fog.color);
    let fog_vol_col = fbb.create_string(&sky.fog.volumetric_color);
    let fog = doc_wire::TwinFogSettings::create(
        fbb,
        &doc_wire::TwinFogSettingsArgs {
            enabled: sky.fog.enabled,
            density: sky.fog.density,
            height_falloff: sky.fog.height_falloff,
            height_offset: sky.fog.height_offset,
            max_opacity: sky.fog.max_opacity,
            start_distance: sky.fog.start_distance,
            end_distance: sky.fog.end_distance,
            max_view_altitude_m: sky.fog.max_view_altitude_m,
            color: Some(fog_col),
            affect_by_atmosphere: sky.fog.affect_by_atmosphere,
            affect_by_sun: sky.fog.affect_by_sun,
            sun_scatter_exponent: sky.fog.sun_scatter_exponent,
            sun_scatter_start: sky.fog.sun_scatter_start,
            secondary_density: sky.fog.secondary_density,
            secondary_falloff: sky.fog.secondary_falloff,
            secondary_offset: sky.fog.secondary_offset,
            volumetric_enabled: sky.fog.volumetric_enabled,
            volumetric_extinction_range: sky.fog.volumetric_extinction_range,
            volumetric_color: Some(fog_vol_col),
        },
    );
    let atm_gnd = fbb.create_string(&sky.atmosphere.ground_color);
    let atmosphere = doc_wire::TwinAtmosphereSettings::create(
        fbb,
        &doc_wire::TwinAtmosphereSettingsArgs {
            ground_color: Some(atm_gnd),
            aerial_perspective: sky.atmosphere.aerial_perspective,
            multi_scattering: sky.atmosphere.multi_scattering,
            rayleigh_exponent: sky.atmosphere.rayleigh_exponent,
            rayleigh_scale: sky.atmosphere.rayleigh_scale,
            mie_exponent: sky.atmosphere.mie_exponent,
            mie_scale: sky.atmosphere.mie_scale,
            anisotropy: sky.atmosphere.anisotropy,
            mie_absorption_scale: sky.atmosphere.mie_absorption_scale,
        },
    );
    let weather = doc_wire::TwinWeatherSettings::create(
        fbb,
        &doc_wire::TwinWeatherSettingsArgs {
            wind_speed: sky.weather.wind_speed,
            wind_dir_deg: sky.weather.wind_dir_deg,
            weather_type: enc_weather(sky.weather.weather_type),
            rain_intensity: sky.weather.rain_intensity,
            puddle_intensity: sky.weather.puddle_intensity,
            lightning_frequency: sky.weather.lightning_frequency,
            snow_intensity: sky.weather.snow_intensity,
            snow_accumulation: sky.weather.snow_accumulation,
        },
    );
    let b_pos = w_vec3(sky.birds.position);
    let b_pos_range = w_vec3(sky.birds.position_range);
    let birds = doc_wire::TwinBirdFlockSettings::create(
        fbb,
        &doc_wire::TwinBirdFlockSettingsArgs {
            enabled: sky.birds.enabled,
            position: Some(&b_pos),
            range: sky.birds.range,
            count: sky.birds.count,
            position_range: Some(&b_pos_range),
        },
    );
    let night_sky = doc_wire::TwinNightSkySettings::create(
        fbb,
        &doc_wire::TwinNightSkySettingsArgs {
            starry: sky.night_sky.starry,
            lunar_phase: sky.night_sky.lunar_phase,
            moon_scale: sky.night_sky.moon_scale,
        },
    );
    let sky_textures_cluster = create_str_vec(fbb, &sky.sky_textures_cluster);
    let hdri_url = create_opt_str(fbb, sky.hdri_url.as_deref());
    let sky_color = create_opt_str(fbb, sky.sky_color.as_deref());
    let sky_texture_type = create_opt_str(fbb, sky.sky_texture_type.as_deref());
    doc_wire::TwinSkySettings::create(
        fbb,
        &doc_wire::TwinSkySettingsArgs {
            sky_type: enc_sky_type(sky.sky_type),
            hdri_url,
            sky_color,
            sky_alpha: sky.sky_alpha,
            sky_texture_type,
            sky_map_intensity: sky.sky_map_intensity,
            lens_flare_intensity: sky.lens_flare_intensity,
            sun: Some(sun),
            ambient: Some(ambient),
            ibl: Some(ibl),
            clouds: Some(clouds),
            fog: Some(fog),
            atmosphere: Some(atmosphere),
            weather: Some(weather),
            birds: Some(birds),
            sky_textures_cluster,
            night_sky: Some(night_sky),
            allow_pick: sky.allow_pick,
            pick_distance: sky.pick_distance,
        },
    )
}

fn decode_sky_settings(w: doc_wire::TwinSkySettings<'_>) -> TwinSkySettings {
    let def = TwinSkySettings::default();
    let sun = w
        .sun()
        .map_or_else(TwinSunSettings::default, |s| TwinSunSettings {
            intensity: s.intensity(),
            color: str_or(s.color(), "#ffffff"),
            azimuth_deg: s.azimuth_deg(),
            affect_sky: s.affect_sky(),
            atmosphere_tint: s.atmosphere_tint(),
            shadows_enabled: s.shadows_enabled(),
            shadow_type: dec_shadow_kind(s.shadow_type()),
            cascades: s.cascades(),
            shadow_resolution: s.shadow_resolution(),
            shadow_strength: s.shadow_strength(),
            shadow_bias: s.shadow_bias(),
            spatial_adaptive: s.spatial_adaptive(),
            spatial_size_m: s.spatial_size_m(),
            refresh_interval: s.refresh_interval(),
            cull_outside_frustum: s.cull_outside_frustum(),
            max_building_height: s.max_building_height(),
            god_rays: s.god_rays().map_or_else(TwinGodRaysSettings::default, |g| {
                TwinGodRaysSettings {
                    enabled: g.enabled(),
                    intensity: g.intensity(),
                    max_brightness: g.max_brightness(),
                    color: str_or(g.color(), "#fff5dd"),
                }
            }),
            contact_shadows: s.contact_shadows().map_or_else(
                TwinContactShadowsSettings::default,
                |c| TwinContactShadowsSettings {
                    enabled: c.enabled(),
                    intensity: c.intensity(),
                    step_count: c.step_count(),
                    ray_length: c.ray_length(),
                },
            ),
            shadow_bias2: s.shadow_bias2(),
            shadow_normal_bias: s.shadow_normal_bias(),
            shadow_normal_bias2: s.shadow_normal_bias2(),
            shadow_range_mode: dec_shadow_range_mode(s.shadow_range_mode()),
            auto_calc_shadow_z_bounds: s.auto_calc_shadow_z_bounds(),
            shadow_area_center: r_vec3(s.shadow_area_center(), [0.0, 0.0, 0.0]),
            shadow_area_size: s.shadow_area_size().map(|v| [v.x(), v.y(), v.z()]),
            shadow_frustum_size: s.shadow_frustum_size(),
            shadow_lambda: s.shadow_lambda(),
            sun_shadow_fill_light_color: opt_non_empty(s.sun_shadow_fill_light_color()),
        });
    let ambient = w
        .ambient()
        .map_or_else(TwinAmbientLightSettings::default, |a| {
            TwinAmbientLightSettings {
                intensity: a.intensity(),
                top_color: str_or(a.top_color(), "#8ab4f8"),
                bottom_color: str_or(a.bottom_color(), "#222938"),
            }
        });
    let ibl = w
        .ibl()
        .map_or_else(TwinIblSettings::default, |i| TwinIblSettings {
            source: dec_ibl(i.source()),
            url: opt_non_empty(i.url()),
            reflection_intensity: i.reflection_intensity(),
            diffuse_intensity: i.diffuse_intensity(),
            rotation_deg: i.rotation_deg(),
        });
    let clouds = w
        .clouds()
        .map_or_else(TwinVolumetricCloudSettings::default, |c| {
            TwinVolumetricCloudSettings {
                enabled: c.enabled(),
                quality: dec_cloud_q(c.quality()),
                primary_steps: c.primary_steps(),
                light_steps: c.light_steps(),
                cloud_type: opt_non_empty(c.cloud_type()),
                control_mode: opt_non_empty(c.control_mode()),
                use_cloud_map: c.use_cloud_map(),
                density: c.density(),
                coverage: c.coverage(),
                repeat: c.repeat(),
                erosion_strength: c.erosion_strength(),
                erosion_repeat: c.erosion_repeat(),
                altitude_m: c.altitude_m(),
                thickness_m: c.thickness_m(),
                color: str_or(c.color(), "#ffffff"),
                scatter_color: str_or(c.scatter_color(), "#c8d8f0"),
                cirrus_ratio: c.cirrus_ratio(),
                cirrus_type: opt_non_empty(c.cirrus_type()),
                cirrus_density: c.cirrus_density(),
                independent_wind: c.independent_wind(),
                wind_speed_kmh: c.wind_speed_kmh(),
                wind_dir_deg: c.wind_dir_deg(),
                cast_shadows: c.cast_shadows(),
                density_map_url: opt_non_empty(c.density_map_url()),
            }
        });
    let fog = w
        .fog()
        .map_or_else(TwinFogSettings::default, |f| TwinFogSettings {
            enabled: f.enabled(),
            density: f.density(),
            height_falloff: f.height_falloff(),
            height_offset: f.height_offset(),
            max_opacity: f.max_opacity(),
            start_distance: f.start_distance(),
            end_distance: f.end_distance(),
            max_view_altitude_m: f.max_view_altitude_m(),
            color: str_or(f.color(), "#9db4cc"),
            affect_by_atmosphere: f.affect_by_atmosphere(),
            affect_by_sun: f.affect_by_sun(),
            sun_scatter_exponent: f.sun_scatter_exponent(),
            sun_scatter_start: f.sun_scatter_start(),
            secondary_density: f.secondary_density(),
            secondary_falloff: f.secondary_falloff(),
            secondary_offset: f.secondary_offset(),
            volumetric_enabled: f.volumetric_enabled(),
            volumetric_extinction_range: f.volumetric_extinction_range(),
            volumetric_color: str_or(f.volumetric_color(), "#b4cce0"),
        });
    let atmosphere = w
        .atmosphere()
        .map_or_else(TwinAtmosphereSettings::default, |a| {
            TwinAtmosphereSettings {
                ground_color: str_or(a.ground_color(), "#2a303a"),
                aerial_perspective: a.aerial_perspective(),
                multi_scattering: a.multi_scattering(),
                rayleigh_exponent: a.rayleigh_exponent(),
                rayleigh_scale: a.rayleigh_scale(),
                mie_exponent: a.mie_exponent(),
                mie_scale: a.mie_scale(),
                anisotropy: a.anisotropy(),
                mie_absorption_scale: a.mie_absorption_scale(),
            }
        });
    let weather = w
        .weather()
        .map_or_else(TwinWeatherSettings::default, |we| TwinWeatherSettings {
            wind_speed: we.wind_speed(),
            wind_dir_deg: we.wind_dir_deg(),
            weather_type: dec_weather(we.weather_type()),
            rain_intensity: we.rain_intensity(),
            puddle_intensity: we.puddle_intensity(),
            lightning_frequency: we.lightning_frequency(),
            snow_intensity: we.snow_intensity(),
            snow_accumulation: we.snow_accumulation(),
        });
    let birds = w
        .birds()
        .map_or_else(TwinBirdFlockSettings::default, |b| TwinBirdFlockSettings {
            enabled: b.enabled(),
            position: r_vec3(b.position(), [0.0, 40.0, 0.0]),
            range: b.range(),
            count: b.count(),
            position_range: r_vec3(b.position_range(), [500.0, 50.0, 500.0]),
        });
    let night_sky = w
        .night_sky()
        .map_or_else(TwinNightSkySettings::default, |n| TwinNightSkySettings {
            starry: n.starry(),
            lunar_phase: n.lunar_phase(),
            moon_scale: n.moon_scale(),
        });
    TwinSkySettings {
        sky_type: dec_sky_type(w.sky_type()),
        hdri_url: opt_non_empty(w.hdri_url()),
        sky_color: opt_non_empty(w.sky_color()).or(def.sky_color),
        sky_alpha: w.sky_alpha(),
        sky_texture_type: opt_non_empty(w.sky_texture_type()),
        sky_map_intensity: w.sky_map_intensity(),
        lens_flare_intensity: w.lens_flare_intensity(),
        sun,
        ambient,
        ibl,
        clouds,
        fog,
        atmosphere,
        weather,
        birds,
        sky_textures_cluster: read_str_vec(w.sky_textures_cluster()),
        night_sky,
        allow_pick: w.allow_pick(),
        pick_distance: w.pick_distance(),
    }
}

fn encode_camera<'a>(
    fbb: &mut FlatBufferBuilder<'a>,
    c: &TwinCameraDef,
) -> WIPOffset<doc_wire::TwinCameraDef<'a>> {
    let id = fbb.create_string(&c.id);
    let name = fbb.create_string(&c.name);
    let avatar = create_opt_str(fbb, c.preset_avatar.as_deref());
    let p = w_vec3(c.pose.position);
    let t = w_vec3(c.pose.target);
    let pose = doc_wire::CameraPose::create(
        fbb,
        &doc_wire::CameraPoseArgs {
            position: Some(&p),
            target: Some(&t),
        },
    );
    let limits = doc_wire::TwinCameraLimits::create(
        fbb,
        &doc_wire::TwinCameraLimitsArgs {
            min_radius: c.limits.min_radius,
            max_radius: c.limits.max_radius,
            min_beta_deg: c.limits.min_beta_deg,
            max_beta_deg: c.limits.max_beta_deg,
            min_alpha_deg: c.limits.min_alpha_deg,
            max_alpha_deg: c.limits.max_alpha_deg,
        },
    );
    let inertia = doc_wire::TwinCameraInertia::create(
        fbb,
        &doc_wire::TwinCameraInertiaArgs {
            custom_controls: c.inertia.custom_controls,
            wheel_sensitivity: c.inertia.wheel_sensitivity,
            zoom_inertia: c.inertia.zoom_inertia,
            pan_sensitivity: c.inertia.pan_sensitivity,
            pan_inertia: c.inertia.pan_inertia,
            rotation_damping_x: c.inertia.rotation_damping_x,
            rotation_damping_y: c.inertia.rotation_damping_y,
        },
    );
    let auto_rotate = doc_wire::TwinAutoRotateSettings::create(
        fbb,
        &doc_wire::TwinAutoRotateSettingsArgs {
            enabled: c.auto_rotate.enabled,
            speed: c.auto_rotate.speed,
        },
    );
    let preset_offs: Vec<_> = c
        .presets
        .iter()
        .map(|pv| {
            let pid = fbb.create_string(&pv.id);
            let pname = fbb.create_string(&pv.name);
            let pp = w_vec3(pv.position);
            let pt = w_vec3(pv.target);
            let rot = pv.rotation_deg.map(w_vec3);
            doc_wire::TwinCameraPresetView::create(
                fbb,
                &doc_wire::TwinCameraPresetViewArgs {
                    id: Some(pid),
                    name: Some(pname),
                    position: Some(&pp),
                    target: Some(&pt),
                    duration_sec: pv.duration_sec,
                    fov: pv.fov.unwrap_or(0.0),
                    has_fov: pv.fov.is_some(),
                    rotation: rot.as_ref(),
                    has_rotation: pv.rotation_deg.is_some(),
                },
            )
        })
        .collect();
    let presets = fbb.create_vector(&preset_offs);
    let init_preset = create_opt_str(fbb, c.initial_preset_id.as_deref());
    let walk_path = write_vec3_list(fbb, &c.walk_path);
    let collision = c.collision.as_ref().map(|col| {
        let sz = w_vec3(col.size);
        doc_wire::TwinCameraCollision::create(
            fbb,
            &doc_wire::TwinCameraCollisionArgs {
                enabled: col.enabled,
                size: Some(&sz),
                gravity: col.gravity,
                jump: col.jump,
                lock_pointer: col.lock_pointer,
            },
        )
    });
    let follow_id = create_opt_str(fbb, c.follow_target_id.as_deref());
    let prerender = create_opt_str(fbb, c.light3d_prerender_url.as_deref());
    let follow_distance_limits = c.follow_distance_limits.map(w_vec2);
    let follow_height_offset_limits = c.follow_height_offset_limits.map(w_vec2);
    let follow_rotation_limits = c.follow_rotation_limits.map(w_vec2);
    let z_distance = w_vec2(c.z_distance);
    let screen_offset = w_vec2(c.screen_offset);
    let perspective_vector = if c.perspective_vector.is_empty() {
        None
    } else {
        Some(fbb.create_vector(&c.perspective_vector))
    };
    let fast3d_snap_offs: Vec<_> = c
        .fast3d_snapshots
        .iter()
        .map(|s| {
            let sname = fbb.create_string(&s.name);
            let simages = create_str_vec(fbb, &s.images);
            let sview = create_opt_str(fbb, s.viewpoint.as_deref());
            doc_wire::TwinFast3dSnapshot::create(
                fbb,
                &doc_wire::TwinFast3dSnapshotArgs {
                    name: Some(sname),
                    images: simages,
                    viewpoint: sview,
                },
            )
        })
        .collect();
    let fast3d_snapshots =
        (!fast3d_snap_offs.is_empty()).then(|| fbb.create_vector(&fast3d_snap_offs));
    let rotation_deg = w_vec3(c.rotation_deg);
    let check_camera = create_opt_str(fbb, c.check_camera.as_deref());
    doc_wire::TwinCameraDef::create(
        fbb,
        &doc_wire::TwinCameraDefArgs {
            id: Some(id),
            name: Some(name),
            kind: enc_cam_kind(c.kind),
            preset_avatar: avatar,
            pose: Some(pose),
            ortho: c.ortho,
            has_ortho_width: c.ortho_width.is_some(),
            ortho_width: c.ortho_width.unwrap_or(0.0),
            fov: c.fov,
            near: c.near,
            far: c.far,
            limits: Some(limits),
            inertia: Some(inertia),
            auto_rotate: Some(auto_rotate),
            presets: Some(presets),
            initial_preset_id: init_preset,
            walk_path,
            collision,
            speed: c.speed,
            follow_target_id: follow_id,
            light3d_prerender_url: prerender,
            spatial_detection: c.spatial_detection,
            follow_distance: c.follow_distance,
            follow_distance_limits: follow_distance_limits.as_ref(),
            follow_height_offset: c.follow_height_offset,
            follow_height_offset_limits: follow_height_offset_limits.as_ref(),
            follow_rotation_deg: c.follow_rotation_deg,
            follow_rotation_limits: follow_rotation_limits.as_ref(),
            view_size: c.view_size,
            z_distance: Some(&z_distance),
            screen_offset: Some(&screen_offset),
            preheat_on_init: c.preheat_on_init,
            earth_perspective: c.earth_perspective,
            perspective_vector,
            fast3d_index: c.fast3d_index.unwrap_or(-1),
            fast3d_snapshots,
            wheel_fov: c.wheel_fov,
            limit_up_move: c.limit_up_move,
            arrow_key_control: c.arrow_key_control,
            angular_speed: c.angular_speed,
            panning_speed: c.panning_speed,
            wheel_precision: c.wheel_precision,
            rotation_deg: Some(&rotation_deg),
            camera_distance_check: c.camera_distance_check,
            check_camera,
        },
    )
}

fn decode_camera(w: doc_wire::TwinCameraDef<'_>) -> TwinCameraDef {
    let pose = w.pose().map_or_else(CameraPose::default, |p| CameraPose {
        position: [p.position().x(), p.position().y(), p.position().z()],
        target: [p.target().x(), p.target().y(), p.target().z()],
    });
    let limits = w
        .limits()
        .map_or_else(TwinCameraLimits::default, |l| TwinCameraLimits {
            min_radius: l.min_radius(),
            max_radius: l.max_radius(),
            min_beta_deg: l.min_beta_deg(),
            max_beta_deg: l.max_beta_deg(),
            min_alpha_deg: l.min_alpha_deg(),
            max_alpha_deg: l.max_alpha_deg(),
        });
    let inertia = w
        .inertia()
        .map_or_else(TwinCameraInertia::default, |i| TwinCameraInertia {
            custom_controls: i.custom_controls(),
            wheel_sensitivity: i.wheel_sensitivity(),
            zoom_inertia: i.zoom_inertia(),
            pan_sensitivity: i.pan_sensitivity(),
            pan_inertia: i.pan_inertia(),
            rotation_damping_x: i.rotation_damping_x(),
            rotation_damping_y: i.rotation_damping_y(),
        });
    let auto_rotate = w
        .auto_rotate()
        .map_or_else(TwinAutoRotateSettings::default, |a| {
            TwinAutoRotateSettings {
                enabled: a.enabled(),
                speed: a.speed(),
            }
        });
    let presets = w
        .presets()
        .map(|ps| {
            ps.iter()
                .map(|pv| TwinCameraPresetView {
                    id: pv.id().unwrap_or_default().to_owned(),
                    name: pv.name().unwrap_or_default().to_owned(),
                    position: r_vec3(pv.position(), [11.0, 8.5, 13.0]),
                    target: r_vec3(pv.target(), [0.0, 0.7, 0.0]),
                    duration_sec: pv.duration_sec(),
                    fov: pv.has_fov().then(|| pv.fov()),
                    rotation_deg: pv
                        .has_rotation()
                        .then(|| r_vec3(pv.rotation(), [0.0, 0.0, 0.0])),
                })
                .collect()
        })
        .unwrap_or_default();
    let collision = w.collision().map(|col| TwinCameraCollision {
        enabled: col.enabled(),
        size: r_vec3(col.size(), [0.8, 1.8, 0.8]),
        gravity: col.gravity(),
        jump: col.jump(),
        lock_pointer: col.lock_pointer(),
    });
    let fast3d_snapshots = w
        .fast3d_snapshots()
        .map(|snaps| {
            snaps
                .iter()
                .map(|s| TwinFast3dSnapshot {
                    name: s.name().unwrap_or_default().to_owned(),
                    images: read_str_vec(s.images()),
                    viewpoint: opt_non_empty(s.viewpoint()),
                })
                .collect()
        })
        .unwrap_or_default();
    let fast3d_idx = w.fast3d_index();
    TwinCameraDef {
        id: w.id().to_owned(),
        name: w.name().unwrap_or_default().to_owned(),
        kind: dec_cam_kind(w.kind()),
        preset_avatar: opt_non_empty(w.preset_avatar()),
        pose,
        ortho: w.ortho(),
        ortho_width: w.has_ortho_width().then(|| w.ortho_width()),
        fov: w.fov(),
        near: w.near(),
        far: w.far(),
        limits,
        inertia,
        auto_rotate,
        presets,
        initial_preset_id: opt_non_empty(w.initial_preset_id()),
        walk_path: read_vec3_list(w.walk_path()),
        collision,
        speed: w.speed(),
        follow_target_id: opt_non_empty(w.follow_target_id()),
        light3d_prerender_url: opt_non_empty(w.light3d_prerender_url()),
        spatial_detection: w.spatial_detection(),
        follow_distance: w.follow_distance(),
        follow_distance_limits: w.follow_distance_limits().map(|v| [v.x(), v.y()]),
        follow_height_offset: w.follow_height_offset(),
        follow_height_offset_limits: w.follow_height_offset_limits().map(|v| [v.x(), v.y()]),
        follow_rotation_deg: w.follow_rotation_deg(),
        follow_rotation_limits: w.follow_rotation_limits().map(|v| [v.x(), v.y()]),
        view_size: w.view_size(),
        z_distance: r_vec2(w.z_distance(), [1.0, 10_000.0]),
        screen_offset: r_vec2(w.screen_offset(), [0.0, 0.0]),
        preheat_on_init: w.preheat_on_init(),
        earth_perspective: w.earth_perspective(),
        perspective_vector: w
            .perspective_vector()
            .map(|v| v.iter().collect())
            .unwrap_or_default(),
        fast3d_index: (fast3d_idx >= 0).then_some(fast3d_idx),
        fast3d_snapshots,
        wheel_fov: w.wheel_fov(),
        limit_up_move: w.limit_up_move(),
        arrow_key_control: w.arrow_key_control(),
        angular_speed: w.angular_speed(),
        panning_speed: w.panning_speed(),
        wheel_precision: w.wheel_precision(),
        rotation_deg: r_vec3(w.rotation_deg(), [0.0, 0.0, 0.0]),
        camera_distance_check: w.camera_distance_check(),
        check_camera: opt_non_empty(w.check_camera()),
    }
}

fn encode_material<'a>(
    fbb: &mut FlatBufferBuilder<'a>,
    m: &TwinMaterialDef,
) -> WIPOffset<doc_wire::TwinMaterialDef<'a>> {
    let id = fbb.create_string(&m.id);
    let name = fbb.create_string(&m.name);
    let pbr = m.pbr.as_ref().map(|p| {
        let albedo_color = fbb.create_string(&p.albedo_color);
        let albedo_texture_url = create_opt_str(fbb, p.albedo_texture_url.as_deref());
        let uv_s = w_vec2(p.albedo_uv_scale);
        let uv_o = w_vec2(p.albedo_uv_offset);
        let rm_url = create_opt_str(fbb, p.roughness_metallic_texture_url.as_deref());
        let norm_url = create_opt_str(fbb, p.normal_texture_url.as_deref());
        let em_col = fbb.create_string(&p.emissive_color);
        let em_url = create_opt_str(fbb, p.emissive_texture_url.as_deref());
        let lm_url = create_opt_str(fbb, p.lightmap_texture_url.as_deref());
        let al_url = create_opt_str(fbb, p.alpha_texture_url.as_deref());
        let ref_col = fbb.create_string(&p.reflectivity_color);
        let ao_url = create_opt_str(fbb, p.ao_texture_url.as_deref());
        let sss_col = create_opt_str(fbb, p.sss_color.as_deref());
        doc_wire::TwinPbrMaterialConfig::create(
            fbb,
            &doc_wire::TwinPbrMaterialConfigArgs {
                lit: p.lit,
                ior: p.ior,
                unlit: p.unlit,
                disable_lighting: p.disable_lighting,
                backface_culling: p.backface_culling,
                two_sided_lighting: p.two_sided_lighting,
                receive_video_fusion: p.receive_video_fusion,
                receive_snow: p.receive_snow,
                receive_water: p.receive_water,
                receive_ao_region: p.receive_ao_region,
                albedo_color: Some(albedo_color),
                albedo_texture_url,
                albedo_uv_scale: Some(&uv_s),
                albedo_uv_offset: Some(&uv_o),
                albedo_uv_set: p.albedo_uv_set,
                albedo_strength: p.albedo_strength,
                albedo_alpha_channel: p.albedo_alpha_channel,
                roughness: p.roughness,
                metallic: p.metallic,
                roughness_metallic_texture_url: rm_url,
                roughness_metallic_uv_set: p.roughness_metallic_uv_set,
                normal_texture_url: norm_url,
                normal_uv_set: p.normal_uv_set,
                normal_strength: p.normal_strength,
                normal_space: enc_normal_space(p.normal_space),
                emissive_color: Some(em_col),
                emissive_night_only: p.emissive_night_only,
                emissive_texture_url: em_url,
                emissive_intensity: p.emissive_intensity,
                lightmap_texture_url: lm_url,
                lightmap_night_only: p.lightmap_night_only,
                alpha: p.alpha,
                transparency_mode: enc_transparency(p.transparency_mode),
                alpha_mode: enc_alpha_blend(p.alpha_mode),
                alpha_texture_url: al_url,
                ssr_enabled: p.ssr_enabled,
                reflectivity_color: Some(ref_col),
                f0_coeff: p.f0_coeff,
                ao_texture_url: ao_url,
                sss_color: sss_col,
                depth_offset: p.depth_offset,
                depth_write: p.depth_write,
                alpha_cutoff: p.alpha_cutoff,
            },
        )
    });
    let water = m.water.as_ref().map(|w| {
        let fd = w_vec2(w.flow_dir);
        let fmap = create_opt_str(fbb, w.flow_map_url.as_deref());
        let fuv_s = w_vec2(w.flow_uv_scale);
        let fuv_o = w_vec2(w.flow_uv_offset);
        let ref_c = fbb.create_string(&w.refraction_color);
        let scat_c = fbb.create_string(&w.scatter_color);
        let ws_vec = w_vec3(w.wave_strength);
        let waveshape_type = match w.waveshape_type {
            TwinWaterWaveshape::Gerstner => doc_wire::TwinWaterWaveshape::Gerstner,
            TwinWaterWaveshape::Fft => doc_wire::TwinWaterWaveshape::Fft,
            TwinWaterWaveshape::NormalMap => doc_wire::TwinWaterWaveshape::NormalMap,
        };
        let water_type = match w.water_type {
            TwinWaterSurfaceType::Ocean => doc_wire::TwinWaterSurfaceType::Ocean,
            TwinWaterSurfaceType::River => doc_wire::TwinWaterSurfaceType::River,
            TwinWaterSurfaceType::Stream => doc_wire::TwinWaterSurfaceType::Stream,
            TwinWaterSurfaceType::Pool => doc_wire::TwinWaterSurfaceType::Pool,
        };
        doc_wire::TwinWaterMaterialConfig::create(
            fbb,
            &doc_wire::TwinWaterMaterialConfigArgs {
                wireframe: w.wireframe,
                foam_width: w.foam_width,
                anim_speed: w.anim_speed,
                flow_dir: Some(&fd),
                use_flow_map: w.use_flow_map,
                flow_map_url: fmap,
                flow_uv_scale: Some(&fuv_s),
                flow_uv_offset: Some(&fuv_o),
                main_dir_ratio: w.main_dir_ratio,
                adaptive_bloom: w.adaptive_bloom,
                depth_alpha_factor: w.depth_alpha_factor,
                refraction_color: Some(ref_c),
                scatter_color: Some(scat_c),
                max_transparent_depth: w.max_transparent_depth,
                waveshape_type,
                water_type,
                use_vertex_displacement: w.use_vertex_displacement,
                crest_foam_strength: w.crest_foam_strength,
                bankside_foam_strength: w.bankside_foam_strength,
                wave_strength: Some(&ws_vec),
                foam_enabled: w.foam_enabled,
            },
        )
    });
    let ao_region = m.ao_region.as_ref().map(|a| {
        let c = w_vec3(a.center);
        let s = w_vec3(a.size);
        doc_wire::TwinAoRegionConfig::create(
            fbb,
            &doc_wire::TwinAoRegionConfigArgs {
                center: Some(&c),
                size: Some(&s),
                intensity: a.intensity,
                radius: a.radius,
            },
        )
    });
    let extra_props = encode_extra_props(fbb, &m.extra_props);
    doc_wire::TwinMaterialDef::create(
        fbb,
        &doc_wire::TwinMaterialDefArgs {
            id: Some(id),
            name: Some(name),
            kind: enc_mat_kind(m.kind),
            pbr,
            water,
            ao_region,
            extra_props,
        },
    )
}

fn decode_material(w: doc_wire::TwinMaterialDef<'_>) -> Result<TwinMaterialDef, ProtocolError> {
    Ok(TwinMaterialDef {
        id: w.id().to_owned(),
        name: w.name().unwrap_or_default().to_owned(),
        kind: dec_mat_kind(w.kind()),
        pbr: w.pbr().map(|p| TwinPbrMaterialConfig {
            lit: p.lit(),
            ior: p.ior(),
            unlit: p.unlit(),
            disable_lighting: p.disable_lighting(),
            backface_culling: p.backface_culling(),
            two_sided_lighting: p.two_sided_lighting(),
            receive_video_fusion: p.receive_video_fusion(),
            receive_snow: p.receive_snow(),
            receive_water: p.receive_water(),
            receive_ao_region: p.receive_ao_region(),
            albedo_color: str_or(p.albedo_color(), "#ffffff"),
            albedo_texture_url: opt_non_empty(p.albedo_texture_url()),
            albedo_uv_scale: r_vec2(p.albedo_uv_scale(), [1.0, 1.0]),
            albedo_uv_offset: r_vec2(p.albedo_uv_offset(), [0.0, 0.0]),
            albedo_uv_set: p.albedo_uv_set(),
            albedo_strength: p.albedo_strength(),
            albedo_alpha_channel: p.albedo_alpha_channel(),
            roughness: p.roughness(),
            metallic: p.metallic(),
            roughness_metallic_texture_url: opt_non_empty(p.roughness_metallic_texture_url()),
            roughness_metallic_uv_set: p.roughness_metallic_uv_set(),
            normal_texture_url: opt_non_empty(p.normal_texture_url()),
            normal_uv_set: p.normal_uv_set(),
            normal_strength: p.normal_strength(),
            normal_space: dec_normal_space(p.normal_space()),
            emissive_color: str_or(p.emissive_color(), "#000000"),
            emissive_night_only: p.emissive_night_only(),
            emissive_texture_url: opt_non_empty(p.emissive_texture_url()),
            emissive_intensity: p.emissive_intensity(),
            lightmap_texture_url: opt_non_empty(p.lightmap_texture_url()),
            lightmap_night_only: p.lightmap_night_only(),
            alpha: p.alpha(),
            transparency_mode: dec_transparency(p.transparency_mode()),
            alpha_mode: dec_alpha_blend(p.alpha_mode()),
            alpha_texture_url: opt_non_empty(p.alpha_texture_url()),
            ssr_enabled: p.ssr_enabled(),
            reflectivity_color: str_or(p.reflectivity_color(), "#ffffff"),
            f0_coeff: p.f0_coeff(),
            ao_texture_url: opt_non_empty(p.ao_texture_url()),
            sss_color: opt_non_empty(p.sss_color()),
            depth_offset: p.depth_offset(),
            depth_write: p.depth_write(),
            alpha_cutoff: p.alpha_cutoff(),
        }),
        water: w.water().map(|wt| TwinWaterMaterialConfig {
            wireframe: wt.wireframe(),
            foam_width: wt.foam_width(),
            anim_speed: wt.anim_speed(),
            flow_dir: r_vec2(wt.flow_dir(), [1.0, 0.0]),
            use_flow_map: wt.use_flow_map(),
            flow_map_url: opt_non_empty(wt.flow_map_url()),
            flow_uv_scale: r_vec2(wt.flow_uv_scale(), [1.0, 1.0]),
            flow_uv_offset: r_vec2(wt.flow_uv_offset(), [0.0, 0.0]),
            main_dir_ratio: wt.main_dir_ratio(),
            adaptive_bloom: wt.adaptive_bloom(),
            depth_alpha_factor: wt.depth_alpha_factor(),
            refraction_color: str_or(wt.refraction_color(), "#1b6b84"),
            scatter_color: str_or(wt.scatter_color(), "#0e4d64"),
            max_transparent_depth: wt.max_transparent_depth(),
            waveshape_type: match wt.waveshape_type() {
                doc_wire::TwinWaterWaveshape::Fft => TwinWaterWaveshape::Fft,
                doc_wire::TwinWaterWaveshape::NormalMap => TwinWaterWaveshape::NormalMap,
                _ => TwinWaterWaveshape::Gerstner,
            },
            water_type: match wt.water_type() {
                doc_wire::TwinWaterSurfaceType::River => TwinWaterSurfaceType::River,
                doc_wire::TwinWaterSurfaceType::Stream => TwinWaterSurfaceType::Stream,
                doc_wire::TwinWaterSurfaceType::Pool => TwinWaterSurfaceType::Pool,
                _ => TwinWaterSurfaceType::Ocean,
            },
            use_vertex_displacement: wt.use_vertex_displacement(),
            crest_foam_strength: wt.crest_foam_strength(),
            bankside_foam_strength: wt.bankside_foam_strength(),
            wave_strength: r_vec3(wt.wave_strength(), [1.0, 1.0, 1.0]),
            foam_enabled: wt.foam_enabled(),
        }),
        ao_region: w.ao_region().map(|a| TwinAoRegionConfig {
            center: r_vec3(a.center(), [0.0, 0.0, 0.0]),
            size: r_vec3(a.size(), [100.0, 100.0, 100.0]),
            intensity: a.intensity(),
            radius: a.radius(),
        }),
        extra_props: decode_extra_props(w.extra_props())?,
    })
}

// ---------- Extra Props ----------

fn encode_extra_props<'a>(
    fbb: &mut FlatBufferBuilder<'a>,
    props: &BTreeMap<String, TwinPropValue>,
) -> Option<WIPOffset<Vector<'a, ForwardsUOffset<doc_wire::TwinPropEntry<'a>>>>> {
    if props.is_empty() {
        return None;
    }
    let mut entries = Vec::with_capacity(props.len());
    for (key, value) in props {
        let key_off = fbb.create_string(key);
        let (val_type, val_off) = match value {
            TwinPropValue::Bool(v) => (
                doc_wire::TwinPropValue::TwinPropBool,
                doc_wire::TwinPropBool::create(fbb, &doc_wire::TwinPropBoolArgs { val: *v })
                    .as_union_value(),
            ),
            TwinPropValue::Int(v) => (
                doc_wire::TwinPropValue::TwinPropInt,
                doc_wire::TwinPropInt::create(fbb, &doc_wire::TwinPropIntArgs { val: *v })
                    .as_union_value(),
            ),
            TwinPropValue::Float(v) => (
                doc_wire::TwinPropValue::TwinPropFloat,
                doc_wire::TwinPropFloat::create(fbb, &doc_wire::TwinPropFloatArgs { val: *v })
                    .as_union_value(),
            ),
            TwinPropValue::Str(s) => {
                let s_off = fbb.create_string(s);
                (
                    doc_wire::TwinPropValue::TwinPropStr,
                    doc_wire::TwinPropStr::create(
                        fbb,
                        &doc_wire::TwinPropStrArgs { val: Some(s_off) },
                    )
                    .as_union_value(),
                )
            }
            TwinPropValue::Vec3(v) => {
                let vec = w_vec3(*v);
                (
                    doc_wire::TwinPropValue::TwinPropVec3,
                    doc_wire::TwinPropVec3::create(
                        fbb,
                        &doc_wire::TwinPropVec3Args { val: Some(&vec) },
                    )
                    .as_union_value(),
                )
            }
            TwinPropValue::StrList(items) => {
                let offs: Vec<_> = items.iter().map(|s| fbb.create_string(s)).collect();
                let vec = fbb.create_vector(&offs);
                (
                    doc_wire::TwinPropValue::TwinPropStrList,
                    doc_wire::TwinPropStrList::create(
                        fbb,
                        &doc_wire::TwinPropStrListArgs { items: Some(vec) },
                    )
                    .as_union_value(),
                )
            }
            TwinPropValue::FloatList(items) => {
                let vec = fbb.create_vector(items);
                (
                    doc_wire::TwinPropValue::TwinPropFloatList,
                    doc_wire::TwinPropFloatList::create(
                        fbb,
                        &doc_wire::TwinPropFloatListArgs { items: Some(vec) },
                    )
                    .as_union_value(),
                )
            }
        };
        entries.push(doc_wire::TwinPropEntry::create(
            fbb,
            &doc_wire::TwinPropEntryArgs {
                key: Some(key_off),
                val_type,
                val: Some(val_off),
            },
        ));
    }
    Some(fbb.create_vector(&entries))
}

fn decode_extra_props(
    raw: Option<Vector<'_, ForwardsUOffset<doc_wire::TwinPropEntry<'_>>>>,
) -> Result<BTreeMap<String, TwinPropValue>, ProtocolError> {
    let mut map = BTreeMap::new();
    let Some(entries) = raw else {
        return Ok(map);
    };
    for entry in entries.iter() {
        let Some(table) = entry.val() else {
            continue;
        };
        let decoded = match entry.val_type() {
            doc_wire::TwinPropValue::NONE => continue,
            doc_wire::TwinPropValue::TwinPropBool => {
                // SAFETY: FlatBuffers verifier checked union tag against table.
                let v = unsafe { doc_wire::TwinPropBool::init_from_table(table) };
                TwinPropValue::Bool(v.val())
            }
            doc_wire::TwinPropValue::TwinPropInt => {
                // SAFETY: FlatBuffers verifier checked union tag against table.
                let v = unsafe { doc_wire::TwinPropInt::init_from_table(table) };
                TwinPropValue::Int(v.val())
            }
            doc_wire::TwinPropValue::TwinPropFloat => {
                // SAFETY: FlatBuffers verifier checked union tag against table.
                let v = unsafe { doc_wire::TwinPropFloat::init_from_table(table) };
                TwinPropValue::Float(v.val())
            }
            doc_wire::TwinPropValue::TwinPropStr => {
                // SAFETY: FlatBuffers verifier checked union tag against table.
                let v = unsafe { doc_wire::TwinPropStr::init_from_table(table) };
                TwinPropValue::Str(v.val().unwrap_or_default().to_owned())
            }
            doc_wire::TwinPropValue::TwinPropVec3 => {
                // SAFETY: FlatBuffers verifier checked union tag against table.
                let v = unsafe { doc_wire::TwinPropVec3::init_from_table(table) };
                TwinPropValue::Vec3(r_vec3(v.val(), [0.0, 0.0, 0.0]))
            }
            doc_wire::TwinPropValue::TwinPropStrList => {
                // SAFETY: FlatBuffers verifier checked union tag against table.
                let v = unsafe { doc_wire::TwinPropStrList::init_from_table(table) };
                TwinPropValue::StrList(read_str_vec(v.items()))
            }
            doc_wire::TwinPropValue::TwinPropFloatList => {
                // SAFETY: FlatBuffers verifier checked union tag against table.
                let v = unsafe { doc_wire::TwinPropFloatList::init_from_table(table) };
                TwinPropValue::FloatList(
                    v.items().map(|xs| xs.iter().collect()).unwrap_or_default(),
                )
            }
            _ => {
                return Err(ProtocolError::Validation(
                    "unrecognized TwinPropValue union variant".into(),
                ));
            }
        };
        map.insert(entry.key().to_owned(), decoded);
    }
    Ok(map)
}

// ---------- 30-variant TwinNodePayload codec ----------

fn encode_flatten_zones<'a>(
    fbb: &mut FlatBufferBuilder<'a>,
    zones: &[TwinTerrainFlattenZone],
) -> Option<WIPOffset<Vector<'a, ForwardsUOffset<doc_wire::TwinTerrainFlattenZone<'a>>>>> {
    if zones.is_empty() {
        return None;
    }
    let offs: Vec<_> = zones
        .iter()
        .map(|z| {
            let id = fbb.create_string(&z.id);
            let name = fbb.create_string(&z.name);
            let polygon = write_vec3d_list(fbb, &z.polygon);
            doc_wire::TwinTerrainFlattenZone::create(
                fbb,
                &doc_wire::TwinTerrainFlattenZoneArgs {
                    id: Some(id),
                    name: Some(name),
                    polygon,
                    height_offset: z.height_offset,
                },
            )
        })
        .collect();
    Some(fbb.create_vector(&offs))
}

fn decode_flatten_zones(
    raw: Option<Vector<'_, ForwardsUOffset<doc_wire::TwinTerrainFlattenZone<'_>>>>,
) -> Vec<TwinTerrainFlattenZone> {
    raw.map(|zs| {
        zs.iter()
            .map(|z| TwinTerrainFlattenZone {
                id: z.id().unwrap_or_default().to_owned(),
                name: z.name().unwrap_or_default().to_owned(),
                polygon: read_vec3d_list(z.polygon()),
                height_offset: z.height_offset(),
            })
            .collect()
    })
    .unwrap_or_default()
}

fn encode_node_payload<'a>(
    fbb: &mut FlatBufferBuilder<'a>,
    payload: &TwinNodePayload,
) -> (
    doc_wire::TwinNodePayload,
    WIPOffset<flatbuffers::UnionWIPOffset>,
) {
    match payload {
        TwinNodePayload::TransformGroup {
            kit_piece_type,
            collapsed,
        } => {
            let kt = create_opt_str(fbb, kit_piece_type.as_deref());
            let off = doc_wire::NodeTransformGroupPayload::create(
                fbb,
                &doc_wire::NodeTransformGroupPayloadArgs {
                    kit_piece_type: kt,
                    collapsed: *collapsed,
                },
            );
            (
                doc_wire::TwinNodePayload::NodeTransformGroupPayload,
                off.as_union_value(),
            )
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
            let mu = fbb.create_string(model_url);
            let cn = w_vec3(*clipping_normal);
            let clips = create_str_vec(fbb, animation_clips);
            let ac = create_opt_str(fbb, active_clip.as_deref());
            let off = doc_wire::NodeGltfModelPayload::create(
                fbb,
                &doc_wire::NodeGltfModelPayloadArgs {
                    model_url: Some(mu),
                    show_sub_elements: *show_sub_elements,
                    clipping_enabled: *clipping_enabled,
                    clipping_normal: Some(&cn),
                    clipping_distance: *clipping_distance,
                    animation_clips: clips,
                    active_clip: ac,
                },
            );
            (
                doc_wire::TwinNodePayload::NodeGltfModelPayload,
                off.as_union_value(),
            )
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
            let shape_w = match shape {
                TwinPrimitiveShape::Box => doc_wire::TwinPrimitiveShape::Box,
                TwinPrimitiveShape::Sphere => doc_wire::TwinPrimitiveShape::Sphere,
                TwinPrimitiveShape::Plane => doc_wire::TwinPrimitiveShape::Plane,
                TwinPrimitiveShape::Cylinder => doc_wire::TwinPrimitiveShape::Cylinder,
                TwinPrimitiveShape::Cone => doc_wire::TwinPrimitiveShape::Cone,
                TwinPrimitiveShape::PolygonPlane => doc_wire::TwinPrimitiveShape::PolygonPlane,
                TwinPrimitiveShape::CurvedPatch => doc_wire::TwinPrimitiveShape::CurvedPatch,
            };
            let pts: Vec<_> = polygon_points.iter().copied().map(w_vec2).collect();
            let pts_vec = (!pts.is_empty()).then(|| fbb.create_vector(&pts));
            let clip_id = create_opt_str(fbb, clipping_target_id.as_deref());
            let off = doc_wire::NodePrimitivePayload::create(
                fbb,
                &doc_wire::NodePrimitivePayloadArgs {
                    shape: shape_w,
                    radius: *radius,
                    hemisphere_ratio: *hemisphere_ratio,
                    width: *width,
                    height: *height,
                    depth: *depth,
                    subdivisions: *subdivisions,
                    polygon_points: pts_vec,
                    use_independent_origin: *use_independent_origin,
                    follow_path_rotation: *follow_path_rotation,
                    receive_decals: *receive_decals,
                    face_camera: enc_face_camera(*face_camera),
                    skip_shallow_water: *skip_shallow_water,
                    use_vertex_colors: *use_vertex_colors,
                    alpha_index: *alpha_index,
                    reflection_thickness: *reflection_thickness,
                    vr_ground: *vr_ground,
                    heat_distortion: *heat_distortion,
                    is_room: *is_room,
                    clipping_target_id: clip_id,
                },
            );
            (
                doc_wire::TwinNodePayload::NodePrimitivePayload,
                off.as_union_value(),
            )
        }
        TwinNodePayload::InstancedMesh {
            source_model_url,
            instances,
            lod_distance,
        } => {
            let su = fbb.create_string(source_model_url);
            let insts: Vec<_> = instances
                .iter()
                .map(|t| {
                    doc_wire::TwinTransform3d::new(
                        &w_vec3(t.position),
                        &w_vec3(t.rotation_deg),
                        &w_vec3(t.scale),
                    )
                })
                .collect();
            let inst_vec = (!insts.is_empty()).then(|| fbb.create_vector(&insts));
            let off = doc_wire::NodeInstancedMeshPayload::create(
                fbb,
                &doc_wire::NodeInstancedMeshPayloadArgs {
                    source_model_url: Some(su),
                    instances: inst_vec,
                    lod_distance: *lod_distance,
                },
            );
            (
                doc_wire::TwinNodePayload::NodeInstancedMeshPayload,
                off.as_union_value(),
            )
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
            let lk = match line_kind {
                TwinLineKind::Solid => doc_wire::TwinLineKind::Solid,
                TwinLineKind::Dashed => doc_wire::TwinLineKind::Dashed,
                TwinLineKind::SegmentGroup => doc_wire::TwinLineKind::SegmentGroup,
            };
            let pts = write_vec3_list(fbb, points);
            let segs: Vec<_> = segments
                .iter()
                .map(|s| doc_wire::TwinLineSegment::new(&w_vec3(s.start), &w_vec3(s.end)))
                .collect();
            let segs_vec = (!segs.is_empty()).then(|| fbb.create_vector(&segs));
            let col = fbb.create_string(color);
            let off = doc_wire::NodeParametricLinePayload::create(
                fbb,
                &doc_wire::NodeParametricLinePayloadArgs {
                    line_kind: lk,
                    points: pts,
                    segments: segs_vec,
                    color: Some(col),
                    width: *width,
                    dash_size: *dash_size,
                    gap_size: *gap_size,
                },
            );
            (
                doc_wire::TwinNodePayload::NodeParametricLinePayload,
                off.as_union_value(),
            )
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
            let prov = match provider {
                TwinGisImageryProvider::UrlTemplate => {
                    doc_wire::TwinGisImageryProvider::UrlTemplate
                }
                TwinGisImageryProvider::Wmts => doc_wire::TwinGisImageryProvider::Wmts,
                TwinGisImageryProvider::ArcGis => doc_wire::TwinGisImageryProvider::ArcGis,
                TwinGisImageryProvider::SuperMap => doc_wire::TwinGisImageryProvider::SuperMap,
                TwinGisImageryProvider::CesiumIon => doc_wire::TwinGisImageryProvider::CesiumIon,
                TwinGisImageryProvider::Preset => doc_wire::TwinGisImageryProvider::Preset,
            };
            let proj = match projection {
                TwinGisProjection::WebMercator => doc_wire::TwinGisProjection::WebMercator,
                TwinGisProjection::PlateCarree => doc_wire::TwinGisProjection::PlateCarree,
                TwinGisProjection::CustomLocal => doc_wire::TwinGisProjection::CustomLocal,
            };
            let pid = create_opt_str(fbb, preset_id.as_deref());
            let ut = create_opt_str(fbb, url_template.as_deref());
            let wl = create_opt_str(fbb, wmts_layer.as_deref());
            let ws = create_opt_str(fbb, wmts_style.as_deref());
            let wt = create_opt_str(fbb, wmts_tile_matrix_set.as_deref());
            let aid = create_opt_str(fbb, asset_id.as_deref());
            let off = doc_wire::NodeGisImageryPayload::create(
                fbb,
                &doc_wire::NodeGisImageryPayloadArgs {
                    provider: prov,
                    preset_id: pid,
                    url_template: ut,
                    wmts_layer: wl,
                    wmts_style: ws,
                    wmts_tile_matrix_set: wt,
                    asset_id: aid,
                    projection: proj,
                    max_lod: *max_lod,
                    level0_tiles_x: *level0_tiles_x,
                    level0_tiles_y: *level0_tiles_y,
                    west_deg: *west_deg,
                    south_deg: *south_deg,
                    east_deg: *east_deg,
                    north_deg: *north_deg,
                    opacity: *opacity,
                    brightness: *brightness,
                    contrast: *contrast,
                    hue: *hue,
                    saturation: *saturation,
                    is_test_imagery: *is_test_imagery,
                },
            );
            (
                doc_wire::TwinNodePayload::NodeGisImageryPayload,
                off.as_union_value(),
            )
        }
        TwinNodePayload::GisTerrain {
            provider,
            preset_id,
            url,
            asset_id,
            flatten_zones,
        } => {
            let prov = match provider {
                TwinGisTerrainProvider::CesiumTerrain => {
                    doc_wire::TwinGisTerrainProvider::CesiumTerrain
                }
                TwinGisTerrainProvider::ArcGisTerrain => {
                    doc_wire::TwinGisTerrainProvider::ArcGisTerrain
                }
                TwinGisTerrainProvider::Preset => doc_wire::TwinGisTerrainProvider::Preset,
            };
            let pid = create_opt_str(fbb, preset_id.as_deref());
            let u = create_opt_str(fbb, url.as_deref());
            let aid = create_opt_str(fbb, asset_id.as_deref());
            let fz = encode_flatten_zones(fbb, flatten_zones);
            let off = doc_wire::NodeGisTerrainPayload::create(
                fbb,
                &doc_wire::NodeGisTerrainPayloadArgs {
                    provider: prov,
                    preset_id: pid,
                    url: u,
                    asset_id: aid,
                    flatten_zones: fz,
                },
            );
            (
                doc_wire::TwinNodePayload::NodeGisTerrainPayload,
                off.as_union_value(),
            )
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
            let tu = fbb.create_string(tileset_url);
            let cr_offs: Vec<_> = color_rules
                .iter()
                .map(|r| {
                    let e = fbb.create_string(&r.expression);
                    let c = fbb.create_string(&r.color);
                    doc_wire::TwinTilesColorRule::create(
                        fbb,
                        &doc_wire::TwinTilesColorRuleArgs {
                            expression: Some(e),
                            color: Some(c),
                        },
                    )
                })
                .collect();
            let cr_vec = (!cr_offs.is_empty()).then(|| fbb.create_vector(&cr_offs));
            let mon_offs: Vec<_> = monomers
                .iter()
                .map(|m| {
                    let id = fbb.create_string(&m.id);
                    let name = fbb.create_string(&m.name);
                    let poly = write_vec3d_list(fbb, &m.polygon);
                    let oc = fbb.create_string(&m.overlay_color);
                    let pp = create_opt_str(fbb, m.popup_panel_uid.as_deref());
                    doc_wire::TwinMonomerZone::create(
                        fbb,
                        &doc_wire::TwinMonomerZoneArgs {
                            id: Some(id),
                            name: Some(name),
                            polygon: poly,
                            overlay_color: Some(oc),
                            cull: m.cull,
                            flatten: m.flatten,
                            height_offset: m.height_offset,
                            listen_hover: m.listen_hover,
                            cull_precision: m.cull_precision,
                            popup_panel_uid: pp,
                        },
                    )
                })
                .collect();
            let mon_vec = (!mon_offs.is_empty()).then(|| fbb.create_vector(&mon_offs));
            let off = doc_wire::NodeTiles3dPayload::create(
                fbb,
                &doc_wire::NodeTiles3dPayloadArgs {
                    tileset_url: Some(tu),
                    lon_offset: *lon_offset,
                    lat_offset: *lat_offset,
                    height_offset: *height_offset,
                    opacity: *opacity,
                    exposure: *exposure,
                    independent_lighting: *independent_lighting,
                    env_intensity: *env_intensity,
                    sun_intensity: *sun_intensity,
                    brightness: *brightness,
                    contrast: *contrast,
                    hue: *hue,
                    value: *value,
                    saturation: *saturation,
                    skip_levels: *skip_levels,
                    prefer_leaf_tiles: *prefer_leaf_tiles,
                    preload_hidden: *preload_hidden,
                    image_roughness: *image_roughness,
                    cache_mb: *cache_mb,
                    color_rules: cr_vec,
                    monomers: mon_vec,
                },
            );
            (
                doc_wire::TwinNodePayload::NodeTiles3dPayload,
                off.as_union_value(),
            )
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
            let fmt_w = match format {
                TwinGisVectorFormat::GeoJson => doc_wire::TwinGisVectorFormat::GeoJson,
                TwinGisVectorFormat::Wfs => doc_wire::TwinGisVectorFormat::Wfs,
                TwinGisVectorFormat::Mvt => doc_wire::TwinGisVectorFormat::Mvt,
                TwinGisVectorFormat::Shapefile => doc_wire::TwinGisVectorFormat::Shapefile,
            };
            let u = fbb.create_string(url);
            let oc = fbb.create_string(overlay_color);
            let sc = fbb.create_string(selected_color);
            let hp = create_opt_str(fbb, height_property.as_deref());
            let lt = create_opt_str(fbb, label_template.as_deref());
            let off = doc_wire::NodeGisVectorPayload::create(
                fbb,
                &doc_wire::NodeGisVectorPayloadArgs {
                    format: fmt_w,
                    url: Some(u),
                    overlay_color: Some(oc),
                    clickable: *clickable,
                    selected_color: Some(sc),
                    decimal_precision: *decimal_precision,
                    height_property: hp,
                    show_label: *show_label,
                    label_template: lt,
                    disable_depth_test: *disable_depth_test,
                    extrude_scale: *extrude_scale,
                },
            );
            (
                doc_wire::TwinNodePayload::NodeGisVectorPayload,
                off.as_union_value(),
            )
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
            let wk = match water_kind {
                TwinWaterKind::Ocean => doc_wire::TwinWaterKind::Ocean,
                TwinWaterKind::Lake => doc_wire::TwinWaterKind::Lake,
                TwinWaterKind::Pool => doc_wire::TwinWaterKind::Pool,
                TwinWaterKind::River => doc_wire::TwinWaterKind::River,
            };
            let wv = match wave_kind {
                TwinWaterWaveKind::Gerstner => doc_wire::TwinWaterWaveKind::Gerstner,
                TwinWaterWaveKind::Fft => doc_wire::TwinWaterWaveKind::Fft,
            };
            let pts = write_vec3_list(fbb, points);
            let off = doc_wire::NodeWaterBodyPayload::create(
                fbb,
                &doc_wire::NodeWaterBodyPayloadArgs {
                    water_kind: wk,
                    wave_kind: wv,
                    size_x: *size_x,
                    size_z: *size_z,
                    subdivisions: *subdivisions,
                    use_curve: *use_curve,
                    points: pts,
                    width_ratio: *width_ratio,
                    smoothness: *smoothness,
                    closed: *closed,
                    ssr_thickness: *ssr_thickness,
                },
            );
            (
                doc_wire::TwinNodePayload::NodeWaterBodyPayload,
                off.as_union_value(),
            )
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
            let rc = fbb.create_string(refraction_color);
            let sc = fbb.create_string(scatter_color);
            let ops: Vec<_> = outflow_points
                .iter()
                .map(|o| {
                    let pos = w_vec3(o.position);
                    doc_wire::TwinOutflowPoint::create(
                        fbb,
                        &doc_wire::TwinOutflowPointArgs {
                            position: Some(&pos),
                            radius: o.radius,
                            flow_rate: o.flow_rate,
                        },
                    )
                })
                .collect();
            let op_vec = (!ops.is_empty()).then(|| fbb.create_vector(&ops));
            let off = doc_wire::NodeShallowWaterPayload::create(
                fbb,
                &doc_wire::NodeShallowWaterPayloadArgs {
                    sim_width: *sim_width,
                    sim_length: *sim_length,
                    precision: *precision,
                    update_speed: *update_speed,
                    running: *running,
                    refraction_color: Some(rc),
                    scatter_color: Some(sc),
                    max_transparent_depth: *max_transparent_depth,
                    foam_enabled: *foam_enabled,
                    outflow_points: op_vec,
                },
            );
            (
                doc_wire::TwinNodePayload::NodeShallowWaterPayload,
                off.as_union_value(),
            )
        }
        TwinNodePayload::Terrain {
            width,
            height,
            subdivisions,
            heightmap_url,
            flatten_zones,
        } => {
            let hu = create_opt_str(fbb, heightmap_url.as_deref());
            let fz = encode_flatten_zones(fbb, flatten_zones);
            let off = doc_wire::NodeTerrainPayload::create(
                fbb,
                &doc_wire::NodeTerrainPayloadArgs {
                    width: *width,
                    height: *height,
                    subdivisions: *subdivisions,
                    heightmap_url: hu,
                    flatten_zones: fz,
                },
            );
            (
                doc_wire::TwinNodePayload::NodeTerrainPayload,
                off.as_union_value(),
            )
        }
        TwinNodePayload::VegetationBrush {
            brush_radius,
            density,
            size_min,
            size_max,
            rot_min_deg,
            rot_max_deg,
            lod_distance,
            cull_distance,
            instances,
        } => {
            let inst_offs: Vec<_> = instances
                .iter()
                .map(|i| {
                    let pos = w_vec3(i.position);
                    let mu = fbb.create_string(&i.model_url);
                    doc_wire::TwinVegetationInstance::create(
                        fbb,
                        &doc_wire::TwinVegetationInstanceArgs {
                            position: Some(&pos),
                            rotation_y_deg: i.rotation_y_deg,
                            scale: i.scale,
                            model_url: Some(mu),
                        },
                    )
                })
                .collect();
            let inst_vec = (!inst_offs.is_empty()).then(|| fbb.create_vector(&inst_offs));
            let off = doc_wire::NodeVegetationBrushPayload::create(
                fbb,
                &doc_wire::NodeVegetationBrushPayloadArgs {
                    brush_radius: *brush_radius,
                    density: *density,
                    size_min: *size_min,
                    size_max: *size_max,
                    rot_min_deg: *rot_min_deg,
                    rot_max_deg: *rot_max_deg,
                    lod_distance: *lod_distance,
                    cull_distance: *cull_distance,
                    instances: inst_vec,
                },
            );
            (
                doc_wire::TwinNodePayload::NodeVegetationBrushPayload,
                off.as_union_value(),
            )
        }
        TwinNodePayload::MaterialBrush {
            brush_radius,
            target_material_id,
            strokes,
        } => {
            let tm = create_opt_str(fbb, target_material_id.as_deref());
            let st_offs: Vec<_> = strokes
                .iter()
                .map(|s| {
                    let pts = write_vec3_list(fbb, &s.points);
                    doc_wire::TwinBrushStroke::create(
                        fbb,
                        &doc_wire::TwinBrushStrokeArgs {
                            points: pts,
                            radius: s.radius,
                            strength: s.strength,
                        },
                    )
                })
                .collect();
            let st_vec = (!st_offs.is_empty()).then(|| fbb.create_vector(&st_offs));
            let off = doc_wire::NodeMaterialBrushPayload::create(
                fbb,
                &doc_wire::NodeMaterialBrushPayloadArgs {
                    brush_radius: *brush_radius,
                    target_material_id: tm,
                    strokes: st_vec,
                },
            );
            (
                doc_wire::TwinNodePayload::NodeMaterialBrushPayload,
                off.as_union_value(),
            )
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
            let mk = fbb.create_string(marker_key);
            let auto_s = match auto_select {
                TwinAutoSelectMode::None => doc_wire::TwinAutoSelectMode::None,
                TwinAutoSelectMode::Carousel => doc_wire::TwinAutoSelectMode::Carousel,
                TwinAutoSelectMode::Distance => doc_wire::TwinAutoSelectMode::Distance,
            };
            let st_offs: Vec<_> = states
                .iter()
                .map(|s| {
                    let sid = fbb.create_string(&s.state_id);
                    let lbl = fbb.create_string(&s.label);
                    let bu = create_opt_str(fbb, s.body_url.as_deref());
                    let tc = fbb.create_string(&s.text_color);
                    doc_wire::TwinMarkerState::create(
                        fbb,
                        &doc_wire::TwinMarkerStateArgs {
                            state_id: Some(sid),
                            label: Some(lbl),
                            body_kind: s.body_kind,
                            body_url: bu,
                            text_color: Some(tc),
                            text_size: s.text_size,
                        },
                    )
                })
                .collect();
            let it_offs: Vec<_> = items
                .iter()
                .map(|it| {
                    let k = fbb.create_string(&it.key);
                    let n = fbb.create_string(&it.name);
                    let p = w_vec3(it.position);
                    let lla = w_vec3d(it.lon_lat_alt);
                    let sid = fbb.create_string(&it.state_id);
                    let pp = create_opt_str(fbb, it.popup_panel_uid.as_deref());
                    doc_wire::TwinMarkerItem::create(
                        fbb,
                        &doc_wire::TwinMarkerItemArgs {
                            key: Some(k),
                            name: Some(n),
                            position: Some(&p),
                            lon_lat_alt: Some(&lla),
                            use_geo: it.use_geo,
                            state_id: Some(sid),
                            popup_panel_uid: pp,
                        },
                    )
                })
                .collect();
            let st_vec = (!st_offs.is_empty()).then(|| fbb.create_vector(&st_offs));
            let it_vec = (!it_offs.is_empty()).then(|| fbb.create_vector(&it_offs));
            let off = doc_wire::NodeMarkerPayload::create(
                fbb,
                &doc_wire::NodeMarkerPayloadArgs {
                    marker_key: Some(mk),
                    simultaneous_select: *simultaneous_select,
                    click_to_deselect: *click_to_deselect,
                    hide_unselected_on_select: *hide_unselected_on_select,
                    position_tween: *position_tween,
                    auto_select: auto_s,
                    carousel_interval_sec: *carousel_interval_sec,
                    disable_lighting: *disable_lighting,
                    self_lit: *self_lit,
                    lod_distance: *lod_distance,
                    states: st_vec,
                    items: it_vec,
                },
            );
            (
                doc_wire::TwinNodePayload::NodeMarkerPayload,
                off.as_union_value(),
            )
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
            let p_offs: Vec<_> = pairs
                .iter()
                .map(|p| {
                    let id = fbb.create_string(&p.id);
                    let st = w_vec3(p.start);
                    let en = w_vec3(p.end);
                    let sg = w_vec3d(p.start_geo);
                    let eg = w_vec3d(p.end_geo);
                    doc_wire::TwinFlylinePair::create(
                        fbb,
                        &doc_wire::TwinFlylinePairArgs {
                            id: Some(id),
                            start: Some(&st),
                            end: Some(&en),
                            start_geo: Some(&sg),
                            end_geo: Some(&eg),
                            use_geo: p.use_geo,
                            speed: p.speed,
                            curvature: p.curvature,
                        },
                    )
                })
                .collect();
            let p_vec = (!p_offs.is_empty()).then(|| fbb.create_vector(&p_offs));
            let bu = create_opt_str(fbb, base_texture_url.as_deref());
            let eu = create_opt_str(fbb, emissive_texture_url.as_deref());
            let ac = create_opt_str(fbb, albedo_color.as_deref());
            let ec = create_opt_str(fbb, emissive_color.as_deref());
            let ud = create_opt_str(fbb, uv_direction.as_deref());
            let off = doc_wire::NodeFlylinePayload::create(
                fbb,
                &doc_wire::NodeFlylinePayloadArgs {
                    pairs: p_vec,
                    straight: *straight,
                    thickness: *thickness,
                    y_offset: *y_offset,
                    base_texture_url: bu,
                    emissive_texture_url: eu,
                    uv_speed: *uv_speed,
                    tessellation: *tessellation,
                    emissive_intensity: *emissive_intensity,
                    emissive_at_night: *emissive_at_night,
                    albedo_color: ac,
                    emissive_color: ec,
                    uv_direction: ud,
                },
            );
            (
                doc_wire::TwinNodePayload::NodeFlylinePayload,
                off.as_union_value(),
            )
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
            let pts = write_vec3_list(fbb, points);
            let bu = create_opt_str(fbb, base_texture_url.as_deref());
            let eu = create_opt_str(fbb, emissive_texture_url.as_deref());
            let ofs = w_vec3(*offset);
            let ac = create_opt_str(fbb, albedo_color.as_deref());
            let ec = create_opt_str(fbb, emissive_color.as_deref());
            let ud = create_opt_str(fbb, uv_direction.as_deref());
            let off = doc_wire::NodeFencePayload::create(
                fbb,
                &doc_wire::NodeFencePayloadArgs {
                    points: pts,
                    straight: *straight,
                    height: *height,
                    y_offset: *y_offset,
                    base_texture_url: bu,
                    emissive_texture_url: eu,
                    uv_speed: *uv_speed,
                    has_pipe: *has_pipe,
                    pipe_radius: *pipe_radius,
                    offset: Some(&ofs),
                    closed: *closed,
                    emissive_intensity: *emissive_intensity,
                    emissive_at_night: *emissive_at_night,
                    pipe_y_offset: *pipe_y_offset,
                    albedo_color: ac,
                    emissive_color: ec,
                    uv_direction: ud,
                },
            );
            (
                doc_wire::TwinNodePayload::NodeFencePayload,
                off.as_union_value(),
            )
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
            let pts = write_vec3_list(fbb, points);
            let ofs = w_vec3(*offset);
            let bu = create_opt_str(fbb, base_texture_url.as_deref());
            let au = create_opt_str(fbb, alpha_texture_url.as_deref());
            let eu = create_opt_str(fbb, emissive_texture_url.as_deref());
            let ru = create_opt_str(fbb, rough_metal_texture_url.as_deref());
            let ac = create_opt_str(fbb, albedo_color.as_deref());
            let ec = create_opt_str(fbb, emissive_color.as_deref());
            let off = doc_wire::NodePipelinePayload::create(
                fbb,
                &doc_wire::NodePipelinePayloadArgs {
                    points: pts,
                    radius: *radius,
                    offset: Some(&ofs),
                    lod_distance: *lod_distance,
                    connect_segments: *connect_segments,
                    base_texture_url: bu,
                    alpha_texture_url: au,
                    emissive_texture_url: eu,
                    rough_metal_texture_url: ru,
                    uv_speed: *uv_speed,
                    disable_lighting: *disable_lighting,
                    unlit: *unlit,
                    emissive_intensity: *emissive_intensity,
                    emissive_at_night: *emissive_at_night,
                    metallic: *metallic,
                    albedo_color: ac,
                    emissive_color: ec,
                },
            );
            (
                doc_wire::TwinNodePayload::NodePipelinePayload,
                off.as_union_value(),
            )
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
            let pts = write_vec3_list(fbb, points);
            let ofs = w_vec3(*offset);
            let dir = match direction {
                TwinStreamerDirection::Forward => doc_wire::TwinStreamerDirection::Forward,
                TwinStreamerDirection::Reverse => doc_wire::TwinStreamerDirection::Reverse,
            };
            let tu = create_opt_str(fbb, texture_url.as_deref());
            let gc = create_str_vec(fbb, gradient_colors);
            let off = doc_wire::NodeStreamerPayload::create(
                fbb,
                &doc_wire::NodeStreamerPayloadArgs {
                    points: pts,
                    width: *width,
                    offset: Some(&ofs),
                    smoothness: *smoothness,
                    speed: *speed,
                    direction: dir,
                    texture_url: tu,
                    gradient_colors: gc,
                    emissive_intensity: *emissive_intensity,
                },
            );
            (
                doc_wire::TwinNodePayload::NodeStreamerPayload,
                off.as_union_value(),
            )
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
            let pts = write_vec3_list(fbb, points);
            let col = fbb.create_string(color);
            let tu = create_opt_str(fbb, texture_url.as_deref());
            let ofs = w_vec3(*offset);
            let oc = create_opt_str(fbb, outline_color.as_deref());
            let off = doc_wire::NodePolygonPayload::create(
                fbb,
                &doc_wire::NodePolygonPayloadArgs {
                    points: pts,
                    curved: *curved,
                    thickness: *thickness,
                    color: Some(col),
                    texture_url: tu,
                    offset: Some(&ofs),
                    outline_color: oc,
                    disable_lighting: *disable_lighting,
                    unlit: *unlit,
                },
            );
            (
                doc_wire::TwinNodePayload::NodePolygonPayload,
                off.as_union_value(),
            )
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
            let m = match mode {
                TwinHeatmapMode::Heatmap => doc_wire::TwinHeatmapMode::Heatmap,
                TwinHeatmapMode::Bar3d => doc_wire::TwinHeatmapMode::Bar3d,
            };
            let gc = create_str_vec(fbb, gradient_colors);
            let pt_offs: Vec<_> = points
                .iter()
                .map(|p| {
                    let pos = w_vec3(p.position);
                    let lla = w_vec3d(p.lon_lat_alt);
                    doc_wire::TwinHeatmapPoint::create(
                        fbb,
                        &doc_wire::TwinHeatmapPointArgs {
                            position: Some(&pos),
                            lon_lat_alt: Some(&lla),
                            use_geo: p.use_geo,
                            value: p.value,
                        },
                    )
                })
                .collect();
            let pt_vec = (!pt_offs.is_empty()).then(|| fbb.create_vector(&pt_offs));
            let rm = create_opt_str(fbb, render_mode.as_deref());
            let pos_off = w_vec3(*position_offset);
            let btu = create_opt_str(fbb, bump_texture_url.as_deref());
            let otu = create_opt_str(fbb, opacity_texture_url.as_deref());
            let off = doc_wire::NodeHeatmapPayload::create(
                fbb,
                &doc_wire::NodeHeatmapPayloadArgs {
                    mode: m,
                    radius: *radius,
                    intensity: *intensity,
                    precision: *precision,
                    gradient_colors: gc,
                    max_threshold: *max_threshold,
                    max_height: *max_height,
                    wireframe: *wireframe,
                    alpha_index: *alpha_index,
                    alpha_mode: enc_alpha_blend(*alpha_mode),
                    points: pt_vec,
                    render_mode: rm,
                    blur: *blur,
                    divisions: *divisions,
                    bar_size: *bar_size,
                    bar_min_height: *bar_min_height,
                    bar_bloom_weight: *bar_bloom_weight,
                    bar_gradient_weight: *bar_gradient_weight,
                    position_offset: Some(&pos_off),
                    rotation_y_offset: *rotation_y_offset,
                    bump_texture_url: btu,
                    opacity_texture_url: otu,
                },
            );
            (
                doc_wire::TwinNodePayload::NodeHeatmapPayload,
                off.as_union_value(),
            )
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
            let k = match kind {
                TwinVideoFusionKind::Projection => doc_wire::TwinVideoFusionKind::Projection,
                TwinVideoFusionKind::Plane => doc_wire::TwinVideoFusionKind::Plane,
            };
            let targets = create_str_vec(fbb, target_node_ids);
            let sz = w_vec2(*size);
            let vu = fbb.create_string(video_url);
            let am = create_opt_str(fbb, alpha_map_url.as_deref());
            let pose = camera_pose.map(|cp| {
                let p = w_vec3(cp.position);
                let t = w_vec3(cp.target);
                doc_wire::CameraPose::create(
                    fbb,
                    &doc_wire::CameraPoseArgs {
                        position: Some(&p),
                        target: Some(&t),
                    },
                )
            });
            let ptype = create_opt_str(fbb, protocol_type.as_deref());
            let hurl = create_opt_str(fbb, hls_url.as_deref());
            let rurl = create_opt_str(fbb, rtsp_url.as_deref());
            let rtrans = create_opt_str(fbb, rtsp_transport.as_deref());
            let off = doc_wire::NodeVideoFusionPayload::create(
                fbb,
                &doc_wire::NodeVideoFusionPayloadArgs {
                    kind: k,
                    target_node_ids: targets,
                    fov: *fov,
                    size: Some(&sz),
                    near: *near,
                    far: *far,
                    depth_bias: *depth_bias,
                    video_url: Some(vu),
                    alpha: *alpha,
                    alpha_map_url: am,
                    camera_pose: pose,
                    protocol_type: ptype,
                    hls_url: hurl,
                    rtsp_url: rurl,
                    rtsp_transport: rtrans,
                    allow_h265: *allow_h265,
                    plane_distance: *plane_distance,
                    back_face_culling: *back_face_culling,
                },
            );
            (
                doc_wire::TwinNodePayload::NodeVideoFusionPayload,
                off.as_union_value(),
            )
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
            let sk = fbb.create_string(symbol_kind);
            let pts = write_vec3_list(fbb, points);
            let col = fbb.create_string(color);
            let fcol = fbb.create_string(fill_color);
            let aoc = create_opt_str(fbb, active_outline_color.as_deref());
            let off = doc_wire::NodeMilitaryPlotPayload::create(
                fbb,
                &doc_wire::NodeMilitaryPlotPayloadArgs {
                    symbol_kind: Some(sk),
                    points: pts,
                    color: Some(col),
                    fill_color: Some(fcol),
                    stroke_width: *stroke_width,
                    animated: *animated,
                    clamp_to_ground: *clamp_to_ground,
                    solid_height: *solid_height,
                    active_outline_color: aoc,
                },
            );
            (
                doc_wire::TwinNodePayload::NodeMilitaryPlotPayload,
                off.as_union_value(),
            )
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
            let tid = fbb.create_string(target_node_id);
            let wps = write_vec3_list(fbb, waypoints);
            let tk = match trail_kind {
                TwinPathTrailKind::Pipe => doc_wire::TwinPathTrailKind::Pipe,
                TwinPathTrailKind::Plane => doc_wire::TwinPathTrailKind::Plane,
            };
            let pu = create_opt_str(fbb, passed_texture_url.as_deref());
            let uu = create_opt_str(fbb, unpassed_texture_url.as_deref());
            let am = create_opt_str(fbb, Some(ext.alpha_mode_name.as_str()));
            let ofs = w_vec3(ext.offset);
            let mtt = create_opt_str(fbb, Some(ext.movement_tracks_type.as_str()));
            let idle = create_opt_str(fbb, Some(ext.idle_animation.as_str()));
            let walk = create_opt_str(fbb, Some(ext.walk_animation.as_str()));
            let run = create_opt_str(fbb, Some(ext.run_animation.as_str()));
            let off = doc_wire::NodePathAnimationPayload::create(
                fbb,
                &doc_wire::NodePathAnimationPayloadArgs {
                    target_node_id: Some(tid),
                    waypoints: wps,
                    trail_kind: tk,
                    trail_size: *trail_size,
                    passed_texture_url: pu,
                    unpassed_texture_url: uu,
                    playing: *playing,
                    loop_anim: *loop_anim,
                    speed: *speed,
                    start_frame: *start_frame,
                    end_frame: *end_frame,
                    show_trail: ext.show_trail,
                    hide_passed: ext.hide_passed,
                    hide_unpassed: ext.hide_unpassed,
                    passed_uv_scale: ext.passed_uv_scale,
                    unpassed_uv_scale: ext.unpassed_uv_scale,
                    trail_alpha: ext.trail_alpha,
                    transparency_mode: ext.transparency_mode,
                    alpha_mode_name: am,
                    curve_smooth: ext.curve_smooth,
                    offset: Some(&ofs),
                    up_down_angle: ext.up_down_angle,
                    use_node_rotation: ext.use_node_rotation,
                    closed: ext.closed,
                    movement_tracks_type: mtt,
                    is_walk_animation: ext.is_walk_animation,
                    enable_animation_blending: ext.enable_animation_blending,
                    idle_animation: idle,
                    walk_animation: walk,
                    walk_speed_threshold: ext.walk_speed_threshold,
                    run_animation: run,
                    run_speed_threshold: ext.run_speed_threshold,
                },
            );
            (
                doc_wire::TwinNodePayload::NodePathAnimationPayload,
                off.as_union_value(),
            )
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
            let tb = fbb.create_string(target_building_id);
            let sm = match select_mode {
                TwinLayerSelectAnimMode::VerticalLift => {
                    doc_wire::TwinLayerSelectAnimMode::VerticalLift
                }
                TwinLayerSelectAnimMode::DrawerPull => {
                    doc_wire::TwinLayerSelectAnimMode::DrawerPull
                }
            };
            let es = match easing {
                TwinEasingKind::None => doc_wire::TwinEasingKind::None,
                TwinEasingKind::ExpIn => doc_wire::TwinEasingKind::ExpIn,
                TwinEasingKind::ExpOut => doc_wire::TwinEasingKind::ExpOut,
                TwinEasingKind::ExpInOut => doc_wire::TwinEasingKind::ExpInOut,
            };
            let fb = create_str_vec(fbb, &ext.floor_bindings);
            let pd = w_vec2(ext.pull_distance_xz);
            let le = create_opt_str(fbb, Some(ext.lift_easing_name.as_str()));
            let pe = create_opt_str(fbb, Some(ext.pull_easing_name.as_str()));
            let pue = create_opt_str(fbb, Some(ext.push_easing_name.as_str()));
            let rf = create_opt_str(fbb, Some(ext.relationship_field.as_str()));
            let rv = create_str_vec(fbb, &ext.relationship_values);
            let off = doc_wire::NodeLayerAnimationPayload::create(
                fbb,
                &doc_wire::NodeLayerAnimationPayloadArgs {
                    target_building_id: Some(tb),
                    expand_speed: *expand_speed,
                    collapse_speed: *collapse_speed,
                    expand_distance: *expand_distance,
                    select_mode: sm,
                    select_speed: *select_speed,
                    reset_speed: *reset_speed,
                    easing: es,
                    select_distance: *select_distance,
                    enable: ext.enable,
                    allow_click: ext.allow_click,
                    click_anim_enabled: ext.click_anim_enabled,
                    floor_bindings: fb,
                    pull_distance_xz: Some(&pd),
                    lift_easing_name: le,
                    pull_easing_name: pe,
                    push_easing_name: pue,
                    relationship_field: rf,
                    relationship_values: rv,
                },
            );
            (
                doc_wire::TwinNodePayload::NodeLayerAnimationPayload,
                off.as_union_value(),
            )
        }
        TwinNodePayload::ExplodeAnimation {
            target_group_id,
            explode_speed,
            gather_speed,
            distance_factor,
            ext,
        } => {
            let tg = fbb.create_string(target_group_id);
            let fb = create_str_vec(fbb, &ext.fragment_bindings);
            let ee = create_opt_str(fbb, Some(ext.explode_easing_name.as_str()));
            let ge = create_opt_str(fbb, Some(ext.gather_easing_name.as_str()));
            let off = doc_wire::NodeExplodeAnimationPayload::create(
                fbb,
                &doc_wire::NodeExplodeAnimationPayloadArgs {
                    target_group_id: Some(tg),
                    explode_speed: *explode_speed,
                    gather_speed: *gather_speed,
                    distance_factor: *distance_factor,
                    fragment_bindings: fb,
                    explode_easing_name: ee,
                    gather_easing_name: ge,
                },
            );
            (
                doc_wire::TwinNodePayload::NodeExplodeAnimationPayload,
                off.as_union_value(),
            )
        }
        TwinNodePayload::CarouselAnimation {
            target_node_ids,
            interval_sec,
            duration_sec,
            loop_anim,
            playing,
            ext,
        } => {
            let tns = create_str_vec(fbb, target_node_ids);
            let scid = create_opt_str(fbb, ext.select_camera_id.as_deref());
            let grp_offs: Vec<_> = ext
                .groups
                .iter()
                .map(|g| {
                    let g_targets = create_str_vec(fbb, &g.target_node_ids);
                    let g_vals = (!g.perspective_values.is_empty())
                        .then(|| fbb.create_vector(&g.perspective_values));
                    doc_wire::TwinCarouselGroup::create(
                        fbb,
                        &doc_wire::TwinCarouselGroupArgs {
                            target_node_ids: g_targets,
                            perspective_kind: g.perspective_kind,
                            perspective_values: g_vals,
                        },
                    )
                })
                .collect();
            let groups = (!grp_offs.is_empty()).then(|| fbb.create_vector(&grp_offs));
            let off = doc_wire::NodeCarouselAnimationPayload::create(
                fbb,
                &doc_wire::NodeCarouselAnimationPayloadArgs {
                    target_node_ids: tns,
                    interval_sec: *interval_sec,
                    duration_sec: *duration_sec,
                    loop_anim: *loop_anim,
                    playing: *playing,
                    switch_perspective: ext.switch_perspective,
                    select_camera_id: scid,
                    groups,
                },
            );
            (
                doc_wire::TwinNodePayload::NodeCarouselAnimationPayload,
                off.as_union_value(),
            )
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
            let tu = create_opt_str(fbb, texture_url.as_deref());
            let gv = w_vec3(*gravity);
            let es = match emitter_shape {
                TwinEmitterShape::Box => doc_wire::TwinEmitterShape::Box,
                TwinEmitterShape::Cone => doc_wire::TwinEmitterShape::Cone,
                TwinEmitterShape::Cylinder => doc_wire::TwinEmitterShape::Cylinder,
                TwinEmitterShape::Hemisphere => doc_wire::TwinEmitterShape::Hemisphere,
                TwinEmitterShape::Point => doc_wire::TwinEmitterShape::Point,
                TwinEmitterShape::Sphere => doc_wire::TwinEmitterShape::Sphere,
            };
            let cs = fbb.create_string(color_start);
            let ce = fbb.create_string(color_end);
            let fmid = create_opt_str(fbb, ext.follow_mesh_id.as_deref());
            let ns = w_vec3(ext.noise_strength);
            let min_s = w_vec2(ext.min_scale);
            let max_s = w_vec2(ext.max_scale);
            let sc = w_vec2(ext.sprite_cell);
            let bm = create_opt_str(fbb, Some(ext.billboard_mode.as_str()));
            let fc = create_opt_str(fbb, Some(ext.fluid_color.as_str()));
            let cd = create_opt_str(fbb, Some(ext.color_dead.as_str()));
            let off = doc_wire::NodeParticleSystemPayload::create(
                fbb,
                &doc_wire::NodeParticleSystemPayloadArgs {
                    use_gpu: *use_gpu,
                    capacity: *capacity,
                    texture_url: tu,
                    update_speed: *update_speed,
                    gravity: Some(&gv),
                    blend_mode: enc_alpha_blend(*blend_mode),
                    emitter_shape: es,
                    emit_rate: *emit_rate,
                    min_power: *min_power,
                    max_power: *max_power,
                    min_size: *min_size,
                    max_size: *max_size,
                    min_life: *min_life,
                    max_life: *max_life,
                    color_start: Some(cs),
                    color_end: Some(ce),
                    fluid_render: *fluid_render,
                    particle_role: ext.particle_role,
                    emitting: ext.emitting,
                    follow_mesh_id: fmid,
                    emit_mode: ext.emit_mode,
                    manual_emit_count: ext.manual_emit_count,
                    noise_strength: Some(&ns),
                    min_scale: Some(&min_s),
                    max_scale: Some(&max_s),
                    sprite_cell: Some(&sc),
                    cone_angle: ext.cone_angle,
                    cone_radius: ext.cone_radius,
                    cone_radius_range: ext.cone_radius_range,
                    cone_height_range: ext.cone_height_range,
                    emit_from_spawn_point_only: ext.emit_from_spawn_point_only,
                    direction_randomizer: ext.direction_randomizer,
                    pre_warm_cycles: ext.pre_warm_cycles,
                    min_initial_rotation: ext.min_initial_rotation,
                    max_initial_rotation: ext.max_initial_rotation,
                    is_billboard_based: ext.is_billboard_based,
                    billboard_mode: bm,
                    fluid_color: fc,
                    color_dead: cd,
                },
            );
            (
                doc_wire::TwinNodePayload::NodeParticleSystemPayload,
                off.as_union_value(),
            )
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
            let col = fbb.create_string(color);
            let dir = w_vec3(*direction);
            let off = doc_wire::NodeSpotLightPayload::create(
                fbb,
                &doc_wire::NodeSpotLightPayloadArgs {
                    enabled: *enabled,
                    night_only: *night_only,
                    intensity: *intensity,
                    volumetric_god_ray: *volumetric_god_ray,
                    shadow_strength: *shadow_strength,
                    color: Some(col),
                    range_m: *range_m,
                    light_radius: *light_radius,
                    cone_radius: *cone_radius,
                    direction: Some(&dir),
                },
            );
            (
                doc_wire::TwinNodePayload::NodeSpotLightPayload,
                off.as_union_value(),
            )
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
            let col = fbb.create_string(color);
            let off = doc_wire::NodePointLightPayload::create(
                fbb,
                &doc_wire::NodePointLightPayloadArgs {
                    enabled: *enabled,
                    night_only: *night_only,
                    intensity: *intensity,
                    volumetric_god_ray: *volumetric_god_ray,
                    shadow_strength: *shadow_strength,
                    color: Some(col),
                    range_m: *range_m,
                },
            );
            (
                doc_wire::TwinNodePayload::NodePointLightPayload,
                off.as_union_value(),
            )
        }
        TwinNodePayload::VolumetricCloud {
            enabled,
            cloud_speed,
            cloud_density,
            cloud_scale,
            cloud_color,
        } => {
            let col = fbb.create_string(cloud_color);
            let off = doc_wire::NodeVolumetricCloudPayload::create(
                fbb,
                &doc_wire::NodeVolumetricCloudPayloadArgs {
                    enabled: *enabled,
                    cloud_speed: *cloud_speed,
                    cloud_density: *cloud_density,
                    cloud_scale: *cloud_scale,
                    cloud_color: Some(col),
                },
            );
            (
                doc_wire::TwinNodePayload::NodeVolumetricCloudPayload,
                off.as_union_value(),
            )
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
            let tm = fbb.create_string(texture_mode);
            let mt = fbb.create_string(media_type);
            let pid = fbb.create_string(preset_id);
            let t_url = create_opt_str(fbb, texture_url.as_deref());
            let v_url = create_opt_str(fbb, video_url.as_deref());
            let px = create_opt_str(fbb, cube_faces[0].as_deref());
            let py = create_opt_str(fbb, cube_faces[1].as_deref());
            let pz = create_opt_str(fbb, cube_faces[2].as_deref());
            let nx = create_opt_str(fbb, cube_faces[3].as_deref());
            let ny = create_opt_str(fbb, cube_faces[4].as_deref());
            let nz = create_opt_str(fbb, cube_faces[5].as_deref());
            let p_col = fbb.create_string(panorama_color);
            let s_col = fbb.create_string(skybox_color);
            let f_cam = create_opt_str(fbb, follow_camera_id.as_deref());
            let off = doc_wire::NodePanoramaPayload::create(
                fbb,
                &doc_wire::NodePanoramaPayloadArgs {
                    enabled: *enabled,
                    texture_mode: Some(tm),
                    media_type: Some(mt),
                    preset_id: Some(pid),
                    texture_url: t_url,
                    video_url: v_url,
                    cube_px: px,
                    cube_py: py,
                    cube_pz: pz,
                    cube_nx: nx,
                    cube_ny: ny,
                    cube_nz: nz,
                    panorama_color: Some(p_col),
                    skybox_color: Some(s_col),
                    intensity: *intensity,
                    follow_camera_id: f_cam,
                    allow_pick: *allow_pick,
                },
            );
            (
                doc_wire::TwinNodePayload::NodePanoramaPayload,
                off.as_union_value(),
            )
        }
    }
}

fn decode_node_payload(
    kind: doc_wire::TwinNodePayload,
    table: Option<Table<'_>>,
) -> Result<Option<TwinNodePayload>, ProtocolError> {
    let Some(t) = table else {
        return Ok(None);
    };
    let out = match kind {
        doc_wire::TwinNodePayload::NONE => return Ok(None),
        doc_wire::TwinNodePayload::NodeTransformGroupPayload => {
            // SAFETY: FlatBuffers verifier checked union tag against table.
            let p = unsafe { doc_wire::NodeTransformGroupPayload::init_from_table(t) };
            TwinNodePayload::TransformGroup {
                kit_piece_type: opt_non_empty(p.kit_piece_type()),
                collapsed: p.collapsed(),
            }
        }
        doc_wire::TwinNodePayload::NodeGltfModelPayload => {
            // SAFETY: FlatBuffers verifier checked union tag against table.
            let p = unsafe { doc_wire::NodeGltfModelPayload::init_from_table(t) };
            TwinNodePayload::GltfModel {
                model_url: p.model_url().unwrap_or_default().to_owned(),
                show_sub_elements: p.show_sub_elements(),
                clipping_enabled: p.clipping_enabled(),
                clipping_normal: r_vec3(p.clipping_normal(), [0.0, 1.0, 0.0]),
                clipping_distance: p.clipping_distance(),
                animation_clips: read_str_vec(p.animation_clips()),
                active_clip: opt_non_empty(p.active_clip()),
            }
        }
        doc_wire::TwinNodePayload::NodePrimitivePayload => {
            // SAFETY: FlatBuffers verifier checked union tag against table.
            let p = unsafe { doc_wire::NodePrimitivePayload::init_from_table(t) };
            let shape = match p.shape() {
                doc_wire::TwinPrimitiveShape::Sphere => TwinPrimitiveShape::Sphere,
                doc_wire::TwinPrimitiveShape::Plane => TwinPrimitiveShape::Plane,
                doc_wire::TwinPrimitiveShape::Cylinder => TwinPrimitiveShape::Cylinder,
                doc_wire::TwinPrimitiveShape::Cone => TwinPrimitiveShape::Cone,
                doc_wire::TwinPrimitiveShape::PolygonPlane => TwinPrimitiveShape::PolygonPlane,
                doc_wire::TwinPrimitiveShape::CurvedPatch => TwinPrimitiveShape::CurvedPatch,
                _ => TwinPrimitiveShape::Box,
            };
            TwinNodePayload::Primitive {
                shape,
                radius: p.radius(),
                hemisphere_ratio: p.hemisphere_ratio(),
                width: p.width(),
                height: p.height(),
                depth: p.depth(),
                subdivisions: p.subdivisions(),
                polygon_points: p
                    .polygon_points()
                    .map(|ps| ps.iter().map(|v| [v.x(), v.y()]).collect())
                    .unwrap_or_default(),
                use_independent_origin: p.use_independent_origin(),
                follow_path_rotation: p.follow_path_rotation(),
                receive_decals: p.receive_decals(),
                face_camera: dec_face_camera(p.face_camera()),
                skip_shallow_water: p.skip_shallow_water(),
                use_vertex_colors: p.use_vertex_colors(),
                alpha_index: p.alpha_index(),
                reflection_thickness: p.reflection_thickness(),
                vr_ground: p.vr_ground(),
                heat_distortion: p.heat_distortion(),
                is_room: p.is_room(),
                clipping_target_id: opt_non_empty(p.clipping_target_id()),
            }
        }
        doc_wire::TwinNodePayload::NodeInstancedMeshPayload => {
            // SAFETY: FlatBuffers verifier checked union tag against table.
            let p = unsafe { doc_wire::NodeInstancedMeshPayload::init_from_table(t) };
            TwinNodePayload::InstancedMesh {
                source_model_url: p.source_model_url().unwrap_or_default().to_owned(),
                instances: p
                    .instances()
                    .map(|xs| {
                        xs.iter()
                            .map(|tr| TwinTransform3d {
                                position: [tr.position().x(), tr.position().y(), tr.position().z()],
                                rotation_deg: [
                                    tr.rotation_deg().x(),
                                    tr.rotation_deg().y(),
                                    tr.rotation_deg().z(),
                                ],
                                scale: [tr.scale().x(), tr.scale().y(), tr.scale().z()],
                            })
                            .collect()
                    })
                    .unwrap_or_default(),
                lod_distance: p.lod_distance(),
            }
        }
        doc_wire::TwinNodePayload::NodeParametricLinePayload => {
            // SAFETY: FlatBuffers verifier checked union tag against table.
            let p = unsafe { doc_wire::NodeParametricLinePayload::init_from_table(t) };
            let line_kind = match p.line_kind() {
                doc_wire::TwinLineKind::Dashed => TwinLineKind::Dashed,
                doc_wire::TwinLineKind::SegmentGroup => TwinLineKind::SegmentGroup,
                _ => TwinLineKind::Solid,
            };
            TwinNodePayload::ParametricLine {
                line_kind,
                points: read_vec3_list(p.points()),
                segments: p
                    .segments()
                    .map(|ss| {
                        ss.iter()
                            .map(|s| TwinLineSegment {
                                start: [s.start().x(), s.start().y(), s.start().z()],
                                end: [s.end().x(), s.end().y(), s.end().z()],
                            })
                            .collect()
                    })
                    .unwrap_or_default(),
                color: str_or(p.color(), "#ffffff"),
                width: p.width(),
                dash_size: p.dash_size(),
                gap_size: p.gap_size(),
            }
        }
        doc_wire::TwinNodePayload::NodeGisImageryPayload => {
            // SAFETY: FlatBuffers verifier checked union tag against table.
            let p = unsafe { doc_wire::NodeGisImageryPayload::init_from_table(t) };
            let provider = match p.provider() {
                doc_wire::TwinGisImageryProvider::Wmts => TwinGisImageryProvider::Wmts,
                doc_wire::TwinGisImageryProvider::ArcGis => TwinGisImageryProvider::ArcGis,
                doc_wire::TwinGisImageryProvider::SuperMap => TwinGisImageryProvider::SuperMap,
                doc_wire::TwinGisImageryProvider::CesiumIon => TwinGisImageryProvider::CesiumIon,
                doc_wire::TwinGisImageryProvider::Preset => TwinGisImageryProvider::Preset,
                _ => TwinGisImageryProvider::UrlTemplate,
            };
            let projection = match p.projection() {
                doc_wire::TwinGisProjection::PlateCarree => TwinGisProjection::PlateCarree,
                doc_wire::TwinGisProjection::CustomLocal => TwinGisProjection::CustomLocal,
                _ => TwinGisProjection::WebMercator,
            };
            TwinNodePayload::GisImagery {
                provider,
                preset_id: opt_non_empty(p.preset_id()),
                url_template: opt_non_empty(p.url_template()),
                wmts_layer: opt_non_empty(p.wmts_layer()),
                wmts_style: opt_non_empty(p.wmts_style()),
                wmts_tile_matrix_set: opt_non_empty(p.wmts_tile_matrix_set()),
                asset_id: opt_non_empty(p.asset_id()),
                projection,
                max_lod: p.max_lod(),
                level0_tiles_x: p.level0_tiles_x(),
                level0_tiles_y: p.level0_tiles_y(),
                west_deg: p.west_deg(),
                south_deg: p.south_deg(),
                east_deg: p.east_deg(),
                north_deg: p.north_deg(),
                opacity: p.opacity(),
                brightness: p.brightness(),
                contrast: p.contrast(),
                hue: p.hue(),
                saturation: p.saturation(),
                is_test_imagery: p.is_test_imagery(),
            }
        }
        doc_wire::TwinNodePayload::NodeGisTerrainPayload => {
            // SAFETY: FlatBuffers verifier checked union tag against table.
            let p = unsafe { doc_wire::NodeGisTerrainPayload::init_from_table(t) };
            let provider = match p.provider() {
                doc_wire::TwinGisTerrainProvider::ArcGisTerrain => {
                    TwinGisTerrainProvider::ArcGisTerrain
                }
                doc_wire::TwinGisTerrainProvider::Preset => TwinGisTerrainProvider::Preset,
                _ => TwinGisTerrainProvider::CesiumTerrain,
            };
            TwinNodePayload::GisTerrain {
                provider,
                preset_id: opt_non_empty(p.preset_id()),
                url: opt_non_empty(p.url()),
                asset_id: opt_non_empty(p.asset_id()),
                flatten_zones: decode_flatten_zones(p.flatten_zones()),
            }
        }
        doc_wire::TwinNodePayload::NodeTiles3dPayload => {
            // SAFETY: FlatBuffers verifier checked union tag against table.
            let p = unsafe { doc_wire::NodeTiles3dPayload::init_from_table(t) };
            TwinNodePayload::Tiles3d {
                tileset_url: p.tileset_url().unwrap_or_default().to_owned(),
                lon_offset: p.lon_offset(),
                lat_offset: p.lat_offset(),
                height_offset: p.height_offset(),
                opacity: p.opacity(),
                exposure: p.exposure(),
                independent_lighting: p.independent_lighting(),
                env_intensity: p.env_intensity(),
                sun_intensity: p.sun_intensity(),
                brightness: p.brightness(),
                contrast: p.contrast(),
                hue: p.hue(),
                value: p.value(),
                saturation: p.saturation(),
                skip_levels: p.skip_levels(),
                prefer_leaf_tiles: p.prefer_leaf_tiles(),
                preload_hidden: p.preload_hidden(),
                image_roughness: p.image_roughness(),
                cache_mb: p.cache_mb(),
                color_rules: p
                    .color_rules()
                    .map(|rs| {
                        rs.iter()
                            .map(|r| TwinTilesColorRule {
                                expression: r.expression().unwrap_or_default().to_owned(),
                                color: str_or(r.color(), "#ffffff"),
                            })
                            .collect()
                    })
                    .unwrap_or_default(),
                monomers: p
                    .monomers()
                    .map(|ms| {
                        ms.iter()
                            .map(|m| TwinMonomerZone {
                                id: m.id().unwrap_or_default().to_owned(),
                                name: m.name().unwrap_or_default().to_owned(),
                                polygon: read_vec3d_list(m.polygon()),
                                overlay_color: str_or(m.overlay_color(), "#38bdf8"),
                                cull: m.cull(),
                                flatten: m.flatten(),
                                height_offset: m.height_offset(),
                                listen_hover: m.listen_hover(),
                                cull_precision: m.cull_precision(),
                                popup_panel_uid: opt_non_empty(m.popup_panel_uid()),
                            })
                            .collect()
                    })
                    .unwrap_or_default(),
            }
        }
        doc_wire::TwinNodePayload::NodeGisVectorPayload => {
            // SAFETY: FlatBuffers verifier checked union tag against table.
            let p = unsafe { doc_wire::NodeGisVectorPayload::init_from_table(t) };
            let format = match p.format() {
                doc_wire::TwinGisVectorFormat::Wfs => TwinGisVectorFormat::Wfs,
                doc_wire::TwinGisVectorFormat::Mvt => TwinGisVectorFormat::Mvt,
                doc_wire::TwinGisVectorFormat::Shapefile => TwinGisVectorFormat::Shapefile,
                _ => TwinGisVectorFormat::GeoJson,
            };
            TwinNodePayload::GisVector {
                format,
                url: p.url().unwrap_or_default().to_owned(),
                overlay_color: str_or(p.overlay_color(), "#38bdf8"),
                clickable: p.clickable(),
                selected_color: str_or(p.selected_color(), "#facc15"),
                decimal_precision: p.decimal_precision(),
                height_property: opt_non_empty(p.height_property()),
                show_label: p.show_label(),
                label_template: opt_non_empty(p.label_template()),
                disable_depth_test: p.disable_depth_test(),
                extrude_scale: p.extrude_scale(),
            }
        }
        doc_wire::TwinNodePayload::NodeWaterBodyPayload => {
            // SAFETY: FlatBuffers verifier checked union tag against table.
            let p = unsafe { doc_wire::NodeWaterBodyPayload::init_from_table(t) };
            let water_kind = match p.water_kind() {
                doc_wire::TwinWaterKind::Ocean => TwinWaterKind::Ocean,
                doc_wire::TwinWaterKind::Pool => TwinWaterKind::Pool,
                doc_wire::TwinWaterKind::River => TwinWaterKind::River,
                _ => TwinWaterKind::Lake,
            };
            let wave_kind = match p.wave_kind() {
                doc_wire::TwinWaterWaveKind::Fft => TwinWaterWaveKind::Fft,
                _ => TwinWaterWaveKind::Gerstner,
            };
            TwinNodePayload::Water {
                water_kind,
                wave_kind,
                size_x: p.size_x(),
                size_z: p.size_z(),
                subdivisions: p.subdivisions(),
                use_curve: p.use_curve(),
                points: read_vec3_list(p.points()),
                width_ratio: p.width_ratio(),
                smoothness: p.smoothness(),
                closed: p.closed(),
                ssr_thickness: p.ssr_thickness(),
            }
        }
        doc_wire::TwinNodePayload::NodeShallowWaterPayload => {
            // SAFETY: FlatBuffers verifier checked union tag against table.
            let p = unsafe { doc_wire::NodeShallowWaterPayload::init_from_table(t) };
            TwinNodePayload::ShallowWater {
                sim_width: p.sim_width(),
                sim_length: p.sim_length(),
                precision: p.precision(),
                update_speed: p.update_speed(),
                running: p.running(),
                refraction_color: str_or(p.refraction_color(), "#1b6b84"),
                scatter_color: str_or(p.scatter_color(), "#0e4d64"),
                max_transparent_depth: p.max_transparent_depth(),
                foam_enabled: p.foam_enabled(),
                outflow_points: p
                    .outflow_points()
                    .map(|ops| {
                        ops.iter()
                            .map(|o| TwinOutflowPoint {
                                position: r_vec3(o.position(), [0.0, 0.0, 0.0]),
                                radius: o.radius(),
                                flow_rate: o.flow_rate(),
                            })
                            .collect()
                    })
                    .unwrap_or_default(),
            }
        }
        doc_wire::TwinNodePayload::NodeTerrainPayload => {
            // SAFETY: FlatBuffers verifier checked union tag against table.
            let p = unsafe { doc_wire::NodeTerrainPayload::init_from_table(t) };
            TwinNodePayload::Terrain {
                width: p.width(),
                height: p.height(),
                subdivisions: p.subdivisions(),
                heightmap_url: opt_non_empty(p.heightmap_url()),
                flatten_zones: decode_flatten_zones(p.flatten_zones()),
            }
        }
        doc_wire::TwinNodePayload::NodeVegetationBrushPayload => {
            // SAFETY: FlatBuffers verifier checked union tag against table.
            let p = unsafe { doc_wire::NodeVegetationBrushPayload::init_from_table(t) };
            TwinNodePayload::VegetationBrush {
                brush_radius: p.brush_radius(),
                density: p.density(),
                size_min: p.size_min(),
                size_max: p.size_max(),
                rot_min_deg: p.rot_min_deg(),
                rot_max_deg: p.rot_max_deg(),
                lod_distance: p.lod_distance(),
                cull_distance: p.cull_distance(),
                instances: p
                    .instances()
                    .map(|xs| {
                        xs.iter()
                            .map(|i| TwinVegetationInstance {
                                position: r_vec3(i.position(), [0.0, 0.0, 0.0]),
                                rotation_y_deg: i.rotation_y_deg(),
                                scale: i.scale(),
                                model_url: i.model_url().unwrap_or_default().to_owned(),
                            })
                            .collect()
                    })
                    .unwrap_or_default(),
            }
        }
        doc_wire::TwinNodePayload::NodeMaterialBrushPayload => {
            // SAFETY: FlatBuffers verifier checked union tag against table.
            let p = unsafe { doc_wire::NodeMaterialBrushPayload::init_from_table(t) };
            TwinNodePayload::MaterialBrush {
                brush_radius: p.brush_radius(),
                target_material_id: opt_non_empty(p.target_material_id()),
                strokes: p
                    .strokes()
                    .map(|ss| {
                        ss.iter()
                            .map(|s| TwinBrushStroke {
                                points: read_vec3_list(s.points()),
                                radius: s.radius(),
                                strength: s.strength(),
                            })
                            .collect()
                    })
                    .unwrap_or_default(),
            }
        }
        doc_wire::TwinNodePayload::NodeMarkerPayload => {
            // SAFETY: FlatBuffers verifier checked union tag against table.
            let p = unsafe { doc_wire::NodeMarkerPayload::init_from_table(t) };
            let auto_select = match p.auto_select() {
                doc_wire::TwinAutoSelectMode::Carousel => TwinAutoSelectMode::Carousel,
                doc_wire::TwinAutoSelectMode::Distance => TwinAutoSelectMode::Distance,
                _ => TwinAutoSelectMode::None,
            };
            TwinNodePayload::Marker {
                marker_key: p.marker_key().unwrap_or_default().to_owned(),
                simultaneous_select: p.simultaneous_select(),
                click_to_deselect: p.click_to_deselect(),
                hide_unselected_on_select: p.hide_unselected_on_select(),
                position_tween: p.position_tween(),
                auto_select,
                carousel_interval_sec: p.carousel_interval_sec(),
                disable_lighting: p.disable_lighting(),
                self_lit: p.self_lit(),
                lod_distance: p.lod_distance(),
                states: p
                    .states()
                    .map(|ss| {
                        ss.iter()
                            .map(|s| TwinMarkerState {
                                state_id: str_or(s.state_id(), "default"),
                                label: s.label().unwrap_or_default().to_owned(),
                                body_kind: s.body_kind(),
                                body_url: opt_non_empty(s.body_url()),
                                text_color: str_or(s.text_color(), "#ffffff"),
                                text_size: s.text_size(),
                            })
                            .collect()
                    })
                    .unwrap_or_default(),
                items: p
                    .items()
                    .map(|its| {
                        its.iter()
                            .map(|it| TwinMarkerItem {
                                key: it.key().unwrap_or_default().to_owned(),
                                name: it.name().unwrap_or_default().to_owned(),
                                position: r_vec3(it.position(), [0.0, 0.0, 0.0]),
                                lon_lat_alt: r_vec3d(it.lon_lat_alt(), [0.0, 0.0, 0.0]),
                                use_geo: it.use_geo(),
                                state_id: str_or(it.state_id(), "default"),
                                popup_panel_uid: opt_non_empty(it.popup_panel_uid()),
                            })
                            .collect()
                    })
                    .unwrap_or_default(),
            }
        }
        doc_wire::TwinNodePayload::NodeFlylinePayload => {
            // SAFETY: FlatBuffers verifier checked union tag against table.
            let p = unsafe { doc_wire::NodeFlylinePayload::init_from_table(t) };
            TwinNodePayload::Flyline {
                pairs: p
                    .pairs()
                    .map(|ps| {
                        ps.iter()
                            .map(|fp| TwinFlylinePair {
                                id: fp.id().unwrap_or_default().to_owned(),
                                start: r_vec3(fp.start(), [0.0, 0.0, 0.0]),
                                end: r_vec3(fp.end(), [0.0, 0.0, 0.0]),
                                start_geo: r_vec3d(fp.start_geo(), [0.0, 0.0, 0.0]),
                                end_geo: r_vec3d(fp.end_geo(), [0.0, 0.0, 0.0]),
                                use_geo: fp.use_geo(),
                                speed: fp.speed(),
                                curvature: fp.curvature(),
                            })
                            .collect()
                    })
                    .unwrap_or_default(),
                straight: p.straight(),
                thickness: p.thickness(),
                y_offset: p.y_offset(),
                base_texture_url: opt_non_empty(p.base_texture_url()),
                emissive_texture_url: opt_non_empty(p.emissive_texture_url()),
                uv_speed: p.uv_speed(),
                tessellation: p.tessellation(),
                emissive_intensity: p.emissive_intensity(),
                emissive_at_night: p.emissive_at_night(),
                albedo_color: opt_non_empty(p.albedo_color()),
                emissive_color: opt_non_empty(p.emissive_color()),
                uv_direction: opt_non_empty(p.uv_direction()),
            }
        }
        doc_wire::TwinNodePayload::NodeFencePayload => {
            // SAFETY: FlatBuffers verifier checked union tag against table.
            let p = unsafe { doc_wire::NodeFencePayload::init_from_table(t) };
            TwinNodePayload::Fence {
                points: read_vec3_list(p.points()),
                straight: p.straight(),
                height: p.height(),
                y_offset: p.y_offset(),
                base_texture_url: opt_non_empty(p.base_texture_url()),
                emissive_texture_url: opt_non_empty(p.emissive_texture_url()),
                uv_speed: p.uv_speed(),
                has_pipe: p.has_pipe(),
                pipe_radius: p.pipe_radius(),
                offset: r_vec3(p.offset(), [0.0, 0.0, 0.0]),
                closed: p.closed(),
                emissive_intensity: p.emissive_intensity(),
                emissive_at_night: p.emissive_at_night(),
                pipe_y_offset: p.pipe_y_offset(),
                albedo_color: opt_non_empty(p.albedo_color()),
                emissive_color: opt_non_empty(p.emissive_color()),
                uv_direction: opt_non_empty(p.uv_direction()),
            }
        }
        doc_wire::TwinNodePayload::NodePipelinePayload => {
            // SAFETY: FlatBuffers verifier checked union tag against table.
            let p = unsafe { doc_wire::NodePipelinePayload::init_from_table(t) };
            TwinNodePayload::Pipeline {
                points: read_vec3_list(p.points()),
                radius: p.radius(),
                offset: r_vec3(p.offset(), [0.0, 0.0, 0.0]),
                lod_distance: p.lod_distance(),
                connect_segments: p.connect_segments(),
                base_texture_url: opt_non_empty(p.base_texture_url()),
                alpha_texture_url: opt_non_empty(p.alpha_texture_url()),
                emissive_texture_url: opt_non_empty(p.emissive_texture_url()),
                rough_metal_texture_url: opt_non_empty(p.rough_metal_texture_url()),
                uv_speed: p.uv_speed(),
                disable_lighting: p.disable_lighting(),
                unlit: p.unlit(),
                emissive_intensity: p.emissive_intensity(),
                emissive_at_night: p.emissive_at_night(),
                metallic: p.metallic(),
                albedo_color: opt_non_empty(p.albedo_color()),
                emissive_color: opt_non_empty(p.emissive_color()),
            }
        }
        doc_wire::TwinNodePayload::NodeStreamerPayload => {
            // SAFETY: FlatBuffers verifier checked union tag against table.
            let p = unsafe { doc_wire::NodeStreamerPayload::init_from_table(t) };
            let direction = match p.direction() {
                doc_wire::TwinStreamerDirection::Reverse => TwinStreamerDirection::Reverse,
                _ => TwinStreamerDirection::Forward,
            };
            TwinNodePayload::Streamer {
                points: read_vec3_list(p.points()),
                width: p.width(),
                offset: r_vec3(p.offset(), [0.0, 0.0, 0.0]),
                smoothness: p.smoothness(),
                speed: p.speed(),
                direction,
                texture_url: opt_non_empty(p.texture_url()),
                gradient_colors: read_str_vec(p.gradient_colors()),
                emissive_intensity: p.emissive_intensity(),
            }
        }
        doc_wire::TwinNodePayload::NodePolygonPayload => {
            // SAFETY: FlatBuffers verifier checked union tag against table.
            let p = unsafe { doc_wire::NodePolygonPayload::init_from_table(t) };
            TwinNodePayload::Polygon {
                points: read_vec3_list(p.points()),
                curved: p.curved(),
                thickness: p.thickness(),
                color: str_or(p.color(), "#38bdf8"),
                texture_url: opt_non_empty(p.texture_url()),
                offset: r_vec3(p.offset(), [0.0, 0.0, 0.0]),
                outline_color: opt_non_empty(p.outline_color()),
                disable_lighting: p.disable_lighting(),
                unlit: p.unlit(),
            }
        }
        doc_wire::TwinNodePayload::NodeHeatmapPayload => {
            // SAFETY: FlatBuffers verifier checked union tag against table.
            let p = unsafe { doc_wire::NodeHeatmapPayload::init_from_table(t) };
            let mode = match p.mode() {
                doc_wire::TwinHeatmapMode::Bar3d => TwinHeatmapMode::Bar3d,
                _ => TwinHeatmapMode::Heatmap,
            };
            TwinNodePayload::Heatmap {
                mode,
                radius: p.radius(),
                intensity: p.intensity(),
                precision: p.precision(),
                gradient_colors: read_str_vec(p.gradient_colors()),
                max_threshold: p.max_threshold(),
                max_height: p.max_height(),
                wireframe: p.wireframe(),
                alpha_index: p.alpha_index(),
                alpha_mode: dec_alpha_blend(p.alpha_mode()),
                points: p
                    .points()
                    .map(|ps| {
                        ps.iter()
                            .map(|hp| TwinHeatmapPoint {
                                position: r_vec3(hp.position(), [0.0, 0.0, 0.0]),
                                lon_lat_alt: r_vec3d(hp.lon_lat_alt(), [0.0, 0.0, 0.0]),
                                use_geo: hp.use_geo(),
                                value: hp.value(),
                            })
                            .collect()
                    })
                    .unwrap_or_default(),
                render_mode: opt_non_empty(p.render_mode()),
                blur: p.blur(),
                divisions: p.divisions(),
                bar_size: p.bar_size(),
                bar_min_height: p.bar_min_height(),
                bar_bloom_weight: p.bar_bloom_weight(),
                bar_gradient_weight: p.bar_gradient_weight(),
                position_offset: r_vec3(p.position_offset(), [0.0, 0.0, 0.0]),
                rotation_y_offset: p.rotation_y_offset(),
                bump_texture_url: opt_non_empty(p.bump_texture_url()),
                opacity_texture_url: opt_non_empty(p.opacity_texture_url()),
            }
        }
        doc_wire::TwinNodePayload::NodeVideoFusionPayload => {
            // SAFETY: FlatBuffers verifier checked union tag against table.
            let p = unsafe { doc_wire::NodeVideoFusionPayload::init_from_table(t) };
            let kind = match p.kind() {
                doc_wire::TwinVideoFusionKind::Plane => TwinVideoFusionKind::Plane,
                _ => TwinVideoFusionKind::Projection,
            };
            TwinNodePayload::VideoFusion {
                kind,
                target_node_ids: read_str_vec(p.target_node_ids()),
                fov: p.fov(),
                size: r_vec2(p.size(), [16.0, 9.0]),
                near: p.near(),
                far: p.far(),
                depth_bias: p.depth_bias(),
                video_url: p.video_url().unwrap_or_default().to_owned(),
                alpha: p.alpha(),
                alpha_map_url: opt_non_empty(p.alpha_map_url()),
                camera_pose: p.camera_pose().map(|cp| CameraPose {
                    position: [cp.position().x(), cp.position().y(), cp.position().z()],
                    target: [cp.target().x(), cp.target().y(), cp.target().z()],
                }),
                protocol_type: opt_non_empty(p.protocol_type()),
                hls_url: opt_non_empty(p.hls_url()),
                rtsp_url: opt_non_empty(p.rtsp_url()),
                rtsp_transport: opt_non_empty(p.rtsp_transport()),
                allow_h265: p.allow_h265(),
                plane_distance: p.plane_distance(),
                back_face_culling: p.back_face_culling(),
            }
        }
        doc_wire::TwinNodePayload::NodeMilitaryPlotPayload => {
            // SAFETY: FlatBuffers verifier checked union tag against table.
            let p = unsafe { doc_wire::NodeMilitaryPlotPayload::init_from_table(t) };
            TwinNodePayload::MilitaryPlot {
                symbol_kind: p.symbol_kind().unwrap_or_default().to_owned(),
                points: read_vec3_list(p.points()),
                color: str_or(p.color(), "#ef4444"),
                fill_color: str_or(p.fill_color(), "#ef444433"),
                stroke_width: p.stroke_width(),
                animated: p.animated(),
                clamp_to_ground: p.clamp_to_ground(),
                solid_height: p.solid_height(),
                active_outline_color: opt_non_empty(p.active_outline_color()),
            }
        }
        doc_wire::TwinNodePayload::NodePathAnimationPayload => {
            // SAFETY: FlatBuffers verifier checked union tag against table.
            let p = unsafe { doc_wire::NodePathAnimationPayload::init_from_table(t) };
            let trail_kind = match p.trail_kind() {
                doc_wire::TwinPathTrailKind::Plane => TwinPathTrailKind::Plane,
                _ => TwinPathTrailKind::Pipe,
            };
            TwinNodePayload::PathAnimation {
                target_node_id: p.target_node_id().unwrap_or_default().to_owned(),
                waypoints: read_vec3_list(p.waypoints()),
                trail_kind,
                trail_size: p.trail_size(),
                passed_texture_url: opt_non_empty(p.passed_texture_url()),
                unpassed_texture_url: opt_non_empty(p.unpassed_texture_url()),
                playing: p.playing(),
                loop_anim: p.loop_anim(),
                speed: p.speed(),
                start_frame: p.start_frame(),
                end_frame: p.end_frame(),
                ext: Box::new(TwinPathAnimationExt {
                    show_trail: p.show_trail(),
                    hide_passed: p.hide_passed(),
                    hide_unpassed: p.hide_unpassed(),
                    passed_uv_scale: p.passed_uv_scale(),
                    unpassed_uv_scale: p.unpassed_uv_scale(),
                    trail_alpha: p.trail_alpha(),
                    transparency_mode: p.transparency_mode(),
                    alpha_mode_name: str_or(p.alpha_mode_name(), "combine"),
                    curve_smooth: p.curve_smooth(),
                    offset: r_vec3(p.offset(), [0.0, 0.0, 0.0]),
                    up_down_angle: p.up_down_angle(),
                    use_node_rotation: p.use_node_rotation(),
                    closed: p.closed(),
                    movement_tracks_type: str_or(p.movement_tracks_type(), "history"),
                    is_walk_animation: p.is_walk_animation(),
                    enable_animation_blending: p.enable_animation_blending(),
                    idle_animation: p.idle_animation().unwrap_or_default().to_owned(),
                    walk_animation: p.walk_animation().unwrap_or_default().to_owned(),
                    walk_speed_threshold: p.walk_speed_threshold(),
                    run_animation: p.run_animation().unwrap_or_default().to_owned(),
                    run_speed_threshold: p.run_speed_threshold(),
                }),
            }
        }
        doc_wire::TwinNodePayload::NodeLayerAnimationPayload => {
            // SAFETY: FlatBuffers verifier checked union tag against table.
            let p = unsafe { doc_wire::NodeLayerAnimationPayload::init_from_table(t) };
            let select_mode = match p.select_mode() {
                doc_wire::TwinLayerSelectAnimMode::DrawerPull => {
                    TwinLayerSelectAnimMode::DrawerPull
                }
                _ => TwinLayerSelectAnimMode::VerticalLift,
            };
            let easing = match p.easing() {
                doc_wire::TwinEasingKind::None => TwinEasingKind::None,
                doc_wire::TwinEasingKind::ExpIn => TwinEasingKind::ExpIn,
                doc_wire::TwinEasingKind::ExpInOut => TwinEasingKind::ExpInOut,
                _ => TwinEasingKind::ExpOut,
            };
            TwinNodePayload::LayerAnimation {
                target_building_id: p.target_building_id().unwrap_or_default().to_owned(),
                expand_speed: p.expand_speed(),
                collapse_speed: p.collapse_speed(),
                expand_distance: p.expand_distance(),
                select_mode,
                select_speed: p.select_speed(),
                reset_speed: p.reset_speed(),
                easing,
                select_distance: p.select_distance(),
                ext: Box::new(TwinLayerAnimationExt {
                    enable: p.enable(),
                    allow_click: p.allow_click(),
                    click_anim_enabled: p.click_anim_enabled(),
                    floor_bindings: read_str_vec(p.floor_bindings()),
                    pull_distance_xz: r_vec2(p.pull_distance_xz(), [0.0, 6.0]),
                    lift_easing_name: str_or(p.lift_easing_name(), "Cubic.easeIn"),
                    pull_easing_name: str_or(p.pull_easing_name(), "Cubic.easeOut"),
                    push_easing_name: str_or(p.push_easing_name(), "Cubic.easeOut"),
                    relationship_field: p.relationship_field().unwrap_or_default().to_owned(),
                    relationship_values: read_str_vec(p.relationship_values()),
                }),
            }
        }
        doc_wire::TwinNodePayload::NodeExplodeAnimationPayload => {
            // SAFETY: FlatBuffers verifier checked union tag against table.
            let p = unsafe { doc_wire::NodeExplodeAnimationPayload::init_from_table(t) };
            TwinNodePayload::ExplodeAnimation {
                target_group_id: p.target_group_id().unwrap_or_default().to_owned(),
                explode_speed: p.explode_speed(),
                gather_speed: p.gather_speed(),
                distance_factor: p.distance_factor(),
                ext: Box::new(TwinExplodeAnimationExt {
                    fragment_bindings: read_str_vec(p.fragment_bindings()),
                    explode_easing_name: str_or(p.explode_easing_name(), "none"),
                    gather_easing_name: str_or(p.gather_easing_name(), "none"),
                }),
            }
        }
        doc_wire::TwinNodePayload::NodeCarouselAnimationPayload => {
            // SAFETY: FlatBuffers verifier checked union tag against table.
            let p = unsafe { doc_wire::NodeCarouselAnimationPayload::init_from_table(t) };
            let groups = p
                .groups()
                .map(|gs| {
                    gs.iter()
                        .map(|g| TwinCarouselGroup {
                            target_node_ids: read_str_vec(g.target_node_ids()),
                            perspective_kind: g.perspective_kind(),
                            perspective_values: g
                                .perspective_values()
                                .map(|vs| vs.iter().collect())
                                .unwrap_or_default(),
                        })
                        .collect()
                })
                .unwrap_or_default();
            TwinNodePayload::CarouselAnimation {
                target_node_ids: read_str_vec(p.target_node_ids()),
                interval_sec: p.interval_sec(),
                duration_sec: p.duration_sec(),
                loop_anim: p.loop_anim(),
                playing: p.playing(),
                ext: Box::new(TwinCarouselAnimationExt {
                    switch_perspective: p.switch_perspective(),
                    select_camera_id: opt_non_empty(p.select_camera_id()),
                    groups,
                }),
            }
        }
        doc_wire::TwinNodePayload::NodeParticleSystemPayload => {
            // SAFETY: FlatBuffers verifier checked union tag against table.
            let p = unsafe { doc_wire::NodeParticleSystemPayload::init_from_table(t) };
            let emitter_shape = match p.emitter_shape() {
                doc_wire::TwinEmitterShape::Box => TwinEmitterShape::Box,
                doc_wire::TwinEmitterShape::Cone => TwinEmitterShape::Cone,
                doc_wire::TwinEmitterShape::Cylinder => TwinEmitterShape::Cylinder,
                doc_wire::TwinEmitterShape::Hemisphere => TwinEmitterShape::Hemisphere,
                doc_wire::TwinEmitterShape::Sphere => TwinEmitterShape::Sphere,
                _ => TwinEmitterShape::Point,
            };
            TwinNodePayload::ParticleSystem {
                use_gpu: p.use_gpu(),
                capacity: p.capacity(),
                texture_url: opt_non_empty(p.texture_url()),
                update_speed: p.update_speed(),
                gravity: r_vec3(p.gravity(), [0.0, 0.0, 0.0]),
                blend_mode: dec_alpha_blend(p.blend_mode()),
                emitter_shape,
                emit_rate: p.emit_rate(),
                min_power: p.min_power(),
                max_power: p.max_power(),
                min_size: p.min_size(),
                max_size: p.max_size(),
                min_life: p.min_life(),
                max_life: p.max_life(),
                color_start: str_or(p.color_start(), "#ffffff"),
                color_end: str_or(p.color_end(), "#ffffff00"),
                fluid_render: p.fluid_render(),
                ext: Box::new(TwinParticleSystemExt {
                    particle_role: p.particle_role(),
                    emitting: p.emitting(),
                    follow_mesh_id: opt_non_empty(p.follow_mesh_id()),
                    emit_mode: p.emit_mode(),
                    manual_emit_count: p.manual_emit_count(),
                    noise_strength: r_vec3(p.noise_strength(), [10.0, 10.0, 10.0]),
                    min_scale: r_vec2(p.min_scale(), [1.0, 1.0]),
                    max_scale: r_vec2(p.max_scale(), [1.0, 1.0]),
                    sprite_cell: r_vec2(p.sprite_cell(), [64.0, 64.0]),
                    cone_angle: p.cone_angle(),
                    cone_radius: p.cone_radius(),
                    cone_radius_range: p.cone_radius_range(),
                    cone_height_range: p.cone_height_range(),
                    emit_from_spawn_point_only: p.emit_from_spawn_point_only(),
                    direction_randomizer: p.direction_randomizer(),
                    pre_warm_cycles: p.pre_warm_cycles(),
                    min_initial_rotation: p.min_initial_rotation(),
                    max_initial_rotation: p.max_initial_rotation(),
                    is_billboard_based: p.is_billboard_based(),
                    billboard_mode: str_or(p.billboard_mode(), "always"),
                    fluid_color: str_or(p.fluid_color(), "#D0D2D7"),
                    color_dead: str_or(p.color_dead(), "#00000000"),
                }),
            }
        }
        doc_wire::TwinNodePayload::NodeSpotLightPayload => {
            // SAFETY: FlatBuffers verifier checked union tag against table.
            let p = unsafe { doc_wire::NodeSpotLightPayload::init_from_table(t) };
            TwinNodePayload::SpotLight {
                enabled: p.enabled(),
                night_only: p.night_only(),
                intensity: p.intensity(),
                volumetric_god_ray: p.volumetric_god_ray(),
                shadow_strength: p.shadow_strength(),
                color: str_or(p.color(), "#ffffff"),
                range_m: p.range_m(),
                light_radius: p.light_radius(),
                cone_radius: p.cone_radius(),
                direction: r_vec3(p.direction(), [0.0, -1.0, 0.0]),
            }
        }
        doc_wire::TwinNodePayload::NodePointLightPayload => {
            // SAFETY: FlatBuffers verifier checked union tag against table.
            let p = unsafe { doc_wire::NodePointLightPayload::init_from_table(t) };
            TwinNodePayload::PointLight {
                enabled: p.enabled(),
                night_only: p.night_only(),
                intensity: p.intensity(),
                volumetric_god_ray: p.volumetric_god_ray(),
                shadow_strength: p.shadow_strength(),
                color: str_or(p.color(), "#ffffff"),
                range_m: p.range_m(),
            }
        }
        doc_wire::TwinNodePayload::NodeVolumetricCloudPayload => {
            // SAFETY: FlatBuffers verifier checked union tag against table.
            let p = unsafe { doc_wire::NodeVolumetricCloudPayload::init_from_table(t) };
            TwinNodePayload::VolumetricCloud {
                enabled: p.enabled(),
                cloud_speed: p.cloud_speed(),
                cloud_density: p.cloud_density(),
                cloud_scale: p.cloud_scale(),
                cloud_color: str_or(p.cloud_color(), "#8fbbff66"),
            }
        }
        doc_wire::TwinNodePayload::NodePanoramaPayload => {
            // SAFETY: FlatBuffers verifier checked union tag against table.
            let p = unsafe { doc_wire::NodePanoramaPayload::init_from_table(t) };
            TwinNodePayload::Panorama {
                enabled: p.enabled(),
                texture_mode: str_or(p.texture_mode(), "single"),
                media_type: str_or(p.media_type(), "image"),
                preset_id: str_or(p.preset_id(), "clear"),
                texture_url: opt_non_empty(p.texture_url()),
                video_url: opt_non_empty(p.video_url()),
                cube_faces: [
                    opt_non_empty(p.cube_px()),
                    opt_non_empty(p.cube_py()),
                    opt_non_empty(p.cube_pz()),
                    opt_non_empty(p.cube_nx()),
                    opt_non_empty(p.cube_ny()),
                    opt_non_empty(p.cube_nz()),
                ],
                panorama_color: str_or(p.panorama_color(), "#ffffffff"),
                skybox_color: str_or(p.skybox_color(), "#000000"),
                intensity: if p.intensity().is_finite() {
                    p.intensity().clamp(0.0, 100.0)
                } else {
                    1.0
                },
                follow_camera_id: opt_non_empty(p.follow_camera_id()),
                allow_pick: p.allow_pick(),
            }
        }
        _ => {
            return Err(ProtocolError::Validation(
                "unrecognized TwinNodePayload union variant".into(),
            ));
        }
    };
    Ok(Some(out))
}

// ---------- SceneNode, TwinNodeExt, TwinSceneDocument ----------

fn encode_scene_node<'a>(
    fbb: &mut FlatBufferBuilder<'a>,
    n: &TwinSceneNode,
) -> WIPOffset<doc_wire::TwinSceneNode<'a>> {
    let id = fbb.create_string(&n.id);
    let name = fbb.create_string(&n.name);
    let parent_id = create_opt_str(fbb, n.parent_id.as_deref());
    let highlight_color = create_opt_str(fbb, n.highlight_color.as_deref());
    let pos = w_vec3(n.position);
    let rot = w_vec3(n.rotation_deg);
    let scl = w_vec3(n.scale);
    let independent_origin = n.independent_origin.as_ref().map(|io| {
        doc_wire::TwinIndependentOrigin::create(
            fbb,
            &doc_wire::TwinIndependentOriginArgs {
                enabled: io.enabled,
                lon: io.lon,
                lat: io.lat,
                alt: io.alt,
            },
        )
    });
    let material_id = create_opt_str(fbb, n.material_id.as_deref());
    let popup = n.popup.as_ref().map(|p| {
        let pu = create_opt_str(fbb, p.panel_uid.as_deref());
        let sz = w_vec2(p.size);
        let ofs = w_vec3(p.offset);
        doc_wire::TwinNodePopup::create(
            fbb,
            &doc_wire::TwinNodePopupArgs {
                enabled: p.enabled,
                panel_uid: pu,
                mode: enc_popup_mode(p.mode),
                size: Some(&sz),
                offset: Some(&ofs),
                has_face_mode: p.face_mode.is_some(),
                face_mode: p
                    .face_mode
                    .map_or(doc_wire::TwinFaceCameraMode::None, enc_face_camera),
                show_mode: enc_popup_show(p.show_mode),
                sync_hover_click: p.sync_hover_click,
            },
        )
    });
    let distance_check = n.distance_check.as_ref().map(|d| {
        let cid = create_opt_str(fbb, d.camera_id.as_deref());
        doc_wire::TwinDistanceCheck::create(
            fbb,
            &doc_wire::TwinDistanceCheckArgs {
                enabled: d.enabled,
                near_m: d.near_m,
                far_m: d.far_m,
                camera_id: cid,
            },
        )
    });
    let children = create_str_vec(fbb, &n.children);
    let (payload_type, payload) = match &n.payload {
        Some(p) => {
            let (pt, po) = encode_node_payload(fbb, p);
            (pt, Some(po))
        }
        None => (doc_wire::TwinNodePayload::NONE, None),
    };
    let extra_props = encode_extra_props(fbb, &n.extra_props);
    let physics = n.physics.as_ref().map(|ph| {
        let shp = create_opt_str(fbb, Some(ph.shape.as_str()));
        doc_wire::TwinPhysicsConfig::create(
            fbb,
            &doc_wire::TwinPhysicsConfigArgs {
                enabled: ph.enabled,
                dynamic: ph.dynamic,
                disable_sync: ph.disable_sync,
                mass: ph.mass,
                shape: shp,
            },
        )
    });
    let constraint = n.constraint.as_ref().map(|co| {
        let ct = create_opt_str(fbb, Some(co.constraint_type.as_str()));
        let ba = create_opt_str(fbb, Some(co.body_a_node_id.as_str()));
        let bb = create_opt_str(fbb, Some(co.body_b_node_id.as_str()));
        doc_wire::TwinConstraintConfig::create(
            fbb,
            &doc_wire::TwinConstraintConfigArgs {
                constraint_type: ct,
                body_a_node_id: ba,
                body_b_node_id: bb,
                min_angle_deg: co.min_angle_deg,
                max_angle_deg: co.max_angle_deg,
                distance: co.distance,
                enabled: co.enabled,
            },
        )
    });
    doc_wire::TwinSceneNode::create(
        fbb,
        &doc_wire::TwinSceneNodeArgs {
            id: Some(id),
            name: Some(name),
            parent_id,
            kind: enc_node_kind(n.kind),
            visible: n.visible,
            night_only: n.night_only,
            selectable: n.selectable,
            highlight_on_pick: n.highlight_on_pick,
            highlight_color,
            position: Some(&pos),
            rotation_deg: Some(&rot),
            scale: Some(&scl),
            independent_origin,
            material_id,
            cast_shadows: n.cast_shadows,
            receive_shadows: n.receive_shadows,
            opacity: n.opacity,
            collision: n.collision,
            popup,
            distance_check,
            frustum_check: n.frustum_check,
            children,
            payload_type,
            payload,
            extra_props,
            physics,
            constraint,
        },
    )
}

fn decode_scene_node(w: doc_wire::TwinSceneNode<'_>) -> Result<TwinSceneNode, ProtocolError> {
    Ok(TwinSceneNode {
        id: w.id().to_owned(),
        name: w.name().unwrap_or_default().to_owned(),
        parent_id: opt_non_empty(w.parent_id()),
        kind: dec_node_kind(w.kind()),
        visible: w.visible(),
        night_only: w.night_only(),
        selectable: w.selectable(),
        highlight_on_pick: w.highlight_on_pick(),
        highlight_color: opt_non_empty(w.highlight_color()),
        position: r_vec3(w.position(), [0.0, 0.0, 0.0]),
        rotation_deg: r_vec3(w.rotation_deg(), [0.0, 0.0, 0.0]),
        scale: r_vec3(w.scale(), [1.0, 1.0, 1.0]),
        independent_origin: w.independent_origin().map(|io| TwinIndependentOrigin {
            enabled: io.enabled(),
            lon: io.lon(),
            lat: io.lat(),
            alt: io.alt(),
        }),
        material_id: opt_non_empty(w.material_id()),
        cast_shadows: w.cast_shadows(),
        receive_shadows: w.receive_shadows(),
        opacity: w.opacity(),
        collision: w.collision(),
        popup: w.popup().map(|p| TwinNodePopup {
            enabled: p.enabled(),
            panel_uid: opt_non_empty(p.panel_uid()),
            mode: dec_popup_mode(p.mode()),
            size: r_vec2(p.size(), [280.0, 160.0]),
            offset: r_vec3(p.offset(), [0.0, 1.5, 0.0]),
            face_mode: p.has_face_mode().then(|| dec_face_camera(p.face_mode())),
            show_mode: dec_popup_show(p.show_mode()),
            sync_hover_click: p.sync_hover_click(),
        }),
        distance_check: w.distance_check().map(|d| TwinDistanceCheck {
            enabled: d.enabled(),
            near_m: d.near_m(),
            far_m: d.far_m(),
            camera_id: opt_non_empty(d.camera_id()),
        }),
        frustum_check: w.frustum_check(),
        children: read_str_vec(w.children()),
        payload: decode_node_payload(w.payload_type(), w.payload())?,
        extra_props: decode_extra_props(w.extra_props())?,
        physics: w.physics().map(|ph| TwinPhysicsConfig {
            enabled: ph.enabled(),
            dynamic: ph.dynamic(),
            disable_sync: ph.disable_sync(),
            mass: ph.mass(),
            shape: str_or(ph.shape(), "box"),
        }),
        constraint: w.constraint().map(|co| TwinConstraintConfig {
            constraint_type: str_or(co.constraint_type(), "hinge"),
            body_a_node_id: co.body_a_node_id().unwrap_or_default().to_owned(),
            body_b_node_id: co.body_b_node_id().unwrap_or_default().to_owned(),
            min_angle_deg: co.min_angle_deg(),
            max_angle_deg: co.max_angle_deg(),
            distance: co.distance(),
            enabled: co.enabled(),
        }),
    })
}

pub(crate) fn encode_node_ext<'a>(
    fbb: &mut FlatBufferBuilder<'a>,
    ext: &TwinNodeExt,
) -> WIPOffset<doc_wire::TwinNodeExt<'a>> {
    let mat = create_opt_str(fbb, ext.material_id.as_deref());
    let (payload_type, payload) = match &ext.payload {
        Some(p) => {
            let (pt, po) = encode_node_payload(fbb, p);
            (pt, Some(po))
        }
        None => (doc_wire::TwinNodePayload::NONE, None),
    };
    let extra_props = encode_extra_props(fbb, &ext.extra_props);
    doc_wire::TwinNodeExt::create(
        fbb,
        &doc_wire::TwinNodeExtArgs {
            has_node_kind: ext.node_kind.is_some(),
            node_kind: ext
                .node_kind
                .map_or(doc_wire::TwinNodeKind::TransformGroup, enc_node_kind),
            material_id: mat,
            payload_type,
            payload,
            extra_props,
        },
    )
}

pub(crate) fn decode_node_ext(w: doc_wire::TwinNodeExt<'_>) -> Result<TwinNodeExt, ProtocolError> {
    let ext = TwinNodeExt {
        node_kind: w.has_node_kind().then(|| dec_node_kind(w.node_kind())),
        material_id: opt_non_empty(w.material_id()),
        payload: decode_node_payload(w.payload_type(), w.payload())?,
        extra_props: decode_extra_props(w.extra_props())?,
    };
    validate_node_ext(&ext)?;
    Ok(ext)
}

pub(crate) fn encode_twin_scene_doc<'a>(
    fbb: &mut FlatBufferBuilder<'a>,
    doc: &TwinSceneDocument,
) -> WIPOffset<doc_wire::TwinSceneDocument<'a>> {
    let scene_settings = encode_scene_settings(fbb, &doc.scene_settings);
    let sky = encode_sky_settings(fbb, &doc.sky);
    let cam_offs: Vec<_> = doc.cameras.iter().map(|c| encode_camera(fbb, c)).collect();
    let cameras = fbb.create_vector(&cam_offs);
    let mat_offs: Vec<_> = doc
        .materials
        .iter()
        .map(|m| encode_material(fbb, m))
        .collect();
    let materials = fbb.create_vector(&mat_offs);
    let node_offs: Vec<_> = doc
        .nodes
        .iter()
        .map(|n| encode_scene_node(fbb, n))
        .collect();
    let nodes = fbb.create_vector(&node_offs);
    let int_offs: Vec<_> = doc
        .interactions
        .iter()
        .map(|r| {
            let id = fbb.create_string(&r.id);
            let name = create_opt_str(fbb, r.name.as_deref());
            let trigger = fbb.create_string(&r.trigger);
            let tnid = create_opt_str(fbb, r.target_node_id.as_deref());
            let action = fbb.create_string(&r.action);
            let target = fbb.create_string(&r.target);
            let ev = create_opt_str(fbb, r.event_name.as_deref());
            let ap = create_opt_str(fbb, r.action_payload.as_deref());
            let ord = create_opt_str(fbb, r.order.as_deref());
            let dc = create_opt_str(fbb, r.data_condition_id.as_deref());
            let ts = create_opt_str(fbb, r.target_state_id.as_deref());
            doc_wire::TwinInteractionRule::create(
                fbb,
                &doc_wire::TwinInteractionRuleArgs {
                    id: Some(id),
                    name,
                    enabled: r.enabled,
                    trigger: Some(trigger),
                    target_node_id: tnid,
                    action: Some(action),
                    target: Some(target),
                    event_name: ev,
                    action_payload: ap,
                    delay_ms: r.delay_ms,
                    order: ord,
                    data_condition_id: dc,
                    target_state_id: ts,
                    has_trigger_threshold: r.trigger_threshold.is_some_and(|v| v.is_finite()),
                    trigger_threshold: r.trigger_threshold.filter(|v| v.is_finite()).unwrap_or(0.0),
                },
            )
        })
        .collect();
    let interactions = fbb.create_vector(&int_offs);
    let db_offs: Vec<_> = doc
        .data_bindings
        .iter()
        .map(|b| {
            let id = fbb.create_string(&b.id);
            let tnid = fbb.create_string(&b.target_node_id);
            let sid = create_opt_str(fbb, b.source_id.as_deref());
            let fm_offs: Vec<_> = b
                .field_map
                .iter()
                .map(|(k, v)| {
                    let ko = fbb.create_string(k);
                    let vo = fbb.create_string(v);
                    doc_wire::TwinFieldMapEntry::create(
                        fbb,
                        &doc_wire::TwinFieldMapEntryArgs {
                            key: Some(ko),
                            value: Some(vo),
                        },
                    )
                })
                .collect();
            let fm = fbb.create_vector(&fm_offs);
            let ms = create_opt_str(fbb, b.micro_script.as_deref());
            doc_wire::TwinDataBinding::create(
                fbb,
                &doc_wire::TwinDataBindingArgs {
                    id: Some(id),
                    target_node_id: Some(tnid),
                    mode: enc_binding_mode(b.mode),
                    source_id: sid,
                    field_map: Some(fm),
                    tween_ms: b.tween_ms,
                    micro_script: ms,
                },
            )
        })
        .collect();
    let data_bindings = fbb.create_vector(&db_offs);
    let ext_offs: Vec<_> = doc
        .extensions
        .iter()
        .map(|e| {
            let id = fbb.create_string(&e.id);
            let tnid = create_opt_str(fbb, e.target_node_id.as_deref());
            let name = fbb.create_string(&e.name);
            let code = fbb.create_string(&e.code);
            doc_wire::TwinExtensionScript::create(
                fbb,
                &doc_wire::TwinExtensionScriptArgs {
                    id: Some(id),
                    target_node_id: tnid,
                    name: Some(name),
                    enabled: e.enabled,
                    code: Some(code),
                },
            )
        })
        .collect();
    let extensions = fbb.create_vector(&ext_offs);
    doc_wire::TwinSceneDocument::create(
        fbb,
        &doc_wire::TwinSceneDocumentArgs {
            schema_version: doc.schema_version,
            scene_settings: Some(scene_settings),
            sky: Some(sky),
            cameras: Some(cameras),
            materials: Some(materials),
            nodes: Some(nodes),
            cuboids: None,
            interactions: Some(interactions),
            data_bindings: Some(data_bindings),
            extensions: Some(extensions),
        },
    )
}

pub(crate) fn decode_twin_scene_doc(
    w: doc_wire::TwinSceneDocument<'_>,
) -> Result<TwinSceneDocument, ProtocolError> {
    let schema_version = w.schema_version();
    if !matches!(schema_version, 1 | 2) {
        return Err(ProtocolError::Validation(format!(
            "unsupported twin_scene schemaVersion {schema_version}"
        )));
    }
    let nodes = w
        .nodes()
        .map(|ns| {
            ns.iter()
                .map(decode_scene_node)
                .collect::<Result<Vec<_>, _>>()
        })
        .transpose()?
        .unwrap_or_default();
    let mut doc = TwinSceneDocument {
        schema_version,
        scene_settings: w.scene_settings().map_or_else(
            || TwinSceneSettings {
                background: None,
                ..TwinSceneSettings::default()
            },
            decode_scene_settings,
        ),
        sky: w
            .sky()
            .map_or_else(TwinSkySettings::default, decode_sky_settings),
        cameras: w
            .cameras()
            .map(|cs| cs.iter().map(decode_camera).collect())
            .unwrap_or_default(),
        materials: w
            .materials()
            .map(|ms| {
                ms.iter()
                    .map(decode_material)
                    .collect::<Result<Vec<_>, _>>()
            })
            .transpose()?
            .unwrap_or_default(),
        nodes,
        cuboids: w
            .cuboids()
            .map(|cs| {
                cs.iter()
                    .map(|c| TwinLegacyCuboid {
                        id: opt_non_empty(c.id()),
                        name: opt_non_empty(c.name()),
                        category: opt_non_empty(c.category()),
                        preset_id: opt_non_empty(c.preset_id()),
                        center: r_vec3(c.center(), [0.0, 0.0, 0.0]),
                        size: r_vec3(c.size(), [1.0, 1.0, 1.0]),
                        color: c
                            .color()
                            .map_or([0.0, 0.54, 1.0], |col| [col.r(), col.g(), col.b()]),
                        rotation: c.has_rotation().then(|| c.rotation()),
                        opacity: c.has_opacity().then(|| c.opacity()),
                    })
                    .collect()
            })
            .unwrap_or_default(),
        interactions: w
            .interactions()
            .map(|rs| {
                rs.iter()
                    .map(|r| TwinInteractionRule {
                        id: r.id().to_owned(),
                        name: opt_non_empty(r.name()),
                        enabled: r.enabled(),
                        trigger: str_or(r.trigger(), "objectClick"),
                        target_node_id: opt_non_empty(r.target_node_id()),
                        action: str_or(r.action(), "emit-event"),
                        target: r.target().unwrap_or_default().to_owned(),
                        event_name: opt_non_empty(r.event_name()),
                        action_payload: opt_non_empty(r.action_payload()),
                        delay_ms: r.delay_ms(),
                        order: opt_non_empty(r.order()),
                        data_condition_id: opt_non_empty(r.data_condition_id()),
                        target_state_id: opt_non_empty(r.target_state_id()),
                        trigger_threshold: r.has_trigger_threshold().then(|| r.trigger_threshold()),
                    })
                    .collect()
            })
            .unwrap_or_default(),
        data_bindings: w
            .data_bindings()
            .map(|dbs| {
                dbs.iter()
                    .map(|b| TwinDataBinding {
                        id: b.id().to_owned(),
                        target_node_id: b.target_node_id().unwrap_or_default().to_owned(),
                        mode: dec_binding_mode(b.mode()),
                        source_id: opt_non_empty(b.source_id()),
                        field_map: b
                            .field_map()
                            .map(|fm| {
                                fm.iter()
                                    .map(|e| (e.key().to_owned(), e.value().to_owned()))
                                    .collect()
                            })
                            .unwrap_or_default(),
                        tween_ms: b.tween_ms(),
                        micro_script: opt_non_empty(b.micro_script()),
                    })
                    .collect()
            })
            .unwrap_or_default(),
        extensions: w
            .extensions()
            .map(|exts| {
                exts.iter()
                    .map(|e| TwinExtensionScript {
                        id: e.id().to_owned(),
                        target_node_id: opt_non_empty(e.target_node_id()),
                        name: e.name().unwrap_or_default().to_owned(),
                        enabled: e.enabled(),
                        code: e.code().unwrap_or_default().to_owned(),
                    })
                    .collect()
            })
            .unwrap_or_default(),
        mercator_clamped: false,
    };
    if doc.cuboids.iter().any(|cuboid| {
        !cuboid.center.into_iter().all(f32::is_finite)
            || !cuboid
                .size
                .into_iter()
                .all(|dim| dim.is_finite() && dim > 0.0)
            || !cuboid
                .color
                .into_iter()
                .all(|channel| (0.0..=1.0).contains(&channel))
            || cuboid.rotation.is_some_and(|angle| !angle.is_finite())
            || cuboid
                .opacity
                .is_some_and(|alpha| !(0.0..=1.0).contains(&alpha))
    }) {
        return Err(ProtocolError::Validation(
            "legacy twin_scene cuboid geometry, color, or style is invalid".to_owned(),
        ));
    }
    digitaltwin_scene::clamp_twin_web_mercator_bounds(&mut doc);
    Ok(doc)
}

// ---------- Symmetric Bounds & URL Validation ----------

pub(crate) fn has_unsafe_uri_scheme(raw: &str) -> bool {
    let compact: String = raw
        .chars()
        .filter(|c| !c.is_ascii_control() && !c.is_ascii_whitespace())
        .map(|c| c.to_ascii_lowercase())
        .collect();
    compact.starts_with("javascript:")
        || compact.starts_with("vbscript:")
        || compact.starts_with("file:")
        || compact.starts_with("data:text/")
        || compact.starts_with("data:application/javascript")
        || compact.starts_with("data:image/svg")
}

/// Validates a `builtin://` engine resource URI against a strict relative-slug allowlist.
#[must_use]
pub fn is_safe_builtin_uri(raw: &str) -> bool {
    if !raw
        .get(..10)
        .is_some_and(|head| head.eq_ignore_ascii_case("builtin://"))
    {
        return false;
    }
    let slug = &raw[10..];
    let mut chars = slug.chars();
    let Some(first) = chars.next() else {
        return false;
    };
    first.is_ascii_alphanumeric()
        && chars.all(|c| c.is_ascii_alphanumeric() || matches!(c, '.' | '_' | '/' | '-'))
        && !slug
            .split('/')
            .any(|seg| seg.is_empty() || seg == "." || seg == "..")
}

const MAX_RASTER_DATA_URI_BYTES: usize = 4 * 1024 * 1024;
const RASTER_DATA_IMAGE_BASE64_PREFIXES: &[&str] = &[
    "data:image/png;base64,",
    "data:image/jpeg;base64,",
    "data:image/jpg;base64,",
    "data:image/webp;base64,",
    "data:image/gif;base64,",
    "data:image/avif;base64,",
    "data:image/bmp;base64,",
];

fn starts_with_ignore_ascii_case(haystack: &str, prefix: &str) -> bool {
    haystack
        .get(..prefix.len())
        .is_some_and(|head| head.eq_ignore_ascii_case(prefix))
}

/// Validates a `data:image/` URI against the safe raster MIME allowlist (`png`, `jpeg`, `jpg`,
/// `webp`, `gif`, `avif`, `bmp`), exact `;base64,` header, O(N) RFC 4648 padded base64 payload,
/// and the 4 MiB byte cap.
#[must_use]
pub fn is_safe_raster_data_image_uri(raw: &str) -> bool {
    if raw.is_empty()
        || raw.len() > MAX_RASTER_DATA_URI_BYTES
        || raw.chars().any(char::is_control)
        || raw != raw.trim()
        || raw.contains('\\')
    {
        return false;
    }
    let Some(prefix) = RASTER_DATA_IMAGE_BASE64_PREFIXES
        .iter()
        .find(|&&p| starts_with_ignore_ascii_case(raw, p))
    else {
        return false;
    };
    let payload = &raw[prefix.len()..];
    if payload.len() < 4 || !payload.len().is_multiple_of(4) {
        return false;
    }
    let mut pad_count = 0_u8;
    for byte in payload.bytes() {
        if byte == b'=' {
            pad_count += 1;
            if pad_count > 2 {
                return false;
            }
        } else {
            if pad_count > 0 {
                return false;
            }
            if !(byte.is_ascii_alphanumeric() || byte == b'+' || byte == b'/') {
                return false;
            }
        }
    }
    true
}

/// Validates an HTTP(S) authority (`[userinfo@]host[:port]`), rejecting encoded path/backslash
/// delimiters, control/whitespace chars, malformed ports or colons, and literal or `%2e`-encoded
/// dot segments in the host.
#[must_use]
pub fn is_safe_http_authority(authority: &str) -> bool {
    if authority.is_empty()
        || authority
            .chars()
            .any(|c| c.is_control() || c.is_whitespace())
        || authority.contains('\\')
        || authority.contains('/')
        || authority.contains('?')
        || authority.contains('#')
    {
        return false;
    }
    let lower_auth = authority.to_ascii_lowercase();
    if lower_auth.contains("%2f") || lower_auth.contains("%5c") {
        return false;
    }

    let host_port = if let Some((userinfo, hp)) = authority.rsplit_once('@') {
        if userinfo.is_empty() || hp.is_empty() {
            return false;
        }
        hp
    } else {
        authority
    };

    let host = if let Some(rest) = host_port.strip_prefix('[') {
        let Some((ipv6_host, after_bracket)) = rest.split_once(']') else {
            return false;
        };
        if ipv6_host.is_empty() || ipv6_host.contains('[') {
            return false;
        }
        if !after_bracket.is_empty() {
            let Some(port) = after_bracket.strip_prefix(':') else {
                return false;
            };
            if port.is_empty() || !port.bytes().all(|b| b.is_ascii_digit()) {
                return false;
            }
        }
        ipv6_host
    } else {
        if host_port.contains('[') || host_port.contains(']') {
            return false;
        }
        if let Some((h, port)) = host_port.split_once(':') {
            if port.contains(':') || port.is_empty() || !port.bytes().all(|b| b.is_ascii_digit()) {
                return false;
            }
            h
        } else {
            host_port
        }
    };

    let decoded_host = host.to_ascii_lowercase().replace("%2e", ".");
    !(decoded_host.is_empty()
        || decoded_host == "."
        || decoded_host == ".."
        || decoded_host.starts_with('.')
        || decoded_host.ends_with('.')
        || decoded_host.contains(".."))
}

fn has_traversal_segments(path: &str, reject_empty_segments: bool) -> bool {
    let base = path.split(['?', '#']).next().unwrap_or(path);
    let lower = base.to_ascii_lowercase();
    if lower.contains('\\') || lower.contains("%5c") {
        return true;
    }
    let normalized_slashes = lower.replace("%2f", "/");
    normalized_slashes.split('/').any(|seg| {
        if reject_empty_segments && seg.is_empty() {
            return true;
        }
        let decoded = seg.replace("%2e", ".");
        decoded == "." || decoded == ".."
    })
}

/// Returns `true` when `path` contains literal or URL-encoded (`.`, `..`, `%2e`, `%2f`, `%5c`) traversal segments.
#[must_use]
pub fn has_encoded_or_literal_traversal(path: &str) -> bool {
    has_traversal_segments(path, false)
}

pub(crate) fn has_unsafe_relative_segments(path: &str) -> bool {
    has_traversal_segments(path, true)
}

/// Validates URLs for media, monitor, and Scene3D streams, allowing `rtsp://`, `rtmp://`,
/// `ws://`, and `wss://` (including bare schema default placeholders) with safe authority
/// and no traversal, in addition to everything allowed by [`is_safe_url`].
#[must_use]
pub fn is_safe_media_stream_url(raw: &str) -> bool {
    if raw.is_empty() {
        return true;
    }
    if raw.chars().any(char::is_control)
        || raw != raw.trim()
        || has_unsafe_uri_scheme(raw)
        || raw.starts_with("//")
        || raw.contains('\\')
    {
        return false;
    }
    let lower = raw.to_ascii_lowercase();
    let stream_scheme_len = if lower.starts_with("rtsp://") || lower.starts_with("rtmp://") {
        Some(7)
    } else if lower.starts_with("wss://") {
        Some(6)
    } else if lower.starts_with("ws://") {
        Some(5)
    } else {
        None
    };
    if let Some(scheme_len) = stream_scheme_len {
        let after_scheme = &raw[scheme_len..];
        if after_scheme.is_empty() {
            return true;
        }
        let before_qf = after_scheme
            .split(['?', '#'])
            .next()
            .unwrap_or(after_scheme);
        if before_qf.is_empty() {
            return false;
        }
        return if let Some((authority, path)) = before_qf.split_once('/') {
            is_safe_http_authority(authority) && !has_encoded_or_literal_traversal(path)
        } else {
            is_safe_http_authority(before_qf)
        };
    }
    is_safe_url(raw)
}

/// Validates chart image/texture keys, allowing internal `data-wind:<slug>`,
/// `chart-texture:*`, and `chart-case:*` identifiers alongside [`is_safe_url`].
#[must_use]
pub fn is_safe_chart_texture_or_url(raw: &str) -> bool {
    if raw.is_empty() {
        return true;
    }
    if let Some(slug) = raw.strip_prefix("data-wind:") {
        return !slug.is_empty()
            && !slug.contains("..")
            && slug
                .bytes()
                .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'.' | b'_' | b'-'));
    }
    if let Some(rest) = raw.strip_prefix("chart-texture:") {
        return rest == "clear" || (!rest.is_empty() && rest.bytes().all(|b| b.is_ascii_digit()));
    }
    if let Some(rest) = raw.strip_prefix("chart-case:") {
        if matches!(
            rest,
            "violet-background" | "violet-frame" | "violet-icon" | "violet-divider"
        ) {
            return true;
        }
        if let Some(hex) = rest.strip_suffix(".webp") {
            return hex.len() == 64
                && hex
                    .bytes()
                    .all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b));
        }
        return false;
    }
    is_safe_url(raw)
}

/// Validates kit image/icon registry keys, allowing internal `::`-namespaced keys (e.g.
/// `"panel::bg"`) alongside [`is_safe_url`].
#[must_use]
pub fn is_safe_kit_image_key(raw: &str) -> bool {
    if is_safe_url(raw) {
        return true;
    }
    raw.contains("::")
        && !raw.contains("://")
        && !raw.chars().any(char::is_control)
        && raw == raw.trim()
        && !has_unsafe_uri_scheme(raw)
        && !has_unsafe_relative_segments(raw)
        && raw
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || matches!(b, b':' | b'.' | b'_' | b'-' | b'/'))
}

/// Validates a directory/prefix path or URL (such as `KitScene3d.base_assets_url` or
/// `KitOptFile.relative_dir`), allowing trailing `/` on relative paths while rejecting
/// unsafe schemes, control/whitespace padding, backslashes, and traversal.
#[must_use]
pub fn is_safe_dir_or_url(raw: &str) -> bool {
    if raw.is_empty() {
        return true;
    }
    if raw.chars().any(char::is_control)
        || raw != raw.trim()
        || has_unsafe_uri_scheme(raw)
        || raw.starts_with("//")
        || raw.contains('\\')
    {
        return false;
    }
    let trimmed_slash = raw.trim_end_matches('/');
    if trimmed_slash.is_empty() {
        return raw == "/";
    }
    if trimmed_slash == "." {
        return raw == "./";
    }
    is_safe_url(trimmed_slash)
}

/// Validates an asset, media, or external URL/key across `http(s)://`, `builtin://`,
/// `data:image/`, `blob:`, `dtmedia:`, root-relative `/...`, and opaque relative keys.
#[must_use]
pub fn is_safe_url(raw: &str) -> bool {
    if raw.is_empty() {
        return true;
    }
    if raw.chars().any(char::is_control)
        || raw != raw.trim()
        || has_unsafe_uri_scheme(raw)
        || raw.starts_with("//")
        || raw.contains('\\')
    {
        return false;
    }
    let lower = raw.to_ascii_lowercase();
    if lower.starts_with("builtin://") {
        return is_safe_builtin_uri(raw);
    }
    if lower.starts_with("https://") || lower.starts_with("http://") {
        let scheme_len = if lower.starts_with("https://") { 8 } else { 7 };
        let after_scheme = &raw[scheme_len..];
        let before_qf = after_scheme
            .split(['?', '#'])
            .next()
            .unwrap_or(after_scheme);
        if before_qf.is_empty() {
            return false;
        }
        return if let Some((authority, path)) = before_qf.split_once('/') {
            is_safe_http_authority(authority) && !has_encoded_or_literal_traversal(path)
        } else {
            is_safe_http_authority(before_qf)
        };
    }
    if lower.starts_with("data:image/") {
        return is_safe_raster_data_image_uri(raw);
    }
    if lower.starts_with("dt-media://") {
        let id = &raw[11..];
        return !id.is_empty()
            && id != "."
            && id != ".."
            && id
                .bytes()
                .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'.' | b'_' | b'-'));
    }
    if lower.starts_with("blob:") || lower.starts_with("dtmedia:") {
        return true;
    }
    if let Some(rest) = raw.strip_prefix('/') {
        return !rest.to_ascii_lowercase().starts_with("%2f")
            && !has_encoded_or_literal_traversal(rest);
    }
    if let Some(rest) = raw.strip_prefix("./") {
        return !rest.is_empty() && !has_unsafe_relative_segments(rest);
    }
    if raw.starts_with("../") {
        return false;
    }
    !raw.contains(':') && !has_unsafe_relative_segments(raw)
}

fn validate_opt_url(url: Option<&str>, label: &str) -> Result<(), ProtocolError> {
    if let Some(raw) = url
        && !is_safe_url(raw)
    {
        return Err(ProtocolError::Validation(format!(
            "{label} contains unsafe URL scheme"
        )));
    }
    Ok(())
}

fn is_valid_color(color: &str) -> bool {
    let trimmed = color.trim();
    if let Some(hex) = trimmed.strip_prefix('#') {
        return matches!(hex.len(), 3 | 4 | 6 | 8)
            && hex.bytes().all(|byte| byte.is_ascii_hexdigit());
    }
    let lower = trimmed.to_ascii_lowercase();
    (lower.starts_with("rgb(") || lower.starts_with("rgba(")) && lower.ends_with(')')
}

fn validate_opt_color(color: Option<&str>, label: &str) -> Result<(), ProtocolError> {
    if let Some(raw) = color
        && !raw.trim().is_empty()
        && !is_valid_color(raw)
    {
        return Err(ProtocolError::Validation(format!(
            "{label} has invalid color format"
        )));
    }
    Ok(())
}

fn valid_geo(lon: f64, lat: f64, alt: f64) -> bool {
    lon.is_finite()
        && (-180.0..=180.0).contains(&lon)
        && lat.is_finite()
        && (-90.0..=90.0).contains(&lat)
        && alt.is_finite()
        && (-12_000.0..=100_000.0).contains(&alt)
}

fn validate_payload_urls(payload: &TwinNodePayload, owner: &str) -> Result<(), ProtocolError> {
    match payload {
        TwinNodePayload::GltfModel { model_url, .. } => {
            validate_opt_url(Some(model_url), &format!("{owner}.model_url"))
        }
        TwinNodePayload::InstancedMesh {
            source_model_url, ..
        } => validate_opt_url(Some(source_model_url), &format!("{owner}.source_model_url")),
        TwinNodePayload::GisImagery { url_template, .. } => {
            validate_opt_url(url_template.as_deref(), &format!("{owner}.url_template"))
        }
        TwinNodePayload::GisTerrain { url, .. } => {
            validate_opt_url(url.as_deref(), &format!("{owner}.url"))
        }
        TwinNodePayload::GisVector { url, .. } => {
            validate_opt_url(Some(url), &format!("{owner}.url"))
        }
        TwinNodePayload::Tiles3d { tileset_url, .. } => {
            validate_opt_url(Some(tileset_url), &format!("{owner}.tileset_url"))
        }
        TwinNodePayload::Terrain { heightmap_url, .. } => {
            validate_opt_url(heightmap_url.as_deref(), &format!("{owner}.heightmap_url"))
        }
        TwinNodePayload::VegetationBrush { instances, .. } => {
            for inst in instances {
                validate_opt_url(
                    Some(&inst.model_url),
                    &format!("{owner}.instance.model_url"),
                )?;
            }
            Ok(())
        }
        TwinNodePayload::Marker { states, .. } => {
            for st in states {
                validate_opt_url(st.body_url.as_deref(), &format!("{owner}.state.body_url"))?;
            }
            Ok(())
        }
        TwinNodePayload::Flyline {
            base_texture_url,
            emissive_texture_url,
            ..
        }
        | TwinNodePayload::Fence {
            base_texture_url,
            emissive_texture_url,
            ..
        } => {
            validate_opt_url(
                base_texture_url.as_deref(),
                &format!("{owner}.base_texture_url"),
            )?;
            validate_opt_url(
                emissive_texture_url.as_deref(),
                &format!("{owner}.emissive_texture_url"),
            )
        }
        TwinNodePayload::Pipeline {
            base_texture_url,
            alpha_texture_url,
            emissive_texture_url,
            rough_metal_texture_url,
            ..
        } => {
            for u in [
                base_texture_url.as_deref(),
                alpha_texture_url.as_deref(),
                emissive_texture_url.as_deref(),
                rough_metal_texture_url.as_deref(),
            ] {
                validate_opt_url(u, &format!("{owner}.texture_url"))?;
            }
            Ok(())
        }
        TwinNodePayload::Streamer { texture_url, .. }
        | TwinNodePayload::Polygon { texture_url, .. }
        | TwinNodePayload::ParticleSystem { texture_url, .. } => {
            validate_opt_url(texture_url.as_deref(), &format!("{owner}.texture_url"))
        }
        TwinNodePayload::Heatmap {
            bump_texture_url,
            opacity_texture_url,
            ..
        } => {
            validate_opt_url(
                bump_texture_url.as_deref(),
                &format!("{owner}.bump_texture_url"),
            )?;
            validate_opt_url(
                opacity_texture_url.as_deref(),
                &format!("{owner}.opacity_texture_url"),
            )
        }
        TwinNodePayload::VideoFusion {
            video_url,
            alpha_map_url,
            hls_url,
            rtsp_url,
            ..
        } => {
            validate_opt_url(Some(video_url), &format!("{owner}.video_url"))?;
            validate_opt_url(alpha_map_url.as_deref(), &format!("{owner}.alpha_map_url"))?;
            validate_opt_url(hls_url.as_deref(), &format!("{owner}.hls_url"))?;
            if let Some(raw_rtsp) = rtsp_url.as_deref()
                && !raw_rtsp.is_empty()
            {
                let lower = raw_rtsp.to_ascii_lowercase();
                if lower.starts_with("rtsp://") || lower.starts_with("rtsps://") {
                    if raw_rtsp.chars().any(char::is_control)
                        || raw_rtsp != raw_rtsp.trim()
                        || raw_rtsp.contains('\\')
                    {
                        return Err(ProtocolError::Validation(format!(
                            "{owner}.rtsp_url contains unsafe URL characters"
                        )));
                    }
                } else {
                    validate_opt_url(Some(raw_rtsp), &format!("{owner}.rtsp_url"))?;
                }
            }
            Ok(())
        }
        TwinNodePayload::PathAnimation {
            passed_texture_url,
            unpassed_texture_url,
            ..
        } => {
            validate_opt_url(
                passed_texture_url.as_deref(),
                &format!("{owner}.passed_texture_url"),
            )?;
            validate_opt_url(
                unpassed_texture_url.as_deref(),
                &format!("{owner}.unpassed_texture_url"),
            )
        }
        TwinNodePayload::VolumetricCloud { cloud_color, .. } => {
            validate_opt_color(Some(cloud_color), &format!("{owner}.cloud_color"))
        }
        TwinNodePayload::Panorama {
            texture_url,
            video_url,
            cube_faces,
            panorama_color,
            skybox_color,
            ..
        } => {
            validate_opt_url(texture_url.as_deref(), &format!("{owner}.texture_url"))?;
            validate_opt_url(video_url.as_deref(), &format!("{owner}.video_url"))?;
            for (idx, face) in cube_faces.iter().enumerate() {
                validate_opt_url(face.as_deref(), &format!("{owner}.cube_face[{idx}]"))?;
            }
            validate_opt_color(Some(panorama_color), &format!("{owner}.panorama_color"))?;
            validate_opt_color(Some(skybox_color), &format!("{owner}.skybox_color"))
        }
        _ => Ok(()),
    }
}

pub(crate) fn is_url_prop_key(key: &str) -> bool {
    let k = key.to_ascii_lowercase();
    matches!(
        k.as_str(),
        "url" | "uri" | "src" | "href" | "path" | "warmupfile" | "warmup_file"
    ) || k.ends_with("url")
        || k.ends_with("uri")
        || k.ends_with("src")
        || k.ends_with("href")
        || k.ends_with("image")
        || k.ends_with("img")
        || k.ends_with("icon")
        || k.ends_with("logo")
        || k.ends_with("bg")
        || k.ends_with("texture")
        || k.ends_with("video")
        || k.contains("url")
}

fn validate_extra_prop_str(key: &str, val: &str, owner: &str) -> Result<(), ProtocolError> {
    if is_url_prop_key(key) {
        validate_opt_url(Some(val), &format!("{owner}.{key}"))?;
    } else if has_unsafe_uri_scheme(val) {
        return Err(ProtocolError::Validation(format!(
            "{owner}.{key} contains unsafe URI scheme"
        )));
    }
    Ok(())
}

fn validate_extra_prop_urls(
    props: &BTreeMap<String, TwinPropValue>,
    owner: &str,
) -> Result<(), ProtocolError> {
    for (key, value) in props {
        match value {
            TwinPropValue::Str(val) => validate_extra_prop_str(key, val, owner)?,
            TwinPropValue::StrList(items) => {
                for val in items {
                    validate_extra_prop_str(key, val, owner)?;
                }
            }
            _ => {}
        }
    }
    Ok(())
}

fn validate_fx_payload(payload: &TwinNodePayload, owner: &str) -> Result<(), ProtocolError> {
    match payload {
        TwinNodePayload::ExplodeAnimation {
            explode_speed,
            gather_speed,
            distance_factor,
            ..
        } => {
            if !explode_speed.is_finite()
                || !(0.0..=1_000.0).contains(explode_speed)
                || !gather_speed.is_finite()
                || !(0.0..=1_000.0).contains(gather_speed)
                || !distance_factor.is_finite()
                || !(0.0..=1_000.0).contains(distance_factor)
            {
                return Err(ProtocolError::Validation(format!(
                    "{owner} ExplodeAnimation parameters out of bounds"
                )));
            }
        }
        TwinNodePayload::CarouselAnimation {
            interval_sec,
            duration_sec,
            ext,
            ..
        } => {
            if !interval_sec.is_finite()
                || !(0.0..=3_600.0).contains(interval_sec)
                || !duration_sec.is_finite()
                || !(0.0..=300.0).contains(duration_sec)
                || !ext
                    .groups
                    .iter()
                    .all(|g| g.perspective_values.iter().all(|v| v.is_finite()))
            {
                return Err(ProtocolError::Validation(format!(
                    "{owner} CarouselAnimation parameters out of bounds"
                )));
            }
        }
        TwinNodePayload::PathAnimation {
            waypoints,
            trail_size,
            speed,
            start_frame,
            end_frame,
            ext,
            ..
        } => {
            if !waypoints.iter().all(|pt| {
                pt.iter()
                    .all(|v| v.is_finite() && v.abs() <= MAX_CAMERA_POS)
            }) || !trail_size.is_finite()
                || !(0.0..=1_000.0).contains(trail_size)
                || !speed.is_finite()
                || !(0.0..=1_000.0).contains(speed)
                || !start_frame.is_finite()
                || *start_frame < 0.0
                || !end_frame.is_finite()
                || *end_frame < *start_frame
                || !ext.passed_uv_scale.is_finite()
                || !ext.unpassed_uv_scale.is_finite()
                || !ext.trail_alpha.is_finite()
                || !(0.0..=1.0).contains(&ext.trail_alpha)
                || !ext.curve_smooth.is_finite()
                || !ext.offset.iter().all(|v| v.is_finite())
                || !ext.up_down_angle.is_finite()
                || !ext.walk_speed_threshold.is_finite()
                || !ext.run_speed_threshold.is_finite()
            {
                return Err(ProtocolError::Validation(format!(
                    "{owner} PathAnimation parameters out of bounds"
                )));
            }
        }
        TwinNodePayload::LayerAnimation {
            expand_speed,
            collapse_speed,
            expand_distance,
            select_speed,
            reset_speed,
            select_distance,
            ext,
            ..
        } => {
            if !expand_speed.is_finite()
                || !(0.0..=1_000.0).contains(expand_speed)
                || !collapse_speed.is_finite()
                || !(0.0..=1_000.0).contains(collapse_speed)
                || !expand_distance.is_finite()
                || !(0.0..=10_000.0).contains(expand_distance)
                || !select_speed.is_finite()
                || !(0.0..=1_000.0).contains(select_speed)
                || !reset_speed.is_finite()
                || !(0.0..=1_000.0).contains(reset_speed)
                || !select_distance.is_finite()
                || !(0.0..=10_000.0).contains(select_distance)
                || !ext.pull_distance_xz.iter().all(|v| v.is_finite())
            {
                return Err(ProtocolError::Validation(format!(
                    "{owner} LayerAnimation parameters out of bounds"
                )));
            }
        }
        TwinNodePayload::ParticleSystem {
            capacity,
            update_speed,
            gravity,
            emit_rate,
            min_power,
            max_power,
            min_size,
            max_size,
            min_life,
            max_life,
            color_start,
            color_end,
            ext,
            ..
        } => {
            if *capacity > 100_000
                || *emit_rate > 100_000
                || !update_speed.is_finite()
                || !(0.0..=100.0).contains(update_speed)
                || !gravity.iter().all(|v| v.is_finite() && v.abs() <= 10_000.0)
                || !min_power.is_finite()
                || !(0.0..=10_000.0).contains(min_power)
                || !max_power.is_finite()
                || !(0.0..=10_000.0).contains(max_power)
                || !min_size.is_finite()
                || !(0.0..=1_000.0).contains(min_size)
                || !max_size.is_finite()
                || !(0.0..=1_000.0).contains(max_size)
                || !min_life.is_finite()
                || !(0.0..=3_600.0).contains(min_life)
                || !max_life.is_finite()
                || !(0.0..=3_600.0).contains(max_life)
                || !ext.noise_strength.iter().all(|v| v.is_finite())
                || !ext.min_scale.iter().all(|v| v.is_finite())
                || !ext.max_scale.iter().all(|v| v.is_finite())
                || !ext.sprite_cell.iter().all(|v| v.is_finite())
                || !ext.cone_angle.is_finite()
                || !ext.cone_radius.is_finite()
                || !ext.cone_radius_range.is_finite()
                || !ext.cone_height_range.is_finite()
                || !ext.direction_randomizer.is_finite()
                || !ext.min_initial_rotation.is_finite()
                || !ext.max_initial_rotation.is_finite()
            {
                return Err(ProtocolError::Validation(format!(
                    "{owner} ParticleSystem parameters out of bounds"
                )));
            }
            validate_opt_color(Some(color_start), &format!("{owner}.color_start"))?;
            validate_opt_color(Some(color_end), &format!("{owner}.color_end"))?;
            validate_opt_color(Some(&ext.fluid_color), &format!("{owner}.fluid_color"))?;
            validate_opt_color(Some(&ext.color_dead), &format!("{owner}.color_dead"))?;
        }
        TwinNodePayload::Water {
            size_x,
            size_z,
            width_ratio,
            smoothness,
            points,
            ssr_thickness,
            ..
        } if !size_x.is_finite()
            || !(0.0..=MAX_CAMERA_POS).contains(size_x)
            || !size_z.is_finite()
            || !(0.0..=MAX_CAMERA_POS).contains(size_z)
            || !width_ratio.is_finite()
            || !(0.0..=1_000.0).contains(width_ratio)
            || !smoothness.is_finite()
            || !(0.0..=100.0).contains(smoothness)
            || !ssr_thickness.is_finite()
            || !(0.0..=10_000.0).contains(ssr_thickness)
            || !points.iter().all(|pt| {
                pt.iter()
                    .all(|v| v.is_finite() && v.abs() <= MAX_CAMERA_POS)
            }) =>
        {
            return Err(ProtocolError::Validation(format!(
                "{owner} Water parameters out of bounds"
            )));
        }
        _ => {}
    }
    Ok(())
}

fn validate_node_ext(ext: &TwinNodeExt) -> Result<(), ProtocolError> {
    if let Some(payload) = &ext.payload {
        validate_payload_urls(payload, "node_ext")?;
        validate_fx_payload(payload, "node_ext")?;
    }
    validate_extra_prop_urls(&ext.extra_props, "node_ext")
}

/// Validates a [`TwinSceneDocument`] for bounds, color formats, and safe asset URLs.
///
/// # Errors
/// Returns [`ProtocolError::Validation`] when any bound, count, color, or URL check fails.
pub fn validate_twin_scene_doc(doc: &TwinSceneDocument) -> Result<(), ProtocolError> {
    if doc.schema_version != 2 {
        return Err(ProtocolError::Validation(format!(
            "unsupported twin_scene schemaVersion {}",
            doc.schema_version
        )));
    }
    let ss = &doc.scene_settings;
    let origin = &ss.world_origin;
    if !valid_geo(origin.lon, origin.lat, origin.alt) {
        return Err(ProtocolError::Validation(
            "twin_scene worldOrigin coordinates out of bounds".into(),
        ));
    }
    for preset in &origin.presets {
        if !valid_geo(preset.lon, preset.lat, preset.alt) {
            return Err(ProtocolError::Validation(
                "twin_scene preset origin coordinates out of bounds".into(),
            ));
        }
    }
    if !ss.day_night.hour.is_finite()
        || !(0.0..=24.0).contains(&ss.day_night.hour)
        || !ss.day_night.cycle_minutes.is_finite()
        || !(0.001..=1440.0).contains(&ss.day_night.cycle_minutes)
    {
        return Err(ProtocolError::Validation(
            "twin_scene dayNight hour or cycle_minutes out of bounds".into(),
        ));
    }
    if !matches!(ss.quality.msaa_samples, 1 | 2 | 4 | 8)
        || !ss.quality.resolution_scale.is_finite()
        || !(0.1..=4.0).contains(&ss.quality.resolution_scale)
    {
        return Err(ProtocolError::Validation(
            "twin_scene quality msaa_samples or resolution_scale out of bounds".into(),
        ));
    }
    validate_opt_url(ss.quality.warmup_file.as_deref(), "quality.warmup_file")?;
    let pp = &ss.post_process;
    if !pp.contrast.is_finite()
        || !(0.0..=5.0).contains(&pp.contrast)
        || !pp.saturation.is_finite()
        || !(-100.0..=100.0).contains(&pp.saturation)
        || !pp.brightness.is_finite()
        || !(-100.0..=100.0).contains(&pp.brightness)
        || !pp.hue.is_finite()
        || !(0.0..=360.0).contains(&pp.hue)
        || !pp.hue_intensity.is_finite()
        || !(-100.0..=100.0).contains(&pp.hue_intensity)
        || !pp.exposure.value.is_finite()
        || pp.exposure.value < 0.0
        || !pp.bloom.weight.is_finite()
        || !(0.0..=10.0).contains(&pp.bloom.weight)
        || !pp.bloom.texture_ratio.is_finite()
        || !(0.0..=1.0).contains(&pp.bloom.texture_ratio)
        || !pp.bloom.kernel.is_finite()
        || !(0.0..=512.0).contains(&pp.bloom.kernel)
        || !pp.dof.factor.is_finite()
        || pp.dof.factor < 0.0
        || !pp.dof.focus_distance.is_finite()
        || pp.dof.focus_distance < 0.0
        || !pp.ao.ssao_strength.is_finite()
        || pp.ao.ssao_strength < 0.0
        || !pp.ao.ssao_radius.is_finite()
        || pp.ao.ssao_radius < 0.0
        || !pp.ao.gtao_max_distance.is_finite()
        || pp.ao.gtao_max_distance < 0.0
        || !pp.ao.gtao_dark_factor.is_finite()
        || pp.ao.gtao_dark_factor < 0.0
    {
        return Err(ProtocolError::Validation(
            "twin_scene postProcess parameters out of bounds".into(),
        ));
    }
    validate_opt_color(Some(&pp.vignette.color), "vignette.color")?;
    validate_opt_color(pp.bloom.tint.as_deref(), "bloom.tint")?;
    validate_opt_url(pp.color_grading.lut_url.as_deref(), "colorGrading.lut_url")?;
    validate_opt_url(
        ss.compass.background_image.as_deref(),
        "compass.background_image",
    )?;
    validate_opt_url(ss.compass.needle_image.as_deref(), "compass.needle_image")?;
    validate_opt_color(ss.background.as_deref(), "scene_settings.background")?;
    if !ss.plot_scale.is_finite() || !(0.01..=1000.0).contains(&ss.plot_scale) {
        return Err(ProtocolError::Validation(
            "twin_scene plot_scale out of bounds".into(),
        ));
    }

    let sky = &doc.sky;
    validate_opt_url(sky.hdri_url.as_deref(), "sky.hdri_url")?;
    validate_opt_url(sky.ibl.url.as_deref(), "sky.ibl.url")?;
    validate_opt_url(
        sky.clouds.density_map_url.as_deref(),
        "sky.clouds.density_map_url",
    )?;
    for tex_url in &sky.sky_textures_cluster {
        validate_opt_url(Some(tex_url), "sky.sky_textures_cluster")?;
    }
    validate_opt_color(sky.sky_color.as_deref(), "sky.sky_color")?;
    validate_opt_color(Some(&sky.sun.color), "sky.sun.color")?;
    validate_opt_color(
        sky.sun.sun_shadow_fill_light_color.as_deref(),
        "sky.sun.sun_shadow_fill_light_color",
    )?;
    validate_opt_color(Some(&sky.ambient.top_color), "sky.ambient.top_color")?;
    validate_opt_color(Some(&sky.ambient.bottom_color), "sky.ambient.bottom_color")?;
    if !sky.sky_alpha.is_finite()
        || !(0.0..=1.0).contains(&sky.sky_alpha)
        || !sky.lens_flare_intensity.is_finite()
        || !(0.0..=1.0).contains(&sky.lens_flare_intensity)
        || !sky.pick_distance.is_finite()
        || sky.pick_distance < 0.0
        || !sky.night_sky.starry.is_finite()
        || !(0.0..=1.0).contains(&sky.night_sky.starry)
        || !sky.night_sky.lunar_phase.is_finite()
        || !sky.night_sky.moon_scale.is_finite()
        || sky.night_sky.moon_scale <= 0.0
        || !sky.sun.intensity.is_finite()
        || !(0.0..=100_000.0).contains(&sky.sun.intensity)
        || !sky.sun.azimuth_deg.is_finite()
        || !(-360.0..=360.0).contains(&sky.sun.azimuth_deg)
        || !(1..=4).contains(&sky.sun.cascades)
        || !(128..=8192).contains(&sky.sun.shadow_resolution)
        || !sky.sun.shadow_strength.is_finite()
        || !(0.0..=10.0).contains(&sky.sun.shadow_strength)
        || !sky.sun.shadow_bias.is_finite()
        || !(0.0..=1.0).contains(&sky.sun.shadow_bias)
        || sky.sun.contact_shadows.step_count == 0
        || !sky.sun.contact_shadows.ray_length.is_finite()
        || sky.sun.contact_shadows.ray_length < 0.0
        || !sky.atmosphere.multi_scattering.is_finite()
        || sky.atmosphere.multi_scattering < 0.0
        || !sky.atmosphere.rayleigh_exponent.is_finite()
        || sky.atmosphere.rayleigh_exponent < 0.0
        || !sky.atmosphere.rayleigh_scale.is_finite()
        || sky.atmosphere.rayleigh_scale < 0.0
        || !sky.atmosphere.mie_exponent.is_finite()
        || sky.atmosphere.mie_exponent < 0.0
        || !sky.atmosphere.mie_scale.is_finite()
        || sky.atmosphere.mie_scale < 0.0
        || !sky.atmosphere.anisotropy.is_finite()
        || !(-1.0..=1.0).contains(&sky.atmosphere.anisotropy)
        || !sky.atmosphere.mie_absorption_scale.is_finite()
        || sky.atmosphere.mie_absorption_scale < 0.0
        || !sky
            .birds
            .position_range
            .iter()
            .all(|v| v.is_finite() && *v >= 0.0)
        || !sky.clouds.density.is_finite()
        || !(0.0..=1.0).contains(&sky.clouds.density)
        || !sky.clouds.coverage.is_finite()
        || !(0.0..=1.0).contains(&sky.clouds.coverage)
        || !sky.fog.density.is_finite()
        || !(0.0..=1.0).contains(&sky.fog.density)
        || !sky.weather.rain_intensity.is_finite()
        || !(0.0..=10.0).contains(&sky.weather.rain_intensity)
        || !sky.weather.snow_intensity.is_finite()
        || !(0.0..=10.0).contains(&sky.weather.snow_intensity)
    {
        return Err(ProtocolError::Validation(
            "twin_scene sky/weather parameters out of bounds".into(),
        ));
    }

    if doc.cameras.len() > MAX_V2_CAMERAS {
        return Err(ProtocolError::Validation(
            "twin_scene exceeds 64 cameras limit".into(),
        ));
    }
    for cam in &doc.cameras {
        if cam.id.trim().is_empty()
            || !cam
                .pose
                .position
                .into_iter()
                .chain(cam.pose.target)
                .all(|v| v.is_finite() && v.abs() <= MAX_CAMERA_POS)
            || cam.pose.position == cam.pose.target
            || !cam.ortho_width.is_none_or(|w| w.is_finite() && w > 0.0)
            || !cam.speed.is_finite()
            || cam.speed < 0.0
            || !cam.fov.is_finite()
            || !(0.01..=179.0).contains(&cam.fov)
            || !cam.near.is_finite()
            || cam.near <= 0.0
            || !cam.far.is_finite()
            || cam.far <= cam.near
            || !cam.follow_distance.is_finite()
            || cam.follow_distance < 0.0
            || !cam.view_size.is_finite()
            || !(0.01..=1.0).contains(&cam.view_size)
            || !cam.angular_speed.is_finite()
            || cam.angular_speed < 0.0
            || !cam.panning_speed.is_finite()
            || cam.panning_speed < 0.0
            || !cam.wheel_precision.is_finite()
            || cam.wheel_precision < 0.0
            || !cam.z_distance.iter().all(|v| v.is_finite())
            || cam.z_distance[0] <= 0.0
            || cam.z_distance[0] > cam.z_distance[1]
            || !cam.screen_offset.iter().all(|v| v.is_finite())
            || !cam.rotation_deg.iter().all(|v| v.is_finite())
            || !cam.perspective_vector.iter().all(|v| v.is_finite())
        {
            return Err(ProtocolError::Validation(format!(
                "twin_scene camera '{}' has invalid pose or frustum bounds",
                cam.id
            )));
        }
        for preset in &cam.presets {
            if !preset
                .position
                .into_iter()
                .chain(preset.target)
                .all(|v| v.is_finite() && v.abs() <= MAX_CAMERA_POS)
                || preset.position == preset.target
                || !preset.duration_sec.is_finite()
                || preset.duration_sec < 0.0
                || !preset
                    .fov
                    .is_none_or(|f| f.is_finite() && (0.01..=179.0).contains(&f))
            {
                return Err(ProtocolError::Validation(format!(
                    "twin_scene camera '{}' preset '{}' has invalid pose or duration_sec",
                    cam.id, preset.id
                )));
            }
        }
        for snap in &cam.fast3d_snapshots {
            for img_url in &snap.images {
                validate_opt_url(Some(img_url), "camera.fast3d_snapshots.images")?;
            }
        }
        validate_opt_url(cam.preset_avatar.as_deref(), "camera.preset_avatar")?;
        validate_opt_url(
            cam.light3d_prerender_url.as_deref(),
            "camera.light3d_prerender_url",
        )?;
    }

    if doc.materials.len() > MAX_V2_MATERIALS {
        return Err(ProtocolError::Validation(
            "twin_scene exceeds 512 materials limit".into(),
        ));
    }
    for mat in &doc.materials {
        if mat.id.trim().is_empty() {
            return Err(ProtocolError::Validation(
                "twin_scene material id must not be empty".into(),
            ));
        }
        if let Some(pbr) = &mat.pbr {
            if !pbr.ior.is_finite()
                || !(0.1..=5.0).contains(&pbr.ior)
                || !pbr.roughness.is_finite()
                || !(0.0..=1.0).contains(&pbr.roughness)
                || !pbr.metallic.is_finite()
                || !(0.0..=1.0).contains(&pbr.metallic)
                || !pbr.alpha.is_finite()
                || !(0.0..=1.0).contains(&pbr.alpha)
                || !pbr.alpha_cutoff.is_finite()
                || !(0.0..=1.0).contains(&pbr.alpha_cutoff)
            {
                return Err(ProtocolError::Validation(format!(
                    "twin_scene material '{}' PBR parameters out of bounds",
                    mat.id
                )));
            }
            validate_opt_color(Some(&pbr.albedo_color), "pbr.albedo_color")?;
            validate_opt_color(Some(&pbr.emissive_color), "pbr.emissive_color")?;
            validate_opt_color(Some(&pbr.reflectivity_color), "pbr.reflectivity_color")?;
            validate_opt_color(pbr.sss_color.as_deref(), "pbr.sss_color")?;
            for url in [
                pbr.albedo_texture_url.as_deref(),
                pbr.roughness_metallic_texture_url.as_deref(),
                pbr.normal_texture_url.as_deref(),
                pbr.emissive_texture_url.as_deref(),
                pbr.lightmap_texture_url.as_deref(),
                pbr.alpha_texture_url.as_deref(),
                pbr.ao_texture_url.as_deref(),
            ] {
                validate_opt_url(url, "material.texture_url")?;
            }
        }
        if let Some(water) = &mat.water {
            validate_opt_color(Some(&water.refraction_color), "water.refraction_color")?;
            validate_opt_color(Some(&water.scatter_color), "water.scatter_color")?;
            validate_opt_url(water.flow_map_url.as_deref(), "water.flow_map_url")?;
        }
        if let Some(ao) = &mat.ao_region
            && (!ao.intensity.is_finite()
                || ao.intensity < 0.0
                || !ao.radius.is_finite()
                || ao.radius <= 0.0
                || !ao.center.into_iter().chain(ao.size).all(f32::is_finite))
        {
            return Err(ProtocolError::Validation(format!(
                "twin_scene material '{}' ao_region bounds invalid",
                mat.id
            )));
        }
        validate_extra_prop_urls(&mat.extra_props, &mat.id)?;
    }

    if doc.nodes.len() > MAX_V2_NODES {
        return Err(ProtocolError::Validation(
            "twin_scene exceeds 2048 nodes limit".into(),
        ));
    }
    for node in &doc.nodes {
        if node.id.trim().is_empty()
            || !node
                .position
                .iter()
                .chain(&node.rotation_deg)
                .all(|v| v.is_finite() && v.abs() <= MAX_CAMERA_POS)
            || !node
                .scale
                .iter()
                .all(|v| v.is_finite() && *v != 0.0 && v.abs() <= MAX_CAMERA_POS)
            || !node.opacity.is_finite()
            || !(0.0..=1.0).contains(&node.opacity)
        {
            return Err(ProtocolError::Validation(format!(
                "twin_scene node '{}' has invalid id, transform, or opacity",
                node.id
            )));
        }
        if let Some(dc) = &node.distance_check
            && (!dc.near_m.is_finite()
                || dc.near_m < 0.0
                || !dc.far_m.is_finite()
                || dc.far_m < dc.near_m)
        {
            return Err(ProtocolError::Validation(format!(
                "twin_scene node '{}' distance_check bounds invalid",
                node.id
            )));
        }
        if let Some(origin) = &node.independent_origin
            && !valid_geo(origin.lon, origin.lat, origin.alt)
        {
            return Err(ProtocolError::Validation(format!(
                "twin_scene node '{}' independentOrigin out of bounds",
                node.id
            )));
        }
        validate_opt_color(node.highlight_color.as_deref(), "node.highlight_color")?;
        if let Some(ph) = &node.physics
            && (!ph.mass.is_finite() || ph.mass < 0.0)
        {
            return Err(ProtocolError::Validation(format!(
                "twin_scene node '{}' physics mass out of bounds",
                node.id
            )));
        }
        if let Some(co) = &node.constraint
            && (!co.min_angle_deg.is_finite()
                || !co.max_angle_deg.is_finite()
                || !co.distance.is_finite()
                || co.distance < 0.0)
        {
            return Err(ProtocolError::Validation(format!(
                "twin_scene node '{}' constraint parameters out of bounds",
                node.id
            )));
        }
        if let Some(payload) = &node.payload {
            validate_payload_urls(payload, &node.id)?;
            validate_fx_payload(payload, &node.id)?;
        }
        validate_extra_prop_urls(&node.extra_props, &node.id)?;
    }

    if doc.interactions.len() > MAX_V2_RULES
        || doc.data_bindings.len() > MAX_V2_RULES
        || doc.extensions.len() > MAX_V2_RULES
    {
        return Err(ProtocolError::Validation(
            "twin_scene interactions/data_bindings/extensions exceeds 2048 limit".into(),
        ));
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::canvas_wire::{decode_canvas_document, encode_canvas_document};
    use digitaltwin_scene::{
        ActiveRole, BoardLayerStack, BoardSettings, CanvasDocument, RenderMode, SceneView, ZoomMode,
    };

    #[test]
    fn dtcd_roundtrips_physics_constraint_and_all_five_fx_ext_configs() {
        let twin_doc = TwinSceneDocument {
            schema_version: 2,
            nodes: vec![
                TwinSceneNode {
                    id: "body-a".to_owned(),
                    name: "刚体A".to_owned(),
                    kind: TwinNodeKind::Primitive,
                    physics: Some(TwinPhysicsConfig {
                        enabled: true,
                        dynamic: true,
                        disable_sync: false,
                        mass: 15.5,
                        shape: "sphere".to_owned(),
                    }),
                    ..TwinSceneNode::default()
                },
                TwinSceneNode {
                    id: "body-b".to_owned(),
                    name: "刚体B".to_owned(),
                    kind: TwinNodeKind::Primitive,
                    physics: Some(TwinPhysicsConfig {
                        enabled: true,
                        dynamic: false,
                        disable_sync: true,
                        mass: 0.0,
                        shape: "box".to_owned(),
                    }),
                    ..TwinSceneNode::default()
                },
                TwinSceneNode {
                    id: "c-hinge".to_owned(),
                    name: "铰链约束".to_owned(),
                    parent_id: Some("body-b".to_owned()),
                    kind: TwinNodeKind::TransformGroup,
                    constraint: Some(TwinConstraintConfig {
                        constraint_type: "distance".to_owned(),
                        body_a_node_id: "body-a".to_owned(),
                        body_b_node_id: "body-b".to_owned(),
                        min_angle_deg: -15.0,
                        max_angle_deg: 60.0,
                        distance: 7.25,
                        enabled: true,
                    }),
                    ..TwinSceneNode::default()
                },
                TwinSceneNode {
                    id: "fx-path".to_owned(),
                    name: "巡视动画1".to_owned(),
                    kind: TwinNodeKind::PathAnimation,
                    payload: Some(TwinNodePayload::PathAnimation {
                        target_node_id: "body-a".to_owned(),
                        waypoints: vec![[0.0, 0.0, 0.0], [5.0, 0.0, 5.0], [10.0, 0.0, 0.0]],
                        trail_kind: TwinPathTrailKind::Pipe,
                        trail_size: 1.5,
                        passed_texture_url: Some("/kits/effects/textures/pass.png".to_owned()),
                        unpassed_texture_url: Some("/kits/effects/textures/unpass.png".to_owned()),
                        playing: true,
                        loop_anim: true,
                        speed: 3.5,
                        start_frame: 10.0,
                        end_frame: 200.0,
                        ext: Box::new(TwinPathAnimationExt {
                            show_trail: true,
                            hide_passed: true,
                            hide_unpassed: false,
                            passed_uv_scale: 2.5,
                            unpassed_uv_scale: 0.75,
                            trail_alpha: 0.85,
                            transparency_mode: 1,
                            alpha_mode_name: "add".to_owned(),
                            curve_smooth: 0.6,
                            offset: [0.0, 1.5, 0.0],
                            up_down_angle: 12.0,
                            use_node_rotation: true,
                            closed: true,
                            movement_tracks_type: "history".to_owned(),
                            is_walk_animation: true,
                            enable_animation_blending: true,
                            idle_animation: "Idle".to_owned(),
                            walk_animation: "Walk".to_owned(),
                            walk_speed_threshold: 2.2,
                            run_animation: "Run".to_owned(),
                            run_speed_threshold: 6.4,
                        }),
                    }),
                    ..TwinSceneNode::default()
                },
                TwinSceneNode {
                    id: "fx-layer".to_owned(),
                    name: "分层动画".to_owned(),
                    kind: TwinNodeKind::LayerAnimation,
                    payload: Some(TwinNodePayload::LayerAnimation {
                        target_building_id: "b1".to_owned(),
                        expand_speed: 2.0,
                        collapse_speed: 2.0,
                        expand_distance: 4.0,
                        select_mode: TwinLayerSelectAnimMode::DrawerPull,
                        select_speed: 6.0,
                        reset_speed: 4.0,
                        easing: TwinEasingKind::ExpOut,
                        select_distance: 20.0,
                        ext: Box::new(TwinLayerAnimationExt {
                            enable: true,
                            allow_click: false,
                            click_anim_enabled: false,
                            floor_bindings: vec!["f1".to_owned(), "f2".to_owned()],
                            pull_distance_xz: [3.5, 7.0],
                            lift_easing_name: "Cubic.easeInOut".to_owned(),
                            pull_easing_name: "Quad.easeOut".to_owned(),
                            push_easing_name: "Linear.easeNone".to_owned(),
                            relationship_field: "floor".to_owned(),
                            relationship_values: vec!["F1".to_owned(), "F2".to_owned()],
                        }),
                    }),
                    ..TwinSceneNode::default()
                },
                TwinSceneNode {
                    id: "fx-explode".to_owned(),
                    name: "爆炸动画".to_owned(),
                    kind: TwinNodeKind::ExplodeAnimation,
                    payload: Some(TwinNodePayload::ExplodeAnimation {
                        target_group_id: "g1".to_owned(),
                        explode_speed: 5.0,
                        gather_speed: 4.0,
                        distance_factor: 1.8,
                        ext: Box::new(TwinExplodeAnimationExt {
                            fragment_bindings: vec!["body-a".to_owned(), "body-b".to_owned()],
                            explode_easing_name: "Cubic.easeOut".to_owned(),
                            gather_easing_name: "Cubic.easeIn".to_owned(),
                        }),
                    }),
                    ..TwinSceneNode::default()
                },
                TwinSceneNode {
                    id: "fx-carousel".to_owned(),
                    name: "轮播动画".to_owned(),
                    kind: TwinNodeKind::CarouselAnimation,
                    payload: Some(TwinNodePayload::CarouselAnimation {
                        target_node_ids: vec!["body-a".to_owned(), "body-b".to_owned()],
                        interval_sec: 4.0,
                        duration_sec: 1.2,
                        loop_anim: true,
                        playing: true,
                        ext: Box::new(TwinCarouselAnimationExt {
                            switch_perspective: true,
                            select_camera_id: Some("cam-orbit".to_owned()),
                            groups: vec![TwinCarouselGroup {
                                target_node_ids: vec!["body-a".to_owned()],
                                perspective_kind: 1,
                                perspective_values: vec![10.0, 20.0, 30.0, 0.0, 0.0, 0.0],
                            }],
                        }),
                    }),
                    ..TwinSceneNode::default()
                },
                TwinSceneNode {
                    id: "fx-particle".to_owned(),
                    name: "自由粒子1".to_owned(),
                    parent_id: Some("body-a".to_owned()),
                    kind: TwinNodeKind::ParticleSystem,
                    payload: Some(TwinNodePayload::ParticleSystem {
                        use_gpu: false,
                        capacity: 1500,
                        texture_url: Some("/kits/effects/textures/ptex-spark.png".to_owned()),
                        update_speed: 0.02,
                        gravity: [0.0, -4.5, 0.0],
                        blend_mode: TwinAlphaBlendMode::Add,
                        emitter_shape: TwinEmitterShape::Cone,
                        emit_rate: 80,
                        min_power: 1.0,
                        max_power: 4.0,
                        min_size: 0.2,
                        max_size: 0.8,
                        min_life: 0.5,
                        max_life: 2.5,
                        color_start: "#ffaa00ff".to_owned(),
                        color_end: "#ff220088".to_owned(),
                        fluid_render: true,
                        ext: Box::new(TwinParticleSystemExt {
                            particle_role: 1,
                            emitting: false,
                            follow_mesh_id: Some("body-b".to_owned()),
                            emit_mode: 1,
                            manual_emit_count: 42,
                            noise_strength: [2.0, 3.0, 4.0],
                            min_scale: [1.5, 0.5],
                            max_scale: [2.5, 1.5],
                            sprite_cell: [32.0, 64.0],
                            cone_angle: 360.0,
                            cone_radius: 2.0,
                            cone_radius_range: 0.8,
                            cone_height_range: 0.5,
                            emit_from_spawn_point_only: true,
                            direction_randomizer: 0.25,
                            pre_warm_cycles: 8,
                            min_initial_rotation: -0.5,
                            max_initial_rotation: 1.5,
                            is_billboard_based: false,
                            billboard_mode: "stretch".to_owned(),
                            fluid_color: "#38bdf8ff".to_owned(),
                            color_dead: "#11223344".to_owned(),
                        }),
                    }),
                    ..TwinSceneNode::default()
                },
            ],
            ..TwinSceneDocument::default()
        };

        validate_twin_scene_doc(&twin_doc).expect("valid v2 FX ext document");
        let canvas_doc = CanvasDocument {
            mode: RenderMode::Editor,
            active_role: ActiveRole::Board,
            active_board: BoardLayerStack {
                id: "board-fx-ext".to_owned(),
                name: "FX Ext Roundtrip".to_owned(),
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
            show_grid: true,
            show_rulers: true,
            zoom: ZoomMode::Fit,
            pan_offset: [0.0, 0.0],
        };

        let bytes = encode_canvas_document(&canvas_doc, &[], &[], &[], &[]);
        assert_eq!(&bytes[4..8], b"DTCD");
        let decoded = decode_canvas_document(&bytes).expect("decode DTCD FX ext document");
        assert_eq!(decoded.document, canvas_doc);
    }
}
