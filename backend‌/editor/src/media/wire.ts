import { Builder } from "flatbuffers"
import {
  MediaAnim as Anim,
  MediaArrows as ArrowsWire,
  MediaFit as Fit,
  MediaKind as Kind,
  MediaSnapshot,
  MediaSnapshotT,
  MediaRuntimeT,
  PdfButtonFontT,
  PlayMode as PlayModeWire,
  PostProcessT,
} from "./protocol/media"
import { MEDIA_EASING_CHOICES, type MediaPostProcess, type MediaState } from "./catalog"

export type MediaInput = { id: string; media: MediaState }

function hexToAbgr(value: unknown, fallback: number) {
  if (typeof value !== "string") return fallback
  const hex = /^#([\da-f]{6}|[\da-f]{8})$/i.exec(value.trim())?.[1]
  if (!hex) return fallback
  const r = Number.parseInt(hex.slice(0, 2), 16)
  const g = Number.parseInt(hex.slice(2, 4), 16)
  const b = Number.parseInt(hex.slice(4, 6), 16)
  const a = hex.length === 8 ? Number.parseInt(hex.slice(6, 8), 16) : 0xff
  return (((a << 24) | (b << 16) | (g << 8) | r) >>> 0)
}

function fitValue(kind: MediaState["kind"], media: MediaState): Fit {
  if (kind === "audio" || kind === "pdf") return kind === "pdf" ? Fit.Contain : Fit.Stretch
  if (kind === "video" || kind === "carouselVideo" || kind === "monitor") return Fit.Contain
  const fit = media.objectFit ?? "stretch"
  if (fit === "tile") return Fit.Tile
  if (fit === "center") return media.centerMode === "cover" ? Fit.Cover : Fit.Contain
  return Fit.Stretch
}

function animValue(kind: MediaState["kind"], media: MediaState): Anim {
  const anim = media.animType ?? (kind === "carousel" ? "slide" : "cw")
  if (kind === "carousel") return anim === "flip" ? Anim.Flip : Anim.Slide
  if (anim === "ccw") return Anim.CounterClockwise
  if (anim === "blink") return Anim.Blink
  if (anim === "cw") return Anim.Clockwise
  return Anim.None
}

function easingIndex(easing: unknown): number {
  const value = String(easing ?? "none")
  const idx = MEDIA_EASING_CHOICES.findIndex(([key]) => key === value)
  return idx >= 0 ? idx : 0
}

function postProcessValues(post: MediaPostProcess | undefined) {
  const p = post ?? { contrast: 1, saturate: 1, brightness: 1, hue: 0, blur: 0 }
  // 零值按「未设置」处理：引擎侧 ≤0 回落为 1（见 schema PostProcess 注释）。
  const safe = (value: number, fallback: number) => (value > 0 ? value : fallback)
  return new PostProcessT(
    safe(p.contrast, 1),
    safe(p.saturate, 1),
    safe(p.brightness, 1),
    p.hue ?? 0,
    p.blur ?? 0,
  )
}

