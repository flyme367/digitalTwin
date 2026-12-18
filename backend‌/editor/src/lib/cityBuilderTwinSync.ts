import type { ReferenceKitPiece, ReferenceKitWidget } from "@/kits/types"
import type { Cuboid } from "@/lib/projects"
import {
  createDefaultTwinScene,
  type EditableLayer,
  type EditableScene,
} from "@/lib/editorTypes"
import { kitPiecesToTwinSceneDocument } from "@/lib/kitScene3dBridge"
import {
  createDefaultTwinCamera,
  type TwinCameraDef,
  type TwinMaterialDef,
  type TwinNodeKind,
  type TwinSceneDocument,
  type TwinSceneNode,
  type TwinVector3,
} from "@/lib/twinSceneTypes"

export type ResolvedTwinScene = EditableScene & { schemaVersion: number }

function clonePlain<T>(value: T): T {
  if (Array.isArray(value)) {
    return value.map((item) => clonePlain(item)) as unknown as T
  }
  if (value && typeof value === "object") {
    const out: Record<string, unknown> = {}
    for (const [key, entry] of Object.entries(value as Record<string, unknown>)) {
      if (entry !== undefined) {
        out[key] = clonePlain(entry)
      }
    }
    return out as T
  }
  return value
}

function sourcePiecesOf(source: ReferenceKitWidget | undefined): ReferenceKitPiece[] {
  if (!source) return []
  if (Array.isArray(source.pieces)) return source.pieces
  if (Array.isArray(source.pieceData)) return source.pieceData
  return []
}

function pieceChildrenOf(piece: ReferenceKitPiece): ReferenceKitPiece[] {
  if (Array.isArray(piece.pieces)) return piece.pieces
  if (Array.isArray(piece.pieceData)) return piece.pieceData as ReferenceKitPiece[]
  return []
}

function toEditableTwinScene(
  doc: TwinSceneDocument,
  existingCuboids?: EditableLayer[],
): ResolvedTwinScene {
  const mainCam =
    doc.cameras?.find((c) => c.id === doc.sceneSettings?.mainCameraId) ??
    doc.cameras?.[0] ??
    createDefaultTwinCamera()
  const bg = doc.sceneSettings?.background ?? doc.sky?.skyColor ?? "#131820"
  const cuboids: EditableLayer[] =
    existingCuboids && existingCuboids.length > 0
      ? existingCuboids
      : (doc.cuboids ?? []).map((c, idx) => ({
          ...c,
          id: c.id ?? `kit-cuboid-${idx + 1}`,
          category: "3d",
        }))

  return {
    ...doc,
    schemaVersion: doc.schemaVersion ?? 2,
    view: "scene",
    background: bg,
    camera: mainCam.pose
      ? {
          position: [...mainCam.pose.position],
          target: [...mainCam.pose.target],
        }
      : { position: [11, 8.5, 13], target: [0, 0.7, 0] },
    cuboids,
  }
}

function cuboidToEditableLayer(c: Cuboid, fallbackId: string): EditableLayer {
  return {
    ...c,
    id: c.id ?? fallbackId,
    category: "3d",
    twinScene: c.twinScene
      ? {
          ...c.twinScene,
          cuboids: (c.twinScene.cuboids ?? []).map((sub, idx) =>
            cuboidToEditableLayer(sub, `${fallbackId}-${idx + 1}`),
          ),
        }
      : c.twinScene,
  }
}

export function resolveLayerTwinScene(layer: EditableLayer): ResolvedTwinScene {
  if (layer.twinScene) {
    const base = layer.twinScene
    return {
      ...base,
      schemaVersion: base.schemaVersion ?? 2,
      view: "scene",
      cuboids: base.cuboids ?? [],
    }
  }

  if (layer.kit?.widgetType === "widget.3d.city-builder" && layer.kit.source) {
    const doc = kitPiecesToTwinSceneDocument({
      options: (layer.kit.source.options ?? {}) as Record<string, unknown>,
      pieces: sourcePiecesOf(layer.kit.source),
    })
    return toEditableTwinScene(doc)
  }

  const fallback = createDefaultTwinScene(layer.presetId)
  return {
    ...fallback,
    schemaVersion: fallback.schemaVersion ?? 2,
    view: "scene",
    cuboids: (fallback.cuboids ?? []).map((c, idx) =>
      cuboidToEditableLayer(c, `twin-cuboid-${idx + 1}`),
    ),
  }
}

export function syncCityBuilderKitToTwinScene(
  layer: EditableLayer,
): EditableLayer["twinScene"] {
  if (layer.kit?.widgetType !== "widget.3d.city-builder" || !layer.kit.source) {
    return layer.twinScene
  }

  const doc = kitPiecesToTwinSceneDocument({
    options: (layer.kit.source.options ?? {}) as Record<string, unknown>,
    pieces: sourcePiecesOf(layer.kit.source),
  })

  const prev = layer.twinScene
  const mergedSettings = {
    ...doc.sceneSettings,
    ...(prev?.sceneSettings?.viewportShading
      ? { viewportShading: prev.sceneSettings.viewportShading }
      : {}),
    ...(prev?.sceneSettings?.grid && !doc.sceneSettings?.grid
      ? { grid: prev.sceneSettings.grid }
      : {}),
  }

  const resolved = toEditableTwinScene(
    {
      ...doc,
      sceneSettings: mergedSettings,
      interactions: prev?.interactions?.length ? prev.interactions : doc.interactions,
      dataBindings: prev?.dataBindings?.length ? prev.dataBindings : doc.dataBindings,
      extensions: prev?.extensions?.length ? prev.extensions : doc.extensions,
    },
    prev?.cuboids,
  )

  return resolved
}

const CAMERA_KIND_TO_PIECE_TYPE: Record<TwinCameraDef["kind"], string> = {
  arcRotate: "arc-rotate-camera",
  walk: "walk-camera",
  follow: "follow-camera",
  fps: "fps-camera",
  thirdPerson: "third-person-camera",
  cesium: "cesium-camera",
}

const NODE_KIND_TO_PIECE_TYPE: Record<TwinNodeKind, string> = {
  transformGroup: "transform-node",
  gltfModel: "gltf",
  primitive: "box",
  instancedMesh: "thin-instance",
  parametricLine: "parametric-line",
  gisImagery: "map",
  gisTerrain: "gis-terrain",
  tiles3d: "tiles3d",
  gisVector: "gis-vector",
  water: "water",
  shallowWater: "shallow-water",
  terrain: "terrain",
  vegetationBrush: "tree-manager",
  materialBrush: "material-brush",
  marker: "marker-manager-v2",
  flyline: "flyline-manager",
  fence: "fence",
  pipeline: "pipeline",
  streamer: "streamer",
  polygon: "polygon",
  heatmap: "heatmap",
  videoFusion: "video-fusion",
  militaryPlot: "military-plot",
  pathAnimation: "path-animation",
  layerAnimation: "layer-animation",
  explodeAnimation: "explode-animation",
  carouselAnimation: "carousel-animation",
  particleSystem: "particle-system",
  spotLight: "volumetric-spot-light",
  pointLight: "point-light",
  volumetricCloud: "volumetric-cloud",
  panorama: "panorama",
}

