import type { MediaKind } from "./catalog"

/** 山海鲸媒体内置示例虚拟路径；实际内容由本模块零外链程序化生成。 */
export const MEDIA_SAMPLE_PATHS = {
  image: "resources/示例智慧园区封面.svg",
  video: "resources/数字孪生态势演示.mp4",
  monitor: "resources/园区主干道监控_01.m3u8",
  pdf: "resources/DataWind可视化白皮书.pdf",
  audio: "resources/示例环境音效.wav",
  carousel: [
    "resources/轮播示例_智慧园区.svg",
    "resources/轮播示例_能耗监测.svg",
    "resources/轮播示例_产线孪生.svg",
  ] as const,
  carouselVideo: [
    "resources/轮播视频_园区总览.mp4",
    "resources/轮播视频_设备巡检.mp4",
  ] as const,
} as const

const BUILTIN_SAMPLE_SET = new Set<string>([
  MEDIA_SAMPLE_PATHS.image,
  MEDIA_SAMPLE_PATHS.video,
  MEDIA_SAMPLE_PATHS.monitor,
  MEDIA_SAMPLE_PATHS.pdf,
  ...MEDIA_SAMPLE_PATHS.carousel,
  ...MEDIA_SAMPLE_PATHS.carouselVideo,
  MEDIA_SAMPLE_PATHS.audio,
])

const PROCEDURAL_DURATIONS: Record<string, number> = {
  [MEDIA_SAMPLE_PATHS.video]: 8,
  [MEDIA_SAMPLE_PATHS.monitor]: 12,
  [MEDIA_SAMPLE_PATHS.carouselVideo[0]]: 5,
  [MEDIA_SAMPLE_PATHS.carouselVideo[1]]: 5,
}

export function isBuiltinMediaSample(url: unknown): url is string {
  return typeof url === "string" && BUILTIN_SAMPLE_SET.has(url)
}

/** 程序化逐帧合成示例（Canvas 流，无真实视频文件）。 */
export function isProceduralMediaSample(url: unknown): url is string {
  return typeof url === "string" && Object.hasOwn(PROCEDURAL_DURATIONS, url)
}

export function getProceduralMediaDuration(url: string): number {
  return PROCEDURAL_DURATIONS[url] ?? 0
}

const svgToDataUrl = (svg: string): string =>
  `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg.trim())}`

