import { TelemetryWarningCode } from "@/lib/generated/canvas-event/telemetry-warning-code"
import type { RuntimeCapabilityReport } from "@/lib/gpuCapabilities"
import type { EngineTelemetry } from "@/lib/twinRenderer"
import { convertDuplicateModelsToInstancedMesh } from "@/lib/twinSpatialMeasurement"
import type {
  TwinSceneDocument,
  TwinSceneDocumentFields,
  TwinSceneNode,
} from "@/lib/twinSceneTypes"

export const TELEMETRY_THRESHOLDS = {
  minFps: 30,
  maxDrawCalls: 1000,
  maxVertices: 1_000_000,
  maxTexturePx: 1024,
  maxOriginDistanceM: 1000,
} as const

export type ActivePipelineKind = "deferredPrepass" | "forward"

export type TelemetryWarningItem = {
  code: TelemetryWarningCode
  severity: "warn" | "info"
  message: string
}

export type TelemetryEvaluation = {
  warnings: TelemetryWarningItem[]
  pipeline: ActivePipelineKind
  highCostFxCount: number
  light3dActive: boolean
}

export interface WhaleTwinPerfBottleneckItem {
  id: string
  category: "cpu" | "gpu" | "gis" | "shadow"
  title: string
  recommendation: string
}

export interface WhaleTwinOneClickPerfResult<T extends TwinSceneDocument> {
  scene: T
  appliedActions: string[]
  collapsedInstances: number
}

export function countHighCostFx(scene?: TwinSceneDocumentFields | null): number {
  const settings = scene?.sceneSettings
  const sky = scene?.sky
  let count = 0
  const pp = settings?.postProcess
  if (pp?.ssr?.enabled) count += 1
  if (pp?.ao?.enabled || (pp?.ao?.mode && pp.ao.mode !== "off")) count += 1
  if (pp?.dof?.enabled) count += 1
  if (pp?.bloom?.enabled) count += 1
  if (pp?.motionBlur?.enabled) count += 1
  if (pp?.heatDistortion?.enabled) count += 1
  if (sky?.clouds?.enabled) count += 1
  if (sky?.fog?.volumetricEnabled) count += 1
  if (sky?.sun?.godRays?.enabled || sky?.sun?.contactShadows?.enabled) count += 1
  return count
}

export function detectActivePipeline(
  scene?: TwinSceneDocumentFields | null,
  telemetry?: EngineTelemetry | null,
): ActivePipelineKind {
  if (telemetry?.prepassActive === false) return "forward"
  if (telemetry?.prepassActive === true) return "deferredPrepass"
  if (scene?.sceneSettings?.quality?.disablePrepass) return "forward"
  return "deferredPrepass"
}

