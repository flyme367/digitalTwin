/**
 * Unified v2 3D digital-twin scene types matching `engine-rs/crates/scene/src/twin_v2.rs` 1:1.
 * Publish-safe: union types only (`erasableSyntaxOnly: true`), zero React or JSON imports.
 */

export type TwinVector3 = [number, number, number]
export type TwinVector2 = [number, number]

export type TwinDayNightMode = "manual" | "custom" | "elapsed" | "pass" | "system"
export type TwinViewportShading = "wireframe" | "solid" | "rendered"
export type TwinSceneDimensionMode = "only3d" | "hybrid25d"
export type TwinLight3dMode = "off" | "on" | "mobileOnly" | "promptBeforeLoad" | "autoByPerformance"
export type TwinAntiAliasingMode = "none" | "msaa" | "taa"
export type TwinResolutionMode = "component" | "screen"
export type TwinToneMappingKind = "none" | "aces"
export type TwinExposureMode = "manual" | "basicAuto" | "histogramAuto"
export type TwinAoMode = "off" | "ssao" | "gtao"
export type TwinDofBlurLevel = "low" | "medium" | "high"
export type TwinSkyType = "dynamic" | "static"
export type TwinShadowKind = "standard" | "cascaded"
export type TwinIblSource = "sky" | "file" | "url" | "texture"
export type TwinCloudQuality = "low" | "medium" | "high"
export type TwinWeatherKind = "none" | "rain" | "snow"
export type TwinCameraKind = "arcRotate" | "follow" | "walk" | "fps" | "thirdPerson" | "cesium"
export type TwinMaterialKind = "pbr" | "water" | "aoRegion"
export type TwinDataBindingMode = "space" | "lonLatAlt"
export type DevScriptLanguage = "js" | "lua54"
export type DevScriptHook =
  | "mounted"
  | "ready"
  | "update"
  | "destroy"
  | "dataChange"
  | "click"
  | "custom"

export type TwinNodeKind =
  | "transformGroup"
  | "gltfModel"
  | "primitive"
  | "instancedMesh"
  | "parametricLine"
  | "gisImagery"
  | "gisTerrain"
  | "tiles3d"
  | "gisVector"
  | "water"
  | "shallowWater"
  | "terrain"
  | "vegetationBrush"
  | "materialBrush"
  | "marker"
  | "flyline"
  | "fence"
  | "pipeline"
  | "streamer"
  | "polygon"
  | "heatmap"
  | "videoFusion"
  | "militaryPlot"
  | "pathAnimation"
  | "layerAnimation"
  | "explodeAnimation"
  | "carouselAnimation"
  | "particleSystem"
  | "spotLight"
  | "pointLight"
  | "volumetricCloud"
  | "panorama"

export type TwinPanoramaPresetId =
  | "clear"
  | "sky-2"
  | "sky-3"
  | "sky-4"
  | "sky-5"
  | "sky-6"
  | "sky-7"

export type TwinPanoramaCubeFace = "px" | "py" | "pz" | "nx" | "ny" | "nz"

export const TWIN_PANORAMA_CUBE_FACES: readonly TwinPanoramaCubeFace[] = [
  "px",
  "py",
  "pz",
  "nx",
  "ny",
  "nz",
]

