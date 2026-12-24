/** 媒体解码运行时：把浏览器侧图片/视频/音频解码为 RGBA 纹理与实时状态，喂给 Bevy 引擎。 */
import type { MediaState } from "./catalog"
import { isMediaKind } from "./catalog"
import { encodeMediaRuntime } from "./wire"
import {
  getProceduralMediaDuration,
  getSampleAudioUrl,
  getSampleImageDataUrl,
  getSamplePdfUrl,
  isBuiltinMediaSample,
  isProceduralMediaSample,
  renderFallbackWhitepaperPdfPage,
  renderProceduralMediaFrame,
} from "./mediaSamples"
import { isDtMediaUrl, resolveDtMediaObjectUrl } from "./boardMedia"

export interface MediaRuntimeHost {
  registerImage(key: string, rgba: Uint8Array, width: number, height: number): void
  registerExternalVideo?(key: string, video: HTMLVideoElement, premultipliedAlpha: boolean): void
  registerExternalCanvas?(key: string, canvas: HTMLCanvasElement, premultipliedAlpha: boolean): void
  registerExternalBitmap?(key: string, bitmap: ImageBitmap, premultipliedAlpha: boolean): void
  updateMediaRuntime(id: string, snapshot: Uint8Array): void
  /** 监控 autoSize：首帧自然尺寸回调（宽保持，高按比例）。 */
  onNaturalSize?(id: string, size: [number, number]): void
}

export type MediaLayerLike = { id: string; media?: MediaState; hidden?: boolean }

let cacheBustNonceSeq = 0

/** 图片「禁用缓存」URL 防缓存参数注入（不改写 data:/blob:/dt-media: 协议，替换已有 _dt_nc）。 */
export function applyCacheBustUrl(url: string, disableCache: boolean, nonce: string): string {
  if (!disableCache || !url) return url
  if (/^(?:data:|blob:|dt-media:)/i.test(url)) return url
  const hashIdx = url.indexOf("#")
  const rawBase = hashIdx >= 0 ? url.slice(0, hashIdx) : url
  const hash = hashIdx >= 0 ? url.slice(hashIdx) : ""
  const qIdx = rawBase.indexOf("?")
  const pathPart = qIdx >= 0 ? rawBase.slice(0, qIdx) : rawBase
  const queryPart = qIdx >= 0 ? rawBase.slice(qIdx + 1) : ""
  const keptParams = queryPart
    ? queryPart.split("&").filter((part) => part && !part.startsWith("_dt_nc="))
    : []
  keptParams.push(`_dt_nc=${encodeURIComponent(nonce)}`)
  return `${pathPart}?${keptParams.join("&")}${hash}`
}

/** 计算媒体组件 3D X/Y 旋转透视缩窄系数（与 engine-rs `foreshorten_3d_rect` 保持 1:1 精确一致）。 */
export function foreshortenMediaRectSize(
  width: number,
  height: number,
  rotateXDeg = 0,
  rotateYDeg = 0,
): [number, number] {
  if (Math.abs(rotateXDeg) <= 0.01 && Math.abs(rotateYDeg) <= 0.01) {
    return [width, height]
  }
  const sx = Math.min(1, Math.max(0.1, Math.abs(Math.cos((rotateYDeg * Math.PI) / 180))))
  const sy = Math.min(1, Math.max(0.1, Math.abs(Math.cos((rotateXDeg * Math.PI) / 180))))
  return [Math.max(4, width * sx), Math.max(4, height * sy)]
}

/**
 * 计算图片「外框跟随图片尺寸」(frameFollowsImage) 或监控「自适应大小」(autoSize) 的目标像素尺寸。
 * 返回 `null` 表示无需调整或差值不足 1px。
 */
export function computeMediaAutoSizePx(
  media: MediaState | undefined,
  currentPx: readonly [number, number],
  naturalPx: readonly [number, number],
): [number, number] | null {
  if (!media) return null
  const [curW, curH] = currentPx
  const [natW, natH] = naturalPx
  if (
    !Number.isFinite(curW) ||
    !Number.isFinite(curH) ||
    !Number.isFinite(natW) ||
    !Number.isFinite(natH) ||
    curW <= 0 ||
    curH <= 0 ||
    natW <= 0 ||
    natH <= 0
  ) {
    return null
  }
  if (media.kind === "image" && media.frameFollowsImage === true && media.objectFit !== "stretch") {
    let targetW: number
    let targetH: number
    if (media.originalSize === true) {
      targetW = Math.round(natW)
      targetH = Math.round(natH)
    } else if (media.centerMode === "cover") {
      const s = Math.max(curW / natW, curH / natH)
      targetW = Math.round(natW * s)
      targetH = Math.round(natH * s)
    } else {
      const s = Math.min(curW / natW, curH / natH)
      targetW = Math.round(natW * s)
      targetH = Math.round(natH * s)
    }
    targetW = Math.max(4, Math.min(8192, targetW))
    targetH = Math.max(4, Math.min(8192, targetH))
    if (Math.abs(targetW - curW) < 1 && Math.abs(targetH - curH) < 1) return null
    return [targetW, targetH]
  }
  if (media.kind === "monitor" && media.autoSize === true) {
    const targetH = Math.max(20, Math.min(8192, Math.round((curW * natH) / natW)))
    if (Math.abs(targetH - curH) < 1) return null
    return [Math.max(4, Math.round(curW)), targetH]
  }
  return null
}

const PDF_CSS_FONT_STACKS: Record<string, string> = {
  "": 'system-ui, -apple-system, "PingFang SC", "Microsoft YaHei", sans-serif',
  "系统默认字体": 'system-ui, -apple-system, "PingFang SC", "Microsoft YaHei", sans-serif',
  "Noto Sans CJK SC": '"Noto Sans CJK SC", "Noto Sans SC", "PingFang SC", sans-serif',
  "Noto Serif CJK SC": '"Noto Serif CJK SC", "Noto Serif SC", "Songti SC", "SimSun", serif',
  "Microsoft YaHei": '"Microsoft YaHei", "PingFang SC", sans-serif',
  "仿宋": '"STFangsong", "FangSong", "Songti SC", serif',
  "宋体": '"Songti SC", "SimSun", "STSong", "Noto Serif CJK SC", serif',
  "幼圆": '"YouYuan", "Yuanti SC", "PingFang SC", sans-serif',
  "微软雅黑": '"Microsoft YaHei", "PingFang SC", sans-serif',
  "新宋体": '"NSimSun", "Songti SC", "SimSun", serif',
  "方正小标宋简体": '"FZXiaoBiaoSong-B05S", "Songti SC", "SimSun", serif',
  "楷体": '"Kaiti SC", "KaiTi", "STKaiti", cursive, serif',
  "汉仪中黑": '"HYZhongHeiJ", "Heiti SC", "PingFang SC", sans-serif',
  "等线": '"DengXian", "PingFang SC", sans-serif',
  "隶书": '"LiSu", "STLiti", "Songti SC", serif',
  "黑体": '"Heiti SC", "SimHei", "STHeiti", sans-serif',
  "PingFang SC": '"PingFang SC", -apple-system, sans-serif',
  "DejaVu Sans": '"DejaVu Sans", Arial, Helvetica, sans-serif',
  "DejaVu Sans Mono": '"DejaVu Sans Mono", ui-monospace, SFMono-Regular, Menlo, monospace',
  "DejaVu Serif": '"DejaVu Serif", Georgia, "Times New Roman", serif',
}

/** 将山海鲸「基础PDF」按钮字体名映射为真实浏览器 CSS font-family 栈。 */
export function resolvePdfCssFontFamily(family?: string): string {
  const trimmed = (family ?? "").trim()
  if (Object.hasOwn(PDF_CSS_FONT_STACKS, trimmed)) {
    return PDF_CSS_FONT_STACKS[trimmed]!
  }
  const lower = trimmed.toLowerCase()
  if (lower === "monospace" || lower.includes("mono")) {
    return `"${trimmed.replace(/"/g, "")}", ui-monospace, SFMono-Regular, Menlo, monospace`
  }
  if (lower === "serif" || lower.includes("serif")) {
    return `"${trimmed.replace(/"/g, "")}", Georgia, "Times New Roman", serif`
  }
  return `"${trimmed.replace(/"/g, "")}", system-ui, sans-serif`
}