export function evaluateTelemetryThresholds(
  telemetry: EngineTelemetry | null | undefined,
  capabilities?: RuntimeCapabilityReport | null,
  scene?: TwinSceneDocumentFields | null,
  light3dActiveOverride?: boolean,
): TelemetryEvaluation {
  const pipeline = detectActivePipeline(scene, telemetry)
  const highCostFxCount = telemetry?.highCostFxCount ?? countHighCostFx(scene)
  const light3dActive = Boolean(light3dActiveOverride || telemetry?.light3dActive)
  const warnings: TelemetryWarningItem[] = []
  const seenCodes = new Set<TelemetryWarningCode>()

  const pushWarning = (code: TelemetryWarningCode, severity: "warn" | "info", message: string) => {
    if (seenCodes.has(code)) return
    seenCodes.add(code)
    warnings.push({ code, severity, message })
  }

  if (telemetry) {
    if ((telemetry.drawCalls ?? 0) > TELEMETRY_THRESHOLDS.maxDrawCalls) {
      pushWarning(
        TelemetryWarningCode.DrawCallsExceeded,
        "warn",
        `DrawCall 数量过高（${telemetry.drawCalls} > ${TELEMETRY_THRESHOLDS.maxDrawCalls}）`,
      )
    }
    if ((telemetry.vertices ?? 0) > TELEMETRY_THRESHOLDS.maxVertices) {
      pushWarning(
        TelemetryWarningCode.VerticesExceeded,
        "warn",
        `顶点数量过高（${telemetry.vertices} > ${TELEMETRY_THRESHOLDS.maxVertices}）`,
      )
    }
    if ((telemetry.maxTexturePx ?? 0) > TELEMETRY_THRESHOLDS.maxTexturePx) {
      pushWarning(
        TelemetryWarningCode.TextureSizeExceeded,
        "warn",
        `存在超限贴图（${telemetry.maxTexturePx}px > ${TELEMETRY_THRESHOLDS.maxTexturePx}px）`,
      )
    }
    const hasAuthoritativeWarnings = Array.isArray(telemetry.warningCodes)
    const isLowFps = hasAuthoritativeWarnings
      ? telemetry.warningCodes!.includes(TelemetryWarningCode.LowFps)
      : telemetry.fps > 0 && telemetry.fps < TELEMETRY_THRESHOLDS.minFps
    if (isLowFps) {
      pushWarning(
        TelemetryWarningCode.LowFps,
        "warn",
        `帧率偏低（${telemetry.fps.toFixed(1)} FPS < ${TELEMETRY_THRESHOLDS.minFps} FPS）`,
      )
    }
    if ((telemetry.originDistanceM ?? 0) > TELEMETRY_THRESHOLDS.maxOriginDistanceM) {
      pushWarning(
        TelemetryWarningCode.OriginDistanceExceeded,
        "warn",
        `距 ENU 站心原点过远（${(telemetry.originDistanceM ?? 0).toFixed(1)}m > ${TELEMETRY_THRESHOLDS.maxOriginDistanceM}m）`,
      )
    }
    if (telemetry.mercatorClamped) {
      pushWarning(
        TelemetryWarningCode.MercatorClamped,
        "info",
        "Web Mercator 纬度超出 ±85°，已自动钳位",
      )
    }
  }

  if (pipeline === "forward") {
    pushWarning(
      TelemetryWarningCode.PrepassDisabled,
      "info",
      "PrePass 已禁用（当前运行 Forward 管线）",
    )
  }
  if (light3dActive) {
    pushWarning(
      TelemetryWarningCode.Light3dActive,
      "info",
      "轻 3D（Light-3D）模式已启用",
    )
  }
  if (
    capabilities?.isSoftwareRasterizer ||
    telemetry?.warningCodes?.includes(TelemetryWarningCode.SoftwareRasterizer)
  ) {
    pushWarning(
      TelemetryWarningCode.SoftwareRasterizer,
      "warn",
      "软件光栅化渲染运行中（性能受限）",
    )
  }

  return {
    warnings,
    pipeline,
    highCostFxCount,
    light3dActive,
  }
}

function countDuplicateStaticGltfNodes(nodes: readonly TwinSceneNode[]): number {
  const parentSet = new Set<string>()
  for (const n of nodes) {
    if (n.parentId) parentSet.add(n.parentId)
  }
  const counts = new Map<string, number>()
  for (const n of nodes) {
    if (n.kind !== "gltfModel" || n.visible === false || parentSet.has(n.id)) continue
    if (n.props?.isMap3d || n.props?.physicsEnabled || n.distanceCheck?.enabled) continue
    const rawUrl = n.props?.modelUrl ?? n.props?.gltfUrl ?? n.props?.url
    const url = typeof rawUrl === "string" ? rawUrl.trim() : ""
    if (!url) continue
    const key = `${n.parentId ?? "__root__"}||${url}||${n.materialId ?? ""}`
    counts.set(key, (counts.get(key) ?? 0) + 1)
  }
  let redundant = 0
  for (const c of counts.values()) {
    if (c >= 2) redundant += c - 1
  }
  return redundant
}

/**
 * Diagnoses actionable CPU / GPU / GIS / Shadow bottlenecks per official manual
 * `3D鲸孪生卡顿优化` (`olh4cs8s6305zf84` sections `0`, `1.1`, `1.2`, `1.3.1–1.3.6`).
 */
