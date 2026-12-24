import type { TwinCameraDef, TwinLight3dSettings, TwinVector3 } from "@/lib/twinSceneTypes"

export type GpuTier = "discrete-high" | "integrated-mid" | "low" | "software" | "unavailable"
export type PlatformKind = "windows" | "macos" | "linux" | "android" | "ios" | "harmonyos" | "unknown"
export type BrowserSupportStatus = "supported" | "unverified"

export type CapabilityWarningCode =
  | "no-3d-api"
  | "software-rasterizer"
  | "unverified-browser"
  | "below-min-hardware"
  | "below-recommended-large-scene"
  | "unsupported-mobile-editor-control"

export type CapabilityWarning = {
  code: CapabilityWarningCode
  severity: "blocking" | "warning"
  title: string
  message: string
}

export type PlatformProfile = {
  osKind: PlatformKind
  browserStatus: BrowserSupportStatus
  isMobileBrowser: boolean
  isCompanionApp: boolean
  unsupportedMobileEditorControl: boolean
}

export type RuntimeCapabilityReport = {
  webgpuAvailable: boolean
  webgl2Available: boolean
  canRender3d: boolean
  hardwareAccelerated: boolean
  isSoftwareRasterizer: boolean
  rendererName: string
  vendorName: string
  cpuCores: number
  deviceMemoryGb: number | null
  gpuScore: number
  gpuTier: GpuTier
  platform: PlatformProfile
  warnings: CapabilityWarning[]
}

export type Light3dPolicyDecision = {
  active: boolean
  promptRequired: boolean
  reason: "off" | "on" | "mobileOnly" | "promptBeforeLoad" | "autoByPerformance"
}

export type WebGpuDeviceLike = {
  destroy?: () => void
}

export type WebGpuAdapterLike = {
  isFallbackAdapter?: boolean
  info?: { vendor?: string; architecture?: string; device?: string; description?: string }
  requestDevice?: () => Promise<WebGpuDeviceLike | null>
}

export type CapabilityProbeEnv = {
  userAgent?: string
  maxTouchPoints?: number
  search?: string
  companionAppFlag?: boolean
  hardwareConcurrency?: number
  deviceMemory?: number
  webgpuAdapter?: WebGpuAdapterLike | null
  hasWebGpuApi?: boolean
  requestAdapterTimeoutMs?: number
  webgl2Info?: {
    available: boolean
    hardwareAccelerated?: boolean
    renderer?: string
    vendor?: string
  }
}

const SOFTWARE_RASTERIZER_RE =
  /swiftshader|llvmpipe|softpipe|mesa\s*offscreen|microsoft\s*basic\s*render|angle.*swiftshader/i

const SUPPORTED_BROWSER_RE = /Chrome\/|Edg\/|360SE|360EE|QIHU\s*360/i
const COMPANION_APP_UA_RE = /ShanHaiBiApp|DigitalTwinViewer|RemoteControlApp/i
const HARMONY_RE = /HarmonyOS|OpenHarmony|HMSCore/i
const IOS_RE = /iPhone|iPad|iPod/i
const ANDROID_RE = /Android/i
const WINDOWS_RE = /Windows/i
const MACOS_RE = /Macintosh|Mac OS X/i
const LINUX_RE = /Linux|X11/i

const DISCRETE_GPU_RE =
  /nvidia|geforce|rtx|gtx|quadro|radeon\s*(rx|pro|vega)|rx\s*\d{3,4}|apple\s*m\d|arc\s*a\d/i
const INTEGRATED_GPU_RE = /intel.*(iris|uhd|hd\s*graphics)|amd\s*radeon\s*graphics|adreno|mali|apple\s*gpu/i

export function detectSoftwareRasterizer(renderer: string, vendor = ""): boolean {
  return SOFTWARE_RASTERIZER_RE.test(renderer) || SOFTWARE_RASTERIZER_RE.test(vendor)
}