export const TWIN_PANORAMA_PRESETS: readonly {
  id: TwinPanoramaPresetId
  name: string
  textureUrl: string
  thumbUrl: string
}[] = [
  {
    id: "clear",
    name: "晴空",
    textureUrl: "/kits/panorama/clear.webp",
    thumbUrl: "/kits/panorama/clear-thumb.webp",
  },
  {
    id: "sky-2",
    name: "天空2",
    textureUrl: "/kits/panorama/sky-2.webp",
    thumbUrl: "/kits/panorama/sky-2-thumb.webp",
  },
  {
    id: "sky-3",
    name: "天空3",
    textureUrl: "/kits/panorama/sky-3.webp",
    thumbUrl: "/kits/panorama/sky-3-thumb.webp",
  },
  {
    id: "sky-4",
    name: "天空4",
    textureUrl: "/kits/panorama/sky-4.webp",
    thumbUrl: "/kits/panorama/sky-4-thumb.webp",
  },
  {
    id: "sky-5",
    name: "天空5",
    textureUrl: "/kits/panorama/sky-5.webp",
    thumbUrl: "/kits/panorama/sky-5-thumb.webp",
  },
  {
    id: "sky-6",
    name: "天空6",
    textureUrl: "/kits/panorama/sky-6.webp",
    thumbUrl: "/kits/panorama/sky-6-thumb.webp",
  },
  {
    id: "sky-7",
    name: "天空7",
    textureUrl: "/kits/panorama/sky-7.webp",
    thumbUrl: "/kits/panorama/sky-7-thumb.webp",
  },
]

export function resolvePanoramaPresetTextureUrl(presetId: string | undefined): string {
  const found = TWIN_PANORAMA_PRESETS.find((p) => p.id === presetId)
  return found ? found.textureUrl : "/kits/panorama/clear.webp"
}

export type TwinWorldOriginPreset = {
  name: string
  lon: number
  lat: number
  alt: number
}

export type TwinWorldOriginSettings = {
  adaptive?: boolean
  lon?: number
  lat?: number
  alt?: number
  activePresetIndex?: number
  presets?: TwinWorldOriginPreset[]
}

export type TwinDayNightSettings = {
  mode?: TwinDayNightMode
  hour?: number
  cycleMinutes?: number
  timezone?: number
}

export type TwinLight3dSettings = {
  mode?: TwinLight3dMode
  minGpuScore?: number
  cacheBytes?: number
}

export type TwinRenderQualitySettings = {
  aa?: TwinAntiAliasingMode
  msaaSamples?: number
  resolutionMode?: TwinResolutionMode
  resolutionScale?: number
  highPosPrecision?: boolean
  highColorPrecision?: boolean
  highDepthPrecision?: boolean
  disablePrepass?: boolean
  preloadSsr?: boolean
  preloadVolumetricLight?: boolean
  preloadAo?: boolean
  preloadContactShadow?: boolean
  warmupFile?: string
}

export type TwinVignetteSettings = {
  enabled?: boolean
  weight?: number
  color?: string
}

export type TwinDitheringSettings = {
  enabled?: boolean
  intensity?: number
}

export type TwinColorGradingSettings = {
  enabled?: boolean
  lutUrl?: string
  intensity?: number
}

export type TwinExposureSettings = {
  mode?: TwinExposureMode
  value?: number
  compensation?: number
  speedUp?: number
  speedDown?: number
  lowPercent?: number
  highPercent?: number
}

export type TwinBloomLayerSetting = {
  kernel: number
  tint: string
}

export type TwinBloomSettings = {
  enabled?: boolean
  weight?: number
  textureRatio?: number
  kernel?: number
  tint?: string
  layers?: TwinBloomLayerSetting[]
}

export type TwinGlowSettings = {
  enabled?: boolean
  intensity?: number
  mainTextureRatio?: number
}

export type TwinSsrSettings = {
  enabled?: boolean
  strength?: number
  attenuation?: number
  blurStrength?: number
  highPrecisionEdge?: boolean
}

export type TwinAoSettings = {
  enabled?: boolean
  mode?: TwinAoMode
  ssaoStrength?: number
  ssaoRadius?: number
  gtaoMaxDistance?: number
  gtaoMaxPixel?: number
  gtaoDarkFactor?: number
  gtaoSteps?: number
}

export type TwinMotionBlurSettings = {
  enabled?: boolean
  strength?: number
  samples?: number
  perObject?: boolean
}

export type TwinDofSettings = {
  enabled?: boolean
  factor?: number
  focusDistance?: number
  blurLevel?: TwinDofBlurLevel
}

export type TwinHeatDistortionSettings = {
  enabled?: boolean
  strength?: number
  density?: number
  frequency?: number
}

