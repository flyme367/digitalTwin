import fs from "node:fs"
import path from "node:path"
import { fileURLToPath } from "node:url"
import assert from "node:assert/strict"
import { describe, it } from "node:test"
import React from "react"
import { renderToStaticMarkup } from "react-dom/server"
import { ByteBuffer } from "flatbuffers"
import { TooltipProvider } from "@/components/ui/tooltip"
import { MediaRuntimeManager, resolveBuiltinWorldReliefBase } from "@/media/mediaRuntime"
import { MediaRuntime } from "@/media/protocol/media"
import {
  MAP2D_BASE_MARKERS,
  MAP2D_ELEMENT_CATEGORIES,
  MAP2D_ELEMENT_ICONS,
  MAP2D_FLYLINE_PRESETS,
  MAP2D_GIS_SERVICES,
  MAP2D_MEASURE_PRESETS,
  MAP2D_MILITARY_PRESETS,
  MAP2D_POI_ICONS,
  MAP2D_POLYLINE_PRESETS,
  MAP2D_SHAPE_PRESETS,
} from "@/lib/whaleMap2dCatalog"
import { Map2dDataTab } from "@/components/inspector/whaleMap2d/Map2dDataTab"
import {
  buildExtendedLayerOptionPatch,
  readExtendedLayerOption,
} from "@/lib/luaExtensionAdapterHelpers"
import { MAP2D_LUA_EVENTS } from "@/lib/luaExtensionBridge"
import { LUA54_SANDBOX_PRELUDE } from "@/lib/luaScriptPrelude"
import {
  WhaleMap2dLayerTree,
  buildDrillBreadcrumb,
  computeLayerTreeChildCount,
  parseDistrictFeaturesFromGeoJson,
} from "@/components/map2d/WhaleMap2dLayerTree"
import { WhaleMap2dResourceRail } from "@/components/map2d/WhaleMap2dResourceRail"
import { COMPONENT_PRESETS, DEFAULT_BOARD_SETTINGS } from "@/lib/editorTypes"
import {
  CHINA_ADMIN_PROVINCES,
  countChinaAdminNodes,
  filterChinaAdminRegions,
  findChinaRegionByCode,
} from "@/lib/chinaAdminCatalog"
import { LayerList } from "@/components/LayerList"
import { TwinNodeInspector, applyNodeSchemaOptionPatch } from "@/components/inspector/TwinNodeInspector"
import { buildOfficialWhaleTwinScene } from "@/lib/whaleTwinPresets"
import { kitPieceOptionDefinitionsFor, resolve3dNodeSchemaType } from "@/kits/optionSchema"
import { collectDocumentImageUploadHints, extractTwin3dLivePatches } from "@/lib/twinRenderer"
import { CustomGeoJsonEditor } from "@/components/inspector/whaleMap2d/Map2dPlotLayerEditors"
import {
  WHALE_MAP2D_TILE_PRESETS,
  applyWhaleMapThemeSwitch,
  buildWorldReliefGroupLayers,
  createDefaultWhaleMap2dConfig,
  createDefaultWhaleMap2dOutline,
  createShanHaiBiInitialGisConfig,
  hydrateWhaleMap2dLayerData,
  inferWhaleMapThemeFromPreset,
  isGisTileMapPreset,
  isOutlineMapPreset,
  isWhaleMap2dTilePreset,
  readWhaleMap2dConfig,
  unprojectWhaleMapCameraToLonLat,
  writeWhaleMap2dConfigPatch,
} from "@/lib/whaleMap2dRuntime"
import { serializeCanvasDocument } from "@/lib/twinRenderer"
import { decodeCanvasDocumentToBoard } from "@/lib/twinSceneWire"
import { WhaleMap2dViewportOverlay } from "@/components/WhaleMap2dViewportOverlay"
import { WhaleMap2dEditHud } from "@/components/WhaleMap2dEditHud"
import { WhaleMap2dInspectorSection } from "@/components/inspector/WhaleMap2dInspectorSection"
import { InspectorPanel } from "@/components/InspectorPanel"
import { OutlineMapInspector } from "@/components/inspector/whaleMap2d/OutlineMapInspector"
import {
  applyKitRuntimeToLayers,
  collectPopupRevealDescendantIds,
  handleKitLayerClick,
} from "@/kits/runtime"
import type { EditableLayer } from "@/lib/editorTypes"

const withTooltip = (node: React.ReactElement) =>
  React.createElement(TooltipProvider, null, node)

