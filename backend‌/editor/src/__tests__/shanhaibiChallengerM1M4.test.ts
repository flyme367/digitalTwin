import assert from "node:assert/strict"
import { describe, it } from "node:test"
import React from "react"
import { renderToStaticMarkup } from "react-dom/server"

import {
  computeCategoryCounts,
  filterComponentPresets,
  SUITE_KIT_CATALOG,
  SUITE_KIT_FAMILIES,
  WASTEWATER_TOPOLOGY_KITS,
} from "@/components/ComponentRail"
import { getTwin3dTriggerOptions, TRIGGER_LABEL_MAP } from "@/components/InspectorPanel"
import { Map3dNodeInspector } from "@/components/inspector/Map3dNodeInspector"
import { WhaleMap2dInspectorSection } from "@/components/inspector/WhaleMap2dInspectorSection"
import { TooltipProvider } from "@/components/ui/tooltip"
import {
  COMPONENT_PRESETS,
  COMPONENT_SUBCATEGORIES,
  createDefaultTwinScene,
  DEFAULT_BOARD_SETTINGS,
  type EditableLayer,
  type EditableScene,
} from "@/lib/editorTypes"
import { TWIN_3D_PRESETS } from "@/lib/twin3dCatalog"
import { getTwin3DSecondaryCategories } from "@/lib/twin3dCatalog"
import { isMap3dRootNode } from "@/lib/twinMap3dAuthoring"
import {
  extractTwin3dLivePatches,
  serializeCanvasDocument,
  TwinCanvasHost,
  type TwinDocumentInput,
} from "@/lib/twinRenderer"
import {
  createDefaultTwinCamera,
  createDefaultTwinSceneSettings,
  type TwinMaterialDef,
  type TwinSceneDocument,
  type TwinSceneNode,
} from "@/lib/twinSceneTypes"
import {
  createDefaultWhaleMap2dConfig,
  readWhaleMap2dConfig,
  writeWhaleMap2dConfigPatch,
} from "@/lib/whaleMap2dRuntime"

const noop = () => {}

function makeBoxNode(id: string, overrides: Partial<TwinSceneNode> = {}): TwinSceneNode {
  return {
    id,
    name: id,
    kind: "primitive",
    visible: true,
    position: [1, 2, 3],
    rotationDeg: [0, 45, 0],
    scale: [1, 1, 1],
    opacity: 1,
    materialId: "mat-1",
    props: { shape: "box", width: 1, height: 1, depth: 1 },
    ...overrides,
  }
}

function makeMaterial(id = "mat-1"): TwinMaterialDef {
  return {
    id,
    name: id,
    kind: "pbr",
    pbr: {
      albedoColor: "#ffffff",
      roughness: 0.5,
      metallic: 0.1,
      alpha: 1,
    },
  }
}

function make3dDoc(nodes: TwinSceneNode[], materials: TwinMaterialDef[] = [makeMaterial()]): TwinDocumentInput {
  const cam = createDefaultTwinCamera({ position: [12, 8, 12], target: [0, 0, 0] })
  const scene: EditableScene = {
    view: "scene",
    schemaVersion: 2,
    background: "#0b1120",
    camera: { position: [12, 8, 12], target: [0, 0, 0] },
    cameras: [cam],
    sceneSettings: createDefaultTwinSceneSettings(),
    materials,
    cuboids: [],
    nodes,
  }
  return {
    mode: "preview",
    activeBoard: {
      id: "board-1",
      name: "主看板",
      scene,
      settings: { ...DEFAULT_BOARD_SETTINGS },
    },
    selectedIds: [],
    showGrid: true,
    showRulers: false,
    theme: "dark",
  }
}

function makeOverlayBoard(id: string, cuboids: EditableLayer[]) {
  return {
    id,
    name: id,
    scene: {
      view: "board" as const,
      background: null,
      cuboids,
    },
    settings: { ...DEFAULT_BOARD_SETTINGS },
  }
}

function makeTextLayer(id: string): EditableLayer {
  return {
    id,
    name: id,
    category: "text",
    presetId: "text-title",
    center: [0, 0, 0],
    size: [200, 40, 1],
    color: [1, 1, 1],
  }
}

function makeChartLayer(id: string): EditableLayer {
  return {
    id,
    name: id,
    category: "chart",
    presetId: "chart-bar",
    center: [0, 0, 0],
    size: [360, 220, 1],
    color: [0, 0.5, 1],
    chart: {
      kind: "bar",
      data: { rows: [{ x: "A", y: 10 }] },
    },
  } as unknown as EditableLayer
}