const SAMPLE_SVG_MAP: Record<string, string> = {
  [MEDIA_SAMPLE_PATHS.image]: svgToDataUrl(`
<svg xmlns="http://www.w3.org/2000/svg" width="960" height="540" viewBox="0 0 960 540">
  <defs>
    <linearGradient id="bg" x1="0" y1="0" x2="1" y2="1">
      <stop offset="0%" stop-color="#071326"/>
      <stop offset="55%" stop-color="#0c2342"/>
      <stop offset="100%" stop-color="#06101f"/>
    </linearGradient>
    <linearGradient id="towerA" x1="0" y1="0" x2="0" y2="1">
      <stop offset="0%" stop-color="#38bdf8"/>
      <stop offset="100%" stop-color="#1d4ed8"/>
    </linearGradient>
    <linearGradient id="towerB" x1="0" y1="0" x2="0" y2="1">
      <stop offset="0%" stop-color="#2dd4bf"/>
      <stop offset="100%" stop-color="#0f766e"/>
    </linearGradient>
    <radialGradient id="glow" cx="50%" cy="52%" r="42%">
      <stop offset="0%" stop-color="#38bdf8" stop-opacity="0.32"/>
      <stop offset="100%" stop-color="#38bdf8" stop-opacity="0"/>
    </radialGradient>
  </defs>
  <rect width="960" height="540" fill="url(#bg)"/>
  <ellipse cx="480" cy="310" rx="340" ry="150" fill="url(#glow)"/>
  <g stroke="#1e3a5f" stroke-width="1" opacity="0.55">
    <path d="M120 420 L480 250 L840 420 L480 510 Z" fill="#0a1c36" fill-opacity="0.7"/>
    <line x1="210" y1="378" x2="570" y2="468"/>
    <line x1="300" y1="335" x2="660" y2="425"/>
    <line x1="390" y1="292" x2="750" y2="382"/>
    <line x1="750" y1="378" x2="390" y2="468"/>
    <line x1="660" y1="335" x2="300" y2="425"/>
    <line x1="570" y1="292" x2="210" y2="382"/>
  </g>
  <g>
    <polygon points="430,150 495,180 495,355 430,325" fill="url(#towerA)" opacity="0.92"/>
    <polygon points="495,180 555,152 555,327 495,355" fill="#1e40af" opacity="0.88"/>
    <polygon points="430,150 490,122 555,152 495,180" fill="#7dd3fc"/>
    <polygon points="320,220 375,246 375,372 320,346" fill="url(#towerB)" opacity="0.9"/>
    <polygon points="375,246 422,224 422,350 375,372" fill="#115e59" opacity="0.9"/>
    <polygon points="320,220 367,198 422,224 375,246" fill="#5eead4"/>
    <polygon points="575,210 632,236 632,374 575,348" fill="url(#towerA)" opacity="0.84"/>
    <polygon points="632,236 684,212 684,350 632,374" fill="#172554" opacity="0.92"/>
    <polygon points="575,210 627,186 684,212 632,236" fill="#93c5fd"/>
  </g>
  <g fill="#0b1d35" stroke="#38bdf8" stroke-opacity="0.45">
    <rect x="36" y="44" width="210" height="128" rx="8"/>
    <rect x="714" y="44" width="210" height="128" rx="8"/>
  </g>
  <text x="54" y="76" fill="#7dd3fc" font-family="sans-serif" font-size="16" font-weight="600">智慧园区总览 · TWIN</text>
  <rect x="54" y="94" width="146" height="8" rx="4" fill="#38bdf8"/>
  <rect x="54" y="116" width="112" height="8" rx="4" fill="#2dd4bf"/>
  <rect x="54" y="138" width="168" height="8" rx="4" fill="#60a5fa"/>
  <text x="732" y="76" fill="#7dd3fc" font-family="sans-serif" font-size="16" font-weight="600">设备在线率 99.4%</text>
  <polyline points="732,144 762,126 792,134 824,104 856,114 898,90" fill="none" stroke="#38bdf8" stroke-width="3"/>
</svg>`),
  [MEDIA_SAMPLE_PATHS.carousel[0]]: svgToDataUrl(`
<svg xmlns="http://www.w3.org/2000/svg" width="960" height="540" viewBox="0 0 960 540">
  <defs>
    <linearGradient id="c1" x1="0" y1="0" x2="1" y2="1">
      <stop offset="0%" stop-color="#081b36"/>
      <stop offset="100%" stop-color="#0f3460"/>
    </linearGradient>
  </defs>
  <rect width="960" height="540" fill="url(#c1)"/>
  <circle cx="720" cy="270" r="165" fill="none" stroke="#38bdf8" stroke-width="2" stroke-dasharray="10 8" opacity="0.6"/>
  <circle cx="720" cy="270" r="115" fill="#0ea5e9" fill-opacity="0.16" stroke="#7dd3fc" stroke-width="2"/>
  <polygon points="675,210 765,210 790,330 650,330" fill="#38bdf8" fill-opacity="0.45" stroke="#bae6fd" stroke-width="2"/>
  <rect x="72" y="88" width="420" height="364" rx="14" fill="#071529" fill-opacity="0.72" stroke="#38bdf8" stroke-opacity="0.5"/>
  <text x="108" y="152" fill="#38bdf8" font-family="sans-serif" font-size="18" font-weight="700">01 / SMART CAMPUS</text>
  <text x="108" y="204" fill="#f8fafc" font-family="sans-serif" font-size="34" font-weight="700">智慧园区全域态势</text>
  <rect x="108" y="248" width="280" height="12" rx="6" fill="#0284c7"/>
  <rect x="108" y="280" width="220" height="12" rx="6" fill="#38bdf8"/>
  <rect x="108" y="312" width="320" height="12" rx="6" fill="#7dd3fc"/>
  <text x="108" y="388" fill="#94a3b8" font-family="sans-serif" font-size="18">楼宇自控 · 安防联动 · 空间孪生</text>
</svg>`),
  [MEDIA_SAMPLE_PATHS.carousel[1]]: svgToDataUrl(`
<svg xmlns="http://www.w3.org/2000/svg" width="960" height="540" viewBox="0 0 960 540">
  <defs>
    <linearGradient id="c2" x1="0" y1="0" x2="1" y2="1">
      <stop offset="0%" stop-color="#05231e"/>
      <stop offset="100%" stop-color="#0d4a3e"/>
    </linearGradient>
  </defs>
  <rect width="960" height="540" fill="url(#c2)"/>
  <rect x="72" y="88" width="816" height="364" rx="16" fill="#041b17" fill-opacity="0.72" stroke="#2dd4bf" stroke-opacity="0.5"/>
  <text x="112" y="150" fill="#34d399" font-family="sans-serif" font-size="18" font-weight="700">02 / CARBON &amp; ENERGY</text>
  <text x="112" y="202" fill="#ecfdf5" font-family="sans-serif" font-size="34" font-weight="700">双碳能耗实时监测</text>
  <polyline points="112,372 230,330 340,348 460,268 580,286 700,210 832,176" fill="none" stroke="#34d399" stroke-width="5"/>
  <g fill="#10b981" fill-opacity="0.4">
    <rect x="140" y="340" width="44" height="68" rx="6"/>
    <rect x="260" y="310" width="44" height="98" rx="6"/>
    <rect x="380" y="286" width="44" height="122" rx="6"/>
    <rect x="500" y="250" width="44" height="158" rx="6"/>
    <rect x="620" y="228" width="44" height="180" rx="6"/>
    <rect x="740" y="196" width="44" height="212" rx="6"/>
  </g>
</svg>`),
  [MEDIA_SAMPLE_PATHS.carousel[2]]: svgToDataUrl(`
<svg xmlns="http://www.w3.org/2000/svg" width="960" height="540" viewBox="0 0 960 540">
  <defs>
    <linearGradient id="c3" x1="0" y1="0" x2="1" y2="1">
      <stop offset="0%" stop-color="#271506"/>
      <stop offset="100%" stop-color="#542c0c"/>
    </linearGradient>
  </defs>
  <rect width="960" height="540" fill="url(#c3)"/>
  <rect x="72" y="88" width="816" height="364" rx="16" fill="#1c1005" fill-opacity="0.76" stroke="#f59e0b" stroke-opacity="0.55"/>
  <text x="112" y="150" fill="#fbbf24" font-family="sans-serif" font-size="18" font-weight="700">03 / PRODUCTION LINE</text>
  <text x="112" y="202" fill="#fffbeb" font-family="sans-serif" font-size="34" font-weight="700">智能产线数字孪生</text>
  <g stroke="#f59e0b" stroke-width="3" fill="#451a03">
    <rect x="120" y="276" width="160" height="96" rx="10"/>
    <rect x="396" y="276" width="160" height="96" rx="10"/>
    <rect x="672" y="276" width="160" height="96" rx="10"/>
    <line x1="280" y1="324" x2="396" y2="324"/>
    <line x1="556" y1="324" x2="672" y2="324"/>
  </g>
  <g fill="#fde68a" font-family="sans-serif" font-size="18" font-weight="600" text-anchor="middle">
    <text x="200" y="330">CNC 加工单元</text>
    <text x="476" y="330">视觉质检工位</text>
    <text x="752" y="330">AGV 立体入库</text>
  </g>
</svg>`),
}