const CAMERA_PIECE_TYPES = new Set([
  "arc-rotate-camera",
  "walk-camera",
  "follow-camera",
  "fps-camera",
  "third-person-camera",
  "cesium-camera",
])

const STRUCTURAL_PIECE_TYPES = new Set([
  "scene",
  "sky",
  "material-group",
  "pbr-material",
  "water-material",
  "material-ref",
  ...CAMERA_PIECE_TYPES,
])

function poseToArcRotateSpherical(
  pose: { position: TwinVector3; target: TwinVector3 },
): { alphaDeg: number; betaDeg: number; radius: number; target: TwinVector3 } {
  const dx = pose.position[0] - pose.target[0]
  const dy = pose.position[1] - pose.target[1]
  const dz = pose.position[2] - pose.target[2]
  const radius = Math.max(0.05, Math.hypot(dx, dy, dz))
  const alphaRad = Math.atan2(dz, dx)
  const cosBeta = Math.max(-1, Math.min(1, dy / radius))
  const betaRad = Math.acos(cosBeta)
  return {
    alphaDeg: Number(((alphaRad * 180) / Math.PI).toFixed(3)),
    betaDeg: Number(((betaRad * 180) / Math.PI).toFixed(3)),
    radius: Number(radius.toFixed(3)),
    target: [...pose.target],
  }
}

