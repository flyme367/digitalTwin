import assert from "node:assert/strict"
import { describe, it } from "node:test"
import React from "react"
import { renderToStaticMarkup } from "react-dom/server"

import { MediaConfigPanel } from "@/components/inspector/MediaConfigPanel"
import { TooltipProvider } from "@/components/ui/tooltip"
import { COMPONENT_PRESETS, type EditableLayer } from "@/lib/editorTypes"
import {
  LayerInteractions,
  mediaActionCommand,
  parseWidgetCustomMediaCommand,
  ruleMatchesMediaTrigger,
} from "@/lib/layerInteractions"
import {
  applyOptionPropertyValue,
  evaluateOptionRoleOverrides,
} from "@/lib/optionRoleRuntime"
import {
  DEFAULT_MONITOR_HLS_URL,
  MEDIA_DEFAULT_SIZE,
  MEDIA_PDF_FONT_FAMILIES,
  MEDIA_WIDGET_META,
  defaultMediaState,
  mediaCatalog,
  type MediaKind,
} from "@/media/catalog"
import { InspectorPanel } from "@/components/InspectorPanel"
import type { Scene } from "@/lib/projects"
import { DEFAULT_BOARD_SETTINGS } from "@/lib/editorTypes"
import {
  ShanhaibiMediaAudioIcon,
  ShanhaibiMediaCarouselIcon,
  ShanhaibiMediaCarouselVideoIcon,
  ShanhaibiMediaImageIcon,
  ShanhaibiMediaMonitorIcon,
  ShanhaibiMediaPdfIcon,
  ShanhaibiMediaVideoIcon,
} from "@/components/BoardIcons"
import { SHANHAIBI_TOOLTIPS } from "@/lib/shanhaibiTooltips"
import {
  MediaRuntimeManager,
  applyCacheBustUrl,
  computeMediaAutoSizePx,
  foreshortenMediaRectSize,
  resolvePdfCssFontFamily,
  type MediaRuntimeHost,
} from "@/media/mediaRuntime"
import { encodeMediaColorRgba } from "@/media/wire"
import { serializeCanvasDocument } from "@/lib/twinRenderer"
import { isSafeMediaStreamUrl, isSafeWireUrl } from "@/lib/urlSafety"
import { EDITOR_SHORTCUTS, matchEditorShortcut } from "@/lib/editorShortcuts"

function noop() {}

function makeMediaLayer(kind: MediaKind, name = MEDIA_WIDGET_META[kind].typeLabel): EditableLayer {
  const presetMap: Record<MediaKind, string> = {
    image: "media-image",
    video: "media-video",
    monitor: "media-monitor",
    carousel: "media-carousel",
    carouselVideo: "media-carousel-video",
    pdf: "media-pdf",
    audio: "media-audio",
  }
  return {
    id: `media-${kind}-1`,
    name,
    category: "media",
    presetId: presetMap[kind],
    center: [0, 0, 0],
    size: [MEDIA_DEFAULT_SIZE[kind][0] / 120, 1, MEDIA_DEFAULT_SIZE[kind][1] / 120],
    color: [1, 1, 1],
    opacity: 1,
    media: defaultMediaState(kind, []),
  }
}

const ALL_OPEN = {
  basic: true,
  image: true,
  carousel: true,
  "carousel-indicator": true,
  anaphase: true,
  monitor: true,
  play: true,
  nodeSetting: true,
  display: true,
  space: true,
  responsive: true,
  border: true,
  background: true,
  cover: true,
}

function renderMediaPanel(layer: EditableLayer, openSections = ALL_OPEN): string {
  return renderToStaticMarkup(
    React.createElement(
      TooltipProvider,
      null,
      React.createElement(MediaConfigPanel, {
        layer,
        disabled: false,
        onUpdateLayer: noop,
        defaultOpenSections: openSections,
      }),
    ),
  )
}

function sectionTitlesInOrder(html: string): string[] {
  const matches = [...html.matchAll(/aria-label="([^"]+)菜单"/g)]
  return matches.map((m) => m[1]!.replace(/&amp;/g, "&"))
}