export function getSampleImageDataUrl(url: string): string | undefined {
  return SAMPLE_SVG_MAP[url]
}

const pad2 = (n: number): string => String(Math.floor(Math.max(0, n))).padStart(2, "0")

/** Canvas 逐帧合成：内置视频示例（8s 动态遥测波形）与轮播视频两段。 */
export function renderProceduralMediaFrame(
  ctx: CanvasRenderingContext2D,
  url: string,
  w: number,
  h: number,
  timeSec: number,
): boolean {
  if (!isProceduralMediaSample(url) || w <= 0 || h <= 0) return false
  const t = Number.isFinite(timeSec) ? Math.max(0, timeSec) : 0
  ctx.save()
  ctx.clearRect(0, 0, w, h)

  if (url === MEDIA_SAMPLE_PATHS.monitor) {
    // 园区主干道监控：CAM-01 + 移动目标检测框 + REC 时间码模拟直播流
    const phase = (t % 12) / 12
    ctx.fillStyle = "#10161f"
    ctx.fillRect(0, 0, w, h)
    ctx.fillStyle = "#1a2432"
    ctx.beginPath()
    ctx.moveTo(w * 0.36, h * 0.24)
    ctx.lineTo(w * 0.64, h * 0.24)
    ctx.lineTo(w * 0.94, h)
    ctx.lineTo(w * 0.06, h)
    ctx.closePath()
    ctx.fill()

    ctx.strokeStyle = "#fbbf24"
    ctx.lineWidth = Math.max(2, w * 0.004)
    for (let i = 0; i < 6; i++) {
      const p0 = ((i / 6 + phase * 3) % 1)
      const y0 = h * (0.26 + p0 * p0 * 0.72)
      const y1 = Math.min(h, y0 + h * (0.03 + p0 * 0.08))
      ctx.beginPath()
      ctx.moveTo(w * 0.5, y0)
      ctx.lineTo(w * 0.5, y1)
      ctx.stroke()
    }

    const carP = (phase * 2) % 1
    const carY = h * (0.3 + carP * 0.52)
    const carX = w * (0.43 - carP * 0.14)
    const carW = w * (0.06 + carP * 0.08)
    const carH = h * (0.05 + carP * 0.07)
    ctx.fillStyle = "#38bdf8"
    ctx.fillRect(carX, carY, carW, carH)
    ctx.strokeStyle = "#22c55e"
    ctx.lineWidth = 2
    ctx.strokeRect(carX - 4, carY - 4, carW + 8, carH + 8)

    ctx.fillStyle = "rgba(8, 15, 26, 0.72)"
    ctx.fillRect(16, 14, Math.min(w - 32, 260), 34)
    ctx.fillStyle = "#e2e8f0"
    ctx.font = `600 ${Math.max(12, Math.round(h * 0.034))}px sans-serif`
    ctx.fillText("CAM-01 东门主干道", 26, 36)

    const blink = Math.floor(t * 2) % 2 === 0
    ctx.fillStyle = blink ? "#ef4444" : "#7f1d1d"
    ctx.beginPath()
    ctx.arc(w - 170, 30, 6, 0, Math.PI * 2)
    ctx.fill()
    ctx.fillStyle = "#f8fafc"
    const sec = Math.floor(t) % 60
    const min = Math.floor(t / 60) % 60
    ctx.fillText(`REC 14:${pad2(min)}:${pad2(sec)}`, w - 154, 36)
    ctx.restore()
    return true
  }

  const isInspect = url === MEDIA_SAMPLE_PATHS.carouselVideo[1]
  const isOverview = url === MEDIA_SAMPLE_PATHS.carouselVideo[0]
  const accent = isInspect ? "#a855f7" : isOverview ? "#2dd4bf" : "#38bdf8"
  const bgTop = isInspect ? "#160b2e" : isOverview ? "#06202a" : "#071428"
  const bgBottom = isInspect ? "#2a124c" : isOverview ? "#0d3b4c" : "#0d2847"

  if (typeof ctx.createLinearGradient === "function") {
    const grad = ctx.createLinearGradient(0, 0, w, h)
    grad.addColorStop(0, bgTop)
    grad.addColorStop(1, bgBottom)
    ctx.fillStyle = grad
  } else {
    ctx.fillStyle = bgTop
  }
  ctx.fillRect(0, 0, w, h)

  const dur = getProceduralMediaDuration(url) || 8
  const progress = (t % dur) / dur

  ctx.strokeStyle = "rgba(148, 163, 184, 0.16)"
  ctx.lineWidth = 1
  const step = Math.max(24, Math.round(w / 16))
  for (let x = 0; x < w; x += step) {
    ctx.beginPath()
    ctx.moveTo(x, 0)
    ctx.lineTo(x, h)
    ctx.stroke()
  }
  for (let y = 0; y < h; y += step) {
    ctx.beginPath()
    ctx.moveTo(0, y)
    ctx.lineTo(w, y)
    ctx.stroke()
  }

  const scanX = w * progress
  ctx.fillStyle = accent
  ctx.globalAlpha = 0.18
  ctx.fillRect(Math.max(0, scanX - w * 0.08), 0, w * 0.08, h)
  ctx.globalAlpha = 1

  ctx.strokeStyle = accent
  ctx.lineWidth = Math.max(2, w * 0.004)
  ctx.beginPath()
  for (let i = 0; i <= 32; i++) {
    const px = (w * 0.08) + (w * 0.84 * i) / 32
    const py = h * 0.56 + Math.sin(i * 0.45 + progress * Math.PI * 4) * (h * 0.14)
    if (i === 0) ctx.moveTo(px, py)
    else ctx.lineTo(px, py)
  }
  ctx.stroke()

  const title = isInspect
    ? "02 设备巡检 · 实时遥测"
    : isOverview
      ? "01 园区总览 · 空间态势"
      : "数字孪生态势演示 · REALTIME"
  ctx.fillStyle = "#f8fafc"
  ctx.font = `700 ${Math.max(14, Math.round(h * 0.05))}px sans-serif`
  ctx.fillText(title, w * 0.08, h * 0.18)

  ctx.fillStyle = accent
  ctx.font = `600 ${Math.max(12, Math.round(h * 0.036))}px monospace`
  ctx.fillText(`T+${t.toFixed(1)}s`, w * 0.08, h * 0.26)

  ctx.restore()
  return true
}

