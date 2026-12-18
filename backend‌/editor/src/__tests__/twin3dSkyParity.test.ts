import assert from "node:assert/strict"
import { describe, it } from "node:test"
import React from "react"
import { renderToStaticMarkup } from "react-dom/server"
import { InspectorPanel, getTwin3dTriggerOptions } from "@/components/InspectorPanel"
import { LayerList } from "@/components/LayerList"
import { isOptionVisible } from "@/components/inspector/KitConfigPanel"
import {
  TwinNodeInspector,
  applyP02OptionPatch,
  twinSkyToP02Options,
} from "@/components/inspector/TwinNodeInspector"
import { TooltipProvider } from "@/components/ui/tooltip"
import { kitPieceOptionDefinitionsFor } from "@/kits/optionSchema"
import { DEFAULT_BOARD_SETTINGS, type EditableScene } from "@/lib/editorTypes"
import { probeRuntimeCapabilities } from "@/lib/gpuCapabilities"
import { hasTemporaryProjectAssets } from "@/lib/projectAssets"
import {
  createDefaultTwinCamera,
  createDefaultTwinSceneSettings,
  createDefaultTwinSkySettings,
  type TwinSceneDocument,
} from "@/lib/twinSceneTypes"
import { serializeCanvasDocument } from "@/lib/twinRenderer"
import { decodeCanvasDocumentToBoard } from "@/lib/twinSceneWire"

const noop = () => {}

function makeSkyDoc(overrides?: Partial<TwinSceneDocument>): TwinSceneDocument {
  return {
    schemaVersion: 2,
    sceneSettings: createDefaultTwinSceneSettings(),
    sky: createDefaultTwinSkySettings(),
    cameras: [createDefaultTwinCamera()],
    materials: [],
    nodes: [
      {
        id: "group-scene",
        name: "场景",
        kind: "transformGroup",
        visible: true,
        props: { isBuiltinGroup: true, folderRole: "scene" },
        children: [],
      },
    ],
    ...overrides,
  }
}

function visibleKeysForSky(opts: Record<string, unknown>): Set<string> {
  const defs = kitPieceOptionDefinitionsFor("sky")
  const defsMap = new Map(defs.map((d) => [d.key, d]))
  const out = new Set<string>()
  for (const def of defs) {
    if (!def.nested && isOptionVisible(def, opts, defsMap)) {
      out.add(def.key)
    }
  }
  return out
}