export function detectPlatformProfile(env?: CapabilityProbeEnv): PlatformProfile {
  const nav =
    typeof navigator !== "undefined"
      ? (navigator as Navigator & { maxTouchPoints?: number; deviceMemory?: number })
      : undefined
  const win =
    typeof window !== "undefined"
      ? (window as Window & { __DT_COMPANION_APP__?: boolean })
      : undefined
  const ua = env?.userAgent ?? nav?.userAgent ?? ""
  const maxTouchPoints = env?.maxTouchPoints ?? nav?.maxTouchPoints ?? 0
  const search = env?.search ?? (typeof location !== "undefined" ? location.search : "")
  const companionQuery = /[?&](companionApp|companion_app|remoteApp)=1\b/i.test(search)
  const isCompanionApp = Boolean(
    env?.companionAppFlag || win?.__DT_COMPANION_APP__ || companionQuery || COMPANION_APP_UA_RE.test(ua),
  )

  let osKind: PlatformKind = "unknown"
  if (HARMONY_RE.test(ua)) {
    osKind = "harmonyos"
  } else if (IOS_RE.test(ua) || (MACOS_RE.test(ua) && maxTouchPoints > 1)) {
    osKind = "ios"
  } else if (ANDROID_RE.test(ua)) {
    osKind = "android"
  } else if (WINDOWS_RE.test(ua)) {
    osKind = "windows"
  } else if (MACOS_RE.test(ua)) {
    osKind = "macos"
  } else if (LINUX_RE.test(ua)) {
    osKind = "linux"
  }

  const isMobileUa =
    osKind === "android" || osKind === "ios" || osKind === "harmonyos" || /Mobile|Android/i.test(ua)
  const isMobileBrowser = isMobileUa && !isCompanionApp
  const unsupportedMobileEditorControl = osKind === "harmonyos" || osKind === "ios"
  const browserStatus: BrowserSupportStatus =
    !ua || SUPPORTED_BROWSER_RE.test(ua) ? "supported" : "unverified"

  return {
    osKind,
    browserStatus,
    isMobileBrowser,
    isCompanionApp,
    unsupportedMobileEditorControl,
  }
}

function scoreGpu(
  canRender3d: boolean,
  isSoftwareRasterizer: boolean,
  rendererName: string,
  webgpuAvailable: boolean,
  cpuCores: number,
  deviceMemoryGb: number | null,
): { gpuScore: number; gpuTier: GpuTier } {
  if (!canRender3d) {
    return { gpuScore: 0, gpuTier: "unavailable" }
  }
  if (isSoftwareRasterizer) {
    return { gpuScore: 10, gpuTier: "software" }
  }
  if (DISCRETE_GPU_RE.test(rendererName)) {
    const bonus = (webgpuAvailable ? 5 : 0) + (cpuCores >= 8 ? 5 : 0)
    return { gpuScore: Math.min(95, 85 + bonus), gpuTier: "discrete-high" }
  }
  if (INTEGRATED_GPU_RE.test(rendererName)) {
    const score = 45 + (webgpuAvailable ? 10 : 0) + (deviceMemoryGb !== null && deviceMemoryGb >= 8 ? 10 : 0)
    return { gpuScore: Math.min(65, score), gpuTier: "integrated-mid" }
  }
  if (webgpuAvailable && cpuCores >= 4 && (deviceMemoryGb === null || deviceMemoryGb >= 4)) {
    return { gpuScore: 55, gpuTier: "integrated-mid" }
  }
  return { gpuScore: 35, gpuTier: "low" }
}

function probeBrowserWebGl2(): {
  available: boolean
  hardwareAccelerated: boolean
  renderer: string
  vendor: string
} {
  if (typeof document === "undefined") {
    return { available: false, hardwareAccelerated: false, renderer: "", vendor: "" }
  }
  try {
    const canvas = document.createElement("canvas")
    const gl = canvas.getContext("webgl2")
    if (!gl) {
      return { available: false, hardwareAccelerated: false, renderer: "", vendor: "" }
    }
    let renderer = String(gl.getParameter(gl.RENDERER) ?? "")
    let vendor = String(gl.getParameter(gl.VENDOR) ?? "")
    const debugInfo = gl.getExtension("WEBGL_debug_renderer_info")
    if (debugInfo) {
      const unmaskedRenderer = gl.getParameter(debugInfo.UNMASKED_RENDERER_WEBGL)
      const unmaskedVendor = gl.getParameter(debugInfo.UNMASKED_VENDOR_WEBGL)
      if (typeof unmaskedRenderer === "string" && unmaskedRenderer.trim()) {
        renderer = unmaskedRenderer
      }
      if (typeof unmaskedVendor === "string" && unmaskedVendor.trim()) {
        vendor = unmaskedVendor
      }
    }
    const perfGl = document
      .createElement("canvas")
      .getContext("webgl2", { failIfMajorPerformanceCaveat: true })
    const hardwareAccelerated = Boolean(perfGl) && !detectSoftwareRasterizer(renderer, vendor)
    return { available: true, hardwareAccelerated, renderer, vendor }
  } catch {
    return { available: false, hardwareAccelerated: false, renderer: "", vendor: "" }
  }
}