function makeKitLayer(id: string): EditableLayer {
  return {
    id,
    name: id,
    category: "suite",
    presetId: "free-000",
    center: [0, 0, 0],
    size: [320, 200, 1],
    color: [0.2, 0.6, 0.9],
    kit: {
      widgetType: "widget.basic.card-v2",
    },
  } as unknown as EditableLayer
}

function makeMockEl(): Record<string, unknown> {
  return {
    id: "challenger-canvas",
    dataset: {},
    style: {},
    setAttribute() {},
    removeAttribute() {},
    getAttribute() {
      return null
    },
    appendChild() {},
    append() {},
    after() {},
    replaceChildren() {},
    remove() {},
    addEventListener() {},
    removeEventListener() {},
    getBoundingClientRect() {
      return { left: 0, top: 0, width: 800, height: 600, right: 800, bottom: 600 }
    },
  }
}

function withDomStub(fn: () => void) {
  const g = globalThis as { document?: unknown }
  const prevDocument = g.document
  g.document = {
    createElement: () => makeMockEl(),
    addEventListener() {},
    removeEventListener() {},
    pointerLockElement: null,
  }
  try {
    fn()
  } finally {
    if (prevDocument === undefined) delete g.document
    else g.document = prevDocument
  }
}

describe("Challenger M1 & M4 Boundary Probes", () => {
  it("R2 catalog boundaries: 拓扑 7 subcategories & 41 污水厂 vs 套件 872, 地图 16 + legacy aliases, no 3d-road-strip, 场景 5 triggers", () => {
    assert.deepEqual(COMPONENT_SUBCATEGORIES.topology, [
      "产品研发",
      "入职培训",
      "网络安全",
      "污水厂",
      "钢铁制造",
      "散热器",
      "生产流程图",
    ])
    assert.equal(WASTEWATER_TOPOLOGY_KITS.length, 41)
    assert.equal(SUITE_KIT_CATALOG.length, 872)
    assert.equal(SUITE_KIT_FAMILIES.length, 13)
    assert.equal(
      SUITE_KIT_CATALOG.some((e) => e.familyId === "wastewater"),
      false,
    )

    // 地图: 16 dark items (6 轮廓 + 7 瓦片 + 3 三维), 3 light items
    const mapDark = filterComponentPresets({
      is3DMode: false,
      themeTab: "dark",
      activeCategory: "map",
      subCategory: "全部",
      normalizedQuery: "",
    })
    assert.equal(mapDark.length, 16)
    assert.equal(computeCategoryCounts(COMPONENT_PRESETS, "dark", "", false).get("map"), 16)
    assert.equal(computeCategoryCounts(COMPONENT_PRESETS, "light", "", false).get("map"), 3)

    // Legacy 2D map preset aliases remain functional through runtime config, inspector SSR, and DTCD wire
    for (const alias of [
      { id: "map-flyline", expectedProtocol: "default", expectedFlylines: 2 },
      { id: "map-heatmap", expectedProtocol: "default", expectedFlylines: 0 },
      { id: "map-gis-custom", expectedProtocol: "url-template", expectedFlylines: 0 },
    ] as const) {
      const cfg = createDefaultWhaleMap2dConfig(alias.id)
      assert.equal(cfg.imageryProtocol, alias.expectedProtocol)
      assert.equal(cfg.flylines.length, alias.expectedFlylines)
      const layer: EditableLayer = {
        id: `legacy-${alias.id}`,
        name: alias.id,
        category: "map",
        presetId: alias.id,
        center: [0, 0, 0],
        size: [640, 420, 1],
        color: [0.15, 0.5, 0.85],
        widgetConfig: writeWhaleMap2dConfigPatch(undefined, cfg),
      }
      const roundTripped = readWhaleMap2dConfig(layer)
      assert.equal(roundTripped.imageryProtocol, alias.expectedProtocol)
      assert.equal(roundTripped.flylines.length, alias.expectedFlylines)

      const html = renderToStaticMarkup(
        React.createElement(WhaleMap2dInspectorSection, {
          layer,
          boardLayers: [layer],
          onUpdateWidgetConfig: noop,
        }),
      )
      assert.ok(html.includes('data-testid="whalemap-2d-inspector"'))

      const wire = serializeCanvasDocument({
        mode: "preview",
        activeBoard: {
          id: "b-map",
          name: "Map",
          scene: { view: "board", background: "#000000", cuboids: [layer] },
          settings: { ...DEFAULT_BOARD_SETTINGS },
        },
      })
      assert.ok(wire.snapshot.byteLength > 100)
    }

    // 3D -> GIS -> 矢量: only 3d-gis-vector + import action, zero 3d-road-strip
    const gisVector = filterComponentPresets({
      is3DMode: true,
      themeTab: "dark",
      activeCategory: "gis",
      subCategory: "矢量",
      normalizedQuery: "",
    })
    assert.deepEqual(
      gisVector.map((p) => p.id),
      ["3d-gis-vector"],
    )
    const vectorSub = getTwin3DSecondaryCategories("gis").find((c) => c.id === "矢量")
    assert.equal(vectorSub?.addAction?.actionKind, "import-gis-vector")
    assert.equal(
      TWIN_3D_PRESETS.some((p) => p.id === "3d-road-strip"),
      false,
    )
    assert.equal(
      COMPONENT_PRESETS.some((p) => p.id === "3d-road-strip"),
      false,
    )

    // 场景 exact 5 triggers (no sceneReady), even when activeTwinNode is non-null
    const sceneTriggers = getTwin3dTriggerOptions(makeBoxNode("stale"), [], { kind: "scene" })
    assert.deepEqual(
      sceneTriggers.map((t) => t.value),
      ["objectClick", "objectHoverEnter", "objectHoverLeave", "light3dMode", "custom-event"],
    )
    assert.equal(TRIGGER_LABEL_MAP.light3dMode, "是否使用轻3D")
    assert.equal(
      sceneTriggers.some((t) => t.value === "sceneReady"),
      false,
    )
  })

  it("R2 Map3dNodeInspector guards NaN/Infinity/-0 numeric props during SSR", () => {
    const mapScene = createDefaultTwinScene("3d-whaletwin-tech-map") as EditableScene
    const mapRoot = (mapScene.nodes ?? []).find((n) => isMap3dRootNode(n))!
    assert.ok(mapRoot, "expected map3d root node")
    const dirtyRoot: TwinSceneNode = {
      ...mapRoot,
      props: {
        ...mapRoot.props,
        showRegionLabels: true,
        regionLabelFontSize: Number.NaN,
        regionLabelOffsetY: Number.POSITIVE_INFINITY,
        regionLabelMaxDistance: -0,
        regionVizBarsEnabled: true,
        regionVizBarMaxHeight: 1e-3,
        hoverLift: Number.NaN,
        selectLift: 0.075,
      },
    }
    const html = renderToStaticMarkup(
      React.createElement(
        TooltipProvider,
        null,
        React.createElement(Map3dNodeInspector, {
          scene: {
            ...mapScene,
            nodes: (mapScene.nodes ?? []).map((n) => (n.id === mapRoot.id ? dirtyRoot : n)),
          } as unknown as TwinSceneDocument,
          node: dirtyRoot,
          onSelectTarget: noop,
          onUpdateScene: noop,
        }),
      ),
    )
    assert.equal(html.includes("NaN"), false)
    assert.equal(html.includes("Infinity"), false)
  })

  it("R3 extractTwin3dLivePatches boundary matrix: PBR vs transform, linkedByLayer Map clones, foreboard/backboard shallow clones, conditionContext with/without 2D chart/kit", () => {
    const n1 = makeBoxNode("n1")
    const mat1 = makeMaterial("mat-1")
    const fgText = makeTextLayer("fg-text")
    const bgText = makeTextLayer("bg-text")

    const base: TwinDocumentInput = {
      ...make3dDoc([n1], [mat1]),
      foreboard: makeOverlayBoard("fg", [fgText]),
      backboard: makeOverlayBoard("bg", [bgText]),
      linkedByLayer: new Map([["l1", [0, 1, 2]]]),
      conditionContext: { conditions: [], sources: { s1: { value: 1 } } },
    }

    // 1. Transform edit + new Map with identical entries + foreboard/backboard shallow clones + conditionContext update without 2D chart/kit => live patch SUCCEEDS
    const liveSuccessDoc: TwinDocumentInput = {
      ...base,
      linkedByLayer: new Map([["l1", [0, 1, 2]]]),
      foreboard: {
        ...base.foreboard!,
        settings: { ...base.foreboard!.settings! },
        scene: { ...base.foreboard!.scene, cuboids: [{ ...fgText }] },
      },
      backboard: {
        ...base.backboard!,
        settings: { ...base.backboard!.settings! },
        scene: { ...base.backboard!.scene, cuboids: [{ ...bgText }] },
      },
      conditionContext: { conditions: [], sources: { s1: { value: 2 } } },
      activeBoard: {
        ...base.activeBoard,
        scene: {
          ...base.activeBoard.scene,
          nodes: [{ ...n1, position: [5, 6, 7], opacity: 0.75 }],
        },
      },
    }
    assert.deepEqual(extractTwin3dLivePatches(base, liveSuccessDoc), [
      {
        slotId: "",
        patches: [{ nodeId: "n1", position: [5, 6, 7], opacity: 0.75 }],
      },
    ])

    // 2. Empty Map vs undefined linkedByLayer & undefined vs null foreboard => live patch SUCCEEDS
    const emptyMapBase: TwinDocumentInput = {
      ...make3dDoc([n1], [mat1]),
      foreboard: undefined,
      linkedByLayer: undefined,
    }
    const emptyMapNext: TwinDocumentInput = {
      ...emptyMapBase,
      foreboard: null,
      linkedByLayer: new Map(),
      activeBoard: {
        ...emptyMapBase.activeBoard,
        scene: { ...emptyMapBase.activeBoard.scene, nodes: [{ ...n1, visible: false }] },
      },
    }
    assert.deepEqual(extractTwin3dLivePatches(emptyMapBase, emptyMapNext), [
      { slotId: "", patches: [{ nodeId: "n1", visible: false }] },
    ])

    // 3. PBR material edit (and shallow-cloned materials array) => falls back (null)
    const pbrEditDoc: TwinDocumentInput = {
      ...base,
      activeBoard: {
        ...base.activeBoard,
        scene: {
          ...base.activeBoard.scene,
          materials: [{ ...mat1, pbr: { ...mat1.pbr!, roughness: 0.9 } }],
          nodes: [{ ...n1, position: [9, 9, 9] }],
        },
      },
    }
    assert.equal(extractTwin3dLivePatches(base, pbrEditDoc), null)
    const matArrayClonedDoc: TwinDocumentInput = {
      ...base,
      activeBoard: {
        ...base.activeBoard,
        scene: {
          ...base.activeBoard.scene,
          materials: [mat1],
        },
      },
    }
    assert.equal(extractTwin3dLivePatches(base, matArrayClonedDoc), null)

    // 4. linkedByLayer new Map with different value OR >64-item array => falls back (null)
    assert.equal(
      extractTwin3dLivePatches(base, { ...base, linkedByLayer: new Map([["l1", [0, 1, 9]]]) }),
      null,
    )
    const bigArr = Array.from({ length: 65 }, (_, i) => i)
    const bigMapA: TwinDocumentInput = { ...base, linkedByLayer: new Map([["l1", bigArr]]) }
    const bigMapB: TwinDocumentInput = {
      ...bigMapA,
      linkedByLayer: new Map([["l1", [...bigArr]]]),
      activeBoard: {
        ...bigMapA.activeBoard,
        scene: { ...bigMapA.activeBoard.scene, nodes: [{ ...n1, position: [2, 2, 2] }] },
      },
    }
    assert.equal(extractTwin3dLivePatches(bigMapA, bigMapB), null)

    // 5. foreboard shallow clone with changed layer prop or fresh nodes: [] => falls back (null)
    assert.equal(
      extractTwin3dLivePatches(base, {
        ...base,
        foreboard: {
          ...base.foreboard!,
          scene: { ...base.foreboard!.scene, cuboids: [{ ...fgText, hidden: true }] },
        },
      }),
      null,
    )
    const withNodesArrA: TwinDocumentInput = {
      ...base,
      foreboard: { ...base.foreboard!, scene: { ...base.foreboard!.scene, nodes: [] } },
    }
    const withNodesArrB: TwinDocumentInput = {
      ...withNodesArrA,
      foreboard: { ...withNodesArrA.foreboard!, scene: { ...withNodesArrA.foreboard!.scene, nodes: [] } },
    }
    assert.equal(extractTwin3dLivePatches(withNodesArrA, withNodesArrB), null)

    // 6. conditionContext update when document HAS a 2D chart or kit layer (activeBoard / foreboard / backboard) => falls back (null)
    const conditionCases: Array<[string, TwinDocumentInput]> = [
      ["foreboard chart", { ...base, foreboard: makeOverlayBoard("fg", [makeChartLayer("c1")]) }],
      ["backboard kit", { ...base, backboard: makeOverlayBoard("bg", [makeKitLayer("k1")]) }],
      [
        "activeBoard chart",
        {
          ...base,
          activeBoard: {
            ...base.activeBoard,
            scene: { ...base.activeBoard.scene, cuboids: [makeChartLayer("c2")] },
          },
        },
      ],
    ]
    for (const [label, withLayer] of conditionCases) {
      assert.equal(
        extractTwin3dLivePatches(withLayer, {
          ...withLayer,
          conditionContext: { conditions: [], sources: { s1: { value: 2 } } },
        }),
        null,
        `Expected conditionContext update with ${label} to fall back`,
      )
      // Identical shallow-cloned conditionContext still allows live patch
      assert.deepEqual(
        extractTwin3dLivePatches(withLayer, {
          ...withLayer,
          conditionContext: { conditions: [], sources: { s1: { value: 1 } } },
          activeBoard: {
            ...withLayer.activeBoard,
            scene: {
              ...withLayer.activeBoard.scene,
              nodes: [{ ...n1, rotationDeg: [15, 30, 0] }],
            },
          },
        }),
        [{ slotId: "", patches: [{ nodeId: "n1", rotationDeg: [15, 30, 0] }] }],
        `Expected identical conditionContext with ${label} to allow live patch`,
      )
    }
  })

  it("R3 TwinCanvasHost routes live patches vs full update_document across PBR edits and conditionContext updates", () => {
    withDomStub(() => {
      const hostProto = TwinCanvasHost.prototype as unknown as {
        init: (...args: unknown[]) => Promise<void>
      }
      const origInit = hostProto.init
      hostProto.init = async () => {}

      const n1 = makeBoxNode("n1")
      const mat1 = makeMaterial("mat-1")
      const doc0: TwinDocumentInput = {
        ...make3dDoc([n1], [mat1]),
        foreboard: makeOverlayBoard("fg", [makeTextLayer("fg-text")]),
        linkedByLayer: new Map([["l1", [1, 2]]]),
        conditionContext: { conditions: [], sources: { s1: { value: 1 } } },
      }
      const host = new TwinCanvasHost(makeMockEl() as unknown as HTMLCanvasElement, doc0, noop)
      hostProto.init = origInit

      let fullUpdates = 0
      let livePatches = 0
      ;(
        host as unknown as {
          instance: {
            update_document: (s: Uint8Array) => void
            patch_3d_nodes: (s: string, ids: string[]) => number
            free: () => void
          }
        }
      ).instance = {
        update_document() {
          fullUpdates += 1
        },
        patch_3d_nodes(_slotId: string, ids: string[]) {
          livePatches += 1
          return ids.length
        },
        free() {},
      }

      try {
        host.update(doc0)
        assert.equal(fullUpdates, 1)
        assert.equal(livePatches, 0)

        // Transform + new Map + shallow foreboard + conditionContext tick (no chart/kit) => live patch
        const doc1: TwinDocumentInput = {
          ...doc0,
          linkedByLayer: new Map([["l1", [1, 2]]]),
          foreboard: { ...doc0.foreboard! },
          conditionContext: { conditions: [], sources: { s1: { value: 2 } } },
          activeBoard: {
            ...doc0.activeBoard,
            scene: { ...doc0.activeBoard.scene, nodes: [{ ...n1, position: [3, 4, 5] }] },
          },
        }
        assert.equal(host.tryPatch3dDocument(doc1), true)
        assert.equal(fullUpdates, 1)
        assert.equal(livePatches, 1)

        // PBR material edit => tryPatch3dDocument returns false, host.update falls back to update_document
        const doc2: TwinDocumentInput = {
          ...doc1,
          activeBoard: {
            ...doc1.activeBoard,
            scene: {
              ...doc1.activeBoard.scene,
              materials: [{ ...mat1, pbr: { ...mat1.pbr!, metallic: 0.9 } }],
            },
          },
        }
        assert.equal(host.tryPatch3dDocument(doc2), false)
        host.update(doc2)
        assert.equal(fullUpdates, 2)
        assert.equal(livePatches, 1)
      } finally {
        hostProto.init = origInit
        host.dispose()
      }
    })
  })
})
