import { ByteBuffer } from "flatbuffers"
import { upgradeTwinScene } from "@/lib/twinSceneMigration"
import {
  BackgroundFillMode,
  CameraPoseT,
  CanvasDocumentSnapshot,
  CarouselAnimation,
  DisplayMode,
  LayoutMode,
  NodeCarouselAnimationPayloadT,
  NodeExplodeAnimationPayloadT,
  NodeFencePayloadT,
  NodeFlylinePayloadT,
  NodeGisImageryPayloadT,
  NodeGisTerrainPayloadT,
  NodeGisVectorPayloadT,
  NodeGltfModelPayloadT,
  NodeHeatmapPayloadT,
  NodeInstancedMeshPayloadT,
  NodeLayerAnimationPayloadT,
  NodeMarkerPayloadT,
  NodeMaterialBrushPayloadT,
  NodeMilitaryPlotPayloadT,
  NodeParametricLinePayloadT,
  NodeParticleSystemPayloadT,
  NodePathAnimationPayloadT,
  NodePipelinePayloadT,
  NodePointLightPayloadT,
  NodePolygonPayloadT,
  NodePrimitivePayloadT,
  NodeShallowWaterPayloadT,
  NodeSpotLightPayloadT,
  NodeStreamerPayloadT,
  NodeTerrainPayloadT,
  NodeTiles3dPayloadT,
  NodeTransformGroupPayloadT,
  NodeVegetationBrushPayloadT,
  NodeVideoFusionPayloadT,
  NodeVolumetricCloudPayloadT,
  NodePanoramaPayloadT,
  NodeWaterBodyPayloadT,
  SceneView,
  TextAlign,
  TwinAlphaBlendMode,
  TwinAoMode,
  TwinAutoSelectMode,
  TwinBrushStrokeT,
  TwinCameraKind,
  TwinCarouselGroupT,
  TwinCloudQuality,
  TwinConstraintConfigT,
  TwinDataBindingMode,
  TwinDayNightMode,
  TwinDofBlurLevel,
  TwinEasingKind,
  TwinEmitterShape,
  TwinExposureMode,
  TwinFaceCameraMode,
  TwinFlylinePairT,
  TwinGisImageryProvider,
  TwinGisProjection,
  TwinGisTerrainProvider,
  TwinGisVectorFormat,
  TwinHeatmapMode,
  TwinHeatmapPointT,
  TwinIblSource,
  TwinLayerSelectAnimMode,
  TwinLight3dMode,
  TwinLineKind,
  TwinLineSegmentT,
  TwinMarkerItemT,
  TwinMarkerStateT,
  TwinMaterialKind,
  TwinMonomerZoneT,
  TwinNodeKind as FbsTwinNodeKind,
  TwinNodePayload,
  TwinNormalSpace,
  TwinOutflowPointT,
  TwinPathTrailKind,
  TwinPhysicsConfigT,
  TwinPopupMode,
  TwinPopupShowMode,
  TwinPrimitiveShape,
  TwinPropEntryT,
  TwinPropValue,
  TwinResolutionMode,
  TwinSceneDimensionMode,
  TwinShadowKind,
  TwinShadowRangeMode,
  TwinSkyType,
  TwinStreamerDirection,
  TwinTerrainFlattenZoneT,
  TwinTilesColorRuleT,
  TwinToneMappingKind,
  TwinTransform3dT,
  TwinTransparencyMode,
  TwinVegetationInstanceT,
  TwinVideoFusionKind,
  TwinViewportShading,
  TwinWaterKind,
  TwinWaterSurfaceType,
  TwinWaterWaveKind,
  TwinWaterWaveshape,
  TwinWeatherKind,
  Vec2T,
  Vec3dT,
  Vec3T,
  WidgetBorderStyle,
  WidgetCategory,
  type CanvasBoard,
  type Rgba,
  type TwinNodeExt,
  type TwinNodeExtT,
  type TwinSceneDocument as FbsTwinSceneDocument,
  type TwinSceneDocumentT,
  type WidgetConfig as FbsWidgetConfig,
  type WidgetStyle as FbsWidgetStyle,
} from "@/lib/generated/canvas-document/canvas_document"
import { DEFAULT_BOARD_SETTINGS } from "@/lib/boardRuntimeDefaults"
import type {
  BoardBackgroundFillMode,
  BoardCarouselAnimation,
  BoardDisplayMode,
  BoardLayoutMode,
  BoardSettings,
  ComponentCategoryId,
  WidgetConfig,
  WidgetTextAlign,
} from "@/lib/editorTypes"
import type { Cuboid, Scene, Vector } from "@/lib/projects"
import type {
  TwinCameraDef,
  TwinDataBinding,
  TwinExtensionScript,
  TwinInteractionRule,
  TwinMaterialDef,
  TwinNodeKind,
  TwinSceneDocument,
  TwinSceneNode,
} from "@/lib/twinSceneTypes"
import { clampWebMercatorLat } from "@/lib/gisGuards"
import { optSafeWireUrl } from "@/lib/urlSafety"

const safeStr = (v: unknown, fallback = ""): string => (typeof v === "string" ? v : fallback)
const optStr = (v: unknown): string | null => (typeof v === "string" && v.length > 0 ? v : null)
const num = (v: unknown, fallback: number): number =>
  typeof v === "number" && Number.isFinite(v) ? v : fallback
/** Normalizes decoded FlatBuffers `float32` values so `0.12_f32` does not expand to `0.11999999731779099`. */
const cleanF32 = (v: number): number => {
  if (!Number.isFinite(v)) return v
  return v === 0 ? 0 : Number(v.toPrecision(7))
}
const bool = (v: unknown, fallback: boolean): boolean => (typeof v === "boolean" ? v : fallback)

const vec2T = (v: unknown, fb: [number, number] = [0, 0]): Vec2T =>
  Array.isArray(v) && v.length >= 2
    ? new Vec2T(num(v[0], fb[0]), num(v[1], fb[1]))
    : new Vec2T(fb[0], fb[1])

const vec3T = (v: unknown, fb: [number, number, number] = [0, 0, 0]): Vec3T =>
  Array.isArray(v) && v.length >= 3
    ? new Vec3T(num(v[0], fb[0]), num(v[1], fb[1]), num(v[2], fb[2]))
    : new Vec3T(fb[0], fb[1], fb[2])

const vec3dT = (v: unknown, fb: [number, number, number] = [0, 0, 0]): Vec3dT =>
  Array.isArray(v) && v.length >= 2
    ? new Vec3dT(num(v[0], fb[0]), num(v[1], fb[1]), num(v[2], fb[2]))
    : new Vec3dT(fb[0], fb[1], fb[2])

const xzVec2List = (v: unknown): Vec2T[] =>
  Array.isArray(v)
    ? v.map((p) => {
        if (Array.isArray(p) && p.length >= 3) {
          return new Vec2T(num(p[0], 0), num(p[2], 0))
        }
        return vec2T(p)
      })
    : []

const vec3List = (v: unknown): Vec3T[] =>
  Array.isArray(v) ? v.map((p) => vec3T(p)) : []

const vec3dList = (v: unknown): Vec3dT[] =>
  Array.isArray(v) ? v.map((p) => vec3dT(p)) : []

const strList = (v: unknown): string[] =>
  Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : []

const fromVec2 = (v: Vec2T | null | undefined, fb: [number, number] = [0, 0]): [number, number] =>
  v ? [v.x, v.y] : fb

const fromVec3 = (
  v: Vec3T | null | undefined,
  fb: [number, number, number] = [0, 0, 0],
): [number, number, number] => (v ? [v.x, v.y, v.z] : fb)

const fromVec3d = (
  v: Vec3dT | null | undefined,
  fb: [number, number, number] = [0, 0, 0],
): [number, number, number] => (v ? [v.x, v.y, v.z] : fb)

const s = (v: string | Uint8Array | null | undefined, fb = ""): string =>
  typeof v === "string" ? v : fb
const optS = (v: string | Uint8Array | null | undefined): string | undefined =>
  typeof v === "string" && v.length > 0 ? v : undefined

function mapPrimitiveShape(v: unknown): TwinPrimitiveShape {
  switch (v) {
    case "sphere":
      return TwinPrimitiveShape.Sphere
    case "cylinder":
      return TwinPrimitiveShape.Cylinder
    case "cone":
      return TwinPrimitiveShape.Cone
    case "plane":
    case "ground":
      return TwinPrimitiveShape.Plane
    case "polygonPlane":
    case "polygon":
      return TwinPrimitiveShape.PolygonPlane
    case "curvedPatch":
      return TwinPrimitiveShape.CurvedPatch
    default:
      return TwinPrimitiveShape.Box
  }
}

function unmapPrimitiveShape(v: TwinPrimitiveShape): string {
  switch (v) {
    case TwinPrimitiveShape.Sphere:
      return "sphere"
    case TwinPrimitiveShape.Cylinder:
      return "cylinder"
    case TwinPrimitiveShape.Cone:
      return "cone"
    case TwinPrimitiveShape.Plane:
      return "plane"
    case TwinPrimitiveShape.PolygonPlane:
      return "polygonPlane"
    case TwinPrimitiveShape.CurvedPatch:
      return "curvedPatch"
    default:
      return "box"
  }
}

function mapFaceCamera(v: unknown): TwinFaceCameraMode {
  if (v === "always" || v === "all") return TwinFaceCameraMode.Always
  if (v === "verticalOnly" || v === "y") return TwinFaceCameraMode.VerticalOnly
  return TwinFaceCameraMode.None
}

function unmapFaceCamera(v: TwinFaceCameraMode): "none" | "always" | "verticalOnly" {
  if (v === TwinFaceCameraMode.Always) return "always"
  if (v === TwinFaceCameraMode.VerticalOnly) return "verticalOnly"
  return "none"
}

function mapAlphaBlend(v: unknown): TwinAlphaBlendMode {
  const normalized = typeof v === "number" ? String(v) : typeof v === "string" ? v.trim() : ""
  switch (normalized) {
    case "0":
    case "disable":
      return TwinAlphaBlendMode.Disable
    case "1":
    case "add":
      return TwinAlphaBlendMode.Add
    case "2":
    case "combine":
      return TwinAlphaBlendMode.Combine
    case "3":
    case "subtract":
      return TwinAlphaBlendMode.Subtract
    case "4":
    case "multiply":
      return TwinAlphaBlendMode.Multiply
    case "5":
    case "maximized":
      return TwinAlphaBlendMode.Maximized
    case "6":
    case "oneOne":
      return TwinAlphaBlendMode.OneOne
    case "7":
    case "8":
    case "preMultiplied":
    case "preMultipliedPorterDuff":
      return TwinAlphaBlendMode.PreMultiplied
    case "9":
    case "interpolate":
      return TwinAlphaBlendMode.Interpolate
    case "10":
    case "screenMode":
      return TwinAlphaBlendMode.ScreenMode
    default:
      return TwinAlphaBlendMode.Combine
  }
}

function unmapAlphaBlend(v: TwinAlphaBlendMode): string {
  switch (v) {
    case TwinAlphaBlendMode.OneOne:
      return "oneOne"
    case TwinAlphaBlendMode.Add:
      return "add"
    case TwinAlphaBlendMode.Subtract:
      return "subtract"
    case TwinAlphaBlendMode.Multiply:
      return "multiply"
    case TwinAlphaBlendMode.Maximized:
      return "maximized"
    case TwinAlphaBlendMode.PreMultiplied:
      return "preMultiplied"
    case TwinAlphaBlendMode.ScreenMode:
      return "screenMode"
    case TwinAlphaBlendMode.Disable:
      return "disable"
    case TwinAlphaBlendMode.Interpolate:
      return "interpolate"
    default:
      return "combine"
  }
}

function mapEmitterShape(v: unknown): TwinEmitterShape {
  switch (typeof v === "string" ? v.trim().toLowerCase() : "") {
    case "box":
      return TwinEmitterShape.Box
    case "cone":
      return TwinEmitterShape.Cone
    case "cylinder":
      return TwinEmitterShape.Cylinder
    case "hemisphere":
    case "hemispheric":
      return TwinEmitterShape.Hemisphere
    case "sphere":
      return TwinEmitterShape.Sphere
    default:
      return TwinEmitterShape.Point
  }
}

function unmapEmitterShape(v: TwinEmitterShape): string {
  switch (v) {
    case TwinEmitterShape.Box:
      return "box"
    case TwinEmitterShape.Cone:
      return "cone"
    case TwinEmitterShape.Cylinder:
      return "cylinder"
    case TwinEmitterShape.Hemisphere:
      return "hemisphere"
    case TwinEmitterShape.Sphere:
      return "sphere"
    default:
      return "point"
  }
}

function encodeFlattenZones(raw: unknown): TwinTerrainFlattenZoneT[] {
  if (!Array.isArray(raw)) return []
  return raw
    .filter((z): z is Record<string, unknown> => Boolean(z && typeof z === "object"))
    .map(
      (z) =>
        new TwinTerrainFlattenZoneT(
          safeStr(z.id),
          safeStr(z.name),
          vec3dList(z.polygon ?? z.points),
          num(z.heightOffset, 0),
        ),
    )
}

function decodeFlattenZones(zones: TwinTerrainFlattenZoneT[]) {
  return zones.map((z) => ({
    id: s(z.id),
    name: s(z.name),
    polygon: z.polygon.map((p) => fromVec3d(p)),
    heightOffset: z.heightOffset,
  }))
}

function looksGeodeticPair(fromRaw: unknown, toRaw: unknown): boolean {
  if (!Array.isArray(fromRaw) || !Array.isArray(toRaw) || fromRaw.length < 2 || toRaw.length < 2) {
    return false
  }
  const f0 = num(fromRaw[0], Number.NaN)
  const f1 = num(fromRaw[1], Number.NaN)
  const t0 = num(toRaw[0], Number.NaN)
  const t1 = num(toRaw[1], Number.NaN)
  if (![f0, f1, t0, t1].every(Number.isFinite)) return false
  if (Math.abs(f0) > 180 || Math.abs(t0) > 180 || Math.abs(f1) > 90 || Math.abs(t1) > 90) {
    return false
  }
  if (Math.abs(f0) >= 50 || Math.abs(t0) >= 50) return true
  const hasFractional =
    !Number.isInteger(f0) || !Number.isInteger(f1) || !Number.isInteger(t0) || !Number.isInteger(t1)
  return hasFractional && (Math.abs(f1) >= 20 || Math.abs(t1) >= 20) && f0 !== 0 && t0 !== 0
}

function parseMarkerLodDistance(raw: unknown, fallback: number): number {
  if (typeof raw === "number") {
    return Number.isFinite(raw) && raw >= 0 ? raw : fallback
  }
  if (Array.isArray(raw)) {
    const picked = raw.length >= 2 ? raw[1] : raw.length === 1 ? raw[0] : undefined
    if (picked !== undefined) {
      const n = typeof picked === "string" ? Number(picked) : picked
      return num(n, fallback)
    }
    return fallback
  }
  if (typeof raw === "string") {
    const matches = raw.match(/-?\d+(?:\.\d+)?/g)
    if (matches && matches.length >= 2) return num(Number(matches[1]), fallback)
    if (matches && matches.length === 1) return num(Number(matches[0]), fallback)
  }
  return fallback
}

export type TwinPayloadUnionTuple = [TwinNodePayload, TwinNodeExtT["payload"]]

export function encodeTwinPhysicsConfig(n: Pick<TwinSceneNode, "physics" | "props">): TwinPhysicsConfigT | null {
  const ph = n.physics
  const p = n.props ?? {}
  const enabled = ph ? Boolean(ph.enabled) : bool(p.enablePhysics ?? p["enable-physics"], false)
  const hasExplicit =
    Boolean(ph) ||
    p.enablePhysics !== undefined ||
    p["enable-physics"] !== undefined ||
    p.dynamic !== undefined ||
    p.disableSync !== undefined ||
    p["disable-sync"] !== undefined ||
    p.mass !== undefined ||
    p.physicsShape !== undefined
  if (!hasExplicit) return null
  const shapeRaw = ph?.shape ?? (typeof p.physicsShape === "string" ? p.physicsShape : typeof p.shape === "string" ? p.shape : "box")
  return new TwinPhysicsConfigT(
    enabled,
    ph?.dynamic !== undefined ? Boolean(ph.dynamic) : bool(p.dynamic, false),
    ph?.disableSync !== undefined ? Boolean(ph.disableSync) : bool(p.disableSync ?? p["disable-sync"], false),
    num(ph?.mass ?? p.mass, 0),
    safeStr(shapeRaw, "box"),
  )
}

export function encodeTwinConstraintConfig(
  n: Pick<TwinSceneNode, "parentId" | "constraint" | "props">,
): TwinConstraintConfigT | null {
  const co = n.constraint
  const p = n.props ?? {}
  if (!co && p.kitPieceType !== "physics-constraint") return null
  const angleLimit = Array.isArray(p.angleLimit) ? p.angleLimit : undefined
  return new TwinConstraintConfigT(
    safeStr(co?.constraintType ?? p.constraintType ?? p["constraint-type"], "hinge"),
    safeStr(co?.bodyANodeId ?? p.bodyANodeId ?? p["body-a-id"]),
    safeStr(co?.bodyBNodeId ?? p.bodyBNodeId ?? p["body-b-id"] ?? n.parentId),
    num(co?.minAngleDeg ?? angleLimit?.[0] ?? p.minAngle ?? p["min-angle"], 0),
    num(co?.maxAngleDeg ?? angleLimit?.[1] ?? p.maxAngle ?? p["max-angle"], 0),
    Math.max(0, num(co?.distance ?? p.distance, 0)),
    co?.enabled !== undefined ? Boolean(co.enabled) : bool(p.enable ?? p.enabled, true),
  )
}

function encodeCarouselGroups(p: Record<string, unknown>): TwinCarouselGroupT[] {
  if (Array.isArray(p.groups)) {
    return p.groups
      .filter((g): g is Record<string, unknown> => Boolean(g && typeof g === "object"))
      .map((g) => {
        const targets = strList(g.targetNodeIds ?? g.targets)
        const pKind = typeof g.perspectiveKind === "number" ? g.perspectiveKind : 0
        const pVals = Array.isArray(g.perspectiveValues)
          ? g.perspectiveValues.filter((v): v is number => typeof v === "number" && Number.isFinite(v))
          : []
        return new TwinCarouselGroupT(targets, pKind, pVals)
      })
  }
  const groupCount = Math.max(0, Math.min(256, Math.trunc(num(p.groupCount, 0))))
  if (groupCount > 0) {
    const out: TwinCarouselGroupT[] = []
    for (let k = 1; k <= groupCount; k += 1) {
      const targets = strList(p[`group:${k}:targets`])
      const persp1 = Array.isArray(p[`group:${k}:presetPerspective1`])
        ? (p[`group:${k}:presetPerspective1`] as unknown[])
        : null
      const persp2 = Array.isArray(p[`group:${k}:presetPerspective2`])
        ? (p[`group:${k}:presetPerspective2`] as unknown[])
        : null
      let pKind = typeof p[`group:${k}:perspectiveKind`] === "number" ? (p[`group:${k}:perspectiveKind`] as number) : 0
      let rawVals = Array.isArray(p[`group:${k}:perspectiveValues`])
        ? (p[`group:${k}:perspectiveValues`] as unknown[])
        : []
      if (pKind === 0 && persp1 && persp1.length >= 6) {
        pKind = 1
        rawVals = persp1
      } else if (pKind === 0 && persp2 && persp2.length >= 7) {
        pKind = 2
        rawVals = persp2
      }
      const pVals = rawVals.filter((v): v is number => typeof v === "number" && Number.isFinite(v))
      out.push(new TwinCarouselGroupT(targets, pKind, pVals))
    }
    return out
  }
  const fallbackTargets = strList(p.targetNodeIds)
  return fallbackTargets.map((id) => new TwinCarouselGroupT([id], 0, []))
}

