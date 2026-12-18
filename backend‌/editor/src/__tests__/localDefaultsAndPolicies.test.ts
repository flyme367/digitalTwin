import assert from "node:assert/strict"
import { describe, it } from "node:test"
import React from "react"
import { renderToStaticMarkup } from "react-dom/server"

import { TooltipProvider } from "@/components/ui/tooltip"
import { InspectorPanel } from "@/components/InspectorPanel"
import { TwinNodeInspector } from "@/components/inspector/TwinNodeInspector"
import { getChartKitInfo } from "@/components/inspector/chartKitMeta"
import { scanProjectAssets } from "@/components/modals/AssetCheckModal"
import {
  getTwinCameraManualUrl,
  getTwinSkyManualUrl,
  kitComponentMeta,
  kitOptionDefinitionsFor,
  kitPieceOptionDefinitionsFor,
} from "@/kits/optionSchema"
import { importKitToLayers } from "@/kits/importer"
import {
  getDocsBaseUrl,
  resolveDocUrl,
  setDocsBaseUrlOverride,
} from "@/lib/docsConfig"
import {
  DEFAULT_BOARD_SETTINGS,
  createDefaultTwinScene,
  type EditableBoard,
  type EditableScene,
} from "@/lib/editorTypes"
import {
  getBlockedTestImageryDomains,
  isBlockedTestImageryUrl,
  parseBlockedTestImageryDomains,
  setBlockedTestImageryDomainsOverride,
} from "@/lib/testImageryPolicy"
import { serializeCanvasDocument } from "@/lib/twinRenderer"
import { createDefaultTwinCamera, type TwinSceneDocument } from "@/lib/twinSceneTypes"
import { MEDIA_SAMPLE_PATHS } from "@/media/mediaSamples"

const noop = () => {}

