import assert from "node:assert/strict"
import fs from "node:fs"
import path from "node:path"
import { describe, it } from "node:test"
import {
  exitPreviewFullscreen,
  getPreviewFullscreenTarget,
  requestPreviewFullscreen,
} from "@/components/ProjectPreview"
import { boardHeight, boardWidth } from "@/lib/boardGeometry"
import {
  applyResponsiveBoardLayout,
  isFullBleedWhaleTwinBoard,
  layerToPixelRect,
  pixelRectToLayerGeometry,
  resolvePreviewDisplayMode,
} from "@/lib/boardResponsiveLayout"
import { DEFAULT_BOARD_SETTINGS, type EditableLayer } from "@/lib/editorTypes"

/** Mirrors `engine-rs/crates/scene/src/geometry.rs::layer_rect_on_board`. */
function engineLayerRectOnBoard(
  layer: Pick<EditableLayer, "center" | "size">,
  boardWidthPx: number,
  boardHeightPx: number,
) {
  const sx = Math.max(1e-4, boardWidthPx / boardWidth)
  const sy = Math.max(1e-4, boardHeightPx / boardHeight)
  const w = Math.max(1, layer.size[0] * sx)
  const h = Math.max(1, layer.size[2] * sy)
  const x = (layer.center[0] - layer.size[0] * 0.5 + boardWidth * 0.5) * sx
  const y = (layer.center[2] - layer.size[2] * 0.5 + boardHeight * 0.5) * sy
  return { x, y, w, h }
}

