/** 山海鲸「媒体」分类组件类型与默认值（1:1 对照 data-wind mediaCatalog/mediaStyle）。 */

export type MediaKind =
  | "image" | "video" | "carousel" | "carouselVideo" | "audio" | "monitor" | "pdf"

export type MediaObjectFit = "stretch" | "center" | "tile"
export type MediaCenterMode = "contain" | "cover"
export type MediaAnimType = "cw" | "ccw" | "blink" | "slide" | "flip"
export type MediaArrows = "always" | "hover" | "never"
export type MediaPlayMode = "pauseResume" | "restart"

export type MediaPostProcess = {
  contrast: number
  saturate: number
  brightness: number
  hue: number
  blur: number
}

export type MediaProtocol = "hls" | "rtsp" | "rtmp" | "flv"

export type MediaState = {
  kind: MediaKind
  /** 图片/视频/音频单地址；轮播图/轮播视频为地址列表。 */
  srcs?: string[]
  /** 本地/内置文件名（上传回显用）。 */
  srcNames?: string[]
  selectedSrc?: string
  selectedFit?: "stretch" | "center"
  showSelected?: boolean
  frameFollowsImage?: boolean
  objectFit?: MediaObjectFit
  centerMode?: MediaCenterMode
  originalSize?: boolean
  allowZoom?: boolean
  disableCache?: boolean
  postProcess?: MediaPostProcess
  transparentBlack?: boolean
  preload?: boolean
  autoplay?: boolean
  loop?: boolean
  loopStart?: number
  startTime?: number
  volume?: number
  playbackRate?: number
  muted?: boolean
  hideControls?: boolean
  playMode?: MediaPlayMode
  loaded?: boolean
  passThrough?: boolean
  // 图片展示设置
  playAnimation?: boolean
  animType?: MediaAnimType
  easing?: string
  animDelay?: number
  animDuration?: number
  animLoop?: boolean
  animInterval?: number
  // 监控
  protocol?: MediaProtocol
  hlsSrc?: string
  rtspSrc?: string
  rtmpSrc?: string
  flvSrc?: string
  rtspTransport?: "udp" | "tcp" | "udpMulticast" | "http"
  h265?: boolean
  limitResolution?: boolean
  monitorScaleW?: number
  monitorScaleH?: number
  noBuffer?: boolean
  showControls?: boolean
  destroyDelay?: number
  keepStreamWhenHidden?: boolean
  loadTimeout?: number
  autoSize?: boolean
  /** 组件封面（截屏 dataURL，仅存储与面板展示）。 */
  coverDataUrl?: string
  // 边框/背景/响应式（山海鲸公共组）
  borderStyle?: "solid" | "dashed" | "dotted" | "none"
  backgroundSrc?: string
  backgroundFit?: "stretch" | "tile" | "none"
  backgroundBlur?: number
  responsiveX?: "left" | "right" | "center" | "left-right" | "scale"
  responsiveY?: "top" | "bottom" | "middle" | "top-bottom" | "scale"
  // 基础 PDF
  loadingColor?: string
  pdfButtonSize?: number
  buttonFont?: { family: string; size: number; color: string; bold: boolean; italic: boolean; underline: boolean; strike: boolean }
  clickNext?: boolean
  // 轮播
  displayStyle?: "none" | "card"
  direction?: "horizontal" | "vertical"
  sideOpacity?: number
  indicatorEnabled?: boolean
  buttonPosition?: "inside" | "outside"
  buttonWidth?: number
  buttonHeight?: number
  buttonColor?: string
  buttonRadius?: number
  arrows?: MediaArrows
  prevArrowSrc?: string
  nextArrowSrc?: string
  interval?: number
}

/** 山海鲸素材面板「媒体」分类顺序（全部 7 项，深色主题顺序即展示顺序）。 */
export const mediaCatalog: { kind: MediaKind; label: string }[] = [
  { kind: "image", label: "图片" },
  { kind: "video", label: "视频" },
  { kind: "monitor", label: "监控" },
  { kind: "carousel", label: "轮播图" },
  { kind: "carouselVideo", label: "轮播视频" },
  { kind: "pdf", label: "基础PDF" },
  { kind: "audio", label: "音频" },
]

export const MEDIA_EASING_CHOICES = [
  ["none", "无"],
  ["exponentialIn", "指数进入"],
  ["exponentialOut", "指数离开"],
  ["exponentialInOut", "指数进入并离开"],
  ["backIn", "反弹进入"],
  ["backOut", "反弹离开"],
  ["backInOut", "反弹进入并离开"],
  ["slowIn", "慢动作进入"],
  ["slowOut", "慢动作离开"],
  ["slowInOut", "慢动作进入并离开"],
] as const