/** Encode any of the 30 `TwinNodeKind` payloads into native FlatBuffers union variants. */
export function encodeTwinNodePayload(
  kind: TwinNodeKind | string | undefined,
  props: Record<string, unknown> | undefined,
  nodePosition?: readonly number[] | null,
  nodeNightOnly?: boolean,
): TwinPayloadUnionTuple {
  const p = props ?? {}
  switch (kind) {
    case "transformGroup":
      return [
        TwinNodePayload.NodeTransformGroupPayload,
        new NodeTransformGroupPayloadT(optStr(p.kitPieceType), bool(p.collapsed, false)),
      ]
    case "gltfModel": {
      const modelUrl =
        p.isMap3d === true ? "" : (optSafeWireUrl(p.modelUrl ?? p.gltfUrl) ?? "")
      return [
        TwinNodePayload.NodeGltfModelPayload,
        new NodeGltfModelPayloadT(
          modelUrl,
          bool(p["show-children"] ?? p.showSubElements, true),
          bool(p.clippingEnabled, false),
          vec3T(p.clippingNormal, [0, 1, 0]),
          num(p.clippingDistance, 0),
          strList(p.animationClips),
          optStr(p.activeClip),
        ),
      ]
    }
    case "primitive": {
      const groundSize = Array.isArray(p["ground-size"]) ? p["ground-size"] : undefined
      return [
        TwinNodePayload.NodePrimitivePayload,
        new NodePrimitivePayloadT(
          mapPrimitiveShape(p.shape),
          num(p.radius, 0.5),
          num(p.hemisphereRatio, 1),
          num(p.width ?? groundSize?.[0], 1),
          num(p.height, 1),
          num(p.depth ?? groundSize?.[1], 1),
          Math.max(1, Math.trunc(num(p.subdivisions, 16))),
          xzVec2List(p.polygonPoints ?? p.points),
          bool(p.useIndependentOrigin, false),
          bool(p["sync-rotation"] ?? p.syncRotation ?? p.followPathRotation, false),
          bool(p.receiveDecals, false),
          mapFaceCamera(p.faceCamera),
          bool(p.skipShallowWater, false),
          bool(p.useVertexColors, false),
          Math.trunc(num(p.alphaIndex, 0)),
          num(p.reflectionThickness, 10),
          bool(p.vrGround, false),
          bool(p.heatDistortion, false),
          bool(p.isRoom, false),
          optStr(p.clippingTargetId),
        ),
      ]
    }
    case "instancedMesh": {
      const instances = Array.isArray(p.instances)
        ? p.instances
            .filter((i): i is Record<string, unknown> => Boolean(i && typeof i === "object"))
            .map(
              (i) =>
                new TwinTransform3dT(
                  vec3T(i.position, [0, 0, 0]),
                  vec3T(i.rotationDeg, [0, 0, 0]),
                  vec3T(i.scale, [1, 1, 1]),
                ),
            )
        : []
      return [
        TwinNodePayload.NodeInstancedMeshPayload,
        new NodeInstancedMeshPayloadT(
          optSafeWireUrl(p.sourceModelUrl ?? p.modelUrl ?? p.gltfUrl) ?? "",
          instances,
          num(p.lodDistance, 500),
        ),
      ]
    }
    case "parametricLine": {
      const rawLineKind = p.lineKind ?? p.lineType
      const lineKind =
        rawLineKind === "dashed"
          ? TwinLineKind.Dashed
          : rawLineKind === "segmentGroup" || rawLineKind === "segments"
            ? TwinLineKind.SegmentGroup
            : TwinLineKind.Solid
      const pts = vec3List(p.points)
      let segments = Array.isArray(p.segments)
        ? p.segments
            .filter((sg): sg is Record<string, unknown> => Boolean(sg && typeof sg === "object"))
            .map((sg) => new TwinLineSegmentT(vec3T(sg.start), vec3T(sg.end)))
        : []
      if (lineKind === TwinLineKind.SegmentGroup && segments.length === 0 && pts.length >= 2) {
        segments = []
        for (let i = 0; i + 1 < pts.length; i += 2) {
          const a = pts[i]!
          const b = pts[i + 1]!
          segments.push(
            new TwinLineSegmentT(
              new Vec3T(a.x, a.y, a.z),
              new Vec3T(b.x, b.y, b.z),
            ),
          )
        }
      }
      return [
        TwinNodePayload.NodeParametricLinePayload,
        new NodeParametricLinePayloadT(
          lineKind,
          pts,
          segments,
          safeStr(p.color, "#38bdf8"),
          num(p.width ?? p.lineWidth, 1),
          num(p.dashSize, 0.5),
          num(p.gapSize, 0.25),
        ),
      ]
    }
    case "gisImagery": {
      const provRaw =
        typeof (p.provider ?? p.sourceType) === "string"
          ? String(p.provider ?? p.sourceType).trim().toLowerCase()
          : ""
      const prov =
        provRaw === "wmts"
          ? TwinGisImageryProvider.Wmts
          : provRaw === "arcgis"
            ? TwinGisImageryProvider.ArcGis
            : provRaw === "supermap"
              ? TwinGisImageryProvider.SuperMap
              : provRaw === "cesiumion" || provRaw === "cesium_ion"
                ? TwinGisImageryProvider.CesiumIon
                : provRaw === "preset"
                  ? TwinGisImageryProvider.Preset
                  : TwinGisImageryProvider.UrlTemplate
      const proj =
        p.projection === "plateCarree"
          ? TwinGisProjection.PlateCarree
          : p.projection === "customLocal"
            ? TwinGisProjection.CustomLocal
            : TwinGisProjection.WebMercator
      const bounds =
        p.bounds && typeof p.bounds === "object" && !Array.isArray(p.bounds)
          ? (p.bounds as Record<string, unknown>)
          : undefined
      const rawSouth = num(p.southDeg ?? bounds?.south, -85)
      const rawNorth = num(p.northDeg ?? bounds?.north, 85)
      const southDeg =
        proj === TwinGisProjection.WebMercator ? clampWebMercatorLat(rawSouth).lat : rawSouth
      const northDeg =
        proj === TwinGisProjection.WebMercator ? clampWebMercatorLat(rawNorth).lat : rawNorth
      return [
        TwinNodePayload.NodeGisImageryPayload,
        new NodeGisImageryPayloadT(
          prov,
          optStr(p.presetId),
          optSafeWireUrl(p.urlTemplate ?? p.url ?? p.imageAddress),
          optStr(p.wmtsLayer),
          optStr(p.wmtsStyle),
          optStr(p.wmtsTileMatrixSet),
          optStr(p.assetId),
          proj,
          Math.trunc(num(p.maxLod ?? p.maxZoom, 18)),
          Math.trunc(num(p.level0TilesX, 1)),
          Math.trunc(num(p.level0TilesY, 1)),
          num(p.westDeg ?? bounds?.west, -180),
          southDeg,
          num(p.eastDeg ?? bounds?.east, 180),
          northDeg,
          num(p.opacity, 1),
          num(p.brightness, 1),
          num(p.contrast, 1),
          num(p.hue, 0),
          num(p.saturation, 1),
          bool(p.isTestImagery, false),
        ),
      ]
    }
    case "gisTerrain": {
      const provRaw = typeof p.provider === "string" ? p.provider.trim().toLowerCase() : ""
      const prov =
        provRaw === "arcgisterrain" || provRaw === "arcgis"
          ? TwinGisTerrainProvider.ArcGisTerrain
          : provRaw === "preset"
            ? TwinGisTerrainProvider.Preset
            : TwinGisTerrainProvider.CesiumTerrain
      const autoFlattenHalf = Math.max(
        60,
        Math.min(400, Math.round(Math.min(num(p.width, 200), num(p.depth, 200)) * 0.15)),
      )
      const explicitZones =
        Array.isArray(p.flattenZones) && p.flattenZones.length > 0
          ? p.flattenZones
          : Array.isArray(p.flattenPolygons) && p.flattenPolygons.length > 0
            ? p.flattenPolygons
            : p.flattenPolygons === true
              ? [
                  {
                    id: "auto-flatten-pad",
                    name: "默认压平区",
                    heightOffset: num(p.flattenHeight, 0),
                    polygon: [
                      [-autoFlattenHalf, 0, -autoFlattenHalf],
                      [autoFlattenHalf, 0, -autoFlattenHalf],
                      [autoFlattenHalf, 0, autoFlattenHalf],
                      [-autoFlattenHalf, 0, autoFlattenHalf],
                    ],
                  },
                ]
              : []
      return [
        TwinNodePayload.NodeGisTerrainPayload,
        new NodeGisTerrainPayloadT(
          prov,
          optStr(p.presetId),
          optSafeWireUrl(p.url ?? p["url-template"] ?? p.urlTemplate),
          optStr(p.assetId),
          encodeFlattenZones(explicitZones),
        ),
      ]
    }
    case "tiles3d": {
      const colorRules = Array.isArray(p.colorRules)
        ? p.colorRules
            .filter((r): r is Record<string, unknown> => Boolean(r && typeof r === "object"))
            .map((r) => new TwinTilesColorRuleT(safeStr(r.expression), safeStr(r.color, "#ffffff")))
        : []
      const rawMonomers = p.monomers ?? p.monomerizations
      const monomers = Array.isArray(rawMonomers)
        ? rawMonomers
            .filter((m): m is Record<string, unknown> => Boolean(m && typeof m === "object"))
            .map(
              (m) =>
                new TwinMonomerZoneT(
                  safeStr(m.id),
                  safeStr(m.name),
                  vec3dList(m.polygon ?? m.points),
                  safeStr(m.overlayColor, "#38bdf8"),
                  bool(m.cull, false),
                  bool(m.flatten, false),
                  num(m.heightOffset, 0),
                  bool(m.listenHover, true),
                  num(m.cullPrecision, 1),
                  optStr(m.popupPanelUid),
                ),
            )
        : []
      return [
        TwinNodePayload.NodeTiles3dPayload,
        new NodeTiles3dPayloadT(
          optSafeWireUrl(p.tilesetUrl ?? p.url) ?? "",
          num(p.lonOffset, 0),
          num(p.latOffset, 0),
          num(p.heightOffset, 0),
          num(p.opacity, 1),
          num(p.exposure, 1),
          bool(p.independentLighting ?? p.lightingOverride, false),
          num(p.envIntensity, 0.4),
          num(p.sunIntensity, 0.8),
          num(p.brightness, 1),
          num(p.contrast, 1),
          num(p.hue, 0),
          num(p.value, 1),
          num(p.saturation, 1),
          bool(p.skipLevels ?? p.skipLevelOfDetail, false),
          bool(p.preferLeafTiles, false),
          bool(p.preloadHidden, false),
          num(p.imageRoughness ?? p.maximumScreenSpaceError, 16),
          Math.max(0, Math.trunc(num(p.cacheMb, 512))),
          colorRules,
          monomers,
        ),
      ]
    }
    case "gisVector": {
      const fmtRaw = typeof p.format === "string" ? p.format.trim().toLowerCase() : ""
      const fmt =
        fmtRaw === "wfs"
          ? TwinGisVectorFormat.Wfs
          : fmtRaw === "mvt"
            ? TwinGisVectorFormat.Mvt
            : fmtRaw === "shapefile" || fmtRaw === "shp"
              ? TwinGisVectorFormat.Shapefile
              : TwinGisVectorFormat.GeoJson
      return [
        TwinNodePayload.NodeGisVectorPayload,
        new NodeGisVectorPayloadT(
          fmt,
          optSafeWireUrl(p.url) ?? "",
          safeStr(p.overlayColor ?? p.color, "#38bdf8"),
          bool(p.clickable, true),
          safeStr(p.selectedColor, "#facc15"),
          Math.trunc(num(p.decimalPrecision, 6)),
          optStr(p.heightProperty ?? p.heightField ?? p.extrudeField),
          bool(p.showLabel ?? p.showLabels, false),
          optStr(p.labelTemplate),
          bool(p.disableDepthTest, false),
          num(p.extrudeScale, 1),
        ),
      ]
    }
    case "water": {
      const wk =
        p.waterKind === "ocean"
          ? TwinWaterKind.Ocean
          : p.waterKind === "pool"
            ? TwinWaterKind.Pool
            : p.waterKind === "river"
              ? TwinWaterKind.River
              : TwinWaterKind.Lake
      const wave =
        (p.waveKind ?? p.waveType) === "fft" ? TwinWaterWaveKind.Fft : TwinWaterWaveKind.Gerstner
      const groundSize = Array.isArray(p["ground-size"]) ? p["ground-size"] : undefined
      const defaultWaterSpan = p.waterKind === "ocean" ? 1000 : 50
      return [
        TwinNodePayload.NodeWaterBodyPayload,
        new NodeWaterBodyPayloadT(
          wk,
          wave,
          num(p.sizeX ?? groundSize?.[0], defaultWaterSpan),
          num(p.sizeZ ?? groundSize?.[1], defaultWaterSpan),
          Math.max(1, Math.trunc(num(p.subdivisions ?? p["ground-subdivisions"], 100))),
          bool(p.useCurve ?? p["curve-polygon"], wk === TwinWaterKind.River),
          vec3List(p.points),
          num(p.widthRatio ?? p["width-scale"], 1),
          num(p.smoothness ?? p.smooth, 0.5),
          bool(p.closed ?? p.close, false),
          num(p.ssrThickness, 10),
        ),
      ]
    }
    case "shallowWater": {
      const hasOutflowPoints = Array.isArray(p.outflowPoints)
      const emitterObj =
        !hasOutflowPoints && p.emitter && typeof p.emitter === "object" && !Array.isArray(p.emitter)
          ? (p.emitter as Record<string, unknown>)
          : null
      const outflows = hasOutflowPoints
        ? (p.outflowPoints as unknown[])
            .filter((o): o is Record<string, unknown> => Boolean(o && typeof o === "object"))
            .map((o) => new TwinOutflowPointT(vec3T(o.position), num(o.radius, 1), num(o.flowRate, 1)))
        : emitterObj
          ? [
              new TwinOutflowPointT(
                vec3T(emitterObj.position),
                num(emitterObj.radius, 1),
                num(emitterObj.flowRate, 1),
              ),
            ]
          : []
      const simWidth = num(p.simWidth ?? p["simulation-range-width"] ?? p.width, 64)
      const simLength = num(p.simLength ?? p["simulation-range-height"] ?? p.length, 64)
      const resolution = num(p.resolution, Number.NaN)
      const fallbackPrecision =
        Number.isFinite(resolution) && resolution > 0
          ? Math.min(20.0, Math.max(0.15, Math.abs(simWidth) / resolution))
          : 1
      return [
        TwinNodePayload.NodeShallowWaterPayload,
        new NodeShallowWaterPayloadT(
          simWidth,
          simLength,
          num(p.precision ?? p["simulation-precision"], fallbackPrecision),
          num(p.updateSpeed ?? p["update-times-per-frame"] ?? p.speed, 5),
          bool(p.running, true),
          safeStr(p.refractionColor ?? p["refraction-color"], "#008099"),
          safeStr(p.scatterColor ?? p["scatter-color"] ?? p["scattering-color"], "#338c8c"),
          num(p.maxTransparentDepth ?? p["max-transparent-depth"] ?? p["absorption-distance"], 15),
          bool(p.foamEnabled ?? p["enable-foam"] ?? p.foam, true),
          outflows,
        ),
      ]
    }
    case "terrain":
      return [
        TwinNodePayload.NodeTerrainPayload,
        new NodeTerrainPayloadT(
          num(p.width, 100),
          num(p.height ?? p.depth, 100),
          Math.max(1, Math.trunc(num(p.subdivisions, 100))),
          optSafeWireUrl(p.heightmapUrl),
          encodeFlattenZones(p.flattenZones ?? p.flattenPolygons),
        ),
      ]
    case "vegetationBrush": {
      const instances = Array.isArray(p.instances)
        ? p.instances
            .filter((i): i is Record<string, unknown> => Boolean(i && typeof i === "object"))
            .map(
              (i) =>
                new TwinVegetationInstanceT(
                  vec3T(i.position),
                  num(i.rotationYDeg, 0),
                  num(i.scale, 1),
                  optSafeWireUrl(i.modelUrl) ?? "",
                ),
            )
        : []
      const lodRadiusList = Array.isArray(p["lod-radius"])
        ? (p["lod-radius"] as unknown[])
            .map((v) => Number(v))
            .filter((v) => Number.isFinite(v) && v > 0)
            .sort((a, b) => a - b)
        : []
      return [
        TwinNodePayload.NodeVegetationBrushPayload,
        new NodeVegetationBrushPayloadT(
          num(p["brush-radius"] ?? p.brushRadius, 5),
          num(p["paint-density"] ?? p.density, 1),
          num(p.sizeMin, 0.8),
          num(p.sizeMax, 1.2),
          num(p.rotMinDeg, 0),
          num(p.rotMaxDeg, 360),
          num(lodRadiusList[0] ?? p.lodDistance, 200),
          num(lodRadiusList[lodRadiusList.length - 1] ?? p.cullDistance, 500),
          instances,
        ),
      ]
    }
    case "materialBrush": {
      const strokes = Array.isArray(p.strokes)
        ? p.strokes
            .filter((st): st is Record<string, unknown> => Boolean(st && typeof st === "object"))
            .map((st) => new TwinBrushStrokeT(vec3List(st.points), num(st.radius, 2), num(st.strength, 1)))
        : []
      return [
        TwinNodePayload.NodeMaterialBrushPayload,
        new NodeMaterialBrushPayloadT(num(p.brushRadius, 2), optStr(p.targetMaterialId), strokes),
      ]
    }
    case "marker": {
      const autoSelectRaw = p.autoSelect ?? p["auto-select-way"]
      const distanceAllowed = p.distanceEnable !== false && p["distance-enable"] !== false
      const autoSel =
        autoSelectRaw === "carousel"
          ? TwinAutoSelectMode.Carousel
          : autoSelectRaw === "distance" && distanceAllowed
            ? TwinAutoSelectMode.Distance
            : autoSelectRaw === undefined &&
                (p.distanceEnable === true || p["distance-enable"] === true)
              ? TwinAutoSelectMode.Distance
              : TwinAutoSelectMode.None
      const states = Array.isArray(p.states)
        ? p.states
            .filter((st): st is Record<string, unknown> => Boolean(st && typeof st === "object"))
            .map(
              (st) =>
                new TwinMarkerStateT(
                  safeStr(st.stateId, "default"),
                  safeStr(st.label),
                  Math.trunc(num(st.bodyKind, 0)),
                  optSafeWireUrl(st.bodyUrl),
                  safeStr(st.textColor, "#ffffff"),
                  num(st.textSize, 14),
                ),
            )
        : []
      const rawItems = Array.isArray(p.items) ? p.items : Array.isArray(p.records) ? p.records : []
      const items = rawItems
        .filter((it): it is Record<string, unknown> => Boolean(it && typeof it === "object"))
        .map((it) => {
          const hasGeo = it.lon !== undefined && it.lat !== undefined
          return new TwinMarkerItemT(
            safeStr(it.key ?? it.id),
            safeStr(it.name),
            vec3T(it.position),
            hasGeo
              ? new Vec3dT(num(it.lon, 0), num(it.lat, 0), num(it.alt, 0))
              : vec3dT(it.lonLatAlt),
            bool(it.useGeo, hasGeo),
            safeStr(it.stateId ?? it.status, "default"),
            optStr(it.popupPanelUid),
          )
        })
      const lodDistance =
        p["mark-lod-check"] === false && p.lodDistance === undefined
          ? 0
          : parseMarkerLodDistance(p.lodDistance ?? p["mark-display-diatance-range"], 5000)
      return [
        TwinNodePayload.NodeMarkerPayload,
        new NodeMarkerPayloadT(
          safeStr(p.markerKey),
          bool(p.simultaneousSelect ?? p["coexist-active"], false),
          bool(p.clickToDeselect ?? p["cancel-click-enable"], true),
          bool(p.hideUnselectedOnSelect ?? p["hide-others-when-select"], false),
          bool(p.positionTween ?? p["position-tween"], true),
          autoSel,
          num(p.carouselIntervalSec ?? p["carousel-duration"] ?? p["mark-panel-carousel-time"], 5),
          bool(p.disableLighting, false),
          bool(p.selfLit, false),
          lodDistance,
          states,
          items,
        ),
      ]
    }
    case "flyline": {
      const explicitPairs = Array.isArray(p.pairs)
        ? p.pairs
            .filter((fp): fp is Record<string, unknown> => Boolean(fp && typeof fp === "object"))
            .map(
              (fp) =>
                new TwinFlylinePairT(
                  safeStr(fp.id),
                  vec3T(fp.start),
                  vec3T(fp.end),
                  vec3dT(fp.startGeo),
                  vec3dT(fp.endGeo),
                  bool(fp.useGeo, false),
                  num(fp.speed, 1),
                  num(fp.curvature ?? p.curvature, 0.35),
                ),
            )
        : []
      const pairs =
        explicitPairs.length > 0
          ? explicitPairs
          : Array.isArray(p.from) && Array.isArray(p.to)
            ? (() => {
                const useGeo =
                  typeof p.useGeo === "boolean" ? p.useGeo : looksGeodeticPair(p.from, p.to)
                return [
                  new TwinFlylinePairT(
                    safeStr(p.pairId, "pair-1"),
                    useGeo ? new Vec3T(0, 0, 0) : vec3T(p.from),
                    useGeo ? new Vec3T(0, 0, 0) : vec3T(p.to),
                    useGeo ? vec3dT(p.from) : new Vec3dT(0, 0, 0),
                    useGeo ? vec3dT(p.to) : new Vec3dT(0, 0, 0),
                    useGeo,
                    num(p.speed, 1),
                    num(p.curvature, 0.35),
                  ),
                ]
              })()
            : []
      return [
        TwinNodePayload.NodeFlylinePayload,
        new NodeFlylinePayloadT(
          pairs,
          bool(p.straight ?? p["straight-flyline"], false),
          num(p.thickness ?? p["flyline-size"], 0.25),
          num(p.yOffset ?? p["flyline-y"], 0),
          optSafeWireUrl(
            p.baseTextureUrl ??
              p["albedo-texture"] ??
              p.emissiveTextureUrl ??
              p["emissive-texture"],
          ),
          optSafeWireUrl(p.emissiveTextureUrl ?? p["emissive-texture"]),
          num(p.uvSpeed ?? p.speed ?? p["animation-speed"], 1),
          Math.max(2, Math.trunc(num(p.tessellation ?? p["flyline-tessellation"], 28))),
          num(p.emissiveIntensity ?? p["emissive-intensity"], 1.5),
          bool(p.emissiveAtNight ?? p["emissive-at-night"], false),
          optStr(p.albedoColor ?? p["albedo-color"] ?? p.color),
          optStr(p.emissiveColor ?? p["emissive-color"]),
          optStr(p.uvDirection ?? p["animation-direction"]),
        ),
      ]
    }
    case "fence": {
      const rawEmissive = p.emissiveTextureUrl ?? p["emissive-texture"]
      const safeEmissive =
        p.emissiveTextureUrlIsVideo === true ||
        (typeof rawEmissive === "string" && rawEmissive.includes("/kits/plotting/thumbs/"))
          ? (p.baseTextureUrl ?? p["albedo-texture"])
          : rawEmissive
      return [
        TwinNodePayload.NodeFencePayload,
        new NodeFencePayloadT(
          vec3List(p.points),
          bool(p.straight ?? p["straight-fence"], false),
          num(p.height ?? p["fence-height"], 2.8),
          num(p.yOffset ?? p["fence-y"], 0),
          optSafeWireUrl(p.baseTextureUrl ?? p["albedo-texture"]),
          optSafeWireUrl(safeEmissive),
          num(p.uvSpeed ?? p["animation-speed"] ?? p.emissiveUvSpeed, 1),
          bool(p.hasPipe ?? p.fenceTube, false),
          num(p.pipeRadius ?? p["tube-size"], 0.12),
          vec3T(p.offset ?? p["fence-offset"]),
          bool(p.closed ?? p.close, true),
          num(p.emissiveIntensity ?? p["emissive-intensity"], 1.2),
          bool(p.emissiveAtNight ?? p["emissive-at-night"], false),
          num(p.pipeYOffset ?? p["tube-y"], 0),
          optStr(p.albedoColor ?? p["albedo-color"] ?? p.color),
          optStr(p.emissiveColor ?? p["emissive-color"]),
          optStr(p.uvDirection ?? p["animation-direction"]),
        ),
      ]
    }
    case "pipeline":
      return [
        TwinNodePayload.NodePipelinePayload,
        new NodePipelinePayloadT(
          vec3List(p.points),
          num(p.radius ?? p["tube-radius"], 0.32),
          vec3T(
            p.offset ??
              p["tube-offset"] ??
              (typeof p.pipeYOffset === "number" ? [0, p.pipeYOffset, 0] : undefined),
          ),
          num(p.lodDistance ?? p["lod-radius"], 10000),
          bool(p.connectSegments ?? p["connect-tube"], true),
          optSafeWireUrl(p.baseTextureUrl ?? p["albedo-texture"]),
          optSafeWireUrl(p.alphaTextureUrl ?? p["opacity-texture"]),
          optSafeWireUrl(p.emissiveTextureUrl ?? p["emissive-texture"]),
          optSafeWireUrl(p.roughMetalTextureUrl ?? p["metallic-texture"]),
          num(p.uvSpeed ?? p["animation-speed"], 1.2),
          bool(p.disableLighting, false),
          bool(p.unlit, false),
          num(p.emissiveIntensity ?? p["glow-intensity"] ?? p["emissive-intensity"], 1),
          bool(p.emissiveAtNight ?? p["emissive-at-night"], false),
          num(p.metallic, 0),
          optStr(p.albedoColor ?? p["albedo-color"] ?? p.color),
          optStr(p.emissiveColor ?? p["emissive-color"]),
        ),
      ]
    case "streamer":
      return [
        TwinNodePayload.NodeStreamerPayload,
        new NodeStreamerPayloadT(
          vec3List(p.points),
          num(p.width, 0.85),
          vec3T(p.offset),
          num(p.smoothness, 6),
          num(p.speed, 1.5),
          p.direction === "reverse" ? TwinStreamerDirection.Reverse : TwinStreamerDirection.Forward,
          optSafeWireUrl(
            p.textureUrl ?? p.baseTextureUrl ?? p.emissiveTextureUrl ?? p["albedo-texture"],
          ),
          strList(p.gradientColors),
          num(p.emissiveIntensity, 1.8),
        ),
      ]
    case "polygon":
      return [
        TwinNodePayload.NodePolygonPayload,
        new NodePolygonPayloadT(
          vec3List(p.points),
          bool(p.curved ?? p["curve-polygon"], false),
          num(p.thickness ?? p["polygon-thickness"], 0.18),
          safeStr(p.color ?? p["albedo-color"], "#38bdf8"),
          optSafeWireUrl(p.textureUrl ?? p.baseTextureUrl ?? p["albedo-texture"]),
          vec3T(
            p.offset ??
              p["polygon-offset"] ??
              (typeof p.polygonY === "number" ? [0, Math.min(0.5, p.polygonY * 0.02), 0] : undefined),
          ),
          optStr(p.outlineColor ?? p["outline-color"]),
          bool(p.disableLighting, false),
          bool(p.unlit, false),
        ),
      ]
    case "heatmap": {
      const points = Array.isArray(p.points)
        ? p.points
            .filter((hp): hp is Record<string, unknown> => Boolean(hp && typeof hp === "object"))
            .map((hp) => {
              const hasGeo = hp.lon !== undefined && hp.lat !== undefined
              return new TwinHeatmapPointT(
                vec3T(hp.position),
                hasGeo
                  ? new Vec3dT(num(hp.lon, 0), num(hp.lat, 0), num(hp.alt, 0))
                  : vec3dT(hp.lonLatAlt),
                bool(hp.useGeo, hasGeo),
                num(hp.value, 0),
              )
            })
        : []
      const gradColors = strList(p.gradientColors ?? p["heatmap-circle-color"])
      const isBar = (p.mode ?? p.renderMode ?? p["render-mode"]) === "bar3d"
      const resolvedMaxH =
        isBar && (!p.maxHeight || Number(p.maxHeight) <= 0)
          ? num(p.barMaxHeight ?? p["heatmap-bar-max-height"], 3.8)
          : num(
              p.maxHeight ?? p["heatmap-max-height"] ?? p.barMaxHeight ?? p["heatmap-bar-max-height"],
              2.6,
            )
      const inferredRenderMode =
        optStr(p.renderMode ?? p["render-mode"]) ??
        (!isBar && !p.wireframe && Number(p.maxHeight) === 0 && p.alphaTextureUrl ? "dot" : undefined)
      return [
        TwinNodePayload.NodeHeatmapPayload,
        new NodeHeatmapPayloadT(
          isBar ? TwinHeatmapMode.Bar3d : TwinHeatmapMode.Heatmap,
          num(p.radius ?? p["heatmap-circle-size"], 3.2),
          num(p.intensity ?? p["heatmap-level"], 1),
          num(p.precision ?? p["heatmap-scale"], 1),
          gradColors,
          num(p.maxThreshold ?? p["max-value-multiplier"], 100),
          resolvedMaxH,
          bool(p.wireframe ?? p["heatmap-wireframe"], false),
          Math.trunc(num(p.alphaIndex, 0)),
          mapAlphaBlend(p.alphaMode ?? p["opacity-texture-alpha-mode"]),
          points,
          inferredRenderMode,
          num(p.blur ?? p["heatmap-circle-blur"], 0.85),
          Math.max(4, Math.trunc(num(p.divisions ?? p["heatmap-divisions"], 64))),
          num(p.barSize ?? p["heatmap-bar-size"], 0.55),
          num(p.barMinHeight ?? p["heatmap-bar-min-height"], 0.25),
          num(p.barBloomWeight ?? p["heatmap-bar-bloom-weight"], 1),
          num(p.barGradientWeight ?? p["heatmap-bar-gradient-weight"], 0.5),
          vec3T(p.positionOffset ?? p["position-offset"]),
          num(p.rotationYOffset ?? p["rotation-y-offset"], 0),
          optSafeWireUrl(p.bumpTextureUrl ?? p["bump-texture"]),
          optSafeWireUrl(p.opacityTextureUrl ?? p.alphaTextureUrl ?? p["opacity-texture"]),
        ),
      ]
    }
    case "videoFusion": {
      const camPose =
        p.cameraPose && typeof p.cameraPose === "object"
          ? new CameraPoseT(
              vec3T((p.cameraPose as Record<string, unknown>).position, [11, 8.5, 13]),
              vec3T((p.cameraPose as Record<string, unknown>).target, [0, 0, 0]),
            )
          : Array.isArray(p.target) && p.target.length >= 3
            ? new CameraPoseT(
                vec3T(nodePosition ?? p.position, [11, 8.5, 13]),
                vec3T(p.target, [0, 0, 0]),
              )
            : Array.isArray(p["camera-target"]) && p["camera-target"].length >= 3
              ? new CameraPoseT(
                  vec3T(nodePosition ?? p.position, [11, 8.5, 13]),
                  vec3T(p["camera-target"], [0, 0, 0]),
                )
              : null
      const targetNodeIds = Array.isArray(p.targetNodeIds)
        ? strList(p.targetNodeIds)
        : typeof p.targetId === "string" && p.targetId.length > 0
          ? [p.targetId]
          : Array.isArray(p["affect-targets"])
            ? strList(p["affect-targets"])
            : typeof p["affect-targets"] === "string" && p["affect-targets"].trim().length > 0
              ? p["affect-targets"]
                  .split(",")
                  .map((id) => id.trim())
                  .filter(Boolean)
              : []
      const zRange = Array.isArray(p["z-distance"])
        ? p["z-distance"]
        : Array.isArray(p.zDistance)
          ? p.zDistance
          : undefined
      const rawFov = num(p.fov, 45)
      const degFov =
        rawFov > 0 && rawFov <= Math.PI ? Number(((rawFov * 180) / Math.PI).toFixed(2)) : rawFov
      const rawSize = p.size ?? p["video-size"] ?? p.videoSize
      const normSize =
        Array.isArray(rawSize) &&
        rawSize.length >= 2 &&
        Math.max(Number(rawSize[0]) || 0, Number(rawSize[1]) || 0) >= 120
          ? [
              8,
              Number(
                ((8 * (Number(rawSize[1]) || 1080)) / Math.max(1, Number(rawSize[0]) || 1920)).toFixed(2),
              ),
            ]
          : rawSize
      return [
        TwinNodePayload.NodeVideoFusionPayload,
        new NodeVideoFusionPayloadT(
          p.kind === "plane" || p.mode === "plane"
            ? TwinVideoFusionKind.Plane
            : TwinVideoFusionKind.Projection,
          targetNodeIds,
          degFov,
          vec2T(normSize, [16, 9]),
          num(p.near ?? zRange?.[0], 0.5),
          num(p.far ?? zRange?.[1], 200),
          num(p.depthBias ?? p.zBias, 0.001),
          optSafeWireUrl(p.videoUrl ?? p["video-address"]) ?? "",
          num(p.alpha, 1),
          optSafeWireUrl(p.alphaMapUrl ?? p["alpha-map"]),
          camPose,
          optStr(p.protocolType ?? p["protocal-type"]),
          optSafeWireUrl(p.hlsUrl ?? p["video-hls-address"]),
          optStr(p.rtspUrl ?? p["video-rtsp-address"]),
          optStr(p.rtspTransport ?? p["rtsp-transport-protocol"]),
          bool(p.allowH265 ?? p["allow-h265"], false),
          num(p.planeDistance ?? p["plane-distance"], 10),
          bool(p.backFaceCulling, true),
        ),
      ]
    }
    case "militaryPlot":
      return [
        TwinNodePayload.NodeMilitaryPlotPayload,
        new NodeMilitaryPlotPayloadT(
          safeStr(p.symbolKind ?? p["symbol-kind"] ?? p.kitPieceType, "military-attack-arrow"),
          vec3List(p.points ?? p["control-points"]),
          safeStr(p.color ?? p["outline-color"], "#ef4444"),
          safeStr(p.fillColor ?? p["fill-color"], "#ef444466"),
          num(p.strokeWidth ?? p["outline-width"], 2),
          bool(p.animated, false),
          bool(p.clampToGround ?? p["clamp-to-ground"], true),
          num(p.solidHeight ?? p["solid-height"], 0),
          optStr(p.activeOutlineColor ?? p["active-outline-color"]),
        ),
      ]
    case "pathAnimation": {
      const uvScalar = (raw: unknown): number =>
        Array.isArray(raw) ? num(raw[0], 1) : num(raw, 1)
      const transparencyRaw = p.transparencyMode ?? p["transparency-mode"]
      const transparencyNorm =
        typeof transparencyRaw === "string"
          ? transparencyRaw.trim().toLowerCase()
          : transparencyRaw
      const transparencyModeVal =
        transparencyNorm === "opaque" || transparencyNorm === 0
          ? 0
          : transparencyNorm === "alphatest" || transparencyNorm === 1
            ? 1
            : transparencyNorm === "alphatestandblend" || transparencyNorm === 3
              ? 3
              : typeof transparencyNorm === "number"
                ? Math.max(0, Math.min(3, Math.trunc(num(transparencyNorm, 2))))
                : 2
      return [
        TwinNodePayload.NodePathAnimationPayload,
        new NodePathAnimationPayloadT(
          safeStr(p.targetNodeId ?? p["target-id"] ?? p.targetId),
          vec3List(p.waypoints),
          (p.trailKind ?? p["trail-kind"] ?? p.trail) === "plane"
            ? TwinPathTrailKind.Plane
            : TwinPathTrailKind.Pipe,
          num(p.trailSize ?? p["trail-size"], 1),
          optSafeWireUrl(p.passedTextureUrl ?? p["passed-texture"]),
          optSafeWireUrl(p.unpassedTextureUrl ?? p["unpassed-texture"]),
          bool(p.playing ?? p.playAnimation ?? p["play-animation"], true),
          bool(p.loopAnim ?? p.animationLoop ?? p["animation-loop"] ?? p.loop, true),
          num(p.speed ?? p.animationSpeed ?? p["animation-speed"], 1),
          num(p.startFrame ?? p["start-frame"], 0),
          num(p.endFrame ?? p["end-frame"], 5305),
          bool(p.showTrail ?? p["show-trail"] ?? p.travel, false),
          bool(p.hidePassed ?? p["hide-passed"], false),
          bool(p.hideUnpassed ?? p["hide-unpassed"], false),
          uvScalar(p.passedUvScale ?? p["passed-uv-scale"]),
          uvScalar(p.unpassedUvScale ?? p["unpassed-uv-scale"]),
          num(p.trailAlpha ?? p["trail-alpha"], 1),
          transparencyModeVal,
          safeStr(p.alphaModeName ?? p["opacity-texture-alpha-mode"] ?? p.blendMode, "combine"),
          num(p.curveSmooth ?? p["curve-smooth"], 1),
          vec3T(p.offset, [0, 0, 0]),
          num(p.upDownAngle ?? p["up-down-angle"], 0),
          bool(p.useNodeRotation ?? p["use-node-rotation"], false),
          bool(p.closed ?? p.closedLoop ?? p["closed-loop"] ?? p["path-close-data"], false),
          safeStr(p.movementTracksType ?? p["movement-tracks-type"], "history"),
          bool(p.isWalkAnimation ?? p.kitPieceType === "walk-animation", false),
          bool(p.enableAnimationBlending ?? p["enable-animation-blending"], false),
          safeStr(p.idleAnimation ?? p.idleAnimationId ?? p["idle-animation"]),
          safeStr(p.walkAnimation ?? p.walkAnimationId ?? p["walk-animation"]),
          num(p.walkSpeedThreshold ?? p.walkSwitchSpeed ?? p["animation-speed-to-switch-walk"], 2),
          safeStr(p.runAnimation ?? p.runAnimationId ?? p["run-animation"]),
          num(p.runSpeedThreshold ?? p.runSwitchSpeed ?? p["animation-speed-to-switch-run"], 5),
        ),
      ]
    }
    case "layerAnimation": {
      const easing =
        p.easing === "none"
          ? TwinEasingKind.None
          : p.easing === "expIn"
            ? TwinEasingKind.ExpIn
            : p.easing === "expInOut"
              ? TwinEasingKind.ExpInOut
              : TwinEasingKind.ExpOut
      const selectModeRaw = p.selectMode ?? p.mode
      return [
        TwinNodePayload.NodeLayerAnimationPayload,
        new NodeLayerAnimationPayloadT(
          optStr(p.targetBuildingId) ?? optStr(p.targetGroupId) ?? optStr(p.targetId) ?? "",
          num(p.expandSpeed, 1),
          num(p.collapseSpeed, 1),
          num(p.expandDistance, 3),
          selectModeRaw === "drawerPull"
            ? TwinLayerSelectAnimMode.DrawerPull
            : TwinLayerSelectAnimMode.VerticalLift,
          num(p.selectSpeed, 5),
          num(p.resetSpeed, 5),
          easing,
          num(p.selectDistance ?? p.liftHeight, 5),
          bool(p.enable, true),
          bool(p.allowClick ?? p["allow-click"] ?? p.clickTrigger ?? p["click-trigger"], true),
          bool(p.clickAnimEnabled ?? p["click-anim-enabled"], true),
          strList(p.floorBindings ?? p.layerBindings ?? p["floor-bindings"]),
          vec2T(
            Array.isArray(p.pullDistanceXz ?? p["pull-distance-xz"])
              ? (p.pullDistanceXz ?? p["pull-distance-xz"])
              : typeof p.pullDistance === "number"
                ? [0, p.pullDistance]
                : undefined,
            [0, 6],
          ),
          safeStr(p.liftEasingName ?? p["lift-easing"], "Cubic.easeIn"),
          safeStr(p.pullEasingName ?? p["pull-easing"], "Cubic.easeOut"),
          safeStr(p.pushEasingName ?? p["push-easing"], "Cubic.easeOut"),
          safeStr(p.relationshipField ?? p["relationship-field"]),
          strList(p.relationshipValues ?? p["relationship-values"]),
        ),
      ]
    }
    case "explodeAnimation":
      return [
        TwinNodePayload.NodeExplodeAnimationPayload,
        new NodeExplodeAnimationPayloadT(
          safeStr(p.targetGroupId),
          num(p.explodeSpeed, 5),
          num(p.gatherSpeed, 5),
          num(p.distanceFactor, 1),
          strList(p.fragmentBindings ?? p["boom-bindings"]),
          safeStr(p.explodeEasingName ?? p.explodeEasing ?? p["explode-easing"], "none"),
          safeStr(p.gatherEasingName ?? p.gatherEasing ?? p["gather-easing"], "none"),
        ),
      ]
    case "carouselAnimation":
      return [
        TwinNodePayload.NodeCarouselAnimationPayload,
        new NodeCarouselAnimationPayloadT(
          strList(p.targetNodeIds),
          num(p.intervalSec, 3),
          num(p.durationSec, 1),
          bool(p.loopAnim, true),
          bool(p.playing, true),
          bool(p.switchPerspective ?? p["switch-perspective"] ?? p["change-perspective"], false),
          optStr(p.selectCameraId ?? p["select-camera"]),
          encodeCarouselGroups(p),
        ),
      ]
    case "particleSystem": {
      const roleVal =
        p.particleRole === "particle" || p.particleRole === 1
          ? 1
          : p.particleRole === "particle-data" || p.particleRole === 2
            ? 2
            : 0
      const emitModeVal =
        p.emitMode === "only-once" ||
        p.emitMode === "once" ||
        p["emit-mode"] === "only-once" ||
        p["emit-mode"] === "once" ||
        p.emitMode === 1
          ? 1
          : 0
      const rawNoise = p.noiseStrength ?? p["noise-strength"]
      const noiseVec = Array.isArray(rawNoise)
        ? rawNoise
        : typeof rawNoise === "number"
          ? [rawNoise, rawNoise, rawNoise]
          : undefined
      const rawMinScale = p.minScale ?? p["min-scale"]
      const minScaleVec = Array.isArray(rawMinScale)
        ? rawMinScale
        : typeof rawMinScale === "number"
          ? [rawMinScale, rawMinScale]
          : undefined
      const rawMaxScale = p.maxScale ?? p["max-scale"]
      const maxScaleVec = Array.isArray(rawMaxScale)
        ? rawMaxScale
        : typeof rawMaxScale === "number"
          ? [rawMaxScale, rawMaxScale]
          : undefined
      const rawCell = p.spriteCell ?? p.spriteCellSize ?? p["sprite-cell-size"]
      const cellVec = Array.isArray(rawCell)
        ? rawCell
        : typeof rawCell === "number"
          ? [rawCell, rawCell]
          : undefined
      return [
        TwinNodePayload.NodeParticleSystemPayload,
        new NodeParticleSystemPayloadT(
          bool(p.useGpu, true),
          Math.max(1, Math.trunc(num(p.capacity, 1000))),
          optSafeWireUrl(p.textureUrl),
          num(p.updateSpeed, 0.01),
          vec3T(p.gravity, [0, -9.8, 0]),
          mapAlphaBlend(p.blendMode),
          mapEmitterShape(p.emitterShape ?? p.emitter),
          Math.max(0, Math.trunc(num(p.emitRate, 50))),
          num(p.minPower, 1),
          num(p.maxPower, 3),
          num(p.minSize, 0.1),
          num(p.maxSize, 0.5),
          num(p.minLife, 0.5),
          num(p.maxLife, 2),
          safeStr(p.colorStart ?? p.color1, "#ffab40"),
          safeStr(p.colorEnd ?? p.color2, "#ff3d00"),
          bool(p.fluidRender, false),
          roleVal,
          bool(p.emitting, true),
          optStr(p.followMeshId ?? p["follow-mesh"]),
          emitModeVal,
          Math.max(0, Math.trunc(num(p.manualEmitCount ?? p["manual-emit-count"], 10))),
          vec3T(noiseVec, [10, 10, 10]),
          vec2T(minScaleVec, [1, 1]),
          vec2T(maxScaleVec, [1, 1]),
          vec2T(cellVec, [64, 64]),
          num(p.coneAngle ?? p["cone-angle"], 45),
          num(p.coneRadius ?? p["cone-radius"], 1),
          num(p.coneRadiusRange ?? p["cone-radius-range"], 1),
          num(p.coneHeightRange ?? p["cone-height-range"], 1),
          bool(p.emitFromSpawnPointOnly ?? p["emit-from-spawn-point-only"], false),
          num(p.directionRandomizer ?? p["direction-randomizer"], 0),
          Math.max(0, Math.trunc(num(p.preWarmCycles ?? p["pre-warm-cycles"], 0))),
          num(p.minInitialRotation ?? p["min-initial-rotation"], 0),
          num(p.maxInitialRotation ?? p["max-initial-rotation"], 0),
          bool(p.isBillboardBased ?? p["is-billboard-based"], true),
          safeStr(p.billboardMode ?? p["billboard-mode"], "always"),
          safeStr(p.fluidColor ?? p["fluid-color"], "#D0D2D7"),
          safeStr(p.colorDead ?? p["color-dead"], "#00000000"),
        ),
      ]
    }
    case "spotLight": {
      let direction: Vec3T
      if (Array.isArray(p.direction) && p.direction.length >= 3) {
        direction = vec3T(p.direction, [0, -1, 0])
      } else if (Array.isArray(p.target) && p.target.length >= 3) {
        const pos = nodePosition ?? (Array.isArray(p.position) ? (p.position as unknown[]) : null)
        const px = pos && pos.length >= 3 ? num(pos[0], 0) : 0
        const py = pos && pos.length >= 3 ? num(pos[1], 0) : 0
        const pz = pos && pos.length >= 3 ? num(pos[2], 0) : 0
        const dx = num(p.target[0], 0) - px
        const dy = num(p.target[1], 0) - py
        const dz = num(p.target[2], 0) - pz
        const len = Math.hypot(dx, dy, dz)
        direction =
          Number.isFinite(len) && len > 1e-6
            ? new Vec3T(dx / len, dy / len, dz / len)
            : new Vec3T(0, -1, 0)
      } else {
        direction = new Vec3T(0, -1, 0)
      }
      const tyndallVal = num(p.tyndallIntensity ?? p["tyndall-intensity"], 0)
      const volumetric =
        tyndallVal > 0 || bool(p.volumetricGodRay ?? p["volumetric-god-ray"], Boolean(p.tyndall))
      return [
        TwinNodePayload.NodeSpotLightPayload,
        new NodeSpotLightPayloadT(
          bool(p.enabled ?? p.enable, true),
          bool(p.nightOnly ?? p["show-at-night"] ?? nodeNightOnly, true),
          num(p.intensity, 1),
          volumetric,
          num(p.shadowStrength ?? p["shadow-strength"], 1),
          safeStr(p.color ?? p.diffuseColor, "#ffffff"),
          num(p.rangeM ?? p.range, 10),
          num(p.lightRadius ?? p["origin-radius"], 1),
          num(p.coneRadius ?? p["target-radius"], 5),
          direction,
        ),
      ]
    }
    case "pointLight": {
      const tyndallVal = num(p.tyndallIntensity ?? p["tyndall-intensity"], 0)
      const volumetric =
        tyndallVal > 0 || bool(p.volumetricGodRay ?? p["volumetric-god-ray"], Boolean(p.tyndall))
      return [
        TwinNodePayload.NodePointLightPayload,
        new NodePointLightPayloadT(
          bool(p.enabled ?? p.enable, true),
          bool(p.nightOnly ?? p["show-at-night"] ?? nodeNightOnly, true),
          num(p.intensity, 1),
          volumetric,
          num(p.shadowStrength ?? p["shadow-strength"], 1),
          safeStr(p.color ?? p.diffuseColor, "#ffffff"),
          num(p.rangeM ?? p.range, 10),
        ),
      ]
    }
    case "volumetricCloud":
      return [
        TwinNodePayload.NodeVolumetricCloudPayload,
        new NodeVolumetricCloudPayloadT(
          bool(p.enabled, true),
          num(p.cloudSpeed ?? p["cloud-speed"], 0.5),
          num(p.cloudDensity ?? p["cloud-density"], 1.0),
          num(p.cloudScale ?? p["cloud-scale"], 3.0),
          safeStr(p.cloudColor ?? p["cloud-color"], "#8fbbff66"),
        ),
      ]
    case "panorama": {
      const presetId = safeStr(p.presetId ?? p.preset, "clear") || "clear"
      const rawTexInput = optStr(p.textureUrl ?? p["panorama-texture"])
      const safeRawTex = rawTexInput !== null ? optSafeWireUrl(rawTexInput) : null
      const resolvedTex =
        rawTexInput !== null
          ? rawTexInput.startsWith("resources/")
            ? safeRawTex
              ? optSafeWireUrl(`/kits/panorama/${presetId}.webp`)
              : null
            : safeRawTex
          : p["panorama-texture"] === ""
            ? null
            : optSafeWireUrl(`/kits/panorama/${presetId}.webp`)
      const clusterObj =
        p["panorama-textures-cluster"] && typeof p["panorama-textures-cluster"] === "object"
          ? (p["panorama-textures-cluster"] as Record<string, unknown>)
          : undefined
      const faceUrl = (face: "px" | "py" | "pz" | "nx" | "ny" | "nz", camel: string): string | null => {
        const direct = optSafeWireUrl(p[camel] ?? p[face])
        if (direct) return direct
        if (clusterObj) {
          const entry = clusterObj[face]
          if (typeof entry === "string") return optSafeWireUrl(entry)
          if (entry && typeof entry === "object") {
            return optSafeWireUrl((entry as Record<string, unknown>)["panorama-texture-multi"])
          }
        }
        return null
      }
      const rawMode = safeStr(p.textureMode ?? p["panorama-texture-type"], "single")
      const textureMode = rawMode === "cube" || rawMode === "multi" ? "multi" : "single"
      const rawMedia = p.mediaType ?? p["panorama-type-video"]
      const mediaType =
        rawMedia === "video" || rawMedia === true ? "video" : "image"
      return [
        TwinNodePayload.NodePanoramaPayload,
        new NodePanoramaPayloadT(
          bool(p.enable ?? p.enabled, true),
          textureMode,
          mediaType,
          presetId,
          resolvedTex,
          optSafeWireUrl(p.videoUrl ?? p["panorama-texture-video"]),
          faceUrl("px", "cubePx"),
          faceUrl("py", "cubePy"),
          faceUrl("pz", "cubePz"),
          faceUrl("nx", "cubeNx"),
          faceUrl("ny", "cubeNy"),
          faceUrl("nz", "cubeNz"),
          safeStr(p.panoramaColor ?? p["panorama-color"], "#ffffffff"),
          safeStr(p.skyboxColor ?? p["skybox-color"], "#000000"),
          Math.max(0, Math.min(100, num(p.intensity ?? p["panorama-texture-intensity"], 1.0))),
          optStr(p.followCameraId ?? p["follow-camera"]),
          bool(p.allowPick ?? p["allow-pick"], true),
        ),
      ]
    }
    default:
      return [TwinNodePayload.NONE, null]
  }
}

