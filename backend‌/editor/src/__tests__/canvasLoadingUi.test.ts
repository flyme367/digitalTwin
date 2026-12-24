import assert from "node:assert/strict"
import fs from "node:fs"
import path from "node:path"
import { describe, it } from "node:test"
import React from "react"
import { renderToStaticMarkup } from "react-dom/server"
import {
  CanvasLoadingOverlay,
  TWIN_CRESCENT_BLACK_HOLE_PATH,
} from "@/components/CanvasLoadingOverlay"
import { Spinner } from "@/components/ui/spinner"
import { LOADER_TEXT, resolveLoaderLocale, type LoaderStage } from "@/lib/loaderLocale"
import { readResponseBytesBounded, runBoundedAssetQueue } from "@/lib/twinRenderer"

const BACKEND_ROOT = path.resolve(import.meta.dirname, "../../..")

describe("Twin-Crescent Oblique Black-Hole Canvas Loader", () => {
  it("renders high-glow oblique twin-crescent black hole with fast Doppler stream and imploding outer photon rings", () => {
    const html3d = renderToStaticMarkup(
      React.createElement(CanvasLoadingOverlay, {
        isBoard: false,
        backendHint: "webgpu",
      }),
    )

    assert.ok(html3d.includes('data-testid="canvas-loading-overlay"'))
    assert.ok(html3d.includes("bg-transparent"))
    assert.ok(html3d.includes("cp-icon-loader__glyph"))
    assert.ok(html3d.includes("cp-icon-loader__blackhole"))
    assert.ok(html3d.includes("cp-icon-loader__gravity-well"))
    assert.equal(html3d.includes("cp-icon-loader__outer-ring"), false, "outer photon ring is hidden (minimal ring)")
    assert.ok(html3d.includes("cp-icon-loader__doppler"))
    assert.ok(html3d.includes("cp-icon-loader__doppler-core"))
    assert.ok(html3d.includes("cp-icon-loader__horizon"))
    assert.ok(html3d.includes("cp-icon-loader__photon-ring"))
    assert.ok(html3d.includes(TWIN_CRESCENT_BLACK_HOLE_PATH))
    assert.equal(html3d.includes("M63.83 56.843"), false, "Must not use third-party trademarked SVG path")
    assert.equal(html3d.includes("cp-magenta"), false)
    assert.equal(html3d.includes("cp-yellow"), false)
    assert.equal(/bevy/i.test(html3d), false, "CanvasLoadingOverlay must not display Bevy copy")

    const htmlPrompt = renderToStaticMarkup(
      React.createElement(CanvasLoadingOverlay, {
        deferBootForPrompt: true,
        isBoard: true,
        backendHint: "webgl2",
      }),
    )
    assert.ok(htmlPrompt.includes("cp-icon-loader--paused"))
    assert.equal(htmlPrompt.includes("data-theme="), false)
    assert.equal(/bevy/i.test(htmlPrompt), false)

    const htmlCompact = renderToStaticMarkup(
      React.createElement(CanvasLoadingOverlay, {
        compact: true,
        ariaLabel: "正在加载项目",
      }),
    )
    assert.ok(htmlCompact.includes("cp-icon-loader--compact"))
    assert.ok(htmlCompact.includes('aria-label="正在加载项目"'))
    assert.equal(/bevy/i.test(htmlCompact), false)

    const spinnerHtml = renderToStaticMarkup(React.createElement(Spinner))
    assert.ok(spinnerHtml.includes('data-slot="spinner"'))
    assert.equal(
      spinnerHtml.includes(TWIN_CRESCENT_BLACK_HOLE_PATH),
      false,
      "Inline button/form <Spinner /> must stay a standard UI icon; black-hole is for initial screen loading only",
    )
    assert.equal(spinnerHtml.includes("M63.83 56.843"), false)
  })

  it("shows an indeterminate hairline with plain-language captions for real loading stages", () => {
    const render = (props: Parameters<typeof CanvasLoadingOverlay>[0]) =>
      renderToStaticMarkup(React.createElement(CanvasLoadingOverlay, props))
    const captionOf = (html: string) => /cp-icon-loader__stage">([^<]*)</.exec(html)?.[1] ?? ""

    for (const locale of ["zh", "en"] as const) {
      const text = LOADER_TEXT[locale]
      const idle = render({ locale })
      assert.ok(idle.includes("cp-icon-loader__track"))
      assert.ok(idle.includes("cp-icon-loader__sweep"))
      assert.equal(captionOf(idle), text.idle)
      assert.equal(/\d\s*%/.test(captionOf(idle)), false, "must not show a fake percentage")
      assert.ok(idle.includes(`aria-label="${text.ariaCanvas}"`))

      for (const [stage, label] of Object.entries(text.stages)) {
        assert.equal(captionOf(render({ locale, stage: stage as LoaderStage })), label)
      }
      assert.ok(render({ locale, stage: "opening" }).includes(`aria-label="${text.ariaProject}"`))

      const paused = render({ locale, deferBootForPrompt: true, stage: "building" })
      assert.equal(captionOf(paused), text.paused)
      assert.ok(paused.includes(`aria-label="${text.ariaPaused}"`))
    }

    const compact = render({ locale: "zh", compact: true, stage: "building" })
    assert.ok(compact.includes("cp-icon-loader__sweep"))
    assert.equal(compact.includes("cp-icon-loader__stage"), false, "compact previews keep only the hairline")

    const renderer = fs.readFileSync(path.join(BACKEND_ROOT, "editor/src/lib/twinRenderer.ts"), "utf8")
    for (const stage of ["checking", "downloading", "building"]) {
      assert.ok(renderer.includes(`this.emitLoadStage("${stage}")`), `renderer must emit ${stage}`)
    }
  })

  it("picks Chinese for CN/HK/MO/TW time zones and English everywhere else", () => {
    for (const zone of ["Asia/Shanghai", "Asia/Urumqi", "PRC", "Asia/Hong_Kong", "Asia/Macau", "Asia/Taipei"]) {
      assert.equal(resolveLoaderLocale(zone), "zh", zone)
    }
    for (const zone of ["America/Los_Angeles", "Europe/London", "Asia/Singapore", "Asia/Tokyo", "UTC"]) {
      assert.equal(resolveLoaderLocale(zone), "en", zone)
    }
    assert.equal(resolveLoaderLocale(undefined), "en", "unknown time zone falls back to English")
  })

  it("keeps the publish runtime copy and time zones identical to the editor", () => {
    const publishHtml = fs.readFileSync(path.join(BACKEND_ROOT, "publish/site/index.html"), "utf8")
    const publishJs = fs.readFileSync(path.join(BACKEND_ROOT, "publish/site/main.js"), "utf8")
    const editorLocale = fs.readFileSync(path.join(BACKEND_ROOT, "editor/src/lib/loaderLocale.ts"), "utf8")

    assert.ok(publishHtml.includes("loader-sweep"))
    assert.ok(publishHtml.includes('class="loader-stage"'))
    assert.ok(publishJs.includes("setLoaderStage(info.stage)"))
    assert.ok(publishJs.includes("resolvedOptions().timeZone"))
    for (const locale of ["zh", "en"] as const) {
      const text = LOADER_TEXT[locale]
      for (const value of [...Object.values(text.stages), text.idle, text.ariaCanvas]) {
        assert.ok(publishJs.includes(`"${value}"`), `publish runtime is missing "${value}"`)
      }
    }
    const zonesOf = (src: string) =>
      [...src.matchAll(/^\s+"((?:Asia\/[A-Za-z_]+)|PRC|ROC|Hongkong)",$/gm)].map((m) => m[1]).sort()
    assert.deepEqual(zonesOf(publishJs), zonesOf(editorLocale))
    assert.ok(zonesOf(editorLocale).length >= 10)
  })

  it("removes all user-facing Bevy loading and canvas error strings across editor and publish site", () => {
    const filesToCheck = [
      "editor/src/components/EditorViewport.tsx",
      "editor/src/components/SceneCanvas.tsx",
      "editor/src/lib/twinRenderer.ts",
      "editor/src/charts/renderer.ts",
      "publish/site/index.html",
      "publish/site/main.js",
    ]

    const forbiddenUserCopy =
      /正在初始化\s*Bevy|正在启动\s*Bevy|无法加载\s*Bevy|Bevy\s*画布初始化/i

    for (const rel of filesToCheck) {
      const content = fs.readFileSync(path.join(BACKEND_ROOT, rel), "utf8")
      assert.equal(
        forbiddenUserCopy.test(content),
        false,
        `${rel} must not contain user-facing Bevy loading/error copy`,
      )
    }

    const publishHtml = fs.readFileSync(path.join(BACKEND_ROOT, "publish/site/index.html"), "utf8")
    const publishCss = fs.readFileSync(path.join(BACKEND_ROOT, "publish/site/style.css"), "utf8")
    assert.ok(publishHtml.includes('data-testid="canvas-loading-overlay"'))
    assert.ok(publishHtml.includes("loader-blackhole"))
    assert.ok(publishHtml.includes("loader-gravity-well"))
    assert.equal(publishHtml.includes("loader-outer-ring"), false, "outer photon ring is hidden (minimal ring)")
    assert.ok(publishHtml.includes("loader-doppler"))
    assert.ok(publishHtml.includes("loader-doppler-core"))
    assert.ok(publishHtml.includes("loader-photon-ring"))
    assert.ok(publishHtml.includes(TWIN_CRESCENT_BLACK_HOLE_PATH))
    assert.equal(publishHtml.includes("M63.83 56.843"), false)
    assert.ok(publishHtml.includes("oem-loading-logo"))
    assert.ok(publishHtml.includes("offline-loader"))
    assert.equal(publishHtml.includes("cp-magenta"), false)
    assert.equal(publishHtml.includes("cp-yellow"), false)
    assert.ok(publishCss.includes('data-oem-logo="true"'))
  })

  it("keeps the publish loader icon size and proportions identical to the editor", () => {
    const editorCss = fs.readFileSync(path.join(BACKEND_ROOT, "editor/src/index.css"), "utf8")
    const publishCss = fs.readFileSync(path.join(BACKEND_ROOT, "publish/site/style.css"), "utf8")

    const ruleBody = (css: string, selector: string) => {
      const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")
      const match = new RegExp(`(?:^|\\n)${escaped}\\s*\\{([^}]*)\\}`).exec(css)
      assert.ok(match, `missing CSS rule ${selector}`)
      return match[1]
    }
    const prop = (body: string, name: string) => {
      const match = new RegExp(`\\b${name}\\s*:\\s*([^;]+);`).exec(body)
      assert.ok(match, `missing CSS property ${name}`)
      return match[1].trim()
    }

    const editorGlyph = ruleBody(editorCss, ".cp-icon-loader__glyph")
    const publishEmblem = ruleBody(publishCss, ".loader-emblem")
    for (const name of ["width", "height", "filter"]) {
      assert.equal(prop(publishEmblem, name), prop(editorGlyph, name), `.loader-emblem ${name}`)
    }

    assert.equal(
      prop(ruleBody(publishCss, ".loader-visual"), "gap"),
      prop(ruleBody(editorCss, ".cp-icon-loader__stack"), "gap"),
    )
    assert.equal(
      prop(ruleBody(publishCss, ".loader-caption"), "gap"),
      prop(ruleBody(editorCss, ".cp-icon-loader__caption"), "gap"),
    )
    assert.equal(
      prop(ruleBody(publishCss, ".loader-track"), "width"),
      prop(ruleBody(editorCss, ".cp-icon-loader__track"), "width"),
    )
  })
})