export type TwinPostProcessSettings = {
  contrast?: number
  saturation?: number
  hue?: number
  hueIntensity?: number
  brightness?: number
  toneMapping?: TwinToneMappingKind
  vignette?: TwinVignetteSettings
  dithering?: TwinDitheringSettings
  colorGrading?: TwinColorGradingSettings
  exposure?: TwinExposureSettings
  bloom?: TwinBloomSettings
  glow?: TwinGlowSettings
  ssr?: TwinSsrSettings
  ao?: TwinAoSettings
  motionBlur?: TwinMotionBlurSettings
  dof?: TwinDofSettings
  heatDistortion?: TwinHeatDistortionSettings
}

export type TwinCompassSettings = {
  visible?: boolean
  offset?: TwinVector2
  size?: TwinVector2
  backgroundImage?: string
  needleImage?: string
  scaleCompensation?: boolean
}

export type TwinGridSettings = {
  enabled?: boolean
  size?: number
  step?: number
}

export type TwinSceneSettings = {
  worldOrigin?: TwinWorldOriginSettings
  dayNight?: TwinDayNightSettings
  mainCameraId?: string
  useCesiumCamera?: boolean
  viewportShading?: TwinViewportShading
  sceneMode?: TwinSceneDimensionMode
  light3d?: TwinLight3dSettings
  quality?: TwinRenderQualitySettings
  postProcess?: TwinPostProcessSettings
  compass?: TwinCompassSettings
  axisHelper?: boolean
  plotScale?: number
  grid?: TwinGridSettings
  background?: string
  childSelectionExclusive?: boolean
}

export type TwinShadowRangeMode = "default" | "manualFrustum" | "autoUpdate" | "areaBox"

export type TwinGodRaysSettings = {
  enabled?: boolean
  intensity?: number
  maxBrightness?: number
  color?: string
}

export type TwinContactShadowsSettings = {
  enabled?: boolean
  intensity?: number
  stepCount?: number
  rayLength?: number
}

export type TwinSunSettings = {
  intensity?: number
  color?: string
  azimuthDeg?: number
  affectSky?: boolean
  atmosphereTint?: boolean
  shadowsEnabled?: boolean
  shadowType?: TwinShadowKind
  cascades?: number
  shadowResolution?: number
  shadowStrength?: number
  shadowBias?: number
  spatialAdaptive?: boolean
  spatialSizeM?: number
  refreshInterval?: number
  cullOutsideFrustum?: boolean
  maxBuildingHeight?: number
  godRays?: TwinGodRaysSettings
  contactShadows?: TwinContactShadowsSettings
  shadowBias2?: number
  shadowNormalBias?: number
  shadowNormalBias2?: number
  shadowRangeMode?: TwinShadowRangeMode
  autoCalcShadowZBounds?: boolean
  shadowAreaCenter?: TwinVector3
  shadowAreaSize?: TwinVector3
  shadowFrustumSize?: number
  shadowLambda?: number
  sunShadowFillLightColor?: string
}

export type TwinAmbientLightSettings = {
  intensity?: number
  topColor?: string
  bottomColor?: string
}

export type TwinIblSettings = {
  source?: TwinIblSource
  url?: string
  reflectionIntensity?: number
  diffuseIntensity?: number
  rotationDeg?: number
}

export type TwinVolumetricCloudSettings = {
  enabled?: boolean
  quality?: TwinCloudQuality
  primarySteps?: number
  lightSteps?: number
  cloudType?: string
  controlMode?: string
  useCloudMap?: boolean
  density?: number
  coverage?: number
  repeat?: number
  erosionStrength?: number
  erosionRepeat?: number
  altitudeM?: number
  thicknessM?: number
  color?: string
  scatterColor?: string
  cirrusRatio?: number
  cirrusType?: string
  cirrusDensity?: number
  independentWind?: boolean
  windSpeedKmh?: number
  windDirDeg?: number
  castShadows?: boolean
  densityMapUrl?: string
}