function writeSceneSettingsToPiece(
  piece: ReferenceKitPiece,
  twinScene: TwinSceneDocument,
): void {
  const ss = twinScene.sceneSettings
  if (!ss) return
  const opts: Record<string, unknown> = { ...piece.options }

  if (ss.worldOrigin) {
    opts["origin-adaptive-enable"] = Boolean(ss.worldOrigin.adaptive)
    opts["independent-origin-enable"] = Boolean(ss.worldOrigin.adaptive)
    const pt: TwinVector3 = [
      ss.worldOrigin.lon ?? 120,
      ss.worldOrigin.lat ?? 30.28,
      ss.worldOrigin.alt ?? 0,
    ]
    opts["independent-origin-point"] = pt
    opts["adaptive-origin-point"] = pt
    opts["adaptive-origin-altitude"] = pt[2]
    if (ss.worldOrigin.activePresetIndex !== undefined) {
      opts["origin-point-index"] = ss.worldOrigin.activePresetIndex
    }
  }
  if (ss.dayNight) {
    opts["day-night-switching-mode"] =
      ss.dayNight.mode === "elapsed"
        ? "pass"
        : ss.dayNight.mode === "system"
          ? "system"
          : "custom"
    if (ss.dayNight.hour !== undefined) opts.daytime = ss.dayNight.hour
    if (ss.dayNight.cycleMinutes !== undefined) opts["time-scale"] = ss.dayNight.cycleMinutes
    if (ss.dayNight.timezone !== undefined) opts["time-zone"] = ss.dayNight.timezone
  }
  if (ss.mainCameraId !== undefined) opts["active-camera"] = ss.mainCameraId
  if (ss.useCesiumCamera !== undefined) opts["use-cesium-camera"] = ss.useCesiumCamera
  if (ss.viewportShading !== undefined) opts["viewport-shading"] = ss.viewportShading
  if (ss.sceneMode !== undefined) opts["scene-mode"] = ss.sceneMode
  if (ss.axisHelper !== undefined) opts["mini-axis"] = ss.axisHelper
  if (ss.plotScale !== undefined) opts["marker-scale-custom"] = ss.plotScale
  if (ss.childSelectionExclusive !== undefined) {
    opts["child-selection-exclusive"] = ss.childSelectionExclusive
  }
  if (ss.compass) {
    opts["show-compass"] = Boolean(ss.compass.visible)
    if (ss.compass.offset) opts["compass-offset"] = [...ss.compass.offset]
    if (ss.compass.size) opts["compass-size"] = [...ss.compass.size]
    if (ss.compass.backgroundImage !== undefined) {
      opts["compass-background-image"] = ss.compass.backgroundImage
    }
    if (ss.compass.needleImage !== undefined) {
      opts["compass-needle-image"] = ss.compass.needleImage
    }
    if (ss.compass.scaleCompensation !== undefined) {
      opts["compass-scale-compensation"] = ss.compass.scaleCompensation
    }
  }
  if (ss.light3d) {
    opts["fast3d-mode"] =
      ss.light3d.mode === "on"
        ? "always"
        : ss.light3d.mode === "mobileOnly"
          ? "mobile"
          : ss.light3d.mode === "promptBeforeLoad"
            ? "choose"
            : ss.light3d.mode === "autoByPerformance"
              ? "performance"
              : "never"
    if (ss.light3d.minGpuScore !== undefined) opts["gpu-scores"] = ss.light3d.minGpuScore
    if (ss.light3d.cacheBytes !== undefined) opts["fast3d-cache-bytes"] = ss.light3d.cacheBytes
  }
  if (ss.quality) {
    opts["anti-aliasing"] =
      ss.quality.aa === "taa" ? "TAA" : ss.quality.aa === "none" ? "none" : "MSAA"
    if (ss.quality.msaaSamples !== undefined) opts.samples = String(ss.quality.msaaSamples)
    if (ss.quality.resolutionMode !== undefined) {
      opts["output-reference"] = ss.quality.resolutionMode === "screen" ? "screen" : "widget"
    }
    if (ss.quality.resolutionScale !== undefined) opts["output-ratio"] = ss.quality.resolutionScale
    if (ss.quality.highPosPrecision !== undefined) {
      opts["PrePass-position-type"] = ss.quality.highPosPrecision ? "high" : "low"
    }
    if (ss.quality.highColorPrecision !== undefined) {
      opts["PrePass-color-type"] = ss.quality.highColorPrecision ? "high" : "low"
    }
    if (ss.quality.highDepthPrecision !== undefined) {
      opts["PrePass-depth-type"] = ss.quality.highDepthPrecision ? "high" : "low"
    }
    if (ss.quality.disablePrepass !== undefined) {
      opts["disable-pre-pass-renderer"] = ss.quality.disablePrepass
    }
    if (ss.quality.preloadSsr !== undefined) opts["preset-ssr"] = ss.quality.preloadSsr
    if (ss.quality.preloadVolumetricLight !== undefined) {
      opts["preset-volumetric-system"] = ss.quality.preloadVolumetricLight
    }
    if (ss.quality.preloadAo !== undefined) opts["preset-gtao"] = ss.quality.preloadAo
    if (ss.quality.preloadContactShadow !== undefined) {
      opts["preset-contact-shadow"] = ss.quality.preloadContactShadow
    }
    if (ss.quality.warmupFile !== undefined) opts["shader-warmup-file"] = ss.quality.warmupFile
  }
  if (ss.postProcess) {
    const pp = ss.postProcess
    if (pp.contrast !== undefined) opts.contrast = pp.contrast
    if (pp.saturation !== undefined) opts.saturation = pp.saturation
    if (pp.hue !== undefined) opts.hue = pp.hue
    if (pp.hueIntensity !== undefined) opts.density = pp.hueIntensity
    if (pp.brightness !== undefined) opts.brightness = pp.brightness
    if (pp.toneMapping !== undefined) {
      opts["tone-mapping-type"] = pp.toneMapping === "none" ? "" : "ACES"
    }
    if (pp.vignette) {
      opts.vignette = Boolean(pp.vignette.enabled)
      if (pp.vignette.weight !== undefined) opts["vignette-weight"] = pp.vignette.weight
      if (pp.vignette.color !== undefined) opts["vignette-color"] = pp.vignette.color
    }
    if (pp.dithering) {
      opts.dithering = Boolean(pp.dithering.enabled)
      if (pp.dithering.intensity !== undefined) opts["dithering-intensity"] = pp.dithering.intensity
    }
    if (pp.colorGrading) {
      opts["color-grading"] = Boolean(pp.colorGrading.enabled)
      if (pp.colorGrading.lutUrl !== undefined) opts["grading-texture"] = pp.colorGrading.lutUrl
      if (pp.colorGrading.intensity !== undefined) {
        opts["grading-texture-level"] = pp.colorGrading.intensity
      }
    }
    if (pp.exposure) {
      opts["exposure-mode"] =
        pp.exposure.mode === "histogramAuto"
          ? "histogram"
          : pp.exposure.mode === "basicAuto"
            ? "basic"
            : "manual"
      if (pp.exposure.value !== undefined) opts.exposure = pp.exposure.value
      if (pp.exposure.compensation !== undefined) {
        opts["exposure-compensation"] = pp.exposure.compensation
      }
      if (pp.exposure.speedUp !== undefined) opts["exposure-speedUp"] = pp.exposure.speedUp
      if (pp.exposure.speedDown !== undefined) opts["exposure-speedDown"] = pp.exposure.speedDown
      if (pp.exposure.lowPercent !== undefined) opts["exposure-lowPercent"] = pp.exposure.lowPercent
      if (pp.exposure.highPercent !== undefined) {
        opts["exposure-highPercent"] = pp.exposure.highPercent
      }
    }
    if (pp.bloom) {
      opts.bloom = Boolean(pp.bloom.enabled)
      if (pp.bloom.weight !== undefined) opts["bloom-weight"] = pp.bloom.weight
      if (pp.bloom.textureRatio !== undefined) opts["bloom-texture-ratio"] = pp.bloom.textureRatio
      if (pp.bloom.kernel !== undefined) opts["bloom-level-kernel"] = pp.bloom.kernel
      if (pp.bloom.tint !== undefined) opts["bloom-level-tint"] = pp.bloom.tint
    }
    if (pp.glow) {
      opts.glow = Boolean(pp.glow.enabled)
      if (pp.glow.intensity !== undefined) opts["glow-intensity"] = pp.glow.intensity
      if (pp.glow.mainTextureRatio !== undefined) {
        opts["glow-main-texture-ratio"] = pp.glow.mainTextureRatio
      }
    }
    if (pp.ssr) {
      opts.SSR = Boolean(pp.ssr.enabled)
      if (pp.ssr.strength !== undefined) opts["SSR-strength"] = pp.ssr.strength
      if (pp.ssr.attenuation !== undefined) {
        opts["SSR-reflection-energy-attenuation"] = pp.ssr.attenuation
      }
      if (pp.ssr.blurStrength !== undefined) opts["SSR-blur-strength"] = pp.ssr.blurStrength
      if (pp.ssr.highPrecisionEdge !== undefined) {
        opts["SSR-high-precision-edge"] = pp.ssr.highPrecisionEdge
      }
    }
    if (pp.ao) {
      opts.ao = Boolean(pp.ao.enabled)
      if (pp.ao.mode !== undefined && pp.ao.mode !== "off") opts["ao-mode"] = pp.ao.mode
      if (pp.ao.ssaoStrength !== undefined) opts["ssao-strength"] = pp.ao.ssaoStrength
      if (pp.ao.ssaoRadius !== undefined) opts["ssao-radius"] = pp.ao.ssaoRadius
      if (pp.ao.gtaoMaxDistance !== undefined) opts["gtao-maxDistance"] = pp.ao.gtaoMaxDistance
      if (pp.ao.gtaoMaxPixel !== undefined) opts["gtao-maxPixel"] = pp.ao.gtaoMaxPixel
      if (pp.ao.gtaoDarkFactor !== undefined) opts["gtao-darkFactor"] = pp.ao.gtaoDarkFactor
      if (pp.ao.gtaoSteps !== undefined) opts["gtao-rayMarchSegment"] = pp.ao.gtaoSteps
    }
    if (pp.motionBlur) {
      opts.motionBlur = Boolean(pp.motionBlur.enabled)
      if (pp.motionBlur.strength !== undefined) opts["motion-blur-strength"] = pp.motionBlur.strength
      if (pp.motionBlur.samples !== undefined) opts["motion-blur-samples"] = pp.motionBlur.samples
      if (pp.motionBlur.perObject !== undefined) {
        opts["motion-blur-object"] = pp.motionBlur.perObject
      }
    }
    if (pp.dof) {
      opts.depthOfField = Boolean(pp.dof.enabled)
      if (pp.dof.factor !== undefined) opts["depth-of-field-factor"] = pp.dof.factor
      if (pp.dof.focusDistance !== undefined) {
        opts["depth-of-field-focus-distance"] = pp.dof.focusDistance
      }
      if (pp.dof.blurLevel !== undefined) opts["depth-of-field-blur-level"] = pp.dof.blurLevel
    }
    if (pp.heatDistortion) {
      opts.heatDistortion = Boolean(pp.heatDistortion.enabled)
      if (pp.heatDistortion.strength !== undefined) {
        opts["heat-distortion-strength"] = pp.heatDistortion.strength
      }
      if (pp.heatDistortion.density !== undefined) {
        opts["heat-distortion-density"] = pp.heatDistortion.density
      }
      if (pp.heatDistortion.frequency !== undefined) {
        opts["heat-distortion-frequency"] = pp.heatDistortion.frequency
      }
    }
  }

  piece.options = opts
}