/** Decode any unpacked FlatBuffers `TwinNodePayload` back into a plain JS props object. */
export function decodeTwinNodePayload(
  payloadType: TwinNodePayload,
  payload: unknown,
): Record<string, unknown> {
  if (!payload || payloadType === TwinNodePayload.NONE) return {}
  switch (payloadType) {
    case TwinNodePayload.NodeTransformGroupPayload: {
      const p = payload as NodeTransformGroupPayloadT
      return {
        ...(optS(p.kitPieceType) ? { kitPieceType: optS(p.kitPieceType) } : {}),
        collapsed: p.collapsed,
      }
    }
    case TwinNodePayload.NodeGltfModelPayload: {
      const p = payload as NodeGltfModelPayloadT
      return {
        modelUrl: s(p.modelUrl),
        gltfUrl: s(p.modelUrl),
        showSubElements: p.showSubElements,
        clippingEnabled: p.clippingEnabled,
        clippingNormal: fromVec3(p.clippingNormal, [0, 1, 0]),
        clippingDistance: p.clippingDistance,
        animationClips: p.animationClips.map((c) => s(c)),
        ...(optS(p.activeClip) ? { activeClip: optS(p.activeClip) } : {}),
      }
    }
    case TwinNodePayload.NodePrimitivePayload: {
      const p = payload as NodePrimitivePayloadT
      return {
        shape: unmapPrimitiveShape(p.shape),
        radius: p.radius,
        hemisphereRatio: p.hemisphereRatio,
        width: p.width,
        height: p.height,
        depth: p.depth,
        subdivisions: p.subdivisions,
        polygonPoints: p.polygonPoints.map((pt) => fromVec2(pt)),
        useIndependentOrigin: p.useIndependentOrigin,
        followPathRotation: p.followPathRotation,
        receiveDecals: p.receiveDecals,
        faceCamera: unmapFaceCamera(p.faceCamera),
        skipShallowWater: p.skipShallowWater,
        useVertexColors: p.useVertexColors,
        alphaIndex: p.alphaIndex,
        reflectionThickness: p.reflectionThickness,
        vrGround: p.vrGround,
        heatDistortion: p.heatDistortion,
        isRoom: p.isRoom,
        ...(optS(p.clippingTargetId) ? { clippingTargetId: optS(p.clippingTargetId) } : {}),
      }
    }
    case TwinNodePayload.NodeInstancedMeshPayload: {
      const p = payload as NodeInstancedMeshPayloadT
      return {
        sourceModelUrl: s(p.sourceModelUrl),
        instances: p.instances.map((i) => ({
          position: fromVec3(i.position),
          rotationDeg: fromVec3(i.rotationDeg),
          scale: fromVec3(i.scale, [1, 1, 1]),
        })),
        lodDistance: p.lodDistance,
      }
    }
    case TwinNodePayload.NodeParametricLinePayload: {
      const p = payload as NodeParametricLinePayloadT
      const lineKindStr =
        p.lineKind === TwinLineKind.Dashed
          ? "dashed"
          : p.lineKind === TwinLineKind.SegmentGroup
            ? "segmentGroup"
            : "solid"
      const lineTypeStr =
        p.lineKind === TwinLineKind.Dashed
          ? "dashed"
          : p.lineKind === TwinLineKind.SegmentGroup
            ? "segments"
            : "solid"
      return {
        lineKind: lineKindStr,
        lineType: lineTypeStr,
        points: p.points.map((pt) => fromVec3(pt)),
        segments: p.segments.map((sg) => ({
          start: fromVec3(sg.start),
          end: fromVec3(sg.end),
        })),
        color: s(p.color),
        width: p.width,
        lineWidth: p.width,
        dashSize: p.dashSize,
        gapSize: p.gapSize,
      }
    }
    case TwinNodePayload.NodeGisImageryPayload: {
      const p = payload as NodeGisImageryPayloadT
      return {
        provider:
          p.provider === TwinGisImageryProvider.Wmts
            ? "wmts"
            : p.provider === TwinGisImageryProvider.ArcGis
              ? "arcgis"
              : p.provider === TwinGisImageryProvider.SuperMap
                ? "supermap"
                : p.provider === TwinGisImageryProvider.CesiumIon
                  ? "cesiumIon"
                  : p.provider === TwinGisImageryProvider.Preset
                    ? "preset"
                    : "urlTemplate",
        ...(optS(p.presetId) ? { presetId: optS(p.presetId) } : {}),
        ...(optS(p.urlTemplate) ? { urlTemplate: optS(p.urlTemplate) } : {}),
        ...(optS(p.wmtsLayer) ? { wmtsLayer: optS(p.wmtsLayer) } : {}),
        ...(optS(p.wmtsStyle) ? { wmtsStyle: optS(p.wmtsStyle) } : {}),
        ...(optS(p.wmtsTileMatrixSet) ? { wmtsTileMatrixSet: optS(p.wmtsTileMatrixSet) } : {}),
        ...(optS(p.assetId) ? { assetId: optS(p.assetId) } : {}),
        projection:
          p.projection === TwinGisProjection.PlateCarree
            ? "plateCarree"
            : p.projection === TwinGisProjection.CustomLocal
              ? "customLocal"
              : "webMercator",
        maxLod: p.maxLod,
        level0TilesX: p.level0TilesX,
        level0TilesY: p.level0TilesY,
        westDeg: p.westDeg,
        southDeg:
          p.projection === TwinGisProjection.WebMercator
            ? clampWebMercatorLat(p.southDeg).lat
            : p.southDeg,
        eastDeg: p.eastDeg,
        northDeg:
          p.projection === TwinGisProjection.WebMercator
            ? clampWebMercatorLat(p.northDeg).lat
            : p.northDeg,
        opacity: p.opacity,
        brightness: p.brightness,
        contrast: p.contrast,
        hue: p.hue,
        saturation: p.saturation,
        isTestImagery: p.isTestImagery,
      }
    }
    case TwinNodePayload.NodeGisTerrainPayload: {
      const p = payload as NodeGisTerrainPayloadT
      return {
        provider:
          p.provider === TwinGisTerrainProvider.ArcGisTerrain
            ? "arcgisTerrain"
            : p.provider === TwinGisTerrainProvider.Preset
              ? "preset"
              : "cesiumTerrain",
        ...(optS(p.presetId) ? { presetId: optS(p.presetId) } : {}),
        ...(optS(p.url) ? { url: optS(p.url) } : {}),
        ...(optS(p.assetId) ? { assetId: optS(p.assetId) } : {}),
        flattenZones: decodeFlattenZones(p.flattenZones),
      }
    }
    case TwinNodePayload.NodeTiles3dPayload: {
      const p = payload as NodeTiles3dPayloadT
      return {
        tilesetUrl: s(p.tilesetUrl),
        lonOffset: p.lonOffset,
        latOffset: p.latOffset,
        heightOffset: p.heightOffset,
        opacity: p.opacity,
        exposure: p.exposure,
        independentLighting: p.independentLighting,
        envIntensity: p.envIntensity,
        sunIntensity: p.sunIntensity,
        brightness: p.brightness,
        contrast: p.contrast,
        hue: p.hue,
        value: p.value,
        saturation: p.saturation,
        skipLevels: p.skipLevels,
        preferLeafTiles: p.preferLeafTiles,
        preloadHidden: p.preloadHidden,
        imageRoughness: p.imageRoughness,
        cacheMb: p.cacheMb,
        colorRules: p.colorRules.map((r) => ({ expression: s(r.expression), color: s(r.color) })),
        monomers: p.monomers.map((m) => ({
          id: s(m.id),
          name: s(m.name),
          polygon: m.polygon.map((pt) => fromVec3d(pt)),
          overlayColor: s(m.overlayColor),
          cull: m.cull,
          flatten: m.flatten,
          heightOffset: m.heightOffset,
          listenHover: m.listenHover,
          cullPrecision: m.cullPrecision,
          ...(optS(m.popupPanelUid) ? { popupPanelUid: optS(m.popupPanelUid) } : {}),
        })),
      }
    }
    case TwinNodePayload.NodeGisVectorPayload: {
      const p = payload as NodeGisVectorPayloadT
      return {
        format:
          p.format === TwinGisVectorFormat.Wfs
            ? "wfs"
            : p.format === TwinGisVectorFormat.Mvt
              ? "mvt"
              : p.format === TwinGisVectorFormat.Shapefile
                ? "shapefile"
                : "geojson",
        url: s(p.url),
        overlayColor: s(p.overlayColor),
        clickable: p.clickable,
        selectedColor: s(p.selectedColor),
        decimalPrecision: p.decimalPrecision,
        ...(optS(p.heightProperty) ? { heightProperty: optS(p.heightProperty) } : {}),
        showLabel: p.showLabel,
        ...(optS(p.labelTemplate) ? { labelTemplate: optS(p.labelTemplate) } : {}),
        disableDepthTest: p.disableDepthTest,
        extrudeScale: p.extrudeScale,
      }
    }
    case TwinNodePayload.NodeWaterBodyPayload: {
      const p = payload as NodeWaterBodyPayloadT
      return {
        waterKind:
          p.waterKind === TwinWaterKind.Ocean
            ? "ocean"
            : p.waterKind === TwinWaterKind.Pool
              ? "pool"
              : p.waterKind === TwinWaterKind.River
                ? "river"
                : "lake",
        waveKind: p.waveKind === TwinWaterWaveKind.Fft ? "fft" : "gerstner",
        sizeX: p.sizeX,
        sizeZ: p.sizeZ,
        subdivisions: p.subdivisions,
        useCurve: p.useCurve,
        points: p.points.map((pt) => fromVec3(pt)),
        widthRatio: p.widthRatio,
        smoothness: p.smoothness,
        closed: p.closed,
        ssrThickness: p.ssrThickness,
      }
    }
    case TwinNodePayload.NodeShallowWaterPayload: {
      const p = payload as NodeShallowWaterPayloadT
      return {
        simWidth: p.simWidth,
        simLength: p.simLength,
        precision: p.precision,
        updateSpeed: p.updateSpeed,
        running: p.running,
        refractionColor: s(p.refractionColor),
        scatterColor: s(p.scatterColor),
        maxTransparentDepth: p.maxTransparentDepth,
        foamEnabled: p.foamEnabled,
        outflowPoints: p.outflowPoints.map((o) => ({
          position: fromVec3(o.position),
          radius: o.radius,
          flowRate: o.flowRate,
        })),
      }
    }
    case TwinNodePayload.NodeTerrainPayload: {
      const p = payload as NodeTerrainPayloadT
      return {
        width: p.width,
        height: p.height,
        subdivisions: p.subdivisions,
        ...(optS(p.heightmapUrl) ? { heightmapUrl: optS(p.heightmapUrl) } : {}),
        flattenZones: decodeFlattenZones(p.flattenZones),
      }
    }
    case TwinNodePayload.NodeVegetationBrushPayload: {
      const p = payload as NodeVegetationBrushPayloadT
      return {
        brushRadius: p.brushRadius,
        density: p.density,
        sizeMin: p.sizeMin,
        sizeMax: p.sizeMax,
        rotMinDeg: p.rotMinDeg,
        rotMaxDeg: p.rotMaxDeg,
        lodDistance: p.lodDistance,
        cullDistance: p.cullDistance,
        instances: p.instances.map((i) => ({
          position: fromVec3(i.position),
          rotationYDeg: i.rotationYDeg,
          scale: i.scale,
          modelUrl: s(i.modelUrl),
        })),
      }
    }
    case TwinNodePayload.NodeMaterialBrushPayload: {
      const p = payload as NodeMaterialBrushPayloadT
      return {
        brushRadius: p.brushRadius,
        ...(optS(p.targetMaterialId) ? { targetMaterialId: optS(p.targetMaterialId) } : {}),
        strokes: p.strokes.map((st) => ({
          points: st.points.map((pt) => fromVec3(pt)),
          radius: st.radius,
          strength: st.strength,
        })),
      }
    }
    case TwinNodePayload.NodeMarkerPayload: {
      const p = payload as NodeMarkerPayloadT
      return {
        markerKey: s(p.markerKey),
        simultaneousSelect: p.simultaneousSelect,
        clickToDeselect: p.clickToDeselect,
        hideUnselectedOnSelect: p.hideUnselectedOnSelect,
        positionTween: p.positionTween,
        autoSelect:
          p.autoSelect === TwinAutoSelectMode.Carousel
            ? "carousel"
            : p.autoSelect === TwinAutoSelectMode.Distance
              ? "distance"
              : "none",
        carouselIntervalSec: p.carouselIntervalSec,
        disableLighting: p.disableLighting,
        selfLit: p.selfLit,
        lodDistance: p.lodDistance,
        states: p.states.map((st) => ({
          stateId: s(st.stateId),
          label: s(st.label),
          bodyKind: st.bodyKind,
          ...(optS(st.bodyUrl) ? { bodyUrl: optS(st.bodyUrl) } : {}),
          textColor: s(st.textColor),
          textSize: st.textSize,
        })),
        items: p.items.map((it) => ({
          key: s(it.key),
          name: s(it.name),
          position: fromVec3(it.position),
          lonLatAlt: fromVec3d(it.lonLatAlt),
          useGeo: it.useGeo,
          stateId: s(it.stateId),
          ...(optS(it.popupPanelUid) ? { popupPanelUid: optS(it.popupPanelUid) } : {}),
        })),
      }
    }
    case TwinNodePayload.NodeFlylinePayload: {
      const p = payload as NodeFlylinePayloadT
      return {
        pairs: p.pairs.map((fp) => ({
          id: s(fp.id),
          start: fromVec3(fp.start),
          end: fromVec3(fp.end),
          startGeo: fromVec3d(fp.startGeo),
          endGeo: fromVec3d(fp.endGeo),
          useGeo: fp.useGeo,
          speed: fp.speed,
          curvature: fp.curvature,
        })),
        straight: p.straight,
        thickness: p.thickness,
        yOffset: p.yOffset,
        ...(optS(p.baseTextureUrl) ? { baseTextureUrl: optS(p.baseTextureUrl) } : {}),
        ...(optS(p.emissiveTextureUrl) ? { emissiveTextureUrl: optS(p.emissiveTextureUrl) } : {}),
        uvSpeed: p.uvSpeed,
        tessellation: p.tessellation,
        emissiveIntensity: p.emissiveIntensity,
        emissiveAtNight: p.emissiveAtNight,
        ...(optS(p.albedoColor) ? { albedoColor: optS(p.albedoColor) } : {}),
        ...(optS(p.emissiveColor) ? { emissiveColor: optS(p.emissiveColor) } : {}),
        ...(optS(p.uvDirection) ? { uvDirection: optS(p.uvDirection) } : {}),
      }
    }
    case TwinNodePayload.NodeFencePayload: {
      const p = payload as NodeFencePayloadT
      return {
        points: p.points.map((pt) => fromVec3(pt)),
        straight: p.straight,
        height: p.height,
        yOffset: p.yOffset,
        ...(optS(p.baseTextureUrl) ? { baseTextureUrl: optS(p.baseTextureUrl) } : {}),
        ...(optS(p.emissiveTextureUrl) ? { emissiveTextureUrl: optS(p.emissiveTextureUrl) } : {}),
        uvSpeed: p.uvSpeed,
        hasPipe: p.hasPipe,
        pipeRadius: p.pipeRadius,
        offset: fromVec3(p.offset),
        closed: p.closed,
        emissiveIntensity: p.emissiveIntensity,
        emissiveAtNight: p.emissiveAtNight,
        pipeYOffset: p.pipeYOffset,
        ...(optS(p.albedoColor) ? { albedoColor: optS(p.albedoColor) } : {}),
        ...(optS(p.emissiveColor) ? { emissiveColor: optS(p.emissiveColor) } : {}),
        ...(optS(p.uvDirection) ? { uvDirection: optS(p.uvDirection) } : {}),
      }
    }
    case TwinNodePayload.NodePipelinePayload: {
      const p = payload as NodePipelinePayloadT
      return {
        points: p.points.map((pt) => fromVec3(pt)),
        radius: p.radius,
        offset: fromVec3(p.offset),
        lodDistance: p.lodDistance,
        connectSegments: p.connectSegments,
        ...(optS(p.baseTextureUrl) ? { baseTextureUrl: optS(p.baseTextureUrl) } : {}),
        ...(optS(p.alphaTextureUrl) ? { alphaTextureUrl: optS(p.alphaTextureUrl) } : {}),
        ...(optS(p.emissiveTextureUrl) ? { emissiveTextureUrl: optS(p.emissiveTextureUrl) } : {}),
        ...(optS(p.roughMetalTextureUrl) ? { roughMetalTextureUrl: optS(p.roughMetalTextureUrl) } : {}),
        uvSpeed: p.uvSpeed,
        disableLighting: p.disableLighting,
        unlit: p.unlit,
        emissiveIntensity: p.emissiveIntensity,
        emissiveAtNight: p.emissiveAtNight,
        metallic: p.metallic,
        ...(optS(p.albedoColor) ? { albedoColor: optS(p.albedoColor) } : {}),
        ...(optS(p.emissiveColor) ? { emissiveColor: optS(p.emissiveColor) } : {}),
      }
    }
    case TwinNodePayload.NodeStreamerPayload: {
      const p = payload as NodeStreamerPayloadT
      return {
        points: p.points.map((pt) => fromVec3(pt)),
        width: p.width,
        offset: fromVec3(p.offset),
        smoothness: p.smoothness,
        speed: p.speed,
        direction: p.direction === TwinStreamerDirection.Reverse ? "reverse" : "forward",
        ...(optS(p.textureUrl) ? { textureUrl: optS(p.textureUrl) } : {}),
        gradientColors: p.gradientColors.map((c) => s(c)),
        emissiveIntensity: p.emissiveIntensity,
      }
    }
    case TwinNodePayload.NodePolygonPayload: {
      const p = payload as NodePolygonPayloadT
      return {
        points: p.points.map((pt) => fromVec3(pt)),
        curved: p.curved,
        thickness: p.thickness,
        color: s(p.color),
        ...(optS(p.textureUrl) ? { textureUrl: optS(p.textureUrl) } : {}),
        offset: fromVec3(p.offset),
        ...(optS(p.outlineColor) ? { outlineColor: optS(p.outlineColor) } : {}),
        disableLighting: p.disableLighting,
        unlit: p.unlit,
      }
    }
    case TwinNodePayload.NodeHeatmapPayload: {
      const p = payload as NodeHeatmapPayloadT
      return {
        mode: p.mode === TwinHeatmapMode.Bar3d ? "bar3d" : "heatmap",
        radius: p.radius,
        intensity: p.intensity,
        precision: p.precision,
        gradientColors: p.gradientColors.map((c) => s(c)),
        maxThreshold: p.maxThreshold,
        maxHeight: p.maxHeight,
        wireframe: p.wireframe,
        alphaIndex: p.alphaIndex,
        alphaMode: unmapAlphaBlend(p.alphaMode),
        points: p.points.map((hp) => ({
          position: fromVec3(hp.position),
          lonLatAlt: fromVec3d(hp.lonLatAlt),
          useGeo: hp.useGeo,
          value: hp.value,
        })),
        ...(optS(p.renderMode) ? { renderMode: optS(p.renderMode) } : {}),
        blur: p.blur,
        divisions: p.divisions,
        barSize: p.barSize,
        barMinHeight: p.barMinHeight,
        barBloomWeight: p.barBloomWeight,
        barGradientWeight: p.barGradientWeight,
        positionOffset: fromVec3(p.positionOffset),
        rotationYOffset: p.rotationYOffset,
        ...(optS(p.bumpTextureUrl) ? { bumpTextureUrl: optS(p.bumpTextureUrl) } : {}),
        ...(optS(p.opacityTextureUrl) ? { opacityTextureUrl: optS(p.opacityTextureUrl) } : {}),
      }
    }
    case TwinNodePayload.NodeVideoFusionPayload: {
      const p = payload as NodeVideoFusionPayloadT
      return {
        kind: p.kind === TwinVideoFusionKind.Plane ? "plane" : "projection",
        targetNodeIds: p.targetNodeIds.map((id) => s(id)),
        fov: p.fov,
        size: fromVec2(p.size, [16, 9]),
        near: p.near,
        far: p.far,
        depthBias: p.depthBias,
        videoUrl: s(p.videoUrl),
        alpha: p.alpha,
        ...(optS(p.alphaMapUrl) ? { alphaMapUrl: optS(p.alphaMapUrl) } : {}),
        ...(p.cameraPose
          ? {
              cameraPose: {
                position: fromVec3(p.cameraPose.position, [11, 8.5, 13]),
                target: fromVec3(p.cameraPose.target, [0, 0, 0]),
              },
            }
          : {}),
        ...(optS(p.protocolType) ? { protocolType: optS(p.protocolType) } : {}),
        ...(optS(p.hlsUrl) ? { hlsUrl: optS(p.hlsUrl) } : {}),
        ...(optS(p.rtspUrl) ? { rtspUrl: optS(p.rtspUrl) } : {}),
        ...(optS(p.rtspTransport) ? { rtspTransport: optS(p.rtspTransport) } : {}),
        allowH265: p.allowH265,
        planeDistance: p.planeDistance,
        backFaceCulling: p.backFaceCulling,
      }
    }
    case TwinNodePayload.NodeMilitaryPlotPayload: {
      const p = payload as NodeMilitaryPlotPayloadT
      return {
        symbolKind: s(p.symbolKind),
        points: p.points.map((pt) => fromVec3(pt)),
        color: s(p.color),
        fillColor: s(p.fillColor),
        strokeWidth: p.strokeWidth,
        animated: p.animated,
        clampToGround: p.clampToGround,
        solidHeight: p.solidHeight,
        ...(optS(p.activeOutlineColor) ? { activeOutlineColor: optS(p.activeOutlineColor) } : {}),
      }
    }
    case TwinNodePayload.NodePathAnimationPayload: {
      const p = payload as NodePathAnimationPayloadT
      return {
        targetNodeId: s(p.targetNodeId),
        waypoints: p.waypoints.map((pt) => fromVec3(pt)),
        trailKind: p.trailKind === TwinPathTrailKind.Plane ? "plane" : "pipe",
        trailSize: p.trailSize,
        ...(optS(p.passedTextureUrl) ? { passedTextureUrl: optS(p.passedTextureUrl) } : {}),
        ...(optS(p.unpassedTextureUrl) ? { unpassedTextureUrl: optS(p.unpassedTextureUrl) } : {}),
        playing: p.playing,
        loopAnim: p.loopAnim,
        speed: p.speed,
        startFrame: p.startFrame,
        endFrame: p.endFrame,
        showTrail: p.showTrail,
        hidePassed: p.hidePassed,
        hideUnpassed: p.hideUnpassed,
        passedUvScale: p.passedUvScale,
        unpassedUvScale: p.unpassedUvScale,
        trailAlpha: p.trailAlpha,
        transparencyMode: p.transparencyMode,
        alphaModeName: s(p.alphaModeName, "combine"),
        curveSmooth: p.curveSmooth,
        offset: fromVec3(p.offset, [0, 0, 0]),
        upDownAngle: p.upDownAngle,
        useNodeRotation: p.useNodeRotation,
        closed: p.closed,
        movementTracksType: s(p.movementTracksType, "history"),
        isWalkAnimation: p.isWalkAnimation,
        enableAnimationBlending: p.enableAnimationBlending,
        ...(optS(p.idleAnimation) ? { idleAnimation: optS(p.idleAnimation) } : {}),
        ...(optS(p.walkAnimation) ? { walkAnimation: optS(p.walkAnimation) } : {}),
        walkSpeedThreshold: p.walkSpeedThreshold,
        ...(optS(p.runAnimation) ? { runAnimation: optS(p.runAnimation) } : {}),
        runSpeedThreshold: p.runSpeedThreshold,
      }
    }
    case TwinNodePayload.NodeLayerAnimationPayload: {
      const p = payload as NodeLayerAnimationPayloadT
      return {
        targetBuildingId: s(p.targetBuildingId),
        expandSpeed: p.expandSpeed,
        collapseSpeed: p.collapseSpeed,
        expandDistance: p.expandDistance,
        selectMode:
          p.selectMode === TwinLayerSelectAnimMode.DrawerPull ? "drawerPull" : "verticalLift",
        selectSpeed: p.selectSpeed,
        resetSpeed: p.resetSpeed,
        easing:
          p.easing === TwinEasingKind.None
            ? "none"
            : p.easing === TwinEasingKind.ExpIn
              ? "expIn"
              : p.easing === TwinEasingKind.ExpInOut
                ? "expInOut"
                : "expOut",
        selectDistance: p.selectDistance,
        enable: p.enable,
        allowClick: p.allowClick,
        clickAnimEnabled: p.clickAnimEnabled,
        floorBindings: p.floorBindings.map((id) => s(id)),
        pullDistanceXz: fromVec2(p.pullDistanceXz, [0, 6]),
        liftEasingName: s(p.liftEasingName, "Cubic.easeIn"),
        pullEasingName: s(p.pullEasingName, "Cubic.easeOut"),
        pushEasingName: s(p.pushEasingName, "Cubic.easeOut"),
        ...(optS(p.relationshipField) ? { relationshipField: optS(p.relationshipField) } : {}),
        ...(p.relationshipValues.length > 0
          ? { relationshipValues: p.relationshipValues.map((v) => s(v)) }
          : {}),
      }
    }
    case TwinNodePayload.NodeExplodeAnimationPayload: {
      const p = payload as NodeExplodeAnimationPayloadT
      return {
        targetGroupId: s(p.targetGroupId),
        explodeSpeed: p.explodeSpeed,
        gatherSpeed: p.gatherSpeed,
        distanceFactor: p.distanceFactor,
        fragmentBindings: p.fragmentBindings.map((id) => s(id)),
        explodeEasingName: s(p.explodeEasingName, "none"),
        gatherEasingName: s(p.gatherEasingName, "none"),
      }
    }
    case TwinNodePayload.NodeCarouselAnimationPayload: {
      const p = payload as NodeCarouselAnimationPayloadT
      return {
        targetNodeIds: p.targetNodeIds.map((id) => s(id)),
        intervalSec: p.intervalSec,
        durationSec: p.durationSec,
        loopAnim: p.loopAnim,
        playing: p.playing,
        switchPerspective: p.switchPerspective,
        ...(optS(p.selectCameraId) ? { selectCameraId: optS(p.selectCameraId) } : {}),
        ...(p.groups.length > 0
          ? {
              groups: p.groups.map((g) => ({
                targetNodeIds: g.targetNodeIds.map((id) => s(id)),
                perspectiveKind: (g.perspectiveKind === 1 ? 1 : g.perspectiveKind === 2 ? 2 : 0) as 0 | 1 | 2,
                perspectiveValues: [...g.perspectiveValues],
              })),
            }
          : {}),
      }
    }
    case TwinNodePayload.NodeParticleSystemPayload: {
      const p = payload as NodeParticleSystemPayloadT
      return {
        useGpu: p.useGpu,
        capacity: p.capacity,
        ...(optS(p.textureUrl) ? { textureUrl: optS(p.textureUrl) } : {}),
        updateSpeed: p.updateSpeed,
        gravity: fromVec3(p.gravity, [0, -9.8, 0]),
        blendMode: unmapAlphaBlend(p.blendMode),
        emitterShape: unmapEmitterShape(p.emitterShape),
        emitRate: p.emitRate,
        minPower: p.minPower,
        maxPower: p.maxPower,
        minSize: p.minSize,
        maxSize: p.maxSize,
        minLife: p.minLife,
        maxLife: p.maxLife,
        colorStart: s(p.colorStart),
        colorEnd: s(p.colorEnd),
        fluidRender: p.fluidRender,
        particleRole:
          p.particleRole === 1 ? "particle" : p.particleRole === 2 ? "particle-data" : "manager",
        emitting: p.emitting,
        ...(optS(p.followMeshId) ? { followMeshId: optS(p.followMeshId) } : {}),
        emitMode: p.emitMode === 1 ? "only-once" : "per-second",
        manualEmitCount: p.manualEmitCount,
        noiseStrength: fromVec3(p.noiseStrength, [10, 10, 10]),
        minScale: fromVec2(p.minScale, [1, 1]),
        maxScale: fromVec2(p.maxScale, [1, 1]),
        spriteCell: fromVec2(p.spriteCell, [64, 64]),
        coneAngle: p.coneAngle,
        coneRadius: p.coneRadius,
        coneRadiusRange: p.coneRadiusRange,
        coneHeightRange: p.coneHeightRange,
        emitFromSpawnPointOnly: p.emitFromSpawnPointOnly,
        directionRandomizer: p.directionRandomizer,
        preWarmCycles: p.preWarmCycles,
        minInitialRotation: p.minInitialRotation,
        maxInitialRotation: p.maxInitialRotation,
        isBillboardBased: p.isBillboardBased,
        billboardMode: s(p.billboardMode, "always"),
        fluidColor: s(p.fluidColor, "#D0D2D7"),
        colorDead: s(p.colorDead, "#00000000"),
      }
    }
    case TwinNodePayload.NodeSpotLightPayload: {
      const p = payload as NodeSpotLightPayloadT
      return {
        enabled: p.enabled,
        nightOnly: p.nightOnly,
        intensity: p.intensity,
        volumetricGodRay: p.volumetricGodRay,
        shadowStrength: p.shadowStrength,
        color: s(p.color),
        rangeM: p.rangeM,
        lightRadius: p.lightRadius,
        coneRadius: p.coneRadius,
        direction: fromVec3(p.direction, [0, -1, 0]),
      }
    }
    case TwinNodePayload.NodePointLightPayload: {
      const p = payload as NodePointLightPayloadT
      return {
        enabled: p.enabled,
        nightOnly: p.nightOnly,
        intensity: p.intensity,
        volumetricGodRay: p.volumetricGodRay,
        shadowStrength: p.shadowStrength,
        color: s(p.color),
        rangeM: p.rangeM,
      }
    }
    case TwinNodePayload.NodeVolumetricCloudPayload: {
      const p = payload as NodeVolumetricCloudPayloadT
      return {
        enabled: p.enabled,
        cloudSpeed: p.cloudSpeed,
        cloudDensity: p.cloudDensity,
        cloudScale: p.cloudScale,
        cloudColor: s(p.cloudColor, "#8fbbff66"),
      }
    }
    case TwinNodePayload.NodePanoramaPayload: {
      const p = payload as NodePanoramaPayloadT
      const textureMode = s(p.textureMode, "single") === "cube" ? "multi" : s(p.textureMode, "single")
      const mediaType = s(p.mediaType, "image")
      const presetId = s(p.presetId, "clear")
      const textureUrl = s(p.textureUrl)
      const videoUrl = s(p.videoUrl)
      const cubePx = s(p.cubePx)
      const cubePy = s(p.cubePy)
      const cubePz = s(p.cubePz)
      const cubeNx = s(p.cubeNx)
      const cubeNy = s(p.cubeNy)
      const cubeNz = s(p.cubeNz)
      const panoramaColor = s(p.panoramaColor, "#ffffffff")
      const skyboxColor = s(p.skyboxColor, "#000000")
      const followCameraId = s(p.followCameraId)
      return {
        enable: p.enabled,
        enabled: p.enabled,
        textureMode,
        "panorama-texture-type": textureMode,
        mediaType,
        "panorama-type-video": mediaType,
        presetId,
        ...(textureUrl ? { textureUrl, "panorama-texture": textureUrl } : {}),
        ...(videoUrl ? { videoUrl, "panorama-texture-video": videoUrl } : {}),
        ...(cubePx ? { cubePx, px: cubePx } : {}),
        ...(cubePy ? { cubePy, py: cubePy } : {}),
        ...(cubePz ? { cubePz, pz: cubePz } : {}),
        ...(cubeNx ? { cubeNx, nx: cubeNx } : {}),
        ...(cubeNy ? { cubeNy, ny: cubeNy } : {}),
        ...(cubeNz ? { cubeNz, nz: cubeNz } : {}),
        panoramaColor,
        "panorama-color": panoramaColor,
        skyboxColor,
        "skybox-color": skyboxColor,
        intensity: p.intensity,
        "panorama-texture-intensity": p.intensity,
        ...(followCameraId ? { followCameraId, "follow-camera": followCameraId } : {}),
        allowPick: p.allowPick,
        "allow-pick": p.allowPick,
      }
    }
    default:
      return {}
  }
}