export type TwinFogSettings = {
  enabled?: boolean
  density?: number
  heightFalloff?: number
  heightOffset?: number
  maxOpacity?: number
  startDistance?: number
  endDistance?: number
  maxViewAltitudeM?: number
  color?: string
  affectByAtmosphere?: boolean
  affectBySun?: boolean
  sunScatterExponent?: number
  sunScatterStart?: number
  secondaryDensity?: number
  secondaryFalloff?: number
  secondaryOffset?: number
  volumetricEnabled?: boolean
  volumetricExtinctionRange?: number
  volumetricColor?: string
}

export type TwinAtmosphereSettings = {
  groundColor?: string
  aerialPerspective?: boolean
  multiScattering?: number
  rayleighExponent?: number
  rayleighScale?: number
  mieExponent?: number
  mieScale?: number
  anisotropy?: number
  mieAbsorptionScale?: number
}

export type TwinWeatherSettings = {
  windSpeed?: number
  windDirDeg?: number
  weatherType?: TwinWeatherKind
  rainIntensity?: number
  puddleIntensity?: number
  lightningFrequency?: number
  snowIntensity?: number
  snowAccumulation?: number
}

export type TwinBirdFlockSettings = {
  enabled?: boolean
  position?: TwinVector3
  range?: number
  count?: number
  positionRange?: TwinVector3
}

export type TwinNightSkySettings = {
  starry?: number
  lunarPhase?: number
  moonScale?: number
}

export type TwinSkySettings = {
  type?: TwinSkyType
  hdriUrl?: string
  skyColor?: string
  skyAlpha?: number
  skyTextureType?: string
  skyMapIntensity?: number
  lensFlareIntensity?: number
  sun?: TwinSunSettings
  ambient?: TwinAmbientLightSettings
  ibl?: TwinIblSettings
  clouds?: TwinVolumetricCloudSettings
  fog?: TwinFogSettings
  atmosphere?: TwinAtmosphereSettings
  weather?: TwinWeatherSettings
  birds?: TwinBirdFlockSettings
  skyTexturesCluster?: string[]
  nightSky?: TwinNightSkySettings
  allowPick?: boolean
  pickDistance?: number
}

export type TwinCameraPose = {
  position: TwinVector3
  target: TwinVector3
}

export type TwinCameraLimits = {
  minRadius?: number
  maxRadius?: number
  minBetaDeg?: number
  maxBetaDeg?: number
  minAlphaDeg?: number
  maxAlphaDeg?: number
}

export type TwinCameraInertia = {
  customControls?: boolean
  wheelSensitivity?: number
  zoomInertia?: number
  panSensitivity?: number
  panInertia?: number
  rotationDampingX?: number
  rotationDampingY?: number
}

export type TwinAutoRotateSettings = {
  enabled?: boolean
  speed?: number
}

export type TwinCameraPresetView = {
  id: string
  name: string
  position: TwinVector3
  target: TwinVector3
  durationSec?: number
  fov?: number
  rotationDeg?: TwinVector3
}

export type TwinCameraCollision = {
  enabled?: boolean
  size?: TwinVector3
  gravity?: boolean
  jump?: boolean
  lockPointer?: boolean
}

export type TwinFast3dSnapshot = {
  name: string
  images: string[]
  viewpoint?: string
}