function writeSkySettingsToPiece(
  piece: ReferenceKitPiece,
  twinScene: TwinSceneDocument,
): void {
  const sky = twinScene.sky
  if (!sky) return
  const opts: Record<string, unknown> = { ...piece.options }

  if (sky.type !== undefined) opts["sky-type"] = sky.type === "static" ? "static" : "dynamic3d"
  if (sky.skyColor !== undefined) opts["sky-color"] = sky.skyColor
  if (sky.skyAlpha !== undefined) opts["sky-alpha"] = sky.skyAlpha
  if (sky.skyTextureType !== undefined) opts["sky-texture-type"] = sky.skyTextureType
  if (sky.hdriUrl !== undefined) opts["sky-texture"] = sky.hdriUrl
  if (sky.skyMapIntensity !== undefined) opts["sky-texture-intensity"] = sky.skyMapIntensity
  if (sky.lensFlareIntensity !== undefined) opts["lensflare-intensity"] = sky.lensFlareIntensity
  if (sky.allowPick !== undefined) opts["allow-pick"] = sky.allowPick
  if (sky.pickDistance !== undefined) opts["pick-distance"] = sky.pickDistance

  if (sky.ambient) {
    if (sky.ambient.intensity !== undefined) opts["ambient-intensity"] = sky.ambient.intensity
    if (sky.ambient.topColor !== undefined) opts["ambient-diffuseColor"] = sky.ambient.topColor
    if (sky.ambient.bottomColor !== undefined) {
      opts["ambient-groundColor"] = sky.ambient.bottomColor
    }
  }
  if (sky.ibl) {
    if (sky.ibl.source === "sky") {
      opts["enviroment-texture"] = "sky"
    } else if (sky.ibl.url) {
      opts["enviroment-texture"] = sky.ibl.url
    }
    if (sky.ibl.reflectionIntensity !== undefined) {
      opts["enviroment-reflection-intensity"] = sky.ibl.reflectionIntensity
    }
    if (sky.ibl.diffuseIntensity !== undefined) {
      opts["enviroment-diffuse-intensity"] = sky.ibl.diffuseIntensity
    }
    if (sky.ibl.rotationDeg !== undefined) {
      opts["enviroment-texture-rotationY"] = sky.ibl.rotationDeg
    }
  }
  if (sky.sun) {
    const sun = sky.sun
    if (sun.intensity !== undefined) {
      opts["sun-enable"] = sun.intensity > 0
      opts["sun-intensity"] = sun.intensity
    }
    if (sun.color !== undefined) opts["sun-diffuse"] = sun.color
    if (sun.azimuthDeg !== undefined) opts["sun-azimuth"] = sun.azimuthDeg
    if (sun.affectSky !== undefined) opts["sun-affect-sky"] = sun.affectSky
    if (sun.atmosphereTint !== undefined) opts["auto-sun-diffuse"] = sun.atmosphereTint
    if (sun.shadowsEnabled !== undefined) opts["sun-shadowEnabled"] = sun.shadowsEnabled
    if (sun.shadowType !== undefined) {
      opts["sun-shadowGenerator-type"] =
        sun.shadowType === "standard" ? "ShadowGenerator" : "CascadedShadowGenerator"
    }
    if (sun.cascades !== undefined) opts["sun-shadowGenerator-numCascades"] = sun.cascades
    if (sun.shadowResolution !== undefined) {
      opts["sun-shadowMapSize"] = String(sun.shadowResolution)
    }
    if (sun.shadowStrength !== undefined) opts["sun-shadow-darkness"] = sun.shadowStrength
    if (sun.shadowBias !== undefined) opts["sun-shadow-bias"] = sun.shadowBias
    if (sun.shadowBias2 !== undefined) opts["sun-shadow-bias2"] = sun.shadowBias2
    if (sun.shadowNormalBias !== undefined) opts["sun-shadow-normal-bias"] = sun.shadowNormalBias
    if (sun.shadowNormalBias2 !== undefined) opts["sun-shadow-normal-bias2"] = sun.shadowNormalBias2
    if (sun.shadowRangeMode !== undefined) {
      const mapped =
        sun.shadowRangeMode === "manualFrustum"
          ? "manual-frustum"
          : sun.shadowRangeMode === "autoUpdate"
            ? "auto-update"
            : sun.shadowRangeMode === "areaBox"
              ? "area-box"
              : "default"
      opts["sun-cascadedShadow-rangeMode"] = mapped
      opts["sun-shadow-rangeMode"] = mapped
    }
    if (sun.autoCalcShadowZBounds !== undefined) {
      opts["sun-shadow-autoCalcShadowZBounds"] = sun.autoCalcShadowZBounds
    }
    if (sun.shadowAreaCenter !== undefined) opts["sun-shadow-areaCenter"] = [...sun.shadowAreaCenter]
    if (sun.shadowAreaSize !== undefined) opts["sun-shadow-areaSize"] = [...sun.shadowAreaSize]
    if (sun.shadowFrustumSize !== undefined) opts["sun-shadow-frustumSize"] = sun.shadowFrustumSize
    if (sun.spatialSizeM !== undefined) opts["shadow-distance"] = sun.spatialSizeM
    if (sun.refreshInterval !== undefined) opts["sun-shadow-refresh-rate"] = sun.refreshInterval
    if (sun.shadowLambda !== undefined) opts["sun-shadow-lambda"] = sun.shadowLambda
    if (sun.cullOutsideFrustum !== undefined) opts["sun-shadow-mesh-culling"] = sun.cullOutsideFrustum
    if (sun.maxBuildingHeight !== undefined) {
      opts["sun-shadow-max-building-height"] = sun.maxBuildingHeight
    }
    if (sun.sunShadowFillLightColor !== undefined) {
      opts["sun-shadow-fill-light-color"] = sun.sunShadowFillLightColor
    }
    if (sun.godRays) {
      opts["light-shaft-bloom-enable"] = Boolean(sun.godRays.enabled)
      if (sun.godRays.intensity !== undefined) opts["light-shaft-bloom-scale"] = sun.godRays.intensity
      if (sun.godRays.maxBrightness !== undefined) {
        opts["light-shaft-max-brightness"] = sun.godRays.maxBrightness
      }
      if (sun.godRays.color !== undefined) opts["light-shaft-bloom-tint"] = sun.godRays.color
    }
    if (sun.contactShadows) {
      opts["contact-shadow-enable"] = Boolean(sun.contactShadows.enabled)
      if (sun.contactShadows.intensity !== undefined) {
        opts["contact-shadow-darkness"] = sun.contactShadows.intensity
      }
      if (sun.contactShadows.stepCount !== undefined) {
        opts["contact-shadow-step-count"] = sun.contactShadows.stepCount
      }
      if (sun.contactShadows.rayLength !== undefined) {
        opts["contact-shadow-ray-length"] = sun.contactShadows.rayLength
      }
    }
  }
  if (sky.clouds) {
    const c = sky.clouds
    opts.cloud = Boolean(c.enabled)
    if (c.quality !== undefined) {
      opts["cloud-quality"] = c.quality === "high" ? "2" : c.quality === "medium" ? "1" : "0"
    }
    if (c.primarySteps !== undefined) opts["num-primary-steps"] = c.primarySteps
    if (c.lightSteps !== undefined) opts["num-light-steps"] = c.lightSteps
    if (c.cloudType !== undefined) opts["cloud-type"] = c.cloudType
    if (c.controlMode !== undefined) opts["cloud-control"] = c.controlMode
    if (c.useCloudMap !== undefined) opts["use-density-map"] = c.useCloudMap
    if (c.densityMapUrl !== undefined) opts["density-map"] = c.densityMapUrl
    if (c.density !== undefined) opts["density-multiplier"] = c.density
    if (c.coverage !== undefined) opts["shape-coverage"] = c.coverage
    if (c.repeat !== undefined) opts["shape-scale"] = c.repeat
    if (c.erosionStrength !== undefined) opts["erosion-factor"] = c.erosionStrength
    if (c.erosionRepeat !== undefined) opts["erosion-scale"] = c.erosionRepeat
    if (c.altitudeM !== undefined) opts["lowest-cloud-altitude"] = c.altitudeM
    if (c.thicknessM !== undefined) opts["cloud-thickness"] = c.thicknessM
    if (c.scatterColor !== undefined) opts["scattering-tint"] = c.scatterColor
    if (c.cirrusRatio !== undefined) opts["cirrus-cloudy"] = c.cirrusRatio
    if (c.cirrusType !== undefined) opts["cirrus-type"] = c.cirrusType
    if (c.cirrusDensity !== undefined) opts["cirrus-rain"] = c.cirrusDensity
    if (c.independentWind !== undefined) opts["cloud-standalone-wind-control"] = c.independentWind
    if (c.windSpeedKmh !== undefined) opts["cloud-wind-speed"] = c.windSpeedKmh
    if (c.windDirDeg !== undefined) opts["cloud-wind-direction"] = c.windDirDeg
    if (c.castShadows !== undefined) opts["cloud-shadow"] = c.castShadows
  }
  if (sky.fog) {
    const f = sky.fog
    opts["fog-enable"] = Boolean(f.enabled)
    if (f.color !== undefined) opts["fog-color"] = f.color
    if (f.density !== undefined) opts["fog-density"] = f.density
    if (f.heightFalloff !== undefined) opts["fog-height-falloff"] = f.heightFalloff
    if (f.heightOffset !== undefined) opts["fog-height-offset"] = f.heightOffset
    if (f.maxOpacity !== undefined) opts["fog-max-opacity"] = f.maxOpacity
    if (f.startDistance !== undefined) opts["fog-start-distance"] = f.startDistance
    if (f.endDistance !== undefined) opts["fog-cutoff-distance"] = f.endDistance
    if (f.maxViewAltitudeM !== undefined) opts["fog-max-observer-height"] = f.maxViewAltitudeM
    if (f.affectByAtmosphere !== undefined) opts["auto-fog-color"] = f.affectByAtmosphere
    if (f.affectBySun !== undefined) opts["sun-affects-fog-color"] = f.affectBySun
    if (f.sunScatterExponent !== undefined) {
      opts["fog-directional-inscattering-exponent"] = f.sunScatterExponent
    }
    if (f.sunScatterStart !== undefined) {
      opts["fog-directional-inscattering-start-distance"] = f.sunScatterStart
    }
    if (f.secondaryDensity !== undefined) opts["fog2-density"] = f.secondaryDensity
    if (f.secondaryFalloff !== undefined) opts["fog2-height-falloff"] = f.secondaryFalloff
    if (f.secondaryOffset !== undefined) opts["fog2-height-offset"] = f.secondaryOffset
    if (f.volumetricEnabled !== undefined) opts["volumetric-fog-enable"] = f.volumetricEnabled
    if (f.volumetricExtinctionRange !== undefined) {
      opts["volumetric-fog-extinction-scale"] = f.volumetricExtinctionRange / 500
    }
    if (f.volumetricColor !== undefined) opts["volumetric-fog-color"] = f.volumetricColor
  }
  if (sky.atmosphere) {
    const a = sky.atmosphere
    if (a.groundColor !== undefined) opts["ground-tint"] = a.groundColor
    if (a.aerialPerspective !== undefined) opts["aerial-perspective"] = a.aerialPerspective
    if (a.multiScattering !== undefined) opts["multi-scattering-factor"] = a.multiScattering
    if (a.rayleighExponent !== undefined) {
      opts["rayleigh-exponential-distribution"] = a.rayleighExponent
    }
    if (a.rayleighScale !== undefined) opts["rayleigh-scattering-scale"] = a.rayleighScale
    if (a.mieExponent !== undefined) opts["mie-exponential-distribution"] = a.mieExponent
    if (a.mieScale !== undefined) opts["mie-scattering-scale"] = a.mieScale
    if (a.mieAbsorptionScale !== undefined) opts["mie-absorption-scale"] = a.mieAbsorptionScale
    if (a.anisotropy !== undefined) opts["mie-anisotropy"] = a.anisotropy
  }
  if (sky.weather) {
    const w = sky.weather
    if (w.windSpeed !== undefined) opts["global-wind-speed"] = w.windSpeed
    if (w.windDirDeg !== undefined) opts["global-wind-direction"] = w.windDirDeg
    if (w.weatherType !== undefined) opts["select-weather"] = w.weatherType
    if (w.rainIntensity !== undefined) opts["rainfall-strength"] = w.rainIntensity
    if (w.puddleIntensity !== undefined) opts["ponding-strength"] = w.puddleIntensity
    if (w.lightningFrequency !== undefined) opts["lightning-frequency"] = w.lightningFrequency
    if (w.snowIntensity !== undefined) opts["snowfall-strength"] = w.snowIntensity
    if (w.snowAccumulation !== undefined) opts["snow-cover-strength"] = w.snowAccumulation
  }
  if (sky.birds) {
    opts.birds = Boolean(sky.birds.enabled)
    if (sky.birds.position) opts["birds-position"] = [...sky.birds.position]
    if (sky.birds.positionRange) opts["birds-position-range"] = [...sky.birds.positionRange]
    if (sky.birds.count !== undefined) opts["birds-number"] = sky.birds.count
  }
  if (sky.nightSky) {
    if (sky.nightSky.starry !== undefined) {
      opts["night-sky-enable"] = sky.nightSky.starry > 0
      opts["night-star-density"] = sky.nightSky.starry
    }
    if (sky.nightSky.lunarPhase !== undefined) opts["lunar-phase"] = sky.nightSky.lunarPhase
    if (sky.nightSky.moonScale !== undefined) opts["moon-scale"] = sky.nightSky.moonScale
  }

  piece.options = opts
}