describe("WhaleMap2d v2 Pure-Rust/WASM Parity Suite", () => {
  it("loads full 34 provinces + 495+ districts with A-Z pinyin & fuzzy search", () => {
    const counts = countChinaAdminNodes()
    assert.equal(counts.provinces, 34)
    assert.ok(counts.total >= 500, `Expected 500+ admin nodes, got ${counts.total}`)
    assert.equal(CHINA_ADMIN_PROVINCES.length, 34)

    const zList = filterChinaAdminRegions({ initial: "Z" })
    assert.ok(zList.some((p) => p.name === "浙江省"))

    const hzList = filterChinaAdminRegions({ query: "杭州" })
    assert.equal(hzList.length, 1)
    assert.equal(hzList[0]?.code, 330000)
    assert.ok(hzList[0]?.children.some((c) => c.code === 330100))

    const found = findChinaRegionByCode(650100)
    assert.equal(found?.name, "乌鲁木齐市")
    assert.equal(found?.province?.code, 650000)
  })

  it("maps all 7 GIS themes, 4 outline presets, and world relief presets cleanly", () => {
    assert.equal(inferWhaleMapThemeFromPreset("map-gis-satellite"), "satellite")
    assert.equal(inferWhaleMapThemeFromPreset("map-gis"), "basic")
    assert.equal(inferWhaleMapThemeFromPreset("map-gis-blackgold"), "blackgold")
    assert.equal(inferWhaleMapThemeFromPreset("map-gis-blueblack"), "blueblack")
    assert.equal(inferWhaleMapThemeFromPreset("map-gis-grassgreen"), "grassgreen")
    assert.equal(inferWhaleMapThemeFromPreset("map-gis-lightblue"), "lightblue")
    assert.equal(inferWhaleMapThemeFromPreset("map-gis-darkblue"), "darkblue")

    for (const id of [
      "map-gis-satellite",
      "map-gis",
      "map-gis-blackgold",
      "map-gis-blueblack",
      "map-gis-grassgreen",
      "map-gis-lightblue",
      "map-gis-darkblue",
    ]) {
      assert.equal(isGisTileMapPreset(id), true, id)
    }

    for (const id of [
      "map-china",
      "map-world",
      "map-world-1",
      "map-world-2",
      "map-usa",
      "map-custom",
    ]) {
      assert.equal(isOutlineMapPreset(id), true, id)
    }

    const reliefCfg = createDefaultWhaleMap2dConfig("map-world-1")
    assert.equal(reliefCfg.showImagery, false)
    assert.equal(reliefCfg.outline?.transparentBg, true)

    const satCfg = createDefaultWhaleMap2dConfig("map-gis-satellite")
    assert.equal(satCfg.imageryProtocol, "default")
    assert.equal(satCfg.theme, "satellite")

    const lightOutline = createDefaultWhaleMap2dOutline("map-world-2")
    assert.equal(lightOutline.labelColor, "#0f172a")

    const groupLayers = buildWorldReliefGroupLayers("map-world-1", "w1", {
      center: [10, 0, -5],
      toWorldSize: (w, h) => [w / 100, 1, h / 100],
    })
    assert.equal(groupLayers.length, 3)
    const [group, bg, map] = groupLayers
    assert.equal(group!.kit?.widgetType, "widget.group.panel")
    assert.equal(group!.kit?.transparentBg, true)
    assert.equal(group!.size[0], 25.6)
    assert.equal(group!.size[2], 10.8)
    assert.equal(bg!.presetId, "media-video")
    assert.equal(bg!.media?.kind, "video")
    assert.deepEqual(bg!.media?.srcs, ["resources/深色世界地图.w.dv"])
    assert.equal(bg!.media?.autoplay, true)
    assert.equal(bg!.media?.loop, true)
    assert.equal(bg!.media?.hideControls, true)
    assert.equal(bg!.size[0], 25.6)
    assert.equal(bg!.size[2], 10.8)
    assert.equal(map!.size[0], 14.4)
    assert.equal(map!.size[2], 10.8)
    const parsedWorld1Outline = readWhaleMap2dConfig(map!)
    assert.equal(parsedWorld1Outline.outline?.borderStyle, "dotted")

    const lightGroupLayers = buildWorldReliefGroupLayers("map-world-2", "w2", {
      center: [0, 0, 0],
      toWorldSize: (w, h) => [w / 100, 1, h / 100],
    })
    assert.equal(lightGroupLayers[1]!.presetId, "media-video")
    assert.deepEqual(lightGroupLayers[1]!.media?.srcs, ["resources/浅色世界地图.w_1.dv"])
    assert.equal(readWhaleMap2dConfig(lightGroupLayers[2]!).outline?.borderStyle, "dotted")

    const [llLon, llLat] = unprojectWhaleMapCameraToLonLat(
      400,
      300,
      800,
      600,
      { lon: 120.1551, lat: 30.2741, zoom: 7 },
      "web-mercator",
    )
    assert.ok(Math.abs(llLon - 120.1551) < 1e-3)
    assert.ok(Math.abs(llLat - 30.2741) < 1e-3)

    const [edgeLon, edgeLat] = unprojectWhaleMapCameraToLonLat(
      200,
      150,
      800,
      600,
      { lon: 120.1551, lat: 30.2741, zoom: 7 },
      "web-mercator",
    )
    assert.ok(edgeLon < 120.1551 && edgeLat > 30.2741)

    const overlayHtml = renderToStaticMarkup(
      React.createElement(WhaleMap2dViewportOverlay, {
        mapLayerRects: [
          {
            layer: {
              id: "ov-1",
              name: "测试GIS",
              category: "map",
              presetId: "map-gis-darkblue",
              center: [0, 0, 0],
              size: [6.4, 1, 4.2],
              color: [0.1, 0.4, 0.8],
            },
            vpX: 10,
            vpY: 20,
            vpW: 640,
            vpH: 420,
          },
        ],
        editingMap2dId: "ov-1",
        activePlotTool: "marker",
      }),
    )
    assert.ok(overlayHtml.includes("whalemap-2d-overlay-ov-1"))
  })

  it("round-trips v1 legacy envelopes and v2 fields (maskMode, filter, military, outline)", () => {
    const legacyV1: EditableLayer = {
      id: "legacy-v1",
      name: "V1 GIS",
      category: "map",
      presetId: "map-gis-blackgold",
      center: [0, 0, 0],
      size: [640, 420, 1],
      color: [0.8, 0.6, 0.2],
      widgetConfig: {
        content: JSON.stringify({
          __whaleMap2d: {
            imageryProtocol: "url-template",
            customServiceUrl: "https://example.com/{z}/{x}/{y}.png",
            markers: [{ id: "m1", name: "测试", lon: 120.1, lat: 30.2 }],
          },
        }),
      },
    }
    const migrated = readWhaleMap2dConfig(legacyV1)
    assert.equal(migrated.version, 2)
    assert.equal(migrated.theme, "blackgold")
    assert.equal(migrated.maskMode, "full")
    assert.equal(migrated.customServiceUrl, "https://example.com/{z}/{x}/{y}.png")
    assert.equal(migrated.markers.length, 1)

    const v2Cfg = {
      ...migrated,
      maskMode: "clip-inside" as const,
      enable3dContour: true,
      contourHeightPx: 14,
      filter: {
        enabled: true,
        grayscale: 20,
        invert: 0,
        sepia: 15,
        hueRotate: 45,
        saturate: 120,
        brightness: 110,
        contrast: 105,
      },
      clusterEnabled: true,
      hideMarkersOutsideRegion: true,
      militaryPlots: [
        {
          id: "mp-1",
          name: "主攻方向",
          kind: "attack-arrow" as const,
          points: [
            [116.4, 39.9],
            [120.1, 30.2],
          ] as Array<[number, number]>,
          animate: true,
        },
      ],
    }
    const patched = writeWhaleMap2dConfigPatch(legacyV1.widgetConfig, v2Cfg)
    const decoded = readWhaleMap2dConfig({ ...legacyV1, widgetConfig: patched })
    assert.equal(decoded.maskMode, "clip-inside")
    assert.equal(decoded.enable3dContour, true)
    assert.equal(decoded.filter?.hueRotate, 45)
    assert.equal(decoded.clusterEnabled, true)
    assert.equal(decoded.militaryPlots?.length, 1)
  })

  it("renders WhaleMap2dEditHud, OutlineMapInspector, and enhanced WhaleMap2dInspectorSection SSR", () => {
    const hudHtml = renderToStaticMarkup(
      React.createElement(WhaleMap2dEditHud, {
        layerName: "GIS地图（深蓝）",
        activeAdcode: "330000",
        activeTool: "marker",
        onSelectTool: () => {},
        onSelectRegion: () => {},
        onExitEdit: () => {},
      }),
    )
    assert.ok(hudHtml.includes('data-testid="whalemap-2d-edit-hud"'))
    assert.ok(hudHtml.includes("退出编辑"))
    assert.ok(hudHtml.includes("浙江省"))
    assert.ok(hudHtml.includes('data-testid="whalemap-2d-plot-toolbar"'))

    const chinaLayer: EditableLayer = {
      id: "china-1",
      name: "中国地图",
      category: "map",
      presetId: "map-china",
      center: [0, 0, 0],
      size: [640, 420, 1],
      color: [0.15, 0.53, 0.92],
    }
    const inspHtml = renderToStaticMarkup(
      withTooltip(
        React.createElement(WhaleMap2dInspectorSection, {
          layer: chinaLayer,
          boardLayers: [chinaLayer],
          onUpdateWidgetConfig: () => {},
        }),
      ),
    )
    assert.ok(inspHtml.includes("渲染设置"))
    assert.ok(inspHtml.includes("地图渲染分辨率"))
    assert.ok(inspHtml.includes("基本设置"))
    assert.ok(inspHtml.includes("底图层"))
    // Round 4: Outline maps must NOT duplicate GIS-only sections.
    assert.ok(!inspHtml.includes("鲸地图 · 地图服务层"))
    assert.ok(!inspHtml.includes("鲸地图 · 滤镜与聚合"))
    assert.ok(!inspHtml.includes("导入自定义影像服务..."))

    // GIS maps retain full GIS sections and render breadcrumb in edit mode.
    const gisInspLayer: EditableLayer = {
      id: "gis-insp-1",
      name: "GIS电子地图（基础）",
      category: "map",
      presetId: "map-gis",
      center: [0, 0, 0],
      size: [640, 420, 1],
      color: [0.15, 0.53, 0.92],
    }
    const gisInspHtml = renderToStaticMarkup(
      withTooltip(
        React.createElement(WhaleMap2dInspectorSection, {
          layer: gisInspLayer,
          boardLayers: [gisInspLayer],
          onUpdateWidgetConfig: () => {},
        }),
      ),
    )
    assert.ok(gisInspHtml.includes("鲸地图 · 地图服务层"))
    assert.ok(gisInspHtml.includes("鲸地图 · 场景与下钻设置"))
    assert.ok(gisInspHtml.includes("鲸地图 · 滤镜与聚合"))
    assert.ok(gisInspHtml.includes("导入自定义影像服务..."))

    const gisEditHtml = renderToStaticMarkup(
      withTooltip(
        React.createElement(WhaleMap2dInspectorSection, {
          layer: gisInspLayer,
          boardLayers: [gisInspLayer],
          isEditing: true,
          selectedTarget: { kind: "scene" },
          onUpdateWidgetConfig: () => {},
        }),
      ),
    )
    assert.ok(gisEditHtml.includes('data-testid="whalemap-2d-inspector-breadcrumb"'))
    assert.ok(gisEditHtml.includes("GIS电子地图（基础）"))
    assert.ok(gisEditHtml.includes("场景"))

    const outlineHtml = renderToStaticMarkup(
      withTooltip(
        React.createElement(OutlineMapInspector, {
          presetId: "map-china",
          cfg: createDefaultWhaleMap2dConfig("map-china"),
          onCommit: () => {},
        }),
      ),
    )
    for (const label of ["基本设置", "底图层", "呼吸点层", "热力层", "柱状层", "路线层", "飞线层", "标记层"]) {
      assert.ok(outlineHtml.includes(label), `OutlineMapInspector missing ${label}`)
    }
  })

  it("verifies all 35 ShanHaiBi element categories, 577 local element icons, 50 POI icons, GIS=10, 标绘=77, and 5-tab rail", () => {
    assert.equal(MAP2D_ELEMENT_CATEGORIES.length, 35)
    assert.equal(MAP2D_ELEMENT_ICONS.length, 577)
    assert.equal(MAP2D_POI_ICONS.length, 50)
    assert.equal(MAP2D_GIS_SERVICES.length, 10)
    assert.equal(
      MAP2D_BASE_MARKERS.length +
        MAP2D_POI_ICONS.length +
        MAP2D_FLYLINE_PRESETS.length +
        MAP2D_POLYLINE_PRESETS.length +
        MAP2D_SHAPE_PRESETS.length +
        MAP2D_MILITARY_PRESETS.length +
        1 +
        MAP2D_MEASURE_PRESETS.length,
      77,
    )

    const kitsRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../../kits")
    for (const el of MAP2D_ELEMENT_ICONS) {
      const diskPath = path.join(kitsRoot, el.url.replace(/^\/kits\//, ""))
      assert.ok(fs.existsSync(diskPath), `Missing element icon on disk: ${diskPath}`)
    }
    for (const poi of MAP2D_POI_ICONS) {
      const diskPath = path.join(kitsRoot, poi.url.replace(/^\/kits\//, ""))
      assert.ok(fs.existsSync(diskPath), `Missing poi icon on disk: ${diskPath}`)
    }

    const railHtml = renderToStaticMarkup(
      React.createElement(WhaleMap2dResourceRail, {}),
    )
    for (const tab of ["全部", "元素", "GIS", "标绘", "动效"]) {
      assert.ok(railHtml.includes(tab), `WhaleMap2dResourceRail missing tab ${tab}`)
    }
    assert.ok(railHtml.includes("whalemap-2d-resource-rail"))
    assert.ok(railHtml.includes(`元素 (${MAP2D_ELEMENT_ICONS.length})`))
    assert.ok(railHtml.includes(">10<"))
    assert.ok(railHtml.includes(">77<"))
  })

  it("renders WhaleMap2dLayerTree virtualized 532-node tree, target inspector routing, and multi-vertex draft bar", () => {
    const gisLayer: EditableLayer = {
      id: "gis-edit-1",
      name: "GIS深蓝",
      category: "map",
      presetId: "map-gis-darkblue",
      center: [0, 0, 0],
      size: [640, 420, 1],
      color: [0.1, 0.3, 0.7],
      widgetConfig: writeWhaleMap2dConfigPatch(undefined, {
        ...createDefaultWhaleMap2dConfig("map-gis-darkblue"),
        drillDisabledAdcodes: ["330000"],
      }),
    }
    const treeHtml = renderToStaticMarkup(
      React.createElement(WhaleMap2dLayerTree, {
        layer: gisLayer,
        search: "",
        selectedTarget: { kind: "admin-region", adcode: "330000", name: "浙江省" },
        onSelectTarget: () => {},
        onUpdateLayerConfig: () => {},
      }),
    )
    assert.ok(treeHtml.includes("whalemap-2d-layer-tree"))
    assert.ok(treeHtml.includes("whalemap-2d-china-admin-tree"))
    assert.ok(treeHtml.includes("地图服务层"))
    assert.ok(treeHtml.includes("标绘层"))
    assert.ok(treeHtml.includes("子组件数"))
    assert.ok(treeHtml.includes("禁下钻"))
    // Round 4: All 34 provinces must render (not sliced off after 浙江省).
    for (const prov of CHINA_ADMIN_PROVINCES) {
      assert.ok(treeHtml.includes(prov.name), `WhaleMap2dLayerTree missing province ${prov.name}`)
    }

    const regionInspHtml = renderToStaticMarkup(
      withTooltip(
        React.createElement(WhaleMap2dInspectorSection, {
          layer: gisLayer,
          boardLayers: [gisLayer],
          isEditing: true,
          selectedTarget: { kind: "admin-region", adcode: "330000", name: "浙江省" },
          onUpdateWidgetConfig: () => {},
        }),
      ),
    )
    assert.ok(regionInspHtml.includes("区域 · 浙江省"))
    assert.ok(regionInspHtml.includes("开启下钻"))

    const windInspHtml = renderToStaticMarkup(
      withTooltip(
        React.createElement(WhaleMap2dInspectorSection, {
          layer: gisLayer,
          boardLayers: [gisLayer],
          isEditing: true,
          selectedTarget: { kind: "wind-field" },
          onUpdateWidgetConfig: () => {},
        }),
      ),
    )
    assert.ok(windInspHtml.includes("双线性U/V粒子"))

    const heatInspHtml = renderToStaticMarkup(
      withTooltip(
        React.createElement(WhaleMap2dInspectorSection, {
          layer: gisLayer,
          boardLayers: [gisLayer],
          isEditing: true,
          selectedTarget: { kind: "heatmap" },
          onUpdateWidgetConfig: () => {},
        }),
      ),
    )
    assert.ok(heatInspHtml.includes("热力图设置"))
    assert.ok(heatInspHtml.includes("热力圈大小"))

    const draftHudHtml = renderToStaticMarkup(
      React.createElement(WhaleMap2dEditHud, {
        layerName: "GIS深蓝",
        activeAdcode: "100000",
        activeTool: "polygon",
        draftVertexCount: 3,
        onSelectTool: () => {},
        onSelectRegion: () => {},
        onExitEdit: () => {},
      }),
    )
    assert.ok(draftHudHtml.includes("whalemap-2d-draft-toolbar"))
    assert.ok(draftHudHtml.includes("bg-orange-500"))
    assert.ok(draftHudHtml.includes("完成"))
    assert.ok(draftHudHtml.includes("撤销上一点"))
    assert.ok(draftHudHtml.includes("取消"))

    const draftOverlayHtml = renderToStaticMarkup(
      React.createElement(WhaleMap2dViewportOverlay, {
        mapLayerRects: [{ layer: gisLayer, vpX: 0, vpY: 0, vpW: 640, vpH: 420 }],
        editingMap2dId: gisLayer.id,
        activePlotTool: "polygon",
        draftPoints: [
          { lon: 118, lat: 29, localX: 100, localY: 100 },
          { lon: 120, lat: 30, localX: 200, localY: 140 },
          { lon: 119, lat: 31, localX: 160, localY: 200 },
        ],
      }),
    )
    assert.ok(draftOverlayHtml.includes("<polyline"))
  })

  it("supports dedicated Lua 5.4 map2d options, methods, and events", () => {
    assert.deepEqual([...MAP2D_LUA_EVENTS], [
      "map-drill-down",
      "map-drill-up",
      "map-region-click",
      "map-marker-click",
    ])
    for (const token of ["drill_to", "drill_up", "fly_to", "map2dDrillTo", "map2dDrillUp", "map2dFlyTo"]) {
      assert.ok(LUA54_SANDBOX_PRELUDE.includes(token), `prelude missing ${token}`)
    }

    let mapLayer: EditableLayer = {
      id: "lua-map-1",
      name: "Lua地图",
      category: "map",
      presetId: "map-gis-darkblue",
      center: [0, 0, 0],
      size: [640, 420, 1],
      color: [0.1, 0.3, 0.7],
      widgetConfig: writeWhaleMap2dConfigPatch(
        undefined,
        createDefaultWhaleMap2dConfig("map-gis-darkblue"),
      ),
    }

    for (const [opt, val, expected] of [
      ["zoom", 8.5, 8.5],
      ["center", [120.15, 30.27], [120.15, 30.27]],
      ["drill-path", ["100000", "330000"], ["330000"]],
      ["tile-mask-mode", "clip-inside", "clip-inside"],
    ] as const) {
      const patch = buildExtendedLayerOptionPatch(mapLayer, [opt], val)
      assert.ok(patch, `expected patch for ${opt}`)
      mapLayer = { ...mapLayer, ...patch }
      assert.deepEqual(readExtendedLayerOption(mapLayer, [opt]), expected)
    }

    const layerPatch = buildExtendedLayerOptionPatch(mapLayer, ["layers"], {
      imagery: false,
      windField: true,
    })
    assert.ok(layerPatch)
    mapLayer = { ...mapLayer, ...layerPatch }
    const layersOpt = readExtendedLayerOption(mapLayer, ["layers"]) as Record<string, boolean>
    assert.equal(layersOpt.imagery, false)
    assert.equal(layersOpt.windField, true)
  })

  it("routes all dedicated target editors, avoids folder selection collisions, and keeps publish Lua parity", () => {
    const richCfg = {
      ...createDefaultWhaleMap2dConfig("map-gis-darkblue"),
      flylines: [
        { id: "fl-1", name: "京杭干线", from: [116.4, 39.9] as [number, number], to: [120.1, 30.2] as [number, number] },
      ],
      polylines: [
        { id: "pl-1", name: "沿江线路", points: [[114.0, 22.5], [120.1, 30.2]] as Array<[number, number]>, pattern: "arrow" as const },
      ],
      shapes: [
        { id: "c-1", name: "覆盖圆", kind: "circle" as const, center: [120.1, 30.2] as [number, number], radiusKm: 120 },
        { id: "p-1", name: "防控区", kind: "polygon" as const, points: [[118, 29], [120, 29], [119, 31]] as Array<[number, number]> },
      ],
      militaryPlots: [
        { id: "mp-1", name: "主攻", kind: "attack-arrow" as const, points: [[114, 29], [120, 31]] as Array<[number, number]>, animate: true },
      ],
      pathAnimations: [
        { id: "pa-1", name: "巡检车", points: [[116, 39], [120, 30]] as Array<[number, number]>, showTrack: true, loopPlay: true, speed: 1 },
      ],
      elements: [
        { id: "el-1", name: "风机", iconUrl: "/kits/map2d/icons/element/wind.webp", lon: 120.1, lat: 30.2, size: 28 },
      ],
    }
    const layer: EditableLayer = {
      id: "gis-r2",
      name: "GIS R2",
      category: "map",
      presetId: "map-gis-darkblue",
      center: [0, 0, 0],
      size: [640, 420, 1],
      color: [0.1, 0.3, 0.7],
      widgetConfig: writeWhaleMap2dConfigPatch(undefined, richCfg),
    }

    const expectedByTarget = [
      [{ kind: "mvt" }, "MVT 地址"],
      [{ kind: "wfs" }, "WFS 地址"],
      [{ kind: "custom-geojson" }, "GeoJSON 地址"],
      [{ kind: "basemap" }, "底图与影像叠加"],
      [{ kind: "admin-root" }, "下钻设置"],
      [{ kind: "weather-heatmap" }, "气象热力设置"],
      [{ kind: "weather-wave" }, "波浪样式设置"],
      [{ kind: "weather-isoline" }, "等值线样式设置"],
      [{ kind: "flylines" }, "飞线列表 (1)"],
      [{ kind: "polylines" }, "线段列表 (1)"],
      [{ kind: "circles" }, "圆形列表 (1)"],
      [{ kind: "polygons" }, "多边形列表 (1)"],
      [{ kind: "military-plots" }, "军事标记 (1)"],
      [{ kind: "path-anims" }, "路径动画 (1)"],
      [{ kind: "elements" }, "行业元素 (1)"],
    ] as const
    for (const [target, title] of expectedByTarget) {
      const html = renderToStaticMarkup(
        withTooltip(
          React.createElement(WhaleMap2dInspectorSection, {
            layer,
            boardLayers: [layer],
            isEditing: true,
            selectedTarget: target,
            onUpdateWidgetConfig: () => {},
          }),
        ),
      )
      assert.ok(html.includes(title), `target ${target.kind} missing ${title}`)
    }

    // Selecting `imagery` must not mark parent folder `地图服务层` as aria-selected="true".
    const treeHtml = renderToStaticMarkup(
      React.createElement(WhaleMap2dLayerTree, {
        layer,
        search: "",
        selectedTarget: { kind: "imagery" },
        onSelectTarget: () => {},
        onUpdateLayerConfig: () => {},
      }),
    )
    const selectedMatches = treeHtml.match(/aria-selected="true"/g) ?? []
    assert.equal(selectedMatches.length, 1, `Expected single selected tree item, got ${selectedMatches.length}`)

    // Searching "热力图" should hide unrelated non-matching plotting groups.
    const filteredTree = renderToStaticMarkup(
      React.createElement(WhaleMap2dLayerTree, {
        layer,
        search: "热力图",
        selectedTarget: null,
        onSelectTarget: () => {},
        onUpdateLayerConfig: () => {},
      }),
    )
    assert.ok(filteredTree.includes("热力图"))
    assert.ok(!filteredTree.includes("世界各国轮廓"))
    assert.ok(!filteredTree.includes("军事标记组"))

    // OutlineMapInspector includes editable `区域数据` section.
    const outlineHtml = renderToStaticMarkup(
      withTooltip(
        React.createElement(OutlineMapInspector, {
          presetId: "map-china",
          cfg: createDefaultWhaleMap2dConfig("map-china"),
          onCommit: () => {},
        }),
      ),
    )
    assert.ok(outlineHtml.includes("区域数据"))

    // Verify independent `/publish` runtime wires Lua map2d RPCs & events, and overlay ignores right-click.
    const srcRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..")
    const publishedSrc = fs.readFileSync(path.join(srcRoot, "charts/publishedBoard.ts"), "utf8")
    for (const token of [
      "map2dDrillTo:",
      "map2dDrillUp:",
      "map2dFlyTo:",
      "map2dDrillTracker.onDrillChanged",
      "map2dDrillTracker.armBackDrillUp",
      '"map-region-click"',
      '"map-marker-click"',
    ]) {
      assert.ok(publishedSrc.includes(token), `publishedBoard.ts missing ${token}`)
    }
    const rtSrc = fs.readFileSync(path.join(srcRoot, "lib/whaleMap2dRuntime.ts"), "utf8")
    assert.ok(rtSrc.includes('"map-drill-down"') && rtSrc.includes('"map-drill-up"'))
    const overlaySrc = fs.readFileSync(path.join(srcRoot, "components/WhaleMap2dViewportOverlay.tsx"), "utf8")
    assert.ok(overlaySrc.includes("e.button !== 0"), "overlay must guard non-primary clicks")
  })

  it("enforces Round 5 1920x1080 GIS defaults, strict double-click boundary, dynamic level-3 districts, and drill breadcrumb", () => {
    const exact7 = [
      "map-gis-satellite",
      "map-gis",
      "map-gis-blackgold",
      "map-gis-blueblack",
      "map-gis-grassgreen",
      "map-gis-lightblue",
      "map-gis-darkblue",
    ]
    for (const id of exact7) {
      assert.equal(isWhaleMap2dTilePreset(id), true, `expected ${id} to be a whale tile preset`)
      const preset = COMPONENT_PRESETS.find((p) => p.id === id)
      assert.ok(preset, `missing preset ${id}`)
      assert.deepEqual(preset.defaultSize2D, [1920, 1080, 1], `${id} must default to 1920x1080`)
    }
    for (const nonTile of [
      "map-china",
      "map-world",
      "map-world-1",
      "map-world-2",
      "map-usa",
      "map-custom",
      "3d-whaletwin",
      "3d-whaletwin-gis",
      "3d-whaletwin-city",
      "map-gis-vector",
      "map-gis-custom",
      undefined,
    ]) {
      assert.equal(
        isWhaleMap2dTilePreset(nonTile),
        false,
        `expected ${String(nonTile)} NOT to enter 鲸地图 edit mode`,
      )
    }

    // Dynamic level-3 district parser skips invalid/self/JD entries and extracts centroids.
    const parsedDistricts = parseDistrictFeaturesFromGeoJson(
      {
        type: "FeatureCollection",
        features: [
          {
            type: "Feature",
            properties: { adcode: 330106, name: "西湖区", center: [120.13, 30.26] },
            geometry: { type: "Polygon", coordinates: [] },
          },
          {
            type: "Feature",
            properties: { adcode: 330102, name: "上城区" },
            geometry: {
              type: "Polygon",
              coordinates: [[[120.1, 30.2], [120.3, 30.2], [120.3, 30.3], [120.1, 30.2]]],
            },
          },
          {
            type: "Feature",
            properties: { adcode: "100000_JD", name: "九段线" },
            geometry: { type: "Polygon", coordinates: [] },
          },
          {
            type: "Feature",
            properties: { adcode: "330100", name: "杭州市" },
            geometry: { type: "Polygon", coordinates: [] },
          },
        ],
      },
      "330100",
    )
    assert.equal(parsedDistricts.length, 2)
    assert.equal(parsedDistricts[0]?.adcode, "330106")
    assert.deepEqual(parsedDistricts[0]?.pos, [120.13, 30.26])
    assert.ok(parsedDistricts[1]?.pos && parsedDistricts[1].pos[0] > 120.1)

    // Drill breadcrumb trail for province, city, and dynamic district.
    assert.deepEqual(buildDrillBreadcrumb("100000"), [])
    assert.deepEqual(
      buildDrillBreadcrumb("330000").map((c) => c.name),
      ["全国", "浙江省"],
    )
    assert.deepEqual(
      buildDrillBreadcrumb("330100").map((c) => c.name),
      ["全国", "浙江省", "杭州市"],
    )
    assert.deepEqual(
      buildDrillBreadcrumb("330106", { "330100": parsedDistricts }).map((c) => c.name),
      ["全国", "浙江省", "杭州市", "西湖区"],
    )

    // Layer tree renders city expand arrow, level-3 districts, accumulated child count, and breadcrumb.
    const drilledCfg = {
      ...createDefaultWhaleMap2dConfig("map-gis-darkblue"),
      activeAdcode: "330100",
    }
    const baseAdminTotal = countChinaAdminNodes().total
    const baseCount = computeLayerTreeChildCount({
      cfg: drilledCfg,
      adminTotal: baseAdminTotal,
      loadedDistrictsByCity: {},
    })
    const withDistrictsCount = computeLayerTreeChildCount({
      cfg: drilledCfg,
      adminTotal: baseAdminTotal,
      loadedDistrictsByCity: { "330100": parsedDistricts },
    })
    assert.equal(withDistrictsCount, baseCount + 2)

    const drilledLayer: EditableLayer = {
      id: "gis-drill-tree",
      name: "GIS深蓝",
      category: "map",
      presetId: "map-gis-darkblue",
      center: [0, 0, 0],
      size: [1920, 1080, 1],
      color: [0.1, 0.3, 0.7],
      widgetConfig: writeWhaleMap2dConfigPatch(undefined, drilledCfg),
    }
    const baseTreeHtml = renderToStaticMarkup(
      React.createElement(WhaleMap2dLayerTree, {
        layer: drilledLayer,
        search: "",
        selectedTarget: { kind: "admin-region", adcode: "330100", name: "杭州市" },
        onSelectTarget: () => {},
        onUpdateLayerConfig: () => {},
      }),
    )
    assert.ok(
      new RegExp(`中国各省市轮廓</span><span[^>]*>${baseAdminTotal}</span>`).test(baseTreeHtml),
      `Expected base 中国各省市轮廓 badge ${baseAdminTotal}`,
    )

    const drilledHtml = renderToStaticMarkup(
      React.createElement(WhaleMap2dLayerTree, {
        layer: drilledLayer,
        search: "",
        selectedTarget: { kind: "admin-region", adcode: "330100", name: "杭州市" },
        initialDistrictsByCity: { "330100": parsedDistricts },
        initialExpandedCities: ["330100"],
        onSelectTarget: () => {},
        onUpdateLayerConfig: () => {},
      }),
    )
    assert.ok(drilledHtml.includes('data-testid="whalemap-2d-drill-breadcrumb"'))
    assert.ok(drilledHtml.includes("全国"))
    assert.ok(drilledHtml.includes("浙江省"))
    assert.ok(drilledHtml.includes("杭州市"))
    assert.ok(drilledHtml.includes("返回上一级"))
    assert.ok(drilledHtml.includes('data-adcode="330106"'))
    assert.ok(drilledHtml.includes('data-depth="2"'))
    assert.ok(drilledHtml.includes("西湖区"))
    assert.ok(drilledHtml.includes("上城区"))
    assert.ok(
      new RegExp(`中国各省市轮廓</span><span[^>]*>${baseAdminTotal + 2}</span>`).test(drilledHtml),
      `Expected dynamic 中国各省市轮廓 badge ${baseAdminTotal + 2}`,
    )
    assert.ok(drilledHtml.includes(`>${withDistrictsCount}</button>`))
    assert.ok(drilledHtml.includes('aria-label="收起杭州市"'))

    // Verify EditorViewport & SceneEditor enforce isWhaleMap2dTilePreset and consistent editingMap2dLayer.
    const srcRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..")
    const vpSrc = fs.readFileSync(path.join(srcRoot, "components/EditorViewport.tsx"), "utf8")
    const seSrc = fs.readFileSync(path.join(srcRoot, "components/SceneEditor.tsx"), "utf8")
    const llSrc = fs.readFileSync(path.join(srcRoot, "components/LayerList.tsx"), "utf8")
    const ltSrc = fs.readFileSync(path.join(srcRoot, "components/map2d/WhaleMap2dLayerTree.tsx"), "utf8")
    assert.ok(vpSrc.includes("isWhaleMap2dTilePreset(layer.presetId)"))
    assert.ok(seSrc.includes("isWhaleMap2dTilePreset(targetLayer.presetId)"))
    assert.ok(seSrc.includes("const activeEditingMap2dId = editingMap2dLayer?.id ?? null"))
    assert.ok(llSrc.includes("key={editingMap2dLayer.id}"))
    assert.ok(ltSrc.includes("pendingScrollAdcodeRef"))
    assert.ok(ltSrc.includes("lastSyncedAdcodeRef"))
  })

  it("matches ShanHaiBi 1:1 GIS edit-mode scene inspector, collapsed rail, compact tree, and single 多算科技 marker", () => {
    const initialGis = createShanHaiBiInitialGisConfig("map-gis")
    assert.equal(initialGis.markers.length, 1)
    assert.equal(initialGis.markers[0]?.name, "多算科技")
    assert.equal(initialGis.markers[0]?.iconUrl, "/kits/map2d/icons/marker-default.webp")
    assert.equal(initialGis.zoom, 4.65)
    assert.equal(initialGis.rightClickBack, true)
    assert.equal(initialGis.lockCamera, false)

    const gisLayer: EditableLayer = {
      id: "gis-shb-1to1",
      name: "GIS电子地图（基础）",
      category: "map",
      presetId: "map-gis",
      center: [0, 0, 0],
      size: [1920, 1080, 1],
      color: [0.15, 0.53, 0.92],
      widgetConfig: writeWhaleMap2dConfigPatch(undefined, initialGis),
    }

    // Edit-mode `scene` inspector matches ShanHaiBi's `地图基本设置` + `视角设置` without service/marker clutter.
    const sceneInspHtml = renderToStaticMarkup(
      withTooltip(
        React.createElement(WhaleMap2dInspectorSection, {
          layer: gisLayer,
          boardLayers: [gisLayer],
          isEditing: true,
          selectedTarget: { kind: "scene" },
          onUpdateWidgetConfig: () => {},
        }),
      ),
    )
    for (const token of ["地图基本设置", "地理坐标系", "平面坐标系", "地图层级区间", "视角设置", "当前视角", "锁定视角", "地图中心点", "预设视角"]) {
      assert.ok(sceneInspHtml.includes(token), `edit scene inspector missing ${token}`)
    }
    assert.ok(!sceneInspHtml.includes("鲸地图 · 标绘与搜索定位联动"))

    // Focused single marker inspector renders `自由标记 | v4.7.14` and `多算科技`.
    const markerInspHtml = renderToStaticMarkup(
      withTooltip(
        React.createElement(WhaleMap2dInspectorSection, {
          layer: gisLayer,
          boardLayers: [gisLayer],
          isEditing: true,
          selectedTarget: { kind: "marker", id: "wm-mk-duosuan" },
          onUpdateWidgetConfig: () => {},
        }),
      ),
    )
    assert.ok(markerInspHtml.includes("自由标记 | v4.7.14"))
    assert.ok(markerInspHtml.includes("多算科技"))

    // Collapsed resource rail (`defaultOpen={false}`) hides floating drawer until a tab is clicked.
    const collapsedRailHtml = renderToStaticMarkup(
      React.createElement(WhaleMap2dResourceRail, { defaultOpen: false }),
    )
    assert.ok(collapsedRailHtml.includes("whalemap-2d-resource-rail"))
    assert.ok(!collapsedRailHtml.includes("资源库"))

    // Compact live tree (`defaultExpandAdmin={false}`) shows `Mapbox矢量影像` + `中国各省市轮廓` + `基础标记组` + `多算科技`.
    const compactTreeHtml = renderToStaticMarkup(
      React.createElement(WhaleMap2dLayerTree, {
        layer: gisLayer,
        search: "",
        defaultExpandAdmin: false,
        selectedTarget: { kind: "scene" },
        onSelectTarget: () => {},
        onUpdateLayerConfig: () => {},
      }),
    )
    for (const token of ["Mapbox矢量影像", "中国各省市轮廓", "基础标记组", "多算科技"]) {
      assert.ok(compactTreeHtml.includes(token), `compact layer tree missing ${token}`)
    }
    assert.ok(!compactTreeHtml.includes("whalemap-2d-china-admin-tree"))
  })

  it("verifies liveCamera sync, step=any spinbuttons, clean GIS admin-root, last-marker delete, customGeoJson upload, and edit-mode right-click/dblclick wiring", () => {
    // 1. World / USA / Custom default minZoom = 0.5 and outline drillTrigger = "single", GIS = "double".
    assert.equal(createDefaultWhaleMap2dConfig("map-world").minZoom, 0.5)
    assert.equal(createDefaultWhaleMap2dConfig("map-usa").minZoom, 0.5)
    assert.equal(createDefaultWhaleMap2dConfig("map-custom").minZoom, 0.5)
    assert.equal(createDefaultWhaleMap2dConfig("map-china").drillTrigger, "single")
    assert.equal(createDefaultWhaleMap2dConfig("map-gis").drillTrigger, "double")

    // 2. customGeoJson round-trips cleanly through write/read.
    const customSample = JSON.stringify({
      type: "FeatureCollection",
      features: [
        {
          type: "Feature",
          properties: { name: "自定义区块" },
          geometry: {
            type: "Polygon",
            coordinates: [[[118, 29], [122, 29], [122, 32], [118, 32], [118, 29]]],
          },
        },
      ],
    })
    const customLayer: EditableLayer = {
      id: "map-custom-1",
      name: "自定义地图",
      category: "map",
      presetId: "map-custom",
      center: [0, 0, 0],
      size: [600, 400, 1],
      color: [0.22, 0.62, 0.88],
      widgetConfig: writeWhaleMap2dConfigPatch(undefined, {
        ...createDefaultWhaleMap2dConfig("map-custom"),
        customGeoJson: customSample,
      }),
    }
    const readCustom = readWhaleMap2dConfig(customLayer)
    assert.equal(readCustom.customGeoJson, customSample)
    const customInspHtml = renderToStaticMarkup(
      withTooltip(
        React.createElement(WhaleMap2dInspectorSection, {
          layer: customLayer,
          boardLayers: [customLayer],
          isEditing: false,
          onUpdateWidgetConfig: () => {},
        }),
      ),
    )
    assert.ok(customInspHtml.includes('data-testid="outline-map-inspector"'))
    assert.ok(customInspHtml.includes("导入GeoJSON"))
    assert.ok(customInspHtml.includes("替换文件"))

    // 3. GIS edit-mode scene inspector reflects liveCamera, uses step="any", and hides internal breadcrumb when unified.
    const gisLayer: EditableLayer = {
      id: "gis-live-cam",
      name: "GIS电子地图（基础）",
      category: "map",
      presetId: "map-gis",
      center: [0, 0, 0],
      size: [1920, 1080, 1],
      color: [0.15, 0.53, 0.92],
      widgetConfig: writeWhaleMap2dConfigPatch(undefined, createShanHaiBiInitialGisConfig("map-gis")),
    }
    const liveSceneHtml = renderToStaticMarkup(
      withTooltip(
        React.createElement(WhaleMap2dInspectorSection, {
          layer: gisLayer,
          boardLayers: [gisLayer],
          isEditing: true,
          selectedTarget: { kind: "scene" },
          liveCamera: { center: [120.15, 30.28], zoom: 9.12 },
          hideInternalBreadcrumb: true,
          onUpdateWidgetConfig: () => {},
        }),
      ),
    )
    assert.ok(!liveSceneHtml.includes('data-testid="whalemap-2d-inspector-breadcrumb"'))
    assert.ok(liveSceneHtml.includes('value="9.12"'), "live zoom must be displayed")
    assert.ok(liveSceneHtml.includes('value="120.15"'), "live center lon must be displayed")
    assert.ok(liveSceneHtml.includes('value="30.28"'), "live center lat must be displayed")
    assert.ok(!liveSceneHtml.includes('step="1"'), "min/max zoom inputs must use step=any")

    // 4. GIS admin-root renders ShanHaiBi 1:1 5 sections (`基本设置 / 下钻设置 / 全局样式 / 数据样式 / 面板设置`) WITHOUT duplicating OutlineMapInspector.
    const adminHtml = renderToStaticMarkup(
      withTooltip(
        React.createElement(WhaleMap2dInspectorSection, {
          layer: gisLayer,
          boardLayers: [gisLayer],
          isEditing: true,
          selectedTarget: { kind: "admin-root" },
          onUpdateWidgetConfig: () => {},
        }),
      ),
    )
    for (const token of ["基本设置", "图层层级", "300", "显示层级", "下钻设置", "下钻触发方式", "500", "视窗内边距", "150", "全局样式", "文字样式", "边界样式", "背景样式", "小地图", "数据样式", "面板设置"]) {
      assert.ok(adminHtml.includes(token), `admin-root missing ${token}`)
    }
    assert.ok(!adminHtml.includes('data-testid="outline-map-inspector"'))

    // 5. Deleting the single remaining marker is enabled (`disabled` not forced on markers.length <= 1).
    const singleMkHtml = renderToStaticMarkup(
      withTooltip(
        React.createElement(WhaleMap2dInspectorSection, {
          layer: gisLayer,
          boardLayers: [gisLayer],
          isEditing: true,
          selectedTarget: { kind: "marker", id: "wm-mk-duosuan" },
          onUpdateWidgetConfig: () => {},
        }),
      ),
    )
    assert.ok(
      singleMkHtml.includes('aria-label="删除标记 多算科技"') &&
        !singleMkHtml.includes('disabled="" aria-label="删除标记 多算科技"'),
      "single remaining marker must remain deletable",
    )

    // 6. EditorViewport suppresses context menu and exits edit mode on outside double-click.
    const srcRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..")
    const vpSrc = fs.readFileSync(path.join(srcRoot, "components/EditorViewport.tsx"), "utf8")
    assert.ok(vpSrc.includes("!editingMap2dId && !spacePressed && event.button === 2"))
    assert.ok(vpSrc.includes("if (!insideEditLayer) {\n        onExitMap2dEdit?.()\n      }"))
    const pumpSrc = fs.readFileSync(path.join(srcRoot, "lib/map2dAssetPump.ts"), "utf8")
    assert.ok(pumpSrc.includes('/api/map2d/geo-proxy?url='))
  })

  it("verifies Round 2 ShanHaiBi 1:1 audit fixes (Gaps A, B, C, D, E)", () => {
    const kitsRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../../kits")
    // Gap A: All 15 real .webp thumbnails exist on disk and are non-empty.
    const expectedThumbs = [
      "map-gis-satellite.webp",
      "map-gis.webp",
      "map-gis-blackgold.webp",
      "map-gis-blueblack.webp",
      "map-gis-grassgreen.webp",
      "map-gis-lightblue.webp",
      "map-gis-darkblue.webp",
      "map-china.webp",
      "map-world.webp",
      "map-usa.webp",
      "map-custom.webp",
      "map-world-1.webp",
      "map-world-2.webp",
      "gis-arcgis-sat.webp",
      "gis-mapbox-vec.webp",
    ]
    for (const file of expectedThumbs) {
      const p = path.join(kitsRoot, "map2d/thumbs", file)
      assert.ok(fs.existsSync(p), `Missing thumbnail ${p}`)
      assert.ok(fs.statSync(p).size > 400, `Thumbnail too small: ${p}`)
    }

    // Gap A: ComponentRail uses real .webp thumbnails & 45-degree diagonal corner ribbon.
    const srcRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..")
    const railSrc = fs.readFileSync(path.join(srcRoot, "components/ComponentRail.tsx"), "utf8")
    assert.ok(railSrc.includes("/kits/map2d/thumbs/map-gis-blackgold.webp"))
    assert.ok(railSrc.includes('data-map-corner-ribbon='))

    // Gap B: Outer InspectorPanel for GIS tile map shows 二维孪生 | v4.7.14 + 地图渲染比例 + 子组件数, zero generic wrappers.
    const gisLayer: EditableLayer = {
      id: "gis-outer-1",
      name: "GIS地图（黑金）",
      category: "map",
      presetId: "map-gis-blackgold",
      center: [0, 0, 0],
      size: [960, 560, 1],
      color: [0.9, 0.75, 0.35],
      widgetConfig: writeWhaleMap2dConfigPatch(
        undefined,
        createShanHaiBiInitialGisConfig("map-gis-blackgold"),
      ),
    }
    const baseScene = {
      view: "board" as const,
      cuboids: [gisLayer],
      background: "#141820",
      camera: { position: [0, 0, 10] as [number, number, number], target: [0, 0, 0] as [number, number, number] },
    }
    const noop = () => {}
    const gisOuterHtml = renderToStaticMarkup(
      withTooltip(
        React.createElement(InspectorPanel, {
          boardName: "测试看板",
          scene: baseScene,
          settings: DEFAULT_BOARD_SETTINGS,
          selectedLayer: gisLayer,
          activeTab: "style",
          onTabChange: noop,
          stateMode: "default",
          onStateModeChange: noop,
          grid: true,
          onGridChange: noop,
          rulers: true,
          onRulersChange: noop,
          onSelectBoard: noop,
          onUpdateSettings: noop,
          onBackgroundChange: noop,
          onUpdateLayer: noop,
        }),
      ),
    )
    assert.ok(gisOuterHtml.includes('data-testid="map2d-gis-outer-inspector"'))
    assert.ok(gisOuterHtml.includes("二维孪生 | v4.7.14"))
    assert.ok(gisOuterHtml.includes("查看教程"))
    assert.ok(gisOuterHtml.includes("基本设置"))
    assert.ok(gisOuterHtml.includes("不透明度"))
    assert.ok(gisOuterHtml.includes("鼠标穿透"))
    assert.ok(gisOuterHtml.includes("渲染设置"))
    assert.ok(gisOuterHtml.includes("地图渲染比例"))
    assert.ok(gisOuterHtml.includes("大小&amp;位置"))
    assert.ok(gisOuterHtml.includes("边框设置"))
    assert.ok(gisOuterHtml.includes("背景设置"))
    assert.ok(gisOuterHtml.includes("组件封面"))
    assert.ok(gisOuterHtml.includes("子组件数"))
    assert.ok(!gisOuterHtml.includes("基本属性"))
    assert.ok(!gisOuterHtml.includes("组件配置"))
    assert.ok(!gisOuterHtml.includes("鲸地图 · 地图服务层"))

    // Gap B: Outer InspectorPanel for China outline map shows 中国地图V3 | v0.1.0 + 渲染模式 + 展示设置, zero generic wrappers / 地图渲染分辨率.
    const chinaLayer: EditableLayer = {
      id: "china-outer-1",
      name: "中国地图",
      category: "map",
      presetId: "map-china",
      center: [0, 0, 0],
      size: [640, 420, 1],
      color: [0.15, 0.53, 0.92],
    }
    const chinaOuterHtml = renderToStaticMarkup(
      withTooltip(
        React.createElement(InspectorPanel, {
          boardName: "测试看板",
          scene: { ...baseScene, cuboids: [chinaLayer] },
          settings: DEFAULT_BOARD_SETTINGS,
          selectedLayer: chinaLayer,
          activeTab: "style",
          onTabChange: noop,
          stateMode: "default",
          onStateModeChange: noop,
          grid: true,
          onGridChange: noop,
          rulers: true,
          onRulersChange: noop,
          onSelectBoard: noop,
          onUpdateSettings: noop,
          onBackgroundChange: noop,
          onUpdateLayer: noop,
        }),
      ),
    )
    assert.ok(chinaOuterHtml.includes('data-testid="map2d-outline-outer-inspector"'))
    assert.ok(chinaOuterHtml.includes("中国地图V3 | v0.1.0"))
    assert.ok(chinaOuterHtml.includes("渲染模式"))
    assert.ok(chinaOuterHtml.includes("地图投影方式"))
    assert.ok(chinaOuterHtml.includes("展示设置"))
    assert.ok(!chinaOuterHtml.includes("基本属性"))
    assert.ok(!chinaOuterHtml.includes("组件配置"))
    assert.ok(!chinaOuterHtml.includes("地图渲染分辨率"))
    assert.ok(!chinaOuterHtml.includes("子组件数"))

    // Gap C: Default configs have empty geoJsonUrl, transparent outline bg, warm gold BlackGold marker, and 500ms drill duration.
    const bgCfg = createShanHaiBiInitialGisConfig("map-gis-blackgold")
    assert.equal(bgCfg.geoJsonUrl, "")
    assert.equal(bgCfg.drillDurationMs, 500)
    assert.equal(bgCfg.markers[0]?.color, "#e8be60")
    assert.equal(createDefaultWhaleMap2dOutline("map-china").transparentBg, true)

    // Gap D: Idle WhaleMap2dEditHud (activeTool === "select") emits NO bottom plotting dock.
    const idleHudHtml = renderToStaticMarkup(
      React.createElement(WhaleMap2dEditHud, {
        layerName: "GIS地图（黑金）",
        activeAdcode: "100000",
        activeTool: "select",
        onSelectTool: () => {},
        onSelectRegion: () => {},
        onExitEdit: () => {},
      }),
    )
    assert.ok(!idleHudHtml.includes('data-testid="whalemap-2d-plot-toolbar"'))
    assert.ok(!idleHudHtml.includes('data-testid="whalemap-2d-draft-toolbar"'))

    // Gap D: ResourceRail clean 3-column drawer + GIS imagery thumbnails.
    const railOpenHtml = renderToStaticMarkup(
      React.createElement(WhaleMap2dResourceRail, { defaultOpen: true }),
    )
    assert.ok(railOpenHtml.includes('data-testid="whalemap-rail-col-primary"'))
    assert.ok(railOpenHtml.includes('data-testid="whalemap-rail-col-cards"'))
    assert.ok(railOpenHtml.includes("ArcGIS卫星"))
    assert.ok(railOpenHtml.includes("Mapbox矢量"))
    assert.ok(railOpenHtml.includes("/kits/map2d/thumbs/gis-arcgis-sat.webp"))
  })

  it("fixes review bugs: outer-mode measure overlay lockout, theme-synced outline defaults, rail totals, and region popup wiring", () => {
    // 1. Exiting edit mode after measuring MUST NOT keep WhaleMap2dViewportOverlay mounted blocking outer mode.
    const measuredCfg = {
      ...createShanHaiBiInitialGisConfig("map-gis-blackgold"),
      measure: {
        ...createShanHaiBiInitialGisConfig("map-gis-blackgold").measure,
        mode: "distance" as const,
        points: [[116.4, 39.9], [120.1, 30.2]] as Array<[number, number]>,
      },
    }
    const measuredLayer: EditableLayer = {
      id: "gis-measured-1",
      name: "GIS地图（黑金）",
      category: "map",
      presetId: "map-gis-blackgold",
      center: [0, 0, 0],
      size: [1920, 1080, 1],
      color: [0.9, 0.75, 0.35],
      widgetConfig: writeWhaleMap2dConfigPatch(undefined, measuredCfg),
    }
    const outerOverlayHtml = renderToStaticMarkup(
      React.createElement(WhaleMap2dViewportOverlay, {
        mapLayerRects: [{ layer: measuredLayer, vpX: 0, vpY: 0, vpW: 800, vpH: 500 }],
        editingMap2dId: null,
        activePlotTool: "select",
      }),
    )
    assert.equal(outerOverlayHtml, "", "outer mode must never mount blocking measure capture overlay")

    // 2. GIS outline defaults match each theme honestly and applyWhaleMapThemeSwitch updates unmodified defaults while keeping custom overrides.
    const bgOutline = createDefaultWhaleMap2dOutline("map-gis-blackgold")
    assert.equal(bgOutline.borderColor, "#e8be60")
    assert.equal(bgOutline.outerGlowColor, "#d9a740")
    assert.equal(bgOutline.labelColor, "#f8ecc8")
    assert.equal(bgOutline.baseFillColor, "transparent")

    const switchedToBasic = applyWhaleMapThemeSwitch(
      createShanHaiBiInitialGisConfig("map-gis-blackgold"),
      "basic",
    )
    assert.equal(switchedToBasic.theme, "basic")
    assert.equal(switchedToBasic.outline?.borderColor, "#1677ff")
    assert.equal(switchedToBasic.outline?.labelColor, "#1a2638")
    assert.equal(switchedToBasic.markers[0]?.color, "#1677ff")

    const customBorderPreserved = applyWhaleMapThemeSwitch(
      {
        ...createShanHaiBiInitialGisConfig("map-gis-blackgold"),
        outline: {
          ...bgOutline,
          borderColor: "#ff3366",
        },
      },
      "grassgreen",
    )
    assert.equal(customBorderPreserved.outline?.borderColor, "#ff3366")
    assert.equal(customBorderPreserved.outline?.labelColor, "#f5fffa")

    // 3. ResourceRail `全部` count matches sum of tabs (no stale hardcoded 147) and includes ArcGIS卫星 & Mapbox矢量.
    const railHtml = renderToStaticMarkup(
      React.createElement(WhaleMap2dResourceRail, { defaultOpen: true }),
    )
    assert.ok(!railHtml.includes(">147<"), "stale hardcoded 147 total must be gone")
    assert.ok(railHtml.includes("ArcGIS卫星"))
    assert.ok(railHtml.includes("Mapbox矢量"))

    // 4. Both EditorViewport and publishedBoard open bound admin popup on `regionSelected`.
    const srcRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..")
    const vpSrc = fs.readFileSync(path.join(srcRoot, "components/EditorViewport.tsx"), "utf8")
    const pubSrc = fs.readFileSync(path.join(srcRoot, "charts/publishedBoard.ts"), "utf8")
    assert.ok(vpSrc.includes('parsed.event === "regionSelected"'))
    assert.ok(pubSrc.includes('parsed.event === "regionSelected"'))
  })

  it("enforces full 1:1 ShanHaiBi parity for China outline drill controls, in-map HUD, ArcGis imagery, top-level 元素层, and 默认元素 inspector", () => {
    // 1. OutlineMapInspector for map-china exposes 35-area picker, maxDrillDepth, back button size/color/position, and forced labels.
    const chinaCfg = {
      ...createDefaultWhaleMap2dConfig("map-china"),
      activeAdcode: "350000",
    }
    const chinaInspHtml = renderToStaticMarkup(
      withTooltip(
        React.createElement(OutlineMapInspector, {
          presetId: "map-china",
          cfg: chinaCfg,
          outerMode: false,
          onCommit: () => {},
        }),
      ),
    )
    for (const token of ["按钮尺寸", "按钮颜色", "按钮位置", "最大下钻层级", "当前下钻", "返回全国", "福建省", "强制显示名称"]) {
      assert.ok(chinaInspHtml.includes(token), `China OutlineMapInspector missing ${token}`)
    }

    // 2. WhaleMap2dEditHud anchors `< 选择区域` & test-URL notice inside `mapViewportRect`.
    const inMapHudHtml = renderToStaticMarkup(
      React.createElement(WhaleMap2dEditHud, {
        layerName: "GIS地图（黑金）",
        activeAdcode: "350200",
        activeTool: "select",
        mapViewportRect: { vpX: 120, vpY: 64, vpW: 840, vpH: 480 },
        showTestUrlNotice: true,
        onSelectTool: () => {},
        onSelectRegion: () => {},
        onExitEdit: () => {},
      }),
    )
    assert.ok(inMapHudHtml.includes('data-testid="whalemap-2d-inmap-hud"'))
    assert.ok(inMapHudHtml.includes("left:120px"))
    assert.ok(inMapHudHtml.includes("width:840px"))
    assert.ok(inMapHudHtml.includes('data-testid="whalemap-2d-test-url-notice"'))

    // 3. BlackGold GIS map shows `ArcGis卫星影像`, top-level `元素层`, clean imagery inspector, and `默认元素 | v4.7.14`.
    const bgCfg = {
      ...createShanHaiBiInitialGisConfig("map-gis-blackgold"),
      elements: [
        {
          id: "el-wind-1",
          name: "风力发电机4",
          iconUrl: "/kits/map2d/icons/element/wind-turbine.webp",
          lon: 118.1,
          lat: 24.5,
          size: 36,
          width: 48,
          height: 48,
          zIndex: 120,
          rotationDeg: 45,
          autoRotate: true,
        },
      ],
    }
    const bgLayer: EditableLayer = {
      id: "gis-bg-1to1",
      name: "GIS地图（黑金）",
      category: "map",
      presetId: "map-gis-blackgold",
      center: [0, 0, 0],
      size: [1920, 1080, 1],
      color: [0.9, 0.75, 0.35],
      widgetConfig: writeWhaleMap2dConfigPatch(undefined, bgCfg),
    }
    const bgTreeHtml = renderToStaticMarkup(
      React.createElement(WhaleMap2dLayerTree, {
        layer: bgLayer,
        search: "",
        defaultExpandAdmin: false,
        selectedTarget: { kind: "element", id: "el-wind-1" },
        onSelectTarget: () => {},
        onUpdateLayerConfig: () => {},
      }),
    )
    assert.ok(bgTreeHtml.includes("ArcGis卫星影像"))
    assert.ok(bgTreeHtml.includes("元素层"))
    assert.ok(bgTreeHtml.includes("风力发电机4"))

    // Clean edit-mode imagery inspector without unrelated admin/cluster clutter.
    const imgInspHtml = renderToStaticMarkup(
      withTooltip(
        React.createElement(WhaleMap2dInspectorSection, {
          layer: bgLayer,
          boardLayers: [bgLayer],
          isEditing: true,
          selectedTarget: { kind: "imagery" },
          onUpdateWidgetConfig: () => {},
        }),
      ),
    )
    for (const token of ["ArcGis卫星影像 | v4.7.14", "影像设置", "显示影像", "测试影像", "自定义", "地图滤镜", "深褐色", "线性乘法"]) {
      assert.ok(imgInspHtml.includes(token), `imagery inspector missing ${token}`)
    }
    assert.ok(!imgInspHtml.includes("点位聚合"))
    assert.ok(!imgInspHtml.includes("鲸地图 · 标绘与军事符号"))

    // Focused element inspector renders ShanHaiBi `默认元素 | v4.7.14` controls.
    const elInspHtml = renderToStaticMarkup(
      withTooltip(
        React.createElement(WhaleMap2dInspectorSection, {
          layer: bgLayer,
          boardLayers: [bgLayer],
          isEditing: true,
          selectedTarget: { kind: "element", id: "el-wind-1" },
          onUpdateWidgetConfig: () => {},
        }),
      ),
    )
    for (const token of ["风力发电机4", "默认元素 | v4.7.14", "是否显示", "图层层级", "显示层级", "是否可点击", "元素尺寸", "元素地址", "旋转", "自动旋转"]) {
      assert.ok(elInspHtml.includes(token), `element inspector missing ${token}`)
    }

    // Admin region node inspector renders ShanHaiBi `地区 | v4.7.14` controls.
    const regInspHtml = renderToStaticMarkup(
      withTooltip(
        React.createElement(WhaleMap2dInspectorSection, {
          layer: bgLayer,
          boardLayers: [bgLayer],
          isEditing: true,
          selectedTarget: { kind: "admin-region", adcode: "110000", name: "北京市" },
          onUpdateWidgetConfig: () => {},
        }),
      ),
    )
    for (const token of [
      "区域 · 北京市",
      "是否显示",
      "图层层级",
      "图形文本",
      "文字偏移",
      "图形样式",
      "去设置",
      "开启下钻",
      "下钻至此区域",
    ]) {
      assert.ok(regInspHtml.includes(token), `admin-region inspector missing ${token}`)
    }
  })

  it("wires element popup binding, region style overrides, scene lat/lon bounds, and city-level China outline selection", () => {
    const popupLayer: EditableLayer = {
      id: "popup-card-1",
      name: "电站详情弹窗",
      category: "text",
      presetId: "panel-card",
      center: [0, 0, 0],
      size: [320, 220, 1],
      color: [0.1, 0.15, 0.25],
    }
    const bgCfg = {
      ...createShanHaiBiInitialGisConfig("map-gis-blackgold"),
      elements: [
        {
          id: "el-substation-1",
          name: "变电站1",
          iconUrl: "/kits/map2d/icons/element/substation.webp",
          lon: 118.1,
          lat: 24.5,
          size: 42,
          popupLayerId: "popup-card-1",
        },
      ],
      regionOverrides: [
        {
          adcode: "110000",
          visible: true,
          fillColor: "#1d4ed8",
          borderColor: "#93c5fd",
          textColor: "#fef08a",
        },
      ],
    }
    const bgLayer: EditableLayer = {
      id: "gis-bg-review",
      name: "GIS地图（黑金）",
      category: "map",
      presetId: "map-gis-blackgold",
      center: [0, 0, 0],
      size: [1920, 1080, 1],
      color: [0.9, 0.75, 0.35],
      widgetConfig: writeWhaleMap2dConfigPatch(undefined, bgCfg),
    }

    // 1. ElementLayerEditor exposes ShanHaiBi `面板设置` popup layer binding.
    const elHtml = renderToStaticMarkup(
      withTooltip(
        React.createElement(WhaleMap2dInspectorSection, {
          layer: bgLayer,
          boardLayers: [bgLayer, popupLayer],
          isEditing: true,
          selectedTarget: { kind: "element", id: "el-substation-1" },
          onUpdateWidgetConfig: () => {},
        }),
      ),
    )
    assert.ok(elHtml.includes("面板设置"), "ElementLayerEditor missing 面板设置")
    assert.ok(elHtml.includes('aria-label="元素绑定弹窗面板"'), "ElementLayerEditor missing popup selector aria-label")

    // 2. Admin region inspector marks active custom style overrides on `图形样式` and preserves fields on roundtrip.
    const parsedBg = readWhaleMap2dConfig(bgLayer)
    assert.equal(parsedBg.regionOverrides?.[0]?.fillColor, "#1d4ed8")
    assert.equal(parsedBg.regionOverrides?.[0]?.borderColor, "#93c5fd")
    assert.equal(parsedBg.regionOverrides?.[0]?.textColor, "#fef08a")
    const regStyledHtml = renderToStaticMarkup(
      withTooltip(
        React.createElement(WhaleMap2dInspectorSection, {
          layer: bgLayer,
          boardLayers: [bgLayer, popupLayer],
          isEditing: true,
          selectedTarget: { kind: "admin-region", adcode: "110000", name: "北京市" },
          onUpdateWidgetConfig: () => {},
        }),
      ),
    )
    for (const token of ["图形样式", "已自定义 · 去设置", 'aria-label="地区图形样式设置"']) {
      assert.ok(regStyledHtml.includes(token), `styled admin-region inspector missing ${token}`)
    }

    // 3. Map2dSceneSection renders valid min/max bounds on center lon/lat spinbuttons.
    const sceneHtml = renderToStaticMarkup(
      withTooltip(
        React.createElement(WhaleMap2dInspectorSection, {
          layer: bgLayer,
          boardLayers: [bgLayer],
          isEditing: true,
          selectedTarget: { kind: "scene" },
          onUpdateWidgetConfig: () => {},
        }),
      ),
    )
    assert.ok(sceneHtml.includes('aria-label="地图中心经度"'), "missing center lon spinbutton")
    assert.ok(sceneHtml.includes('min="-180"') && sceneHtml.includes('max="180"'), "center lon missing -180..180 bounds")
    assert.ok(sceneHtml.includes('aria-label="地图中心纬度"'), "missing center lat spinbutton")
    assert.ok(sceneHtml.includes('min="-85"') && sceneHtml.includes('max="85"'), "center lat missing -85..85 bounds")

    // 4. OutlineMapInspector keeps drilled city code selectable in `地图区域` instead of spoofing parent province.
    const drilledChinaCfg = {
      ...createDefaultWhaleMap2dConfig("map-china"),
      activeAdcode: "540600",
    }
    const drilledChinaHtml = renderToStaticMarkup(
      withTooltip(
        React.createElement(OutlineMapInspector, {
          presetId: "map-china",
          cfg: drilledChinaCfg,
          outerMode: false,
          onCommit: () => {},
        }),
      ),
    )
    assert.ok(drilledChinaHtml.includes("540600"), "drilled OutlineMapInspector must show 540600")
    assert.ok(
      !drilledChinaHtml.includes("西藏自治区 (540600)"),
      "drilled OutlineMapInspector must not mislabel city 540600 as 西藏自治区",
    )
    const outlineSrc = fs.readFileSync(
      path.join(
        path.resolve(path.dirname(fileURLToPath(import.meta.url)), ".."),
        "components/inspector/whaleMap2d/OutlineMapInspector.tsx",
      ),
      "utf8",
    )
    assert.ok(outlineSrc.includes("value={activeChinaCode}"), "Select must bind exact activeChinaCode")
    assert.ok(outlineSrc.includes('import("@/lib/chinaAdminCatalog")'), "must lazily resolve city names")

    // 5. EditorViewport, SceneEditor, and publishedBoard all wire `elementClicked` popup + selection/Lua dispatch.
    const editorSrcRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..")
    const vpSrc = fs.readFileSync(path.join(editorSrcRoot, "components/EditorViewport.tsx"), "utf8")
    const seSrc = fs.readFileSync(path.join(editorSrcRoot, "components/SceneEditor.tsx"), "utf8")
    const pubSrc = fs.readFileSync(path.join(editorSrcRoot, "charts/publishedBoard.ts"), "utf8")
    assert.ok(vpSrc.includes('parsed.event === "elementClicked"'))
    assert.ok(seSrc.includes('payload.event === "elementClicked"'))
    assert.ok(pubSrc.includes('parsed.event === "elementClicked"'))
    assert.ok(pubSrc.includes('"map-element-click"'))
  })

  it("handles Preview map2d events, Publish contextmenu prevention, and depth-3 rural county names", () => {
    // 1. Depth-3 rural county (`540624` 安多县, absent from 532-node chinaAdminCatalog) displays `activeAdcodeName`
    //    emitted by Rust `DrillChanged` instead of raw `"540624"`.
    const ruralCfg = {
      ...createDefaultWhaleMap2dConfig("map-china"),
      activeAdcode: "540624",
      activeAdcodeName: "安多县",
    }
    const patchedWc = writeWhaleMap2dConfigPatch(undefined, ruralCfg)
    const roundTripped = readWhaleMap2dConfig({ presetId: "map-china", widgetConfig: patchedWc })
    assert.equal(roundTripped.activeAdcode, "540624")
    assert.equal(roundTripped.activeAdcodeName, "安多县")

    const ruralHtml = renderToStaticMarkup(
      withTooltip(
        React.createElement(OutlineMapInspector, {
          presetId: "map-china",
          cfg: roundTripped,
          outerMode: false,
          onCommit: () => {},
        }),
      ),
    )
    assert.ok(
      ruralHtml.includes("安多县 (540624)"),
      "OutlineMapInspector must show 安多县 (540624) when activeAdcodeName is set",
    )
    assert.ok(
      !ruralHtml.includes("下钻区域 (540624)"),
      "OutlineMapInspector must not fall back to generic 下钻区域 (540624) when activeAdcodeName is set",
    )

    // Non-china self-heal clears stale china activeAdcodeName too.
    const worldHealed = readWhaleMap2dConfig({
      presetId: "map-world-1",
      widgetConfig: {
        content: JSON.stringify({
          __whaleMap2d: {
            regionScope: "world",
            activeAdcode: "100000",
            activeAdcodeName: "安多县",
          },
        }),
      },
    })
    assert.equal(worldHealed.activeAdcode, "world")
    assert.equal(worldHealed.activeAdcodeName, undefined)

    // 2. ProjectPreview handles `event.kind === "map2d"` cleanly (popup opening, activeAdcode sync,
    //    Lua map-* events & drill tracker, Lua map2d RPCs, no raw map2d widgetNotice).
    const editorSrcRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..")
    const previewSrc = fs.readFileSync(path.join(editorSrcRoot, "components/ProjectPreview.tsx"), "utf8")
    const map2dIdx = previewSrc.indexOf('if (event.kind === "map2d")')
    const outsideIdx = previewSrc.indexOf("applyKitClick(null, null, { outside: true })", map2dIdx)
    assert.ok(map2dIdx > 0, "ProjectPreview.tsx must handle event.kind === 'map2d'")
    assert.ok(
      outsideIdx > map2dIdx,
      "ProjectPreview.tsx must handle map2d before falling through to applyKitClick(outside)",
    )
    for (const token of [
      "createMap2dDrillTracker",
      "collectPopupRevealDescendantIds",
      "map2dDrillTrackerRef.current.onDrillChanged",
      "map2dDrillTrackerRef.current.armBackDrillUp",
      '"map-region-click"',
      '"map-marker-click"',
      '"map-element-click"',
      "popupOpenByLayerId",
      "activeAdcodeName",
      'kind === "map2d"',
      "map2dDrillTo:",
      "map2dDrillUp:",
      "map2dFlyTo:",
      "prevOv.popupOpenByLayerId?.[l.id]",
      "if (isClickEvent) {\n              dispatchPreviewClickToLua(",
    ]) {
      assert.ok(previewSrc.includes(token), `ProjectPreview.tsx missing ${token}`)
    }

    // 3. publishedBoard binds & unbinds `contextmenu` calling `e.preventDefault()`, and handles
    //    `event.kind === "map2d"` before the non-trigger `applyKitClickForBoard(outside)` fallback.
    const pubSrc = fs.readFileSync(path.join(editorSrcRoot, "charts/publishedBoard.ts"), "utf8")
    assert.ok(pubSrc.includes("collectPopupRevealDescendantIds"))
    assert.ok(pubSrc.includes("map2dDrillTracker.armBackDrillUp"))
    assert.ok(pubSrc.includes("if (isClickEvent) {\n            dispatchPublishedClickToLua("))
    assert.ok(pubSrc.includes('target.addEventListener("contextmenu", onContextMenu)'))
    assert.ok(pubSrc.includes('target.removeEventListener("contextmenu", onContextMenu)'))
    assert.ok(pubSrc.includes("const onContextMenu = (e: MouseEvent) => {\n    e.preventDefault()"))
    const overlayUnifiedSrc = fs.readFileSync(
      path.join(editorSrcRoot, "controls/unifiedOverlay.ts"),
      "utf8",
    )
    assert.ok(
      overlayUnifiedSrc.includes('element.addEventListener("contextmenu", (event) => {\n      event.preventDefault()'),
      "unifiedOverlay forwardPointer must prevent native contextmenu on interactive map overlay divs",
    )
    const pubMap2dIdx = pubSrc.indexOf('if (event.kind === "map2d")')
    const pubFallbackOutsideIdx = pubSrc.indexOf(
      "applyKitClickForBoard(null, null, { outside: true })",
      pubMap2dIdx,
    )
    assert.ok(pubMap2dIdx > 0, "publishedBoard.ts must handle event.kind === 'map2d'")
    assert.ok(
      pubFallbackOutsideIdx > pubMap2dIdx,
      "publishedBoard.ts must handle map2d before falling through to applyKitClickForBoard(outside)",
    )

    // 4. EditorViewport yields `map2d` events to ProjectPreview while `previewActive` is true,
    //    and SceneEditor persists `payload.name` as `activeAdcodeName` and arms back drill-up.
    const vpSrc = fs.readFileSync(path.join(editorSrcRoot, "components/EditorViewport.tsx"), "utf8")
    assert.ok(
      vpSrc.includes('if (event.kind === "map2d") {\n            if (cb.previewActive) break'),
      "EditorViewport must yield map2d events to ProjectPreview while previewActive",
    )
    const seSrc = fs.readFileSync(path.join(editorSrcRoot, "components/SceneEditor.tsx"), "utf8")
    assert.ok(
      seSrc.includes("activeAdcodeName: nextName"),
      "SceneEditor must persist Rust DrillChanged region name into activeAdcodeName",
    )
    assert.ok(
      seSrc.includes("map2dDrillTrackerRef.current.armBackDrillUp"),
      "SceneEditor must arm drill-up on backClicked so map-drill-up receives full name & depth",
    )
    const twinRendererSrc = fs.readFileSync(path.join(editorSrcRoot, "lib/twinRenderer.ts"), "utf8")
    assert.ok(
      twinRendererSrc.includes('event.value.includes(\'"event":"cameraChanged"\')') &&
        twinRendererSrc.includes("!isPassiveMap2d"),
      "twinRenderer must not let passive map2d cameraChanged/drillChanged events cancel pendingOutsideClickSeq",
    )

    // 5. Behavioral checks: popup reveal preserves nested tab-panel visibility, nested popups,
    //    and non-kit child hiding on close; breadcrumb & EditHud handle rural counties & root cleanly;
    //    OutlineMapInspector exposes `点击弹窗面板` when popupCandidates are passed.
    const mkKit = (
      id: string,
      widgetType: string,
      sourceUid: string,
      parentUid: string | undefined,
      opts: Record<string, unknown> = {},
    ): EditableLayer => ({
      id,
      name: id,
      groupId: "grp-pop",
      hidden: true,
      center: [0, 0, 0],
      size: [2, 1, 1],
      color: [0.2, 0.3, 0.4],
      kit: {
        templateId: "test-popup-kit",
        widgetType,
        sourceUid,
        ...(parentUid ? { parentUid } : {}),
        source: {
          name: id,
          uid: sourceUid,
          type: widgetType,
          options: opts,
        } as unknown as NonNullable<EditableLayer["kit"]>["source"],
      },
    })
    const popupLayers: EditableLayer[] = [
      mkKit("pop-outer", "widget.group.popup", "u-pop", undefined),
      mkKit("pop-title", "widget.basic.text", "u-title", "u-pop"),
      mkKit("tab-box", "widget.group.panel-tab", "u-tab", "u-pop", {
        "panel-button-name": ["概览", "详情"],
      }),
      mkKit("tab-page-0", "widget.group.panel", "u-page0", "u-tab"),
      mkKit("tab-gc-0", "widget.basic.text", "u-gc0", "u-page0"),
      mkKit("tab-page-1", "widget.group.panel", "u-page1", "u-tab"),
      mkKit("tab-gc-1", "widget.basic.text", "u-gc1", "u-page1"),
      mkKit("pop-nested", "widget.group.popup", "u-nested", "u-pop"),
      mkKit("pop-nested-child", "widget.basic.text", "u-nested-c", "u-nested"),
      {
        id: "nonkit-child",
        name: "自定义子项",
        parentId: "pop-outer",
        hidden: true,
        center: [0, 0, 0],
        size: [1, 1, 1],
        color: [1, 1, 1],
      },
    ]
    const revealIds = collectPopupRevealDescendantIds(popupLayers, "pop-outer")
    assert.ok(revealIds.includes("pop-title"))
    assert.ok(revealIds.includes("tab-box"))
    assert.ok(revealIds.includes("tab-gc-0"))
    assert.ok(revealIds.includes("tab-gc-1"))
    assert.ok(revealIds.includes("nonkit-child"))
    assert.ok(!revealIds.includes("tab-page-0"), "managed tab-page children must not enter hiddenByLayerId")
    assert.ok(!revealIds.includes("tab-page-1"), "managed tab-page children must not enter hiddenByLayerId")
    assert.ok(!revealIds.includes("pop-nested"), "nested popup must not be force-opened")
    assert.ok(!revealIds.includes("pop-nested-child"), "nested popup descendants must not be force-opened")

    const nextHidden: Record<string, boolean> = { "pop-outer": false }
    const patchedPopupLayers = popupLayers.map((l) => {
      if (revealIds.includes(l.id) && l.kit) {
        nextHidden[l.id] = false
      }
      if (revealIds.includes(l.id) && !l.kit) {
        return { ...l, hidden: false }
      }
      return l
    })
    const openOv = {
      popupOpenByLayerId: { "pop-outer": true },
      hiddenByLayerId: nextHidden,
    }
    const afterOpen = applyKitRuntimeToLayers(patchedPopupLayers, openOv)
    const hiddenOf = (list: readonly EditableLayer[], id: string) =>
      Boolean(list.find((l) => l.id === id)?.hidden)
    assert.equal(hiddenOf(afterOpen, "pop-outer"), false)
    assert.equal(hiddenOf(afterOpen, "pop-title"), false)
    assert.equal(hiddenOf(afterOpen, "tab-box"), false)
    assert.equal(hiddenOf(afterOpen, "tab-page-0"), false, "active tab 0 must be visible")
    assert.equal(hiddenOf(afterOpen, "tab-gc-0"), false, "active tab 0 grandchild must be visible")
    assert.equal(hiddenOf(afterOpen, "tab-page-1"), true, "inactive tab 1 must remain hidden")
    assert.equal(hiddenOf(afterOpen, "tab-gc-1"), true, "inactive tab 1 grandchild must stay masked")
    assert.equal(hiddenOf(afterOpen, "pop-nested"), true, "nested popup must stay closed")
    assert.equal(hiddenOf(afterOpen, "pop-nested-child"), true, "nested popup child must stay hidden")
    assert.equal(hiddenOf(afterOpen, "nonkit-child"), false, "non-kit child must be visible while open")

    // Switching tabs to index 1 flips visibility cleanly.
    const afterTab1 = applyKitRuntimeToLayers(patchedPopupLayers, {
      ...openOv,
      tabByLayerId: { "tab-box": 1 },
    })
    assert.equal(hiddenOf(afterTab1, "tab-page-0"), true)
    assert.equal(hiddenOf(afterTab1, "tab-gc-0"), true)
    assert.equal(hiddenOf(afterTab1, "tab-page-1"), false)
    assert.equal(hiddenOf(afterTab1, "tab-gc-1"), false)

    // Closing the outer popup via outside click re-hides kit AND non-kit children.
    const closedOv = handleKitLayerClick(patchedPopupLayers, null, openOv, { outside: true })
    const afterClose = applyKitRuntimeToLayers(patchedPopupLayers, closedOv)
    assert.equal(hiddenOf(afterClose, "pop-outer"), true)
    assert.equal(hiddenOf(afterClose, "pop-title"), true)
    assert.equal(hiddenOf(afterClose, "nonkit-child"), true, "non-kit child must re-hide when popup closes")

    // Breadcrumb & EditHud rural county / root label behavior.
    const ruralCrumbs = buildDrillBreadcrumb("540624", {}, "安多县")
    assert.equal(ruralCrumbs.at(-1)?.name, "安多县")
    const rootHudHtml = renderToStaticMarkup(
      React.createElement(WhaleMap2dEditHud, {
        layerName: "中国地图",
        activeAdcode: "100000",
        activeAdcodeName: "全国",
        activeTool: "select",
        onSelectTool: () => {},
        onSelectRegion: () => {},
        onExitEdit: () => {},
      }),
    )
    assert.ok(rootHudHtml.includes("选择区域"), "root HUD must show 选择区域 even when activeAdcodeName=全国")
    const ruralHudHtml = renderToStaticMarkup(
      React.createElement(WhaleMap2dEditHud, {
        layerName: "中国地图",
        activeAdcode: "540624",
        activeAdcodeName: "安多县",
        activeTool: "select",
        onSelectTool: () => {},
        onSelectRegion: () => {},
        onExitEdit: () => {},
      }),
    )
    assert.ok(ruralHudHtml.includes("安多县"), "drilled HUD must show 安多县 for depth-3 rural county")

    // OutlineMapInspector exposes 点击弹窗面板 when popupCandidates is passed.
    const outlinePopupHtml = renderToStaticMarkup(
      withTooltip(
        React.createElement(OutlineMapInspector, {
          presetId: "map-china",
          cfg: roundTripped,
          outerMode: false,
          popupCandidates: [{ id: "pop-1", name: "弹窗-1" }],
          onCommit: () => {},
        }),
      ),
    )
    assert.ok(outlinePopupHtml.includes("点击弹窗面板"))
    assert.ok(outlinePopupHtml.includes("轮廓地图弹窗面板"))
  })

  it("drives ShanHaiBi world-relief video runtime cleanly in Editor and Preview with pause/play/restart/end", async () => {
    assert.equal(
      resolveBuiltinWorldReliefBase("resources/深色世界地图.w.dv"),
      "/kits/map2d/relief/world-relief-dark.webp",
    )
    assert.equal(
      resolveBuiltinWorldReliefBase("resources/浅色世界地图.w_1.dv"),
      "/kits/map2d/relief/world-relief-light.webp",
    )
    assert.equal(
      resolveBuiltinWorldReliefBase("/kits/map2d/relief/world-relief-dark.webp"),
      "/kits/map2d/relief/world-relief-dark.webp",
    )
    assert.equal(resolveBuiltinWorldReliefBase("https://example.com/other.mp4"), null)

    const prevRaf = globalThis.requestAnimationFrame
    const prevCancelRaf = globalThis.cancelAnimationFrame
    let nextRafId = 1
    const pendingRaf = new Map<number, FrameRequestCallback>()
    ;(globalThis as Record<string, unknown>).requestAnimationFrame = (cb: FrameRequestCallback) => {
      const id = nextRafId++
      pendingRaf.set(id, cb)
      return id
    }
    ;(globalThis as Record<string, unknown>).cancelAnimationFrame = (id: number) => {
      pendingRaf.delete(id)
    }

    try {
      const events: Array<{ id: string; trigger: string }> = []
      const runtimeSnapshots: Array<{ playing: boolean; currentSec: number; durationSec: number }> = []
      const host = {
        registerImage() {},
        updateMediaRuntime(_id: string, bytes: Uint8Array) {
          const rt = MediaRuntime.getRootAsMediaRuntime(new ByteBuffer(bytes))
          runtimeSnapshots.push({
            playing: rt.playing(),
            currentSec: rt.currentSec(),
            durationSec: rt.durationSec(),
          })
        },
      }
      const mgr = new MediaRuntimeManager(
        () => host,
        (id, trigger) => events.push({ id, trigger }),
      )

      const baseMedia = {
        kind: "video" as const,
        srcs: ["resources/深色世界地图.w.dv"],
        autoplay: true,
        loop: true,
        loopStart: 0,
        playbackRate: 1,
        muted: true,
        hideControls: true,
        transparentBlack: false,
      }

      // Editor mode (preview = false) must start playing immediately when autoplay is true
      mgr.sync([{ id: "wr-bg", media: baseMedia }], false)
      assert.ok(runtimeSnapshots.length >= 1)
      assert.equal(runtimeSnapshots.at(-1)?.playing, true)
      assert.equal(runtimeSnapshots.at(-1)?.durationSec, 10)
      assert.equal(pendingRaf.size, 1, "active world-relief video schedules rAF loop")

      // Turning autoplay OFF pauses playback and cancels idle rAF completely
      mgr.sync([{ id: "wr-bg", media: { ...baseMedia, autoplay: false } }], false)
      assert.equal(runtimeSnapshots.at(-1)?.playing, false)
      assert.equal(pendingRaf.size, 0, "paused world-relief video must not spin idle rAF")
      assert.equal(events.at(-1)?.trigger, "mediaPause")

      // Command play / seek / restart works in Preview mode
      mgr.sync([{ id: "wr-bg", media: { ...baseMedia, autoplay: false } }], true)
      mgr.command("wr-bg", '{"cmd":"seek","value":0.5}')
      assert.ok(Math.abs((runtimeSnapshots.at(-1)?.currentSec ?? 0) - 5) < 0.01)
      mgr.command("wr-bg", '{"cmd":"play"}')
      assert.equal(runtimeSnapshots.at(-1)?.playing, true)
      assert.equal(pendingRaf.size, 1)
      mgr.command("wr-bg", '{"cmd":"restart"}')
      assert.equal(runtimeSnapshots.at(-1)?.currentSec, 0)
      assert.equal(runtimeSnapshots.at(-1)?.playing, true)

      mgr.dispose()
      assert.equal(pendingRaf.size, 0)

      // Regression: async createImageBitmap upload must succeed even when host() returns a fresh wrapper object
      const prevImage = globalThis.Image
      const prevHtmlImage = globalThis.HTMLImageElement
      const prevCreateBitmap = globalThis.createImageBitmap
      const uploadedBitmaps: Array<{ key: string; premul: boolean }> = []
      let closedBitmaps = 0
      class FakeImage {
        crossOrigin = ""
        naturalWidth = 2560
        naturalHeight = 1080
        onload: (() => void) | null = null
        onerror: (() => void) | null = null
        set src(_v: string) {
          queueMicrotask(() => this.onload?.())
        }
      }
      ;(globalThis as Record<string, unknown>).Image = FakeImage
      ;(globalThis as Record<string, unknown>).HTMLImageElement = FakeImage
      ;(globalThis as Record<string, unknown>).createImageBitmap = async () => ({
        close() {
          closedBitmaps += 1
        },
      })
      try {
        const mgrWrapper = new MediaRuntimeManager(
          () => ({
            registerImage() {},
            registerExternalBitmap(key: string, _bmp: ImageBitmap, premul: boolean) {
              uploadedBitmaps.push({ key, premul })
            },
            updateMediaRuntime() {},
          }),
          () => {},
        )
        mgrWrapper.sync([{ id: "wr-bg-bmp", media: baseMedia }], false)
        await new Promise((resolve) => setTimeout(resolve, 20))
        assert.deepEqual(uploadedBitmaps, [{ key: "wr-bg-bmp", premul: true }])
        assert.equal(closedBitmaps, 0)
        mgrWrapper.dispose()
      } finally {
        ;(globalThis as Record<string, unknown>).Image = prevImage
        ;(globalThis as Record<string, unknown>).HTMLImageElement = prevHtmlImage
        ;(globalThis as Record<string, unknown>).createImageBitmap = prevCreateBitmap
      }
    } finally {
      ;(globalThis as Record<string, unknown>).requestAnimationFrame = prevRaf
      ;(globalThis as Record<string, unknown>).cancelAnimationFrame = prevCancelRaf
    }
  })

  it("enforces full 1:1 ShanHaiBi map resource menus, all 19 outline config menus, GIS weather/plotting inspectors, and Map2dDataTab", () => {
    // 1. Exact 10 screenshot items in `储能` category and exact 9 ShanHaiBi military plot names.
    const storageItems = MAP2D_ELEMENT_ICONS.filter((el) => el.category === "储能").map((el) => el.name)
    for (const name of [
      "并离网柜",
      "储能变流器",
      "储能装置区",
      "电池舱",
      "电池簇",
      "开关柜",
      "锂电池",
      "生活区",
      "增速器",
      "PCS",
    ]) {
      assert.ok(storageItems.includes(name), `储能 category missing screenshot item ${name}`)
    }
    assert.deepEqual(
      MAP2D_MILITARY_PRESETS.map((p) => p.name),
      [
        "攻击箭头",
        "燕尾攻击箭头",
        "平尾攻击箭头",
        "粗直箭头",
        "燕尾直箭头",
        "粗单尖直箭头",
        "钳击箭头",
        "闭合曲面",
        "集结地",
      ],
    )
    assert.equal(MAP2D_FLYLINE_PRESETS.length, 2)
    assert.equal(MAP2D_POLYLINE_PRESETS.length, 8)
    assert.equal(MAP2D_SHAPE_PRESETS.length, 2)
    assert.equal(MAP2D_MEASURE_PRESETS.length, 3)

    // 2. OutlineMapInspector exposes all ShanHaiBi outer sections (14 core + 5 tail in InspectorPanel = 19).
    const chinaOuterHtml = renderToStaticMarkup(
      withTooltip(
        React.createElement(OutlineMapInspector, {
          presetId: "map-china",
          cfg: createDefaultWhaleMap2dConfig("map-china"),
          outerMode: true,
          onCommit: () => {},
        }),
      ),
    )
    for (const sec of [
      "基本设置",
      "数据颜色",
      "底图层",
      "呼吸点层",
      "热力层",
      "柱状层",
      "路线层",
      "飞线层",
      "标记层",
      "轴",
      "图例",
      "提示信息",
      "展示设置",
      "内边距",
    ]) {
      assert.ok(chinaOuterHtml.includes(sec), `OutlineMapInspector missing section ${sec}`)
    }

    // 3. GIS edit-mode layer tree exposes conditional meteorological layers & increments child count accurately.
    const weatherCfg = {
      ...createShanHaiBiInitialGisConfig("map-gis-blackgold"),
      windFieldEnabled: true,
      weatherHeatmap: { enabled: true },
      weatherWave: { enabled: true },
      weatherIsoline: { enabled: true },
    }
    const weatherLayer: EditableLayer = {
      id: "gis-weather-1",
      name: "GIS黑金气象",
      category: "map",
      presetId: "map-gis-blackgold",
      center: [0, 0, 0],
      size: [1920, 1080, 1],
      color: [0.9, 0.75, 0.35],
      widgetConfig: writeWhaleMap2dConfigPatch(undefined, weatherCfg),
    }
    const weatherTreeHtml = renderToStaticMarkup(
      React.createElement(WhaleMap2dLayerTree, {
        layer: weatherLayer,
        search: "",
        defaultExpandAdmin: false,
        selectedTarget: { kind: "weather-isoline" },
        onSelectTarget: () => {},
        onUpdateLayerConfig: () => {},
      }),
    )
    for (const lbl of ["气象热力图", "气象风场", "波浪", "等值线"]) {
      assert.ok(weatherTreeHtml.includes(lbl), `WhaleMap2dLayerTree missing weather layer ${lbl}`)
    }
    const baseCount = computeLayerTreeChildCount({
      cfg: createShanHaiBiInitialGisConfig("map-gis-blackgold"),
      adminTotal: 532,
      loadedDistrictsByCity: {},
    })
    const withWeatherCount = computeLayerTreeChildCount({
      cfg: weatherCfg,
      adminTotal: 532,
      loadedDistrictsByCity: {},
    })
    assert.equal(withWeatherCount, baseCount + 3)

    // 4. Upgraded GIS inspectors expose ShanHaiBi full sections for scene, service-root, markers, flylines, polylines, measure.
    const sceneHtml = renderToStaticMarkup(
      withTooltip(
        React.createElement(WhaleMap2dInspectorSection, {
          layer: weatherLayer,
          boardLayers: [weatherLayer],
          isEditing: true,
          selectedTarget: { kind: "scene" },
          onUpdateWidgetConfig: () => {},
        }),
      ),
    )
    assert.ok(sceneHtml.includes("封面设置"))

    const markersHtml = renderToStaticMarkup(
      withTooltip(
        React.createElement(WhaleMap2dInspectorSection, {
          layer: weatherLayer,
          boardLayers: [weatherLayer],
          isEditing: true,
          selectedTarget: { kind: "markers" },
          onUpdateWidgetConfig: () => {},
        }),
      ),
    )
    for (const token of ["基本设置", "聚合设置", "标记样式", "面板设置"]) {
      assert.ok(markersHtml.includes(token), `markers inspector missing ${token}`)
    }

    const flylinesHtml = renderToStaticMarkup(
      withTooltip(
        React.createElement(WhaleMap2dInspectorSection, {
          layer: weatherLayer,
          boardLayers: [weatherLayer],
          isEditing: true,
          selectedTarget: { kind: "flylines" },
          onUpdateWidgetConfig: () => {},
        }),
      ),
    )
    for (const token of ["起点&amp;终点样式", "飞线样式", "面板设置"]) {
      assert.ok(flylinesHtml.includes(token), `flylines inspector missing ${token}`)
    }

    const polylinesHtml = renderToStaticMarkup(
      withTooltip(
        React.createElement(WhaleMap2dInspectorSection, {
          layer: weatherLayer,
          boardLayers: [weatherLayer],
          isEditing: true,
          selectedTarget: { kind: "polylines" },
          onUpdateWidgetConfig: () => {},
        }),
      ),
    )
    for (const token of ["展示动画", "线段样式", "面板设置"]) {
      assert.ok(polylinesHtml.includes(token), `polylines inspector missing ${token}`)
    }

    const measureHtml = renderToStaticMarkup(
      withTooltip(
        React.createElement(WhaleMap2dInspectorSection, {
          layer: weatherLayer,
          boardLayers: [weatherLayer],
          isEditing: true,
          selectedTarget: { kind: "measure" },
          onUpdateWidgetConfig: () => {},
        }),
      ),
    )
    assert.ok(measureHtml.includes("测绘工具"))
    assert.ok(measureHtml.includes("鲸地图 · 空间测绘"))

    // 5. Map2dDataTab renders 7-layer data fields for outline maps and target-aware fields for GIS maps.
    const chinaLayer: EditableLayer = {
      id: "china-data-1",
      name: "中国地图",
      category: "map",
      presetId: "map-china",
      center: [0, 0, 0],
      size: [800, 560, 1],
      color: [0.15, 0.53, 0.92],
      widgetConfig: writeWhaleMap2dConfigPatch(undefined, createDefaultWhaleMap2dConfig("map-china")),
    }
    const outlineDataHtml = renderToStaticMarkup(
      withTooltip(
        React.createElement(Map2dDataTab, {
          layer: chinaLayer,
          isEditing: false,
          selectedTarget: null,
          dataSources: [],
          projectDataConditions: [],
          onUpdateLayer: () => {},
        }),
      ),
    )
    for (const sec of [
      "底图层字段",
      "呼吸点层字段",
      "热力层字段",
      "柱状层字段",
      "路线层字段",
      "飞线层字段",
      "标记层字段",
      "数据联动",
      "选中传递",
      "数据筛选",
      "数据条件字段",
      "看板公共数据",
    ]) {
      assert.ok(outlineDataHtml.includes(sec), `Outline Map2dDataTab missing ${sec}`)
    }

    const gisMarkersDataHtml = renderToStaticMarkup(
      withTooltip(
        React.createElement(Map2dDataTab, {
          layer: weatherLayer,
          isEditing: true,
          selectedTarget: { kind: "markers" },
          dataSources: [],
          projectDataConditions: [],
          onUpdateLayer: () => {},
        }),
      ),
    )
    assert.ok(gisMarkersDataHtml.includes("标记点数据字段"))
    assert.ok(gisMarkersDataHtml.includes("经纬度"))
    assert.ok(gisMarkersDataHtml.includes("弹窗字段"))

    const gisWeatherDataHtml = renderToStaticMarkup(
      withTooltip(
        React.createElement(Map2dDataTab, {
          layer: weatherLayer,
          isEditing: true,
          selectedTarget: { kind: "weather-isoline" },
          dataSources: [],
          projectDataConditions: [],
          onUpdateLayer: () => {},
        }),
      ),
    )
    assert.ok(gisWeatherDataHtml.includes("热力与气象数据字段"))
    assert.ok(gisWeatherDataHtml.includes("气象数据字段"))
  })

  it("verifies review fixes: TS/Rust camera parity, live Map2dDataTab hydration, DTCD wire round-trip, and UI polish", async () => {
    // 1. TS default camera center/zoom must strictly match Rust `WhaleMap2dConfig::for_preset`
    //    so first-click inspector edits never trigger spurious zoom jumps.
    const chinaCfg = createDefaultWhaleMap2dConfig("map-china")
    assert.deepEqual(chinaCfg.center, [105.95, 36.75])
    assert.equal(chinaCfg.zoom, 4.65)
    const usaCfg = createDefaultWhaleMap2dConfig("map-usa")
    assert.deepEqual(usaCfg.center, [-118.0, 48.0])
    assert.equal(usaCfg.zoom, 2.2)
    const worldCfg = createDefaultWhaleMap2dConfig("map-world")
    assert.deepEqual(worldCfg.center, [12.0, 18.0])
    assert.equal(worldCfg.zoom, 1.1)

    // 2. Live `hydrateWhaleMap2dLayerData` hydrates outline choropleth + GIS markers/flylines/polylines/heatmap
    //    and enforces `direct-judge` dataFilterOperator/dataFilterValue.
    const sampleSource = {
      id: "ds-1",
      name: "区域指标",
      tables: [
        {
          id: "t-1",
          name: "main",
          rows: [
            { province: "浙江省", value: 95, name: "杭州站", pos: "120.15,30.28", dest: "121.47,31.23" },
            { province: "江苏省", value: 42, name: "南京站", pos: "118.79,32.06", dest: "120.15,30.28" },
            { province: "广东省", value: 88, name: "广州站", pos: "113.26,23.13", dest: "114.06,22.54" },
          ],
        },
      ],
    }

    const boundOutlineCfg = createDefaultWhaleMap2dConfig("map-china")
    boundOutlineCfg.dataBindings = {
      baseProvinceField: "区域指标.province",
      baseValueField: "区域指标.value",
      markerNameField: "区域指标.name",
      markerLonLatField: "区域指标.pos",
      flylineNameField: "区域指标.name",
      flylineFromField: "区域指标.pos",
      flylineToField: "区域指标.dest",
      heatLocationField: "区域指标.pos",
      heatValueField: "区域指标.value",
    }
    const boundLayer: EditableLayer = {
      id: "map-hydrated-1",
      name: "中国地图",
      category: "map",
      presetId: "map-china",
      center: [0, 0, 0],
      size: [10, 6, 1],
      color: [0.1, 0.2, 0.3],
      widgetConfig: {
        ...writeWhaleMap2dConfigPatch(undefined, boundOutlineCfg),
        dataFilterEnabled: true,
        dataFilterMode: "direct-judge",
        dataFilterField: "value",
        dataFilterOperator: "gte",
        dataFilterValue: "80",
      },
    }
    const hydrated = hydrateWhaleMap2dLayerData(boundLayer, { dataSources: [sampleSource] })
    const hydratedCfg = readWhaleMap2dConfig(hydrated)
    assert.equal(hydratedCfg.outline?.data.length, 2, "direct-judge value>=80 must keep Zhejiang & Guangdong only")
    assert.equal(hydratedCfg.outline?.data[0]?.name, "浙江省")
    assert.equal(hydratedCfg.outline?.data[0]?.value, 95)
    assert.equal(hydratedCfg.markers.length, 2)
    assert.equal(hydratedCfg.markers[0]?.name, "杭州站")
    assert.equal(hydratedCfg.flylines.length, 2)
    assert.equal((hydratedCfg.heatPoints ?? []).length, 2)

    // 3. FlatBuffers DTCD wire round-trip preserves all newly added WhaleMap2dConfig fields losslessly.
    const fullCfg = createShanHaiBiInitialGisConfig("map-gis-blackgold")
    fullCfg.weatherHeatmap = { enabled: true, zIndex: 90, minZoom: 0, maxZoom: 19, radiusPx: 42, blur: 0.7, opacity: 0.8 }
    fullCfg.weatherWave = { enabled: true, zIndex: 92, minZoom: 0, maxZoom: 19, density: 96, speed: 1.4, lineWidth: 2, opacity: 0.8, color: "#22d3ee" }
    fullCfg.weatherIsoline = { enabled: true, zIndex: 94, minZoom: 0, maxZoom: 19, levels: 10, interval: 4, lineWidth: 1.5, color: "#7dd3fc", showLabels: true, labelFontSize: 11, fillBands: true, opacity: 0.85 }
    fullCfg.flylineLayerStyle = { visible: true, lineType: "dashed", lineStyle: "curve", color: "#facc15", width: 2.5, animate: true, showFlyObject: true }
    fullCfg.dataBindings = { markerNameField: "区域指标.name", markerLonLatField: "区域指标.pos" }
    const dtcdLayer: EditableLayer = {
      id: "gis-dtcd-1",
      name: "GIS地图（黑金）",
      category: "map",
      presetId: "map-gis-blackgold",
      center: [0, 0, 0],
      size: [19.2, 10.8, 1],
      color: [0.1, 0.1, 0.1],
      widgetConfig: writeWhaleMap2dConfigPatch(undefined, fullCfg),
    }
    const serialized = serializeCanvasDocument({
      mode: "published",
      activeBoard: {
        id: "board-map2d-dtcd",
        name: "GIS DTCD",
        scene: {
          background: "#090b10",
          settings: { ...DEFAULT_BOARD_SETTINGS },
          cuboids: [dtcdLayer],
        },
      },
    })
    assert.equal(new TextDecoder().decode(serialized.snapshot.slice(4, 8)), "DTCD")
    const decoded = decodeCanvasDocumentToBoard(serialized.snapshot)
    assert.ok(decoded, "DTCD snapshot must decode cleanly")
    const rtLayer = (decoded.scene.cuboids ?? []).find((l) => l.id === "gis-dtcd-1")
    assert.ok(rtLayer, "DTCD round-trip must preserve GIS layer")
    const rtCfg = readWhaleMap2dConfig(rtLayer)
    assert.equal(rtCfg.weatherHeatmap?.enabled, true)
    assert.equal(rtCfg.weatherHeatmap?.radiusPx, 42)
    assert.equal(rtCfg.weatherWave?.enabled, true)
    assert.equal(rtCfg.weatherWave?.color, "#22d3ee")
    assert.equal(rtCfg.weatherIsoline?.fillBands, true)
    assert.equal(rtCfg.flylineLayerStyle?.lineType, "dashed")
    assert.equal(rtCfg.dataBindings?.markerLonLatField, "区域指标.pos")

    // 4. UI polish: Map2dDataTab exposes `<datalist>` field suggestions, WeatherWave/Isoline expose color swatches,
    //    and WhaleMap2dResourceRail renders `+ 自定义元素` on `元素 -> 元素`.
    const dataTabWithSourcesHtml = renderToStaticMarkup(
      withTooltip(
        React.createElement(Map2dDataTab, {
          layer: boundLayer,
          isEditing: false,
          selectedTarget: null,
          dataSources: [sampleSource as unknown as import("@/lib/api").DataSourceDef],
          projectDataConditions: [],
          onUpdateLayer: () => {},
        }),
      ),
    )
    assert.ok(dataTabWithSourcesHtml.includes("<datalist"), "Map2dDataTab must render datalist suggestions")
    assert.ok(dataTabWithSourcesHtml.includes("区域指标.province"))

    const waveInspectorHtml = renderToStaticMarkup(
      withTooltip(
        React.createElement(WhaleMap2dInspectorSection, {
          layer: dtcdLayer,
          boardLayers: [dtcdLayer],
          isEditing: true,
          selectedTarget: { kind: "weather-wave" },
          onUpdateWidgetConfig: () => {},
        }),
      ),
    )
    assert.ok(waveInspectorHtml.includes('aria-label="波浪颜色色块"'))
  })

  it("verifies Round-2 parity: LayerList 2D GIS edit entry, uniform element categories, 1:1 默认元素 inspector, and 3D GIS层/影像/地形 schemas", () => {
    // 1. All 7 2D GIS Tile Maps expose 2D edit-mode entry in LayerList; outline maps do not.
    const gisBoardLayers: EditableLayer[] = [
      ...WHALE_MAP2D_TILE_PRESETS.map((presetId, idx) => ({
        id: `gis-tile-${idx}`,
        name: `地图-${presetId}`,
        category: "map" as const,
        presetId,
        center: [0, 0, 0] as [number, number, number],
        size: [19.2, 10.8, 1] as [number, number, number],
        color: [0.1, 0.2, 0.3] as [number, number, number],
      })),
      {
        id: "outline-china",
        name: "中国地图",
        category: "map" as const,
        presetId: "map-china",
        center: [0, 0, 0] as [number, number, number],
        size: [6.4, 4.2, 1] as [number, number, number],
        color: [0.1, 0.2, 0.3] as [number, number, number],
      },
    ]
    const layerListHtml = renderToStaticMarkup(
      withTooltip(
        React.createElement(LayerList, {
          board: true,
          layers: gisBoardLayers,
          selectedIds: ["gis-tile-0"],
          onSelect: () => {},
          onUpdate: () => {},
          onDuplicate: () => {},
          onRemove: () => {},
          onMove: () => {},
          onEnterMap2dEdit: () => {},
        }),
      ),
    )
    for (const presetId of WHALE_MAP2D_TILE_PRESETS) {
      assert.ok(
        layerListHtml.includes(`展开 地图-${presetId} 2D地图图层`),
        `LayerList must expose 2D map edit entry for ${presetId}`,
      )
      assert.ok(
        layerListHtml.includes(`地图-${presetId}（双击进入 2D 地图编辑）`),
        `LayerList must expose double-click 2D edit title for ${presetId}`,
      )
    }
    assert.ok(
      !layerListHtml.includes("展开 中国地图 2D地图图层"),
      "Outline map-china must NOT show 2D GIS edit entry in LayerList",
    )

    // 2. Zero mixed flat+3D categories across all 35 categories, and 储能 matches exact 10 screenshot cards.
    const storageEntries = MAP2D_ELEMENT_ICONS.filter((e) => e.category === "储能")
    assert.deepEqual(
      storageEntries.map((e) => e.name),
      ["并离网柜", "储能变流器", "储能装置区", "电池舱", "电池簇", "开关柜", "锂电池", "生活区", "增速器", "PCS"],
    )
    assert.ok(
      storageEntries.every((e) => e.url.startsWith("/kits/modellib/")),
      "储能 must contain exclusively 3D isometric modellib cards",
    )
    for (const cat of MAP2D_ELEMENT_CATEGORIES) {
      const items = MAP2D_ELEMENT_ICONS.filter((e) => e.category === cat)
      assert.ok(items.length > 0, `Category ${cat} must be non-empty`)
      const hasModellib = items.some((e) => e.url.includes("/kits/modellib/"))
      const hasFlat = items.some((e) => e.url.includes("/kits/map2d/icons/element/"))
      assert.ok(
        !(hasModellib && hasFlat),
        `Category ${cat} must not mix 3D isometric cards with flat vector icons`,
      )
    }

    // 3. 默认元素 right inspector exposes all 5 ShanHaiBi sections & clean 经度/纬度/宽度/高度 fields.
    const elCfg = createDefaultWhaleMap2dConfig("map-gis-blackgold")
    elCfg.elements = [
      {
        id: "el-blwg-1",
        name: "并离网柜",
        iconUrl: "/kits/modellib/thumbs/datacenter-kit/dc-pdu-cabinet.webp",
        lon: 118.1234,
        lat: 24.4798,
        size: 40,
        width: 40,
        height: 40,
        zIndex: 120,
        minZoom: 0,
        maxZoom: 19,
        visible: true,
        clickable: true,
        showLabel: true,
        lockAspect: true,
      },
    ]
    const elLayer: EditableLayer = {
      id: "gis-el-test",
      name: "GIS地图（黑金）",
      category: "map",
      presetId: "map-gis-blackgold",
      center: [0, 0, 0],
      size: [19.2, 10.8, 1],
      color: [0.1, 0.1, 0.1],
      widgetConfig: writeWhaleMap2dConfigPatch(undefined, elCfg),
    }
    const elInspectorHtml = renderToStaticMarkup(
      withTooltip(
        React.createElement(WhaleMap2dInspectorSection, {
          layer: elLayer,
          boardLayers: [elLayer],
          isEditing: true,
          selectedTarget: { kind: "element", id: "el-blwg-1" },
          onUpdateWidgetConfig: () => {},
        }),
      ),
    )
    for (const token of [
      "并离网柜",
      "默认元素 | v4.7.14",
      "基本设置",
      "位置",
      "经度 X",
      "纬度 Y",
      "元素尺寸",
      "宽度 W",
      "高度 H",
      'aria-label="元素经度"',
      'aria-label="元素纬度"',
      'aria-label="元素宽度"',
      'aria-label="元素高度"',
      'aria-label="锁定元素宽高比"',
      "水球",
      "文本",
      "后处理",
      "面板设置",
      'aria-label="元素绑定弹窗面板"',
    ]) {
      assert.ok(elInspectorHtml.includes(token), `默认元素 inspector missing ${token}`)
    }

    // 4. 3D GIS底座 1:1 parity: GIS层 folder inspector + gis-imagery/gis-terrain schema additions.
    const rawGis3dScene = buildOfficialWhaleTwinScene("3d-whaletwin-gis")!
    assert.ok(rawGis3dScene, "buildOfficialWhaleTwinScene('3d-whaletwin-gis') must return a scene")
    const gis3dScene: import("@/lib/twinSceneTypes").TwinSceneDocument = {
      ...rawGis3dScene,
      schemaVersion: rawGis3dScene.schemaVersion ?? 2,
      cuboids: [],
    }
    const gisFolder = (gis3dScene.nodes ?? []).find((n) => n.id === "group-gis")
    assert.ok(gisFolder, "3D GIS底座 must include group-gis folder")
    assert.equal(resolve3dNodeSchemaType(gisFolder.kind, gisFolder.props), "gis-layer")

    const gis3dLayer: EditableLayer = {
      id: "twin-gis-1",
      name: "3D GIS底座",
      category: "3d",
      presetId: "3d-whaletwin-gis",
      center: [0, 0, 0],
      size: [19.2, 10.8, 1],
      color: [0.1, 0.1, 0.1],
      twinScene: { ...rawGis3dScene, cuboids: [] },
    }
    const gisFolderHtml = renderToStaticMarkup(
      withTooltip(
        React.createElement(TwinNodeInspector, {
          selectedLayer: gis3dLayer,
          scene: gis3dScene,
          selectedTarget: { kind: "node", id: "group-gis" },
          onSelectTarget: () => {},
          onUpdateScene: () => {},
        }),
      ),
    )
    for (const token of [
      "GIS层 | v4.7.14",
      "基础设置",
      "地球颜色",
      "全局Token",
      "Cesium Token",
      "ArcGIS Token",
      "Cesium 设置",
      "地形产生遮挡",
      "启用阴影",
      "估算法向",
      "显示线框",
      "infoBox",
      "selectionIndicator",
      "启用分割线",
      "坐标转换兼容",
      "地图滤镜",
    ]) {
      assert.ok(gisFolderHtml.includes(token), `3D GIS层 inspector missing ${token}`)
    }

    const imgNode = (gis3dScene.nodes ?? []).find((n) => n.kind === "gisImagery")
    const terrNode = (gis3dScene.nodes ?? []).find((n) => n.kind === "gisTerrain")
    assert.ok(imgNode && terrNode, "3D GIS底座 must include ArcGIS影像 and Cesium全球地形 nodes")
    const imgHtml = renderToStaticMarkup(
      withTooltip(
        React.createElement(TwinNodeInspector, {
          selectedLayer: gis3dLayer,
          scene: gis3dScene,
          selectedTarget: { kind: "node", id: imgNode.id },
          onSelectTarget: () => {},
          onUpdateScene: () => {},
        }),
      ),
    )
    for (const token of ["影像服务", "0级瓦片数量 X", "0级瓦片数量 Y"]) {
      assert.ok(imgHtml.includes(token), `3D ArcGIS影像 inspector missing ${token}`)
    }
    assert.ok(!imgHtml.includes(">arcGis<"), "3D ArcGIS影像 must not expose raw 'arcGis' provider")
    const terrHtml = renderToStaticMarkup(
      withTooltip(
        React.createElement(TwinNodeInspector, {
          selectedLayer: gis3dLayer,
          scene: gis3dScene,
          selectedTarget: { kind: "node", id: terrNode.id },
          onSelectTarget: () => {},
          onUpdateScene: () => {},
        }),
      ),
    )
    for (const token of ["地形服务", "请求光照信息", "显示水面"]) {
      assert.ok(terrHtml.includes(token), `3D Cesium全球地形 inspector missing ${token}`)
    }
    assert.ok(
      !terrHtml.includes(">cesiumTerrain<"),
      "3D Cesium全球地形 must not expose raw 'cesiumTerrain' provider",
    )

    const imgDefs = kitPieceOptionDefinitionsFor("gis-imagery")
    const imgProvOpt = imgDefs
      .find((d) => d.key === "provider")
      ?.options?.find((o) => o.value === imgNode.props?.provider)
    assert.equal(imgProvOpt?.label, "ArcGIS", "ArcGIS影像 preset provider must resolve to 'ArcGIS'")
    assert.ok(
      imgDefs.some((d) => d.key === "serviceMode"),
      "gis-imagery schema must include 影像服务 serviceMode",
    )
    assert.ok(
      imgDefs.some((d) => d.key === "level0TilesX") && imgDefs.some((d) => d.key === "level0TilesY"),
      "gis-imagery schema must bind 0级瓦片数量 X/Y to real wire keys level0TilesX/level0TilesY",
    )
    const terrDefs = kitPieceOptionDefinitionsFor("gis-terrain")
    const terrProvOpt = terrDefs
      .find((d) => d.key === "provider")
      ?.options?.find((o) => o.value === terrNode.props?.provider)
    assert.equal(
      terrProvOpt?.label,
      "Cesium 全球地形",
      "Cesium全球地形 preset provider must resolve to 'Cesium 全球地形'",
    )
    assert.ok(
      terrDefs.some((d) => d.key === "serviceMode"),
      "gis-terrain schema must include 地形服务 serviceMode",
    )
    assert.ok(
      terrDefs.some((d) => d.key === "requestVertexNormals"),
      "gis-terrain schema must include 请求光照信息",
    )
    assert.ok(
      terrDefs.some((d) => d.key === "requestWaterMask"),
      "gis-terrain schema must include 显示水面",
    )
  })

  it("wires 3D GIS层 filter CPU readback hints, imagery urlTemplate override, and terrain flatten round-trip", () => {
    const baseScene = buildOfficialWhaleTwinScene("3d-whaletwin-gis")
    assert.ok(baseScene)
    // Reset ArcGIS影像 color adjust to identity so only `GIS层 -> 地图滤镜` drives CPU readback.
    const neutralScene = {
      ...baseScene,
      nodes: (baseScene.nodes ?? []).map((n) =>
        n.id === "gis-imagery-arcgis"
          ? {
              ...n,
              props: {
                ...n.props,
                brightness: 1,
                contrast: 1,
                saturation: 1,
                hue: 0,
                opacity: 1,
                isTestImagery: false,
              },
            }
          : n,
      ),
    }
    const neutralHints = collectDocumentImageUploadHints({
      activeBoard: { id: "b-gis", name: "GIS", scene: neutralScene },
    })
    assert.equal(
      neutralHints.cpuReadbackKeys.has("/kits/whaletwin/assets/gis-base-arcgis-120-30.webp"),
      false,
      "identity imagery with disabled GIS层 filter should stay GPU straight-alpha",
    )

    const filteredScene = {
      ...neutralScene,
      nodes: neutralScene.nodes.map((n) =>
        n.id === "group-gis"
          ? {
              ...n,
              props: {
                ...n.props,
                useFilter: true,
                filterGrayscale: 85,
                wireframe: true,
                globeColor: "#ff3300",
              },
            }
          : n,
      ),
    }
    const filteredHints = collectDocumentImageUploadHints({
      activeBoard: { id: "b-gis", name: "GIS", scene: filteredScene },
    })
    assert.equal(
      filteredHints.cpuReadbackKeys.has("/kits/whaletwin/assets/gis-base-arcgis-120-30.webp"),
      true,
      "active GIS层 地图滤镜 must promote imagery tiles to CPU RGBA readback",
    )

    // Verify `GIS层` props survive FlatBuffers encode/decode round-trip (Editor -> Bevy -> Publish).
    const { snapshot } = serializeCanvasDocument({
      mode: "published",
      activeBoard: { id: "b-gis", name: "GIS", scene: filteredScene },
    })
    const decoded = decodeCanvasDocumentToBoard(snapshot)
    const decGis = decoded?.scene.nodes?.find((n) => n.id === "group-gis")
    assert.equal(decGis?.props?.useFilter, true)
    assert.equal(decGis?.props?.filterGrayscale, 85)
    assert.equal(decGis?.props?.wireframe, true)
    assert.equal(decGis?.props?.globeColor, "#ff3300")

    // Verify `urlTemplate` edit clears stale preset `imageAddress`, `level0TilesX/Y` clamp cleanly,
    // and `serviceMode: "test"` restores default test imagery when URL was emptied.
    const imgNode = neutralScene.nodes.find((n) => n.id === "gis-imagery-arcgis")!
    const patchedTileImg = applyNodeSchemaOptionPatch(
      imgNode,
      "urlTemplate",
      "https://tiles.example/{z}/{x}/{y}.png",
    )
    assert.equal(patchedTileImg.props?.urlTemplate, "https://tiles.example/{z}/{x}/{y}.png")
    assert.equal(patchedTileImg.props?.imageAddress, undefined)
    const tiledImg = applyNodeSchemaOptionPatch(
      applyNodeSchemaOptionPatch(imgNode, "level0TilesX", 3),
      "level0TilesY",
      2,
    )
    assert.equal(tiledImg.props?.level0TilesX, 3)
    assert.equal(tiledImg.props?.level0TilesY, 2)
    const emptiedThenTest = applyNodeSchemaOptionPatch(
      applyNodeSchemaOptionPatch(imgNode, "urlTemplate", ""),
      "serviceMode",
      "test",
    )
    assert.equal(emptiedThenTest.props?.serviceMode, "test")
    assert.equal(
      emptiedThenTest.props?.urlTemplate,
      "/kits/whaletwin/assets/gis-base-arcgis-120-30.webp",
    )

    // Verify `gisTerrain` boolean `flattenPolygons` still works when `flattenZones` is `[]` (post-decode).
    const terrNode = neutralScene.nodes.find((n) => n.id === "gis-terrain-cesium")!
    const terrRoundtrip = applyNodeSchemaOptionPatch(
      applyNodeSchemaOptionPatch(
        { ...terrNode, props: { ...terrNode.props, flattenZones: [] } },
        "flattenPolygons",
        true,
      ),
      "flattenHeight",
      18.5,
    )
    const { snapshot: terrSnap } = serializeCanvasDocument({
      mode: "editor",
      activeBoard: {
        id: "b-terr",
        name: "Terrain",
        scene: { ...neutralScene, nodes: [terrRoundtrip] },
      },
    })
    const decTerrBoard = decodeCanvasDocumentToBoard(terrSnap)
    const decTerr = decTerrBoard?.scene.nodes?.find((n) => n.id === "gis-terrain-cesium")
    const zones = decTerr?.props?.flattenZones as
      | Array<{ heightOffset?: number; polygon?: Array<[number, number, number]> }>
      | undefined
    assert.ok(Array.isArray(zones) && zones.length === 1 && zones[0]?.heightOffset === 18.5)
    assert.ok(
      (zones[0]?.polygon?.[1]?.[0] ?? 0) >= 300,
      "3200m GIS terrain auto-flatten pad must scale proportionally beyond 60m",
    )

    // Verify `serviceMode` switches cleanly from a non-empty custom URL back to `"test"`,
    // remembering `customUrlTemplate` when switched back to `"custom"`.
    const customThenTest = applyNodeSchemaOptionPatch(patchedTileImg, "serviceMode", "test")
    assert.equal(customThenTest.props?.serviceMode, "test")
    assert.equal(
      customThenTest.props?.urlTemplate,
      "/kits/whaletwin/assets/gis-base-arcgis-120-30.webp",
    )
    assert.equal(
      customThenTest.props?.customUrlTemplate,
      "https://tiles.example/{z}/{x}/{y}.png",
    )
    const backToCustom = applyNodeSchemaOptionPatch(customThenTest, "serviceMode", "custom")
    assert.equal(backToCustom.props?.serviceMode, "custom")
    assert.equal(backToCustom.props?.urlTemplate, "https://tiles.example/{z}/{x}/{y}.png")

    // Verify `"enable"` schema patch syncs `visible`, `enable`, and `enabled` on GIS nodes.
    const disabledImg = applyNodeSchemaOptionPatch(imgNode, "enable", false)
    assert.equal(disabledImg.visible, false)
    assert.equal(disabledImg.props?.enable, false)
    assert.equal(disabledImg.props?.enabled, false)

    // Verify `node.opacity < 1` on `gisImagery` (with `props.opacity = 1`) promotes to CPU readback.
    const semiOpaqueScene = {
      ...neutralScene,
      nodes: neutralScene.nodes.map((n) =>
        n.id === "gis-imagery-arcgis" ? { ...n, opacity: 0.5 } : n,
      ),
    }
    const semiOpaqueHints = collectDocumentImageUploadHints({
      activeBoard: { id: "b-op", name: "GIS Opacity", scene: semiOpaqueScene },
    })
    assert.ok(
      semiOpaqueHints.cpuReadbackKeys.has("/kits/whaletwin/assets/gis-base-arcgis-120-30.webp"),
      "gisImagery with node.opacity < 1 must promote texture to CPU readback",
    )

    // Verify `extractTwin3dLivePatches` forces full resync (`null`) for gisImagery/gisTerrain/GIS层
    // position, scale, visibility, or opacity edits.
    const baseInput = {
      mode: "editor" as const,
      activeBoard: { id: "b-live", name: "GIS Live", scene: neutralScene },
    }
    const movedImgInput = {
      ...baseInput,
      activeBoard: {
        ...baseInput.activeBoard,
        scene: {
          ...neutralScene,
          nodes: neutralScene.nodes.map((n) =>
            n.id === "gis-imagery-arcgis" ? { ...n, position: [10, 0, 0] as [number, number, number] } : n,
          ),
        },
      },
    }
    const hiddenTerrInput = {
      ...baseInput,
      activeBoard: {
        ...baseInput.activeBoard,
        scene: {
          ...neutralScene,
          nodes: neutralScene.nodes.map((n) =>
            n.id === "gis-terrain-cesium" ? { ...n, visible: false } : n,
          ),
        },
      },
    }
    const hiddenGisFolderInput = {
      ...baseInput,
      activeBoard: {
        ...baseInput.activeBoard,
        scene: {
          ...neutralScene,
          nodes: neutralScene.nodes.map((n) =>
            n.id === "group-gis" ? { ...n, visible: false } : n,
          ),
        },
      },
    }
    assert.equal(extractTwin3dLivePatches(baseInput, movedImgInput), null)
    assert.equal(extractTwin3dLivePatches(baseInput, hiddenTerrInput), null)
    assert.equal(extractTwin3dLivePatches(baseInput, hiddenGisFolderInput), null)

    // Verify 2D GIS VectorStyleSections exposes all 3 ShanHaiBi line types (实线 / 虚线 / 点线).
    const geoCfg = createDefaultWhaleMap2dConfig()
    const geoHtml = renderToStaticMarkup(
      withTooltip(
        React.createElement(CustomGeoJsonEditor, {
          cfg: geoCfg,
          onCommit: () => {},
        }),
      ),
    )
    assert.ok(geoHtml.includes("实线") && geoHtml.includes("虚线") && geoHtml.includes("点线"))
  })
})