export type TwinCameraDef = {
  id: string
  name: string
  kind: TwinCameraKind
  presetAvatar?: string
  pose?: TwinCameraPose
  ortho?: boolean
  orthoWidth?: number
  fov?: number
  near?: number
  far?: number
  limits?: TwinCameraLimits
  inertia?: TwinCameraInertia
  autoRotate?: TwinAutoRotateSettings
  presets?: TwinCameraPresetView[]
  initialPresetId?: string
  walkPath?: TwinVector3[]
  collision?: TwinCameraCollision
  speed?: number
  followTargetId?: string
  light3dPrerenderUrl?: string
  spatialDetection?: boolean
  followDistance?: number
  followDistanceLimits?: TwinVector2
  followHeightOffset?: number
  followHeightOffsetLimits?: TwinVector2
  followRotationDeg?: number
  followRotationLimits?: TwinVector2
  viewSize?: number
  zDistance?: TwinVector2
  screenOffset?: TwinVector2
  preheatOnInit?: boolean
  earthPerspective?: boolean
  perspectiveVector?: number[]
  fast3dIndex?: number
  fast3dSnapshots?: TwinFast3dSnapshot[]
  wheelFov?: boolean
  limitUpMove?: boolean
  arrowKeyControl?: boolean
  angularSpeed?: number
  panningSpeed?: number
  wheelPrecision?: number
  rotationDeg?: TwinVector3
  enabled?: boolean
  cameraDistanceCheck?: boolean
  checkCamera?: string
}

export type TwinPbrMaterialConfig = {
  lit?: boolean
  ior?: number
  unlit?: boolean
  disableLighting?: boolean
  backfaceCulling?: boolean
  twoSidedLighting?: boolean
  receiveVideoFusion?: boolean
  receiveSnow?: boolean
  receiveWater?: boolean
  receiveAoRegion?: boolean
  albedoColor?: string
  albedoTextureUrl?: string
  albedoUvScale?: TwinVector2
  albedoUvOffset?: TwinVector2
  albedoUvSet?: number
  albedoStrength?: number
  albedoAlphaChannel?: boolean
  roughness?: number
  metallic?: number
  roughnessMetallicTextureUrl?: string
  roughnessMetallicUvSet?: number
  normalTextureUrl?: string
  normalUvSet?: number
  normalStrength?: number
  normalSpace?: string
  emissiveColor?: string
  emissiveNightOnly?: boolean
  emissiveTextureUrl?: string
  emissiveIntensity?: number
  lightmapTextureUrl?: string
  lightmapNightOnly?: boolean
  alpha?: number
  transparencyMode?: string
  alphaMode?: string
  alphaTextureUrl?: string
  ssrEnabled?: boolean
  reflectivityColor?: string
  f0Coeff?: number
  aoTextureUrl?: string
  sssColor?: string
  depthOffset?: number
  depthWrite?: boolean
  alphaCutoff?: number
}

export type TwinWaterMaterialConfig = {
  waveshapeType?: "normalMap" | "gerstner" | "fft"
  waterType?: "ocean" | "river" | "stream" | "pool"
  useVertexDisplacement?: boolean
  crestFoamStrength?: number
  banksideFoamStrength?: number
  waveStrength?: TwinVector3
  foamEnabled?: boolean
  wireframe?: boolean
  foamWidth?: number
  animSpeed?: number
  flowDir?: TwinVector2
  useFlowMap?: boolean
  flowMapUrl?: string
  flowUvScale?: TwinVector2
  flowUvOffset?: TwinVector2
  mainDirRatio?: number
  adaptiveBloom?: boolean
  depthAlphaFactor?: number
  refractionColor?: string
  scatterColor?: string
  maxTransparentDepth?: number
}

export type TwinAoRegionConfig = {
  center?: TwinVector3
  size?: TwinVector3
  intensity?: number
  radius?: number
}

export type TwinMaterialDef = {
  id: string
  name: string
  kind: TwinMaterialKind
  pbr?: TwinPbrMaterialConfig
  water?: TwinWaterMaterialConfig
  aoRegion?: TwinAoRegionConfig
  props?: Record<string, unknown>
}

export type TwinIndependentOrigin = {
  enabled?: boolean
  lon?: number
  lat?: number
  alt?: number
}

export type TwinNodePopup = {
  enabled?: boolean
  panelUid?: string
  mode?: string
  followMode?: string
  autoScale?: boolean
  size?: TwinVector2
  offset?: TwinVector3
  faceMode?: string
  showMode?: string
  syncHoverClick?: boolean
}

export type TwinDistanceCheck = {
  enabled?: boolean
  nearM?: number
  farM?: number
  cameraId?: string
}

