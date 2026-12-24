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

export type MediaAudioNode = {
  id: string
  name: string
  timeSec: number
}

export const DEFAULT_MONITOR_HLS_URL = ""

export const MEDIA_WIDGET_META: Record<
  MediaKind,
  { typeLabel: string; version: string; docSlug: string; docUrl: string }
> = {
  image: {
    typeLabel: "图片",
    version: "0.1.0",
    docSlug: "image",
    docUrl: "https://www.shanhaibi.com/docs/v1/qr4pw8ev8dfiv2cm/",
  },
  video: {
    typeLabel: "视频",
    version: "0.1.1",
    docSlug: "video",
    docUrl: "https://www.shanhaibi.com/docs/v1/xg5c5qfyml34i6gs/",
  },
  monitor: {
    typeLabel: "监控",
    version: "0.1.1",
    docSlug: "monitor",
    docUrl: "https://www.shanhaibi.com/docs/v1/gszgs6gh9xgy4187/",
  },
  carousel: {
    typeLabel: "轮播图",
    version: "0.1.0",
    docSlug: "carousel",
    docUrl: "https://www.shanhaibi.com/docs/v1/gvt52t2uvrlygsei/",
  },
  carouselVideo: {
    typeLabel: "轮播视频",
    version: "0.1.0",
    docSlug: "carousel-video",
    docUrl: "https://www.shanhaibi.com/docs/v1/kh69770sxfnvbbyv/",
  },
  pdf: {
    typeLabel: "PDF",
    version: "0.1.1",
    docSlug: "pdf",
    docUrl: "https://www.shanhaibi.com/docs/v1/sggqmtw1iso2uafv/",
  },
  audio: {
    typeLabel: "音频",
    version: "0.1.1",
    docSlug: "audio",
    docUrl: "https://www.shanhaibi.com/docs/v1/pg77p7xw0etescd6/",
  },
}

/** 山海鲸 v4.7.14 基础PDF 按钮字体下拉列表。 */
export const MEDIA_PDF_FONT_FAMILIES = [
  "系统默认字体",
  "Noto Sans CJK SC",
  "Noto Serif CJK SC",
  "Microsoft YaHei",
  "仿宋",
  "宋体",
  "幼圆",
  "微软雅黑",
  "新宋体",
  "方正小标宋简体",
  "楷体",
  "汉仪中黑",
  "等线",
  "隶书",
  "黑体",
  "PingFang SC",
  "DejaVu Sans",
  "DejaVu Sans Mono",
  "DejaVu Serif",
] as const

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
  /** 外部图片加载失败或跨域时的自定义占位图地址 (`DEF-IMG-05`). */
  fallbackSrc?: string
  /** 视频首帧封面图地址 (`DEF-VID-04`). */
  posterSrc?: string
  /** 轮播项标题与跳转链接 (`DEF-CAR-04`). */
  itemTitles?: string[]
  itemLinks?: string[]
  /** RTSP/RTMP 转流网关地址模板，支持 `{url}` 占位符 (`DEF-MON-03`). */
  transcodeGatewayUrl?: string
  /** PDF 缩放倍数 / 自动翻页秒数 / 下载按钮开关 (`DEF-PDF-03`). */
  pdfZoom?: number
  pdfAutoFlipSec?: number
  pdfShowDownload?: boolean
  // 边框/背景/点九/响应式（山海鲸公共组）
  showBorder?: boolean
  borderStyle?: "solid" | "dashed" | "dotted" | "none"
  showBackground?: boolean
  backgroundSrc?: string
  backgroundFit?: "stretch" | "tile" | "none"
  useNinePatch?: boolean
  ninePatch?: [number, number, number, number]
  backgroundBlur?: number
  responsiveX?: "left" | "right" | "center" | "both" | "left-right" | "scale"
  responsiveY?: "top" | "bottom" | "middle" | "both" | "top-bottom" | "scale"
  // 音频交互节点设置
  audioNodes?: MediaAudioNode[]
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

/** 山海鲸 v4.7.14 实测默认尺寸：图片/视频/监控/轮播图/轮播视频 200×200，PDF 1047×586，音频 457×54。 */
export const MEDIA_DEFAULT_SIZE: Record<MediaKind, readonly [number, number]> = {
  image: [200, 200],
  video: [200, 200],
  monitor: [200, 200],
  carousel: [200, 200],
  carouselVideo: [200, 200],
  pdf: [1047, 586],
  audio: [457, 54],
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

/** 山海鲸 v4.7.14 实机默认值矩阵（含向后兼容读取字段）。 */
export function defaultMediaState(kind: MediaKind, sampleSrcs: string[] = []): MediaState {
  const base: MediaState = {
    kind,
    postProcess: { ...DEFAULT_POST_PROCESS },
    passThrough: false,
    showBorder: false,
    borderStyle: "solid",
    showBackground: false,
    backgroundFit: "tile",
    useNinePatch: false,
    ninePatch: [10, 10, 10, 10],
    backgroundBlur: 0,
    responsiveX: "left",
    responsiveY: "top",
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
        arrows: "never",
        playAnimation: true,
        animType: "slide",
        animLoop: true,
        interval: 3,
      }
    case "carouselVideo":
      return {
        ...base,
        srcs: sampleSrcs,
        autoplay: true,
        muted: true,
        hideControls: false,
      }
    case "audio":
      return {
        ...base,
        srcs: sampleSrcs,
        transparentBlack: false,
        autoplay: true,
        startTime: 0,
        volume: 100,
        loop: true,
        playbackRate: 1,
        hideControls: false,
        playMode: "pauseResume",
        audioNodes: [{ id: "node-1", name: "节点1", timeSec: 0 }],
      }
    case "monitor": {
      const initialHls = sampleSrcs[0] ?? DEFAULT_MONITOR_HLS_URL
      return {
        ...base,
        srcs: sampleSrcs.length ? sampleSrcs : initialHls ? [initialHls] : [],
        hlsSrc: initialHls,
        rtspSrc: "rtsp://",
        rtmpSrc: "rtmp://",
        flvSrc: "",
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
    }
    case "pdf":
      return {
        ...base,
        srcs: sampleSrcs,
        loadingColor: "#333333",
        pdfButtonSize: 30,
        buttonFont: { family: "系统默认字体", size: 30, color: "#ffffff", bold: false, italic: false, underline: false, strike: false },
        clickNext: false,
      }
  }
}
