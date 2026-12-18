/**
 * 山海鲸官方 `locales/lang.json` (zh-CN) 与鲸孪生 v4.7.14 (`city-builder`) 问号提示原文单一真相源。
 * 纯数据模块（零 React / DOM 依赖），供 `optionSchema.ts` 与所有 2D/3D 配置面板复用。
 */
export const SHANHAIBI_TOOLTIPS = {
  // --- 看板 / 组件 / 数据核心 (locales/lang.json) ---
  /** boardTs.boardFillColorTip */
  boardFillColor: "尺寸未占满时填充的颜色",
  /** boardTs.boardCarouselAnimateTip */
  boardCarouselAnimate: "开启后子看板自动进行循环播放，每一个参与轮播的子看板都要开启设置",
  /** boardTs.boardBackgroundMusicTip */
  boardBackgroundMusic: "当切换到此看板时，会循环播放此看板设置的背景音乐",
  /** widgetTs.noEventsTips */
  widgetNoEvents:
    "开启后鼠标可以直接操作内部子组件或被该组件挡住的组件，但是编辑时当前组件只能通过左侧图层进行选中",
  /** widgetTs.widgetCoverTip */
  widgetCover: "打包组件时使用该图片作为封面",
  /** elementTs.elementDataSelectionOutTip */
  elementDataSelectionOut: "传递字段：优先传递联动字段（如有），否则传递组件使用的数据字段",
  /** elementTs.elementDataSelectionInTip */
  elementDataSelectionIn:
    "接收传递必须使用数据字段或联动字段，优先将传递字段与联动字段对比（如有），否则对比组件使用的数据字段",
  /** otherSetting.dataLimitTips */
  projectRequestConcurrency: "并发数量设置成0时不限制并发数量",

  // --- 3D 场景 (scenePiece & fast3d) ---
  /** scenePiece.compassNeedleImageTip */
  sceneCompassNeedleImage: "请确保指针图片中指针指向图片顶部！",
  /** fast3d.cacheBytesTips */
  fast3dCacheBytes: "轻3D切片的缓存预算，超过上限后会按最近使用时间回收。",
  /** scenePiece.outputReferenceTip */
  sceneOutputReference:
    "以组件大小为准时，最大渲染分辨率不超过组件大小；以屏幕大小为准时，最大渲染分辨率不超过屏幕大小。",
  /** scenePiece.outputRatioTip */
  sceneOutputRatio:
    "调小时会降低渲染分辨率来提升性能（画面会变模糊），调大时会提升渲染分辨率来提升画质（性能会降低）。默认为1。",
  /** scenePiece.positionPrecisionTips */
  scenePositionPrecision:
    "大场景中，需要查看偏离中心点很远的位置（大于1000米）的时候，需要修改精度为高",
  /** scenePiece.colorPrecisionTips */
  sceneColorPrecision: "自动曝光场景下太阳亮度很高，需要修改精度为高",
  /** scenePiece.depthPrecisionTips */
  sceneDepthPrecision:
    "大场景中，需要将物体反射厚度设置为较大的值（大于10米）的时候，需要修改精度为高",
  /** scenePiece.hueTip */
  sceneHue: "先调整色相强度才能让色相选项生效",
  /** scenePiece.bloomTip */
  sceneBloom: "推荐开启此发光特效。相比辉光，泛光更多用于写实感渲染中。性能也更优",
  /** scenePiece.glowTip */
  sceneGlow: "用于科技风的发光效果，打开后还需要材质的发光颜色或贴图。",
  /** scenePiece.SSRStrengthTip */
  sceneSsrStrength: "控制反射混合权重。值越大，反射越明显。",
  /** scenePiece.SSRReflectionEnergyAttenuationTip */
  sceneSsrEnergyAttenuation: "控制反射颜色保留比例。值越小，反射区域越暗。",
  /** scenePiece.depthOfFieldFactorTips */
  sceneDepthOfFieldFactor: "系数越大，景深范围越小。此值由(焦距 * 镜头尺寸 / 光圈)计算得出",
  /** scenePiece.disablePrePassRendererTip */
  sceneDisablePrePassRenderer:
    "关闭屏幕空间反射、SSAO、GTAO、接触阴影和体积光，并阻止创建 PrePassRenderer",
  /** scenePiece.shaderWarmupFileTip */
  sceneShaderWarmupFile: "录制导出的预热文件，加载时预编译着色器，减少首次渲染的编译卡顿",

  // --- 3D 材质 (pbrMaterialPiece & material) ---
  /** pbrMaterialPiece.separateCullingPassTip */
  materialSeparateCullingPass: "适用于用插片的形式搭建的模型",
  /** pbrMaterialPiece.forceDepthWriteWhenReflectTip */
  materialForceDepthWriteWhenReflect: "透明物体默认不会被反射，开启此项后也会被反射",
  /** material.uvNormalizeTip */
  materialUvNormalize:
    "开启：按长度归一化贴图，同一状态下以最短的一条为基准，各条飞线/流光的贴图密度一致（现有效果）。关闭：不做归一化，每条飞线/流光各自完整铺满一次贴图，短线密、长线疏。",

  // --- 3D 物理与变换 (physicsPiece & transformNodePiece) ---
  /** physicsPiece.physicsDynamicTip */
  physicsDynamic: "只有动态物体才会受物理影响更新变换",
  /** physicsPiece.physicsDisableSyncTip */
  physicsDisableSync: "当动画没有直接驱动该物体时，需要开启该选项避免不必要的同步",
  /** transformNodePiece.faceCameraYTip */
  transformFaceCameraY: "启用后旋转的Y值自动计算",

  // --- 3D 相机 (cameraPiece & arcRotateCameraPiece & thirdPersonCameraPiece) ---
  /** cameraPiece.zDistanceTip */
  cameraZDistance: "相机能看见的最近和最远距离",
  /** arcRotateCameraPiece.perspectiveRadiusTip / thirdPersonCameraPiece.perspectiveRadiusTip */
  cameraPerspectiveRadius: "滚轮控制相机前进后退的距离",
  /** thirdPersonCameraPiece.autoUpdateEllipsoidSizeTip */
  thirdPersonAutoUpdateEllipsoidSize:
    "点击按钮时，会根据物体大小更新碰撞检测大小和碰撞检测偏移的设置项。",

  // --- 3D 天空与阴影 (skyPiece) ---
  /** skyPiece.sunShadowFrustumSizeTip */
  skySunShadowFrustumSize: "渲染阴影的空间半径",
  /** skyPiece.sunShadowLambdaTip */
  skySunShadowLambda: "0代表各级均匀分割相机截锥体, 1代表各级对数式分割相机截锥体",
  /** skyPiece.contactShadowTip */
  skyContactShadow: "可见部分将会产生阴影，主要帮助GIS部分产生阴影",
  /** skyPiece.contactShadowDarknessTip */
  skyContactShadowDarkness: "0代表全黑，1代表不产生接触阴影",
  /** skyPiece.contactShadowStepCountTip */
  skyContactShadowStepCount:
    "最大步进距离不变时，步进次数越大阴影越精细，但同时也会产生更多噪点",
  /** skyPiece.contactShadowRayLengthTip */
  skyContactShadowRayLength: "只有在某点最大步进距离内才有可能在该点产生阴影",

  // --- 3D 动画与 AO (boomAnimationPiece & walkAnimationPiece & AOAreaPiece) ---
  /** boomAnimationPiece.boomDistanceFactorTip */
  boomDistanceFactor: "距离模型中心点的位置偏移倍数",
  /** walkAnimationPiece.enableAnimationBlendingTip */
  walkAnimEnableBlending: "开启时，空闲动画、行走动画和奔跑动画会根据路径动画播放速度混合",
  /** walkAnimationPiece.animationSpeedToSwitchWalkTip */
  walkAnimSwitchWalkSpeed: "路径动画播放速度到达此值时将会切换至行走动画",
  /** walkAnimationPiece.animationSpeedToSwitchRunTip */
  walkAnimSwitchRunSpeed: "路径动画播放速度到达此值时将会播放奔跑动画",
  /** AOAreaPiece.precisionTip */
  aoPrecision: "每个像素对应的实际世界距离",

  // --- 3D 标绘与管道 (markerManagerPieceV2 & tubeMarkerManagerPiece) ---
  /** markerManagerPieceV2.childrenAdaptiveScaleTip */
  markerAdaptiveScale: "相机缩放过程中，标记点的大小保持不变。目前仅支持鸟瞰相机",
  /** markerManagerPieceV2.positionTweenTip */
  markerPositionTween: "由数据生成的标记位置发生变化时做补间动画(使用此功能'标记ID'不可为空)",
  /** markerManagerPieceV2.markPanelUidTip */
  markerMarkPanelUid:
    "标绘绑定的弹窗内部组件被标记联动时，优先使用'标记ID'字段，否则使用'位置'字段",
  /** markerManagerPieceV2.markKeyTip */
  markerMarkKey:
    "被联动时使用同名字段，联动其他组件时使用该字段（优先使用'标记ID'字段，否则使用'位置'字段）",
  /** tubeMarkerManagerPiece.connectTubeTip */
  tubeConnect: "当前后连续的管道首尾接近时会自动连接前后管道",

  // --- 3D GIS 地形与倾斜摄影 3D Tiles (gisTerrainPiece & gis3dtilesPiece) ---
  /** gisTerrainPiece.terrainEditSkipLevelTip */
  gisTerrainEditSkipLevel: "在这个层级以下的地形，地形编辑不会生效",
  /** gis3dtilesPiece.skipLevelOfDetailTips */
  gis3dtilesSkipLevelOfDetail:
    "开启后允许跳过部分中间层级，减少逐级细化过程。通常能更快接近目标细节，但加载结果会更依赖当前视角。",
  /** gis3dtilesPiece.preferLeavesTips */
  gis3dtilesPreferLeaves:
    "优先请求更细的末级瓦片，而不是优先补齐中间层级。可能让局部更快变清晰，但整体稳定性不一定更好。",
  /** gis3dtilesPiece.preloadWhenHiddenTips */
  gis3dtilesPreloadWhenHidden:
    "对象隐藏时仍按可见状态预加载。适合显示/隐藏切换前预热，不直接解决普通视角切换中的重载问题。",
  /** gis3dtilesPiece.maximumScreenSpaceErrorTips */
  gis3dtilesMaxScreenSpaceError:
    "控制可接受的屏幕空间误差。值越小，画面越细、请求越多；值越大，画面越粗，但更省内存和加载开销。",
  /** gis3dtilesPiece.cacheBytesTips */
  gis3dtilesCacheBytes:
    "已加载瓦片的常驻内存预算。当前视角不再需要的瓦片会尽量回收到该预算以内；这不是硬上限。值越大，越有利于复用已加载内容；值越小，越容易在切换视角后重新加载。",
  /** gis3dtilesPiece.maximumCacheOverflowBytesTips */
  gis3dtilesMaxCacheOverflowBytes:
    "在常驻缓存预算之外，允许为当前视角目标细节临时额外占用的内存预算。若满足当前细节所需的瓦片内存仍超过“常驻缓存预算 + 超额缓存预算”，系统会放宽实际细节要求，而不是继续无限加载。",
} as const