export type TwinCarouselGroup = {
  targetNodeIds: string[]
  /** `0 = none`, `1 = arcRotate [alpha,beta,radius,tx,ty,tz]`, `2 = freeCam [px,py,pz,rx,ry,rz,fov]`. */
  perspectiveKind?: 0 | 1 | 2
  perspectiveValues?: number[]
}

export type TwinPhysicsConfig = {
  enabled: boolean
  dynamic?: boolean
  disableSync?: boolean
  mass?: number
  shape?: "box" | "convex-hull" | "mesh" | string
}

export type TwinConstraintConfig = {
  constraintType: "hinge" | "ballAndSocket" | "distance" | "prismatic" | "slider" | string
  bodyANodeId?: string
  bodyBNodeId?: string
  minAngleDeg?: number
  maxAngleDeg?: number
  distance?: number
  enabled?: boolean
}

export type TwinSceneNode = {
  id: string
  name: string
  parentId?: string
  kind: TwinNodeKind
  visible?: boolean
  nightOnly?: boolean
  selectable?: boolean
  highlightOnPick?: boolean
  highlightColor?: string
  position?: TwinVector3
  rotationDeg?: TwinVector3
  scale?: TwinVector3
  independentOrigin?: TwinIndependentOrigin
  materialId?: string
  castShadows?: boolean
  receiveShadows?: boolean
  opacity?: number
  collision?: boolean
  popup?: TwinNodePopup
  distanceCheck?: TwinDistanceCheck
  frustumCheck?: boolean
  children?: string[]
  props?: Record<string, unknown>
  physics?: TwinPhysicsConfig
  constraint?: TwinConstraintConfig
}

export type TwinInteractionRule = {
  id: string
  name?: string
  enabled: boolean
  trigger: string
  targetNodeId?: string
  action: string
  target: string
  eventName?: string
  actionPayload?: string
  delayMs: number
  order?: string
  dataConditionId?: string
  targetStateId?: string
  triggerThreshold?: number
}

export type TwinDataBinding = {
  id: string
  targetNodeId: string
  mode: TwinDataBindingMode
  sourceId?: string
  fieldMap?: Record<string, string>
  tweenMs?: number
  microScript?: string
}

export type TwinExtensionScript = {
  id: string
  targetNodeId?: string
  name: string
  language?: DevScriptLanguage
  hook?: DevScriptHook
  enabled: boolean
  code: string
}

export type TwinLegacyCuboid = {
  id?: string
  name?: string
  category?: string
  presetId?: string
  center: TwinVector3
  size: TwinVector3
  color: TwinVector3
  rotation?: number
  opacity?: number
}

export type TwinSceneDocumentFields = {
  schemaVersion?: number
  sceneSettings?: TwinSceneSettings
  sky?: TwinSkySettings
  cameras?: TwinCameraDef[]
  materials?: TwinMaterialDef[]
  nodes?: TwinSceneNode[]
  interactions?: TwinInteractionRule[]
  dataBindings?: TwinDataBinding[]
  extensions?: TwinExtensionScript[]
}

export type TwinSceneDocument = TwinSceneDocumentFields & {
  schemaVersion: number
  cuboids?: TwinLegacyCuboid[]
}

export function createDefaultTwinSceneSettings(background = "#131820"): TwinSceneSettings {
  return {
    worldOrigin: {
      adaptive: false,
      lon: 120.0,
      lat: 30.28,
      alt: 5.1,
      activePresetIndex: 0,
      presets: [{ name: "位置1", lon: 120.0, lat: 30.28, alt: 5.1 }],
    },
    dayNight: { mode: "manual", hour: 8.0, cycleMinutes: 60.0, timezone: 8 },
    mainCameraId: "cam-main",
    viewportShading: "rendered",
    sceneMode: "only3d",
    light3d: { mode: "off", minGpuScore: 0, cacheBytes: 512 },
    quality: {
      aa: "msaa",
      msaaSamples: 4,
      resolutionMode: "component",
      resolutionScale: 1.0,
      preloadVolumetricLight: true,
    },
    postProcess: {
      toneMapping: "aces",
    },
    compass: { visible: false, offset: [20, 20], size: [48, 48], scaleCompensation: false },
    axisHelper: false,
    plotScale: 1.0,
    background,
  }
}