/** 山海鲸默认尺寸：图片/视频/监控/轮播 480×270，PDF 480×360，音频 360×72。 */
export const MEDIA_DEFAULT_SIZE: Record<MediaKind, readonly [number, number]> = {
  image: [480, 270],
  video: [480, 270],
  monitor: [480, 270],
  carousel: [480, 270],
  carouselVideo: [480, 270],
  pdf: [480, 360],
  audio: [360, 72],
}

export function isMediaKind(value: unknown): value is MediaKind {
  return value === "image" || value === "video" || value === "carousel"
    || value === "carouselVideo" || value === "audio" || value === "monitor" || value === "pdf"
}

export function isMediaPreset(presetId?: string): boolean {
  return presetId === "media-image" || presetId === "media-video"
    || presetId === "media-carousel" || presetId === "media-carousel-video"
    || presetId === "media-audio" || presetId === "media-monitor" || presetId === "media-pdf"
}

export function mediaKindForPreset(presetId?: string): MediaKind | undefined {
  if (presetId === "media-image") return "image"
  if (presetId === "media-video") return "video"
  if (presetId === "media-carousel") return "carousel"
  if (presetId === "media-carousel-video") return "carouselVideo"
  if (presetId === "media-audio") return "audio"
  if (presetId === "media-monitor") return "monitor"
  if (presetId === "media-pdf") return "pdf"
  return undefined
}

export function mediaLabel(kind: MediaKind): string {
  return ({ image: "图片", video: "视频", carousel: "轮播图", carouselVideo: "轮播视频", audio: "音频", monitor: "监控", pdf: "PDF" })[kind]
}

export const DEFAULT_POST_PROCESS: MediaPostProcess = {
  contrast: 1, saturate: 1, brightness: 1, hue: 0, blur: 0,
}

/** 山海鲸实机默认值矩阵（对照 data-wind mediaCatalog.test.ts）。 */
export function defaultMediaState(kind: MediaKind, sampleSrcs: string[]): MediaState {
  const base: MediaState = {
    kind,
    postProcess: { ...DEFAULT_POST_PROCESS },
    loaded: true,
    passThrough: false,
  }
  switch (kind) {
    case "image":
      return {
        ...base,
        srcs: sampleSrcs,
        objectFit: "stretch",
        centerMode: "contain",
        showSelected: false,
        selectedFit: "stretch",
        playAnimation: false,
        animType: "cw",
        easing: "none",
        animDelay: 1,
        animDuration: 1,
        animLoop: false,
        animInterval: 0,
        allowZoom: false,
        originalSize: false,
        disableCache: false,
        frameFollowsImage: false,
      }
    case "video":
      return {
        ...base,
        srcs: sampleSrcs,
        transparentBlack: false,
        preload: false,
        autoplay: true,
        loop: true,
        loopStart: 0,
        playbackRate: 1,
        muted: true,
        hideControls: false,
        playMode: "pauseResume",
      }
    case "carousel":
      return {
        ...base,
        srcs: sampleSrcs,
        objectFit: "stretch",
        displayStyle: "none",
        direction: "horizontal",
        sideOpacity: 100,
        indicatorEnabled: true,
        buttonPosition: "inside",
        buttonWidth: 30,
        buttonHeight: 10,
        buttonColor: "#ffffff",
        buttonRadius: 0,
        arrows: "always",
        playAnimation: true,
        animType: "slide",
        animLoop: true,
        interval: 3,
      }
    case "carouselVideo":
      return {
        ...base,
        srcs: sampleSrcs,
        preload: false,
        autoplay: true,
        loop: true,
        loopStart: 0,
        playbackRate: 1,
        muted: true,
        hideControls: false,
        playMode: "pauseResume",
      }
    case "audio":
      return {
        ...base,
        srcs: sampleSrcs,
        transparentBlack: false,
        autoplay: false,
        startTime: 0,
        volume: 100,
        loop: true,
        playbackRate: 1,
        hideControls: false,
        playMode: "pauseResume",
      }
    case "monitor":
      return {
        ...base,
        srcs: sampleSrcs,
        protocol: "hls",
        rtspTransport: "tcp",
        h265: false,
        limitResolution: false,
        monitorScaleW: 1920,
        monitorScaleH: -1,
        noBuffer: true,
        showControls: false,
        destroyDelay: 20,
        keepStreamWhenHidden: false,
        loadTimeout: 5,
        autoSize: false,
        muted: true,
      }
    case "pdf":
      return {
        ...base,
        srcs: sampleSrcs,
        loadingColor: "#333333",
        pdfButtonSize: 30,
        buttonFont: { family: "", size: 14, color: "#ffffff", bold: false, italic: false, underline: false, strike: false },
        clickNext: false,
      }
  }
}