describe("ShanHaiBi v4.7.14 天空 (P02 Sky & Weather) 1:1 Parity", () => {
  it("matches exact live v4.7.14 schema hygiene, defaults, units, and ranges with zero leaked child-only keys", () => {
    const defs = kitPieceOptionDefinitionsFor("sky")
    const byKey = new Map(defs.map((d) => [d.key, d]))

    // 1. Leaked child-only origin & selection keys must be hidden
    for (const leaked of [
      "independent-origin-enable",
      "origin-current",
      "independent-origin-point",
      "child-selection-exclusive",
      "sky-textures-cluster",
    ]) {
      assert.equal(byKey.get(leaked)?.hidden, true, `${leaked} must be hidden on sky`)
    }

    // 2. Live v4.7.14 ranges & units
    assert.equal(byKey.get("sun-azimuth")?.unit, "°")
    assert.equal(byKey.get("sun-shadow-frustumSize")?.unit, "米")
    assert.equal(byKey.get("sun-shadow-max-building-height")?.unit, "米")
    assert.equal(byKey.get("sun-shadow-bias2")?.min, 0.000005)
    assert.equal(byKey.get("sun-shadow-bias2")?.max, 0.001)
    assert.equal(byKey.get("enviroment-texture-rotationY")?.unit, "°")
    assert.equal(byKey.get("global-wind-speed")?.unit, "千米 / 小时")
    assert.equal(byKey.get("global-wind-direction")?.unit, "°")
    assert.equal(byKey.get("lowest-cloud-altitude")?.unit, "米")
    assert.equal(byKey.get("cloud-thickness")?.unit, "米")
    assert.equal(byKey.get("cloud-wind-speed")?.unit, "km/h")
    assert.equal(byKey.get("cloud-wind-direction")?.unit, "°")
    assert.equal(byKey.get("fog-density")?.defaultValue, 0)
    assert.equal(byKey.get("fog-height-falloff")?.max, 10)
    assert.equal(byKey.get("fog-max-observer-height")?.unit, "米")
    assert.equal(byKey.get("fog-directional-inscattering-start-distance")?.unit, "米")
    assert.equal(byKey.get("pick-distance")?.unit, "米")

    // 3. Default TwinSkySettings & P02 adapter values match live v4.7.14
    const doc = makeSkyDoc()
    const opts = twinSkyToP02Options(doc)
    assert.equal(opts["sky-type"], "dynamic3d")
    assert.equal(opts["sky-color"], "#000000")
    assert.equal(opts["lensflare-intensity"], 1)
    assert.equal(opts["sun-intensity"], 5)
    assert.equal(opts["sun-affect-sky"], true)
    assert.equal(opts["auto-sun-diffuse"], true)
    assert.equal(opts["sun-azimuth"], 0)
    assert.equal(opts["sun-shadowMapSize"], "4096")
    assert.equal(opts["sun-shadow-mesh-culling"], false)
    assert.equal(opts["sun-shadow-fill-light-color"], "#000000")
    assert.equal(opts["ambient-intensity"], 0.1)
    assert.equal(opts["enviroment-texture"], "sky")
    assert.equal(opts["enviroment-diffuse-intensity"], 0)
    assert.equal(opts["global-wind-speed"], 25)
    assert.equal(opts["select-weather"], "none")
    assert.equal(opts.starry, 0.7)
    assert.equal(opts["lunar-phase"], 0)
    assert.equal(opts["moon-scale"], 1)
    assert.equal(opts.cloud, false)
    assert.equal(opts["cloud-quality"], "0")
    assert.equal(opts["fog-density"], 0)
    assert.equal(opts["fog-cutoff-distance"], 0)
    assert.equal(opts["fog-color"], "#000000")
    assert.equal(opts["ground-tint"], "#000000")
    assert.equal(opts["rayleigh-exponential-distribution"], 8)
    assert.equal(opts["rayleigh-scattering-scale"], 0.0331)
    assert.equal(opts["mie-exponential-distribution"], 1.2)
    assert.equal(opts["mie-scattering-scale"], 0.003996)
    assert.equal(opts["mie-absorption-scale"], 0.00444)
    assert.equal(opts["mie-anisotropy"], 0.8)
    assert.equal(opts.birds, false)
    assert.deepEqual(opts["birds-position"], [0, 150, 0])
    assert.deepEqual(opts["birds-position-range"], [500, 50, 500])
    assert.equal(opts["birds-number"], 30)
    assert.equal(opts["allow-pick"], false)
    assert.equal(opts["pick-distance"], 200)
  })

  it("enforces exact cascading conditional visibility across static/dynamic sky, CSM/standard shadows, god rays, contact shadows, IBL, weather, clouds, fog, birds, and picking", () => {
    const baseOpts = twinSkyToP02Options(makeSkyDoc())

    // Dynamic sky defaults
    const dynVis = visibleKeysForSky(baseOpts)
    assert.equal(dynVis.has("sky-color"), false)
    assert.equal(dynVis.has("sky-texture"), false)
    assert.equal(dynVis.has("cloud"), true)
    assert.equal(dynVis.has("sky-cloudy"), true) // cloud-control = simple
    assert.equal(dynVis.has("use-density-map"), false)
    assert.equal(dynVis.has("density-multiplier"), false)
    assert.equal(dynVis.has("density-map"), false)
    assert.equal(dynVis.has("light-shaft-bloom-scale"), false)
    assert.equal(dynVis.has("contact-shadow-darkness"), false)
    assert.equal(dynVis.has("enviroment-texture-rotationY"), false) // sky IBL mode hides rotation & diffuse
    assert.equal(dynVis.has("enviroment-diffuse-intensity"), false)
    assert.equal(dynVis.has("volumetric-fog-extinction-scale"), false)
    assert.equal(dynVis.has("pick-distance"), false)
    // Birds fields stay visible (dimmed/disabled when birds=false) matching live v4.7.14
    assert.equal(dynVis.has("birds-position"), true)
    assert.equal(dynVis.has("birds-position-range"), true)
    assert.equal(dynVis.has("birds-number"), true)

    // Static sky single vs cubemap hides cloud group and reveals static sky texture controls
    const staticSingleVis = visibleKeysForSky({
      ...baseOpts,
      "sky-type": "static",
      "sky-texture-type": "single",
    })
    assert.equal(staticSingleVis.has("sky-color"), true)
    assert.equal(staticSingleVis.has("sky-alpha"), true)
    assert.equal(staticSingleVis.has("sky-texture"), true)
    assert.equal(staticSingleVis.has("sky-texture-intensity"), true)
    assert.equal(staticSingleVis.has("cloud"), false)
    assert.equal(staticSingleVis.has("cirrus-cloudy"), false)

    const staticMultiVis = visibleKeysForSky({
      ...baseOpts,
      "sky-type": "static",
      "sky-texture-type": "multi",
    })
    assert.equal(staticMultiVis.has("sky-texture"), false)
    assert.equal(staticMultiVis.has("sky-texture-type"), true)

    // CSM default vs area-box, and Standard manual-frustum vs auto-update vs area-box
    const csmDefVis = visibleKeysForSky({
      ...baseOpts,
      "sun-shadowGenerator-type": "CascadedShadowGenerator",
      "sun-cascadedShadow-rangeMode": "default",
    })
    assert.equal(csmDefVis.has("sun-shadowGenerator-numCascades"), true)
    assert.equal(csmDefVis.has("sun-shadow-lambda"), true)
    assert.equal(csmDefVis.has("sun-shadow-frustumSize"), false)
    assert.equal(csmDefVis.has("sun-shadow-areaCenter"), false)
    assert.equal(csmDefVis.has("sun-shadow-autoCalcShadowZBounds"), false)

    const csmBoxVis = visibleKeysForSky({
      ...baseOpts,
      "sun-shadowGenerator-type": "CascadedShadowGenerator",
      "sun-cascadedShadow-rangeMode": "area-box",
    })
    assert.equal(csmBoxVis.has("sun-shadow-areaCenter"), true)
    assert.equal(csmBoxVis.has("sun-shadow-areaSize"), true)

    const stdManualVis = visibleKeysForSky({
      ...baseOpts,
      "sun-shadowGenerator-type": "ShadowGenerator",
      "sun-shadow-rangeMode": "manual-frustum",
    })
    assert.equal(stdManualVis.has("sun-shadowGenerator-numCascades"), false)
    assert.equal(stdManualVis.has("sun-shadow-lambda"), false)
    assert.equal(stdManualVis.has("sun-shadow-frustumSize"), true)
    assert.equal(stdManualVis.has("sun-shadow-autoCalcShadowZBounds"), false)
    assert.equal(stdManualVis.has("sun-shadow-areaCenter"), false)

    const stdAutoVis = visibleKeysForSky({
      ...baseOpts,
      "sun-shadowGenerator-type": "ShadowGenerator",
      "sun-shadow-rangeMode": "auto-update",
    })
    assert.equal(stdAutoVis.has("sun-shadow-frustumSize"), false)
    assert.equal(stdAutoVis.has("sun-shadow-autoCalcShadowZBounds"), true)

    const stdBoxVis = visibleKeysForSky({
      ...baseOpts,
      "sun-shadowGenerator-type": "ShadowGenerator",
      "sun-shadow-rangeMode": "area-box",
    })
    assert.equal(stdBoxVis.has("sun-shadow-areaCenter"), true)
    assert.equal(stdBoxVis.has("sun-shadow-areaSize"), true)

    // God rays, Contact shadows, Volumetric fog, Allow pick toggles
    const fxOnVis = visibleKeysForSky({
      ...baseOpts,
      "light-shaft-bloom-enable": true,
      "contact-shadow-enable": true,
      "volumetric-fog-enable": true,
      "allow-pick": true,
    })
    assert.equal(fxOnVis.has("light-shaft-bloom-scale"), true)
    assert.equal(fxOnVis.has("light-shaft-max-brightness"), true)
    assert.equal(fxOnVis.has("light-shaft-bloom-tint"), true)
    assert.equal(fxOnVis.has("contact-shadow-darkness"), true)
    assert.equal(fxOnVis.has("contact-shadow-step-count"), true)
    assert.equal(fxOnVis.has("contact-shadow-ray-length"), true)
    assert.equal(fxOnVis.has("volumetric-fog-extinction-scale"), true)
    assert.equal(fxOnVis.has("volumetric-fog-color"), true)
    assert.equal(fxOnVis.has("pick-distance"), true)

    // IBL switching to URL mode keeps source="url" (empty string doesn't snap back to "sky")
    const urlIblDoc = applyP02OptionPatch(makeSkyDoc(), "enviroment-texture", "")
    assert.equal(urlIblDoc.sky?.ibl?.source, "url")
    const urlIblOpts = twinSkyToP02Options(urlIblDoc)
    assert.equal(urlIblOpts["enviroment-texture"], "")
    const urlIblVis = visibleKeysForSky(urlIblOpts)
    assert.equal(urlIblVis.has("enviroment-texture-rotationY"), true)
    assert.equal(urlIblVis.has("enviroment-diffuse-intensity"), true)

    // Weather rain vs snow
    const rainVis = visibleKeysForSky({ ...baseOpts, "select-weather": "rain" })
    assert.equal(rainVis.has("rainfall-strength"), true)
    assert.equal(rainVis.has("ponding-strength"), true)
    assert.equal(rainVis.has("lightning-frequency"), true)
    assert.equal(rainVis.has("snowfall-strength"), false)

    const snowVis = visibleKeysForSky({ ...baseOpts, "select-weather": "snow" })
    assert.equal(snowVis.has("snowfall-strength"), true)
    assert.equal(snowVis.has("snow-cover-strength"), true)
    assert.equal(snowVis.has("rainfall-strength"), false)

    // Clouds: advanced + density-map replaces density-multiplier; standalone wind off hides speed/dir
    const cloudAdvVis = visibleKeysForSky({
      ...baseOpts,
      "cloud-control": "advanced",
      "use-density-map": false,
      "cloud-standalone-wind-control": true,
    })
    assert.equal(cloudAdvVis.has("sky-cloudy"), false)
    assert.equal(cloudAdvVis.has("density-multiplier"), true)
    assert.equal(cloudAdvVis.has("density-map"), false)
    assert.equal(cloudAdvVis.has("cloud-wind-speed"), true)
    assert.equal(cloudAdvVis.has("cloud-wind-direction"), true)

    const cloudMapVis = visibleKeysForSky({
      ...baseOpts,
      "cloud-control": "advanced",
      "use-density-map": true,
      "cloud-standalone-wind-control": false,
    })
    assert.equal(cloudMapVis.has("density-multiplier"), false)
    assert.equal(cloudMapVis.has("density-map"), true)
    assert.equal(cloudMapVis.has("cloud-wind-speed"), false)
    assert.equal(cloudMapVis.has("cloud-wind-direction"), false)
  })

  it("renders exact live v4.7.14 sub-accordions, scattering tabs, segmented radios, 4 right panels, elementUID, and non-deletable LayerList entry", () => {
    const doc = makeSkyDoc()
    const skyHtml = renderToStaticMarkup(
      React.createElement(
        TooltipProvider,
        null,
        React.createElement(TwinNodeInspector, {
          scene: doc,
          selectedTarget: { kind: "sky" },
          selectedLayer: null,
          onSelectTarget: noop,
          onUpdateScene: noop,
        }),
      ),
    )

    // Header & zero leaked origin controls
    assert.ok(skyHtml.includes("天空与环境"))
    assert.ok(skyHtml.includes("天空 | v4.7.14"))
    assert.equal(skyHtml.includes("使用独立原点"), false)
    assert.equal(skyHtml.includes("子元素选中互斥"), false)

    // Nested sub-accordions & Rayleigh/Mie tabs
    assert.ok(skyHtml.includes('data-testid="sky-subbox-sun"'))
    assert.ok(skyHtml.includes('data-testid="sky-subbox-ambient"'))
    assert.ok(skyHtml.includes('data-testid="sky-subbox-ibl"'))
    assert.ok(skyHtml.includes('data-testid="sky-subbox-cumulus"'))
    assert.ok(skyHtml.includes('data-testid="sky-subbox-cirrus"'))
    assert.ok(skyHtml.includes('data-testid="sky-subbox-fog2"'))
    assert.ok(skyHtml.includes('data-testid="sky-subbox-volumetric-fog"'))
    assert.ok(skyHtml.includes('data-testid="sky-subbox-scattering-tabs"'))
    assert.ok(skyHtml.includes("瑞利散射"))
    assert.ok(skyHtml.includes("米氏散射"))
    assert.ok(skyHtml.includes('role="radiogroup"'))
    assert.ok(skyHtml.includes("动态天空"))
    assert.ok(skyHtml.includes("静态天空"))
    assert.ok(skyHtml.includes("积云(低空云层)"))
    assert.ok(skyHtml.includes("卷云(高空云层)"))

    // Static cubemap mode renders StaticSkyCubeCluster inline inside 基础设置
    const multiDoc = applyP02OptionPatch(
      applyP02OptionPatch(doc, "sky-type", "static"),
      "sky-texture-type",
      "multi",
    )
    const multiHtml = renderToStaticMarkup(
      React.createElement(
        TooltipProvider,
        null,
        React.createElement(TwinNodeInspector, {
          scene: multiDoc,
          selectedTarget: { kind: "sky" },
          selectedLayer: null,
          onSelectTarget: noop,
          onUpdateScene: noop,
        }),
      ),
    )
    assert.ok(multiHtml.includes("立方体贴图"))
    assert.ok(multiHtml.includes("px"))
    assert.equal(multiHtml.includes("积云(低空云层)"), false)

    // 4 right panels: 样式 / 交互 / 数据 / 代码
    const sceneForPanel: EditableScene = {
      ...doc,
      view: "scene",
      camera: { position: [11, 8.5, 13], target: [0, 0.7, 0] },
      cuboids: [],
    }
    const renderTab = (activeTab: "style" | "interaction" | "data" | "code") =>
      renderToStaticMarkup(
        React.createElement(
          TooltipProvider,
          null,
          React.createElement(InspectorPanel, {
            boardId: "board-sky-1::whale-1",
            boardName: "3D空场景",
            scene: sceneForPanel,
            settings: DEFAULT_BOARD_SETTINGS,
            selectedLayer: null,
            activeTab,
            onTabChange: noop,
            stateMode: "default",
            onStateModeChange: noop,
            grid: false,
            onGridChange: noop,
            rulers: false,
            onRulersChange: noop,
            onSelectBoard: noop,
            onUpdateSettings: noop,
            onBackgroundChange: noop,
            onUpdateLayer: noop,
            isTwinEditMode: true,
            selectedTwinTarget: { kind: "sky" },
            onSelectTwinTarget: noop,
            onUpdateTwinScene: noop,
          }),
        ),
      )

    const interactHtml = renderTab("interaction")
    assert.ok(interactHtml.includes("交互设置"))
    assert.ok(interactHtml.includes("添加交互"))
    assert.deepEqual(
      getTwin3dTriggerOptions(null, undefined, { kind: "sky" }).map((t) => t.label),
      ["点击", "鼠标移入时", "鼠标移出时", "接收到二次开发中的事件"],
    )

    const dataHtml = renderTab("data")
    assert.ok(dataHtml.includes("数据联动"))
    assert.ok(dataHtml.includes("数据筛选"))

    const codeHtml = renderTab("code")
    assert.ok(codeHtml.includes("二次开发"))
    assert.ok(codeHtml.includes("4.7.14"))
    assert.ok(codeHtml.includes('[&quot;board-sky-1&quot;,&quot;whale-1&quot;,&quot;sky&quot;]'))

    // Left layer tree renders 天空 cleanly under 场景
    const treeHtml = renderToStaticMarkup(
      React.createElement(
        TooltipProvider,
        null,
        React.createElement(LayerList, {
          layers: [],
          board: false,
          isTwinEditMode: true,
          twinScene: doc,
          selectedTwinTarget: { kind: "sky" },
          onSelect: noop,
          onSelectTwinTarget: noop,
          onUpdate: noop,
          onDuplicate: noop,
          onRemove: noop,
          onMove: noop,
        }),
      ),
    )
    assert.ok(treeHtml.includes("天空"))
    assert.ok(treeHtml.includes("场景"))
  })

  it("round-trips edge-case sky values through Pure FlatBuffers DTCD without clamping loss and tracks densityMapUrl persistence", () => {
    let doc = makeSkyDoc()
    doc = applyP02OptionPatch(doc, "sky-type", "static")
    doc = applyP02OptionPatch(doc, "sky-color", "#224466")
    doc = applyP02OptionPatch(doc, "sky-alpha", 0.75)
    doc = applyP02OptionPatch(doc, "sky-texture", "/kits/assets/test-sky.hdr")
    doc = applyP02OptionPatch(doc, "sky-texture-intensity", 0.8)
    doc = applyP02OptionPatch(doc, "lensflare-intensity", 0.65)
    doc = applyP02OptionPatch(doc, "sun-intensity", 10000)
    doc = applyP02OptionPatch(doc, "auto-sun-diffuse", false)
    doc = applyP02OptionPatch(doc, "sun-azimuth", -35)
    doc = applyP02OptionPatch(doc, "sun-shadow-refresh-rate", 0)
    doc = applyP02OptionPatch(doc, "sun-shadow-mesh-culling", true)
    doc = applyP02OptionPatch(doc, "light-shaft-bloom-enable", true)
    doc = applyP02OptionPatch(doc, "light-shaft-max-brightness", 18.5)
    doc = applyP02OptionPatch(doc, "contact-shadow-enable", true)
    doc = applyP02OptionPatch(doc, "contact-shadow-darkness", 0.35)
    doc = applyP02OptionPatch(doc, "enviroment-texture", "/kits/assets/custom-ibl.hdr")
    doc = applyP02OptionPatch(doc, "enviroment-texture-rotationY", 135)
    doc = applyP02OptionPatch(doc, "enviroment-diffuse-intensity", 1.7)
    doc = applyP02OptionPatch(doc, "cloud", true)
    doc = applyP02OptionPatch(doc, "cloud-control", "advanced")
    doc = applyP02OptionPatch(doc, "use-density-map", true)
    doc = applyP02OptionPatch(doc, "density-map", "blob:http://127.0.0.1/cloud-density-map")
    doc = applyP02OptionPatch(doc, "cirrus-type", "1")
    doc = applyP02OptionPatch(doc, "cirrus-rain", 1.85)
    doc = applyP02OptionPatch(doc, "fog-density", 0.015)
    doc = applyP02OptionPatch(doc, "fog-start-distance", 80)
    doc = applyP02OptionPatch(doc, "fog-cutoff-distance", 0) // 0 = disabled, must NOT clamp to 80 or 1!
    doc = applyP02OptionPatch(doc, "fog-directional-inscattering-start-distance", 250)
    doc = applyP02OptionPatch(doc, "volumetric-fog-enable", true)
    doc = applyP02OptionPatch(doc, "volumetric-fog-extinction-scale", 4.5)
    doc = applyP02OptionPatch(doc, "multi-scattering-factor", 0.4)
    doc = applyP02OptionPatch(doc, "starry", 0.25)
    doc = applyP02OptionPatch(doc, "lunar-phase", 1.57)
    doc = applyP02OptionPatch(doc, "moon-scale", 3.5)
    doc = applyP02OptionPatch(doc, "birds", true)
    doc = applyP02OptionPatch(doc, "birds-position", [10, 120, -20])
    doc = applyP02OptionPatch(doc, "birds-position-range", [300, 40, 250])
    doc = applyP02OptionPatch(doc, "birds-number", 45)
    doc = applyP02OptionPatch(doc, "allow-pick", true)
    doc = applyP02OptionPatch(doc, "pick-distance", 450)

    // densityMapUrl temporary blob URL must be detected by projectAssets persistence scanner
    assert.equal(
      hasTemporaryProjectAssets({
        id: "proj-sky-asset",
        name: "sky",
        kind: "project",
        folderId: null,
        tags: [],
        templateId: null,
        draftRevision: null,
        publishedHash: null,
        publishedSlug: null,
        createdAt: "",
        updatedAt: "",
        scene: null,
        boards: [
          {
            id: "b1",
            name: "主看板",
            scene: {
              ...doc,
              view: "scene",
              camera: { position: [11, 8.5, 13], target: [0, 0.7, 0] },
              cuboids: [],
            },
          },
        ],
      }),
      true,
    )

    // Replace temporary blob URL with persisted URL before DTCD wire serialization
    doc = applyP02OptionPatch(doc, "density-map", "/api/project-assets/cloud-map.png")

    const { snapshot, binaryAssetUrls, mediaUrls } = serializeCanvasDocument({
      mode: "editor",
      activeBoard: {
        id: "board-sky-rt",
        name: "天空回环测试",
        scene: {
          ...doc,
          view: "scene",
          camera: { position: [11, 8.5, 13], target: [0, 0.7, 0] },
          cuboids: [],
        },
      },
    })
    assert.ok(snapshot.length > 0)
    assert.equal(binaryAssetUrls.has("/kits/assets/test-sky.hdr"), true)
    assert.equal(binaryAssetUrls.has("/kits/assets/custom-ibl.hdr"), true)
    assert.equal(mediaUrls.has("/api/project-assets/cloud-map.png"), true)

    const decoded = decodeCanvasDocumentToBoard(snapshot)
    assert.ok(decoded)
    const sky = decoded.scene.sky!
    assert.equal(sky.type, "static")
    assert.equal(sky.skyColor, "#224466")
    assert.ok(Math.abs((sky.skyAlpha ?? 0) - 0.75) < 1e-4)
    assert.equal(sky.hdriUrl, "/kits/assets/test-sky.hdr")
    assert.ok(Math.abs((sky.lensFlareIntensity ?? 0) - 0.65) < 1e-4)
    assert.equal(sky.sun?.intensity, 10000)
    assert.equal(sky.sun?.atmosphereTint, false)
    assert.equal(sky.sun?.azimuthDeg, -35)
    assert.equal(sky.sun?.refreshInterval, 0)
    assert.equal(sky.sun?.cullOutsideFrustum, true)
    assert.ok(Math.abs((sky.sun?.godRays?.maxBrightness ?? 0) - 18.5) < 1e-3)
    assert.ok(Math.abs((sky.sun?.contactShadows?.intensity ?? 0) - 0.35) < 1e-3)
    assert.equal(sky.ibl?.source, "url")
    assert.equal(sky.ibl?.url, "/kits/assets/custom-ibl.hdr")
    assert.equal(sky.ibl?.rotationDeg, 135)
    assert.ok(Math.abs((sky.ibl?.diffuseIntensity ?? 0) - 1.7) < 1e-3)
    assert.equal(sky.clouds?.enabled, true)
    assert.equal(sky.clouds?.useCloudMap, true)
    assert.equal(sky.clouds?.densityMapUrl, "/api/project-assets/cloud-map.png")
    assert.equal(sky.clouds?.cirrusType, "1")
    assert.ok(Math.abs((sky.clouds?.cirrusDensity ?? 0) - 1.85) < 1e-3)
    assert.equal(sky.fog?.startDistance, 80)
    assert.equal(sky.fog?.endDistance, 0)
    assert.equal(sky.fog?.sunScatterStart, 250)
    assert.ok(Math.abs((sky.fog?.volumetricExtinctionRange ?? 0) - 2250) < 1e-2)
    assert.ok(Math.abs((sky.atmosphere?.multiScattering ?? 0) - 0.4) < 1e-3)
    assert.ok(Math.abs((sky.atmosphere?.rayleighExponent ?? 0) - 8) < 1e-3)
    assert.ok(Math.abs((sky.atmosphere?.rayleighScale ?? 0) - 0.0331) < 1e-4)
    assert.ok(Math.abs((sky.atmosphere?.mieExponent ?? 0) - 1.2) < 1e-3)
    assert.ok(Math.abs((sky.atmosphere?.mieScale ?? 0) - 0.003996) < 1e-5)
    assert.ok(Math.abs((sky.nightSky?.starry ?? 0) - 0.25) < 1e-3)
    assert.ok(Math.abs((sky.nightSky?.lunarPhase ?? 0) - 1.57) < 1e-3)
    assert.ok(Math.abs((sky.nightSky?.moonScale ?? 0) - 3.5) < 1e-3)
    assert.equal(sky.birds?.enabled, true)
    assert.deepEqual(sky.birds?.position, [10, 120, -20])
    assert.deepEqual(sky.birds?.positionRange, [300, 40, 250])
    assert.equal(sky.birds?.count, 45)
    assert.equal(sky.allowPick, true)
    assert.equal(sky.pickDistance, 450)
  })

  it("normalizes legacy saved enum values (preset/default) and prevents kitFileUrl mangling sky IBL into /sky", () => {
    const legacyDoc = makeSkyDoc()
    legacyDoc.sky = {
      ...legacyDoc.sky!,
      sun: {
        ...legacyDoc.sky!.sun,
        cascades: 1,
        shadowResolution: 512,
      },
      clouds: {
        ...legacyDoc.sky!.clouds,
        enabled: true,
        controlMode: "preset",
        cirrusType: "default",
      },
      ibl: {
        source: "sky",
        reflectionIntensity: 1,
      },
    }

    const opts = twinSkyToP02Options(legacyDoc)
    assert.equal(opts["cloud-control"], "simple")
    assert.equal(opts["cirrus-type"], "0")
    assert.equal(opts["sun-shadowGenerator-numCascades"], 2)
    assert.equal(opts["sun-shadowMapSize"], "1024")
    assert.equal(opts["enviroment-texture"], "sky")

    const html = renderToStaticMarkup(
      React.createElement(
        TooltipProvider,
        null,
        React.createElement(TwinNodeInspector, {
          scene: legacyDoc,
          selectedTarget: { kind: "sky" },
          selectedLayer: null,
          onSelectTarget: noop,
          onUpdateScene: noop,
        }),
      ),
    )
    assert.equal(html.includes(">preset<"), false, "legacy controlMode=preset must not render stray pill")
    assert.equal(html.includes(">default<"), false, "legacy cirrusType=default must not render stray pill")
    assert.equal(html.includes(">/sky<"), false, "IBL sky mode must not be mangled into /sky")
    assert.ok(html.includes("云层占比"), "normalized simple mode must expose 云层占比")
  })

  it("preserves sparse 6-face StaticSkyCubeCluster indices in DTCD, restricts density-map accept to 2D images, widens wide-unit slider columns, and provides reset defaults", () => {
    // 1. Sparse 6-face cubemap preserves positional indices across DTCD encode/decode
    let doc = makeSkyDoc()
    doc = applyP02OptionPatch(doc, "sky-type", "static")
    doc = applyP02OptionPatch(doc, "sky-texture-type", "multi")
    doc = applyP02OptionPatch(doc, "sky-textures-cluster", [
      "",
      "/api/project-assets/py-face/image/png",
      "",
      "",
      "",
      "/api/project-assets/nz-face/image/png",
    ])
    const serialized = serializeCanvasDocument({
      mode: "editor",
      activeBoard: {
        id: "board-sky-sparse-cube",
        name: "稀疏六面体测试",
        scene: {
          ...doc,
          view: "scene",
          camera: { position: [11, 8.5, 13], target: [0, 0.7, 0] },
          cuboids: [],
        },
      },
    })
    const decoded = decodeCanvasDocumentToBoard(serialized.snapshot)
    assert.ok(decoded)
    assert.deepEqual(decoded.scene.sky?.skyTexturesCluster, [
      "",
      "/api/project-assets/py-face/image/png",
      "",
      "",
      "",
      "/api/project-assets/nz-face/image/png",
    ])

    // 2. Schema reset defaults exist for sky-texture, density-map, and sun-shadow-rangeMode
    const byKey = new Map(kitPieceOptionDefinitionsFor("sky").map((d) => [d.key, d]))
    assert.equal(byKey.get("sky-texture")?.defaultValue, "")
    assert.equal(byKey.get("density-map")?.defaultValue, "")
    assert.equal(byKey.get("sun-shadow-rangeMode")?.defaultValue, "auto-update")

    // 3. density-map (云图) only accepts 2D images (no .hdr/.dds), and 太阳光 subbox opens by default
    let advCloudDoc = makeSkyDoc()
    advCloudDoc = applyP02OptionPatch(advCloudDoc, "cloud", true)
    advCloudDoc = applyP02OptionPatch(advCloudDoc, "cloud-control", "advanced")
    advCloudDoc = applyP02OptionPatch(advCloudDoc, "use-density-map", true)
    const advHtml = renderToStaticMarkup(
      React.createElement(
        TooltipProvider,
        null,
        React.createElement(TwinNodeInspector, {
          scene: advCloudDoc,
          selectedTarget: { kind: "sky" },
          selectedLayer: null,
          onSelectTarget: noop,
          onUpdateScene: noop,
        }),
      ),
    )
    assert.ok(
      advHtml.includes('accept=".png,.jpg,.jpeg,.webp,image/*"'),
      "density-map file input must accept 2D image formats only",
    )
    assert.ok(advHtml.includes("开启太阳光阴影"), "太阳光 subbox must be expanded by default matching live v4.7.14")

    // 4. Segmented radios allocate proportional flex-auto width for asymmetric labels (默认 / 使用范围盒),
    //    do not hijack the first radio's accessible name via outer label htmlFor="...-0",
    //    and stack vertically when 3 long labels would clip (普通阴影 > 阴影范围)
    assert.ok(
      advHtml.includes('title="使用范围盒"') &&
        advHtml.includes("flex-auto") &&
        advHtml.includes("flex-wrap") &&
        advHtml.includes("min-w-fit"),
      "cascaded shadow rangeMode must use wrapping flex-auto min-w-fit sizing so 使用范围盒 never truncates at 288px or 240px",
    )
    assert.equal(
      advHtml.split('for="twin-p02-sky-cloud-quality-0"').length - 1,
      1,
      "only radio index 0's own <label> should use for='...-0', not the outer OptionRowShell label",
    )
    const stdShadowDoc = applyP02OptionPatch(makeSkyDoc(), "sun-shadowGenerator-type", "ShadowGenerator")
    const stdShadowHtml = renderToStaticMarkup(
      React.createElement(
        TooltipProvider,
        null,
        React.createElement(TwinNodeInspector, {
          scene: stdShadowDoc,
          selectedTarget: { kind: "sky" },
          selectedLayer: null,
          onSelectTarget: noop,
          onUpdateScene: noop,
        }),
      ),
    )
    assert.ok(
      stdShadowHtml.includes('aria-label="阴影范围"') &&
        stdShadowHtml.includes("flex-col") &&
        stdShadowHtml.includes("手动设置半径") &&
        stdShadowHtml.includes("空间自适应") &&
        stdShadowHtml.includes("使用范围盒"),
      "standard shadow 3-choice rangeMode must stack vertically so none of its 3 long Chinese labels truncate",
    )
  })

  it("deduplicates concurrent default probeRuntimeCapabilities() calls so editor mount does not spawn duplicate WebGPU devices", async () => {
    const prevDescriptor = Object.getOwnPropertyDescriptor(globalThis, "navigator")
    let adapterCalls = 0
    let deviceCalls = 0
    let destroyCalls = 0
    Object.defineProperty(globalThis, "navigator", {
      configurable: true,
      value: {
        userAgent: "Mozilla/5.0 Chrome/135.0.0.0 Safari/537.36",
        hardwareConcurrency: 8,
        gpu: {
          requestAdapter: async () => {
            adapterCalls += 1
            await new Promise((r) => setTimeout(r, 15))
            return {
              info: { vendor: "apple", description: "Apple M4" },
              requestDevice: async () => {
                deviceCalls += 1
                return {
                  destroy: () => {
                    destroyCalls += 1
                  },
                }
              },
            }
          },
        },
      },
    })
    try {
      const [r1, r2] = await Promise.all([probeRuntimeCapabilities(), probeRuntimeCapabilities()])
      assert.equal(r1.webgpuAvailable, true)
      assert.equal(r2.webgpuAvailable, true)
      assert.equal(adapterCalls, 1, "concurrent probes must share a single requestAdapter() call")
      assert.equal(deviceCalls, 1, "concurrent probes must share a single requestDevice() call")
      assert.equal(destroyCalls, 1)

      // Subsequent sequential call after completion re-probes cleanly (no stale cache)
      const r3 = await probeRuntimeCapabilities()
      assert.equal(r3.webgpuAvailable, true)
      assert.equal(adapterCalls, 2)
    } finally {
      if (prevDescriptor) {
        Object.defineProperty(globalThis, "navigator", prevDescriptor)
      } else {
        Reflect.deleteProperty(globalThis, "navigator")
      }
    }
  })
})