function writeCameraToPiece(piece: ReferenceKitPiece, cam: TwinCameraDef): void {
  piece.uid = cam.id
  piece.name = cam.name
  piece.type = CAMERA_KIND_TO_PIECE_TYPE[cam.kind] ?? "arc-rotate-camera"
  const opts: Record<string, unknown> = { ...piece.options }

  if (cam.pose) {
    if (cam.kind === "arcRotate") {
      const sph = poseToArcRotateSpherical(cam.pose)
      opts["camera-alpha"] = sph.alphaDeg
      opts["camera-beta"] = sph.betaDeg
      opts["camera-radius"] = sph.radius
      opts["camera-target"] = sph.target
    } else {
      opts.position = [...cam.pose.position]
      opts["camera-target"] = [...cam.pose.target]
    }
  }
  if (cam.fov !== undefined) opts.fov = cam.fov
  if (cam.near !== undefined || cam.far !== undefined) {
    opts["z-distance"] = [cam.near ?? 0.5, cam.far ?? 5000]
  }
  if (cam.ortho !== undefined) opts["camera-mode"] = cam.ortho ? "ortho" : "perspective"
  if (cam.orthoWidth !== undefined) opts["ortho-width"] = cam.orthoWidth
  if (cam.screenOffset) opts["screen-offset"] = [...cam.screenOffset]
  if (cam.preheatOnInit !== undefined) opts["preheat-on-init"] = cam.preheatOnInit
  if (cam.earthPerspective !== undefined) opts["earth-perspective"] = cam.earthPerspective
  if (cam.limits) {
    if (cam.limits.minRadius !== undefined || cam.limits.maxRadius !== undefined) {
      opts["perspective-radius"] = [cam.limits.minRadius ?? 1, cam.limits.maxRadius ?? 5000]
    }
    if (cam.limits.minBetaDeg !== undefined || cam.limits.maxBetaDeg !== undefined) {
      opts["perspective-beta"] = [cam.limits.minBetaDeg ?? 2, cam.limits.maxBetaDeg ?? 89]
    }
    if (cam.limits.minAlphaDeg !== undefined || cam.limits.maxAlphaDeg !== undefined) {
      opts["perspective-alpha"] = [cam.limits.minAlphaDeg ?? -360, cam.limits.maxAlphaDeg ?? 360]
    }
  }
  if (cam.autoRotate) {
    opts["perspective-alpha-rotation"] = Boolean(cam.autoRotate.enabled)
    if (cam.autoRotate.speed !== undefined) {
      opts["perspective-alpha-rotation-speed"] = cam.autoRotate.speed
    }
  }
  if (cam.inertia) {
    opts["operation-setting"] = cam.inertia.customControls ? "custom" : "default"
    if (cam.inertia.wheelSensitivity !== undefined) {
      opts["wheel-delta-percentage"] = cam.inertia.wheelSensitivity / 50
    }
    if (cam.inertia.zoomInertia !== undefined) opts.inertia = cam.inertia.zoomInertia
    if (cam.inertia.panSensitivity !== undefined) {
      opts["base-panning-sensibility"] = cam.inertia.panSensitivity
    }
    if (cam.inertia.panInertia !== undefined) opts["panning-inertia"] = cam.inertia.panInertia
  }
  if (cam.speed !== undefined) opts.speed = cam.speed
  if (cam.angularSpeed !== undefined) opts["angular-speed"] = cam.angularSpeed
  if (cam.panningSpeed !== undefined) opts["panning-speed"] = cam.panningSpeed
  if (cam.wheelPrecision !== undefined) opts.wheelPrecision = cam.wheelPrecision
  if (cam.wheelFov !== undefined) opts["wheel-fov"] = cam.wheelFov
  if (cam.limitUpMove !== undefined) opts["limit-up-move"] = cam.limitUpMove
  if (cam.arrowKeyControl !== undefined) opts["arrow-key-control"] = cam.arrowKeyControl
  if (cam.followTargetId !== undefined) opts["follow-target"] = cam.followTargetId
  if (cam.followDistance !== undefined) opts["follow-distance"] = cam.followDistance
  if (cam.followDistanceLimits) opts["follow-distance-limits"] = [...cam.followDistanceLimits]
  if (cam.followHeightOffset !== undefined) opts["follow-height-offset"] = cam.followHeightOffset
  if (cam.followHeightOffsetLimits) {
    opts["follow-height-offset-limits"] = [...cam.followHeightOffsetLimits]
  }
  if (cam.followRotationDeg !== undefined) opts["follow-rotation"] = cam.followRotationDeg
  if (cam.followRotationLimits) opts["follow-rotation-limits"] = [...cam.followRotationLimits]
  if (cam.presetAvatar !== undefined) opts["preset-avatar"] = cam.presetAvatar
  if (cam.walkPath) opts["walk-path"] = cam.walkPath.map((pt) => [...pt])
  if (cam.collision) {
    opts.collision = Boolean(cam.collision.enabled)
    if (cam.collision.size) opts["collision-ellipsoid-size"] = [...cam.collision.size]
    if (cam.collision.gravity !== undefined) opts.gravity = cam.collision.gravity
    if (cam.collision.jump !== undefined) opts["enable-jumping"] = cam.collision.jump
    if (cam.collision.lockPointer !== undefined) opts["pointer-lock"] = cam.collision.lockPointer
  }

  piece.options = opts
}