let cachedWavBytes: Uint8Array<ArrayBuffer> | null = null
let cachedAudioUrl: string | null = null

/** 16-bit PCM 合成 Cmaj9 环境和弦 WAV（零外链内置音频示例）。 */
export function buildSampleWavBytes(): Uint8Array<ArrayBuffer> {
  if (cachedWavBytes) return cachedWavBytes
  const sampleRate = 22050
  const durationSec = 6
  const numSamples = sampleRate * durationSec
  const dataSize = numSamples * 2
  const buffer = new ArrayBuffer(44 + dataSize)
  const view = new DataView(buffer)

  const writeAscii = (offset: number, str: string) => {
    for (let i = 0; i < str.length; i++) view.setUint8(offset + i, str.charCodeAt(i))
  }

  writeAscii(0, "RIFF")
  view.setUint32(4, 36 + dataSize, true)
  writeAscii(8, "WAVE")
  writeAscii(12, "fmt ")
  view.setUint32(16, 16, true)
  view.setUint16(20, 1, true)
  view.setUint16(22, 1, true)
  view.setUint32(24, sampleRate, true)
  view.setUint32(28, sampleRate * 2, true)
  view.setUint16(32, 2, true)
  view.setUint16(34, 16, true)
  writeAscii(36, "data")
  view.setUint32(40, dataSize, true)

  const freqs = [261.63, 329.63, 392.0, 493.88]
  for (let i = 0; i < numSamples; i++) {
    const t = i / sampleRate
    const fadeIn = Math.min(1, t / 0.4)
    const fadeOut = Math.min(1, (durationSec - t) / 0.6)
    const lfo = 0.82 + 0.18 * Math.sin(2 * Math.PI * 0.5 * t)
    let sample = 0
    for (let f = 0; f < freqs.length; f++) {
      sample += Math.sin(2 * Math.PI * freqs[f]! * t) * (0.28 / freqs.length)
    }
    const pcm = Math.max(-1, Math.min(1, sample * fadeIn * fadeOut * lfo))
    view.setInt16(44 + i * 2, Math.round(pcm * 32767), true)
  }

  cachedWavBytes = new Uint8Array(buffer)
  return cachedWavBytes
}