export function diagnoseWhaleTwinPerformanceBottlenecks(
  scene?: TwinSceneDocumentFields | null,
  telemetry?: EngineTelemetry | null,
): WhaleTwinPerfBottleneckItem[] {
  const items: WhaleTwinPerfBottleneckItem[] = []
  const nodes = scene?.nodes ?? []
  const sky = scene?.sky
  const pp = scene?.sceneSettings?.postProcess

  const dupCount = countDuplicateStaticGltfNodes(nodes)
  if (dupCount > 0 || (telemetry?.drawCalls ?? 0) > TELEMETRY_THRESHOLDS.maxDrawCalls) {
    items.push({
      id: "duplicate-gltf-instances",
      category: "cpu",
      title:
        dupCount > 0
          ? `检测到 ${dupCount} 个重复静态 GLTF 模型未合批`
          : "DrawCall 偏高，建议合并重复模型为网格实例",
      recommendation: "使用“网格模型实例”合批降低 CPU 提交与 DrawCall（手册 1.1.1）",
    })
  }

  const denseTiles = nodes.filter(
    (n) =>
      n.kind === "tiles3d" &&
      n.visible !== false &&
      (Number(n.props?.maximumScreenSpaceError ?? n.props?.imageRoughness ?? 16) < 16 ||
        n.props?.skipLevelOfDetail === false),
  )
  if (denseTiles.length > 0) {
    items.push({
      id: "tiles3d-dense-sse",
      category: "gis",
      title: `${denseTiles.length} 个倾斜摄影图层 SSE < 16 或未开启跳级加载`,
      recommendation: "将屏幕空间误差 SSE 调高至 24+ 并开启跳跃层级加载（手册 1.1.2）",
    })
  }

  if (sky?.clouds?.enabled) {
    items.push({
      id: "volumetric-clouds",
      category: "gpu",
      title: "动态天空已开启体积云光线步进",
      recommendation: "中低端显卡建议关闭体积云或降为低精度以释放片元算力（手册 1.3.1）",
    })
  }

  const sun = sky?.sun
  const groundCastingShadow = nodes.some(
    (n) =>
      n.visible !== false &&
      n.castShadows !== false &&
      Math.abs(n.position?.[1] ?? 0) <= 0.15 &&
      (n.name.includes("地面") ||
        n.name.toLowerCase().includes("ground") ||
        n.props?.primitive === "plane"),
  )
  if (
    (sun?.shadowsEnabled !== false &&
      ((sun?.cascades ?? 2) > 2 || (sun?.shadowResolution ?? 1024) > 1024)) ||
    groundCastingShadow
  ) {
    items.push({
      id: "shadow-cascade-cost",
      category: "shadow",
      title: groundCastingShadow
        ? "地面节点开启了产生阴影，增加阴影开销与摩尔纹风险"
        : "太阳阴影级联或分辨率偏高",
      recommendation: "建议阴影级联设为 2、分辨率 ≤ 1024，并关闭地面产生阴影（手册 1.3.2）",
    })
  }

  if (
    pp?.ssr?.enabled ||
    pp?.dof?.enabled ||
    pp?.motionBlur?.enabled ||
    pp?.ao?.enabled ||
    sky?.fog?.volumetricEnabled
  ) {
    items.push({
      id: "deferred-prepass-postfx",
      category: "gpu",
      title: "开启了 SSR / AO / 景深 / 运动模糊等重度后处理",
      recommendation: "关闭非必要重度后处理可退回 Forward 管线显著提速（手册 1.3.3–1.3.6）",
    })
  }

  return items
}

/**
 * Applies one-click ShanHaiBi `3D鲸孪生卡顿优化` (`olh4cs8s6305zf84`):
 * 1. Batches duplicate static `gltfModel` siblings into `instancedMesh` (`网格模型实例`).
 * 2. Tunes `tiles3d` `maximumScreenSpaceError` >= 24 and `skipLevelOfDetail = true`.
 * 3. Disables ground-plane `castShadows` to prevent E1 moiré and redundant shadow draws.
 * 4. Downscales heavy GPU visual FX (`体积云`, `SSR`, `景深`, `运动模糊`, `体积雾`, `接触阴影`) and switches to Forward pipeline.
 */