export function decodeTwinPropEntries(entries: TwinPropEntryT[]): Record<string, unknown> {
  const raw: Record<string, unknown> = {}
  for (const entry of entries) {
    const key = s(entry.key)
    if (!key || !entry.val) continue
    switch (entry.valType) {
      case TwinPropValue.TwinPropBool:
        raw[key] = (entry.val as { val: boolean }).val
        break
      case TwinPropValue.TwinPropInt:
        raw[key] = Number((entry.val as { val: bigint }).val)
        break
      case TwinPropValue.TwinPropFloat:
        raw[key] = (entry.val as { val: number }).val
        break
      case TwinPropValue.TwinPropStr:
        raw[key] = s((entry.val as { val: string | Uint8Array | null }).val)
        break
      case TwinPropValue.TwinPropVec3:
        raw[key] = fromVec3((entry.val as { val: Vec3T | null }).val)
        break
      case TwinPropValue.TwinPropStrList:
        raw[key] = ((entry.val as { items: (string | Uint8Array)[] }).items ?? []).map((x) => s(x))
        break
      case TwinPropValue.TwinPropFloatList:
        raw[key] = [...((entry.val as { items: number[] }).items ?? [])]
        break
    }
  }

  const decodeNestedMap = (pathKey: string, depth: number): Record<string, unknown> => {
    const result: Record<string, unknown> = {}
    if (depth > 8) return result
    const subKeys = raw[`__dtmap:${pathKey}`]
    if (!Array.isArray(subKeys)) return result
    for (let idx = 0; idx < subKeys.length; idx += 1) {
      const subKey = subKeys[idx]
      if (
        typeof subKey !== "string" ||
        !subKey ||
        subKey === "__proto__" ||
        subKey === "constructor" ||
        subKey === "prototype"
      ) {
        continue
      }
      const valKey = `__dtval:${pathKey}:${idx}`
      if (Array.isArray(raw[`__dtmap:${valKey}`])) {
        result[subKey] = decodeNestedMap(valKey, depth + 1)
      } else if (Object.hasOwn(raw, valKey)) {
        result[subKey] = raw[valKey]
      }
    }
    return result
  }

  const out: Record<string, unknown> = {}
  for (const [key, val] of Object.entries(raw)) {
    if (key.startsWith("__dtval:")) continue
    if (key.startsWith("__dtmap:")) {
      const targetKey = key.slice("__dtmap:".length)
      if (!targetKey || targetKey.startsWith("__dtval:")) continue
      out[targetKey] = decodeNestedMap(targetKey, 0)
      continue
    }
    out[key] = val
  }
  return out
}