const DEFAULT_WEBGPU_ADAPTER_TIMEOUT_MS = 5000

let inFlightDefaultProbe: Promise<RuntimeCapabilityReport> | null = null

async function requestWebGpuAdapterWithTimeout(
  requestAdapter: () => Promise<CapabilityProbeEnv["webgpuAdapter"]>,
  timeoutMs = DEFAULT_WEBGPU_ADAPTER_TIMEOUT_MS,
): Promise<CapabilityProbeEnv["webgpuAdapter"]> {
  const boundedMs =
    Number.isFinite(timeoutMs) && timeoutMs > 0 ? timeoutMs : DEFAULT_WEBGPU_ADAPTER_TIMEOUT_MS
  let timer: ReturnType<typeof setTimeout> | undefined
  let timedOut = false
  try {
    const probe = (async (): Promise<CapabilityProbeEnv["webgpuAdapter"]> => {
      const adapter = await requestAdapter()
      if (!adapter || timedOut) return null
      if (typeof adapter.requestDevice !== "function") return null
      const device = await adapter.requestDevice()
      if (!device) return null
      try {
        device.destroy?.()
      } catch {
        // ignore device destroy errors
      }
      return timedOut ? null : adapter
    })().catch(() => null)
    return await Promise.race([
      probe,
      new Promise<null>((resolve) => {
        timer = setTimeout(() => {
          timedOut = true
          resolve(null)
        }, boundedMs)
      }),
    ])
  } finally {
    if (timer !== undefined) {
      clearTimeout(timer)
    }
  }
}

export async function probeRuntimeCapabilities(
  env?: CapabilityProbeEnv,
): Promise<RuntimeCapabilityReport> {
  if (env === undefined) {
    if (inFlightDefaultProbe) return inFlightDefaultProbe
    const pending = probeRuntimeCapabilitiesImpl(undefined).finally(() => {
      if (inFlightDefaultProbe === pending) {
        inFlightDefaultProbe = null
      }
    })
    inFlightDefaultProbe = pending
    return pending
  }
  return probeRuntimeCapabilitiesImpl(env)
}