describe("Binary Asset Streaming Guards & Shared Concurrency Queue", () => {
  it("cancels early when Content-Length exceeds limit", async () => {
    let canceled = false
    const stream = new ReadableStream<Uint8Array>({
      pull() {
        assert.fail("body must not be read when Content-Length exceeds limit")
      },
      cancel() {
        canceled = true
      },
    })
    const resp = new Response(stream, {
      headers: { "content-length": String(200 * 1024 * 1024) },
    })
    await assert.rejects(
      () => readResponseBytesBounded(resp, 128 * 1024 * 1024),
      /128 MiB/,
    )
    assert.equal(canceled, true)
  })

  it("aborts chunked responses without Content-Length when decoded bytes exceed limit", async () => {
    let canceled = false
    let emitted = 0
    const stream = new ReadableStream<Uint8Array>({
      pull(controller) {
        if (emitted >= 5) {
          controller.close()
          return
        }
        emitted += 1
        controller.enqueue(new Uint8Array(64))
      },
      cancel() {
        canceled = true
      },
    })
    const resp = new Response(stream)
    await assert.rejects(() => readResponseBytesBounded(resp, 150), /超过/)
    assert.equal(canceled, true)
  })

  it("caps global concurrency including recursive follow-up tileset tasks without deadlocking", async () => {
    let inFlight = 0
    let peakInFlight = 0
    const visited: string[] = []
    const rootItems = ["r0", "r1", "r2", "r3", "r4", "r5"]
    await runBoundedAssetQueue(rootItems, 4, async (item) => {
      inFlight += 1
      peakInFlight = Math.max(peakInFlight, inFlight)
      visited.push(item)
      await new Promise((resolve) => setTimeout(resolve, 10))
      inFlight -= 1
      if (item.startsWith("r") && !item.includes("-c")) {
        return [`${item}-c0`, `${item}-c1`, `${item}-c2`]
      }
      return []
    })
    assert.ok(peakInFlight <= 4, `peakInFlight ${peakInFlight} exceeded 4`)
    assert.equal(visited.length, 6 + 6 * 3)
  })
})