function unmapNodeKind(k: FbsTwinNodeKind): TwinNodeKind {
  switch (k) {
    case FbsTwinNodeKind.GltfModel:
      return "gltfModel"
    case FbsTwinNodeKind.Primitive:
      return "primitive"
    case FbsTwinNodeKind.InstancedMesh:
      return "instancedMesh"
    case FbsTwinNodeKind.ParametricLine:
      return "parametricLine"
    case FbsTwinNodeKind.GisImagery:
      return "gisImagery"
    case FbsTwinNodeKind.GisTerrain:
      return "gisTerrain"
    case FbsTwinNodeKind.Tiles3d:
      return "tiles3d"
    case FbsTwinNodeKind.GisVector:
      return "gisVector"
    case FbsTwinNodeKind.Water:
      return "water"
    case FbsTwinNodeKind.ShallowWater:
      return "shallowWater"
    case FbsTwinNodeKind.Terrain:
      return "terrain"
    case FbsTwinNodeKind.VegetationBrush:
      return "vegetationBrush"
    case FbsTwinNodeKind.MaterialBrush:
      return "materialBrush"
    case FbsTwinNodeKind.Marker:
      return "marker"
    case FbsTwinNodeKind.Flyline:
      return "flyline"
    case FbsTwinNodeKind.Fence:
      return "fence"
    case FbsTwinNodeKind.Pipeline:
      return "pipeline"
    case FbsTwinNodeKind.Streamer:
      return "streamer"
    case FbsTwinNodeKind.Polygon:
      return "polygon"
    case FbsTwinNodeKind.Heatmap:
      return "heatmap"
    case FbsTwinNodeKind.VideoFusion:
      return "videoFusion"
    case FbsTwinNodeKind.MilitaryPlot:
      return "militaryPlot"
    case FbsTwinNodeKind.PathAnimation:
      return "pathAnimation"
    case FbsTwinNodeKind.LayerAnimation:
      return "layerAnimation"
    case FbsTwinNodeKind.ExplodeAnimation:
      return "explodeAnimation"
    case FbsTwinNodeKind.CarouselAnimation:
      return "carouselAnimation"
    case FbsTwinNodeKind.ParticleSystem:
      return "particleSystem"
    case FbsTwinNodeKind.SpotLight:
      return "spotLight"
    case FbsTwinNodeKind.PointLight:
      return "pointLight"
    case FbsTwinNodeKind.VolumetricCloud:
      return "volumetricCloud"
    case FbsTwinNodeKind.Panorama:
      return "panorama"
    default:
      return "transformGroup"
  }
}