async function probeRuntimeCapabilitiesImpl(
  env?: CapabilityProbeEnv,
): Promise<RuntimeCapabilityReport> {
  const nav =
    typeof navigator !== "undefined"
      ? (navigator as Navigator & {
          gpu?: { requestAdapter(): Promise<CapabilityProbeEnv["webgpuAdapter"]> }
          deviceMemory?: number
        })
      : undefined
  const platform = detectPlatformProfile(env)
  const cpuCores = env?.hardwareConcurrency ?? nav?.hardwareConcurrency ?? 0
  const deviceMemoryGb =
    env?.deviceMemory !== undefined
      ? env.deviceMemory
      : typeof nav?.deviceMemory === "number"
        ? nav.deviceMemory
        : null

  let webgpuAvailable = false
  let webgpuRenderer = ""
  let webgpuVendor = ""
  let webgpuFallback = false
  if (env && "webgpuAdapter" in env) {
    const adapter = env.webgpuAdapter
    webgpuAvailable = Boolean(adapter)
    webgpuFallback = Boolean(adapter?.isFallbackAdapter)
    webgpuRenderer = adapter?.info?.description ?? adapter?.info?.device ?? ""
    webgpuVendor = adapter?.info?.vendor ?? ""
  } else if (env?.hasWebGpuApi === false) {
    webgpuAvailable = false
  } else if (nav?.gpu?.requestAdapter) {
    try {
      const gpu = nav.gpu
      const adapter = await requestWebGpuAdapterWithTimeout(
        () => gpu.requestAdapter(),
        env?.requestAdapterTimeoutMs,
      )
      webgpuAvailable = Boolean(adapter)
      webgpuFallback = Boolean(adapter?.isFallbackAdapter)
      webgpuRenderer = adapter?.info?.description ?? adapter?.info?.device ?? ""
      webgpuVendor = adapter?.info?.vendor ?? ""
    } catch {
      webgpuAvailable = false
    }
  }

  const webgl2 = env?.webgl2Info ?? probeBrowserWebGl2()
  const webgl2Available = webgl2.available
  const canRender3d = webgpuAvailable || webgl2Available
  const webgl2Software =
    webgl2Available && detectSoftwareRasterizer(webgl2.renderer ?? "", webgl2.vendor ?? "")
  const webgpuSoftware =
    webgpuAvailable && (webgpuFallback || detectSoftwareRasterizer(webgpuRenderer, webgpuVendor))
  const isSoftwareRasterizer = canRender3d && (webgl2Software || webgpuSoftware)
  const rendererName =
    webgpuSoftware && !webgl2Software && webgpuRenderer
      ? webgpuRenderer
      : webgl2.renderer || webgpuRenderer
  const vendorName =
    webgpuSoftware && !webgl2Software && webgpuVendor
      ? webgpuVendor
      : webgl2.vendor || webgpuVendor
  const hardwareAccelerated =
    canRender3d && !isSoftwareRasterizer && (webgl2.hardwareAccelerated ?? webgpuAvailable)

  const { gpuScore, gpuTier } = scoreGpu(
    canRender3d,
    isSoftwareRasterizer,
    rendererName,
    webgpuAvailable,
    cpuCores,
    deviceMemoryGb,
  )

  const warnings: CapabilityWarning[] = []
  if (!canRender3d) {
    warnings.push({
      code: "no-3d-api",
      severity: "blocking",
      title: "3D 渲染不可用",
      message: "当前浏览器不支持 WebGPU 或 WebGL2，无法渲染 3D 场景。请开启硬件加速或使用最新版 Chrome / Edge。",
    })
  } else {
    if (isSoftwareRasterizer) {
      warnings.push({
        code: "software-rasterizer",
        severity: "warning",
        title: "检测到软件光栅化器",
        message: `当前图形后端为软件渲染（${rendererName || "Software Rasterizer"}），请在浏览器设置中开启 GPU 硬件加速以获得流畅 3D 帧率。`,
      })
    }
    if (platform.browserStatus === "unverified") {
      warnings.push({
        code: "unverified-browser",
        severity: "warning",
        title: "未认证浏览器提示",
        message: "推荐使用最新版 Chrome、Edge 或 360 极速浏览器访问 3D 场景以保证最佳兼容性。",
      })
    }
    if ((cpuCores > 0 && cpuCores < 2) || (deviceMemoryGb !== null && deviceMemoryGb < 4)) {
      warnings.push({
        code: "below-min-hardware",
        severity: "warning",
        title: "设备硬件低于最低配置建议",
        message: "3D 场景建议至少双核 CPU 与 4 GB 内存；当前设备资源受限，建议开启轻 3D 模式。",
      })
    } else if (gpuTier !== "discrete-high") {
      warnings.push({
        code: "below-recommended-large-scene",
        severity: "warning",
        title: "非独立显卡运行大型 3D 场景提示",
        message: "大型复杂 3D 孪生场景推荐使用独立显卡（GTX 1650 / RTX 系列或同级 GPU），当前可按需切换轻 3D 模式。",
      })
    }
  }

  if (platform.unsupportedMobileEditorControl) {
    warnings.push({
      code: "unsupported-mobile-editor-control",
      severity: "warning",
      title: "移动端编辑/遥控平台兼容提示",
      message: "当前系统（iOS / 鸿蒙）暂不支持桌面端完整 3D 编辑及部分远程遥控手势，仅建议用于预览查看。",
    })
  }

  return {
    webgpuAvailable,
    webgl2Available,
    canRender3d,
    hardwareAccelerated,
    isSoftwareRasterizer,
    rendererName,
    vendorName,
    cpuCores,
    deviceMemoryGb,
    gpuScore,
    gpuTier,
    platform,
    warnings,
  }
}

export function normalizeLight3dMinGpuScore(raw: number | undefined): number {
  if (typeof raw !== "number" || !Number.isFinite(raw) || raw <= 0) return 50
  if (raw <= 100) return Math.round(raw)
  return Math.max(1, Math.min(100, Math.round(raw / 100)))
}