function buildSampleWavBlob(): Blob {
  return new Blob([buildSampleWavBytes()], { type: "audio/wav" })
}

function buildSampleWavDataUrl(): string {
  const bytes = buildSampleWavBytes()
  let binary = ""
  const chunk = 0x8000
  for (let offset = 0; offset < bytes.length; offset += chunk) {
    binary += String.fromCharCode(...bytes.subarray(offset, Math.min(offset + chunk, bytes.length)))
  }
  return `data:audio/wav;base64,${btoa(binary)}`
}

export function getSampleAudioUrl(): string {
  if (cachedAudioUrl) return cachedAudioUrl
  if (typeof URL !== "undefined" && typeof URL.createObjectURL === "function") {
    cachedAudioUrl = URL.createObjectURL(buildSampleWavBlob())
    return cachedAudioUrl
  }
  cachedAudioUrl = buildSampleWavDataUrl()
  return cachedAudioUrl
}

export function mediaBuiltinChoices(kind: MediaKind): { label: string; value: string }[] {
  switch (kind) {
    case "image":
      return [
        { label: "示例智慧园区封面", value: MEDIA_SAMPLE_PATHS.image },
        { label: "轮播示例：智慧园区", value: MEDIA_SAMPLE_PATHS.carousel[0] },
        { label: "轮播示例：能耗监测", value: MEDIA_SAMPLE_PATHS.carousel[1] },
        { label: "轮播示例：产线孪生", value: MEDIA_SAMPLE_PATHS.carousel[2] },
      ]
    case "video":
      return [
        { label: "数字孪生态势演示", value: MEDIA_SAMPLE_PATHS.video },
        { label: "深色世界地图.w.dv", value: "resources/深色世界地图.w.dv" },
        { label: "浅色世界地图.w_1.dv", value: "resources/浅色世界地图.w_1.dv" },
      ]
    case "monitor":
      return [{ label: "园区主干道监控 01", value: MEDIA_SAMPLE_PATHS.monitor }]
    case "pdf":
      return [{ label: "DataWind可视化白皮书 (3页)", value: MEDIA_SAMPLE_PATHS.pdf }]
    case "carousel":
      return [
        { label: "轮播示例：智慧园区", value: MEDIA_SAMPLE_PATHS.carousel[0] },
        { label: "轮播示例：能耗监测", value: MEDIA_SAMPLE_PATHS.carousel[1] },
        { label: "轮播示例：产线孪生", value: MEDIA_SAMPLE_PATHS.carousel[2] },
      ]
    case "carouselVideo":
      return [
        { label: "轮播视频：园区总览", value: MEDIA_SAMPLE_PATHS.carouselVideo[0] },
        { label: "轮播视频：设备巡检", value: MEDIA_SAMPLE_PATHS.carouselVideo[1] },
      ]
    case "audio":
      return [{ label: "示例环境音效 (6s)", value: MEDIA_SAMPLE_PATHS.audio }]
  }
}