function writeMaterialToPiece(piece: ReferenceKitPiece, mat: TwinMaterialDef): void {
  piece.uid = mat.id
  piece.name = mat.name
  piece.type = mat.kind === "water" ? "water-material" : "pbr-material"
  const opts: Record<string, unknown> = { ...piece.options }

  if (mat.pbr) {
    const p = mat.pbr
    if (p.ior !== undefined) opts.ior = p.ior
    if (p.unlit !== undefined) opts.unlit = p.unlit
    if (p.disableLighting !== undefined) opts.disableLighting = p.disableLighting
    if (p.backfaceCulling !== undefined) opts.backFaceCulling = p.backfaceCulling
    if (p.twoSidedLighting !== undefined) opts["separate-culling-pass"] = p.twoSidedLighting
    if (p.receiveVideoFusion !== undefined) opts["receive-video-fusion"] = p.receiveVideoFusion
    if (p.receiveSnow !== undefined) opts["plugin-snow-cover"] = p.receiveSnow
    if (p.receiveWater !== undefined) opts["plugin-ponding"] = p.receiveWater
    if (p.receiveAoRegion !== undefined) opts["receive-ao-area"] = p.receiveAoRegion
    if (p.albedoColor !== undefined) opts["albedo-color"] = p.albedoColor
    if (p.albedoTextureUrl !== undefined) opts["albedo-texture"] = p.albedoTextureUrl
    if (p.albedoUvScale) opts["albedo-texture-uvScale"] = [...p.albedoUvScale]
    if (p.albedoUvOffset) opts["albedo-texture-uvOffset"] = [...p.albedoUvOffset]
    if (p.albedoUvSet !== undefined) opts["albedo-texture-uvSet"] = p.albedoUvSet
    if (p.albedoStrength !== undefined) opts["albedo-strength"] = p.albedoStrength
    if (p.albedoAlphaChannel !== undefined) opts["albedo-texture-has-alpha"] = p.albedoAlphaChannel
    if (p.roughness !== undefined) opts.roughness = p.roughness
    if (p.metallic !== undefined) opts.metallic = p.metallic
    if (p.roughnessMetallicTextureUrl !== undefined) {
      opts["metallic-texture"] = p.roughnessMetallicTextureUrl
    }
    if (p.roughnessMetallicUvSet !== undefined) {
      opts["metallic-texture-uvSet"] = p.roughnessMetallicUvSet
    }
    if (p.normalTextureUrl !== undefined) opts["bump-texture"] = p.normalTextureUrl
    if (p.normalUvSet !== undefined) opts["bump-texture-uvSet"] = p.normalUvSet
    if (p.normalStrength !== undefined) opts["bump-texture-level"] = p.normalStrength
    if (p.normalSpace !== undefined) opts["bump-texture-space"] = p.normalSpace
    if (p.emissiveColor !== undefined) opts["emissive-color"] = p.emissiveColor
    if (p.emissiveNightOnly !== undefined) opts["emissive-at-night"] = p.emissiveNightOnly
    if (p.emissiveTextureUrl !== undefined) opts["emissive-texture"] = p.emissiveTextureUrl
    if (p.emissiveIntensity !== undefined) opts["emissive-intensity"] = p.emissiveIntensity
    if (p.lightmapTextureUrl !== undefined) opts["lightmap-texture"] = p.lightmapTextureUrl
    if (p.lightmapNightOnly !== undefined) opts["lightmap-at-night"] = p.lightmapNightOnly
    if (p.alpha !== undefined) opts["material-alpha"] = p.alpha
    if (p.transparencyMode !== undefined) {
      opts["opacity-texture-transparency-mode"] =
        p.transparencyMode === "opaque"
          ? "0"
          : p.transparencyMode === "alphaTest"
            ? "1"
            : p.transparencyMode === "alphaBlend"
              ? "2"
              : p.transparencyMode === "alphaTestAndBlend"
                ? "3"
                : "adaptive"
    }
    if (p.alphaTextureUrl !== undefined) opts["opacity-texture"] = p.alphaTextureUrl
    if (p.ssrEnabled !== undefined) opts["ssr-enabled"] = p.ssrEnabled
    if (p.reflectivityColor !== undefined) opts["reflectance-color"] = p.reflectivityColor
    if (p.f0Coeff !== undefined) opts["f0-factor"] = p.f0Coeff
    if (p.aoTextureUrl !== undefined) opts["ao-texture"] = p.aoTextureUrl
    if (p.sssColor !== undefined) opts["tint-color"] = p.sssColor
    if (p.depthOffset !== undefined) opts["zOffset-factor"] = p.depthOffset
    if (p.depthWrite !== undefined) {
      opts["depth-write"] = p.depthWrite ? "default-depth-write" : "disable-depth-write"
    }
  }

  if (mat.water) {
    const w = mat.water
    if (w.wireframe !== undefined) opts.wireframe = w.wireframe
    if (w.foamWidth !== undefined) opts["foam-width"] = w.foamWidth
    if (w.animSpeed !== undefined) opts["bump-texture-animation-speed"] = w.animSpeed
    if (w.useFlowMap !== undefined) opts["use-flowmap"] = w.useFlowMap
    if (w.flowMapUrl !== undefined) opts.flowmap = w.flowMapUrl
    if (w.flowUvScale) opts["flowmap-uvScale"] = [...w.flowUvScale]
    if (w.flowUvOffset) opts["flowmap-uvOffset"] = [...w.flowUvOffset]
    if (w.mainDirRatio !== undefined) opts["bump-texture-mix-level"] = w.mainDirRatio
    if (w.adaptiveBloom !== undefined) opts["glow-auto-adapt"] = w.adaptiveBloom
    if (w.depthAlphaFactor !== undefined) opts["depth-effect-factor"] = w.depthAlphaFactor
    if (w.maxTransparentDepth !== undefined) {
      opts["material-alpha-for-water"] = w.maxTransparentDepth
    }
  }

  piece.options = opts
}