export function normalizeLight3dCacheMb(raw: number | undefined): number {
  if (typeof raw !== "number" || !Number.isFinite(raw) || raw <= 0) return 512
  if (raw >= 1024 * 1024) {
    return Math.max(64, Math.min(2048, Math.round(raw / (1024 * 1024))))
  }
  return Math.max(64, Math.min(2048, Math.round(raw)))
}

export function evaluateLight3dPolicy(
  settings: TwinLight3dSettings | undefined,
  probe: RuntimeCapabilityReport,
  userChoice?: boolean,
): Light3dPolicyDecision {
  const mode = settings?.mode ?? "off"
  switch (mode) {
    case "off":
      return { active: false, promptRequired: false, reason: "off" }
    case "on":
      return { active: true, promptRequired: false, reason: "on" }
    case "mobileOnly":
      return {
        active: probe.platform.isMobileBrowser && !probe.platform.isCompanionApp,
        promptRequired: false,
        reason: "mobileOnly",
      }
    case "promptBeforeLoad":
      return {
        active: userChoice ?? false,
        promptRequired: userChoice === undefined,
        reason: "promptBeforeLoad",
      }
    case "autoByPerformance": {
      const minScore =
        settings?.minGpuScore === undefined
          ? 50
          : settings.minGpuScore <= 0
            ? 0
            : normalizeLight3dMinGpuScore(settings.minGpuScore)
      return {
        active: probe.isSoftwareRasterizer || probe.gpuScore < minScore,
        promptRequired: false,
        reason: "autoByPerformance",
      }
    }
  }
}

export type Light3dSnapshotViewpoint = {
  position: TwinVector3
  target: TwinVector3
  fov?: number
}

function distVec3(a: TwinVector3, b: TwinVector3): number {
  return Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2])
}

export function formatLight3dViewpoint(pose: Light3dSnapshotViewpoint): string {
  const round = (v: number) => Math.round(v * 1000) / 1000
  const payload: Light3dSnapshotViewpoint = {
    position: [round(pose.position[0]), round(pose.position[1]), round(pose.position[2])],
    target: [round(pose.target[0]), round(pose.target[1]), round(pose.target[2])],
    ...(typeof pose.fov === "number" && Number.isFinite(pose.fov) && pose.fov > 0
      ? { fov: round(Math.max(1, Math.min(179, pose.fov))) }
      : {}),
  }
  return JSON.stringify(payload)
}

export function parseLight3dViewpoint(
  raw: string | undefined | null,
): Light3dSnapshotViewpoint | null {
  if (typeof raw !== "string") return null
  const trimmed = raw.trim()
  if (!trimmed) return null
  if (trimmed.startsWith("{")) {
    try {
      const obj = JSON.parse(trimmed) as Record<string, unknown>
      const pos = obj.position
      const tgt = obj.target
      if (
        Array.isArray(pos) &&
        pos.length >= 3 &&
        Array.isArray(tgt) &&
        tgt.length >= 3 &&
        pos.slice(0, 3).every((v) => typeof v === "number" && Number.isFinite(v)) &&
        tgt.slice(0, 3).every((v) => typeof v === "number" && Number.isFinite(v))
      ) {
        const position: TwinVector3 = [Number(pos[0]), Number(pos[1]), Number(pos[2])]
        const target: TwinVector3 = [Number(tgt[0]), Number(tgt[1]), Number(tgt[2])]
        if (distVec3(position, target) < 0.05) return null
        const fovRaw = typeof obj.fov === "number" && Number.isFinite(obj.fov) ? obj.fov : undefined
        return {
          position,
          target,
          ...(fovRaw && fovRaw > 0 ? { fov: Math.max(1, Math.min(179, fovRaw)) } : {}),
        }
      }
    } catch {
      // fall through to numeric token parsing
    }
  }
  const nums = (trimmed.match(/[+-]?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?/gi) ?? [])
    .map(Number)
    .filter((v) => Number.isFinite(v))
  if (nums.length < 6) return null
  const position: TwinVector3 = [nums[0]!, nums[1]!, nums[2]!]
  const target: TwinVector3 = [nums[3]!, nums[4]!, nums[5]!]
  if (distVec3(position, target) < 0.05) return null
  const fov = nums[6] !== undefined && nums[6]! > 0 ? Math.max(1, Math.min(179, nums[6]!)) : undefined
  return { position, target, ...(fov !== undefined ? { fov } : {}) }
}