/** 运行时生成合法 PDF 1.4 三页字节流（DataWind 可视化白皮书，零外链内置示例）。 */
let cachedPdfBytes: Uint8Array<ArrayBuffer> | null = null

export function buildSamplePdfBytes(): Uint8Array<ArrayBuffer> {
  if (cachedPdfBytes) return cachedPdfBytes.slice()
  const pages = [
    {
      bg: "0.05 0.11 0.21",
      accent: "0.22 0.74 0.97",
      title: "DataWind Visualization Whitepaper",
      subtitle: "Page 1 / 3 - Smart Campus & Digital Twin Overview",
    },
    {
      bg: "0.04 0.16 0.15",
      accent: "0.18 0.83 0.75",
      title: "Dual-Backend Rendering Architecture",
      subtitle: "Page 2 / 3 - Unified Bevy egui Renderer & Media Pipeline",
    },
    {
      bg: "0.15 0.09 0.24",
      accent: "0.66 0.33 0.97",
      title: "Dynamic Data & Multi-State Runtime",
      subtitle: "Page 3 / 3 - Conditional Styles, Bindings & Scripting",
    },
  ]

  const objects: string[] = []
  objects[1] = "<< /Type /Catalog /Pages 2 0 R >>"
  objects[2] = "<< /Type /Pages /Kids [4 0 R 5 0 R 6 0 R] /Count 3 >>"
  objects[3] = "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>"

  pages.forEach((p, idx) => {
    const pageObjId = 4 + idx
    const contentObjId = 7 + idx
    const stream = [
      `${p.bg} rg 0 0 842 595 re f`,
      `${p.accent} rg 60 440 722 8 re f`,
      `BT /F1 28 Tf 1 1 1 rg 60 475 Td (${p.title}) Tj ET`,
      `BT /F1 16 Tf 0.82 0.88 0.95 rg 60 395 Td (${p.subtitle}) Tj ET`,
      `${p.accent} rg 60 220 180 110 re f`,
      `0.12 0.24 0.38 rg 270 220 220 110 re f`,
      `0.16 0.32 0.48 rg 520 220 262 110 re f`,
    ].join("\n")
    objects[pageObjId] =
      `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 842 595] ` +
      `/Resources << /Font << /F1 3 0 R >> >> /Contents ${contentObjId} 0 R >>`
    objects[contentObjId] = `<< /Length ${stream.length} >>\nstream\n${stream}\nendstream`
  })

  const encoder = new TextEncoder()
  const chunks: Uint8Array[] = []
  const offsets: number[] = [0]
  let byteLength = 0

  const push = (text: string) => {
    const encoded = encoder.encode(text)
    chunks.push(encoded)
    byteLength += encoded.byteLength
  }

  push("%PDF-1.4\n")
  for (let id = 1; id < objects.length; id++) {
    offsets[id] = byteLength
    push(`${id} 0 obj\n${objects[id]}\nendobj\n`)
  }

  const xrefOffset = byteLength
  push(`xref\n0 ${objects.length}\n`)
  push("0000000000 65535 f \n")
  for (let id = 1; id < objects.length; id++) {
    push(`${String(offsets[id]!).padStart(10, "0")} 00000 n \n`)
  }
  push(`trailer\n<< /Size ${objects.length} /Root 1 0 R >>\nstartxref\n${xrefOffset}\n%%EOF\n`)

  const merged = new Uint8Array(byteLength)
  let cursor = 0
  for (const chunk of chunks) {
    merged.set(chunk, cursor)
    cursor += chunk.byteLength
  }
  cachedPdfBytes = new Uint8Array(merged)
  return cachedPdfBytes.slice()
}