describe("ShanHaiBi v4.7.14 Media 7 components 1:1 parity", () => {
  it("matches exact component library order, counts, sizes, themes, and official docs URLs", () => {
    const mediaPresets = COMPONENT_PRESETS.filter((p) => p.category === "media")
    assert.deepEqual(
      mediaPresets.map((p) => p.id),
      [
        "media-image",
        "media-video",
        "media-monitor",
        "media-carousel",
        "media-carousel-video",
        "media-pdf",
        "media-audio",
      ],
    )
    assert.deepEqual(
      mediaPresets.map((p) => p.name),
      ["图片", "视频", "监控", "轮播图", "轮播视频", "基础PDF", "音频"],
    )
    // dark = 7, light = 0
    assert.equal(mediaPresets.filter((p) => p.themes?.includes("dark")).length, 7)
    assert.equal(mediaPresets.filter((p) => p.themes?.includes("light")).length, 0)
    // default sizes
    assert.deepEqual(MEDIA_DEFAULT_SIZE, {
      image: [200, 200],
      video: [200, 200],
      monitor: [200, 200],
      carousel: [200, 200],
      carouselVideo: [200, 200],
      pdf: [1047, 586],
      audio: [457, 54],
    })
    assert.deepEqual(
      mediaCatalog.map((m) => m.kind),
      ["image", "video", "monitor", "carousel", "carouselVideo", "pdf", "audio"],
    )
    for (const kind of Object.keys(MEDIA_WIDGET_META) as MediaKind[]) {
      assert.match(MEDIA_WIDGET_META[kind].docUrl, /^https:\/\/www\.shanhaibi\.com\/docs\/v1\//)
    }
    assert.equal(MEDIA_WIDGET_META.image.version, "0.1.0")
    assert.equal(MEDIA_WIDGET_META.video.version, "0.1.1")
    assert.equal(MEDIA_WIDGET_META.monitor.version, "0.1.1")
    assert.equal(MEDIA_WIDGET_META.carousel.version, "0.1.0")
    assert.equal(MEDIA_WIDGET_META.carouselVideo.version, "0.1.0")
    assert.equal(MEDIA_WIDGET_META.pdf.version, "0.1.1")
    assert.equal(MEDIA_WIDGET_META.audio.version, "0.1.1")
    assert.ok(MEDIA_PDF_FONT_FAMILIES.includes("系统默认字体"))
  })

  it("matches exact live v4.7.14 defaults for all 7 widgets", () => {
    const img = defaultMediaState("image")
    assert.equal(img.objectFit, "stretch")
    assert.equal(img.centerMode, "contain")
    assert.equal(img.animType, "cw")
    assert.equal(img.selectedFit, "stretch")
    assert.equal(img.showBorder, false)
    assert.equal(img.showBackground, false)
    assert.equal(img.backgroundFit, "tile")

    const video = defaultMediaState("video")
    assert.equal(video.muted, true)
    assert.equal(video.autoplay, true)
    assert.equal(video.loop, true)

    const monitor = defaultMediaState("monitor")
    assert.equal(monitor.srcs?.length, 0)
    assert.equal(monitor.hlsSrc, DEFAULT_MONITOR_HLS_URL)
    assert.equal(monitor.rtspSrc, "rtsp://")
    assert.equal(monitor.rtmpSrc, "rtmp://")
    assert.equal(monitor.flvSrc, "")

    const carousel = defaultMediaState("carousel")
    assert.equal(carousel.arrows, "never")
    assert.equal(carousel.indicatorEnabled, true)

    const pdf = defaultMediaState("pdf")
    assert.equal(pdf.buttonFont?.size, 30)
    assert.equal(pdf.pdfButtonSize, 30)

    const audio = defaultMediaState("audio")
    assert.equal(audio.autoplay, true)
    assert.equal(audio.audioNodes?.length, 1)
    assert.equal(audio.audioNodes?.[0]?.name, "节点1")
    assert.equal(audio.audioNodes?.[0]?.timeSec, 0)
  })

  it("renders exact section order, zero extra sections/fields, and exact v4.7.14 labels", () => {
    const tail = ["大小&位置", "响应式布局", "边框设置", "背景设置", "组件封面"]
    const expectedOrder: Record<MediaKind, string[]> = {
      image: ["基本设置", "图片设置", "后期", "展示设置", ...tail],
      video: ["基本设置", "后期", "播放设置", ...tail],
      monitor: ["基本设置", "监控设置", ...tail],
      carousel: ["基本设置", "轮播图设置", "切换按钮", "展示设置", ...tail],
      carouselVideo: ["基本设置", "播放设置", ...tail],
      pdf: ["基本设置", ...tail],
      audio: ["基本设置", "播放设置", "交互节点设置", ...tail],
    }

    for (const kind of Object.keys(expectedOrder) as MediaKind[]) {
      const layer = makeMediaLayer(kind)
      const html = renderMediaPanel(layer)
      assert.deepEqual(sectionTitlesInOrder(html), expectedOrder[kind], `Section order mismatch for ${kind}`)
      assert.equal(html.includes("二次开发示例"), false, `${kind} should not render 二次开发示例`)
      assert.equal(html.includes("是否加载"), false, `${kind} should not render 是否加载`)
      assert.equal(html.includes("高斯模糊"), false, `${kind} should not render 高斯模糊`)
      assert.ok(html.includes("查看教程"), `${kind} should link to official tutorial`)
      assert.ok(html.includes(MEDIA_WIDGET_META[kind].docUrl), `${kind} should link exact docUrl`)
      assert.ok(html.includes(`aria-label="${SHANHAIBI_TOOLTIPS.widgetNoEvents}"`))
      assert.ok(html.includes(`aria-label="${SHANHAIBI_TOOLTIPS.widgetCover}"`))
      assert.ok(html.includes("点击选择文件") || kind === "monitor")
      assert.ok(html.includes("背景图/视频"))
      assert.ok(html.includes("组件旋转"))
      assert.ok(html.includes("截图"))
      assert.ok(html.includes("截屏"))
    }

    // Specific field assertions
    const cvHtml = renderMediaPanel(makeMediaLayer("carouselVideo"))
    assert.equal(cvHtml.includes("预加载"), false)
    assert.ok(cvHtml.includes("循环播放"))
    assert.ok(cvHtml.includes("播放速度"))
    assert.ok(cvHtml.includes("音量"))
    assert.ok(cvHtml.includes("自动播放"))
    assert.ok(cvHtml.includes("静音"))
    assert.ok(cvHtml.includes("隐藏控制条"))

    const audioHtml = renderMediaPanel(makeMediaLayer("audio"))
    assert.equal(audioHtml.includes("静音"), false)
    assert.equal(audioHtml.includes("黑色背景透明"), false)
    assert.ok(audioHtml.includes("交互节点设置"))
    assert.ok(audioHtml.includes("配置1"))
    assert.ok(audioHtml.includes("节点名称"))
    assert.ok(audioHtml.includes("节点值"))
    assert.ok(audioHtml.includes("从开始播放"))

    const videoHtml = renderMediaPanel(makeMediaLayer("video"))
    assert.ok(videoHtml.includes("预加载"))
    assert.ok(videoHtml.includes("静音"))
    assert.ok(videoHtml.includes("从头播放"))

    const monitorHtml = renderMediaPanel(makeMediaLayer("monitor"))
    assert.ok(monitorHtml.includes("HLS监控地址"))
    assert.ok(monitorHtml.includes("隐藏时保持视频流"))
    assert.ok(monitorHtml.includes("首次加载超时时间"))
    assert.ok(monitorHtml.includes("自适应大小"))
    assert.equal(monitorHtml.includes("优化延迟"), false) // HLS hides 优化延迟
  })

  it("supports optionRoleRuntime dynamic data field binding for single & multi-row carousel URLs", () => {
    const img = makeMediaLayer("image")
    const updatedImg = applyOptionPropertyValue(img, "image", "https://example.com/pic.png")
    assert.deepEqual(updatedImg.media?.srcs, ["https://example.com/pic.png"])

    const updatedOpacity = applyOptionPropertyValue(img, "contrast", 2.5)
    assert.equal(updatedOpacity.media?.postProcess?.contrast, 2.5)

    const carousel: EditableLayer = {
      ...makeMediaLayer("carousel"),
      widgetConfig: {
        optionRoleMeta: {
          relatedFields: {
            "carousel-image": {
              key: "carousel-image",
              label: "图片地址",
              boundField: "Banner.url",
              boundSourceId: "ds-banner",
            },
          },
        },
      },
    }
    const resolved = evaluateOptionRoleOverrides(carousel, {
      dataSources: [
        {
          id: "ds-banner",
          name: "Banner",
          type: "static",
          tables: [
            {
              name: "Sheet1",
              columns: [{ name: "url", type: "string" }],
              rows: [
                { url: "https://example.com/1.png" },
                { url: "https://example.com/2.png" },
              ],
            },
          ],
        } as never,
      ],
      conditionContext: { conditions: [], params: {} } as never,
    })
    assert.deepEqual(resolved.media?.srcs, [
      "https://example.com/1.png",
      "https://example.com/2.png",
    ])
  })

  it("handles v4.7.14 triggers, audio node matching, excludeTransparent, and widget-custom media commands", () => {
    assert.equal(mediaActionCommand("seekTimeMedia", "12.5"), '{"cmd":"seekSec","value":12.5}')
    assert.equal(mediaActionCommand("stopMedia", undefined), '{"cmd":"stop"}')
    assert.equal(mediaActionCommand("switchCarouselImage", "next"), '{"cmd":"switchSlide","value":"next"}')
    assert.deepEqual(parseWidgetCustomMediaCommand('{"mediaAction":"seekTimeMedia","value":"5"}'), {
      mediaAction: "seekTimeMedia",
      value: "5",
    })

    // excludeTransparent filtering
    assert.equal(
      ruleMatchesMediaTrigger(
        { id: "r1", enabled: true, trigger: "click", action: "noop", target: "__self__", delayMs: 0, excludeTransparent: true },
        "click",
        { opaque: false },
      ),
      false,
    )
    assert.equal(
      ruleMatchesMediaTrigger(
        { id: "r1", enabled: true, trigger: "click", action: "noop", target: "__self__", delayMs: 0, excludeTransparent: true },
        "click",
        { opaque: true },
      ),
      true,
    )

    // audioNodeReached matching
    assert.equal(
      ruleMatchesMediaTrigger(
        { id: "r2", enabled: true, trigger: "audioNodeReached", action: "noop", target: "__self__", delayMs: 0, audioNodeName: "节点2" },
        "audioNodeReached",
        { nodeName: "节点1" },
      ),
      false,
    )
    assert.equal(
      ruleMatchesMediaTrigger(
        { id: "r2", enabled: true, trigger: "audioNodeReached", action: "noop", target: "__self__", delayMs: 0, audioNodeName: "节点2" },
        "audioNodeReached",
        { nodeName: "节点2" },
      ),
      true,
    )

    // Legacy trigger alias compatibility
    assert.equal(
      ruleMatchesMediaTrigger(
        { id: "r3", enabled: true, trigger: "mediaEnded", action: "noop", target: "__self__", delayMs: 0 },
        "videoEnded",
      ),
      true,
    )

    // LayerInteractions executes widget-custom media command
    const videoLayer: EditableLayer = {
      ...makeMediaLayer("video"),
      interactions: [
        {
          id: "r-seek",
          enabled: true,
          trigger: "click",
          action: "widget-custom",
          target: "__self__",
          delayMs: 0,
          actionPayload: JSON.stringify({ mediaAction: "seekTimeMedia", value: 9 }),
        },
      ],
    }
    const runner = new LayerInteractions()
    const out = runner.run(
      {
        mode: "preview",
        activeBoard: {
          id: "b1",
          name: "主看板",
          settings: { ...DEFAULT_BOARD_SETTINGS },
          scene: { view: "board", background: "#000000", cuboids: [videoLayer] } as Scene,
        },
      },
      videoLayer.id,
      "click",
    )
    assert.deepEqual(out.effects, [
      { type: "media", targetId: videoLayer.id, command: '{"cmd":"seekSec","value":9}' },
    ])
  })

  it("renders full Data Tab sections and accurate Code Tab version for media widgets", () => {
    const audioLayer = makeMediaLayer("audio")
    const scene: Scene = { view: "board", background: "#000000", cuboids: [audioLayer] }
    const dataHtml = renderToStaticMarkup(
      React.createElement(
        TooltipProvider,
        null,
        React.createElement(InspectorPanel, {
          boardName: "看板1",
          isBoard: true,
          scene,
          settings: { ...DEFAULT_BOARD_SETTINGS },
          selectedLayer: audioLayer,
          grid: false,
          rulers: false,
          disabled: false,
          activeTab: "data",
          onTabChange: noop,
          onUpdateLayer: noop,
          onUpdateSettings: noop,
          onBackgroundChange: noop,
          onGridChange: noop,
          onRulersChange: noop,
          interactions: [],
          onInteractionsChange: noop,
          dataSources: [],
          onDataSourcesChange: noop,
        } as never),
      ),
    )
    for (const label of ["数据联动", "选中传递", "数据筛选", "数据条件字段", "动态数据字段", "看板公共数据", "组件自有数据", "添加数据"]) {
      assert.ok(dataHtml.includes(label), `Missing data tab section: ${label}`)
    }

    const codeHtml = renderToStaticMarkup(
      React.createElement(
        TooltipProvider,
        null,
        React.createElement(InspectorPanel, {
          boardName: "看板1",
          isBoard: true,
          scene,
          settings: { ...DEFAULT_BOARD_SETTINGS },
          selectedLayer: audioLayer,
          grid: false,
          rulers: false,
          disabled: false,
          activeTab: "code",
          onTabChange: noop,
          onUpdateLayer: noop,
          onUpdateSettings: noop,
          onBackgroundChange: noop,
          onGridChange: noop,
          onRulersChange: noop,
          interactions: [],
          onInteractionsChange: noop,
          dataSources: [],
          onDataSourcesChange: noop,
        } as never),
      ),
    )
    assert.ok(codeHtml.includes("0.1.1"))
    assert.ok(codeHtml.includes("二次开发"))
  })

  it("exports 7 distinct vector icons for media layer tree rows", () => {
    const icons = [
      ShanhaibiMediaImageIcon,
      ShanhaibiMediaVideoIcon,
      ShanhaibiMediaMonitorIcon,
      ShanhaibiMediaCarouselIcon,
      ShanhaibiMediaCarouselVideoIcon,
      ShanhaibiMediaPdfIcon,
      ShanhaibiMediaAudioIcon,
    ]
    const svgs = icons.map((Icon) => renderToStaticMarkup(React.createElement(Icon)))
    assert.equal(new Set(svgs).size, 7)
  })

  it("validates dt-media:// and ws(s):// stream URLs while rejecting unsafe variants", () => {
    assert.equal(isSafeWireUrl("dt-media://a1b2c3-d4e5.png"), true)
    assert.equal(isSafeWireUrl("dt-media://.."), false)
    assert.equal(isSafeWireUrl("dt-media://../etc/passwd"), false)
    assert.equal(isSafeWireUrl("dt-media://foo/bar"), false)
    assert.equal(isSafeMediaStreamUrl("ws://"), true)
    assert.equal(isSafeMediaStreamUrl("wss://"), true)
    assert.equal(isSafeMediaStreamUrl("ws://127.0.0.1:8080/live/cam.flv"), true)
    assert.equal(isSafeMediaStreamUrl("wss://stream.example.com/cam.flv?token=1"), true)
    assert.equal(isSafeMediaStreamUrl("ws://bad host/cam.flv"), false)
    assert.equal(isSafeMediaStreamUrl("ws://127.0.0.1:8080/%2e%2e/secret.flv"), false)
  })

  it("computes auto-size for image frameFollowsImage (contain/cover/originalSize) and monitor autoSize", () => {
    assert.deepEqual(
      computeMediaAutoSizePx(
        { kind: "image", frameFollowsImage: true, objectFit: "center", centerMode: "contain" },
        [200, 200],
        [400, 200],
      ),
      [200, 100],
    )
    assert.deepEqual(
      computeMediaAutoSizePx(
        { kind: "image", frameFollowsImage: true, objectFit: "center", centerMode: "contain" },
        [200, 200],
        [200, 400],
      ),
      [100, 200],
    )
    assert.deepEqual(
      computeMediaAutoSizePx(
        { kind: "image", frameFollowsImage: true, objectFit: "center", centerMode: "cover" },
        [200, 200],
        [400, 200],
      ),
      [400, 200],
    )
    assert.deepEqual(
      computeMediaAutoSizePx(
        { kind: "image", frameFollowsImage: true, objectFit: "center", originalSize: true },
        [200, 200],
        [640, 360],
      ),
      [640, 360],
    )
    assert.equal(
      computeMediaAutoSizePx(
        { kind: "image", frameFollowsImage: true, objectFit: "stretch" },
        [200, 200],
        [400, 200],
      ),
      null,
    )
    assert.deepEqual(
      computeMediaAutoSizePx({ kind: "monitor", autoSize: true }, [200, 200], [1920, 1080]),
      [200, 113],
    )
  })

  it("maps all 19 MEDIA_PDF_FONT_FAMILIES to valid CSS font stacks and busts HTTP cache URLs safely", () => {
    for (const family of MEDIA_PDF_FONT_FAMILIES) {
      const css = resolvePdfCssFontFamily(family)
      assert.ok(css.length > 0, `empty CSS font stack for ${family}`)
    }
    assert.match(resolvePdfCssFontFamily("DejaVu Sans Mono"), /monospace/i)
    assert.match(resolvePdfCssFontFamily("宋体"), /serif/i)
    assert.match(resolvePdfCssFontFamily("楷体"), /Kaiti/i)

    assert.equal(
      applyCacheBustUrl("https://example.com/a.png", true, "n1"),
      "https://example.com/a.png?_dt_nc=n1",
    )
    assert.equal(
      applyCacheBustUrl("https://example.com/a.png?v=1#top", true, "n2"),
      "https://example.com/a.png?v=1&_dt_nc=n2#top",
    )
    assert.equal(applyCacheBustUrl("https://example.com/a.png", false, "n3"), "https://example.com/a.png")
    assert.equal(applyCacheBustUrl("data:image/png;base64,AAAA", true, "n4"), "data:image/png;base64,AAAA")
    assert.equal(applyCacheBustUrl("blob:https://x/123", true, "n5"), "blob:https://x/123")
    assert.equal(applyCacheBustUrl("dt-media://abc", true, "n6"), "dt-media://abc")
    // Existing _dt_nc param is replaced rather than duplicated
    assert.equal(
      applyCacheBustUrl("https://example.com/a.png?v=1&_dt_nc=old#top", true, "new1"),
      "https://example.com/a.png?v=1&_dt_nc=new1#top",
    )
    // wire.ts color encoding matches 0xRRGGBBAA decoded by paint.rs (never ABGR!)
    assert.equal(encodeMediaColorRgba("#0089ff", 0), 0x0089ffff)
    assert.equal(encodeMediaColorRgba("#00ff00", 0), 0x00ff00ff)
    assert.equal(encodeMediaColorRgba("#333333", 0), 0x333333ff)
    assert.equal(encodeMediaColorRgba("#369", 0), 0x336699ff)
    assert.equal(encodeMediaColorRgba("#336699c8", 0), 0x336699c8)
    // 3D foreshortening matches engine-rs foreshorten_3d_rect
    const [fw, fh] = foreshortenMediaRectSize(200, 200, 60, 60)
    assert.ok(Math.abs(fw - 100) < 0.01)
    assert.ok(Math.abs(fh - 100) < 0.01)
  })

  it("serializes ${id}::bg for static image backgrounds and skips cached static image preload when disableCache is enabled", () => {
    const imgWithBg: EditableLayer = {
      ...makeMediaLayer("image"),
      id: "img-bg-1",
      media: {
        ...defaultMediaState("image", ["https://cdn.example.com/fg.png"]),
        disableCache: true,
        showBackground: true,
        backgroundSrc: "https://cdn.example.com/bg.png",
      },
    }
    const videoWithBgVideo: EditableLayer = {
      ...makeMediaLayer("video"),
      id: "vid-bg-2",
      media: {
        ...defaultMediaState("video", ["https://cdn.example.com/main.mp4"]),
        showBackground: true,
        backgroundSrc: "https://cdn.example.com/bg-loop.mp4",
      },
    }
    const imgWithBlurredBg: EditableLayer = {
      ...makeMediaLayer("image"),
      id: "img-bg-blur",
      media: {
        ...defaultMediaState("image", ["https://cdn.example.com/fg.png"]),
        showBackground: true,
        backgroundSrc: "https://cdn.example.com/bg.png",
        backgroundBlur: 12,
      },
    }
    const serialized = serializeCanvasDocument({
      mode: "editor",
      activeBoard: {
        id: "b-bg",
        name: "BG",
        scene: { view: "board", background: "#000000", cuboids: [imgWithBg, videoWithBgVideo, imgWithBlurredBg] },
      },
    })
    assert.equal(serialized.mediaUrls.has("img-bg-1"), false, "disableCache image must not use static cached preload")
    assert.equal(serialized.mediaUrls.get("img-bg-1::bg"), "https://cdn.example.com/bg.png")
    assert.equal(serialized.mediaUrls.has("vid-bg-2::bg"), false, "video backgroundSrc must decode via MediaRuntimeManager")
    assert.equal(serialized.mediaUrls.has("img-bg-blur::bg"), false, "blurred background image must decode via MediaRuntimeManager to avoid unblurred race")
  })

  it("executes runtime background image/video+blur, disableCache, frameFollowsImage, carouselImageClick, audioNodeReached, videoEnded, excludeTransparent, PDF fonts, and Monitor lifecycle", async () => {
    type Listener = () => void
    const createdVideos: Array<{
      src: string
      muted: boolean
      loop: boolean
      paused: boolean
      ended: boolean
      currentTime: number
      duration: number
      readyState: number
      videoWidth: number
      videoHeight: number
      volume: number
      playbackRate: number
      playsInline: boolean
      preload: string
      crossOrigin: string
      listeners: Map<string, Set<Listener>>
      removedSrc: boolean
      addEventListener(type: string, fn: Listener): void
      emit(type: string): void
      play(): Promise<void>
      pause(): void
      removeAttribute(attr: string): void
      load(): void
    }> = []
    const createdImages: Array<{ src: string; naturalWidth: number; naturalHeight: number }> = []
    const canvasFonts: string[] = []
    const canvasFilters: string[] = []
    let imageNaturalDims: [number, number] = [400, 200]
    let imageAlphaPixel = (x: number, _y: number) => (x < 2 ? 0 : 255)

    const rafCallbacks = new Map<number, (now: number) => void>()
    let rafSeq = 1
    const origDocument = globalThis.document
    const origImage = globalThis.Image
    const origAudio = globalThis.Audio
    const origRaf = globalThis.requestAnimationFrame
    const origCancelRaf = globalThis.cancelAnimationFrame

    function makeMockCanvas() {
      const canvas = {
        width: 16,
        height: 16,
        getContext(_type: string) {
          let currentFilter = "none"
          let currentFont = ""
          return {
            imageSmoothingEnabled: true,
            imageSmoothingQuality: "high",
            fillStyle: "#ffffff",
            strokeStyle: "#ffffff",
            lineWidth: 1,
            textAlign: "center",
            textBaseline: "middle",
            get filter() { return currentFilter },
            set filter(v: string) {
              currentFilter = v
              if (v && v !== "none") canvasFilters.push(v)
            },
            get font() { return currentFont },
            set font(v: string) {
              currentFont = v
              if (v) canvasFonts.push(v)
            },
            clearRect() {},
            drawImage() {},
            fillRect() {},
            fillText() {},
            measureText(text: string) { return { width: text.length * 14 } },
            beginPath() {},
            moveTo() {},
            lineTo() {},
            stroke() {},
            getImageData(_x: number, _y: number, w: number, h: number) {
              const data = new Uint8ClampedArray(w * h * 4)
              for (let yy = 0; yy < h; yy++) {
                for (let xx = 0; xx < w; xx++) {
                  const idx = (yy * w + xx) * 4
                  data[idx] = 200
                  data[idx + 1] = 150
                  data[idx + 2] = 100
                  data[idx + 3] = imageAlphaPixel(xx, yy)
                }
              }
              return { data, width: w, height: h }
            },
          }
        },
      }
      return canvas
    }

    function makeMockVideo() {
      const listeners = new Map<string, Set<Listener>>()
      const v = {
        src: "",
        muted: false,
        loop: false,
        paused: true,
        ended: false,
        currentTime: 0,
        duration: 10,
        readyState: 0,
        videoWidth: 0,
        videoHeight: 0,
        volume: 1,
        playbackRate: 1,
        playsInline: false,
        preload: "",
        crossOrigin: "",
        listeners,
        removedSrc: false,
        addEventListener(type: string, fn: Listener) {
          let set = listeners.get(type)
          if (!set) {
            set = new Set()
            listeners.set(type, set)
          }
          set.add(fn)
        },
        emit(type: string) {
          const snapshot = Array.from(listeners.get(type) ?? [])
          for (const fn of snapshot) fn()
        },
        async play() {
          v.paused = false
          v.emit("play")
        },
        pause() {
          v.paused = true
          v.emit("pause")
        },
        removeAttribute(attr: string) {
          if (attr === "src") {
            v.src = ""
            v.removedSrc = true
          }
        },
        load() {},
        canPlayType() { return "" },
      }
      createdVideos.push(v)
      return v
    }

    const createdAudios: ReturnType<typeof makeMockVideo>[] = []

    class MockImage {
      crossOrigin = ""
      naturalWidth = 0
      naturalHeight = 0
      onload: (() => void) | null = null
      onerror: (() => void) | null = null
      private _src = ""
      get src() { return this._src }
      set src(val: string) {
        this._src = val
        this.naturalWidth = imageNaturalDims[0]
        this.naturalHeight = imageNaturalDims[1]
        createdImages.push({ src: val, naturalWidth: this.naturalWidth, naturalHeight: this.naturalHeight })
        queueMicrotask(() => this.onload?.())
      }
    }

    class MockAudio {
      constructor(src?: string) {
        const inner = makeMockVideo()
        if (src) inner.src = src
        createdAudios.push(inner)
        return inner as unknown as MockAudio
      }
    }

    const uploadedKeys: string[] = []
    const naturalSizes: Array<{ id: string; size: [number, number] }> = []
    const events: Array<{ layerId: string; trigger: string; detail?: Record<string, unknown> }> = []
    const host: MediaRuntimeHost = {
      registerImage(key) { uploadedKeys.push(key) },
      updateMediaRuntime() {},
      onNaturalSize(id, size) { naturalSizes.push({ id, size }) },
    }

    try {
      ;(globalThis as Record<string, unknown>).document = {
        createElement(tag: string) {
          if (tag === "video") return makeMockVideo()
          return makeMockCanvas()
        },
      }
      ;(globalThis as Record<string, unknown>).Image = MockImage
      ;(globalThis as Record<string, unknown>).Audio = MockAudio
      ;(globalThis as Record<string, unknown>).requestAnimationFrame = (cb: (now: number) => void) => {
        const id = rafSeq++
        rafCallbacks.set(id, cb)
        return id
      }
      ;(globalThis as Record<string, unknown>).cancelAnimationFrame = (id: number) => {
        rafCallbacks.delete(id)
      }

      const mgr = new MediaRuntimeManager(
        () => host,
        (layerId, trigger, detail) => events.push({ layerId, trigger, detail }),
      )

      // 1) Image: disableCache + frameFollowsImage + excludeTransparent + background image with blur
      imageNaturalDims = [4, 4]
      imageAlphaPixel = (x) => (x < 2 ? 0 : 255)
      mgr.sync(
        [
          {
            id: "img-1",
            media: {
              ...defaultMediaState("image", ["https://cdn.example.com/hero.png"]),
              disableCache: true,
              frameFollowsImage: true,
              objectFit: "center",
              showBackground: true,
              backgroundSrc: "https://cdn.example.com/bg.png",
              backgroundBlur: 18,
            },
          },
        ],
        true,
      )
      await new Promise((r) => setTimeout(r, 15))
      const heroLoads = createdImages.filter((i) => i.src.includes("hero.png"))
      assert.equal(heroLoads.length, 1)
      assert.match(heroLoads[0]!.src, /_dt_nc=/)
      assert.ok(uploadedKeys.includes("img-1"))
      assert.ok(uploadedKeys.includes("img-1::bg"))
      assert.ok(canvasFilters.some((f) => f.includes("blur(18px)")))
      assert.deepEqual(naturalSizes.filter((n) => n.id === "img-1").at(-1)?.size, [4, 4])
      assert.equal(mgr.isImageOpaqueAt("img-1", 0.1, 0.5), false)
      assert.equal(mgr.isImageOpaqueAt("img-1", 0.9, 0.5), true)
      // Wide 2:1 container (contain mode) with 1:1 image: far-right letterbox margin (u=0.95) is transparent, image right half (u=0.65) is opaque
      assert.equal(mgr.isImageOpaqueAt("img-1", 0.95, 0.5, 2.0), false)
      assert.equal(mgr.isImageOpaqueAt("img-1", 0.65, 0.5, 2.0), true)
      // Live postProcess update re-uploads img-1 with CSS filter without recreating decoder
      const filterCountBeforePost = canvasFilters.length
      mgr.sync(
        [
          {
            id: "img-1",
            media: {
              ...defaultMediaState("image", ["https://cdn.example.com/hero.png"]),
              disableCache: true,
              frameFollowsImage: true,
              objectFit: "center",
              postProcess: { contrast: 1.8, saturate: 1, brightness: 1, hue: 0, blur: 0 },
              showBackground: true,
              backgroundSrc: "https://cdn.example.com/bg.png",
              backgroundBlur: 18,
            },
          },
        ],
        true,
      )
      assert.ok(canvasFilters.length > filterCountBeforePost)
      assert.ok(canvasFilters.some((f) => f.includes("contrast(1.8)")))
      // reload produces a fresh cache-busting nonce
      mgr.reload("img-1")
      await new Promise((r) => setTimeout(r, 15))
      const heroLoadsAfter = createdImages.filter((i) => i.src.includes("hero.png"))
      assert.equal(heroLoadsAfter.length, 2)
      assert.notEqual(heroLoadsAfter[0]!.src, heroLoadsAfter[1]!.src)

      // originalSize mode + showSelected alpha mask & toggle
      mgr.sync(
        [
          {
            id: "img-orig",
            media: {
              ...defaultMediaState("image", ["https://cdn.example.com/orig.png"]),
              originalSize: true,
              showSelected: true,
              selectedSrc: "https://cdn.example.com/orig-sel.png",
              selectedFit: "stretch",
            },
          },
        ],
        true,
      )
      await new Promise((r) => setTimeout(r, 15))
      assert.equal(mgr.isImageOpaqueAt("img-orig", 0.1, 0.5, 1.0, [20, 20]), false)
      assert.equal(mgr.isImageOpaqueAt("img-orig", 0.55, 0.5, 1.0, [20, 20]), true)
      // Toggling selected via MediaCommand::Toggle emits select/unselect cleanly
      mgr.command("img-orig", '{"cmd":"toggle"}')
      assert.equal(events.filter((e) => e.layerId === "img-orig" && e.trigger === "select").length, 1)
      mgr.command("img-orig", '{"cmd":"toggle"}')
      assert.equal(events.filter((e) => e.layerId === "img-orig" && e.trigger === "unselect").length, 1)

      // 2) Background VIDEO on a Video layer + videoEnded
      mgr.sync(
        [
          {
            id: "vid-1",
            media: {
              ...defaultMediaState("video", ["https://cdn.example.com/main.mp4"]),
              showBackground: true,
              backgroundSrc: "https://cdn.example.com/bg-loop.mp4",
            },
          },
        ],
        true,
      )
      await new Promise((r) => setTimeout(r, 15))
      const bgVid = createdVideos.find((v) => v.src.includes("bg-loop.mp4"))
      const mainVid = createdVideos.find((v) => v.src.includes("main.mp4"))
      assert.ok(bgVid, "background video element should be created")
      assert.equal(bgVid.muted, true)
      assert.equal(bgVid.loop, true)
      bgVid.videoWidth = 320
      bgVid.videoHeight = 180
      bgVid.readyState = 4
      bgVid.emit("loadeddata")
      assert.ok(uploadedKeys.includes("vid-1::bg"), "background video frame must upload to ${id}::bg")
      // Toggle showBackground off -> tears down bgVideo without touching mainVid
      mgr.sync(
        [
          {
            id: "vid-1",
            media: {
              ...defaultMediaState("video", ["https://cdn.example.com/main.mp4"]),
              showBackground: false,
              backgroundSrc: "https://cdn.example.com/bg-loop.mp4",
            },
          },
        ],
        true,
      )
      assert.equal(bgVid.removedSrc, true)
      assert.equal(mainVid?.removedSrc, false)
      assert.ok(mainVid)
      mainVid.ended = true
      mainVid.emit("ended")
      assert.ok(events.some((e) => e.layerId === "vid-1" && e.trigger === "videoEnded"))

      // 3) Carousel: deterministic MediaCommand::ImageClick emits carouselImageClick; layerClick/step/goto NEVER misfire it!
      mgr.sync(
        [
          {
            id: "car-1",
            media: defaultMediaState("carousel", ["https://cdn.example.com/s0.png", "https://cdn.example.com/s1.png"]),
          },
        ],
        true,
      )
      await new Promise((r) => setTimeout(r, 15))
      // Real engine order on an arrow/pill click: surface.rs emits layer-click BEFORE paint.rs emits step/goto
      mgr.layerClick("car-1")
      mgr.command("car-1", '{"cmd":"step","delta":1}')
      assert.equal(
        events.filter((e) => e.layerId === "car-1" && e.trigger === "carouselImageClick").length,
        0,
        "arrow/pill click (layerClick before step) must never fire carouselImageClick",
      )
      assert.ok(events.some((e) => e.layerId === "car-1" && e.trigger === "carouselImageShow" && e.detail?.index === 1))
      // Main image click emits MediaCommand::ImageClick -> fires carouselImageClick with current slide index & src
      mgr.command("car-1", '{"cmd":"imageClick"}')
      assert.deepEqual(events.filter((e) => e.layerId === "car-1" && e.trigger === "carouselImageClick").at(-1), {
        layerId: "car-1",
        trigger: "carouselImageClick",
        detail: { index: 1, src: "https://cdn.example.com/s1.png" },
      })
      mgr.command("car-1", '{"cmd":"switchSlide","value":"prev"}')
      assert.ok(events.some((e) => e.layerId === "car-1" && e.trigger === "carouselImageShow" && e.detail?.index === 0))
      mgr.command("car-1", '{"cmd":"imageClick"}')
      assert.deepEqual(events.filter((e) => e.layerId === "car-1" && e.trigger === "carouselImageClick").at(-1), {
        layerId: "car-1",
        trigger: "carouselImageClick",
        detail: { index: 0, src: "https://cdn.example.com/s0.png" },
      })

      // 4) Audio: audioNodeReached + videoEnded
      mgr.sync(
        [
          {
            id: "aud-1",
            media: {
              ...defaultMediaState("audio", ["https://cdn.example.com/bgm.mp3"]),
              audioNodes: [
                { id: "n1", name: "开场", timeSec: 0 },
                { id: "n2", name: "高潮", timeSec: 3.5 },
              ],
            },
          },
        ],
        true,
      )
      await new Promise((r) => setTimeout(r, 15))
      const aud = createdAudios.at(-1)!
      aud.paused = false
      aud.ended = false
      aud.currentTime = 0
      const r1 = Array.from(rafCallbacks.values())
      for (const cb of r1) cb(100)
      aud.currentTime = 4.0
      const r2 = Array.from(rafCallbacks.values())
      for (const cb of r2) cb(200)
      assert.ok(events.some((e) => e.layerId === "aud-1" && e.trigger === "audioNodeReached" && e.detail?.nodeName === "开场"))
      assert.ok(events.some((e) => e.layerId === "aud-1" && e.trigger === "audioNodeReached" && e.detail?.nodeName === "高潮"))
      aud.ended = true
      aud.emit("ended")
      assert.ok(events.some((e) => e.layerId === "aud-1" && e.trigger === "videoEnded"))

      // 5) PDF: CSS font family sprites uploaded and updated live on family change
      canvasFonts.length = 0
      mgr.sync(
        [
          {
            id: "pdf-1",
            media: {
              ...defaultMediaState("pdf", []),
              buttonFont: { family: "宋体", size: 30, color: "#ffffff", bold: true, italic: true, underline: false, strike: false },
            },
          },
        ],
        true,
      )
      await new Promise((r) => setTimeout(r, 15))
      assert.ok(uploadedKeys.includes("pdf-1::pdf:prev"))
      assert.ok(uploadedKeys.includes("pdf-1::pdf:next"))
      assert.ok(canvasFonts.some((f) => f.includes("italic 700") && f.includes("Songti SC")))
      mgr.sync(
        [
          {
            id: "pdf-1",
            media: {
              ...defaultMediaState("pdf", []),
              buttonFont: { family: "DejaVu Sans Mono", size: 24, color: "#00ff00", bold: false, italic: false, underline: true, strike: false },
            },
          },
        ],
        true,
      )
      assert.ok(canvasFonts.some((f) => f.includes("DejaVu Sans Mono") && f.includes("monospace")))

      // 6) Monitor lifecycle: loadTimeout + keepStreamWhenHidden + destroyDelay
      // 6a) loadTimeout fires when no first frame arrives
      mgr.sync(
        [
          {
            id: "mon-timeout",
            media: {
              ...defaultMediaState("monitor", ["https://cdn.example.com/stall.m3u8"]),
              protocol: "hls",
              loadTimeout: 0.12,
              keepStreamWhenHidden: false,
              destroyDelay: 0.1,
            },
            hidden: false,
          },
        ],
        true,
      )
      await new Promise((r) => setTimeout(r, 180))
      assert.ok(
        events.some((e) => e.layerId === "mon-timeout" && e.trigger === "monitorLoadTimeout"),
        "stalled monitor stream must trigger monitorLoadTimeout",
      )

      // 6b) keepStreamWhenHidden=true keeps stream alive when hidden; keepStreamWhenHidden=false destroys after destroyDelay
      mgr.sync(
        [
          {
            id: "mon-life",
            media: {
              ...defaultMediaState("monitor", ["https://cdn.example.com/live.m3u8"]),
              protocol: "hls",
              loadTimeout: 5,
              keepStreamWhenHidden: true,
              destroyDelay: 0.08,
            },
            hidden: false,
          },
        ],
        true,
      )
      await new Promise((r) => setTimeout(r, 20))
      const monVid1 = createdVideos.at(-1)!
      monVid1.videoWidth = 1280
      monVid1.videoHeight = 720
      monVid1.readyState = 4
      monVid1.emit("loadeddata")
      // Hide while keepStreamWhenHidden=true -> must NOT destroy
      mgr.sync(
        [
          {
            id: "mon-life",
            media: {
              ...defaultMediaState("monitor", ["https://cdn.example.com/live.m3u8"]),
              protocol: "hls",
              loadTimeout: 5,
              keepStreamWhenHidden: true,
              destroyDelay: 0.08,
            },
            hidden: true,
          },
        ],
        true,
      )
      await new Promise((r) => setTimeout(r, 130))
      assert.equal(monVid1.removedSrc, false, "keepStreamWhenHidden=true must keep stream alive")
      assert.equal(events.some((e) => e.layerId === "mon-life" && e.trigger === "monitorStreamDestroyed"), false)

      // Switch keepStreamWhenHidden=false while hidden -> destroys after destroyDelay (80ms)
      mgr.sync(
        [
          {
            id: "mon-life",
            media: {
              ...defaultMediaState("monitor", ["https://cdn.example.com/live.m3u8"]),
              protocol: "hls",
              loadTimeout: 5,
              keepStreamWhenHidden: false,
              destroyDelay: 0.08,
            },
            hidden: true,
          },
        ],
        true,
      )
      await new Promise((r) => setTimeout(r, 140))
      assert.equal(monVid1.removedSrc, true, "keepStreamWhenHidden=false must destroy stream after destroyDelay")
      assert.ok(events.some((e) => e.layerId === "mon-life" && e.trigger === "monitorStreamDestroyed"))

      // Re-show -> reconnects a fresh video element
      const videosBeforeReshow = createdVideos.length
      mgr.sync(
        [
          {
            id: "mon-life",
            media: {
              ...defaultMediaState("monitor", ["https://cdn.example.com/live.m3u8"]),
              protocol: "hls",
              loadTimeout: 5,
              keepStreamWhenHidden: false,
              destroyDelay: 0.16,
            },
            hidden: false,
          },
        ],
        true,
      )
      await new Promise((r) => setTimeout(r, 25))
      assert.ok(createdVideos.length > videosBeforeReshow, "re-showing destroyed monitor must reconnect stream")
      const monVid2 = createdVideos.at(-1)!
      monVid2.videoWidth = 1280
      monVid2.videoHeight = 720
      monVid2.readyState = 4
      monVid2.emit("loadeddata")

      // 6c) Re-showing before destroyDelay expires cancels teardown and keeps stream alive
      const videosBeforeCancel = createdVideos.length
      mgr.sync(
        [
          {
            id: "mon-life",
            media: {
              ...defaultMediaState("monitor", ["https://cdn.example.com/live.m3u8"]),
              protocol: "hls",
              loadTimeout: 5,
              keepStreamWhenHidden: false,
              destroyDelay: 0.16,
            },
            hidden: true,
          },
        ],
        true,
      )
      await new Promise((r) => setTimeout(r, 50))
      mgr.sync(
        [
          {
            id: "mon-life",
            media: {
              ...defaultMediaState("monitor", ["https://cdn.example.com/live.m3u8"]),
              protocol: "hls",
              loadTimeout: 5,
              keepStreamWhenHidden: false,
              destroyDelay: 0.16,
            },
            hidden: false,
          },
        ],
        true,
      )
      await new Promise((r) => setTimeout(r, 150))
      assert.equal(monVid2.removedSrc, false, "cancelling destroyDelay must keep stream alive")
      assert.equal(
        createdVideos.length,
        videosBeforeCancel,
        "re-showing before destroyDelay must cancel timer and keep existing video alive without reconnecting",
      )

      // 6d) loadTimeout firing while hidden cancels pending destroyTimer (no spurious monitorStreamDestroyed)
      mgr.sync(
        [
          {
            id: "mon-race",
            media: {
              ...defaultMediaState("monitor", ["https://cdn.example.com/stall2.m3u8"]),
              protocol: "hls",
              loadTimeout: 0.1,
              keepStreamWhenHidden: false,
              destroyDelay: 0.18,
            },
            hidden: false,
          },
        ],
        true,
      )
      // Hide immediately before loadTimeout fires -> arms destroyTimer(180ms) while loadTimeout(100ms) is armed
      mgr.sync(
        [
          {
            id: "mon-race",
            media: {
              ...defaultMediaState("monitor", ["https://cdn.example.com/stall2.m3u8"]),
              protocol: "hls",
              loadTimeout: 0.1,
              keepStreamWhenHidden: false,
              destroyDelay: 0.18,
            },
            hidden: true,
          },
        ],
        true,
      )
      await new Promise((r) => setTimeout(r, 240))
      assert.equal(events.filter((e) => e.layerId === "mon-race" && e.trigger === "monitorLoadTimeout").length, 1)
      assert.equal(
        events.filter((e) => e.layerId === "mon-race" && e.trigger === "monitorStreamDestroyed").length,
        0,
        "teardown from loadTimeout must cancel destroyTimer so monitorStreamDestroyed never double-fires",
      )

      // 6e) RTSP monitor stays inert (no false timeout)
      mgr.sync(
        [
          {
            id: "mon-rtsp",
            media: {
              ...defaultMediaState("monitor", ["rtsp://cam.local:554/stream"]),
              protocol: "rtsp",
              loadTimeout: 0.1,
            },
            hidden: false,
          },
        ],
        true,
      )
      await new Promise((r) => setTimeout(r, 150))
      assert.equal(events.some((e) => e.layerId === "mon-rtsp" && e.trigger === "monitorLoadTimeout"), false)

      mgr.dispose()
    } finally {
      ;(globalThis as Record<string, unknown>).document = origDocument
      ;(globalThis as Record<string, unknown>).Image = origImage
      ;(globalThis as Record<string, unknown>).Audio = origAudio
      ;(globalThis as Record<string, unknown>).requestAnimationFrame = origRaf
      ;(globalThis as Record<string, unknown>).cancelAnimationFrame = origCancelRaf
    }
  })

  it("matches all 23 ShanHaiBi editor keyboard shortcuts deterministically", () => {
    assert.equal(EDITOR_SHORTCUTS.length, 23)
    const cases: Array<[Parameters<typeof matchEditorShortcut>[0], string]> = [
      [{ key: "n", ctrlKey: true }, "new-board"],
      [{ key: "s", ctrlKey: true }, "save"],
      [{ key: "s", ctrlKey: true, shiftKey: true }, "save-as"],
      [{ key: "r", ctrlKey: true }, "rename"],
      [{ key: "p", ctrlKey: true }, "settings"],
      [{ key: "d", ctrlKey: true }, "edit-data"],
      [{ key: "F5", code: "F5", ctrlKey: true }, "refresh-data"],
      [{ key: "f", ctrlKey: true }, "search-components"],
      [{ key: "z", ctrlKey: true }, "undo"],
      [{ key: "y", ctrlKey: true }, "redo"],
      [{ key: "z", ctrlKey: true, shiftKey: true }, "redo"],
      [{ key: "c", ctrlKey: true }, "copy"],
      [{ key: "v", ctrlKey: true }, "paste"],
      [{ key: "Delete" }, "delete"],
      [{ key: "Backspace" }, "delete"],
      [{ key: "a", ctrlKey: true }, "select-all"],
      [{ key: "F1", code: "F1" }, "toggle-widget-visibility"],
      [{ key: "g", ctrlKey: true }, "group"],
      [{ key: "g", ctrlKey: true, shiftKey: true }, "ungroup"],
      [{ key: ";", code: "Semicolon", ctrlKey: true }, "toggle-guides"],
      [{ key: ";", code: "Semicolon", ctrlKey: true, altKey: true }, "toggle-guides-lock"],
      [{ key: "h", ctrlKey: true, shiftKey: true }, "toggle-selected-visibility"],
      [{ key: "l", ctrlKey: true, shiftKey: true }, "toggle-selected-lock"],
      [{ key: "Escape" }, "escape"],
    ]
    for (const [ev, expected] of cases) {
      assert.equal(matchEditorShortcut(ev), expected, `mismatch for ${JSON.stringify(ev)}`)
    }
  })
})