describe("Configurable Docs URLs, Test-Imagery Domain Blocklist & Local Monitor HLS Default", () => {
  it("resolves docs URLs cleanly when VITE_DOCS_BASE_URL is configured and hides links when unset or unsafe", () => {
    try {
      setDocsBaseUrlOverride(null)
      assert.equal(getDocsBaseUrl(), "")
      assert.equal(getTwinSkyManualUrl(), "")
      assert.equal(getTwinCameraManualUrl("arcRotate"), "")
      assert.equal(kitComponentMeta("widget.group.panel").docUrl, undefined)
      assert.equal(getChartKitInfo("bar", {}, "柱状图").manual, null)

      // Unsafe schemes must be rejected
      for (const bad of ["javascript:alert(1)", "data:text/html,hi", "//evil.example.com/docs"]) {
        setDocsBaseUrlOverride(bad)
        assert.equal(getDocsBaseUrl(), "")
        assert.equal(resolveDocUrl("3d/sky"), "")
      }

      // Root-relative local docs path works
      setDocsBaseUrlOverride("/docs/")
      assert.equal(getDocsBaseUrl(), "/docs")
      assert.equal(getTwinSkyManualUrl(), "/docs/3d/sky/")
      assert.equal(getTwinCameraManualUrl("walk"), "/docs/3d/cameras/walk/")

      // External custom docs base URL renders links in Sky, Camera, and InspectorPanel
      setDocsBaseUrlOverride("https://docs.internal.example/v1/")
      assert.equal(getTwinSkyManualUrl(), "https://docs.internal.example/v1/3d/sky/")
      assert.equal(
        getTwinCameraManualUrl("arcRotate"),
        "https://docs.internal.example/v1/3d/cameras/arc-rotate/",
      )
      assert.equal(
        kitComponentMeta("widget.group.panel").docUrl,
        "https://docs.internal.example/v1/widgets/panel/",
      )
      assert.equal(
        getChartKitInfo("bar", {}, "柱状图").manual,
        "https://docs.internal.example/v1/charts/column/",
      )

      const cam = { ...createDefaultTwinCamera(), id: "cam-main", name: "鸟瞰相机" }
      const twinDoc: TwinSceneDocument = {
        ...createDefaultTwinScene(),
        schemaVersion: 2,
        cameras: [cam],
      }

      const skyHtml = renderToStaticMarkup(
        React.createElement(
          TooltipProvider,
          null,
          React.createElement(TwinNodeInspector, {
            scene: twinDoc,
            selectedTarget: { kind: "sky" },
            selectedLayer: null,
            onSelectTarget: noop,
            onUpdateScene: noop,
          }),
        ),
      )
      assert.ok(skyHtml.includes("https://docs.internal.example/v1/3d/sky/"))
      assert.ok(skyHtml.includes("查看教程"))

      const camHtml = renderToStaticMarkup(
        React.createElement(
          TooltipProvider,
          null,
          React.createElement(TwinNodeInspector, {
            scene: twinDoc,
            selectedTarget: { kind: "camera", id: cam.id },
            selectedLayer: null,
            onSelectTarget: noop,
            onUpdateScene: noop,
          }),
        ),
      )
      assert.ok(camHtml.includes("https://docs.internal.example/v1/3d/cameras/arc-rotate/"))

      const panelScene: EditableScene = {
        view: "scene",
        ...twinDoc,
        cuboids: [],
      }
      const panelHtml = renderToStaticMarkup(
        React.createElement(
          TooltipProvider,
          null,
          React.createElement(InspectorPanel, {
            boardId: "b1",
            boardName: "3D",
            scene: panelScene,
            settings: DEFAULT_BOARD_SETTINGS,
            selectedLayer: null,
            resolvedLayers: [],
            activeTab: "code",
            onTabChange: noop,
            stateMode: "default",
            onStateModeChange: noop,
            grid: false,
            onGridChange: noop,
            rulers: false,
            onRulersChange: noop,
            onSelectBoard: noop,
            onSelectLayer: noop,
            onUpdateSettings: noop,
            onBackgroundChange: noop,
            onUpdateLayer: noop,
            selectedTwinTarget: { kind: "camera", id: cam.id },
            isTwinEditMode: true,
          }),
        ),
      )
      assert.ok(panelHtml.includes("查看相机文档"))
      assert.ok(panelHtml.includes("https://docs.internal.example/v1/3d/cameras/arc-rotate/"))
    } finally {
      setDocsBaseUrlOverride(null)
    }
  })

  it("enforces configurable VITE_TEST_IMAGERY_BLOCKED_DOMAINS in B7 AssetCheckModal and twinRenderer tile preloading", () => {
    try {
      setBlockedTestImageryDomainsOverride(null)
      assert.deepEqual(getBlockedTestImageryDomains(), [])
      assert.deepEqual(
        parseBlockedTestImageryDomains("https://Test-Tiles.Example.Test:8443/a, *.staging.gis.test; test-tiles.example.test"),
        ["test-tiles.example.test", "staging.gis.test"],
      )

      setBlockedTestImageryDomainsOverride(["test-tiles.example.test", "staging.gis.test"])
      assert.equal(
        isBlockedTestImageryUrl("https://cdn.test-tiles.example.test/t/{z}/{x}/{y}.png"),
        true,
      )
      assert.equal(
        isBlockedTestImageryUrl("https://not-test-tiles.example.test/t/{z}/{x}/{y}.png"),
        false,
      )

      const twin = createDefaultTwinScene()
      twin.nodes = [
        {
          id: "gis-blocked",
          name: "测试域底图",
          kind: "gisImagery",
          props: {
            provider: "urlTemplate",
            urlTemplate: "https://sub.staging.gis.test/tiles/{z}/{x}/{y}.png",
          },
        },
        {
          id: "gis-prod",
          name: "正式底图",
          kind: "gisImagery",
          props: {
            provider: "urlTemplate",
            urlTemplate: "https://prod.tiles.example/tiles/{z}/{x}/{y}.png",
          },
        },
        {
          id: "vf-ok",
          name: "监控视频融合",
          kind: "videoFusion",
          props: {
            videoUrl: "https://test-tiles.example.test/hls/live.m3u8",
          },
        },
      ]

      const board: EditableBoard = {
        id: "b-policy",
        name: "策略测试看板",
        scene: {
          view: "board",
          cuboids: [
            {
              id: "wt-1",
              name: "鲸孪生",
              category: "3d",
              presetId: "3d-whaletwin",
              center: [0, 0, 0],
              size: [8, 1, 5],
              color: [0.2, 0.5, 0.8],
              twinScene: { view: "scene", ...twin, cuboids: [] },
            },
          ],
        },
      }

      // B7 flags only the GIS imagery node matching the configured domain (not prod GIS or VideoFusion)
      const issues = scanProjectAssets([board], null, null, [], { mode: "production" }).filter(
        (i) => i.category === "GIS底图",
      )
      assert.equal(issues.length, 1)
      assert.equal(issues[0]?.severity, "error")
      assert.ok(issues[0]?.message.includes("测试域底图"))

      // twinRenderer skips expanding/registering tile URLs for blocked domain, while keeping prod tiles
      const wire = serializeCanvasDocument({
        mode: "editor",
        activeBoard: {
          id: "b-tile",
          name: "瓦片测试",
          scene: { view: "scene", ...twin, cuboids: [] },
        },
      })
      const mediaList = [...wire.mediaUrls.keys()]
      assert.equal(
        mediaList.some((u) => u.includes("staging.gis.test")),
        false,
        "blocked test imagery domain must not be expanded into mediaUrls",
      )
      assert.equal(
        mediaList.some((u) => u.includes("prod.tiles.example/tiles/0/0/0.png")),
        true,
        "clean production tile template must still expand",
      )
    } finally {
      setBlockedTestImageryDomainsOverride(null)
    }
  })

  it("uses local zero-external-link procedural monitor sample as default HLS address across schemas and runtime", () => {
    const expected = MEDIA_SAMPLE_PATHS.monitor
    assert.equal(expected, "resources/园区主干道监控_01.m3u8")

    const monitorDef = kitOptionDefinitionsFor("widget.basic.monitor").find(
      (d) => d.key === "hls-address",
    )
    assert.equal(monitorDef?.defaultValue, expected)

    for (const matType of ["pbr-material", "water-material"]) {
      const defs = kitPieceOptionDefinitionsFor(matType)
      assert.equal(defs.find((d) => d.key === "hls-address")?.defaultValue, expected)
      assert.equal(defs.find((d) => d.key === "emissive-hls-address")?.defaultValue, expected)
    }

    // Instantiating a widget.basic.monitor kit without explicit hls-address falls back to local procedural sample
    const layers = importKitToLayers(
      {
        id: "test-monitor",
        label: "测试监控",
        thumbnail: "/kits/thumbs/test.webp",
        category: "媒体",
        categories: ["媒体"],
        template: "/kits/templates/test.json",
        widgetTypes: ["widget.basic.monitor"],
        familyId: "free",
        familyLabel: "测试",
      },
      {
        uid: "mon-1",
        name: "东门监控",
        type: "widget.basic.monitor",
        options: { position: [0, 0], size: [480, 270] },
      },
      { boardWidthPx: 1920, boardHeightPx: 1080 },
    )
    assert.equal(layers.length, 1)
    assert.equal(layers[0]?.presetId, "media-monitor")
    assert.deepEqual(layers[0]?.media?.srcs, [expected])
    assert.equal(layers[0]?.media?.hlsSrc, expected)
  })
})
