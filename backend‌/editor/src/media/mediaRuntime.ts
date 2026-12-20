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

export type MediaLayerLike = { id: string; media?: MediaState }

const CAROUSEL_TRANSITION_MS = 600
const FRAME_UPLOAD_INTERVAL_MS = 32
const RUNTIME_PUSH_INTERVAL_MS = 200
const MAX_IMAGE_UPLOAD_EDGE = 4096
const MAX_VIDEO_UPLOAD_EDGE = 1280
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
  revoke?: () => void
}

function normalizeVolume(raw: unknown, fallback = 100): number {
  const num = typeof raw === "number" ? raw : typeof raw === "string" && raw.trim() !== "" ? Number(raw) : NaN
  return Number.isFinite(num) ? Math.min(100, Math.max(0, num)) : fallback
}

/** 山海鲸「后期」CSS Filter（覆盖 contrast/saturate/brightness/hue/blur），应用于上传像素。 */
function canvasFilter(post: MediaState["postProcess"]): string {
  if (!post) return "none"
  const value = (key: keyof NonNullable<MediaState["postProcess"]>, fallback: number) => {
    const num = Number(post[key])
    return post[key] !== undefined && Number.isFinite(num) ? num : fallback
  }
  const c = Math.max(0, Math.min(10, value("contrast", 1))) || 1
  const s = Math.max(0, Math.min(100, value("saturate", 1))) || 1
  const b = Math.max(0, Math.min(100, value("brightness", 1))) || 1
  const h = value("hue", 0)
  const blur = Math.max(0, Math.min(100, value("blur", 0)))
  if (c === 1 && s === 1 && b === 1 && h === 0 && blur === 0) return "none"
  return `contrast(${c}) saturate(${s}) brightness(${b}) hue-rotate(${h}deg) blur(${blur}px)`
}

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
    if (resolved) return { url: resolved.url, revoke: resolved.revoke }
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
  | "play" | "pause" | "toggle" | "restart" | "mute" | "unmute" | "toggleMute"
  | "prev" | "next" | "goto" | "seek" | "volume" | "step"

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
  // 资源身份：变化即重建解码器；播放参数走 applyConfig 实时生效。
  return JSON.stringify([media.kind, media.srcs, media.selectedSrc, media.prevArrowSrc, media.nextArrowSrc, preview])
}

class MediaDecoder {
  readonly id: string
  signature: string
  protected media: MediaState
  protected preview: boolean
  protected readonly host: () => MediaRuntimeHost | undefined
  private readonly emit: (layerId: string, trigger: string) => void
  private disposed = false
  protected revokes: Array<() => void> = []
  private lastFrameUpload = 0
  private lastRuntimePush = 0
  private raf = 0
  private uploadCanvas?: HTMLCanvasElement
  private uploadCtx?: CanvasRenderingContext2D | null

  constructor(
    id: string,
    media: MediaState,
    preview: boolean,
    host: () => MediaRuntimeHost | undefined,
    signature: string,
    emit: (layerId: string, trigger: string) => void,
  ) {
    this.id = id
    this.media = media
    this.preview = preview
    this.host = host
    this.signature = signature
    this.emit = emit
  }

  /** 山海鲸媒体专属触发事件（mediaPlay/mediaPause/mediaEnded/pageChange/componentSelected/…）。 */
  protected emitEvent(trigger: string) {
    if (!this.disposed) this.emit(this.id, trigger)
  }

  /**
   * 给媒体元素挂统一的播放态事件：play→mediaPlay、pause→mediaPause、ended→mediaEnded。
   * 覆盖控制条点击、交互动作、脚本 API 全部播放入口。
   */
  protected bindMediaEvents(element: HTMLMediaElement, onEnded?: () => void) {
    element.addEventListener("play", () => this.emitEvent("mediaPlay"))
    element.addEventListener("pause", () => {
      // ended 紧随其后会发 mediaEnded，避免重复触发 mediaPause
      if (element.ended) return
      this.emitEvent("mediaPause")
    })
    element.addEventListener("ended", () => {
      this.emitEvent("mediaEnded")
      onEnded?.()
    })
  }