export function buildSamplePdfBlob(): Blob {
  return new Blob([buildSamplePdfBytes()], { type: "application/pdf" })
}

let cachedPdfObjectUrl: string | null = null

export function getSamplePdfUrl(): string {
  if (cachedPdfObjectUrl) return cachedPdfObjectUrl
  if (typeof URL !== "undefined" && typeof URL.createObjectURL === "function") {
    cachedPdfObjectUrl = URL.createObjectURL(buildSamplePdfBlob())
    return cachedPdfObjectUrl
  }
  return MEDIA_SAMPLE_PATHS.pdf
}

/** 无 pdf Worker 环境下的 3 页白皮书 Canvas 兜底渲染器（与 data-wind 同构）。 */
export function renderFallbackWhitepaperPdfPage(
  canvas: HTMLCanvasElement,
  pageNumber: number,
): { page: number; pages: number } {
  const pages = 3
  const page = Math.min(pages, Math.max(1, Math.trunc(pageNumber) || 1))
  if (!canvas.width || canvas.width < 32) canvas.width = 960
  if (!canvas.height || canvas.height < 32) canvas.height = 680
  const w = canvas.width
  const h = canvas.height
  const ctx = canvas.getContext("2d")
  if (!ctx) return { page, pages }

  const themes = [
    {
      bg: "#0c192c",
      accent: "#38bdf8",
      badge: "CHAPTER 01 / OVERVIEW",
      title: "DataWind 可视化白皮书",
      subtitle: "第 1 / 3 页 · 智慧园区与数字孪生全链路底座",
    },
    {
      bg: "#092420",
      accent: "#2dd4bf",
      badge: "CHAPTER 02 / DUAL ENGINE",
      title: "Bevy egui 同构渲染架构",
      subtitle: "第 2 / 3 页 · 实时着色管线与媒体解码上传",
    },
    {
      bg: "#211336",
      accent: "#a855f7",
      badge: "CHAPTER 03 / DATA & RUNTIME",
      title: "动态数据绑定与多状态交互引擎",
      subtitle: "第 3 / 3 页 · 条件样式、跨组件联动与二次开发脚本",
    },
  ] as const

  const theme = themes[page - 1]!
  ctx.save()
  ctx.fillStyle = theme.bg
  ctx.fillRect(0, 0, w, h)

  ctx.fillStyle = theme.accent
  ctx.fillRect(w * 0.07, h * 0.12, w * 0.86, Math.max(4, h * 0.012))

  ctx.fillStyle = theme.accent
  ctx.font = `700 ${Math.max(12, Math.round(h * 0.026))}px sans-serif`
  ctx.fillText(theme.badge, w * 0.07, h * 0.21)

  ctx.fillStyle = "#f8fafc"
  ctx.font = `700 ${Math.max(18, Math.round(h * 0.052))}px sans-serif`
  ctx.fillText(theme.title, w * 0.07, h * 0.30)

  ctx.fillStyle = "#cbd5e1"
  ctx.font = `500 ${Math.max(13, Math.round(h * 0.03))}px sans-serif`
  ctx.fillText(theme.subtitle, w * 0.07, h * 0.37)

  for (let i = 0; i < 3; i++) {
    const cardW = w * 0.26
    const cardH = h * 0.34
    const cardX = w * 0.07 + i * (cardW + w * 0.04)
    const cardY = h * 0.46
    ctx.fillStyle = i === page - 1 ? theme.accent : "rgba(148, 163, 184, 0.16)"
    ctx.fillRect(cardX, cardY, cardW, cardH)
  }
  ctx.restore()
  return { page, pages }
}