function hydrateVegetationInstancePathIds(
  extraProps: Record<string, unknown>,
  payloadProps: Record<string, unknown>,
): Record<string, unknown> {
  const rawInstances = payloadProps.instances
  const rawPathIds = extraProps.instancePathNodeIds
  if (!Array.isArray(rawInstances) || !Array.isArray(rawPathIds) || rawPathIds.length === 0) {
    return payloadProps
  }
  const hydrated = rawInstances.map((inst, idx) => {
    const pid = typeof rawPathIds[idx] === "string" ? rawPathIds[idx].trim() : ""
    if (!pid || !inst || typeof inst !== "object") return inst
    return { ...(inst as Record<string, unknown>), pathNodeId: pid }
  })
  return { ...payloadProps, instances: hydrated }
}

function mergeDecodedNodeProps(
  extra: Record<string, unknown>,
  payloadDecoded: Record<string, unknown>,
): Record<string, unknown> {
  const merged = {
    ...extra,
    ...payloadDecoded,
  }
  if (extra.shape === "ground" && payloadDecoded.shape === "plane") {
    merged.shape = "ground"
  }
  return merged
}

export function unpackTwinNodeExt(raw: TwinNodeExt): {
  nodeKind?: TwinNodeKind
  materialId?: string
  nodeExt: Record<string, unknown>
} {
  const unpacked: TwinNodeExtT = raw.unpack()
  const extraProps = decodeTwinPropEntries(unpacked.extraProps)
  const payloadProps = hydrateVegetationInstancePathIds(
    extraProps,
    decodeTwinNodePayload(unpacked.payloadType, unpacked.payload),
  )
  return {
    ...(unpacked.hasNodeKind ? { nodeKind: unmapNodeKind(unpacked.nodeKind) } : {}),
    ...(optS(unpacked.materialId) ? { materialId: optS(unpacked.materialId) } : {}),
    nodeExt: mergeDecodedNodeProps(extraProps, payloadProps),
  }
}