function writeNodeToPiece(piece: ReferenceKitPiece, node: TwinSceneNode): void {
  piece.uid = node.id
  piece.name = node.name
  const props = node.props ?? {}
  if (!piece.type && typeof props.kitPieceType === "string") {
    piece.type = props.kitPieceType
  }
  if (!piece.type) {
    piece.type = NODE_KIND_TO_PIECE_TYPE[node.kind] ?? "transform-node"
  }
  const opts: Record<string, unknown> = { ...piece.options }

  for (const [k, v] of Object.entries(props)) {
    if (k === "kitPieceType" || k === "sourceLayerId" || k === "isImportedGroup") continue
    opts[k] = clonePlain(v)
  }

  if (node.visible !== undefined) {
    opts.visible = node.visible
    opts.enable = node.visible
  }
  if (node.nightOnly !== undefined) opts["show-at-night"] = node.nightOnly
  if (node.selectable !== undefined) opts.pickable = node.selectable
  if (node.highlightOnPick !== undefined) opts["highlight-on-pick"] = node.highlightOnPick
  if (node.highlightColor !== undefined) opts["highlight-color"] = node.highlightColor
  if (node.castShadows !== undefined) opts.castShadows = node.castShadows
  if (node.receiveShadows !== undefined) opts.receiveShadows = node.receiveShadows
  if (node.collision !== undefined) opts.collision = node.collision
  if (node.frustumCheck !== undefined) opts["camera-frustum-check"] = node.frustumCheck
  if (node.position) opts.position = [...node.position]
  if (node.rotationDeg) opts.rotation = [...node.rotationDeg]
  if (node.scale) opts.scaling = [...node.scale]
  if (node.materialId !== undefined) opts.materialId = node.materialId
  if (node.physics) {
    opts["enable-physics"] = Boolean(node.physics.enabled)
    if (node.physics.dynamic !== undefined) opts.dynamic = Boolean(node.physics.dynamic)
    if (node.physics.disableSync !== undefined) opts["disable-sync"] = Boolean(node.physics.disableSync)
    if (node.physics.mass !== undefined) opts.mass = node.physics.mass
    if (node.physics.shape !== undefined) opts.shape = node.physics.shape
  }
  if (node.constraint) {
    opts.constraintType = node.constraint.constraintType
    if (node.constraint.bodyANodeId !== undefined) opts.bodyANodeId = node.constraint.bodyANodeId
    if (node.constraint.bodyBNodeId !== undefined) opts.bodyBNodeId = node.constraint.bodyBNodeId
    if (node.constraint.minAngleDeg !== undefined) opts.minAngle = node.constraint.minAngleDeg
    if (node.constraint.maxAngleDeg !== undefined) opts.maxAngle = node.constraint.maxAngleDeg
    if (node.constraint.distance !== undefined) opts.distance = node.constraint.distance
    if (node.constraint.enabled !== undefined) opts.enable = node.constraint.enabled
  }

  if (node.independentOrigin) {
    opts["independent-origin-enable"] = Boolean(node.independentOrigin.enabled)
    opts["independent-origin-point"] = [
      node.independentOrigin.lon ?? 120,
      node.independentOrigin.lat ?? 30.28,
      node.independentOrigin.alt ?? 0,
    ]
  }
  if (node.distanceCheck) {
    opts["camera-distance-check"] = Boolean(node.distanceCheck.enabled)
    opts["display-distance-range"] = [
      node.distanceCheck.nearM ?? 50,
      node.distanceCheck.farM ?? 200,
    ]
    if (node.distanceCheck.cameraId !== undefined) {
      opts["check-camera"] = node.distanceCheck.cameraId
    }
  }
  if (node.popup) {
    const isMgr =
      piece.type === "marker-manager" ||
      piece.type === "marker-manager-v2" ||
      piece.type === "fence-manager" ||
      piece.type === "flyline-manager"
    const toggleKey = isMgr ? "markPanel" : "panel"
    const prefix = isMgr ? "mark-panel" : "panel"
    opts[toggleKey] = Boolean(node.popup.enabled)
    if (node.popup.panelUid !== undefined) opts[`${prefix}-uid`] = node.popup.panelUid
    if (node.popup.mode !== undefined) {
      opts[`${prefix}-way`] =
        node.popup.mode === "2dFixed"
          ? "2D_static"
          : node.popup.mode === "2dFollow"
            ? "2D"
            : "3D"
    }
    if (node.popup.size) opts[`${prefix}-size-3D`] = [...node.popup.size]
    if (node.popup.offset) opts[`${prefix}-offset-3D`] = [...node.popup.offset]
    if (node.popup.faceMode !== undefined) {
      opts[`${prefix}-face-mode`] =
        node.popup.faceMode === "always"
          ? "all"
          : node.popup.faceMode === "none"
            ? "normal"
            : "y"
    }
    if (node.popup.showMode !== undefined) {
      opts[`${prefix}-show-mode`] =
        node.popup.showMode === "hover"
          ? "hover-show"
          : node.popup.showMode === "all"
            ? "all-show"
            : node.popup.showMode === "carousel"
              ? "carousel"
              : "click"
    }
  }

  piece.options = opts

  // Sync material-ref child if present
  const children = pieceChildrenOf(piece)
  const matRef = children.find((c) => c.type === "material-ref")
  if (matRef && node.materialId !== undefined) {
    matRef.options = { ...matRef.options, "target-uid": node.materialId }
  }
}