const TRANSPARENT_1X1_PLACEHOLDER_PNG =
  "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg=="

function isValidLight3dSnapshotUrl(url: string | undefined): boolean {
  const trimmed = url?.trim() ?? ""
  return trimmed.length > 0 && trimmed !== TRANSPARENT_1X1_PLACEHOLDER_PNG
}

export function resolveActiveLight3dSnapshot(cam: TwinCameraDef | undefined | null): {
  index: number
  name: string
  imageUrl: string
  viewpoint: Light3dSnapshotViewpoint | null
} | null {
  if (!cam) return null
  const snaps = cam.fast3dSnapshots ?? []
  const idx =
    snaps.length > 0
      ? typeof cam.fast3dIndex === "number" &&
        cam.fast3dIndex >= 0 &&
        cam.fast3dIndex < snaps.length
        ? Math.trunc(cam.fast3dIndex)
        : 0
      : -1
  const snap = idx >= 0 ? snaps[idx] : undefined
  const imageUrl =
    snap?.images?.map((u) => u.trim()).find((u) => isValidLight3dSnapshotUrl(u)) ||
    (isValidLight3dSnapshotUrl(cam.light3dPrerenderUrl) ? cam.light3dPrerenderUrl!.trim() : "")
  if (!imageUrl) return null
  return {
    index: idx,
    name: snap?.name || cam.name || "默认视角",
    imageUrl,
    viewpoint: parseLight3dViewpoint(snap?.viewpoint),
  }
}

export function matchLight3dSnapshotIndexForPreset(
  cam: TwinCameraDef,
  presetId: string | undefined,
): number | null {
  const snaps = cam.fast3dSnapshots ?? []
  const trimmed = presetId?.trim() ?? ""
  if (snaps.length === 0 || !trimmed) return null
  const presets = cam.presets ?? []
  const presetIdx = presets.findIndex(
    (p) => p.id === trimmed || (Boolean(p.name) && p.name === trimmed),
  )
  const preset = presetIdx >= 0 ? presets[presetIdx] : undefined

  for (let i = 0; i < snaps.length; i += 1) {
    const sname = snaps[i]?.name?.trim() ?? ""
    if (!sname) continue
    if (
      sname.toLowerCase() === trimmed.toLowerCase() ||
      (preset?.name && sname === preset.name.trim())
    ) {
      return i
    }
  }

  if (preset) {
    let bestIdx = -1
    let bestErr = Number.POSITIVE_INFINITY
    for (let i = 0; i < snaps.length; i += 1) {
      const vp = parseLight3dViewpoint(snaps[i]?.viewpoint)
      if (!vp) continue
      const err = distVec3(vp.position, preset.position) + distVec3(vp.target, preset.target)
      if (err <= 3.0 && err < bestErr) {
        bestErr = err
        bestIdx = i
      }
    }
    if (bestIdx >= 0) return bestIdx
    if (presetIdx >= 0 && presetIdx < snaps.length) return presetIdx
  }

  return null
}

export function syncCamerasFast3dSnapshotForPreset(
  cameras: readonly TwinCameraDef[] | undefined,
  cameraId: string | undefined,
  presetId: string | undefined,
): TwinCameraDef[] | null {
  if (!cameras || cameras.length === 0 || !presetId?.trim()) return null
  const targetCam =
    (cameraId ? cameras.find((c) => c.id === cameraId) : undefined) ?? cameras[0]
  if (!targetCam) return null
  const matchedIdx = matchLight3dSnapshotIndexForPreset(targetCam, presetId)
  if (matchedIdx === null) return null
  const nextImg = targetCam.fast3dSnapshots?.[matchedIdx]?.images?.[0]?.trim()
  if (
    targetCam.fast3dIndex === matchedIdx &&
    (!nextImg || targetCam.light3dPrerenderUrl === nextImg)
  ) {
    return null
  }
  return cameras.map((c) =>
    c.id === targetCam.id
      ? {
          ...c,
          fast3dIndex: matchedIdx,
          ...(nextImg ? { light3dPrerenderUrl: nextImg } : {}),
        }
      : c,
  )
}