const PIECE_OPTION_KEY_TOOLTIPS: Readonly<Record<string, string>> = {
  // scene
  "compass-needle-image": SHANHAIBI_TOOLTIPS.sceneCompassNeedleImage,
  "fast3d-cache-bytes": SHANHAIBI_TOOLTIPS.fast3dCacheBytes,
  "output-reference": SHANHAIBI_TOOLTIPS.sceneOutputReference,
  "output-ratio": SHANHAIBI_TOOLTIPS.sceneOutputRatio,
  "PrePass-position-type": SHANHAIBI_TOOLTIPS.scenePositionPrecision,
  "PrePass-color-type": SHANHAIBI_TOOLTIPS.sceneColorPrecision,
  "PrePass-depth-type": SHANHAIBI_TOOLTIPS.sceneDepthPrecision,
  hue: SHANHAIBI_TOOLTIPS.sceneHue,
  bloom: SHANHAIBI_TOOLTIPS.sceneBloom,
  glow: SHANHAIBI_TOOLTIPS.sceneGlow,
  "SSR-strength": SHANHAIBI_TOOLTIPS.sceneSsrStrength,
  "SSR-reflection-energy-attenuation": SHANHAIBI_TOOLTIPS.sceneSsrEnergyAttenuation,
  "depth-of-field-factor": SHANHAIBI_TOOLTIPS.sceneDepthOfFieldFactor,
  "disable-pre-pass-renderer": SHANHAIBI_TOOLTIPS.sceneDisablePrePassRenderer,
  "shader-warmup-file": SHANHAIBI_TOOLTIPS.sceneShaderWarmupFile,
  // material
  "separate-culling-pass": SHANHAIBI_TOOLTIPS.materialSeparateCullingPass,
  "force-depth-write-when-reflect": SHANHAIBI_TOOLTIPS.materialForceDepthWriteWhenReflect,
  "albedo-texture-uv-normalize": SHANHAIBI_TOOLTIPS.materialUvNormalize,
  "emissive-texture-uv-normalize": SHANHAIBI_TOOLTIPS.materialUvNormalize,
  // physics & transform
  dynamic: SHANHAIBI_TOOLTIPS.physicsDynamic,
  "disable-sync": SHANHAIBI_TOOLTIPS.physicsDisableSync,
  "face-camera-y": SHANHAIBI_TOOLTIPS.transformFaceCameraY,
  // camera
  "z-distance": SHANHAIBI_TOOLTIPS.cameraZDistance,
  "perspective-radius": SHANHAIBI_TOOLTIPS.cameraPerspectiveRadius,
  "auto-update-ellipsoid-size": SHANHAIBI_TOOLTIPS.thirdPersonAutoUpdateEllipsoidSize,
  // sky
  "sun-shadow-frustumSize": SHANHAIBI_TOOLTIPS.skySunShadowFrustumSize,
  "sun-shadow-lambda": SHANHAIBI_TOOLTIPS.skySunShadowLambda,
  "contact-shadow": SHANHAIBI_TOOLTIPS.skyContactShadow,
  "contact-shadow-enable": SHANHAIBI_TOOLTIPS.skyContactShadow,
  "contact-shadow-darkness": SHANHAIBI_TOOLTIPS.skyContactShadowDarkness,
  "contact-shadow-step-count": SHANHAIBI_TOOLTIPS.skyContactShadowStepCount,
  "contact-shadow-ray-length": SHANHAIBI_TOOLTIPS.skyContactShadowRayLength,
  // animation
  "boom-animation-distance-factor": SHANHAIBI_TOOLTIPS.boomDistanceFactor,
  "enable-animation-blending": SHANHAIBI_TOOLTIPS.walkAnimEnableBlending,
  "animation-speed-to-switch-walk": SHANHAIBI_TOOLTIPS.walkAnimSwitchWalkSpeed,
  "animation-speed-to-switch-run": SHANHAIBI_TOOLTIPS.walkAnimSwitchRunSpeed,
  // marker & tube
  "children-adaptive-scale": SHANHAIBI_TOOLTIPS.markerAdaptiveScale,
  "position-tween": SHANHAIBI_TOOLTIPS.markerPositionTween,
  "mark-panel-uid": SHANHAIBI_TOOLTIPS.markerMarkPanelUid,
  "mark-key": SHANHAIBI_TOOLTIPS.markerMarkKey,
  "mark-location-data": SHANHAIBI_TOOLTIPS.markerMarkKey,
  "connect-tube": SHANHAIBI_TOOLTIPS.tubeConnect,
  // GIS terrain & 3D Tiles
  "terrain-edit-skip-level": SHANHAIBI_TOOLTIPS.gisTerrainEditSkipLevel,
  "skip-level-of-detail": SHANHAIBI_TOOLTIPS.gis3dtilesSkipLevelOfDetail,
  skipLevelOfDetail: SHANHAIBI_TOOLTIPS.gis3dtilesSkipLevelOfDetail,
  "prefer-leaves": SHANHAIBI_TOOLTIPS.gis3dtilesPreferLeaves,
  "preload-when-hidden": SHANHAIBI_TOOLTIPS.gis3dtilesPreloadWhenHidden,
  "maximum-screen-space-error": SHANHAIBI_TOOLTIPS.gis3dtilesMaxScreenSpaceError,
  maximumScreenSpaceError: SHANHAIBI_TOOLTIPS.gis3dtilesMaxScreenSpaceError,
  "cache-bytes": SHANHAIBI_TOOLTIPS.gis3dtilesCacheBytes,
  "maximum-cache-overflow-bytes": SHANHAIBI_TOOLTIPS.gis3dtilesMaxCacheOverflowBytes,
}

/** 按 3D 节点 schema 类型与选项键解析山海鲸官方问号提示文案。 */
export function resolveShanhaibi3dPieceTooltip(
  pieceType: string,
  optionKey: string,
): string | undefined {
  if (optionKey === "precision" && pieceType === "ao-region") {
    return SHANHAIBI_TOOLTIPS.aoPrecision
  }
  return PIECE_OPTION_KEY_TOOLTIPS[optionKey]
}