export function syncTwinSceneBackToCityBuilderKit(
  layer: EditableLayer,
  twinScene: TwinSceneDocument,
): EditableLayer["kit"] {
  if (layer.kit?.widgetType !== "widget.3d.city-builder" || !layer.kit.source) {
    return layer.kit
  }

  const nextSource = clonePlain(layer.kit.source)
  const rootPieces = sourcePiecesOf(nextSource)
  if (rootPieces.length === 0) {
    rootPieces.push({ uid: "scene-root", name: "场景", type: "scene", options: {}, pieces: [] })
    nextSource.pieces = rootPieces
  }

  let scenePiece: ReferenceKitPiece | undefined
  let skyPiece: ReferenceKitPiece | undefined
  let materialGroupPiece: ReferenceKitPiece | undefined
  const cameraPieces = new Map<string, ReferenceKitPiece>()
  const materialPieces = new Map<string, ReferenceKitPiece>()
  const nodePieces = new Map<string, ReferenceKitPiece>()

  const indexTree = (pieces: ReferenceKitPiece[]) => {
    for (const piece of pieces) {
      const t = typeof piece.type === "string" ? piece.type : ""
      const uid = typeof piece.uid === "string" ? piece.uid : ""
      if (t === "scene" && !scenePiece) {
        scenePiece = piece
      } else if (t === "sky" && !skyPiece) {
        skyPiece = piece
      } else if (t === "material-group" && !materialGroupPiece) {
        materialGroupPiece = piece
      } else if (CAMERA_PIECE_TYPES.has(t)) {
        if (uid) cameraPieces.set(uid, piece)
      } else if (t === "pbr-material" || t === "water-material") {
        if (uid) materialPieces.set(uid, piece)
      } else if (!STRUCTURAL_PIECE_TYPES.has(t)) {
        if (uid) nodePieces.set(uid, piece)
      }
      const children = pieceChildrenOf(piece)
      if (children.length > 0) indexTree(children)
    }
  }
  indexTree(rootPieces)

  if (!scenePiece) {
    scenePiece = { uid: "scene-root", name: "场景", type: "scene", options: {}, pieces: [] }
    rootPieces.unshift(scenePiece)
  }
  writeSceneSettingsToPiece(scenePiece, twinScene)
  if (!Array.isArray(scenePiece.pieces)) scenePiece.pieces = []

  if (twinScene.sceneSettings?.dayNight?.hour !== undefined) {
    nextSource.options = {
      ...nextSource.options,
      daytime: twinScene.sceneSettings.dayNight.hour,
    }
  }

  if (twinScene.sky) {
    if (!skyPiece) {
      skyPiece = { uid: "sky-root", name: "天空", type: "sky", options: {} }
      scenePiece.pieces.push(skyPiece)
    }
    writeSkySettingsToPiece(skyPiece, twinScene)
  }

  const cameras = twinScene.cameras ?? []
  for (const cam of cameras) {
    const existing = cameraPieces.get(cam.id)
    if (existing) {
      writeCameraToPiece(existing, cam)
    } else {
      const created: ReferenceKitPiece = {
        uid: cam.id,
        name: cam.name,
        type: CAMERA_KIND_TO_PIECE_TYPE[cam.kind] ?? "arc-rotate-camera",
        options: {},
      }
      writeCameraToPiece(created, cam)
      scenePiece.pieces.push(created)
    }
  }

  const materials = twinScene.materials ?? []
  for (const mat of materials) {
    const existing = materialPieces.get(mat.id)
    if (existing) {
      writeMaterialToPiece(existing, mat)
    } else {
      const created: ReferenceKitPiece = {
        uid: mat.id,
        name: mat.name,
        type: mat.kind === "water" ? "water-material" : "pbr-material",
        options: {},
      }
      writeMaterialToPiece(created, mat)
      if (materialGroupPiece) {
        if (!Array.isArray(materialGroupPiece.pieces)) materialGroupPiece.pieces = []
        materialGroupPiece.pieces.push(created)
      } else {
        scenePiece.pieces.push(created)
      }
    }
  }

  const nodes = twinScene.nodes ?? []
  const nodeIds = new Set(nodes.map((n) => n.id))
  for (const node of nodes) {
    const existing = nodePieces.get(node.id)
    if (existing) {
      writeNodeToPiece(existing, node)
    } else {
      const pieceType =
        (typeof node.props?.kitPieceType === "string" ? node.props.kitPieceType : undefined) ??
        NODE_KIND_TO_PIECE_TYPE[node.kind] ??
        "transform-node"
      const created: ReferenceKitPiece = {
        uid: node.id,
        name: node.name,
        type: pieceType,
        options: {},
      }
      writeNodeToPiece(created, node)
      const parentPiece = node.parentId ? nodePieces.get(node.parentId) : undefined
      if (parentPiece) {
        if (!Array.isArray(parentPiece.pieces)) parentPiece.pieces = []
        parentPiece.pieces.push(created)
      } else {
        scenePiece.pieces.push(created)
      }
      nodePieces.set(node.id, created)
    }
  }

  // Prune removed top-level node pieces (preserving structural/camera/material/folded pieces)
  const FOLDED_LEAF_TYPES = new Set(["marker", "data-marker-v2", "flyline"])
  const pruneRemovedNodes = (pieces: ReferenceKitPiece[]): ReferenceKitPiece[] =>
    pieces.filter((piece) => {
      const t = typeof piece.type === "string" ? piece.type : ""
      if (!STRUCTURAL_PIECE_TYPES.has(t) && !FOLDED_LEAF_TYPES.has(t)) {
        const uid = typeof piece.uid === "string" ? piece.uid : ""
        if (uid && !nodeIds.has(uid)) {
          return false
        }
      }
      if (Array.isArray(piece.pieces)) {
        piece.pieces = pruneRemovedNodes(piece.pieces)
      }
      return true
    })

  scenePiece.pieces = pruneRemovedNodes(scenePiece.pieces)

  return {
    ...layer.kit,
    source: nextSource,
  }
}