export function createDefaultTwinSkySettings(skyColor = "#000000"): TwinSkySettings {
  return {
    type: "dynamic",
    skyColor,
    skyAlpha: 1,
    skyTextureType: "single",
    skyMapIntensity: 1,
    lensFlareIntensity: 1,
    sun: {
      intensity: 5,
      color: "#ffffff",
      azimuthDeg: 0,
      affectSky: true,
      atmosphereTint: true,
      shadowsEnabled: true,
      shadowType: "cascaded",
      cascades: 3,
      shadowResolution: 4096,
      shadowStrength: 1,
      shadowBias: 0.0005,
      shadowBias2: 0.00005,
      shadowNormalBias: 0.0001,
      shadowNormalBias2: 0.0001,
      shadowRangeMode: "default",
      autoCalcShadowZBounds: false,
      shadowAreaCenter: [0, 0, 0],
      shadowAreaSize: [200, 200, 200],
      shadowFrustumSize: 1024,
      refreshInterval: 1,
      shadowLambda: 1,
      cullOutsideFrustum: false,
      maxBuildingHeight: 100,
      sunShadowFillLightColor: "#000000",
      godRays: {
        enabled: false,
        intensity: 0.5,
        maxBrightness: 2,
        color: "#ffffff",
      },
      contactShadows: {
        enabled: false,
        intensity: 0.2,
        stepCount: 8,
        rayLength: 500,
      },
    },
    ambient: {
      intensity: 0.1,
      topColor: "#ffffff",
      bottomColor: "#222222",
    },
    ibl: {
      source: "sky",
      reflectionIntensity: 1,
      diffuseIntensity: 0,
      rotationDeg: 0,
    },
    weather: {
      windSpeed: 25,
      windDirDeg: 0,
      weatherType: "none",
      rainIntensity: 1,
      puddleIntensity: 0,
      lightningFrequency: 1,
      snowIntensity: 1,
      snowAccumulation: 0,
    },
    nightSky: {
      starry: 0.7,
      lunarPhase: 0,
      moonScale: 1,
    },
    clouds: {
      enabled: false,
      quality: "low",
      primarySteps: 48,
      lightSteps: 8,
      altitudeM: 1500,
      thicknessM: 4000,
      controlMode: "simple",
      useCloudMap: false,
      density: 0.35,
      coverage: 0.5,
      repeat: 3.5,
      erosionStrength: 1,
      erosionRepeat: 80,
      cirrusRatio: 1,
      cirrusType: "0",
      cirrusDensity: 1,
      scatterColor: "#000000",
      independentWind: true,
      windSpeedKmh: 50,
      windDirDeg: 0,
      castShadows: false,
    },
    fog: {
      enabled: false,
      density: 0,
      heightFalloff: 0.2,
      heightOffset: 0,
      maxOpacity: 1,
      startDistance: 0,
      endDistance: 0,
      maxViewAltitudeM: 65536,
      color: "#000000",
      affectByAtmosphere: true,
      affectBySun: true,
      sunScatterExponent: 2,
      sunScatterStart: 0,
      secondaryDensity: 0,
      secondaryFalloff: 0.2,
      secondaryOffset: 0,
      volumetricEnabled: false,
      volumetricExtinctionRange: 500,
      volumetricColor: "#ffffff",
    },
    atmosphere: {
      groundColor: "#000000",
      aerialPerspective: true,
      multiScattering: 1,
      rayleighExponent: 8,
      rayleighScale: 0.0331,
      mieExponent: 1.2,
      mieScale: 0.003996,
      mieAbsorptionScale: 0.00444,
      anisotropy: 0.8,
    },
    birds: {
      enabled: false,
      position: [0, 150, 0],
      positionRange: [500, 50, 500],
      count: 30,
    },
    allowPick: false,
    pickDistance: 200,
  }
}