export function unpackTwinSceneDocument(raw: FbsTwinSceneDocument): TwinSceneDocument {
  const doc: TwinSceneDocumentT = raw.unpack()
  const ss = doc.sceneSettings
  const sky = doc.sky

  const cameras: TwinCameraDef[] = doc.cameras.map((c) => ({
    id: s(c.id),
    name: s(c.name),
    kind:
      c.kind === TwinCameraKind.Follow
        ? "follow"
        : c.kind === TwinCameraKind.Walk
          ? "walk"
          : c.kind === TwinCameraKind.Fps
            ? "fps"
            : c.kind === TwinCameraKind.ThirdPerson
              ? "thirdPerson"
              : c.kind === TwinCameraKind.Cesium
                ? "cesium"
                : "arcRotate",
    ...(optS(c.presetAvatar) ? { presetAvatar: optS(c.presetAvatar) } : {}),
    pose: {
      position: fromVec3(c.pose?.position, [11, 8.5, 13]),
      target: fromVec3(c.pose?.target, [0, 0.7, 0]),
    },
    ortho: c.ortho,
    ...(c.hasOrthoWidth ? { orthoWidth: c.orthoWidth } : {}),
    fov: c.fov,
    near: c.near,
    far: c.far,
    ...(c.limits
      ? {
          limits: {
            minRadius: c.limits.minRadius,
            maxRadius: c.limits.maxRadius,
            minBetaDeg: c.limits.minBetaDeg,
            maxBetaDeg: c.limits.maxBetaDeg,
            minAlphaDeg: c.limits.minAlphaDeg,
            maxAlphaDeg: c.limits.maxAlphaDeg,
          },
        }
      : {}),
    ...(c.inertia
      ? {
          inertia: {
            customControls: c.inertia.customControls,
            wheelSensitivity: c.inertia.wheelSensitivity,
            zoomInertia: c.inertia.zoomInertia,
            panSensitivity: c.inertia.panSensitivity,
            panInertia: c.inertia.panInertia,
            rotationDampingX: c.inertia.rotationDampingX,
            rotationDampingY: c.inertia.rotationDampingY,
          },
        }
      : {}),
    ...(c.autoRotate
      ? { autoRotate: { enabled: c.autoRotate.enabled, speed: c.autoRotate.speed } }
      : {}),
    presets: c.presets.map((pr) => ({
      id: s(pr.id),
      name: s(pr.name),
      position: fromVec3(pr.position),
      target: fromVec3(pr.target),
      durationSec: pr.durationSec,
      ...(pr.hasFov ? { fov: pr.fov } : {}),
      ...(pr.hasRotation ? { rotationDeg: fromVec3(pr.rotation) } : {}),
    })),
    ...(optS(c.initialPresetId) ? { initialPresetId: optS(c.initialPresetId) } : {}),
    walkPath: c.walkPath.map((pt) => fromVec3(pt)),
    ...(c.collision
      ? {
          collision: {
            enabled: c.collision.enabled,
            size: fromVec3(c.collision.size, [0.5, 1.8, 0.5]),
            gravity: c.collision.gravity,
            jump: c.collision.jump,
            lockPointer: c.collision.lockPointer,
          },
        }
      : {}),
    speed: c.speed,
    ...(optS(c.followTargetId) ? { followTargetId: optS(c.followTargetId) } : {}),
    ...(optS(c.light3dPrerenderUrl) ? { light3dPrerenderUrl: optS(c.light3dPrerenderUrl) } : {}),
    spatialDetection: c.spatialDetection,
    followDistance: c.followDistance,
    ...(c.followDistanceLimits
      ? { followDistanceLimits: [c.followDistanceLimits.x, c.followDistanceLimits.y] as [number, number] }
      : {}),
    followHeightOffset: c.followHeightOffset,
    ...(c.followHeightOffsetLimits
      ? { followHeightOffsetLimits: [c.followHeightOffsetLimits.x, c.followHeightOffsetLimits.y] as [number, number] }
      : {}),
    followRotationDeg: c.followRotationDeg,
    ...(c.followRotationLimits
      ? { followRotationLimits: [c.followRotationLimits.x, c.followRotationLimits.y] as [number, number] }
      : {}),
    viewSize: c.viewSize,
    ...(c.zDistance ? { zDistance: [c.zDistance.x, c.zDistance.y] as [number, number] } : {}),
    ...(c.screenOffset ? { screenOffset: [c.screenOffset.x, c.screenOffset.y] as [number, number] } : {}),
    preheatOnInit: c.preheatOnInit,
    earthPerspective: c.earthPerspective,
    ...(c.perspectiveVector.length > 0 ? { perspectiveVector: [...c.perspectiveVector] } : {}),
    ...(c.fast3dIndex >= 0 ? { fast3dIndex: c.fast3dIndex } : {}),
    ...(c.fast3dSnapshots.length > 0
      ? {
          fast3dSnapshots: c.fast3dSnapshots.map((fs) => ({
            name: s(fs.name),
            images: fs.images.map((img) => s(img)),
            ...(optS(fs.viewpoint) ? { viewpoint: optS(fs.viewpoint) } : {}),
          })),
        }
      : {}),
    wheelFov: c.wheelFov,
    limitUpMove: c.limitUpMove,
    arrowKeyControl: c.arrowKeyControl,
    angularSpeed: c.angularSpeed,
    panningSpeed: c.panningSpeed,
    wheelPrecision: c.wheelPrecision,
    ...(c.rotationDeg ? { rotationDeg: fromVec3(c.rotationDeg) } : {}),
    cameraDistanceCheck: c.cameraDistanceCheck,
    ...(optS(c.checkCamera) ? { checkCamera: optS(c.checkCamera) } : {}),
  }))

  const materials: TwinMaterialDef[] = doc.materials.map((m) => ({
    id: s(m.id),
    name: s(m.name),
    kind:
      m.kind === TwinMaterialKind.Water
        ? "water"
        : m.kind === TwinMaterialKind.AoRegion
          ? "aoRegion"
          : "pbr",
    ...(m.pbr
      ? {
          pbr: {
            lit: m.pbr.lit,
            ior: m.pbr.ior,
            unlit: m.pbr.unlit,
            disableLighting: m.pbr.disableLighting,
            backfaceCulling: m.pbr.backfaceCulling,
            twoSidedLighting: m.pbr.twoSidedLighting,
            receiveVideoFusion: m.pbr.receiveVideoFusion,
            receiveSnow: m.pbr.receiveSnow,
            receiveWater: m.pbr.receiveWater,
            receiveAoRegion: m.pbr.receiveAoRegion,
            albedoColor: s(m.pbr.albedoColor, "#cbd5e1"),
            ...(optS(m.pbr.albedoTextureUrl) ? { albedoTextureUrl: optS(m.pbr.albedoTextureUrl) } : {}),
            albedoUvScale: fromVec2(m.pbr.albedoUvScale, [1, 1]),
            albedoUvOffset: fromVec2(m.pbr.albedoUvOffset, [0, 0]),
            albedoUvSet: m.pbr.albedoUvSet,
            albedoStrength: m.pbr.albedoStrength,
            albedoAlphaChannel: m.pbr.albedoAlphaChannel,
            roughness: m.pbr.roughness,
            metallic: m.pbr.metallic,
            ...(optS(m.pbr.roughnessMetallicTextureUrl)
              ? { roughnessMetallicTextureUrl: optS(m.pbr.roughnessMetallicTextureUrl) }
              : {}),
            roughnessMetallicUvSet: m.pbr.roughnessMetallicUvSet,
            ...(optS(m.pbr.normalTextureUrl) ? { normalTextureUrl: optS(m.pbr.normalTextureUrl) } : {}),
            normalUvSet: m.pbr.normalUvSet,
            normalStrength: m.pbr.normalStrength,
            normalSpace: m.pbr.normalSpace === TwinNormalSpace.Object_ ? "object" : "tangent",
            emissiveColor: s(m.pbr.emissiveColor, "#000000"),
            emissiveNightOnly: m.pbr.emissiveNightOnly,
            ...(optS(m.pbr.emissiveTextureUrl) ? { emissiveTextureUrl: optS(m.pbr.emissiveTextureUrl) } : {}),
            emissiveIntensity: m.pbr.emissiveIntensity,
            ...(optS(m.pbr.lightmapTextureUrl) ? { lightmapTextureUrl: optS(m.pbr.lightmapTextureUrl) } : {}),
            lightmapNightOnly: m.pbr.lightmapNightOnly,
            alpha: m.pbr.alpha,
            transparencyMode:
              m.pbr.transparencyMode === TwinTransparencyMode.AlphaTest
                ? "alphaTest"
                : m.pbr.transparencyMode === TwinTransparencyMode.AlphaBlend
                  ? "alphaBlend"
                  : m.pbr.transparencyMode === TwinTransparencyMode.AlphaTestAndBlend
                    ? "alphaTestAndBlend"
                    : "opaque",
            alphaMode: unmapAlphaBlend(m.pbr.alphaMode) as "combine",
            ...(optS(m.pbr.alphaTextureUrl) ? { alphaTextureUrl: optS(m.pbr.alphaTextureUrl) } : {}),
            ssrEnabled: m.pbr.ssrEnabled,
            reflectivityColor: s(m.pbr.reflectivityColor, "#ffffff"),
            f0Coeff: m.pbr.f0Coeff,
            ...(optS(m.pbr.aoTextureUrl) ? { aoTextureUrl: optS(m.pbr.aoTextureUrl) } : {}),
            ...(optS(m.pbr.sssColor) ? { sssColor: optS(m.pbr.sssColor) } : {}),
            depthOffset: m.pbr.depthOffset,
            depthWrite: m.pbr.depthWrite,
            alphaCutoff: m.pbr.alphaCutoff,
          },
        }
      : {}),
    ...(m.water
      ? {
          water: {
            wireframe: m.water.wireframe,
            foamWidth: m.water.foamWidth,
            animSpeed: m.water.animSpeed,
            flowDir: fromVec2(m.water.flowDir, [1, 0]),
            useFlowMap: m.water.useFlowMap,
            ...(optS(m.water.flowMapUrl) ? { flowMapUrl: optS(m.water.flowMapUrl) } : {}),
            flowUvScale: fromVec2(m.water.flowUvScale, [1, 1]),
            flowUvOffset: fromVec2(m.water.flowUvOffset, [0, 0]),
            mainDirRatio: m.water.mainDirRatio,
            adaptiveBloom: m.water.adaptiveBloom,
            depthAlphaFactor: m.water.depthAlphaFactor,
            refractionColor: s(m.water.refractionColor, "#1e88e5"),
            scatterColor: s(m.water.scatterColor, "#4fc3f7"),
            maxTransparentDepth: m.water.maxTransparentDepth,
            waveshapeType:
              m.water.waveshapeType === TwinWaterWaveshape.Fft
                ? "fft"
                : m.water.waveshapeType === TwinWaterWaveshape.NormalMap
                  ? "normalMap"
                  : "gerstner",
            waterType:
              m.water.waterType === TwinWaterSurfaceType.River
                ? "river"
                : m.water.waterType === TwinWaterSurfaceType.Stream
                  ? "stream"
                  : m.water.waterType === TwinWaterSurfaceType.Pool
                    ? "pool"
                    : "ocean",
            useVertexDisplacement: m.water.useVertexDisplacement,
            crestFoamStrength: m.water.crestFoamStrength,
            banksideFoamStrength: m.water.banksideFoamStrength,
            waveStrength: fromVec3(m.water.waveStrength, [1, 1, 1]),
            foamEnabled: m.water.foamEnabled,
          },
        }
      : {}),
    ...(m.aoRegion
      ? {
          aoRegion: {
            center: fromVec3(m.aoRegion.center),
            size: fromVec3(m.aoRegion.size, [100, 100, 100]),
            intensity: m.aoRegion.intensity,
            radius: m.aoRegion.radius,
          },
        }
      : {}),
    ...(m.extraProps.length > 0 ? { props: decodeTwinPropEntries(m.extraProps) } : {}),
  }))

  const nodes: TwinSceneNode[] = doc.nodes.map((n) => ({
    id: s(n.id),
    name: s(n.name),
    ...(optS(n.parentId) ? { parentId: optS(n.parentId) } : {}),
    kind: unmapNodeKind(n.kind),
    visible: n.visible,
    nightOnly: n.nightOnly,
    selectable: n.selectable,
    highlightOnPick: n.highlightOnPick,
    ...(optS(n.highlightColor) ? { highlightColor: optS(n.highlightColor) } : {}),
    position: fromVec3(n.position),
    rotationDeg: fromVec3(n.rotationDeg),
    scale: fromVec3(n.scale, [1, 1, 1]),
    ...(n.independentOrigin
      ? {
          independentOrigin: {
            enabled: n.independentOrigin.enabled,
            lon: n.independentOrigin.lon,
            lat: n.independentOrigin.lat,
            alt: n.independentOrigin.alt,
          },
        }
      : {}),
    ...(optS(n.materialId) ? { materialId: optS(n.materialId) } : {}),
    castShadows: n.castShadows,
    receiveShadows: n.receiveShadows,
    opacity: n.opacity,
    collision: n.collision,
    ...(n.popup
      ? {
          popup: {
            enabled: n.popup.enabled,
            ...(optS(n.popup.panelUid) ? { panelUid: optS(n.popup.panelUid) } : {}),
            mode:
              n.popup.mode === TwinPopupMode.ThreeDFollow
                ? "3dFollow"
                : n.popup.mode === TwinPopupMode.TwoDFixed
                  ? "2dFixed"
                  : "2dFollow",
            size: fromVec2(n.popup.size, [280, 160]),
            offset: fromVec3(n.popup.offset, [0, 1.5, 0]),
            ...(n.popup.hasFaceMode ? { faceMode: unmapFaceCamera(n.popup.faceMode) } : {}),
            showMode:
              n.popup.showMode === TwinPopupShowMode.All
                ? "all"
                : n.popup.showMode === TwinPopupShowMode.Carousel
                  ? "carousel"
                  : n.popup.showMode === TwinPopupShowMode.Hover
                    ? "hover"
                    : "click",
            syncHoverClick: n.popup.syncHoverClick,
          },
        }
      : {}),
    ...(n.distanceCheck
      ? {
          distanceCheck: {
            enabled: n.distanceCheck.enabled,
            nearM: n.distanceCheck.nearM,
            farM: n.distanceCheck.farM,
            ...(optS(n.distanceCheck.cameraId) ? { cameraId: optS(n.distanceCheck.cameraId) } : {}),
          },
        }
      : {}),
    frustumCheck: n.frustumCheck,
    children: n.children.map((c) => s(c)),
    props: (() => {
      const extra = decodeTwinPropEntries(n.extraProps)
      const payloadDecoded = hydrateVegetationInstancePathIds(
        extra,
        decodeTwinNodePayload(n.payloadType, n.payload),
      )
      if (
        extra.isMap3d === true &&
        typeof extra.model === "string" &&
        extra.model.length > 0 &&
        !payloadDecoded.modelUrl
      ) {
        return {
          ...mergeDecodedNodeProps(extra, payloadDecoded),
          modelUrl: extra.model,
          gltfUrl: extra.model,
        }
      }
      return mergeDecodedNodeProps(extra, payloadDecoded)
    })(),
    ...(n.physics
      ? {
          physics: {
            enabled: n.physics.enabled,
            dynamic: n.physics.dynamic,
            disableSync: n.physics.disableSync,
            mass: n.physics.mass,
            shape: s(n.physics.shape, "box"),
          },
        }
      : {}),
    ...(n.constraint
      ? {
          constraint: {
            constraintType: s(n.constraint.constraintType, "hinge"),
            ...(optS(n.constraint.bodyANodeId) ? { bodyANodeId: optS(n.constraint.bodyANodeId) } : {}),
            ...(optS(n.constraint.bodyBNodeId) ? { bodyBNodeId: optS(n.constraint.bodyBNodeId) } : {}),
            minAngleDeg: n.constraint.minAngleDeg,
            maxAngleDeg: n.constraint.maxAngleDeg,
            distance: n.constraint.distance,
            enabled: n.constraint.enabled,
          },
        }
      : {}),
  }))

  const interactions: TwinInteractionRule[] = doc.interactions.map((r) => ({
    id: s(r.id),
    ...(optS(r.name) ? { name: optS(r.name) } : {}),
    enabled: r.enabled,
    trigger: s(r.trigger),
    ...(optS(r.targetNodeId) ? { targetNodeId: optS(r.targetNodeId) } : {}),
    action: s(r.action),
    target: s(r.target),
    ...(optS(r.eventName) ? { eventName: optS(r.eventName) } : {}),
    ...(optS(r.actionPayload) ? { actionPayload: optS(r.actionPayload) } : {}),
    delayMs: r.delayMs,
    ...(optS(r.order) ? { order: optS(r.order) } : {}),
    ...(optS(r.dataConditionId) ? { dataConditionId: optS(r.dataConditionId) } : {}),
    ...(optS(r.targetStateId) ? { targetStateId: optS(r.targetStateId) } : {}),
    ...(r.hasTriggerThreshold && Number.isFinite(r.triggerThreshold)
      ? { triggerThreshold: Number(r.triggerThreshold.toFixed(4)) }
      : {}),
  }))

  const dataBindings: TwinDataBinding[] = doc.dataBindings.map((b) => ({
    id: s(b.id),
    targetNodeId: s(b.targetNodeId),
    mode: b.mode === TwinDataBindingMode.LonLatAlt ? "lonLatAlt" : "space",
    ...(optS(b.sourceId) ? { sourceId: optS(b.sourceId) } : {}),
    fieldMap: Object.fromEntries(b.fieldMap.map((e) => [s(e.key), s(e.value)])),
    tweenMs: b.tweenMs,
    ...(optS(b.microScript) ? { microScript: optS(b.microScript) } : {}),
  }))

  const extensions: TwinExtensionScript[] = doc.extensions.map((ex) => ({
    id: s(ex.id),
    ...(optS(ex.targetNodeId) ? { targetNodeId: optS(ex.targetNodeId) } : {}),
    name: s(ex.name),
    enabled: ex.enabled,
    code: s(ex.code),
  }))

  return {
    schemaVersion: doc.schemaVersion || 2,
    ...(ss
      ? {
          sceneSettings: {
            ...(ss.worldOrigin
              ? {
                  worldOrigin: {
                    adaptive: ss.worldOrigin.adaptive,
                    lon: ss.worldOrigin.lon,
                    lat: ss.worldOrigin.lat,
                    alt: ss.worldOrigin.alt,
                    ...(ss.worldOrigin.hasActivePresetIndex
                      ? { activePresetIndex: ss.worldOrigin.activePresetIndex }
                      : {}),
                    presets: ss.worldOrigin.presets.map((pr) => ({
                      name: s(pr.name),
                      lon: pr.lon,
                      lat: pr.lat,
                      alt: pr.alt,
                    })),
                  },
                }
              : {}),
            ...(ss.dayNight
              ? {
                  dayNight: {
                    mode:
                      ss.dayNight.mode === TwinDayNightMode.Elapsed
                        ? "elapsed"
                        : ss.dayNight.mode === TwinDayNightMode.System
                          ? "system"
                          : "manual",
                    hour: ss.dayNight.hour,
                    cycleMinutes: ss.dayNight.cycleMinutes,
                    timezone: ss.dayNight.timezone,
                  },
                }
              : {}),
            ...(optS(ss.mainCameraId) ? { mainCameraId: optS(ss.mainCameraId) } : {}),
            useCesiumCamera: ss.useCesiumCamera,
            viewportShading:
              ss.viewportShading === TwinViewportShading.Wireframe
                ? "wireframe"
                : ss.viewportShading === TwinViewportShading.Solid
                  ? "solid"
                  : "rendered",
            sceneMode: ss.sceneMode === TwinSceneDimensionMode.Hybrid25d ? "hybrid25d" : "only3d",
            ...(ss.light3d
              ? {
                  light3d: {
                    mode:
                      ss.light3d.mode === TwinLight3dMode.On
                        ? "on"
                        : ss.light3d.mode === TwinLight3dMode.MobileOnly
                          ? "mobileOnly"
                          : ss.light3d.mode === TwinLight3dMode.PromptBeforeLoad
                            ? "promptBeforeLoad"
                            : ss.light3d.mode === TwinLight3dMode.AutoByPerformance
                              ? "autoByPerformance"
                              : "off",
                    minGpuScore: ss.light3d.minGpuScore,
                    cacheBytes: Number(ss.light3d.cacheBytes),
                  },
                }
              : {}),
            ...(ss.quality
              ? {
                  quality: {
                    aa: ss.quality.aa === 0 ? "none" : ss.quality.aa === 2 ? "taa" : "msaa",
                    msaaSamples: (ss.quality.msaaSamples || 4) as 1 | 2 | 4 | 8,
                    resolutionMode:
                      ss.quality.resolutionMode === TwinResolutionMode.Screen
                        ? "screen"
                        : "component",
                    resolutionScale: cleanF32(ss.quality.resolutionScale),
                    highPosPrecision: ss.quality.highPosPrecision,
                    highColorPrecision: ss.quality.highColorPrecision,
                    disablePrepass: ss.quality.disablePrepass,
                    preloadSsr: ss.quality.preloadSsr,
                    preloadVolumetricLight: ss.quality.preloadVolumetricLight,
                    preloadAo: ss.quality.preloadAo,
                    preloadContactShadow: ss.quality.preloadContactShadow,
                    ...(optS(ss.quality.warmupFile) ? { warmupFile: optS(ss.quality.warmupFile) } : {}),
                    highDepthPrecision: ss.quality.highDepthPrecision,
                  },
                }
              : {}),
            ...(ss.postProcess
              ? {
                  postProcess: {
                    contrast: cleanF32(ss.postProcess.contrast),
                    saturation: cleanF32(ss.postProcess.saturation),
                    hue: cleanF32(ss.postProcess.hue),
                    hueIntensity: cleanF32(ss.postProcess.hueIntensity),
                    brightness: cleanF32(ss.postProcess.brightness),
                    toneMapping:
                      ss.postProcess.toneMapping === TwinToneMappingKind.None ? "none" : "aces",
                    ...(ss.postProcess.vignette
                      ? {
                          vignette: {
                            enabled: ss.postProcess.vignette.enabled,
                            weight: cleanF32(ss.postProcess.vignette.weight),
                            color: s(ss.postProcess.vignette.color, "#000000"),
                          },
                        }
                      : {}),
                    ...(ss.postProcess.dithering
                      ? {
                          dithering: {
                            enabled: ss.postProcess.dithering.enabled,
                            intensity: cleanF32(ss.postProcess.dithering.intensity),
                          },
                        }
                      : {}),
                    ...(ss.postProcess.colorGrading
                      ? {
                          colorGrading: {
                            enabled: ss.postProcess.colorGrading.enabled,
                            ...(optS(ss.postProcess.colorGrading.lutUrl)
                              ? { lutUrl: optS(ss.postProcess.colorGrading.lutUrl) }
                              : {}),
                            intensity: cleanF32(ss.postProcess.colorGrading.intensity),
                          },
                        }
                      : {}),
                    ...(ss.postProcess.exposure
                      ? {
                          exposure: {
                            mode:
                              ss.postProcess.exposure.mode === TwinExposureMode.BasicAuto
                                ? "basicAuto"
                                : ss.postProcess.exposure.mode === TwinExposureMode.HistogramAuto
                                  ? "histogramAuto"
                                  : "manual",
                            value: cleanF32(ss.postProcess.exposure.value),
                            compensation: cleanF32(ss.postProcess.exposure.compensation),
                            speedUp: cleanF32(ss.postProcess.exposure.speedUp),
                            speedDown: cleanF32(ss.postProcess.exposure.speedDown),
                            lowPercent: cleanF32(ss.postProcess.exposure.lowPercent),
                            highPercent: cleanF32(ss.postProcess.exposure.highPercent),
                          },
                        }
                      : {}),
                    ...(ss.postProcess.bloom
                      ? {
                          bloom: {
                            enabled: ss.postProcess.bloom.enabled,
                            weight: cleanF32(ss.postProcess.bloom.weight),
                            textureRatio: cleanF32(ss.postProcess.bloom.textureRatio),
                            kernel: cleanF32(ss.postProcess.bloom.kernel),
                            ...(optS(ss.postProcess.bloom.tint)
                              ? { tint: optS(ss.postProcess.bloom.tint) }
                              : {}),
                          },
                        }
                      : {}),
                    ...(ss.postProcess.glow
                      ? {
                          glow: {
                            enabled: ss.postProcess.glow.enabled,
                            intensity: cleanF32(ss.postProcess.glow.intensity),
                            mainTextureRatio: cleanF32(ss.postProcess.glow.mainTextureRatio),
                          },
                        }
                      : {}),
                    ...(ss.postProcess.ssr
                      ? {
                          ssr: {
                            enabled: ss.postProcess.ssr.enabled,
                            strength: cleanF32(ss.postProcess.ssr.strength),
                            attenuation: cleanF32(ss.postProcess.ssr.attenuation),
                            blurStrength: cleanF32(ss.postProcess.ssr.blurStrength),
                            highPrecisionEdge: ss.postProcess.ssr.highPrecisionEdge,
                          },
                        }
                      : {}),
                    ...(ss.postProcess.ao
                      ? {
                          ao: {
                            enabled: ss.postProcess.ao.enabled,
                            mode:
                              ss.postProcess.ao.mode === TwinAoMode.Ssao
                                ? "ssao"
                                : ss.postProcess.ao.mode === TwinAoMode.Gtao
                                  ? "gtao"
                                  : "off",
                            ssaoStrength: cleanF32(ss.postProcess.ao.ssaoStrength),
                            ssaoRadius: cleanF32(ss.postProcess.ao.ssaoRadius),
                            gtaoMaxDistance: cleanF32(ss.postProcess.ao.gtaoMaxDistance),
                            gtaoMaxPixel: cleanF32(ss.postProcess.ao.gtaoMaxPixel),
                            gtaoDarkFactor: cleanF32(ss.postProcess.ao.gtaoDarkFactor),
                            gtaoSteps: ss.postProcess.ao.gtaoSteps,
                          },
                        }
                      : {}),
                    ...(ss.postProcess.motionBlur
                      ? {
                          motionBlur: {
                            enabled: ss.postProcess.motionBlur.enabled,
                            strength: cleanF32(ss.postProcess.motionBlur.strength),
                            samples: ss.postProcess.motionBlur.samples,
                            perObject: ss.postProcess.motionBlur.perObject,
                          },
                        }
                      : {}),
                    ...(ss.postProcess.dof
                      ? {
                          dof: {
                            enabled: ss.postProcess.dof.enabled,
                            factor: cleanF32(ss.postProcess.dof.factor),
                            focusDistance: cleanF32(ss.postProcess.dof.focusDistance),
                            blurLevel:
                              ss.postProcess.dof.blurLevel === TwinDofBlurLevel.Low
                                ? "low"
                                : ss.postProcess.dof.blurLevel === TwinDofBlurLevel.High
                                  ? "high"
                                  : "medium",
                          },
                        }
                      : {}),
                    ...(ss.postProcess.heatDistortion
                      ? {
                          heatDistortion: {
                            enabled: ss.postProcess.heatDistortion.enabled,
                            strength: cleanF32(ss.postProcess.heatDistortion.strength),
                            density: cleanF32(ss.postProcess.heatDistortion.density),
                            frequency: cleanF32(ss.postProcess.heatDistortion.frequency),
                          },
                        }
                      : {}),
                  },
                }
              : {}),
            ...(ss.compass
              ? {
                  compass: {
                    visible: ss.compass.visible,
                    offset: fromVec2(ss.compass.offset, [20, 20]),
                    size: fromVec2(ss.compass.size, [48, 48]),
                    ...(optS(ss.compass.backgroundImage)
                      ? { backgroundImage: optS(ss.compass.backgroundImage) }
                      : {}),
                    ...(optS(ss.compass.needleImage) ? { needleImage: optS(ss.compass.needleImage) } : {}),
                    scaleCompensation: ss.compass.scaleCompensation,
                  },
                }
              : {}),
            axisHelper: ss.axisHelper,
            plotScale: ss.plotScale,
            ...(ss.grid
              ? { grid: { enabled: ss.grid.enabled, size: ss.grid.size, step: ss.grid.step } }
              : {}),
            ...(optS(ss.background) ? { background: optS(ss.background) } : {}),
            childSelectionExclusive: ss.childSelectionExclusive,
          },
        }
      : {}),
    ...(sky
      ? {
          sky: {
            type: sky.skyType === TwinSkyType.Static ? "static" : "dynamic",
            ...(optS(sky.hdriUrl) ? { hdriUrl: optS(sky.hdriUrl) } : {}),
            ...(optS(sky.skyColor) ? { skyColor: optS(sky.skyColor) } : {}),
            skyAlpha: sky.skyAlpha,
            ...(optS(sky.skyTextureType) ? { skyTextureType: optS(sky.skyTextureType) } : {}),
            skyMapIntensity: sky.skyMapIntensity,
            lensFlareIntensity: sky.lensFlareIntensity,
            ...(sky.sun
              ? {
                  sun: {
                    intensity: sky.sun.intensity,
                    color: s(sky.sun.color, "#fff4d6"),
                    azimuthDeg: sky.sun.azimuthDeg,
                    affectSky: sky.sun.affectSky,
                    atmosphereTint: sky.sun.atmosphereTint,
                    shadowsEnabled: sky.sun.shadowsEnabled,
                    shadowType:
                      sky.sun.shadowType === TwinShadowKind.Standard ? "standard" : "cascaded",
                    cascades: (sky.sun.cascades || 3) as 2 | 3 | 4,
                    shadowResolution: (sky.sun.shadowResolution || 2048) as 512 | 1024 | 2048 | 4096,
                    shadowStrength: sky.sun.shadowStrength,
                    shadowBias: sky.sun.shadowBias,
                    spatialAdaptive: sky.sun.spatialAdaptive,
                    spatialSizeM: sky.sun.spatialSizeM,
                    refreshInterval: sky.sun.refreshInterval,
                    cullOutsideFrustum: sky.sun.cullOutsideFrustum,
                    maxBuildingHeight: sky.sun.maxBuildingHeight,
                    ...(sky.sun.godRays
                      ? {
                          godRays: {
                            enabled: sky.sun.godRays.enabled,
                            intensity: sky.sun.godRays.intensity,
                            maxBrightness: sky.sun.godRays.maxBrightness,
                            color: s(sky.sun.godRays.color, "#fff1c9"),
                          },
                        }
                      : {}),
                    ...(sky.sun.contactShadows
                      ? {
                          contactShadows: {
                            enabled: sky.sun.contactShadows.enabled,
                            intensity: sky.sun.contactShadows.intensity,
                            stepCount: sky.sun.contactShadows.stepCount,
                            rayLength: sky.sun.contactShadows.rayLength,
                          },
                        }
                      : {}),
                    shadowBias2: sky.sun.shadowBias2,
                    shadowNormalBias: sky.sun.shadowNormalBias,
                    shadowNormalBias2: sky.sun.shadowNormalBias2,
                    shadowRangeMode:
                      sky.sun.shadowRangeMode === TwinShadowRangeMode.ManualFrustum
                        ? "manualFrustum"
                        : sky.sun.shadowRangeMode === TwinShadowRangeMode.AutoUpdate
                          ? "autoUpdate"
                          : sky.sun.shadowRangeMode === TwinShadowRangeMode.AreaBox
                            ? "areaBox"
                            : "default",
                    autoCalcShadowZBounds: sky.sun.autoCalcShadowZBounds,
                    ...(sky.sun.shadowAreaCenter ? { shadowAreaCenter: fromVec3(sky.sun.shadowAreaCenter) } : {}),
                    ...(sky.sun.shadowAreaSize ? { shadowAreaSize: fromVec3(sky.sun.shadowAreaSize) } : {}),
                    shadowFrustumSize: sky.sun.shadowFrustumSize,
                    shadowLambda: sky.sun.shadowLambda,
                    ...(optS(sky.sun.sunShadowFillLightColor)
                      ? { sunShadowFillLightColor: optS(sky.sun.sunShadowFillLightColor) }
                      : {}),
                  },
                }
              : {}),
            ...(sky.ambient
              ? {
                  ambient: {
                    intensity: sky.ambient.intensity,
                    topColor: s(sky.ambient.topColor, "#dbeafe"),
                    bottomColor: s(sky.ambient.bottomColor, "#1e293b"),
                  },
                }
              : {}),
            ...(sky.ibl
              ? {
                  ibl: {
                    source:
                      sky.ibl.source === TwinIblSource.File
                        ? "file"
                        : sky.ibl.source === TwinIblSource.Url
                          ? "url"
                          : sky.ibl.source === TwinIblSource.Texture
                            ? "texture"
                            : "sky",
                    ...(optS(sky.ibl.url) ? { url: optS(sky.ibl.url) } : {}),
                    reflectionIntensity: sky.ibl.reflectionIntensity,
                    diffuseIntensity: sky.ibl.diffuseIntensity,
                    rotationDeg: sky.ibl.rotationDeg,
                  },
                }
              : {}),
            ...(sky.clouds
              ? {
                  clouds: {
                    enabled: sky.clouds.enabled,
                    quality:
                      sky.clouds.quality === TwinCloudQuality.Low
                        ? "low"
                        : sky.clouds.quality === TwinCloudQuality.High
                          ? "high"
                          : "medium",
                    primarySteps: sky.clouds.primarySteps,
                    lightSteps: sky.clouds.lightSteps,
                    cloudType: s(sky.clouds.cloudType, "cumulus"),
                    controlMode: s(sky.clouds.controlMode, "preset"),
                    useCloudMap: sky.clouds.useCloudMap,
                    density: sky.clouds.density,
                    coverage: sky.clouds.coverage,
                    repeat: sky.clouds.repeat,
                    erosionStrength: sky.clouds.erosionStrength,
                    erosionRepeat: sky.clouds.erosionRepeat,
                    altitudeM: sky.clouds.altitudeM,
                    thicknessM: sky.clouds.thicknessM,
                    color: s(sky.clouds.color, "#ffffff"),
                    scatterColor: s(sky.clouds.scatterColor, "#cbd5e1"),
                    cirrusRatio: sky.clouds.cirrusRatio,
                    cirrusType: s(sky.clouds.cirrusType, "default"),
                    cirrusDensity: sky.clouds.cirrusDensity,
                    independentWind: sky.clouds.independentWind,
                    windSpeedKmh: sky.clouds.windSpeedKmh,
                    windDirDeg: sky.clouds.windDirDeg,
                    castShadows: sky.clouds.castShadows,
                    ...(optS(sky.clouds.densityMapUrl) ? { densityMapUrl: optS(sky.clouds.densityMapUrl) } : {}),
                  },
                }
              : {}),
            ...(sky.fog
              ? {
                  fog: {
                    enabled: sky.fog.enabled,
                    density: sky.fog.density,
                    heightFalloff: sky.fog.heightFalloff,
                    heightOffset: sky.fog.heightOffset,
                    maxOpacity: sky.fog.maxOpacity,
                    startDistance: sky.fog.startDistance,
                    endDistance: sky.fog.endDistance,
                    maxViewAltitudeM: sky.fog.maxViewAltitudeM,
                    color: s(sky.fog.color, "#94a3b8"),
                    affectByAtmosphere: sky.fog.affectByAtmosphere,
                    affectBySun: sky.fog.affectBySun,
                    sunScatterExponent: sky.fog.sunScatterExponent,
                    sunScatterStart: sky.fog.sunScatterStart,
                    secondaryDensity: sky.fog.secondaryDensity,
                    secondaryFalloff: sky.fog.secondaryFalloff,
                    secondaryOffset: sky.fog.secondaryOffset,
                    volumetricEnabled: sky.fog.volumetricEnabled,
                    volumetricExtinctionRange: sky.fog.volumetricExtinctionRange,
                    volumetricColor: s(sky.fog.volumetricColor, "#cbd5e1"),
                  },
                }
              : {}),
            ...(sky.atmosphere
              ? {
                  atmosphere: {
                    groundColor: s(sky.atmosphere.groundColor, "#0f172a"),
                    aerialPerspective: sky.atmosphere.aerialPerspective,
                    multiScattering: sky.atmosphere.multiScattering,
                    rayleighExponent: sky.atmosphere.rayleighExponent,
                    rayleighScale: sky.atmosphere.rayleighScale,
                    mieExponent: sky.atmosphere.mieExponent,
                    mieScale: sky.atmosphere.mieScale,
                    anisotropy: sky.atmosphere.anisotropy,
                    mieAbsorptionScale: sky.atmosphere.mieAbsorptionScale,
                  },
                }
              : {}),
            ...(sky.weather
              ? {
                  weather: {
                    windSpeed: sky.weather.windSpeed,
                    windDirDeg: sky.weather.windDirDeg,
                    weatherType:
                      sky.weather.weatherType === TwinWeatherKind.Rain
                        ? "rain"
                        : sky.weather.weatherType === TwinWeatherKind.Snow
                          ? "snow"
                          : "none",
                    rainIntensity: sky.weather.rainIntensity,
                    puddleIntensity: sky.weather.puddleIntensity,
                    lightningFrequency: sky.weather.lightningFrequency,
                    snowIntensity: sky.weather.snowIntensity,
                    snowAccumulation: sky.weather.snowAccumulation,
                  },
                }
              : {}),
            ...(sky.birds
              ? {
                  birds: {
                    enabled: sky.birds.enabled,
                    position: fromVec3(sky.birds.position, [0, 20, 0]),
                    range: sky.birds.range,
                    count: sky.birds.count,
                    ...(sky.birds.positionRange ? { positionRange: fromVec3(sky.birds.positionRange, [500, 50, 500]) } : {}),
                  },
                }
              : {}),
            ...(sky.skyTexturesCluster.length > 0
              ? {
                  skyTexturesCluster:
                    sky.skyTexturesCluster.length === 6 &&
                    sky.skyTexturesCluster.some((u) => s(u).length > 0)
                      ? sky.skyTexturesCluster.map((u) => s(u))
                      : sky.skyTexturesCluster.map((u) => s(u)).filter(Boolean),
                }
              : {}),
            ...(sky.nightSky
              ? {
                  nightSky: {
                    starry: sky.nightSky.starry,
                    lunarPhase: sky.nightSky.lunarPhase,
                    moonScale: sky.nightSky.moonScale,
                  },
                }
              : {}),
            allowPick: sky.allowPick,
            pickDistance: sky.pickDistance,
          },
        }
      : {}),
    cameras,
    materials,
    nodes,
    ...(doc.cuboids.length ? { cuboids: doc.cuboids.map((cuboid) => ({
      id: optS(cuboid.id),
      name: optS(cuboid.name),
      category: optS(cuboid.category),
      presetId: optS(cuboid.presetId),
      center: fromVec3(cuboid.center),
      size: fromVec3(cuboid.size, [1, 1, 1]),
      color: cuboid.color ? [cuboid.color.r, cuboid.color.g, cuboid.color.b] : [0, 0.54, 1],
      ...(cuboid.hasRotation ? { rotation: cuboid.rotation } : {}),
      ...(cuboid.hasOpacity ? { opacity: cuboid.opacity } : {}),
    })) } : {}),
    interactions,
    dataBindings,
    extensions,
  }
}