function isBackgroundVideoSource(url: string, mimeType?: string): boolean {
  if (mimeType && mimeType.toLowerCase().startsWith("video/")) return true
  if (/^data:video\//i.test(url)) return true
  const clean = url.split(/[?#]/)[0] ?? ""
  if (/\.(?:mp4|webm|ogv|ogg|mov|m4v)$/i.test(clean)) return true
  return /[?&]mime=video(?:%2F|\/)/i.test(url)
}

const CAROUSEL_TRANSITION_MS = 600
const FRAME_UPLOAD_INTERVAL_MS = 32
const RUNTIME_PUSH_INTERVAL_MS = 200
const MAX_IMAGE_UPLOAD_EDGE = 4096
const MAX_VIDEO_UPLOAD_EDGE = 1920
const WORLD_RELIEF_CYCLE_SEC = 10

const BUILTIN_WORLD_RELIEF_BASES: Record<string, string> = {
  "resources/深色世界地图.w.dv": "/kits/map2d/relief/world-relief-dark.webp",
  "resources/浅色世界地图.w_1.dv": "/kits/map2d/relief/world-relief-light.webp",
  "resources/浅色世界地图.w.dv": "/kits/map2d/relief/world-relief-light.webp",
  "/kits/map2d/relief/world-relief-dark.webp": "/kits/map2d/relief/world-relief-dark.webp",
  "/kits/map2d/relief/world-relief-light.webp": "/kits/map2d/relief/world-relief-light.webp",
}

export function resolveBuiltinWorldReliefBase(src?: string): string | null {
  const trimmed = typeof src === "string" ? src.trim() : ""
  if (!trimmed) return null
  if (Object.hasOwn(BUILTIN_WORLD_RELIEF_BASES, trimmed)) {
    return BUILTIN_WORLD_RELIEF_BASES[trimmed]!
  }
  const lower = trimmed.toLowerCase()
  if (trimmed.includes("深色世界地图.w.dv") || lower.includes("world-relief-dark.webp")) {
    return "/kits/map2d/relief/world-relief-dark.webp"
  }
  if (
    trimmed.includes("浅色世界地图.w_1.dv") ||
    trimmed.includes("浅色世界地图.w.dv") ||
    lower.includes("world-relief-light.webp")
  ) {
    return "/kits/map2d/relief/world-relief-light.webp"
  }
  return null
}

interface ResolvedSource {
  url: string
  mimeType?: string
  revoke?: () => void
}

function normalizeVolume(raw: unknown, fallback = 100): number {
  const num = typeof raw === "number" ? raw : typeof raw === "string" && raw.trim() !== "" ? Number(raw) : NaN
  return Number.isFinite(num) ? Math.min(100, Math.max(0, num)) : fallback
}

/** 山海鲸「后期」CSS Filter（覆盖 contrast/saturate/brightness/hue/blur），应用于上传像素。 */
export function mediaCanvasFilter(post: MediaState["postProcess"]): string {
  if (!post) return "none"
  const value = (key: keyof NonNullable<MediaState["postProcess"]>, fallback: number) => {
    const num = Number(post[key])
    return post[key] !== undefined && Number.isFinite(num) ? num : fallback
  }
  const c = Math.max(0, Math.min(10, value("contrast", 1)))
  const s = Math.max(0, Math.min(100, value("saturate", 1)))
  const b = Math.max(0, Math.min(100, value("brightness", 1)))
  const h = value("hue", 0)
  const blur = Math.max(0, Math.min(100, value("blur", 0)))
  if (c === 1 && s === 1 && b === 1 && h === 0 && blur === 0) return "none"
  return `contrast(${c}) saturate(${s}) brightness(${b}) hue-rotate(${h}deg) blur(${blur}px)`
}

const canvasFilter = mediaCanvasFilter

/** 升级版黑色背景透明：TV-range 18..54 软过渡抠除黑底（data-wind 同款算法）。 */
function applyTransparentBlack(px: Uint8ClampedArray): void {
  const blackFloor = 18
  const blackCeil = 54
  const span = blackCeil - blackFloor
  for (let i = 0; i < px.length; i += 4) {
    const a = px[i + 3]!
    if (a < 250) continue
    const r = px[i]!
    const g = px[i + 1]!
    const b = px[i + 2]!
    const lum = Math.max(r, g, b)
    if (lum <= blackFloor) {
      px[i + 3] = 0
    } else if (lum < blackCeil) {
      const t = (lum - blackFloor) / span
      const denom = Math.max(t, 0.15)
      const sub = blackFloor * (1 - t)
      px[i] = Math.min(255, Math.max(0, Math.round((r - sub) / denom)))
      px[i + 1] = Math.min(255, Math.max(0, Math.round((g - sub) / denom)))
      px[i + 2] = Math.min(255, Math.max(0, Math.round((b - sub) / denom)))
      px[i + 3] = Math.round(a * t)
    }
  }
}

function easeValue(progress: number, easing: string): number {
  const x = Math.min(1, Math.max(0, progress))
  if (x <= 0 || x >= 1) return x
  switch (easing) {
    case "exponentialIn": return 2 ** (10 * x - 10)
    case "exponentialOut": return 1 - 2 ** (-10 * x)
    case "exponentialInOut": return x < 0.5 ? (2 ** (20 * x - 10)) / 2 : (2 - 2 ** (-20 * x + 10)) / 2
    case "backIn": return 2.70158 * x ** 3 - 1.70158 * x * x
    case "backOut": {
      const p = x - 1
      return 1 + 2.70158 * p ** 3 + 1.70158 * p * p
    }
    case "backInOut": return x < 0.5
      ? ((2 * x) ** 2 * ((2.5949095 + 1) * 2 * x - 2.5949095)) / 2
      : ((2 * x - 2) ** 2 * ((2.5949095 + 1) * (x * 2 - 2) + 2.5949095) + 2) / 2
    case "slowIn": return x ** 3
    case "slowOut": return 1 - (1 - x) ** 3
    case "slowInOut": return x < 0.5 ? 4 * x ** 3 : 1 - (-2 * x + 2) ** 3 / 2
    default: return x < 0.5 ? 2 * x * x : 1 - (-2 * x + 2) ** 2 / 2
  }
}

async function resolveSource(src: string): Promise<ResolvedSource> {
  if (isDtMediaUrl(src)) {
    const resolved = await resolveDtMediaObjectUrl(src)
    if (resolved) return { url: resolved.url, mimeType: resolved.mimeType, revoke: resolved.revoke }
    return { url: "" }
  }
  const sampleImage = getSampleImageDataUrl(src)
  if (sampleImage) return { url: sampleImage }
  if (isBuiltinMediaSample(src) && /\.(wav|mp3|ogg)$/i.test(src)) {
    return { url: getSampleAudioUrl() }
  }
  if (isBuiltinMediaSample(src) && /\.pdf$/i.test(src)) {
    return { url: getSamplePdfUrl() }
  }
  return { url: src }
}

type MediaCommandName =
  | "play" | "pause" | "toggle" | "restart" | "stop" | "mute" | "unmute" | "toggleMute"
  | "prev" | "next" | "goto" | "seek" | "seekSec" | "volume" | "step" | "switchSlide" | "imageClick"

function parseCommand(raw: string): { cmd: MediaCommandName; value?: unknown } | null {
  if (!raw) return { cmd: "toggle" }
  try {
    const parsed: unknown = JSON.parse(raw)
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
      const record = parsed as Record<string, unknown>
      const cmd = String(record.cmd ?? "toggle") as MediaCommandName
      return { cmd, value: record.value ?? (record.ratio ?? record.volume ?? record.index ?? record.delta) }
    }
  } catch {
    const cmd = raw.trim() as MediaCommandName
    if (cmd) return { cmd }
  }
  return null
}

function configSignature(media: MediaState, preview: boolean): string {
  // 资源身份：变化即重建解码器；播放/背景/生命周期参数走 applyConfig/syncBackground/setHidden 实时生效。
  return JSON.stringify([
    media.kind,
    media.srcs,
    media.selectedSrc,
    media.prevArrowSrc,
    media.nextArrowSrc,
    media.kind === "monitor" ? (media.protocol ?? "hls") : undefined,
    media.kind === "monitor" ? media.h265 === true : undefined,
    media.kind === "monitor" ? media.noBuffer !== false : undefined,
    media.kind === "image" ? media.disableCache === true : undefined,
    media.kind === "image" ? media.showSelected === true : undefined,
    preview,
  ])
}

class MediaDecoder {
  readonly id: string
  signature: string
  protected media: MediaState
  protected preview: boolean
  protected hidden = false
  protected readonly host: () => MediaRuntimeHost | undefined
  private readonly emit: (layerId: string, trigger: string, detail?: Record<string, unknown>) => void
  private disposed = false
  protected revokes: Array<() => void> = []
  private lastFrameUpload = 0
  private lastRuntimePush = 0
  private raf = 0
  private uploadCanvas?: HTMLCanvasElement
  private uploadCtx?: CanvasRenderingContext2D | null
  // 背景图/背景视频独立解码管线（${id}::bg），不干扰前景视频/监控流
  private bgActiveKey = ""
  private bgToken = 0
  private bgVideo: HTMLVideoElement | null = null
  private bgRaf = 0
  private bgRevoke?: () => void
  private bgUploadCanvas?: HTMLCanvasElement
  private bgUploadCtx?: CanvasRenderingContext2D | null
  private bgLastFrameUpload = 0
  private bgClockStart = 0

  constructor(
    id: string,
    media: MediaState,
    preview: boolean,
    host: () => MediaRuntimeHost | undefined,
    signature: string,
    emit: (layerId: string, trigger: string, detail?: Record<string, unknown>) => void,
    hidden = false,
  ) {
    this.id = id
    this.media = media
    this.preview = preview
    this.hidden = hidden
    this.host = host
    this.signature = signature
    this.emit = emit
  }

  /** 当前配置快照与预览态读取（供 reload 强制重建使用）。 */
  getMedia(): MediaState {
    return this.media
  }

  isPreview(): boolean {
    return this.preview
  }

  isHidden(): boolean {
    return this.hidden
  }

  /** 山海鲸媒体专属触发事件（select/unselect/videoEnded/carouselImageShow/carouselImageClick/audioNodeReached/…）。 */
  protected emitEvent(trigger: string, detail?: Record<string, unknown>) {
    if (!this.disposed) this.emit(this.id, trigger, detail)
  }

  /**
   * 给媒体元素挂统一的播放态事件：play→mediaPlay、pause→mediaPause、ended→videoEnded。
   * 覆盖控制条点击、交互动作、脚本 API 全部播放入口。
   */
  protected bindMediaEvents(element: HTMLMediaElement, onEnded?: () => void) {
    element.addEventListener("play", () => this.emitEvent("mediaPlay"))
    element.addEventListener("pause", () => {
      // ended 紧随其后会发 videoEnded，避免重复触发 mediaPause
      if (element.ended) return
      this.emitEvent("mediaPause")
    })
    element.addEventListener("ended", () => {
      this.emitEvent("videoEnded")
      onEnded?.()
    })
  }

  /** 工厂在子类字段初始化完成后调用（构造函数内直接启动会被子类字段初始化器覆盖）。 */
  begin() {
    this.syncBackground()
    void this.start()
  }

  /** 统一配置与显隐同步入口：自动联动背景图/视频与子类实时参数。 */
  syncConfig(media: MediaState, preview: boolean, hidden: boolean) {
    this.applyConfig(media, preview)
    this.syncBackground()
    this.setHidden(hidden)
  }

  /** 显隐切换钩子（默认仅记录，监控解码器按 keepStreamWhenHidden / destroyDelay 执行生命周期）。 */
  setHidden(hidden: boolean) {
    this.hidden = hidden
  }

  /** 图层本体点击钩子（图片切换选中态、轮播图派发 carouselImageClick）。 */
  onLayerClick() { /* overridden by ImageDecoder & CarouselDecoder */ }

  protected emitNaturalSize(w: number, h: number) {
    if (this.media.autoSize === true && w > 0 && h > 0) {
      this.host()?.onNaturalSize?.(this.id, [w, h])
    }
  }

  get kind(): NonNullable<MediaState["kind"]> {
    return this.media.kind
  }

  protected pushRuntime(push: {
    playing: boolean
    currentSec: number
    durationSec: number
    muted: boolean
    volume: number
    index?: number
    fromIndex?: number
    transition?: number
    selected?: boolean
    page?: number
    pages?: number
  }) {
    const instance = this.host()
    if (!instance || this.disposed) return
    instance.updateMediaRuntime(this.id, encodeMediaRuntime({
      playing: push.playing,
      currentSec: push.currentSec,
      durationSec: push.durationSec,
      muted: push.muted,
      volume: push.volume,
      index: push.index ?? 0,
      fromIndex: push.fromIndex ?? 0,
      transition: push.transition ?? -1,
      selected: push.selected,
      page: push.page,
      pages: push.pages,
    }))
  }

  private ensureBgUploadCanvas(width: number, height: number, willReadFrequently = false): {
    canvas: HTMLCanvasElement
    ctx: CanvasRenderingContext2D
  } | null {
    if (typeof document === "undefined") return null
    if (!this.bgUploadCanvas) {
      this.bgUploadCanvas = document.createElement("canvas")
      this.bgUploadCtx = this.bgUploadCanvas.getContext(
        "2d",
        willReadFrequently ? { willReadFrequently: true } : undefined,
      )
    }
    const canvas = this.bgUploadCanvas
    if (canvas.width !== width) canvas.width = width
    if (canvas.height !== height) canvas.height = height
    const ctx = this.bgUploadCtx
    if (!ctx) return null
    return { canvas, ctx }
  }

  private uploadBackgroundFrame(source: CanvasImageSource, w: number, h: number, blurPx: number, now: number) {
    const instance = this.host()
    if (!instance || this.disposed || w <= 0 || h <= 0) return
    const key = `${this.id}::bg`
    const hasBlur = blurPx > 0.05
    if (!hasBlur) {
      const videoLike = source as Partial<HTMLVideoElement>
      const isVideo =
        (typeof HTMLVideoElement !== "undefined" && source instanceof HTMLVideoElement) ||
        (typeof videoLike.videoWidth === "number" && typeof videoLike.readyState === "number")
      if (
        isVideo &&
        instance.registerExternalVideo &&
        (videoLike.readyState ?? 0) >= 2 &&
        (videoLike.videoWidth ?? 0) > 0 &&
        (videoLike.videoHeight ?? 0) > 0 &&
        (videoLike.videoWidth ?? 0) <= MAX_VIDEO_UPLOAD_EDGE &&
        (videoLike.videoHeight ?? 0) <= MAX_VIDEO_UPLOAD_EDGE
      ) {
        try {
          instance.registerExternalVideo(key, source as HTMLVideoElement, true)
          this.bgLastFrameUpload = now
          return
        } catch { /* fallback */ }
      }
      const canvasLike = source as Partial<HTMLCanvasElement>
      const isCanvas =
        (typeof HTMLCanvasElement !== "undefined" && source instanceof HTMLCanvasElement) ||
        (typeof canvasLike.getContext === "function" &&
          typeof canvasLike.width === "number" &&
          typeof canvasLike.height === "number")
      if (
        isCanvas &&
        instance.registerExternalCanvas &&
        (canvasLike.width ?? 0) > 0 &&
        (canvasLike.height ?? 0) > 0 &&
        (canvasLike.width ?? 0) <= MAX_IMAGE_UPLOAD_EDGE &&
        (canvasLike.height ?? 0) <= MAX_IMAGE_UPLOAD_EDGE
      ) {
        try {
          instance.registerExternalCanvas(key, source as HTMLCanvasElement, true)
          this.bgLastFrameUpload = now
          return
        } catch { /* fallback */ }
      }
      if (
        typeof HTMLImageElement !== "undefined" &&
        source instanceof HTMLImageElement &&
        typeof createImageBitmap === "function" &&
        instance.registerExternalBitmap &&
        Math.max(w, h) <= MAX_IMAGE_UPLOAD_EDGE
      ) {
        const expectedToken = this.bgToken
        void createImageBitmap(source, { premultiplyAlpha: "premultiply" })
          .then((bmp) => {
            const currentHost = this.host()
            if (this.disposed || expectedToken !== this.bgToken || !currentHost) {
              bmp.close()
              return
            }
            try {
              if (currentHost.registerExternalBitmap) {
                currentHost.registerExternalBitmap(key, bmp, true)
                this.bgLastFrameUpload = performance.now()
              } else {
                bmp.close()
                this.uploadBackgroundCpuFallback(source, w, h, blurPx, now)
              }
            } catch {
              bmp.close()
              if (!this.disposed && expectedToken === this.bgToken) {
                this.uploadBackgroundCpuFallback(source, w, h, blurPx, now)
              }
            }
          })
          .catch(() => {
            if (!this.disposed && expectedToken === this.bgToken) {
              this.uploadBackgroundCpuFallback(source, w, h, blurPx, now)
            }
          })
        return
      }
    }
    const maxEdge = (typeof HTMLImageElement !== "undefined" && source instanceof HTMLImageElement)
      ? MAX_IMAGE_UPLOAD_EDGE
      : MAX_VIDEO_UPLOAD_EDGE
    const scale = Math.min(1, maxEdge / Math.max(w, h))
    const width = Math.max(1, Math.round(w * scale))
    const height = Math.max(1, Math.round(h * scale))
    if (instance.registerExternalCanvas) {
      const target = this.ensureBgUploadCanvas(width, height, false)
      if (target) {
        try {
          const { canvas, ctx } = target
          ctx.clearRect(0, 0, width, height)
          ctx.imageSmoothingEnabled = true
          ctx.imageSmoothingQuality = "high"
          ctx.filter = hasBlur ? `blur(${blurPx}px)` : "none"
          ctx.drawImage(source, 0, 0, width, height)
          ctx.filter = "none"
          instance.registerExternalCanvas(key, canvas, true)
          this.bgLastFrameUpload = now
          return
        } catch {
          target.ctx.filter = "none"
        }
      }
    }
    this.uploadBackgroundCpuFallback(source, w, h, blurPx, now)
  }

  private uploadBackgroundCpuFallback(
    source: CanvasImageSource,
    w: number,
    h: number,
    blurPx: number,
    now: number,
  ) {
    const instance = this.host()
    if (!instance || this.disposed || w <= 0 || h <= 0) return
    const isImg = typeof HTMLImageElement !== "undefined" && source instanceof HTMLImageElement
    const maxEdge = isImg ? MAX_IMAGE_UPLOAD_EDGE : MAX_VIDEO_UPLOAD_EDGE
    const scale = Math.min(1, maxEdge / Math.max(w, h))
    const width = Math.max(1, Math.round(w * scale))
    const height = Math.max(1, Math.round(h * scale))
    const target = this.ensureBgUploadCanvas(width, height, true)
    if (!target) return
    const { ctx } = target
    ctx.clearRect(0, 0, width, height)
    ctx.imageSmoothingEnabled = true
    ctx.imageSmoothingQuality = "high"
    ctx.filter = blurPx > 0.05 ? `blur(${blurPx}px)` : "none"
    ctx.drawImage(source, 0, 0, width, height)
    ctx.filter = "none"
    const data = ctx.getImageData(0, 0, width, height)
    instance.registerImage(
      `${this.id}::bg`,
      new Uint8Array(data.data.buffer, data.data.byteOffset, data.data.byteLength),
      width,
      height,
    )
    this.bgLastFrameUpload = now
  }

  protected syncBackground() {
    if (this.disposed) return
    const enabled = this.media.showBackground === true && this.media.loaded !== false
    const bgSrc = enabled ? (this.media.backgroundSrc?.trim() ?? "") : ""
    const rawBlur = Number(this.media.backgroundBlur ?? 0)
    const bgBlur = enabled && Number.isFinite(rawBlur) ? Math.max(0, Math.min(40, rawBlur)) : 0
    const nextKey = bgSrc ? `${bgSrc}|${bgBlur.toFixed(1)}` : ""
    if (nextKey === this.bgActiveKey) return
    this.disposeBackground()
    this.bgActiveKey = nextKey
    if (!bgSrc) return
    const token = ++this.bgToken
    void this.startBackground(bgSrc, bgBlur, token)
  }

  private async startBackground(bgSrc: string, bgBlur: number, token: number) {
    if (isProceduralMediaSample(bgSrc)) {
      this.bgClockStart = performance.now()
      const dur = getProceduralMediaDuration(bgSrc) || 8
      const step = (now: number) => {
        if (this.disposed || token !== this.bgToken) return
        if (now - this.bgLastFrameUpload >= FRAME_UPLOAD_INTERVAL_MS) {
          const w = 640
          const h = 360
          const target = this.ensureBgUploadCanvas(w, h, false)
          const t = ((now - this.bgClockStart) / 1000) % dur
          if (target && renderProceduralMediaFrame(target.ctx, bgSrc, w, h, t)) {
            this.uploadBackgroundFrame(target.canvas, w, h, bgBlur, now)
          }
        }
        if (!this.disposed && token === this.bgToken && typeof requestAnimationFrame === "function") {
          this.bgRaf = requestAnimationFrame(step)
        }
      }
      if (typeof requestAnimationFrame === "function") {
        this.bgRaf = requestAnimationFrame(step)
      } else {
        step(performance.now())
      }
      return
    }

    const resolved = await resolveSource(bgSrc)
    if (this.disposed || token !== this.bgToken) {
      resolved.revoke?.()
      return
    }
    this.bgRevoke = resolved.revoke
    if (!resolved.url) return

    if (isBackgroundVideoSource(bgSrc, resolved.mimeType) || isBackgroundVideoSource(resolved.url, resolved.mimeType)) {
      if (typeof document === "undefined") return
      const video = document.createElement("video")
      video.src = resolved.url
      video.muted = true
      video.loop = true
      video.playsInline = true
      video.preload = "auto"
      if (!resolved.url.startsWith("data:") && !resolved.url.startsWith("blob:")) {
        video.crossOrigin = "anonymous"
      }
      this.bgVideo = video
      const pushVideoFrame = (now: number) => {
        if (this.disposed || token !== this.bgToken || this.bgVideo !== video) return
        if (!video.videoWidth || !video.videoHeight) return
        if (now - this.bgLastFrameUpload < FRAME_UPLOAD_INTERVAL_MS && this.bgLastFrameUpload > 0) return
        this.uploadBackgroundFrame(video, video.videoWidth, video.videoHeight, bgBlur, now)
      }
      video.addEventListener("loadeddata", () => {
        if (this.disposed || token !== this.bgToken) return
        this.bgLastFrameUpload = 0
        pushVideoFrame(performance.now())
        void video.play().catch(() => {})
      }, { once: true })
      if (video.readyState >= 2) {
        pushVideoFrame(performance.now())
      }
      void video.play().catch(() => {})
      if (typeof HTMLVideoElement !== "undefined" && "requestVideoFrameCallback" in HTMLVideoElement.prototype) {
        const cb = () => {
          if (this.disposed || token !== this.bgToken || this.bgVideo !== video) return
          pushVideoFrame(performance.now())
          video.requestVideoFrameCallback(cb)
        }
        video.requestVideoFrameCallback(cb)
      } else if (typeof requestAnimationFrame === "function") {
        const step = (now: number) => {
          if (this.disposed || token !== this.bgToken || this.bgVideo !== video) return
          pushVideoFrame(now)
          this.bgRaf = requestAnimationFrame(step)
        }
        this.bgRaf = requestAnimationFrame(step)
      }
      return
    }

    if (typeof Image === "undefined") return
    let failed = false
    const image = new Image()
    if (!resolved.url.startsWith("data:") && !resolved.url.startsWith("blob:")) {
      image.crossOrigin = "anonymous"
    }
    await new Promise<void>((resolve) => {
      image.onload = () => resolve()
      image.onerror = () => {
        failed = true
        resolve()
      }
      image.src = resolved.url
    })
    if (this.disposed || token !== this.bgToken) return
    if (failed || !image.naturalWidth) return
    this.uploadBackgroundFrame(image, image.naturalWidth, image.naturalHeight, bgBlur, performance.now())
  }

  protected disposeBackground() {
    this.bgToken += 1
    this.bgActiveKey = ""
    this.bgLastFrameUpload = 0
    if (this.bgRaf) {
      if (typeof cancelAnimationFrame === "function") cancelAnimationFrame(this.bgRaf)
      this.bgRaf = 0
    }
    if (this.bgVideo) {
      this.bgVideo.pause()
      this.bgVideo.removeAttribute("src")
      this.bgVideo.load()
      this.bgVideo = null
    }
    this.bgUploadCtx = null
    if (this.bgUploadCanvas) {
      this.bgUploadCanvas.width = 0
      this.bgUploadCanvas.height = 0
      this.bgUploadCanvas = undefined
    }
    if (this.bgRevoke) {
      try { this.bgRevoke() } catch { /* ignore */ }
      this.bgRevoke = undefined
    }
  }

  protected ensureUploadCanvas(width: number, height: number, willReadFrequently = false): {
    canvas: HTMLCanvasElement
    ctx: CanvasRenderingContext2D
  } | null {
    if (!this.uploadCanvas) {
      this.uploadCanvas = document.createElement("canvas")
      this.uploadCtx = this.uploadCanvas.getContext("2d", willReadFrequently ? { willReadFrequently: true } : undefined)
    }
    const canvas = this.uploadCanvas
    if (canvas.width !== width) canvas.width = width
    if (canvas.height !== height) canvas.height = height
    const ctx = this.uploadCtx
    if (!ctx) return null
    return { canvas, ctx }
  }

  protected uploadFrame(key: string, source: CanvasImageSource, w: number, h: number, now: number) {
    const instance = this.host()
    if (!instance || this.disposed || w <= 0 || h <= 0) return

    const filter = canvasFilter(this.media.postProcess)
    const hasFilter = filter !== "none"
    if (!this.media.transparentBlack) {
      if (!hasFilter) {
        const videoLike = source as Partial<HTMLVideoElement>
        const isVideo =
          (typeof HTMLVideoElement !== "undefined" && source instanceof HTMLVideoElement) ||
          (typeof videoLike.videoWidth === "number" && typeof videoLike.readyState === "number")
        if (
          isVideo &&
          instance.registerExternalVideo &&
          (videoLike.readyState ?? 0) >= 2 &&
          (videoLike.videoWidth ?? 0) > 0 &&
          (videoLike.videoHeight ?? 0) > 0 &&
          (videoLike.videoWidth ?? 0) <= MAX_IMAGE_UPLOAD_EDGE &&
          (videoLike.videoHeight ?? 0) <= MAX_IMAGE_UPLOAD_EDGE
        ) {
          try {
            instance.registerExternalVideo(key, source as HTMLVideoElement, true)
            this.lastFrameUpload = now
            return
          } catch {
            // Fall back to 2D canvas readback below.
          }
        }

        const canvasLike = source as Partial<HTMLCanvasElement>
        const isCanvas =
          (typeof HTMLCanvasElement !== "undefined" && source instanceof HTMLCanvasElement) ||
          (typeof canvasLike.getContext === "function" &&
            typeof canvasLike.width === "number" &&
            typeof canvasLike.height === "number")
        if (
          isCanvas &&
          instance.registerExternalCanvas &&
          (canvasLike.width ?? 0) > 0 &&
          (canvasLike.height ?? 0) > 0 &&
          (canvasLike.width ?? 0) <= MAX_IMAGE_UPLOAD_EDGE &&
          (canvasLike.height ?? 0) <= MAX_IMAGE_UPLOAD_EDGE
        ) {
          try {
            instance.registerExternalCanvas(key, source as HTMLCanvasElement, true)
            this.lastFrameUpload = now
            return
          } catch {
            // Fall back to 2D canvas readback below.
          }
        }

        if (
          typeof HTMLImageElement !== "undefined" &&
          source instanceof HTMLImageElement &&
          typeof createImageBitmap === "function" &&
          instance.registerExternalBitmap &&
          Math.max(w, h) <= MAX_IMAGE_UPLOAD_EDGE
        ) {
          void createImageBitmap(source, { premultiplyAlpha: "premultiply" })
            .then((bmp) => {
              const currentHost = this.host()
              if (this.disposed || !currentHost) {
                bmp.close()
                return
              }
              try {
                if (currentHost.registerExternalBitmap) {
                  currentHost.registerExternalBitmap(key, bmp, true)
                  this.lastFrameUpload = performance.now()
                } else {
                  bmp.close()
                  if (!this.disposed) this.uploadFrameCpuFallback(key, source, w, h, now, filter)
                }
              } catch {
                bmp.close()
                if (!this.disposed) this.uploadFrameCpuFallback(key, source, w, h, now, filter)
              }
            })
            .catch(() => {
              if (!this.disposed) this.uploadFrameCpuFallback(key, source, w, h, now, filter)
            })
          return
        }
      } else if (instance.registerExternalCanvas) {
        const isImageSource =
          typeof HTMLImageElement !== "undefined" && source instanceof HTMLImageElement
        const { width, height } = this.computeUploadSize(w, h, isImageSource)
        const target = this.ensureUploadCanvas(width, height, false)
        if (target) {
          try {
            const { canvas, ctx } = target
            ctx.imageSmoothingEnabled = true
            ctx.imageSmoothingQuality = "high"
            ctx.filter = filter
            ctx.drawImage(source, 0, 0, width, height)
            ctx.filter = "none"
            instance.registerExternalCanvas(key, canvas, true)
            this.lastFrameUpload = now
            return
          } catch {
            target.ctx.filter = "none"
          }
        }
      }
    }

    this.uploadFrameCpuFallback(key, source, w, h, now, filter)
  }

  private computeUploadSize(w: number, h: number, forceImageCap = false): { width: number; height: number } {
    const isImg =
      forceImageCap ||
      (this.media.kind !== "video" &&
        this.media.kind !== "carouselVideo" &&
        this.media.kind !== "monitor")
    const maxEdge = isImg ? MAX_IMAGE_UPLOAD_EDGE : MAX_VIDEO_UPLOAD_EDGE
    const scale = Math.min(1, maxEdge / Math.max(w, h))
    if (isImg && scale < 1 && typeof window !== "undefined") {
      window.dispatchEvent(
        new CustomEvent("dt:media-notice", {
          detail: {
            kind: "image-downscaled",
            originalWidth: w,
            originalHeight: h,
            maxEdge: MAX_IMAGE_UPLOAD_EDGE,
            message: `图片尺寸 ${w}×${h} 超过 ${MAX_IMAGE_UPLOAD_EDGE}px，已自动等比缩放渲染。`,
          },
        }),
      )
    }
    return {
      width: Math.max(1, Math.round(w * scale)),
      height: Math.max(1, Math.round(h * scale)),
    }
  }

  private uploadFrameCpuFallback(
    key: string,
    source: CanvasImageSource,
    w: number,
    h: number,
    now: number,
    filter: string,
  ) {
    const instance = this.host()
    if (!instance || this.disposed || w <= 0 || h <= 0) return
    const isImageSource =
      typeof HTMLImageElement !== "undefined" && source instanceof HTMLImageElement
    const { width, height } = this.computeUploadSize(w, h, isImageSource)
    const target = this.ensureUploadCanvas(width, height, true)
    if (!target) return
    const { ctx } = target
    ctx.imageSmoothingEnabled = true
    ctx.imageSmoothingQuality = "high"
    ctx.filter = filter
    ctx.drawImage(source, 0, 0, width, height)
    ctx.filter = "none"
    const data = ctx.getImageData(0, 0, width, height)
    if (this.media.transparentBlack) applyTransparentBlack(data.data)
    instance.registerImage(key, new Uint8Array(data.data.buffer, data.data.byteOffset, data.data.byteLength), width, height)
    this.lastFrameUpload = now
  }

  protected shouldUploadFrame(now: number): boolean {
    return now - this.lastFrameUpload >= FRAME_UPLOAD_INTERVAL_MS
  }

  protected shouldPushRuntime(now: number): boolean {
    return now - this.lastRuntimePush >= RUNTIME_PUSH_INTERVAL_MS
  }

  protected markRuntimePush(now: number) {
    this.lastRuntimePush = now
  }

  protected requestLoop(tick: (now: number) => void) {
    this.stopLoop()
    const step = (now: number) => {
      if (this.disposed || this.raf === 0) return
      tick(now)
      if (!this.disposed && this.raf !== 0) {
        this.raf = requestAnimationFrame(step)
      }
    }
    this.raf = requestAnimationFrame(step)
  }

  protected stopLoop() {
    if (this.raf) cancelAnimationFrame(this.raf)
    this.raf = 0
  }

  // ---- 程序化示例播放（内置视频/监控帧流，Video/Monitor 共享）----
  protected proceduralUrl = ""
  protected index = 0
  protected fromIndex = 0
  protected clockStart = 0
  protected proceduralPlaying = false

  protected startProcedural() {
    this.proceduralUrl = this.media.srcs?.[0] ?? ""
    this.clockStart = performance.now()
    this.proceduralPlaying = this.preview && this.media.autoplay !== false
    this.requestLoop((now) => this.tickProcedural(now))
    this.pushRuntime({
      playing: this.proceduralPlaying,
      currentSec: 0,
      durationSec: getProceduralMediaDuration(this.proceduralUrl),
      muted: this.media.muted !== false,
      volume: normalizeVolume(this.media.volume),
    })
  }

  private tickProcedural(now: number) {
    const dur = getProceduralMediaDuration(this.proceduralUrl) || 8
    const elapsed = (now - this.clockStart) / 1000
    // 编辑态/暂停态固定渲染当前帧（首帧），预览播放时按循环推进
    const t = this.proceduralPlaying
      ? (this.media.loop !== false ? elapsed % dur : Math.min(elapsed, dur))
      : 0
    if (this.shouldUploadFrame(now)) {
      const w = 640
      const h = 360
      const target = this.ensureUploadCanvas(w, h, false)
      if (target && renderProceduralMediaFrame(target.ctx, this.proceduralUrl, w, h, t)) {
        this.uploadFrame(this.id, target.canvas, w, h, now)
      }
    }
    if (this.shouldPushRuntime(now)) {
      this.markRuntimePush(now)
      this.pushRuntime({
        playing: this.proceduralPlaying,
        currentSec: t,
        durationSec: dur,
        muted: this.media.muted !== false,
        volume: normalizeVolume(this.media.volume),
        index: this.index ?? 0,
        fromIndex: this.fromIndex ?? 0,
      })
    }
  }

  protected async start() { /* per-kind subclass hook */ }

  applyConfig(_media: MediaState, _preview: boolean) { /* per-kind live fields */ }

  command(_raw: string) { /* per-kind commands */ }

  dispose() {
    this.disposed = true
    this.disposeBackground()
    if (this.raf) cancelAnimationFrame(this.raf)
    this.raf = 0
    this.uploadCtx = null
    if (this.uploadCanvas) {
      this.uploadCanvas.width = 0
      this.uploadCanvas.height = 0
      this.uploadCanvas = undefined
    }
    for (const revoke of this.revokes) {
      try { revoke() } catch { /* ignore */ }
    }
    this.revokes = []
  }

  protected isDisposed(): boolean {
    return this.disposed
  }

  protected setRevokes(list: Array<() => void>) {
    this.revokes = list
  }
}

// ---------------------------------------------------------------------------
// 图片：主图 + 选中态双槽位一次性上传
// ---------------------------------------------------------------------------

class ImageDecoder extends MediaDecoder {
  private selected = false
  private alphaMask: { data: Uint8Array; width: number; height: number } | null = null
  private selectedAlphaMask: { data: Uint8Array; width: number; height: number } | null = null
  private naturalSize: [number, number] | null = null
  private selectedNaturalSize: [number, number] | null = null
  private mainImage: HTMLImageElement | null = null
  private selectedImage: HTMLImageElement | null = null

  protected override async start() {
    const media = this.media
    const src = media.srcs?.[0] ?? ""
    if (!src) return
    const nonce = `${Date.now()}_${++cacheBustNonceSeq}`
    const disableCache = media.disableCache === true
    const main = await resolveSource(src)
    if (this.isDisposed()) {
      main.revoke?.()
      return
    }
    if (main.revoke) this.setRevokes([main.revoke])
    await this.uploadImage(applyCacheBustUrl(main.url, disableCache, nonce), this.id)
    if (media.showSelected && media.selectedSrc) {
      const selected = await resolveSource(media.selectedSrc)
      if (this.isDisposed()) {
        selected.revoke?.()
        return
      }
      if (selected.revoke) {
        const prev = this.revokes
        this.setRevokes([...prev, selected.revoke])
      }
      await this.uploadImage(applyCacheBustUrl(selected.url, disableCache, nonce), `${this.id}::selected`)
    }
  }

  /** 判断归一化点击坐标 (u, v) ∈ [0,1]² 是否命中非透明像素（排除空白区域，覆盖主图/选中图与全部填充模式）。 */
  isOpaqueAt(
    u: number,
    v: number,
    containerAspect?: number,
    containerPxSize?: readonly [number, number],
  ): boolean {
    const useSelected = this.media.showSelected === true && this.selected && this.selectedAlphaMask !== null
    const mask = useSelected ? this.selectedAlphaMask : this.alphaMask
    const nat = useSelected ? (this.selectedNaturalSize ?? this.naturalSize) : this.naturalSize
    if (!mask || mask.width <= 0 || mask.height <= 0) return true
    if (u < 0 || u > 1 || v < 0 || v > 1) return false

    let imgU = u
    let imgV = v

    if (this.media.originalSize === true && nat && containerPxSize) {
      const [cw, ch] = containerPxSize
      if (cw > 0 && ch > 0 && nat[0] > 0 && nat[1] > 0) {
        const px = (u - 0.5) * cw + nat[0] * 0.5
        const py = (v - 0.5) * ch + nat[1] * 0.5
        if (px < 0 || px > nat[0] || py < 0 || py > nat[1]) return false
        imgU = px / nat[0]
        imgV = py / nat[1]
      }
    } else {
      const activeFit = useSelected ? (this.media.selectedFit ?? "stretch") : (this.media.objectFit ?? "stretch")
      if (activeFit === "tile" && nat && containerPxSize) {
        const [cw, ch] = containerPxSize
        if (cw > 0 && ch > 0 && nat[0] > 0 && nat[1] > 0) {
          imgU = (((u * cw) % nat[0]) + nat[0]) % nat[0] / nat[0]
          imgV = (((v * ch) % nat[1]) + nat[1]) % nat[1] / nat[1]
        }
      } else if (
        containerAspect &&
        Number.isFinite(containerAspect) &&
        containerAspect > 0 &&
        nat &&
        activeFit === "center"
      ) {
        const imgAspect = nat[0] / Math.max(1, nat[1])
        const isCover = !useSelected && this.media.centerMode === "cover"
        if (isCover) {
          if (imgAspect > containerAspect) {
            const visW = containerAspect / imgAspect
            imgU = (1 - visW) * 0.5 + imgU * visW
          } else if (imgAspect < containerAspect) {
            const visH = imgAspect / containerAspect
            imgV = (1 - visH) * 0.5 + imgV * visH
          }
        } else {
          // 短边居中（contain）：落在图片外留白区直接判为透明
          if (imgAspect > containerAspect) {
            const visH = containerAspect / imgAspect
            const top = (1 - visH) * 0.5
            if (imgV < top || imgV > 1 - top) return false
            imgV = (imgV - top) / visH
          } else if (imgAspect < containerAspect) {
            const visW = imgAspect / containerAspect
            const left = (1 - visW) * 0.5
            if (imgU < left || imgU > 1 - left) return false
            imgU = (imgU - left) / visW
          }
        }
      }
    }
    const cu = Math.min(1, Math.max(0, imgU))
    const cv = Math.min(1, Math.max(0, imgV))
    const x = Math.min(mask.width - 1, Math.floor(cu * mask.width))
    const y = Math.min(mask.height - 1, Math.floor(cv * mask.height))
    const alpha = mask.data[y * mask.width + x] ?? 255
    return alpha > 16
  }

  private captureAlphaMask(image: HTMLImageElement): { data: Uint8Array; width: number; height: number } | null {
    try {
      const maxEdge = 256
      const scale = Math.min(1, maxEdge / Math.max(image.naturalWidth, image.naturalHeight, 1))
      const width = Math.max(1, Math.round(image.naturalWidth * scale))
      const height = Math.max(1, Math.round(image.naturalHeight * scale))
      const canvas = document.createElement("canvas")
      canvas.width = width
      canvas.height = height
      const ctx = canvas.getContext("2d", { willReadFrequently: true })
      if (!ctx) return null
      ctx.drawImage(image, 0, 0, width, height)
      const rgba = ctx.getImageData(0, 0, width, height).data
      const data = new Uint8Array(width * height)
      for (let i = 0; i < data.length; i++) {
        data[i] = rgba[i * 4 + 3] ?? 255
      }
      return { data, width, height }
    } catch {
      return null
    }
  }

  private maybeEmitFrameFollowsImage() {
    if (
      this.naturalSize &&
      this.media.frameFollowsImage === true &&
      this.media.objectFit !== "stretch"
    ) {
      this.host()?.onNaturalSize?.(this.id, this.naturalSize)
    }
  }

  override applyConfig(media: MediaState, preview: boolean) {
    const prev = this.media
    const prevFilter = canvasFilter(prev.postProcess)
    const prevTransparentBlack = prev.transparentBlack === true
    this.media = media
    this.preview = preview
    const followActive = media.frameFollowsImage === true && media.objectFit !== "stretch"
    const prevFollowActive = prev.frameFollowsImage === true && prev.objectFit !== "stretch"
    if (
      followActive &&
      (!prevFollowActive || prev.centerMode !== media.centerMode || prev.originalSize !== media.originalSize)
    ) {
      this.maybeEmitFrameFollowsImage()
    }
    if (
      canvasFilter(media.postProcess) !== prevFilter ||
      (media.transparentBlack === true) !== prevTransparentBlack
    ) {
      const now = performance.now()
      if (this.mainImage && this.mainImage.naturalWidth) {
        this.uploadFrame(this.id, this.mainImage, this.mainImage.naturalWidth, this.mainImage.naturalHeight, now)
      }
      if (this.selectedImage && this.selectedImage.naturalWidth) {
        this.uploadFrame(
          `${this.id}::selected`,
          this.selectedImage,
          this.selectedImage.naturalWidth,
          this.selectedImage.naturalHeight,
          now,
        )
      }
    }
  }

  private toggleSelected() {
    this.selected = !this.selected
    this.emitEvent(this.selected ? "select" : "unselect")
    this.pushRuntime({
      playing: false,
      currentSec: 0,
      durationSec: 0,
      muted: true,
      volume: 100,
      selected: this.selected,
    })
  }

  override command(raw: string) {
    const parsed = parseCommand(raw)
    if (!parsed) return
    // 选中态点击翻转：由引擎 paint::handle_media_click 精确命中后派发 toggle，单源无竞态
    if (parsed.cmd === "toggle") {
      this.toggleSelected()
    }
  }

  private async uploadImage(url: string, key: string) {
    if (!url) return
    let failed = false
    const image = new Image()
    if (!url.startsWith("data:") && !url.startsWith("blob:")) image.crossOrigin = "anonymous"
    await new Promise<void>((resolve) => {
      image.onload = () => resolve()
      image.onerror = () => {
        failed = true
        resolve()
      }
      image.src = url
    })
    if (this.isDisposed()) return
    if (failed || !image.naturalWidth) {
      // 与山海鲸一致：图片 404 / 破损时隐藏占位，不叠加「正在加载媒体…」文本。
      this.host()?.registerImage(key, new Uint8Array([0, 0, 0, 0]), 1, 1)
      if (key === this.id) {
        this.alphaMask = null
        this.naturalSize = null
        this.mainImage = null
      } else if (key === `${this.id}::selected`) {
        this.selectedAlphaMask = null
        this.selectedNaturalSize = null
        this.selectedImage = null
      }
      return
    }
    if (key === this.id) {
      this.mainImage = image
      this.naturalSize = [image.naturalWidth, image.naturalHeight]
      this.alphaMask = this.captureAlphaMask(image)
      this.maybeEmitFrameFollowsImage()
    } else if (key === `${this.id}::selected`) {
      this.selectedImage = image
      this.selectedNaturalSize = [image.naturalWidth, image.naturalHeight]
      this.selectedAlphaMask = this.captureAlphaMask(image)
    }
    this.uploadFrame(key, image, image.naturalWidth, image.naturalHeight, performance.now())
  }

  public override dispose() {
    this.mainImage = null
    this.selectedImage = null
    super.dispose()
  }
}

// ---------------------------------------------------------------------------
// 视频 / 轮播视频：HTMLVideoElement 或程序化示例帧 → 逐帧上传 + 低频状态推送
// ---------------------------------------------------------------------------

class VideoDecoder extends MediaDecoder {
  private sources: string[] = []
  private elements: HTMLVideoElement[] = []
  private worldReliefBaseUrl = ""
  private worldReliefImage: HTMLImageElement | null = null
  private worldReliefPlaying = false
  private worldReliefEnded = false
  private worldReliefTimeSec = 0
  private worldReliefLastTickMs = 0
  private worldReliefUploadSig = ""
  private userPaused = false
  private endedStopped = false
  private hiddenWasPlaying = false
  private lastAppliedMuted: boolean | undefined
  private lastAppliedVolume: number | undefined
  private lastAppliedRate: number | undefined

  protected override async start() {
    this.sources = this.media.srcs ?? []
    const worldReliefBase = resolveBuiltinWorldReliefBase(this.sources[0])
    if (worldReliefBase) {
      await this.startWorldRelief(worldReliefBase)
      return
    }
    if (this.sources[0] && isProceduralMediaSample(this.sources[0])) {
      this.startProcedural()
      return
    }
    await this.startElements()
  }

  private worldReliefAppearanceSig(media: MediaState): string {
    return `${canvasFilter(media.postProcess)}|${media.transparentBlack === true ? "1" : "0"}`
  }

  private clampWorldReliefLoopStart(media: MediaState): number {
    const raw = Number(media.loopStart ?? 0)
    if (!Number.isFinite(raw) || raw <= 0) return 0
    return Math.min(WORLD_RELIEF_CYCLE_SEC, raw)
  }

  private pushWorldReliefRuntime() {
    this.pushRuntime({
      playing: this.worldReliefPlaying,
      currentSec: this.worldReliefTimeSec,
      durationSec: WORLD_RELIEF_CYCLE_SEC,
      muted: this.media.muted !== false,
      volume: normalizeVolume(this.media.volume),
      index: this.index,
      fromIndex: this.fromIndex,
    })
  }

  private uploadWorldReliefBase(now: number) {
    const img = this.worldReliefImage
    if (!img || !img.naturalWidth || this.isDisposed()) return
    this.worldReliefUploadSig = this.worldReliefAppearanceSig(this.media)
    this.uploadFrame(this.id, img, img.naturalWidth, img.naturalHeight, now)
  }

  private async startWorldRelief(baseUrl: string) {
    this.worldReliefBaseUrl = baseUrl
    this.worldReliefTimeSec = this.clampWorldReliefLoopStart(this.media)
    // 山海鲸 1:1：世界地图动态云影背景在编辑态、预览态、发布态均按「自动播放」实时生效
    this.worldReliefPlaying = this.media.autoplay !== false
    this.worldReliefEnded = false
    this.worldReliefLastTickMs = performance.now()
    this.worldReliefUploadSig = this.worldReliefAppearanceSig(this.media)
    this.pushWorldReliefRuntime()

    if (this.worldReliefPlaying) {
      this.requestLoop((now) => this.tickWorldRelief(now))
    }

    if (typeof Image === "undefined") return
    let failed = false
    const image = new Image()
    image.crossOrigin = "anonymous"
    await new Promise<void>((resolve) => {
      image.onload = () => resolve()
      image.onerror = () => {
        failed = true
        resolve()
      }
      image.src = baseUrl
    })
    if (this.isDisposed()) return
    if (failed || !image.naturalWidth) {
      this.host()?.registerImage(this.id, new Uint8Array([0, 0, 0, 0]), 1, 1)
      return
    }
    this.worldReliefImage = image
    this.emitNaturalSize(image.naturalWidth, image.naturalHeight)
    this.uploadWorldReliefBase(performance.now())
  }

  private tickWorldRelief(now: number) {
    const dtSec = Math.max(0, Math.min(0.25, (now - this.worldReliefLastTickMs) / 1000))
    this.worldReliefLastTickMs = now
    if (!this.worldReliefPlaying) return

    const rate = Math.max(0.25, Math.min(4, this.media.playbackRate ?? 1))
    const loopStart = this.clampWorldReliefLoopStart(this.media)
    let next = this.worldReliefTimeSec + dtSec * rate
    let endedNow = false
    if (next >= WORLD_RELIEF_CYCLE_SEC) {
      if (this.media.loop !== false) {
        const span = Math.max(0.25, WORLD_RELIEF_CYCLE_SEC - loopStart)
        next = loopStart + ((next - loopStart) % span)
      } else {
        next = WORLD_RELIEF_CYCLE_SEC
        this.worldReliefPlaying = false
        this.worldReliefEnded = true
        endedNow = true
      }
    }
    this.worldReliefTimeSec = next

    if (endedNow) {
      this.stopLoop()
      this.markRuntimePush(now)
      this.pushWorldReliefRuntime()
      this.emitEvent("mediaEnded")
      return
    }
    if (this.shouldPushRuntime(now)) {
      this.markRuntimePush(now)
      this.pushWorldReliefRuntime()
    }
  }

  private consecutiveErrors = 0
  private failedIndices = new Set<number>()
  private rvfcGeneration = 0
  private rvfcHandle: number | null = null
  private rvfcVideo: HTMLVideoElement | null = null
  private switching = false

  private cancelActiveFrameCallback() {
    this.rvfcGeneration += 1
    if (this.rvfcVideo && this.rvfcHandle !== null) {
      const cancel = (
        this.rvfcVideo as HTMLVideoElement & { cancelVideoFrameCallback?: (id: number) => void }
      ).cancelVideoFrameCallback
      if (typeof cancel === "function") {
        try {
          cancel.call(this.rvfcVideo, this.rvfcHandle)
        } catch {
          // ignore
        }
      }
    }
    this.rvfcHandle = null
    this.rvfcVideo = null
  }

  private async startElements() {
    const media = this.media
    const resolved = await Promise.all(this.sources.map((src) => resolveSource(src)))
    if (this.isDisposed()) {
      for (const item of resolved) item.revoke?.()
      return
    }
    this.setRevokes(resolved.flatMap((item) => (item.revoke ? [item.revoke] : [])))
    const elements: HTMLVideoElement[] = []
    this.consecutiveErrors = 0
    this.failedIndices.clear()
    this.userPaused = false
    this.endedStopped = false
    const initMuted = media.muted !== false
    const initVol = normalizeVolume(media.volume)
    const initRate = Math.max(0.25, Math.min(4, media.playbackRate ?? 1))
    this.lastAppliedMuted = initMuted
    this.lastAppliedVolume = initVol
    this.lastAppliedRate = initRate

    for (const item of resolved) {
      if (!item.url) continue
      const video = document.createElement("video")
      const idx = elements.length
      video.muted = initMuted
      video.volume = initVol / 100
      video.playbackRate = initRate
      video.playsInline = true
      video.preload = media.preload ? "auto" : "metadata"
      video.crossOrigin = "anonymous"

      video.addEventListener("loadeddata", () => {
        if (this.isDisposed()) return
        this.failedIndices.delete(idx)
        if (this.index !== idx) return
        if (this.preview && this.media.autoplay !== false) {
          void this.playActive()
        } else {
          video.currentTime = this.media.loopStart ?? 0
          this.uploadCurrent(performance.now(), true)
          this.pushRuntimeNow()
        }
      })
      video.addEventListener("error", () => {
        if (this.isDisposed()) return
        this.failedIndices.add(idx)
        if (this.index === idx) {
          void this.handleActiveError()
        }
      })
      video.addEventListener("play", () => {
        if (this.isDisposed() || this.index !== idx) return
        this.consecutiveErrors = 0
        this.failedIndices.delete(idx)
        this.emitEvent("mediaPlay")
        this.pushRuntimeNow()
      })
      video.addEventListener("pause", () => {
        if (this.isDisposed() || this.index !== idx || this.switching || video.ended) return
        this.emitEvent("mediaPause")
        this.pushRuntimeNow()
      })
      video.addEventListener("ended", () => {
        if (this.isDisposed() || this.index !== idx) return
        this.emitEvent("videoEnded")
        if (this.elements.length > 1) {
          void this.switchTo(this.index + 1)
          return
        }
        const m = this.media
        if (m.loop !== false) {
          this.endedStopped = false
          video.currentTime = m.loopStart ?? 0
          void this.playActive()
        } else {
          this.endedStopped = true
          this.pushRuntimeNow()
        }
      })

      elements.push(video)
      video.src = item.url
    }
    this.elements = elements
    if (!elements.length) return

    const hasRvfc = elements.some(
      (v) =>
        typeof (v as HTMLVideoElement & { requestVideoFrameCallback?: unknown })
          .requestVideoFrameCallback === "function",
    )

    const first = elements[0]!
    if (first.error) {
      this.failedIndices.add(0)
      void this.handleActiveError()
    } else if (first.readyState >= 2) {
      if (this.preview && media.autoplay !== false) void this.playActive()
      else {
        first.currentTime = media.loopStart ?? 0
        this.uploadCurrent(performance.now(), true)
        this.pushRuntimeNow()
      }
    }

    if (hasRvfc) {
      this.attachActiveFrameCallback()
    } else {
      this.requestLoop((now) => {
        this.uploadCurrent(now)
        this.pushRuntimeThrottled(now)
      })
    }
  }

  private attachActiveFrameCallback() {
    this.cancelActiveFrameCallback()
    const video = this.active
    if (!video || this.isDisposed()) return
    const rvfc = (video as HTMLVideoElement & { requestVideoFrameCallback?: (cb: () => void) => number })
      .requestVideoFrameCallback
    if (typeof rvfc !== "function") return
    const gen = this.rvfcGeneration
    const targetIdx = this.index
    this.rvfcVideo = video
    const cb = () => {
      if (this.isDisposed() || this.rvfcGeneration !== gen || this.index !== targetIdx) return
      this.consecutiveErrors = 0
      const now = performance.now()
      this.uploadCurrent(now)
      this.pushRuntimeThrottled(now)
      this.rvfcHandle = rvfc.call(video, cb)
    }
    this.rvfcHandle = rvfc.call(video, cb)
  }

  private pushRuntimeNow() {
    const video = this.active
    if (!video) return
    const now = performance.now()
    this.markRuntimePush(now)
    this.pushRuntime({
      playing: this.effectivePlaying,
      currentSec: Number.isFinite(video.currentTime) ? video.currentTime : 0,
      durationSec: Number.isFinite(video.duration) && video.duration > 0 ? video.duration : 0,
      muted: video.muted,
      volume: Math.round(video.volume * 100),
      index: this.index,
      fromIndex: this.fromIndex,
    })
  }

  private async handleActiveError() {
    if (this.isDisposed()) return
    const count = this.elements.length
    this.failedIndices.add(this.index)
    this.consecutiveErrors += 1
    if (count <= 1 || this.consecutiveErrors >= count || this.failedIndices.size >= count) {
      this.pushRuntimeNow()
      return
    }
    const looping = this.media.loop !== false
    for (let step = 1; step < count; step += 1) {
      const rawNext = this.index + step
      if (!looping && rawNext >= count) break
      const candidate = ((rawNext % count) + count) % count
      const el = this.elements[candidate]
      if (el && !el.error && !this.failedIndices.has(candidate)) {
        await this.switchTo(candidate, true)
        return
      }
      this.failedIndices.add(candidate)
    }
    this.pushRuntimeNow()
  }

  private get active(): HTMLVideoElement | null {
    return this.elements[this.index] ?? null
  }

  private get effectivePlaying(): boolean {
    if (this.worldReliefBaseUrl) return this.worldReliefPlaying
    const video = this.active
    if (!video) return this.proceduralPlaying
    return !video.paused && !video.ended
  }

  private uploadCurrent(now: number, force = false) {
    const video = this.active
    if (!video || !video.videoWidth || (!force && !this.shouldUploadFrame(now))) return
    this.uploadFrame(this.id, video, video.videoWidth, video.videoHeight, now)
  }

  private pushRuntimeThrottled(now: number) {
    if (!this.shouldPushRuntime(now)) return
    this.markRuntimePush(now)
    const video = this.active
    if (!video) return
    this.pushRuntime({
      playing: this.effectivePlaying,
      currentSec: Number.isFinite(video.currentTime) ? video.currentTime : 0,
      durationSec: Number.isFinite(video.duration) && video.duration > 0 ? video.duration : 0,
      muted: video.muted,
      volume: Math.round(video.volume * 100),
      index: this.index,
      fromIndex: this.fromIndex,
    })
  }

  private async playActive() {
    const video = this.active
    if (!video || this.isDisposed()) return
    const targetIdx = this.index
    if (video.error || this.failedIndices.has(targetIdx)) {
      await this.handleActiveError()
      return
    }
    try {
      await video.play()
      if (!this.isDisposed() && this.index === targetIdx) {
        this.consecutiveErrors = 0
        this.failedIndices.delete(targetIdx)
        this.uploadCurrent(performance.now())
        this.pushRuntimeNow()
      }
    } catch (err) {
      if (this.isDisposed() || this.index !== targetIdx) return
      const errName = err instanceof Error ? err.name : ""
      // Autoplay policy block (`NotAllowedError`) must not treat a healthy video as broken.
      if (errName === "NotAllowedError") {
        this.pushRuntimeNow()
        return
      }
      if (video.error || errName === "NotSupportedError" || errName === "MediaError") {
        await this.handleActiveError()
      }
    }
  }

  private async switchTo(index: number, fromError = false) {
    const count = this.elements.length
    if (count === 0 || this.isDisposed()) return
    const looping = this.media.loop !== false
    const clamped = looping ? ((index % count) + count) % count : Math.min(count - 1, Math.max(0, index))
    const next = clamped
    if (!looping && next === count - 1 && this.index === count - 1 && index > this.index) {
      // 非循环且已到末尾：不前进
      return
    }
    const prev = this.index
    const current = this.elements[prev]
    this.switching = true
    try {
      if (current && !current.paused) current.pause()
      this.fromIndex = prev
      this.index = next
    } finally {
      this.switching = false
    }
    if (!fromError) {
      this.consecutiveErrors = 0
    }
    const nextEl = this.elements[next]
    if (nextEl && (nextEl.error || this.failedIndices.has(next))) {
      await this.handleActiveError()
      return
    }
    if (nextEl) {
      try {
        nextEl.currentTime = 0
      } catch {
        // readyState 0 may reject seek until metadata loads
      }
    }
    this.emitEvent("pageChange")
    this.attachActiveFrameCallback()
    if (nextEl && nextEl.readyState >= 2) {
      this.uploadCurrent(performance.now(), true)
    }
    this.pushRuntimeNow()
    await this.playActive()
  }

  override setHidden(nextHidden: boolean) {
    if (this.hidden === nextHidden) return
    this.hidden = nextHidden
    if (this.worldReliefBaseUrl) return
    const video = this.active
    if (!video) return
    if (nextHidden) {
      this.hiddenWasPlaying = this.effectivePlaying
      if (!video.paused) video.pause()
      return
    }
    if (this.hiddenWasPlaying && !this.userPaused && !this.endedStopped) {
      this.hiddenWasPlaying = false
      if (this.media.playMode === "restart") {
        video.currentTime = this.media.loopStart ?? 0
      }
      void this.playActive()
    }
  }

  override applyConfig(media: MediaState, preview: boolean) {
    const prevAutoplay = this.media.autoplay !== false
    const prevLoopStart = this.media.loopStart ?? 0
    this.media = media
    this.preview = preview
    if (this.worldReliefBaseUrl) {
      const nextAutoplay = media.autoplay !== false
      const nextLoopStart = media.loopStart ?? 0
      if (nextAutoplay !== prevAutoplay) {
        if (nextAutoplay) {
          if (this.worldReliefEnded) {
            this.worldReliefTimeSec = this.clampWorldReliefLoopStart(media)
            this.worldReliefEnded = false
          }
          this.worldReliefPlaying = true
          this.worldReliefLastTickMs = performance.now()
          this.requestLoop((now) => this.tickWorldRelief(now))
          this.emitEvent("mediaPlay")
        } else {
          this.worldReliefPlaying = false
          this.stopLoop()
          this.emitEvent("mediaPause")
        }
      }
      if (nextLoopStart !== prevLoopStart && !this.worldReliefPlaying) {
        this.worldReliefTimeSec = this.clampWorldReliefLoopStart(media)
      }
      const nextUploadSig = this.worldReliefAppearanceSig(media)
      if (nextUploadSig !== this.worldReliefUploadSig && this.worldReliefImage) {
        this.uploadWorldReliefBase(performance.now())
      }
      this.pushWorldReliefRuntime()
      return
    }
    const nextMuted = media.muted !== false
    const nextVol = normalizeVolume(media.volume)
    const nextRate = Math.max(0.25, Math.min(4, media.playbackRate ?? 1))
    const mutedChanged = this.lastAppliedMuted !== nextMuted
    const volChanged = this.lastAppliedVolume !== nextVol
    const rateChanged = this.lastAppliedRate !== nextRate
    for (const video of this.elements) {
      if (mutedChanged) video.muted = nextMuted
      if (volChanged) video.volume = nextVol / 100
      if (rateChanged) video.playbackRate = nextRate
    }
    if (mutedChanged) this.lastAppliedMuted = nextMuted
    if (volChanged) this.lastAppliedVolume = nextVol
    if (rateChanged) this.lastAppliedRate = nextRate
    if (
      preview &&
      !this.hidden &&
      !this.userPaused &&
      !this.endedStopped &&
      media.autoplay !== false &&
      this.effectivePlaying === false &&
      this.elements.length
    ) {
      void this.playActive()
    }
    if (!preview && !this.effectivePlaying) {
      this.uploadCurrent(performance.now())
    }
  }

  override command(raw: string) {
    const parsed = parseCommand(raw)
    if (!parsed) return
    const { cmd, value } = parsed
    const media = this.media

    if (this.worldReliefBaseUrl) {
      switch (cmd) {
        case "toggle":
          if (this.worldReliefPlaying) {
            this.worldReliefPlaying = false
            this.stopLoop()
            this.emitEvent("mediaPause")
          } else {
            if (this.worldReliefEnded) {
              this.worldReliefTimeSec = this.clampWorldReliefLoopStart(media)
              this.worldReliefEnded = false
            }
            this.worldReliefPlaying = true
            this.worldReliefLastTickMs = performance.now()
            this.requestLoop((now) => this.tickWorldRelief(now))
            this.emitEvent("mediaPlay")
          }
          break
        case "play":
          if (!this.worldReliefPlaying) {
            if (this.worldReliefEnded) {
              this.worldReliefTimeSec = this.clampWorldReliefLoopStart(media)
              this.worldReliefEnded = false
            }
            this.worldReliefPlaying = true
            this.worldReliefLastTickMs = performance.now()
            this.requestLoop((now) => this.tickWorldRelief(now))
            this.emitEvent("mediaPlay")
          }
          break
        case "pause":
          if (this.worldReliefPlaying) {
            this.worldReliefPlaying = false
            this.stopLoop()
            this.emitEvent("mediaPause")
          }
          break
        case "restart":
          this.worldReliefTimeSec = media.playMode === "restart" ? 0 : this.clampWorldReliefLoopStart(media)
          this.worldReliefEnded = false
          this.worldReliefPlaying = true
          this.worldReliefLastTickMs = performance.now()
          this.requestLoop((now) => this.tickWorldRelief(now))
          this.emitEvent("mediaPlay")
          break
        case "seek": {
          const ratio = Math.min(1, Math.max(0, Number(value) || 0))
          this.worldReliefTimeSec = ratio * WORLD_RELIEF_CYCLE_SEC
          this.worldReliefEnded = false
          this.worldReliefLastTickMs = performance.now()
          break
        }
        case "mute":
        case "unmute":
        case "toggleMute": {
          const target = cmd === "mute" ? true : cmd === "unmute" ? false : !(media.muted !== false)
          this.media = { ...this.media, muted: target }
          break
        }
        case "volume": {
          const vol = normalizeVolume(value)
          this.media = {
            ...this.media,
            volume: vol,
            ...(vol > 0 && media.muted ? { muted: false } : {}),
          }
          break
        }
        default:
          break
      }
      this.pushWorldReliefRuntime()
      return
    }

    const procedural = Boolean(this.proceduralUrl)
    const video = this.active as HTMLVideoElement | null
    const duration = procedural
      ? getProceduralMediaDuration(this.proceduralUrl)
      : video && Number.isFinite(video.duration) ? video.duration : 0

    switch (cmd) {
      case "toggle":
        if (procedural) this.proceduralPlaying = !this.proceduralPlaying
        else if (this.effectivePlaying) {
          this.userPaused = true
          video?.pause()
        } else {
          this.userPaused = false
          this.endedStopped = false
          if (video && media.playMode === "restart") {
            video.currentTime = media.loopStart ?? 0
          }
          void this.playActive()
        }
        break
      case "play":
        if (procedural) this.proceduralPlaying = true
        else {
          this.userPaused = false
          this.endedStopped = false
          if (video && video.paused && media.playMode === "restart") {
            video.currentTime = media.loopStart ?? 0
          }
          void this.playActive()
        }
        break
      case "pause":
        this.userPaused = true
        if (procedural) this.proceduralPlaying = false
        else video?.pause()
        break
      case "stop":
        this.userPaused = true
        this.endedStopped = false
        if (procedural) {
          this.proceduralPlaying = false
          this.clockStart = performance.now()
        } else if (video) {
          video.pause()
          video.currentTime = 0
        }
        break
      case "restart":
        this.userPaused = false
        this.endedStopped = false
        if (procedural) this.clockStart = performance.now()
        else if (video) {
          video.currentTime = media.loopStart ?? 0
          void this.playActive()
        }
        break
      case "mute":
      case "unmute":
      case "toggleMute": {
        const target = cmd === "mute" ? true : cmd === "unmute" ? false : !(video?.muted ?? media.muted !== false)
        if (procedural) this.media = { ...media, muted: target }
        else for (const item of this.elements) item.muted = target
        this.media = { ...this.media, muted: target }
        break
      }
      case "seek": {
        const ratio = Math.min(1, Math.max(0, Number(value) || 0))
        this.endedStopped = false
        if (procedural) {
          const dur = Math.max(0.1, duration)
          this.clockStart = performance.now() - (ratio * dur * 1000)
        } else if (video) video.currentTime = ratio * duration
        break
      }
      case "seekSec": {
        const rawSec = Number(value)
        const sec = Number.isFinite(rawSec) ? Math.max(0, duration > 0 ? Math.min(duration, rawSec) : rawSec) : 0
        this.endedStopped = false
        if (procedural) {
          this.clockStart = performance.now() - sec * 1000
        } else if (video) {
          video.currentTime = sec
        }
        break
      }

      case "volume": {
        const vol = normalizeVolume(value)
        this.media = { ...this.media, volume: vol }
        for (const item of this.elements) item.volume = vol / 100
        if (vol > 0 && (video?.muted ?? media.muted)) {
          this.media = { ...this.media, muted: false }
          for (const item of this.elements) item.muted = false
        }
        break
      }
      case "prev":
        this.endedStopped = false
        void this.switchTo(this.index - 1)
        break
      case "next":
        this.endedStopped = false
        void this.switchTo(this.index + 1)
        break
      case "goto":
        this.endedStopped = false
        void this.switchTo(Math.max(0, Math.trunc(Number(value) || 0)))
        break
    }
    // DEF-VID-12: read currentTime AFTER executing cmd so seek/stop/restart push updated time immediately.
    const current = procedural
      ? ((performance.now() - this.clockStart) / 1000) % Math.max(0.1, duration)
      : video && Number.isFinite(video.currentTime) ? video.currentTime : 0
    this.pushRuntime({
      playing: procedural ? this.proceduralPlaying : this.effectivePlaying,
      currentSec: current,
      durationSec: duration,
      muted: video ? video.muted : this.media.muted !== false,
      volume: video ? Math.round(video.volume * 100) : normalizeVolume(this.media.volume),
      index: this.index,
      fromIndex: this.fromIndex,
    })
  }

  public override dispose() {
    this.cancelActiveFrameCallback()
    this.worldReliefBaseUrl = ""
    this.worldReliefImage = null
    this.worldReliefPlaying = false
    for (const video of this.elements) {
      video.pause()
      video.removeAttribute("src")
      video.load()
    }
    this.elements = []
    super.dispose()
  }
}

// ---------------------------------------------------------------------------
// 轮播图：多槽位图片 + 600ms 平移/翻转过渡状态机
// ---------------------------------------------------------------------------

class CarouselDecoder extends MediaDecoder {
  private transitionStart = 0
  private lastSwitch = 0
  private playedOnce = false
  private count = 0

  protected override async start() {
    const urls = (this.media.srcs ?? []).slice(0, 24)
    this.count = urls.length
    const resolved = await Promise.all(urls.map((src) => resolveSource(src)))
    if (this.isDisposed()) {
      for (const item of resolved) item.revoke?.()
      return
    }
    this.setRevokes(resolved.flatMap((item) => (item.revoke ? [item.revoke] : [])))
    for (let i = 0; i < resolved.length; i++) {
      const url = resolved[i]!.url
      if (!url) continue
      const image = new Image()
      if (!url.startsWith("data:") && !url.startsWith("blob:")) image.crossOrigin = "anonymous"
      const slot = `${this.id}::slide:${i}`
      void new Promise<void>((resolve) => {
        image.onload = () => resolve()
        image.onerror = () => resolve()
        image.src = url
      }).then(() => {
        if (this.isDisposed() || !image.naturalWidth) return
        this.uploadFrame(slot, image, image.naturalWidth, image.naturalHeight, performance.now())
      })
    }
    if (this.media.prevArrowSrc) void this.uploadArrow(this.media.prevArrowSrc, "prev")
    if (this.media.nextArrowSrc) void this.uploadArrow(this.media.nextArrowSrc, "next")
    this.lastSwitch = performance.now()
    this.requestLoop((now) => this.tick(now))
    this.pushRuntime({
      playing: true,
      currentSec: 0,
      durationSec: 0,
      muted: true,
      volume: 100,
      index: 0,
      fromIndex: 0,
      transition: -1,
    })
  }

  private async uploadArrow(src: string, slot: "prev" | "next") {
    const resolved = await resolveSource(src)
    if (this.isDisposed() || !resolved.url) return
    if (resolved.revoke) this.setRevokes([...this.revokes, resolved.revoke])
    const image = new Image()
    if (!resolved.url.startsWith("data:") && !resolved.url.startsWith("blob:")) image.crossOrigin = "anonymous"
    await new Promise<void>((resolve) => {
      image.onload = () => resolve()
      image.onerror = () => resolve()
      image.src = resolved.url
    })
    if (this.isDisposed() || !image.naturalWidth) return
    this.uploadFrame(`${this.id}::arrow:${slot}`, image, image.naturalWidth, image.naturalHeight, performance.now())
  }

  private tick(now: number) {
    const media = this.media
    const count = this.count
    if (count <= 1 || !this.preview) return
    const intervalMs = Math.max(0.1, media.interval ?? 3) * 1000
    const looping = media.animLoop !== false
    const animOn = media.playAnimation !== false && count > 1

    if (!this.transitionActive(now) && animOn && !(this.playedOnce && !looping)
      && now - this.lastSwitch >= intervalMs) {
      const next = (this.index + 1) % count
      if (next === 0 && !looping) {
        this.playedOnce = true
        this.lastSwitch = now
      } else {
        this.fromIndex = this.index
        this.index = next
        this.lastSwitch = now
        this.playedOnce = false
        this.transitionStart = now
        this.emitEvent("carouselImageShow", { index: this.index })
      }
    }

    if (this.transitionActive(now)) {
      const raw = Math.min(1, Math.max(0, (now - this.transitionStart) / CAROUSEL_TRANSITION_MS))
      const eased = easeValue(raw, "easeInOut")
      if (raw < 1) {
        this.pushRuntime({
          playing: true,
          currentSec: 0,
          durationSec: 0,
          muted: true,
          volume: 100,
          index: this.index,
          fromIndex: this.fromIndex,
          transition: eased,
        })
      } else {
        this.pushRuntime({
          playing: true,
          currentSec: 0,
          durationSec: 0,
          muted: true,
          volume: 100,
          index: this.index,
          fromIndex: this.fromIndex,
          transition: -1,
        })
      }
    }
  }

  private transitionActive(now: number): boolean {
    return this.transitionStart > 0 && now - this.transitionStart < CAROUSEL_TRANSITION_MS
  }

  private stepTo(delta: number, animate: boolean) {
    const count = this.count
    if (count <= 1 || !delta) return
    const from = this.index
    const next = ((from + delta) % count + count) % count
    if (next === from) return
    this.fromIndex = from
    this.index = next
    this.lastSwitch = performance.now()
    this.playedOnce = false
    this.transitionStart = animate && this.media.playAnimation !== false ? performance.now() : 0
    this.emitEvent("carouselImageShow", { index: this.index })
    this.pushRuntime({
      playing: true,
      currentSec: 0,
      durationSec: 0,
      muted: true,
      volume: 100,
      index: this.index,
      fromIndex: this.fromIndex,
      transition: this.transitionStart ? 0 : -1,
    })
  }

  override applyConfig(media: MediaState, preview: boolean) {
    this.media = media
    this.preview = preview
  }

  private emitImageClick() {
    const total = this.count || (this.media.srcs?.length ?? 0)
    if (total <= 0) return
    const idx = ((this.index % total) + total) % total
    this.emitEvent("carouselImageClick", {
      index: idx,
      src: this.media.srcs?.[idx] ?? "",
    })
  }

  override command(raw: string) {
    const parsed = parseCommand(raw)
    if (!parsed) return
    const { cmd, value } = parsed
    switch (cmd) {
      case "toggle":
      case "play":
      case "pause":
        break
      case "imageClick":
        this.emitImageClick()
        break
      case "prev":
        this.stepTo(-1, true)
        break
      case "next":
        this.stepTo(1, true)
        break
      case "step":
        this.stepTo(Math.trunc(Number(value) || 0), true)
        break
      case "goto": {
        const count = this.count
        const target = Math.min(count - 1, Math.max(0, Math.trunc(Number(value) || 0)))
        if (count > 1 && target !== this.index) {
          this.fromIndex = this.index
          this.index = target
          this.lastSwitch = performance.now()
          this.transitionStart = this.media.playAnimation !== false ? performance.now() : 0
          this.emitEvent("carouselImageShow", { index: this.index })
          this.pushRuntime({
            playing: true,
            currentSec: 0,
            durationSec: 0,
            muted: true,
            volume: 100,
            index: this.index,
            fromIndex: this.fromIndex,
            transition: this.transitionStart ? 0 : -1,
          })
        }
        break
      }
      case "switchSlide": {
        if (value === "next") this.stepTo(1, true)
        else if (value === "prev") this.stepTo(-1, true)
        else {
          const count = this.count
          const rawIdx = Number(value)
          const target = Number.isFinite(rawIdx) ? Math.min(count - 1, Math.max(0, Math.trunc(rawIdx))) : this.index + 1
          if (count > 1) {
            if (target === this.index) this.stepTo(1, true)
            else this.stepTo(target - this.index, true)
          }
        }
        break
      }
    }
  }
}

// ---------------------------------------------------------------------------
// 音频：HTMLAudioElement + 胶囊状态推送
// ---------------------------------------------------------------------------

class AudioDecoder extends MediaDecoder {
  private audio: HTMLAudioElement | null = null
  private pendingStart = false
  private lastNodeCheckSec = -1
  private userPaused = false
  private hiddenWasPlaying = false
  private lastAppliedMuted: boolean | undefined
  private lastAppliedVolume: number | undefined
  private lastAppliedRate: number | undefined

  private checkAudioNodes(curSec: number, playing: boolean) {
    if (!playing) return
    const nodes = this.media.audioNodes
    if (!nodes?.length) {
      this.lastNodeCheckSec = curSec
      return
    }
    const prev = this.lastNodeCheckSec
    this.lastNodeCheckSec = curSec
    const startOffset = Math.max(0, Number(this.media.startTime) || 0)
    for (const node of nodes) {
      const target = Math.max(0, Number(node.timeSec) || 0)
      // DEF-AUD-10: do not fire a 0s audio node spuriously when playback starts at startTime > 0.
      const hitAtStart = prev < 0 && target === 0 && startOffset <= 0 && curSec >= 0
      const crossed = prev >= 0 && prev < target && curSec >= target
      if (hitAtStart || crossed) {
        this.emitEvent("audioNodeReached", {
          nodeId: node.id,
          nodeName: node.name,
          timeSec: target,
        })
      }
    }
  }

  protected override async start() {
    const src = this.media.srcs?.[0] ?? ""
    if (!src) return
    const resolved = await resolveSource(src)
    if (this.isDisposed()) {
      resolved.revoke?.()
      return
    }
    this.setRevokes(resolved.revoke ? [resolved.revoke] : [])
    if (!resolved.url) return
    const audio = new Audio(resolved.url)
    const initMuted = this.media.muted === true
    const initVol = normalizeVolume(this.media.volume)
    const initRate = Math.max(0.25, Math.min(4, this.media.playbackRate ?? 1))
    this.lastAppliedMuted = initMuted
    this.lastAppliedVolume = initVol
    this.lastAppliedRate = initRate
    this.userPaused = false
    audio.muted = initMuted
    audio.volume = initVol / 100
    audio.playbackRate = initRate
    if (this.media.startTime) audio.currentTime = this.media.startTime
    this.audio = audio
    this.lastNodeCheckSec = -1
    this.requestLoop((now) => {
      if (!this.audio) return
      const curSec = Number.isFinite(this.audio.currentTime) ? this.audio.currentTime : 0
      const playing = !this.audio.paused && !this.audio.ended
      this.checkAudioNodes(curSec, playing)
      if (this.shouldPushRuntime(now)) {
        this.markRuntimePush(now)
        this.pushRuntime({
          playing,
          currentSec: curSec,
          durationSec: Number.isFinite(this.audio.duration) && this.audio.duration > 0 ? this.audio.duration : 0,
          muted: this.audio.muted,
          volume: Math.round(this.audio.volume * 100),
        })
      }
    })
    if (this.preview && this.media.autoplay !== false) {
      this.pendingStart = true
      audio.addEventListener("canplay", () => {
        if (this.pendingStart) {
          void audio.play().catch(() => {
            this.emitEvent("audioAutoplayBlocked")
          })
        }
        this.pendingStart = false
      }, { once: true })
    }
    // 播放态事件（mediaPlay/mediaPause/videoEnded）+ 循环回绕：音频 loop=true 播完回到 开始时间
    this.bindMediaEvents(audio, () => {
      if (this.isDisposed()) return
      this.lastNodeCheckSec = -1
      if (this.media.loop !== false) {
        audio.currentTime = this.media.startTime ?? 0
        void audio.play().catch(() => {})
      }
    })
  }

  override setHidden(nextHidden: boolean) {
    if (this.hidden === nextHidden) return
    this.hidden = nextHidden
    const audio = this.audio
    if (!audio) return
    if (nextHidden) {
      this.hiddenWasPlaying = !audio.paused && !audio.ended
      if (!audio.paused) audio.pause()
      return
    }
    if (this.hiddenWasPlaying && !this.userPaused) {
      this.hiddenWasPlaying = false
      if (this.media.playMode === "restart") {
        audio.currentTime = this.media.startTime ?? 0
        this.lastNodeCheckSec = -1
      }
      void audio.play().catch(() => {
        this.emitEvent("audioAutoplayBlocked")
      })
    }
  }

  override applyConfig(media: MediaState, preview: boolean) {
    this.media = media
    this.preview = preview
    if (!this.audio) return
    const nextMuted = media.muted === true
    const nextVol = normalizeVolume(media.volume)
    const nextRate = Math.max(0.25, Math.min(4, media.playbackRate ?? 1))
    if (this.lastAppliedMuted !== nextMuted) {
      this.audio.muted = nextMuted
      this.lastAppliedMuted = nextMuted
    }
    if (this.lastAppliedVolume !== nextVol) {
      this.audio.volume = nextVol / 100
      this.lastAppliedVolume = nextVol
    }
    if (this.lastAppliedRate !== nextRate) {
      this.audio.playbackRate = nextRate
      this.lastAppliedRate = nextRate
    }
  }

  override command(raw: string) {
    const parsed = parseCommand(raw)
    if (!parsed || !this.audio) return
    const { cmd, value } = parsed
    const audio = this.audio
    switch (cmd) {
      case "toggle":
        if (audio.paused) {
          this.userPaused = false
          if (this.media.playMode === "restart") {
            audio.currentTime = this.media.startTime ?? 0
            this.lastNodeCheckSec = -1
          }
          void audio.play().catch(() => {
            this.emitEvent("audioAutoplayBlocked")
          })
        } else {
          this.userPaused = true
          audio.pause()
        }
        break
      case "play":
        if (audio.paused) {
          this.userPaused = false
          if (this.media.playMode === "restart") {
            audio.currentTime = this.media.startTime ?? 0
            this.lastNodeCheckSec = -1
          }
          void audio.play().catch(() => {
            this.emitEvent("audioAutoplayBlocked")
          })
        }
        break
      case "pause":
        this.userPaused = true
        audio.pause()
        break
      case "stop":
        this.userPaused = true
        audio.pause()
        audio.currentTime = this.media.startTime ?? 0
        this.lastNodeCheckSec = -1
        break
      case "restart":
        this.userPaused = false
        audio.currentTime = this.media.startTime ?? 0
        this.lastNodeCheckSec = -1
        void audio.play().catch(() => {})
        break
      case "mute":
      case "unmute":
      case "toggleMute":
        audio.muted = cmd === "mute" ? true : cmd === "unmute" ? false : !audio.muted
        break
      case "seek": {
        const nextSec = (Math.min(1, Math.max(0, Number(value) || 0))) * (Number.isFinite(audio.duration) ? audio.duration : 0)
        audio.currentTime = nextSec
        this.lastNodeCheckSec = nextSec
        break
      }
      case "seekSec": {
        const rawSec = Number(value)
        const dur = Number.isFinite(audio.duration) && audio.duration > 0 ? audio.duration : Infinity
        const nextSec = Number.isFinite(rawSec) ? Math.min(dur, Math.max(0, rawSec)) : 0
        audio.currentTime = nextSec
        this.lastNodeCheckSec = nextSec
        break
      }
      case "volume": {
        const vol = normalizeVolume(value)
        audio.volume = vol / 100
        if (vol > 0 && audio.muted) audio.muted = false
        break
      }
      case "prev":
      case "next":
      case "step":
      case "goto":
        break
    }
  }

  public override dispose() {
    this.audio?.pause()
    this.audio = null
    super.dispose()
  }
}

// ---------------------------------------------------------------------------
// 监控：HLS (hls.js) / FLV (mpegts.js)；RTSP/RTMP 浏览器无法实播（占位）
// ---------------------------------------------------------------------------

/** 浏览器 H.265 (HEVC) 硬解能力探测（data-wind 同款）。 */
function supportsBrowserHevc(): boolean {
  const codecs = [
    'video/mp4; codecs="hvc1.1.6.L93.B0"',
    'video/mp4; codecs="hev1.1.6.L93.B0"',
    'video/mp4; codecs="hvc1"',
  ]
  if (typeof MediaSource !== "undefined" && typeof MediaSource.isTypeSupported === "function") {
    if (codecs.some((codec) => {
      try { return MediaSource.isTypeSupported(codec) } catch { return false }
    })) return true
  }
  const video = document.createElement("video")
  if (typeof video.canPlayType === "function") {
    if (codecs.some((codec) => {
      try { return Boolean(video.canPlayType(codec)) } catch { return false }
    })) return true
  }
  return false
}

class MonitorDecoder extends MediaDecoder {
  private video: HTMLVideoElement | null = null
  private hls: { destroy(): void } | null = null
  private player: { destroy(): void; unload?(): void } | null = null
  private destroyTimer: ReturnType<typeof setTimeout> | null = null
  private loadTimeoutTimer: ReturnType<typeof setTimeout> | null = null
  private hiddenSinceMs: number | null = null
  private streamActive = false
  private receivedFirstFrame = false
  private startGeneration = 0
  private uploadedNatural = false
  private lastAppliedMuted: boolean | undefined
  private lastAppliedVolume: number | undefined

  private unsupported(): boolean {
    const h265Blocked = this.media.h265 === true && !supportsBrowserHevc()
    const browserCannotPlay = this.media.protocol === "rtsp" || this.media.protocol === "rtmp"
      || (this.media.protocol === "flv" && this.media.srcs?.[0]?.startsWith("rtmp://") === true)
    return h265Blocked || browserCannotPlay
  }

  private clearDestroyTimer() {
    if (this.destroyTimer !== null) {
      clearTimeout(this.destroyTimer)
      this.destroyTimer = null
    }
  }

  private clearLoadTimeout() {
    if (this.loadTimeoutTimer !== null) {
      clearTimeout(this.loadTimeoutTimer)
      this.loadTimeoutTimer = null
    }
  }

  private markFirstFrame() {
    if (this.receivedFirstFrame) return
    this.receivedFirstFrame = true
    this.clearLoadTimeout()
  }

  private armLoadTimeout(gen: number) {
    this.clearLoadTimeout()
    const rawTimeout = Number(this.media.loadTimeout ?? 5)
    const timeoutSec = Number.isFinite(rawTimeout) && rawTimeout > 0 ? Math.max(0.1, Math.min(120, rawTimeout)) : 5
    this.loadTimeoutTimer = setTimeout(() => {
      this.loadTimeoutTimer = null
      if (this.isDisposed() || gen !== this.startGeneration || this.receivedFirstFrame) return
      const url = this.media.srcs?.[0] ?? ""
      this.teardownStream()
      this.emitEvent("monitorLoadTimeout", { url, timeoutSec })
    }, timeoutSec * 1000)
  }

  private scheduleDestroy(remainingMs?: number) {
    this.clearDestroyTimer()
    if (!this.streamActive) return
    const rawDelay = Number(this.media.destroyDelay ?? 20)
    const defaultMs = Number.isFinite(rawDelay) ? Math.max(0, Math.min(3600, rawDelay)) * 1000 : 20_000
    const delayMs = remainingMs !== undefined ? Math.max(0, remainingMs) : defaultMs
    if (delayMs <= 0) {
      this.teardownStream()
      this.emitEvent("monitorStreamDestroyed", { reason: "hidden" })
      return
    }
    this.destroyTimer = setTimeout(() => {
      this.destroyTimer = null
      if (
        this.isDisposed() ||
        !this.streamActive ||
        !this.hidden ||
        this.media.keepStreamWhenHidden === true
      ) {
        return
      }
      this.teardownStream()
      this.emitEvent("monitorStreamDestroyed", { reason: "hidden" })
    }, delayMs)
  }

  private teardownStream() {
    this.startGeneration += 1
    this.clearDestroyTimer()
    this.clearLoadTimeout()
    this.stopLoop()
    this.proceduralPlaying = false
    this.proceduralUrl = ""
    this.streamActive = false
    this.receivedFirstFrame = false
    this.uploadedNatural = false
    this.hls?.destroy()
    this.hls = null
    this.player?.unload?.()
    this.player?.destroy()
    this.player = null
    if (this.video) {
      this.video.pause()
      this.video.removeAttribute("src")
      this.video.load()
      this.video = null
    }
    for (const revoke of this.revokes) {
      try { revoke() } catch { /* ignore */ }
    }
    this.revokes = []
    this.pushRuntime({
      playing: false,
      currentSec: 0,
      durationSec: 0,
      muted: this.media.muted !== false,
      volume: normalizeVolume(this.media.volume),
    })
  }

  protected override async start() {
    if (this.hidden && this.media.keepStreamWhenHidden !== true) {
      this.hiddenSinceMs = Date.now()
      this.pushRuntime({
        playing: false,
        currentSec: 0,
        durationSec: 0,
        muted: this.media.muted !== false,
        volume: normalizeVolume(this.media.volume),
      })
      return
    }
    await this.startStream()
  }

  private async startStream() {
    const gen = ++this.startGeneration
    this.clearLoadTimeout()
    this.receivedFirstFrame = false
    this.uploadedNatural = false
    const src = this.media.srcs?.[0] ?? ""
    if (src && isProceduralMediaSample(src)) {
      this.streamActive = true
      this.receivedFirstFrame = true
      this.startProcedural()
      return
    }
    if (this.unsupported() || !src) {
      // 引擎侧按协议绘制占位文案；此解码器保持惰性
      this.streamActive = false
      this.pushRuntime({
        playing: false, currentSec: 0, durationSec: 0,
        muted: this.media.muted !== false, volume: normalizeVolume(this.media.volume),
      })
      return
    }
    this.streamActive = true
    this.armLoadTimeout(gen)
    const url = await this.prepare(gen)
    if (!url || this.isDisposed() || gen !== this.startGeneration) return
    await this.attach(url, gen)
  }

  private async prepare(gen: number): Promise<string | undefined> {
    const src = this.media.srcs?.[0] ?? ""
    if (!src) return undefined
    const resolved = await resolveSource(src)
    if (this.isDisposed() || gen !== this.startGeneration) {
      resolved.revoke?.()
      return undefined
    }
    this.setRevokes(resolved.revoke ? [resolved.revoke] : [])
    if (!resolved.url || typeof document === "undefined") return undefined
    const video = document.createElement("video")
    const initMuted = this.media.muted !== false
    const initVol = normalizeVolume(this.media.volume)
    this.lastAppliedMuted = initMuted
    this.lastAppliedVolume = initVol
    video.muted = initMuted
    video.volume = initVol / 100
    video.playsInline = true
    video.crossOrigin = "anonymous"
    this.video = video
    this.bindMediaEvents(video)
    const checkFirstFrame = () => {
      if (this.isDisposed() || gen !== this.startGeneration) return
      if (video.videoWidth > 0) this.markFirstFrame()
    }
    video.addEventListener("loadedmetadata", checkFirstFrame)
    video.addEventListener("loadeddata", checkFirstFrame)
    video.addEventListener("playing", checkFirstFrame)
    if (video.readyState >= 2 && video.videoWidth > 0) {
      this.markFirstFrame()
    }
    if (typeof HTMLVideoElement !== "undefined" && "requestVideoFrameCallback" in HTMLVideoElement.prototype) {
      const cb = () => {
        if (this.isDisposed() || gen !== this.startGeneration || this.video !== video) return
        this.uploadCurrent(performance.now())
        video.requestVideoFrameCallback(cb)
      }
      video.requestVideoFrameCallback(cb)
    } else if (typeof requestAnimationFrame === "function") {
      this.requestLoop((now) => this.uploadCurrent(now))
    }
    return resolved.url
  }

  private async attach(url: string, gen: number) {
    const media = this.media
    const noBuffer = media.noBuffer !== false
    if (media.protocol === "flv") {
      try {
        const mpegts = (await import("mpegts.js")).default
        if (this.isDisposed() || gen !== this.startGeneration || !this.video) return
        if (mpegts.getFeatureList().mseLivePlayback) {
          const player = mpegts.createPlayer(
            { type: "flv", isLive: true, url },
            noBuffer
              ? { enableStashBuffer: false, liveBufferLatencyChasing: true }
              : {},
          )
          player.attachMediaElement(this.video)
          player.load()
          this.player = player as unknown as { destroy(): void; unload?(): void }
          void this.video.play().catch(() => {})
        }
      } catch { /* mpegts 加载失败按占位/超时处理 */ }
      return
    }
    // HLS（含内置示例之外的 m3u8 网络源）
    try {
      const { default: Hls } = await import("hls.js")
      if (this.isDisposed() || gen !== this.startGeneration || !this.video) return
      if (Hls.isSupported()) {
        const hls = new Hls(noBuffer
          ? { lowLatencyMode: true, liveSyncDurationCount: 1, maxBufferLength: 4 }
          : {})
        hls.loadSource(url)
        hls.attachMedia(this.video)
        this.hls = hls
        void this.video.play().catch(() => {})
      } else if (this.video.canPlayType("application/vnd.apple.mpegurl")) {
        this.video.src = url
        void this.video.play().catch(() => {})
      }
    } catch { /* hls.js 加载失败按占位/超时处理 */ }
  }

  private uploadCurrent(now: number) {
    const video = this.video
    if (!video || !video.videoWidth || !this.shouldUploadFrame(now)) return
    this.markFirstFrame()
    if (!this.uploadedNatural) {
      this.uploadedNatural = true
      this.emitNaturalSize(video.videoWidth, video.videoHeight)
    }
    // 限制视频分辨率：按 monitorScaleW/H（H=-1 按比例）降采样上传
    let w = video.videoWidth
    let h = video.videoHeight
    if (this.media.limitResolution === true) {
      const maxW = this.media.monitorScaleW ?? 1920
      const maxH = this.media.monitorScaleH ?? -1
      const scaleH = maxH > 0 ? maxH / h : 1
      const scale = Math.min(1, maxW / w, scaleH)
      w = Math.max(2, Math.round(w * scale))
      h = Math.max(2, Math.round(h * scale))
    }
    this.uploadFrame(this.id, video, w, h, now)
    if (this.shouldPushRuntime(now)) {
      this.markRuntimePush(now)
      this.pushRuntime({
        playing: !video.paused && !video.ended,
        currentSec: Number.isFinite(video.currentTime) ? video.currentTime : 0,
        durationSec: 0,
        muted: video.muted,
        volume: Math.round(video.volume * 100),
      })
    }
  }

  override setHidden(nextHidden: boolean) {
    if (nextHidden === this.hidden) return
    this.hidden = nextHidden
    if (nextHidden) {
      this.hiddenSinceMs = Date.now()
      if (this.media.keepStreamWhenHidden === true) {
        this.clearDestroyTimer()
      } else {
        this.scheduleDestroy()
      }
    } else {
      this.hiddenSinceMs = null
      this.clearDestroyTimer()
      if (!this.streamActive && !this.unsupported() && (this.media.srcs?.[0]?.trim())) {
        void this.startStream()
      }
    }
  }

  override applyConfig(media: MediaState, preview: boolean) {
    const prevKeep = this.media.keepStreamWhenHidden === true
    const prevDelay = this.media.destroyDelay ?? 20
    const prevTimeout = this.media.loadTimeout ?? 5
    this.media = media
    this.preview = preview
    if (this.video) {
      const nextMuted = media.muted !== false
      const nextVol = normalizeVolume(media.volume)
      if (this.lastAppliedMuted !== nextMuted) {
        this.video.muted = nextMuted
        this.lastAppliedMuted = nextMuted
      }
      if (this.lastAppliedVolume !== nextVol) {
        this.video.volume = nextVol / 100
        this.lastAppliedVolume = nextVol
      }
    }
    if (this.hidden) {
      if (media.keepStreamWhenHidden === true) {
        this.clearDestroyTimer()
        if (!this.streamActive && !this.unsupported() && (media.srcs?.[0]?.trim())) {
          void this.startStream()
        }
      } else if (prevKeep) {
        this.hiddenSinceMs = Date.now()
        this.scheduleDestroy()
      } else if ((media.destroyDelay ?? 20) !== prevDelay && this.streamActive) {
        const rawDelay = Number(media.destroyDelay ?? 20)
        const totalMs = Number.isFinite(rawDelay) ? Math.max(0, Math.min(3600, rawDelay)) * 1000 : 20_000
        const elapsed = this.hiddenSinceMs !== null ? Math.max(0, Date.now() - this.hiddenSinceMs) : 0
        this.scheduleDestroy(totalMs - elapsed)
      }
    } else if (
      this.streamActive &&
      !this.receivedFirstFrame &&
      (media.loadTimeout ?? 5) !== prevTimeout
    ) {
      this.armLoadTimeout(this.startGeneration)
    }
  }

  override command(raw: string) {
    const parsed = parseCommand(raw)
    if (!parsed || !this.video) return
    const { cmd } = parsed
    switch (cmd) {
      case "toggle":
        if (this.video.paused) void this.video.play().catch(() => {})
        else this.video.pause()
        break
      case "play":
        if (this.video.paused) void this.video.play().catch(() => {})
        break
      case "pause":
        this.video.pause()
        break
      case "mute":
      case "unmute":
      case "toggleMute":
        this.video.muted = cmd === "mute" ? true : cmd === "unmute" ? false : !this.video.muted
        break
      case "volume": {
        const vol = normalizeVolume(parsed.value)
        this.video.volume = vol / 100
        if (vol > 0 && this.video.muted) this.video.muted = false
        break
      }
      default:
        break
    }
  }

  public override dispose() {
    this.clearDestroyTimer()
    this.clearLoadTimeout()
    this.startGeneration += 1
    this.streamActive = false
    this.hls?.destroy()
    this.hls = null
    this.player?.unload?.()
    this.player?.destroy()
    this.player = null
    this.video?.pause()
    this.video?.removeAttribute("src")
    this.video?.load()
    this.video = null
    super.dispose()
  }
}

// ---------------------------------------------------------------------------
// 基础 PDF：pdfjs-dist 栅格化当前页上传；加载失败走内置白皮书 Canvas 兜底
// ---------------------------------------------------------------------------

type PdfJsModule = {
  GlobalWorkerOptions: { workerSrc: string }
  getDocument(src: { data: ArrayBuffer }): {
    promise: Promise<{
      numPages: number
      getPage(n: number): Promise<{
        getViewport(opts: { scale: number }): { width: number; height: number }
        render(opts: { canvasContext: CanvasRenderingContext2D; viewport: unknown }): { promise: Promise<void> }
      }>
    }>
  }
}

let pdfjsModulePromise: Promise<PdfJsModule | null> | null = null

async function loadPdfJs(): Promise<PdfJsModule | null> {
  if (!pdfjsModulePromise) {
    pdfjsModulePromise = (async () => {
      try {
        const pdfjs = await import("pdfjs-dist")
        const workerUrl = (await import("pdfjs-dist/build/pdf.worker.min.mjs?url")).default
        pdfjs.GlobalWorkerOptions.workerSrc = workerUrl
        return pdfjs as unknown as PdfJsModule
      } catch {
        return null
      }
    })()
  }
  return pdfjsModulePromise
}

class PdfDecoder extends MediaDecoder {
  private doc: Awaited<ReturnType<PdfJsModule["getDocument"]>["promise"]> | null = null
  private renderSeq = 0
  private page = 1
  private pages = 0
  private lastButtonSpriteSig = ""

  private uploadPdfTextSprite(
    slot: string,
    text: string,
    width: number,
    height: number,
    bf: NonNullable<MediaState["buttonFont"]>,
  ) {
    const instance = this.host()
    if (!instance || this.isDisposed() || typeof document === "undefined") return
    const canvas = document.createElement("canvas")
    canvas.width = width
    canvas.height = height
    const ctx = canvas.getContext("2d", { willReadFrequently: true })
    if (!ctx) return
    const cssFamily = resolvePdfCssFontFamily(bf.family)
    const rawSize = Number.isFinite(bf.size) ? Math.max(8, Math.min(72, bf.size)) : 30
    const px = Math.max(12, Math.min(height * 0.72, Math.round(rawSize * 1.4)))
    const weight = bf.bold ? "700" : "400"
    const style = bf.italic ? "italic" : "normal"
    ctx.clearRect(0, 0, width, height)
    ctx.font = `${style} ${weight} ${px}px ${cssFamily}`
    ctx.fillStyle = bf.color || "#ffffff"
    ctx.textAlign = "center"
    ctx.textBaseline = "middle"
    const cx = width / 2
    const cy = height / 2
    ctx.fillText(text, cx, cy)
    if (bf.underline || bf.strike) {
      const measuredW = Math.min(width - 8, Math.max(px * 0.6, ctx.measureText(text).width || px * text.length * 0.6))
      ctx.strokeStyle = bf.color || "#ffffff"
      ctx.lineWidth = Math.max(1.5, px * 0.06)
      if (bf.underline) {
        const y = Math.min(height - 2, cy + px * 0.44)
        ctx.beginPath()
        ctx.moveTo(cx - measuredW / 2, y)
        ctx.lineTo(cx + measuredW / 2, y)
        ctx.stroke()
      }
      if (bf.strike) {
        ctx.beginPath()
        ctx.moveTo(cx - measuredW / 2, cy)
        ctx.lineTo(cx + measuredW / 2, cy)
        ctx.stroke()
      }
    }
    const imgData = ctx.getImageData(0, 0, width, height)
    instance.registerImage(
      `${this.id}::pdf:${slot}`,
      new Uint8Array(imgData.data.buffer, imgData.data.byteOffset, imgData.data.byteLength),
      width,
      height,
    )
  }

  private syncPdfButtonSprites() {
    if (this.isDisposed() || typeof document === "undefined" || !this.host()) return
    const bf = this.media.buttonFont ?? {
      family: "",
      size: 30,
      color: "#ffffff",
      bold: false,
      italic: false,
      underline: false,
      strike: false,
    }
    const btnSize = Math.max(16, Math.min(120, Number(this.media.pdfButtonSize ?? 30) || 30))
    const sig = JSON.stringify([
      bf.family ?? "",
      bf.size ?? 30,
      bf.color ?? "#ffffff",
      bf.bold === true,
      bf.italic === true,
      bf.underline === true,
      bf.strike === true,
      btnSize,
      this.page,
      this.pages,
    ])
    if (sig === this.lastButtonSpriteSig) return
    this.lastButtonSpriteSig = sig
    const btnEdge = Math.max(48, Math.min(160, Math.round(btnSize * 2)))
    this.uploadPdfTextSprite("prev", "<", btnEdge, btnEdge, bf)
    this.uploadPdfTextSprite("next", ">", btnEdge, btnEdge, bf)
    if (this.pages > 1) {
      const page = Math.max(1, Math.min(this.pages, this.page))
      const indH = Math.max(40, Math.min(128, Math.round((bf.size || 30) * 2.2)))
      const indW = Math.max(140, Math.min(480, Math.round(indH * 3.6)))
      this.uploadPdfTextSprite("page", `${page} / ${this.pages}`, indW, indH, bf)
    }
  }

  protected override async start() {
    this.syncPdfButtonSprites()
    const src = this.media.srcs?.[0] ?? ""
    if (!src) return
    const resolved = await resolveSource(src)
    if (this.isDisposed()) {
      resolved.revoke?.()
      return
    }
    this.setRevokes(resolved.revoke ? [resolved.revoke] : [])
    if (!resolved.url) return
    const pdfjs = await loadPdfJs()
    if (this.isDisposed()) return
    if (pdfjs) {
      try {
        const data = await fetch(resolved.url).then((r) => r.arrayBuffer())
        if (this.isDisposed()) return
        this.doc = await pdfjs.getDocument({ data }).promise
        this.pages = this.doc.numPages
        this.page = Math.min(1, this.pages)
        await this.renderPage()
        return
      } catch { /* 走兜底渲染 */ }
    }
    await this.renderFallback()
  }

  private async renderPage() {
    if (!this.doc) return
    const seq = ++this.renderSeq
    const target = Math.min(this.pages, Math.max(1, this.page))
    const page = await this.doc.getPage(target)
    if (this.isDisposed() || seq !== this.renderSeq) return
    const viewport = page.getViewport({ scale: 2 })
    const canvas = document.createElement("canvas")
    canvas.width = viewport.width
    canvas.height = viewport.height
    const ctx = canvas.getContext("2d")
    if (!ctx) return
    await page.render({ canvasContext: ctx, viewport }).promise
    if (this.isDisposed() || seq !== this.renderSeq) return
    this.uploadFrame(this.id, canvas, viewport.width, viewport.height, performance.now())
    this.syncPdfButtonSprites()
    this.pushRuntime({
      playing: false, currentSec: 0, durationSec: 0,
      muted: true, volume: 100,
      page: target, pages: this.pages,
    })
  }

  private async renderFallback() {
    const canvas = document.createElement("canvas")
    const { page, pages } = renderFallbackWhitepaperPdfPage(canvas, this.page)
    this.pages = pages
    this.page = page
    this.uploadFrame(this.id, canvas, canvas.width, canvas.height, performance.now())
    this.syncPdfButtonSprites()
    this.pushRuntime({
      playing: false, currentSec: 0, durationSec: 0,
      muted: true, volume: 100, page, pages,
    })
  }

  private async goto(delta: number) {
    if (this.pages <= 1) return
    const next = Math.min(this.pages, Math.max(1, this.page + delta))
    if (next === this.page) return
    this.page = next
    this.emitEvent("pageChange")
    if (this.doc) await this.renderPage()
    else await this.renderFallback()
  }

  override applyConfig(media: MediaState, preview: boolean) {
    this.media = media
    this.preview = preview
    this.syncPdfButtonSprites()
  }

  override command(raw: string) {
    const parsed = parseCommand(raw)
    if (!parsed) return
    switch (parsed.cmd) {
      case "prev": void this.goto(-1)
        break
      case "next": void this.goto(1)
        break
      case "step": void this.goto(Math.trunc(Number(parsed.value) || 0))
        break
      case "goto": {
        const target = Math.trunc(Number(parsed.value) || 1)
        const delta = target - this.page
        if (delta) void this.goto(delta)
        break
      }
      default:
        break
    }
  }

  public override dispose() {
    this.doc = null
    super.dispose()
  }
}

// ---------------------------------------------------------------------------

export class MediaRuntimeManager {
  private readonly decoders = new Map<string, MediaDecoder>()
  private readonly host: () => MediaRuntimeHost | undefined
  private readonly onMediaEvent: (layerId: string, trigger: string, detail?: Record<string, unknown>) => void

  constructor(
    host: () => MediaRuntimeHost | undefined,
    onMediaEvent: (layerId: string, trigger: string, detail?: Record<string, unknown>) => void = () => {},
  ) {
    this.host = host
    this.onMediaEvent = onMediaEvent
  }

  sync(layers: readonly MediaLayerLike[], preview: boolean) {
    const wanted = new Map<string, { media: MediaState; hidden: boolean }>()
    for (const layer of layers) {
      if (layer.media && isMediaKind(layer.media.kind)) {
        wanted.set(layer.id, { media: layer.media, hidden: layer.hidden === true })
      }
    }
    for (const [id, decoder] of this.decoders) {
      const entry = wanted.get(id)
      const signature = entry ? configSignature(entry.media, preview) : ""
      if (!entry || decoder.signature !== signature) {
        decoder.dispose()
        this.decoders.delete(id)
      }
    }
    for (const [id, entry] of wanted) {
      const signature = configSignature(entry.media, preview)
      const existing = this.decoders.get(id)
      if (existing) existing.syncConfig(entry.media, preview, entry.hidden)
      else {
        this.decoders.set(
          id,
          MediaDecoderFor(
            entry.media.kind,
            id,
            entry.media,
            preview,
            this.host,
            signature,
            this.onMediaEvent,
            entry.hidden,
          ),
        )
      }
    }
  }

  command(id: string, raw: string) {
    this.decoders.get(id)?.command(raw)
  }

  /** 强制销毁并重建指定媒体图层的解码器/拉流/文档实例（右键「重新加载」）。 */
  reload(id: string): boolean {
    const existing = this.decoders.get(id)
    if (!existing) return false
    const media = existing.getMedia()
    const preview = existing.isPreview()
    const hidden = existing.isHidden()
    existing.dispose()
    this.decoders.delete(id)
    const signature = configSignature(media, preview)
    this.decoders.set(
      id,
      MediaDecoderFor(media.kind, id, media, preview, this.host, signature, this.onMediaEvent, hidden),
    )
    return true
  }

  /** 图片「排除空白区域」点击检测；无 Alpha 掩码或非图片时默认返回 true。 */
  isImageOpaqueAt(
    id: string,
    u: number,
    v: number,
    containerAspect?: number,
    containerPxSize?: readonly [number, number],
  ): boolean {
    const decoder = this.decoders.get(id)
    if (decoder instanceof ImageDecoder) {
      return decoder.isOpaqueAt(u, v, containerAspect, containerPxSize)
    }
    return true
  }

  /** 图层本体点击：图片选中态翻转（showSelected）、轮播图派发图片点击（carouselImageClick）。 */
  layerClick(id: string) {
    this.decoders.get(id)?.onLayerClick()
  }

  dispose() {
    for (const decoder of this.decoders.values()) decoder.dispose()
    this.decoders.clear()
  }
}

function MediaDecoderFor(
  kind: NonNullable<MediaState["kind"]>,
  id: string,
  media: MediaState,
  preview: boolean,
  host: () => MediaRuntimeHost | undefined,
  signature: string,
  emit: (layerId: string, trigger: string, detail?: Record<string, unknown>) => void,
  hidden = false,
): MediaDecoder {
  const decoder = kind === "image"
    ? new ImageDecoder(id, media, preview, host, signature, emit, hidden)
    : kind === "video" || kind === "carouselVideo"
      ? new VideoDecoder(id, media, preview, host, signature, emit, hidden)
      : kind === "monitor"
        ? new MonitorDecoder(id, media, preview, host, signature, emit, hidden)
        : kind === "pdf"
          ? new PdfDecoder(id, media, preview, host, signature, emit, hidden)
          : kind === "carousel"
            ? new CarouselDecoder(id, media, preview, host, signature, emit, hidden)
            : new AudioDecoder(id, media, preview, host, signature, emit, hidden)
  decoder.begin()
  return decoder
}