  /** 工厂在子类字段初始化完成后调用（构造函数内直接启动会被子类字段初始化器覆盖）。 */
  begin() {
    void this.start()
  }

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
    }))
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
    const maxEdge =
      !forceImageCap &&
      (this.media.kind === "video" ||
        this.media.kind === "carouselVideo" ||
        this.media.kind === "monitor")
        ? MAX_VIDEO_UPLOAD_EDGE
        : MAX_IMAGE_UPLOAD_EDGE
    const scale = Math.min(1, maxEdge / Math.max(w, h))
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

  protected override async start() {
    const media = this.media
    const src = media.srcs?.[0] ?? ""
    if (!src) return
    const main = await resolveSource(src)
    if (this.isDisposed()) return
    if (main.revoke) this.setRevokes([main.revoke])
    await this.uploadImage(main.url, this.id)
    if (media.showSelected && media.selectedSrc) {
      const selected = await resolveSource(media.selectedSrc)
      if (this.isDisposed()) return
      if (selected.revoke) {
        const prev = this.revokes
        this.setRevokes([...prev, selected.revoke])
      }
      await this.uploadImage(selected.url, `${this.id}::selected`)
    }
  }

  override applyConfig(media: MediaState, preview: boolean) {
    this.media = media
    this.preview = preview
  }

  override command(raw: string) {
    const parsed = parseCommand(raw)
    if (!parsed) return
    // 选中态点击翻转：主图 ↔ 选中图
    if (parsed.cmd === "toggle") {
      this.selected = !this.selected
      this.emitEvent(this.selected ? "componentSelected" : "componentUnselected")
      this.pushRuntime({
        playing: false,
        currentSec: 0,
        durationSec: 0,
        muted: true,
        volume: 100,
        selected: this.selected,
      })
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
      return
    }
    this.uploadFrame(key, image, image.naturalWidth, image.naturalHeight, performance.now())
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

  private async startElements() {
    const media = this.media
    const resolved = await Promise.all(this.sources.map((src) => resolveSource(src)))
    if (this.isDisposed()) {
      for (const item of resolved) item.revoke?.()
      return
    }
    this.setRevokes(resolved.flatMap((item) => (item.revoke ? [item.revoke] : [])))
    const elements: HTMLVideoElement[] = []
    for (const item of resolved) {
      if (!item.url) continue
      const video = document.createElement("video")
      video.src = item.url
      video.muted = media.muted !== false
      video.volume = normalizeVolume(media.volume) / 100
      video.playbackRate = Math.max(0.25, Math.min(4, media.playbackRate ?? 1))
      video.playsInline = true
      video.preload = media.preload ? "auto" : "metadata"
      video.crossOrigin = "anonymous"
      elements.push(video)
    }
    this.elements = elements
    if (!elements.length) return
    const first = elements[0]!
    const startPlayback = () => {
      if (this.isDisposed()) return
      if (this.preview && media.autoplay !== false) void this.playActive()
      else first.currentTime = media.loopStart ?? 0
    }
    first.addEventListener("loadeddata", () => {
      startPlayback()
      if (!this.preview) this.uploadCurrent(performance.now())
    }, { once: true })
    // 播放态事件（mediaPlay/mediaPause/mediaEnded）+ 循环回绕：loop=true 回到 循环开始时间
    this.bindMediaEvents(first, () => {
      if (this.isDisposed()) return
      const m = this.media
      if (m.loop !== false) {
        first.currentTime = m.loopStart ?? 0
        void first.play().catch(() => {})
      } else if (m.playMode === "restart") {
        first.currentTime = 0
        void first.play().catch(() => {})
      }
    })
    if (first.readyState >= 2) startPlayback()
    // 队列播放态事件；播完：多元素进下一项，单元素按循环回绕
    this.bindMediaEvents(first, () => {
      if (this.isDisposed()) return
      if (this.elements.length > 1) {
        void this.switchTo(this.index + 1)
        return
      }
      const m = this.media
      if (m.loop !== false) {
        if (m.playMode === "restart") first.currentTime = 0
        else first.currentTime = m.loopStart ?? 0
        void first.play().catch(() => {})
      }
    })
    if ("requestVideoFrameCallback" in HTMLVideoElement.prototype) {
      const cb = () => {
        if (this.isDisposed()) return
        this.uploadCurrent(performance.now())
        this.pushRuntimeThrottled(performance.now())
        first.requestVideoFrameCallback(cb)
      }
      first.requestVideoFrameCallback(cb)
    } else {
      this.requestLoop((now) => {
        this.uploadCurrent(now)
        this.pushRuntimeThrottled(now)
      })
    }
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

  private uploadCurrent(now: number) {
    const video = this.active
    if (!video || !video.videoWidth || !this.shouldUploadFrame(now)) return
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
    if (!video) return
    try {
      await video.play()
    } catch { /* autoplay blocked */ }
  }

  private async switchTo(index: number) {
    const count = this.elements.length
    if (count === 0) return
    const looping = this.media.loop !== false
    const clamped = looping ? ((index % count) + count) % count : Math.min(count - 1, Math.max(0, index))
    const next = clamped
    if (!looping && next === count - 1 && this.index === count - 1 && index > this.index) {
      // 非循环且已到末尾：不前进
      return
    }
    const prev = this.index
    const current = this.elements[prev]
    if (current && !current.paused) current.pause()
    this.fromIndex = prev
    this.index = next
    this.emitEvent("pageChange")
    await this.playActive()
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
    for (const video of this.elements) {
      video.muted = media.muted !== false
      video.volume = normalizeVolume(media.volume) / 100
      video.playbackRate = Math.max(0.25, Math.min(4, media.playbackRate ?? 1))
    }
    if (preview && media.autoplay !== false && this.effectivePlaying === false && this.elements.length) {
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
    const current = procedural
      ? ((performance.now() - this.clockStart) / 1000) % Math.max(0.1, duration)
      : video?.currentTime ?? 0

    switch (cmd) {
      case "toggle":
        if (procedural) this.proceduralPlaying = !this.proceduralPlaying
        else if (this.effectivePlaying) video?.pause()
        else void this.playActive()
        break
      case "play":
        if (procedural) this.proceduralPlaying = true
        else void this.playActive()
        break
      case "pause":
        if (procedural) this.proceduralPlaying = false
        else video?.pause()
        break
      case "restart":
        if (procedural) this.clockStart = performance.now()
        else if (video) {
          video.currentTime = media.playMode === "restart" ? 0 : (media.loopStart ?? 0)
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
        if (procedural) {
          const dur = Math.max(0.1, duration)
          this.clockStart = performance.now() - (ratio * dur * 1000)
        } else if (video) video.currentTime = ratio * duration
        break
      }

      case "volume": {
        const vol = normalizeVolume(value)
        this.media = { ...this.media, volume: vol }
        for (const item of this.elements) item.volume = vol / 100
        if (vol > 0 && media.muted) {
          this.media = { ...this.media, muted: false }
          for (const item of this.elements) item.muted = false
        }
        break
      }
      case "prev":
        void this.switchTo(this.index - 1)
        break
      case "next":
        void this.switchTo(this.index + 1)
        break
      case "goto":
        void this.switchTo(Math.max(0, Math.trunc(Number(value) || 0)))
        break
    }
    // 立即推送一次状态反馈
    this.pushRuntime({
      playing: procedural ? this.proceduralPlaying : this.effectivePlaying,
      currentSec: current,
      durationSec: duration,
      muted: this.media.muted !== false,
      volume: normalizeVolume(this.media.volume),
      index: this.index,
      fromIndex: this.fromIndex,
    })
  }

  public override dispose() {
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
    this.emitEvent("pageChange")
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

  override command(raw: string) {
    const parsed = parseCommand(raw)
    if (!parsed) return
    const { cmd, value } = parsed
    switch (cmd) {
      case "toggle":
      case "play":
      case "pause":
        break
      case "prev": this.stepTo(-1, true)
        break
      case "next": this.stepTo(1, true)
        break
      case "step": this.stepTo(Math.trunc(Number(value) || 0), true)
        break
      case "goto": {
        const count = this.count
        const target = Math.min(count - 1, Math.max(0, Math.trunc(Number(value) || 0)))
        if (count > 1 && target !== this.index) {
          this.fromIndex = this.index
          this.index = target
          this.lastSwitch = performance.now()
          this.transitionStart = this.media.playAnimation !== false ? performance.now() : 0
          this.emitEvent("pageChange")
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
    }
  }
}

// ---------------------------------------------------------------------------
// 音频：HTMLAudioElement + 胶囊状态推送
// ---------------------------------------------------------------------------

class AudioDecoder extends MediaDecoder {
  private audio: HTMLAudioElement | null = null
  private pendingStart = false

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
    audio.muted = this.media.muted === true
    audio.volume = normalizeVolume(this.media.volume) / 100
    audio.playbackRate = Math.max(0.25, Math.min(4, this.media.playbackRate ?? 1))
    if (this.media.startTime) audio.currentTime = this.media.startTime
    this.audio = audio
    this.requestLoop((now) => {
      if (this.audio && this.shouldPushRuntime(now)) {
        this.markRuntimePush(now)
        this.pushRuntime({
          playing: !this.audio.paused && !this.audio.ended,
          currentSec: Number.isFinite(this.audio.currentTime) ? this.audio.currentTime : 0,
          durationSec: Number.isFinite(this.audio.duration) && this.audio.duration > 0 ? this.audio.duration : 0,
          muted: this.audio.muted,
          volume: Math.round(this.audio.volume * 100),
        })
      }
    })
    if (this.preview && this.media.autoplay === true) {
      this.pendingStart = true
      audio.addEventListener("canplay", () => {
        if (this.pendingStart) void audio.play().catch(() => {})
        this.pendingStart = false
      }, { once: true })
    }
    // 播放态事件 + 循环回绕：音频 loop=true 播完回到 开始时间
    this.bindMediaEvents(audio, () => {
      if (this.isDisposed()) return
      if (this.media.loop !== false) {
        audio.currentTime = this.media.startTime ?? 0
        void audio.play().catch(() => {})
      }
    })
  }

  override applyConfig(media: MediaState, preview: boolean) {
    this.media = media
    this.preview = preview
    if (!this.audio) return
    this.audio.muted = media.muted === true
    this.audio.volume = normalizeVolume(media.volume) / 100
    this.audio.playbackRate = Math.max(0.25, Math.min(4, media.playbackRate ?? 1))
  }

  override command(raw: string) {
    const parsed = parseCommand(raw)
    if (!parsed || !this.audio) return
    const { cmd, value } = parsed
    const audio = this.audio
    switch (cmd) {
      case "toggle":
      case "play":
        if (audio.paused) void audio.play().catch(() => {})
        break
      case "pause":
        audio.pause()
        break
      case "restart":
        audio.currentTime = this.media.playMode === "restart" ? 0 : (this.media.startTime ?? 0)
        void audio.play().catch(() => {})
        break
      case "mute":
      case "unmute":
      case "toggleMute":
        audio.muted = cmd === "mute" ? true : cmd === "unmute" ? false : !audio.muted
        break
      case "seek":
        audio.currentTime = (Math.min(1, Math.max(0, Number(value) || 0))) * (Number.isFinite(audio.duration) ? audio.duration : 0)
        break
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
  private retryTimer: number | null = null

  private unsupported(): boolean {
    const h265Blocked = this.media.h265 === true && !supportsBrowserHevc()
    const browserCannotPlay = this.media.protocol === "rtsp" || this.media.protocol === "rtmp"
      || (this.media.protocol === "flv" && this.media.srcs?.[0]?.startsWith("rtmp://") === true)
    return h265Blocked || browserCannotPlay
  }

  protected override async start() {
    if (this.media.srcs?.[0] && isProceduralMediaSample(this.media.srcs[0])) {
      this.startProcedural()
      return
    }
    if (this.unsupported()) {
      // 引擎侧按协议绘制占位文案；此解码器保持惰性
      this.pushRuntime({
        playing: false, currentSec: 0, durationSec: 0,
        muted: this.media.muted !== false, volume: normalizeVolume(this.media.volume),
      })
      return
    }
    const url = await this.prepare()
    if (!url) return
    await this.attach(url)
  }

  private async prepare(): Promise<string | undefined> {
    const src = this.media.srcs?.[0] ?? ""
    if (!src) return undefined
    const resolved = await resolveSource(src)
    if (this.isDisposed()) {
      resolved.revoke?.()
      return undefined
    }
    this.setRevokes(resolved.revoke ? [resolved.revoke] : [])
    if (!resolved.url) return undefined
    const video = document.createElement("video")
    video.muted = this.media.muted !== false
    video.volume = normalizeVolume(this.media.volume) / 100
    video.playsInline = true
    video.crossOrigin = "anonymous"
    this.video = video
    this.bindMediaEvents(video)
    if ("requestVideoFrameCallback" in HTMLVideoElement.prototype) {
      const cb = () => {
        if (this.isDisposed()) return
        this.uploadCurrent(performance.now())
        video.requestVideoFrameCallback(cb)
      }
      video.requestVideoFrameCallback(cb)
    } else {
      this.requestLoop((now) => this.uploadCurrent(now))
    }
    return resolved.url
  }

  private async attach(url: string) {
    const media = this.media
    const noBuffer = media.noBuffer !== false
    if (media.protocol === "flv") {
      try {
        const mpegts = (await import("mpegts.js")).default
        if (this.isDisposed()) return
        if (mpegts.getFeatureList().mseLivePlayback) {
          const player = mpegts.createPlayer(
            { type: "flv", isLive: true, url },
            noBuffer
              ? { enableStashBuffer: false, liveBufferLatencyChasing: true }
              : {},
          )
          player.attachMediaElement(this.video!)
          player.load()
          this.player = player as unknown as { destroy(): void }
          void this.video!.play().catch(() => {})
        }
      } catch { /* mpegts 加载失败按占位处理 */ }
      return
    }
    // HLS（含内置示例之外的 m3u8 网络源）
    try {
      const { default: Hls } = await import("hls.js")
      if (this.isDisposed()) return
      if (Hls.isSupported()) {
        const hls = new Hls(noBuffer
          ? { lowLatencyMode: true, liveSyncDurationCount: 1, maxBufferLength: 4 }
          : {})
        hls.loadSource(url)
        hls.attachMedia(this.video!)
        this.hls = hls
        void this.video!.play().catch(() => {})
      } else if (this.video!.canPlayType("application/vnd.apple.mpegurl")) {
        this.video!.src = url
        void this.video!.play().catch(() => {})
      }
    } catch { /* hls.js 加载失败按占位处理 */ }
  }

  private uploadedNatural = false

  private uploadCurrent(now: number) {
    const video = this.video
    if (!video || !video.videoWidth || !this.shouldUploadFrame(now)) return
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

  override applyConfig(media: MediaState, preview: boolean) {
    this.media = media
    this.preview = preview
    if (!this.video) return
    this.video.muted = media.muted !== false
    this.video.volume = normalizeVolume(media.volume) / 100
  }

  override command(raw: string) {
    const parsed = parseCommand(raw)
    if (!parsed || !this.video) return
    const { cmd } = parsed
    switch (cmd) {
      case "toggle":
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
    if (this.retryTimer !== null) window.clearTimeout(this.retryTimer)
    this.retryTimer = null
    this.hls?.destroy()
    this.hls = null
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
  private readonly onMediaEvent: (layerId: string, trigger: string) => void

  constructor(
    host: () => MediaRuntimeHost | undefined,
    onMediaEvent: (layerId: string, trigger: string) => void = () => {},
  ) {
    this.host = host
    this.onMediaEvent = onMediaEvent
  }

  sync(layers: readonly MediaLayerLike[], preview: boolean) {
    const wanted = new Map<string, MediaState>()
    for (const layer of layers) {
      if (layer.media && isMediaKind(layer.media.kind)) wanted.set(layer.id, layer.media)
    }
    for (const [id, decoder] of this.decoders) {
      const media = wanted.get(id)
      const signature = media ? configSignature(media, preview) : ""
      if (!media || decoder.signature !== signature) {
        decoder.dispose()
        this.decoders.delete(id)
      }
    }
    for (const [id, media] of wanted) {
      const signature = configSignature(media, preview)
      const existing = this.decoders.get(id)
      if (existing) existing.applyConfig(media, preview)
      else this.decoders.set(id, MediaDecoderFor(media.kind, id, media, preview, this.host, signature, this.onMediaEvent))
    }
  }

  command(id: string, raw: string) {
    this.decoders.get(id)?.command(raw)
  }

  /** 图层点击：图片选中态翻转（showSelected）。 */
  layerClick(id: string) {
    this.decoders.get(id)?.command('{"cmd":"toggle"}')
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
  emit: (layerId: string, trigger: string) => void,
): MediaDecoder {
  const decoder = kind === "image"
    ? new ImageDecoder(id, media, preview, host, signature, emit)
    : kind === "video" || kind === "carouselVideo"
      ? new VideoDecoder(id, media, preview, host, signature, emit)
      : kind === "monitor"
        ? new MonitorDecoder(id, media, preview, host, signature, emit)
        : kind === "pdf"
          ? new PdfDecoder(id, media, preview, host, signature, emit)
          : kind === "carousel"
            ? new CarouselDecoder(id, media, preview, host, signature, emit)
            : new AudioDecoder(id, media, preview, host, signature, emit)
  decoder.begin()
  return decoder
}