describe("Preview fullscreen & responsive layout parity", () => {
  it("targets documentElement for preview fullscreen so preview toolbar stays visible", () => {
    let rootRequested = 0
    let stageRequested = 0
    const rootEl = {
      requestFullscreen: async () => {
        rootRequested += 1
      },
    } as unknown as HTMLElement
    const stageEl = {
      requestFullscreen: async () => {
        stageRequested += 1
      },
    } as unknown as HTMLElement
    let exited = 0
    const fakeDoc = {
      documentElement: rootEl,
      fullscreenElement: null as Element | null,
      querySelector: () => stageEl,
      exitFullscreen: async () => {
        exited += 1
      },
    } as unknown as Document

    assert.equal(getPreviewFullscreenTarget(fakeDoc), rootEl)
    requestPreviewFullscreen(fakeDoc)
    assert.equal(rootRequested, 1)
    assert.equal(stageRequested, 0)

    // No-op when already fullscreen
    ;(fakeDoc as { fullscreenElement: Element | null }).fullscreenElement = rootEl
    requestPreviewFullscreen(fakeDoc)
    assert.equal(rootRequested, 1)

    // Exits cleanly when fullscreenElement is set
    exitPreviewFullscreen(fakeDoc)
    assert.equal(exited, 1)
  })

  it("silently tolerates rejected requestFullscreen promises", async () => {
    const rejectingRoot = {
      requestFullscreen: () => Promise.reject(new TypeError("not granted")),
    } as unknown as HTMLElement
    const fakeDoc = {
      documentElement: rejectingRoot,
      fullscreenElement: null,
      querySelector: () => null,
    } as unknown as Document

    assert.doesNotThrow(() => requestPreviewFullscreen(fakeDoc))
    await new Promise((resolve) => setTimeout(resolve, 0))
  })

  it("matches engine-rs layer_rect_on_board exactly for non-16:9 responsive viewports (1901x854)", () => {
    const fullBleed: EditableLayer = {
      id: "whaletwin-main",
      name: "鲸孪生 · 3D空场景",
      category: "3d",
      center: [0, 0, 0],
      size: [boardWidth, 1, boardHeight],
      color: [0.2, 0.3, 0.4],
      widgetConfig: {
        fluidWidthType: "left",
        fluidHeightType: "top",
      },
    }
    const stretched: EditableLayer = {
      ...fullBleed,
      id: "whaletwin-stretch",
      widgetConfig: {
        fluidWidthType: "both",
        fluidHeightType: "both",
      },
    }

    const [leftTopLayer, bothLayer] = applyResponsiveBoardLayout(
      [fullBleed, stretched],
      1920,
      1080,
      1901,
      854,
    )

    // Left/top fixed full-bleed layer must anchor at exact (0, 0) with zero left/top gap
    const engineLeftTop = engineLayerRectOnBoard(leftTopLayer!, 1901, 854)
    assert.ok(Math.abs(engineLeftTop.x - 0) < 0.01, `expected x=0, got ${engineLeftTop.x}`)
    assert.ok(Math.abs(engineLeftTop.y - 0) < 0.01, `expected y=0, got ${engineLeftTop.y}`)
    assert.ok(Math.abs(engineLeftTop.w - 1920) < 0.01, `expected w=1920, got ${engineLeftTop.w}`)
    assert.ok(Math.abs(engineLeftTop.h - 1080) < 0.01, `expected h=1080, got ${engineLeftTop.h}`)

    // Left-right / top-bottom fixed layer must fill exact 1901x854 viewport
    const engineBoth = engineLayerRectOnBoard(bothLayer!, 1901, 854)
    assert.ok(Math.abs(engineBoth.x - 0) < 0.01, `expected x=0, got ${engineBoth.x}`)
    assert.ok(Math.abs(engineBoth.y - 0) < 0.01, `expected y=0, got ${engineBoth.y}`)
    assert.ok(Math.abs(engineBoth.w - 1901) < 0.01, `expected w=1901, got ${engineBoth.w}`)
    assert.ok(Math.abs(engineBoth.h - 854) < 0.01, `expected h=854, got ${engineBoth.h}`)

    // Round-trip consistency between pixelRectToLayerGeometry and layerToPixelRect
    const customRect = { leftPx: 120, topPx: 45, widthPx: 640, heightPx: 310 }
    const geom = pixelRectToLayerGeometry(customRect, fullBleed, 1901, 854)
    const roundTripped = layerToPixelRect(geom, 1901, 854)
    const engineRoundTripped = engineLayerRectOnBoard(geom, 1901, 854)
    assert.ok(Math.abs(roundTripped.leftPx - customRect.leftPx) < 0.01)
    assert.ok(Math.abs(roundTripped.topPx - customRect.topPx) < 0.01)
    assert.ok(Math.abs(engineRoundTripped.x - customRect.leftPx) < 0.01)
    assert.ok(Math.abs(engineRoundTripped.y - customRect.topPx) < 0.01)
    assert.ok(Math.abs(engineRoundTripped.w - customRect.widthPx) < 0.01)
    assert.ok(Math.abs(engineRoundTripped.h - customRect.heightPx) < 0.01)
  })

  it("wires auto-fullscreen entry/exit in SceneEditor and hides 3D edit banner during preview", () => {
    const editorSrcRoot = path.resolve(import.meta.dirname, "..")
    const sceneEditorSrc = fs.readFileSync(
      path.join(editorSrcRoot, "components/SceneEditor.tsx"),
      "utf8",
    )
    const viewportSrc = fs.readFileSync(
      path.join(editorSrcRoot, "components/EditorViewport.tsx"),
      "utf8",
    )
    const previewSrc = fs.readFileSync(
      path.join(editorSrcRoot, "components/ProjectPreview.tsx"),
      "utf8",
    )
    const publishedBoardSrc = fs.readFileSync(
      path.join(editorSrcRoot, "charts/publishedBoard.ts"),
      "utf8",
    )

    assert.ok(sceneEditorSrc.includes("requestPreviewFullscreen()"))
    assert.ok(sceneEditorSrc.includes("exitPreviewFullscreen()"))
    assert.ok(viewportSrc.includes("{isTwinEditMode && !previewActive && ("))
    assert.ok(previewSrc.includes("enteredFullscreenRef"))
    assert.ok(previewSrc.includes("manualExitFullscreenRef"))
    assert.ok(publishedBoardSrc.includes('window.addEventListener("resize", onViewportResize)'))
    assert.ok(publishedBoardSrc.includes('window.removeEventListener("resize", onViewportResize)'))
    assert.ok(previewSrc.includes("resolvePreviewDisplayMode("))
    assert.ok(publishedBoardSrc.includes("resolvePreviewDisplayMode("))
    assert.ok(publishedBoardSrc.includes('rawActiveSettings.displayMode === "responsive"'))
  })

  it("defaults new boards to stretch and eliminates black bars for legacy contain 3D boards and unconfigured responsive WhaleTwin layers", () => {
    assert.equal(DEFAULT_BOARD_SETTINGS.displayMode, "stretch")

    const unconfiguredWhaleTwin: EditableLayer = {
      id: "whaletwin-main",
      name: "鲸孪生 · 3D空场景",
      category: "3d",
      presetId: "3d-whaletwin",
      center: [0, 0, 0],
      size: [boardWidth, 0.1, boardHeight],
      color: [0.2, 0.3, 0.4],
    }
    const twinScene = {
      view: "board" as const,
      background: "#1c222a",
      cuboids: [unconfiguredWhaleTwin],
    }
    const pure2dScene = {
      view: "board" as const,
      background: "#1c222a",
      cuboids: [
        {
          id: "chart-1",
          name: "柱状图",
          category: "chart" as const,
          center: [0, 0, 0] as [number, number, number],
          size: [4, 1, 3] as [number, number, number],
          color: [0.2, 0.5, 0.9] as [number, number, number],
        },
      ],
    }

    // Legacy saved 3D board with displayMode="contain" auto-upgrades to full-viewport "stretch"
    assert.equal(isFullBleedWhaleTwinBoard(twinScene, 1920, 1080), true)
    assert.equal(
      resolvePreviewDisplayMode(
        twinScene,
        { displayMode: "contain", widthPx: 1920, heightPx: 1080 },
        null,
      ),
      "stretch",
    )
    // Explicit override to "contain" in the preview toolbar is still honored
    assert.equal(
      resolvePreviewDisplayMode(
        twinScene,
        { displayMode: "contain", widthPx: 1920, heightPx: 1080 },
        "contain",
      ),
      "contain",
    )
    // Saving a layout with shared views or readouts must not warp its controls on a narrow host.
    const contain = { displayMode: "contain" as const, widthPx: 1920, heightPx: 1080 }
    const overlays: Partial<EditableLayer>[] = [
      { widgetConfig: { sceneViews: [{ id: "all", name: "全览", panels: [], nodes: [] }] } },
      { twinScene: { view: "scene", cuboids: [], dataBindings: [
        { id: "read", targetNodeId: "meter", mode: "space", fieldMap: { readingMode: "source" } },
      ] } },
    ]
    for (const overlay of overlays) {
      const authored = { ...twinScene, cuboids: [{ ...unconfiguredWhaleTwin, ...overlay }] }
      assert.equal(resolvePreviewDisplayMode(authored, contain, null), "contain")
      assert.equal(resolvePreviewDisplayMode(authored, contain, "stretch"), "stretch")
      assert.equal(resolvePreviewDisplayMode(authored, { ...contain, displayMode: "cover" }, null), "cover")
    }
    // Pure 2D board explicitly configured as "contain" remains "contain"
    assert.equal(isFullBleedWhaleTwinBoard(pure2dScene, 1920, 1080), false)
    assert.equal(
      resolvePreviewDisplayMode(
        pure2dScene,
        { displayMode: "contain", widthPx: 1920, heightPx: 1080 },
        null,
      ),
      "contain",
    )

    // Unconfigured full-bleed WhaleTwin in responsive mode fills BOTH narrower (1901x854) and wider (2560x1080) viewports
    const [resp1901] = applyResponsiveBoardLayout([unconfiguredWhaleTwin], 1920, 1080, 1901, 854)
    const rect1901 = engineLayerRectOnBoard(resp1901!, 1901, 854)
    assert.ok(Math.abs(rect1901.x - 0) < 0.01)
    assert.ok(Math.abs(rect1901.y - 0) < 0.01)
    assert.ok(Math.abs(rect1901.w - 1901) < 0.01)
    assert.ok(Math.abs(rect1901.h - 854) < 0.01)

    const [resp2560] = applyResponsiveBoardLayout([unconfiguredWhaleTwin], 1920, 1080, 2560, 1080)
    const rect2560 = engineLayerRectOnBoard(resp2560!, 2560, 1080)
    assert.ok(Math.abs(rect2560.x - 0) < 0.01)
    assert.ok(Math.abs(rect2560.y - 0) < 0.01)
    assert.ok(Math.abs(rect2560.w - 2560) < 0.01)
    assert.ok(Math.abs(rect2560.h - 1080) < 0.01)
  })
})