/** Only typed values cross the Wasm boundary; project storage is independent. */
export function encodeMediaSnapshot(input: MediaInput): Uint8Array {
  const media = input.media
  const kind = media.kind
  // 是否加载 = false：不下发任何地址，引擎按空源绘制占位
  const unloaded = media.loaded === false
  const srcs = unloaded
    ? []
    : (media.srcs ?? []).filter((src) => typeof src === "string" && src.trim()).slice(0, 64)

  const snapshot = new MediaSnapshotT()
  snapshot.kind = kind === "image" ? Kind.Image
    : kind === "video" ? Kind.Video
    : kind === "carousel" ? Kind.Carousel
    : kind === "carouselVideo" ? Kind.CarouselVideo
    : kind === "monitor" ? Kind.Monitor
    : kind === "pdf" ? Kind.Pdf
    : Kind.Audio
  snapshot.fit = fitValue(kind, media)
  snapshot.srcUrls = srcs
  snapshot.selectedUrl = unloaded ? "" : (media.selectedSrc ?? "")
  snapshot.selectedFit = (media.selectedFit === "center" ? Fit.Contain : Fit.Stretch)
  const post = postProcessValues(media.postProcess)
  snapshot.postProcess = post
  snapshot.transparentBlack = media.transparentBlack === true
  snapshot.autoplay = media.autoplay !== false
  snapshot.loopPlayback = media.loop !== false
  snapshot.loopStart = media.loopStart ?? 0
  snapshot.startTime = media.startTime ?? 0
  snapshot.volume = media.volume ?? 100
  snapshot.playbackRate = media.playbackRate ?? 1
  snapshot.muted = kind === "audio" ? media.muted === true : media.muted !== false
  snapshot.hideControls = media.hideControls === true
  snapshot.playMode = media.playMode === "restart" ? PlayModeWire.Restart : PlayModeWire.PauseResume
  snapshot.allowZoom = media.allowZoom === true
  snapshot.originalSize = media.originalSize === true
  snapshot.showSelected = media.showSelected === true
  snapshot.playAnimation = media.playAnimation === true
  snapshot.animType = animValue(kind, media)
  snapshot.easing = easingIndex(media.easing)
  snapshot.animDelay = media.animDelay ?? 1
  snapshot.animDuration = media.animDuration ?? 1
  snapshot.animLoop = media.animLoop === true || (kind === "carousel" && media.animLoop !== false)
  snapshot.animInterval = media.animInterval ?? 0
  snapshot.displayStyle = media.displayStyle === "card" ? 1 : 0
  snapshot.direction = media.direction === "vertical" ? 1 : 0
  snapshot.sideOpacity = media.sideOpacity ?? 100
  snapshot.indicatorEnabled = media.indicatorEnabled !== false
  snapshot.buttonPosition = media.buttonPosition === "outside" ? 1 : 0
  snapshot.buttonWidth = media.buttonWidth ?? 30
  snapshot.buttonHeight = media.buttonHeight ?? 10
  snapshot.buttonColor = hexToAbgr(media.buttonColor, 0xffffffff)
  snapshot.buttonRadius = media.buttonRadius ?? 0
  const arrows = media.arrows ?? "always"
  snapshot.arrows = arrows === "hover" ? ArrowsWire.Hover : arrows === "never" ? ArrowsWire.Never : ArrowsWire.Always
  snapshot.prevArrowUrl = unloaded ? "" : (media.prevArrowSrc ?? "")
  snapshot.nextArrowUrl = unloaded ? "" : (media.nextArrowSrc ?? "")
  snapshot.count = unloaded ? 0 : srcs.length

  // ---- 监控 ----
  const protocolCode = media.protocol === "rtsp" ? 1 : media.protocol === "rtmp" ? 2 : media.protocol === "flv" ? 3 : 0
  snapshot.protocol = protocolCode
  snapshot.rtspTransport = media.rtspTransport === "udp" ? 0
    : media.rtspTransport === "udpMulticast" ? 2
    : media.rtspTransport === "http" ? 3
    : 1
  snapshot.h265 = media.h265 === true
  snapshot.limitResolution = media.limitResolution === true
  snapshot.monitorScaleW = media.monitorScaleW ?? 1920
  snapshot.monitorScaleH = media.monitorScaleH ?? -1
  snapshot.noBuffer = media.noBuffer !== false
  snapshot.showControls = media.showControls === true
  snapshot.destroyDelay = media.destroyDelay ?? 20
  snapshot.keepStreamWhenHidden = media.keepStreamWhenHidden === true
  snapshot.loadTimeout = media.loadTimeout ?? 5
  snapshot.autoSize = media.autoSize === true

  // ---- 基础 PDF ----
  snapshot.loadingColor = hexToAbgr(media.loadingColor, 0xff333333)
  snapshot.pdfButtonSize = media.pdfButtonSize ?? 30
  const bf = media.buttonFont
  if (bf) {
    snapshot.buttonFont = new PdfButtonFontT(
      bf.family ?? "",
      bf.size ?? 14,
      hexToAbgr(bf.color, 0xffffffff),
      bf.bold === true,
      bf.italic === true,
      bf.underline === true,
      bf.strike === true,
    )
  }
  snapshot.clickNext = media.clickNext === true

  // ---- 边框样式 / 背景设置 / 响应式布局 ----
  snapshot.borderStyle = media.borderStyle === "dashed" ? 1
    : media.borderStyle === "dotted" ? 2
    : media.borderStyle === "none" ? 3
    : 0
  snapshot.backgroundUrl = unloaded ? "" : (media.backgroundSrc ?? "")
  snapshot.backgroundFit = media.backgroundFit === "tile" ? 1 : media.backgroundFit === "none" ? 2 : 0
  snapshot.backgroundBlur = media.backgroundBlur ?? 0
  const RX = ["left", "right", "center", "left-right", "scale"]
  const RY = ["top", "bottom", "middle", "top-bottom", "scale"]
  snapshot.responsiveX = Math.max(0, RX.indexOf(media.responsiveX ?? "left"))
  snapshot.responsiveY = Math.max(0, RY.indexOf(media.responsiveY ?? "top"))

  const builder = new Builder(512)
  MediaSnapshot.finishMediaSnapshotBuffer(builder, snapshot.pack(builder))
  return builder.asUint8Array()
}

export type MediaRuntimePush = {
  playing: boolean
  currentSec: number
  durationSec: number
  muted: boolean
  volume: number
  index: number
  fromIndex: number
  /** 过渡进度 0..1；<0 表示无过渡。 */
  transition: number
  zoom?: number
  panX?: number
  panY?: number
  selected?: boolean
  /** PDF 当前页 / 总页数。 */
  page?: number
  pages?: number
}

/** Encodes a live decoder push into the `DTMR` runtime snapshot. */
export function encodeMediaRuntime(push: MediaRuntimePush): Uint8Array {
  const snapshot = new MediaRuntimeT()
  snapshot.playing = push.playing
  snapshot.currentSec = push.currentSec
  snapshot.durationSec = push.durationSec
  snapshot.muted = push.muted
  snapshot.volume = push.volume
  snapshot.index = push.index
  snapshot.fromIndex = push.fromIndex
  snapshot.transition = push.transition
  snapshot.zoom = push.zoom ?? 1
  snapshot.panX = push.panX ?? 0
  snapshot.panY = push.panY ?? 0
  snapshot.selected = push.selected === true
  snapshot.page = Math.max(1, push.page ?? 1)
  snapshot.pages = Math.max(0, push.pages ?? 0)
  const builder = new Builder(64)
  builder.finish(snapshot.pack(builder))
  return builder.asUint8Array()
}