function rgbaToHex(c: Rgba): string {
  const hex2 = (n: number) => Math.max(0, Math.min(255, Math.round(n))).toString(16).padStart(2, "0")
  const base = `#${hex2(c.r())}${hex2(c.g())}${hex2(c.b())}`
  const a = Math.max(0, Math.min(255, Math.round(c.a())))
  return a === 255 ? base : `${base}${hex2(a)}`
}

function unmapDisplayMode(mode: DisplayMode): BoardDisplayMode {
  switch (mode) {
    case DisplayMode.Cover:
      return "cover"
    case DisplayMode.Responsive:
      return "responsive"
    case DisplayMode.Original:
      return "original"
    case DisplayMode.Stretch:
      return "stretch"
    default:
      return "contain"
  }
}

function unmapLayoutMode(mode: LayoutMode): BoardLayoutMode {
  return mode === LayoutMode.Fluid ? "fluid" : "static"
}

function unmapBgFillMode(mode: BackgroundFillMode): BoardBackgroundFillMode {
  if (mode === BackgroundFillMode.Stretch) return "stretch"
  if (mode === BackgroundFillMode.None) return "none"
  return "tile"
}

function unmapCarouselAnimation(anim: CarouselAnimation): BoardCarouselAnimation {
  switch (anim) {
    case CarouselAnimation.Fade:
      return "fade"
    case CarouselAnimation.SlideX:
      return "slide-x"
    case CarouselAnimation.SlideY:
      return "slide-y"
    default:
      return "none"
  }
}

function unmapTextAlign(align: TextAlign): WidgetTextAlign {
  if (align === TextAlign.Left) return "left"
  if (align === TextAlign.Right) return "right"
  return "center"
}

function unmapWidgetBorderStyle(style: WidgetBorderStyle): NonNullable<Cuboid["borderStyle"]> {
  switch (style) {
    case WidgetBorderStyle.Dashed:
      return "dashed"
    case WidgetBorderStyle.Dotted:
      return "dotted"
    case WidgetBorderStyle.None:
      return "none"
    default:
      return "solid"
  }
}

function decodeWidgetStyleFields(st: FbsWidgetStyle | null): Partial<Cuboid> {
  if (!st) return {}
  const borderCol = st.borderColor()
  const panelBgCol = st.panelBackground()
  const panelBgGrad = st.panelBackgroundGradientCss()
  const borderStyle = unmapWidgetBorderStyle(st.borderStyle())
  const panelBgMedia = st.panelBackgroundMediaKey()
  const panelBgFillMode = unmapBgFillMode(st.panelBackgroundFillMode())
  const rotation = st.rotationDeg()
  const rotateX = st.rotateXDeg()
  const rotateY = st.rotateYDeg()
  const opacity = st.opacity()
  const borderRadius = st.borderRadius()
  const borderWidth = st.borderWidth()
  const fontSize = st.fontSize()
  const panelBackgroundBlur = st.panelBackgroundBlurPx()
  const ninePatchEnabled = st.panelBackgroundNinePatchEnabled()
  return {
    ...(rotation !== 0 ? { rotation } : {}),
    ...(rotateX !== 0 ? { rotateX } : {}),
    ...(rotateY !== 0 ? { rotateY } : {}),
    ...(opacity !== 1 ? { opacity } : {}),
    ...(borderRadius !== 0 ? { borderRadius } : {}),
    ...(borderWidth !== 0 ? { borderWidth } : {}),
    ...(borderCol ? { borderColor: rgbaToHex(borderCol) } : {}),
    ...(panelBgGrad
      ? { panelBackground: panelBgGrad }
      : panelBgCol
        ? { panelBackground: rgbaToHex(panelBgCol) }
        : {}),
    ...(fontSize !== 14 ? { fontSize } : {}),
    ...(borderStyle !== "solid" ? { borderStyle } : {}),
    ...(panelBgMedia ? { panelBackgroundImage: panelBgMedia } : {}),
    ...(panelBgMedia || panelBgFillMode !== "tile"
      ? { panelBackgroundFillMode: panelBgFillMode }
      : {}),
    ...(panelBackgroundBlur !== 0 ? { panelBackgroundBlur } : {}),
    ...(ninePatchEnabled
      ? {
          panelBackgroundNinePatch: true,
          panelBackgroundNinePatchInsets: [
            st.panelBackgroundNinePatchTop(),
            st.panelBackgroundNinePatchRight(),
            st.panelBackgroundNinePatchBottom(),
            st.panelBackgroundNinePatchLeft(),
          ],
        }
      : {}),
  }
}

function decodeWidgetConfigFields(wc: FbsWidgetConfig | null): WidgetConfig | undefined {
  if (!wc) return undefined
  const title = wc.title()
  const subtitle = wc.subtitle()
  const value = wc.value()
  const unit = wc.unit()
  const trend = wc.trend()
  const content = wc.content()
  const buttonText = wc.buttonText()
  const timeFormat = wc.timeFormat()

  const options: string[] = []
  for (let i = 0; i < wc.optionsLength(); i += 1) {
    const item = wc.options(i)
    if (item !== null) options.push(item)
  }

  const textColumns: string[] = []
  for (let i = 0; i < wc.textColumnsLength(); i += 1) {
    const col = wc.textColumns(i)
    if (col !== null) textColumns.push(col)
  }

  const textRows: string[][] = []
  for (let i = 0; i < wc.textRowsLength(); i += 1) {
    const row = wc.textRows(i)
    if (!row) continue
    const cells: string[] = []
    for (let j = 0; j < row.cellsLength(); j += 1) {
      cells.push(row.cells(j) ?? "")
    }
    textRows.push(cells)
  }

  const textWords: { label: string; weight: number }[] = []
  for (let i = 0; i < wc.textWordsLength(); i += 1) {
    const word = wc.textWords(i)
    if (!word) continue
    textWords.push({ label: word.label() ?? "", weight: word.weight() })
  }

  const textAlign = unmapTextAlign(wc.textAlign())
  const activeOption = wc.activeOption()
  const checked = wc.checked()
  const animate = wc.animate()
  const textShowValue = wc.textShowValue()
  const mouseThrough = wc.mouseThrough()
  const shouldLoad = wc.shouldLoad()
  const coverDataUrl = wc.coverMediaKey() || undefined
  const selHighlightRgba = wc.selectionHighlightColor()
  const selectionHighlightColor = selHighlightRgba
    ? `#${[selHighlightRgba.r(), selHighlightRgba.g(), selHighlightRgba.b()]
        .map((n) => n.toString(16).padStart(2, "0"))
        .join("")}${selHighlightRgba.a() < 255 ? selHighlightRgba.a().toString(16).padStart(2, "0") : ""}`
    : undefined

  const hasAnyStringOrVector = Boolean(
    title ||
    subtitle ||
    value ||
    unit ||
    trend ||
    content ||
    buttonText ||
    timeFormat ||
    coverDataUrl ||
    selectionHighlightColor ||
    options.length > 0 ||
    textColumns.length > 0 ||
    textRows.length > 0 ||
    textWords.length > 0,
  )
  const hasNonDefaultScalar =
    textAlign !== "center" ||
    activeOption !== 0 ||
    !checked ||
    !animate ||
    textShowValue ||
    mouseThrough ||
    !shouldLoad

  if (!hasAnyStringOrVector && !hasNonDefaultScalar) {
    return undefined
  }

  return {
    ...(title ? { title } : {}),
    ...(subtitle ? { subtitle } : {}),
    ...(value ? { value } : {}),
    ...(unit ? { unit } : {}),
    ...(trend ? { trend } : {}),
    ...(content ? { content } : {}),
    textAlign,
    ...(options.length > 0 ? { options } : {}),
    ...(activeOption !== 0 || options.length > 0 ? { activeOption } : {}),
    ...(options.length > 0 || buttonText || !checked ? { checked } : {}),
    ...(buttonText ? { buttonText } : {}),
    ...(timeFormat ? { timeFormat } : {}),
    ...(!animate ? { animate: false } : {}),
    ...(textColumns.length > 0 ? { textColumns } : {}),
    ...(textRows.length > 0 ? { textRows } : {}),
    ...(textWords.length > 0 ? { textWords } : {}),
    ...(textShowValue ? { textShowValue: true } : {}),
    ...(mouseThrough ? { mouseThrough: true } : {}),
    ...(!shouldLoad ? { shouldLoad: false } : {}),
    ...(coverDataUrl ? { coverDataUrl } : {}),
    ...(selectionHighlightColor ? { selectionHighlightColor } : {}),
  }
}

function unmapCategory(cat: WidgetCategory): ComponentCategoryId | undefined {
  switch (cat) {
    case WidgetCategory.Chart:
      return "chart"
    case WidgetCategory.Text:
      return "text"
    case WidgetCategory.Media:
      return "media"
    case WidgetCategory.Control:
      return "control"
    case WidgetCategory.Map:
      return "map"
    case WidgetCategory.ThreeD:
      return "3d"
    case WidgetCategory.Topology:
      return "topology"
    case WidgetCategory.Suite:
      return "suite"
    case WidgetCategory.Shape:
      // `WidgetCategory.Shape` is the schema default for untyped shape layers and
      // intentionally maps to `undefined` on `Cuboid.category` (`ComponentCategoryId` excludes `"shape"`).
      return undefined
    default:
      return undefined
  }
}

function decodeCanvasBoardToSceneFields(board: CanvasBoard): Scene {
  const cam = board.camera()
  const pos = cam?.position()
  const tgt = cam?.target()

  const rawSettings = board.settings()
  let decodedSettings: BoardSettings | undefined
  let decodedBackground: string | null | undefined
  if (rawSettings) {
    const fillCol = rawSettings.fillColor()
    const bgCol = rawSettings.backgroundColor()
    const bgMedia = rawSettings.backgroundMediaKey()
    const bgGradientCss = rawSettings.backgroundGradientCss()?.trim() || ""
    const bgNinePatchEnabled = rawSettings.backgroundNinePatchEnabled()
    decodedBackground = bgGradientCss || (bgCol ? rgbaToHex(bgCol) : null)
    decodedSettings = {
      ...DEFAULT_BOARD_SETTINGS,
      widthPx: rawSettings.widthPx(),
      heightPx: rawSettings.heightPx(),
      displayMode: unmapDisplayMode(rawSettings.displayMode()),
      layoutMode: unmapLayoutMode(rawSettings.layoutMode()),
      fillColor: fillCol ? rgbaToHex(fillCol) : DEFAULT_BOARD_SETTINGS.fillColor,
      backgroundEnabled: rawSettings.backgroundEnabled(),
      backgroundMediaUrl: bgMedia && bgMedia.length > 0 ? bgMedia : DEFAULT_BOARD_SETTINGS.backgroundMediaUrl,
      backgroundFillMode: unmapBgFillMode(rawSettings.backgroundFillMode()),
      backgroundBlurPx: rawSettings.backgroundBlurPx(),
      ...(bgNinePatchEnabled
        ? {
            backgroundNinePatchEnabled: true,
            backgroundNinePatch: [
              rawSettings.backgroundNinePatchTop(),
              rawSettings.backgroundNinePatchRight(),
              rawSettings.backgroundNinePatchBottom(),
              rawSettings.backgroundNinePatchLeft(),
            ] as [number, number, number, number],
          }
        : {}),
      carouselEnabled: rawSettings.carouselEnabled(),
      carouselAnimation: unmapCarouselAnimation(rawSettings.carouselAnimation()),
      carouselDurationSec: rawSettings.carouselDurationSec(),
      carouselIntervalSec: rawSettings.carouselIntervalSec(),
    }
  }

  const cuboids: Cuboid[] = []
  for (let i = 0; i < board.layersLength(); i += 1) {
    const layer = board.layers(i)
    if (!layer) continue
    const c = layer.center()
    const sz = layer.size()
    const col = layer.color()
    const nested = layer.twinScene()
    const rawExt = layer.nodeExt()
    const decodedExt = rawExt ? unpackTwinNodeExt(rawExt) : undefined
    const mappedCat = unmapCategory(layer.category())
    const parentId = layer.parentId()
    const styleFields = decodeWidgetStyleFields(layer.style())
    const widgetConfig = decodeWidgetConfigFields(layer.widgetConfig())
    cuboids.push({
      id: layer.id() ?? `layer-${i}`,
      name: layer.name() ?? undefined,
      groupId: layer.groupId() ?? null,
      ...(parentId ? { parentId } : {}),
      center: [c?.x() ?? 0, c?.y() ?? 0, c?.z() ?? 0] as Vector,
      size: [sz?.x() ?? 1, sz?.y() ?? 1, sz?.z() ?? 1] as Vector,
      color: [col?.r() ?? 1, col?.g() ?? 1, col?.b() ?? 1] as Vector,
      hidden: layer.hidden(),
      locked: layer.locked(),
      ...(mappedCat ? { category: mappedCat } : {}),
      presetId: layer.presetId() ?? undefined,
      ...styleFields,
      ...(widgetConfig ? { widgetConfig } : {}),
      ...(nested ? { twinScene: decodeCanvasBoardToSceneFields(nested) } : {}),
      ...(decodedExt?.nodeKind ? { nodeKind: decodedExt.nodeKind } : {}),
      ...(decodedExt?.materialId ? { materialId: decodedExt.materialId } : {}),
      ...(decodedExt?.nodeExt && Object.keys(decodedExt.nodeExt).length > 0
        ? { nodeExt: decodedExt.nodeExt }
        : {}),
    })
  }

  const rawTwin = board.twinScene()
  const twin = rawTwin ? unpackTwinSceneDocument(rawTwin) : undefined
  const { cuboids: legacyCuboids, ...twinRest } = twin ?? {}
  return upgradeTwinScene({
    view: board.view() === SceneView.Scene ? "scene" : "board",
    camera: pos && tgt ? { position: [pos.x(), pos.y(), pos.z()], target: [tgt.x(), tgt.y(), tgt.z()] } : null,
    ...twinRest,
    ...(decodedBackground !== undefined ? { background: decodedBackground } : {}),
    ...(decodedSettings ? { settings: decodedSettings } : {}),
    cuboids,
  }, legacyCuboids)
}

/** Decode a `DTCD` `CanvasDocumentSnapshot` binary back into `{ id, name, scene }`. */
export function decodeCanvasDocumentToBoard(
  bytes: Uint8Array,
): { id: string; name: string; scene: Scene } | null {
  if (!(bytes instanceof Uint8Array) || bytes.length < 8) return null
  const bb = new ByteBuffer(bytes)
  if (!CanvasDocumentSnapshot.bufferHasIdentifier(bb)) return null
  const snap = CanvasDocumentSnapshot.getRootAsCanvasDocumentSnapshot(bb)
  const activeBoard = snap.activeBoard()
  if (!activeBoard) return null
  const scene = decodeCanvasBoardToSceneFields(activeBoard)
  const fore = snap.foreboard()
  const back = snap.backboard()
  if (fore) scene.foreboard = decodeCanvasBoardToSceneFields(fore)
  if (back) scene.backboard = decodeCanvasBoardToSceneFields(back)
  return {
    id: activeBoard.id() ?? "board-1",
    name: activeBoard.name() ?? "主看板",
    scene,
  }
}