export function applyWhaleTwinOneClickPerfOptimization<T extends TwinSceneDocument>(
  scene: T,
): WhaleTwinOneClickPerfResult<T> {
  const appliedActions: string[] = []
  const batchRes = convertDuplicateModelsToInstancedMesh(scene)
  let nextScene: T = batchRes.scene
  if (batchRes.collapsedNodeCount > 0) {
    appliedActions.push(`合并 ${batchRes.collapsedNodeCount} 个重复模型为网格实例`)
  }

  let tunedTiles = 0
  let tunedGroundShadows = 0
  const nextNodes = (nextScene.nodes ?? []).map((node) => {
    if (node.kind === "tiles3d") {
      const curSse = Number(node.props?.maximumScreenSpaceError ?? node.props?.imageRoughness ?? 16)
      if (curSse < 24 || node.props?.skipLevelOfDetail === false) {
        tunedTiles += 1
        return {
          ...node,
          props: {
            ...node.props,
            maximumScreenSpaceError: Math.max(24, curSse || 24),
            imageRoughness: Math.max(24, curSse || 24),
            skipLevelOfDetail: true,
            skipLevels: true,
          },
        }
      }
    }
    const isGround =
      node.castShadows !== false &&
      Math.abs(node.position?.[1] ?? 0) <= 0.15 &&
      (node.name.includes("地面") ||
        node.name.toLowerCase().includes("ground") ||
        node.props?.primitive === "plane")
    if (isGround) {
      tunedGroundShadows += 1
      return {
        ...node,
        castShadows: false,
      }
    }
    return node
  })
  if (tunedTiles > 0) {
    appliedActions.push(`优化 ${tunedTiles} 个 3D Tiles 图层 SSE≥24 与跳级加载`)
  }
  if (tunedGroundShadows > 0) {
    appliedActions.push(`关闭 ${tunedGroundShadows} 个地面节点的冗余投射阴影`)
  }

  const prevSky = nextScene.sky
  const nextSky = prevSky
    ? {
        ...prevSky,
        ...(prevSky.clouds?.enabled
          ? { clouds: { ...prevSky.clouds, enabled: false } }
          : {}),
        ...(prevSky.fog?.volumetricEnabled
          ? { fog: { ...prevSky.fog, volumetricEnabled: false } }
          : {}),
        ...(prevSky.sun
          ? {
              sun: {
                ...prevSky.sun,
                cascades: Math.min(prevSky.sun.cascades ?? 2, 2),
                shadowResolution: Math.min(prevSky.sun.shadowResolution ?? 1024, 1024),
                ...(prevSky.sun.contactShadows?.enabled
                  ? { contactShadows: { ...prevSky.sun.contactShadows, enabled: false } }
                  : {}),
                ...(prevSky.sun.godRays?.enabled
                  ? { godRays: { ...prevSky.sun.godRays, enabled: false } }
                  : {}),
              },
            }
          : {}),
      }
    : undefined
  if (prevSky?.clouds?.enabled) {
    appliedActions.push("关闭高开销体积云光线步进")
  }

  const prevSettings = nextScene.sceneSettings
  const prevPp = prevSettings?.postProcess
  const hadHeavyPp = Boolean(
    prevPp?.ssr?.enabled ||
      prevPp?.dof?.enabled ||
      prevPp?.motionBlur?.enabled ||
      prevPp?.ao?.enabled ||
      prevPp?.heatDistortion?.enabled,
  )
  const nextSettings = prevSettings
    ? {
        ...prevSettings,
        quality: {
          ...prevSettings.quality,
          disablePrepass: true,
        },
        postProcess: prevPp
          ? {
              ...prevPp,
              ...(prevPp.ssr ? { ssr: { ...prevPp.ssr, enabled: false } } : {}),
              ...(prevPp.dof ? { dof: { ...prevPp.dof, enabled: false } } : {}),
              ...(prevPp.motionBlur
                ? { motionBlur: { ...prevPp.motionBlur, enabled: false } }
                : {}),
              ...(prevPp.ao ? { ao: { ...prevPp.ao, enabled: false, mode: "off" as const } } : {}),
              ...(prevPp.heatDistortion
                ? { heatDistortion: { ...prevPp.heatDistortion, enabled: false } }
                : {}),
            }
          : undefined,
      }
    : {
        quality: { disablePrepass: true },
      }
  if (hadHeavyPp || !prevSettings?.quality?.disablePrepass) {
    appliedActions.push("降载重度后处理并切换至轻量 Forward 渲染管线")
  }

  nextScene = {
    ...nextScene,
    nodes: nextNodes,
    ...(nextSky ? { sky: nextSky } : {}),
    sceneSettings: nextSettings,
  }

  return {
    scene: nextScene,
    appliedActions,
    collapsedInstances: batchRes.collapsedNodeCount,
  }
}