export function createDefaultTwinCamera(
  pose: TwinCameraPose = { position: [11, 8.5, 13], target: [0, 0.7, 0] },
): TwinCameraDef {
  return {
    id: "cam-main",
    name: "鸟瞰相机",
    kind: "arcRotate",
    pose,
    fov: 45.0,
    near: 0.1,
    far: 10000.0,
  }
}

/** Returns true for internal hidden metadata nodes persisted in `scene.nodes` via FlatBuffers. */
export function isInternalTwinMetaNodeId(id: string | undefined | null): boolean {
  if (!id) return false
  return id === "__scene_meta__" || id === "__sky_meta__" || id.startsWith("__cam_meta_")
}

export function hasTwinV2Fields(source: TwinSceneDocumentFields | null | undefined): boolean {
  if (!source) return false
  return Boolean(
    source.schemaVersion === 2 ||
      source.sceneSettings ||
      source.sky ||
      (source.cameras && source.cameras.length > 0) ||
      (source.materials && source.materials.length > 0) ||
      (source.nodes && source.nodes.length > 0) ||
      (source.interactions && source.interactions.length > 0) ||
      (source.dataBindings && source.dataBindings.length > 0) ||
      (source.extensions && source.extensions.length > 0),
  )
}

/** Normalizes a `#rgb`/`#rrggbb` hex string or `[r, g, b]` (`0..1`) tuple into lowercase `#rrggbb` hex. */
export function normalizeRgbTintToHex(val: unknown, fallback = "#ffffff"): string {
  if (typeof val === "string") {
    const trimmed = val.trim()
    if (/^#[0-9a-fA-F]{6}$/.test(trimmed)) return trimmed.toLowerCase()
    if (/^#[0-9a-fA-F]{3}$/.test(trimmed)) {
      const r = trimmed[1]!
      const g = trimmed[2]!
      const b = trimmed[3]!
      return `#${r}${r}${g}${g}${b}${b}`.toLowerCase()
    }
    return fallback
  }
  if (Array.isArray(val) && val.length >= 3) {
    const toByte = (raw: unknown): number => {
      const n = Number(raw)
      if (!Number.isFinite(n)) return 255
      const scaled = n <= 1 ? Math.round(Math.max(0, Math.min(1, n)) * 255) : Math.round(Math.max(0, Math.min(255, n)))
      return scaled
    }
    const hex2 = (b: number) => b.toString(16).padStart(2, "0")
    return `#${hex2(toByte(val[0]))}${hex2(toByte(val[1]))}${hex2(toByte(val[2]))}`
  }
  return fallback
}

/** Converts a hex `#rrggbb` string or `[r, g, b]` (`0..1`) tuple into `[r, g, b]` in `0..1`. */
export function normalizeTintToRgbTuple(
  val: unknown,
  fallback: TwinVector3 = [1, 1, 1],
): TwinVector3 {
  if (Array.isArray(val) && val.length >= 3) {
    const comp = (raw: unknown, fb: number): number => {
      const n = Number(raw)
      if (!Number.isFinite(n)) return fb
      const norm = n > 1 ? n / 255 : n
      return Number(Math.max(0, Math.min(1, norm)).toFixed(4))
    }
    return [comp(val[0], fallback[0]), comp(val[1], fallback[1]), comp(val[2], fallback[2])]
  }
  if (typeof val === "string") {
    const hex = normalizeRgbTintToHex(val, "")
    if (hex.length === 7) {
      const r = parseInt(hex.slice(1, 3), 16) / 255
      const g = parseInt(hex.slice(3, 5), 16) / 255
      const b = parseInt(hex.slice(5, 7), 16) / 255
      return [Number(r.toFixed(4)), Number(g.toFixed(4)), Number(b.toFixed(4))]
    }
  }
  return fallback
}
