import assert from "node:assert/strict"
import fs from "node:fs"
import path from "node:path"
import { describe, it } from "node:test"
import React from "react"
import { renderToStaticMarkup } from "react-dom/server"

import {
  ComponentRail,
  computeCategoryCounts,
  filterComponentPresets,
  handleComponentRailEscapeKeyDown,
  presetMatchesQuery,
} from "@/components/ComponentRail"
import { EditorToolbar } from "@/components/EditorToolbar"
import { EditorViewport } from "@/components/EditorViewport"
import { InspectorPanel } from "@/components/InspectorPanel"
import { LayerList } from "@/components/LayerList"
import {
  applyAltCloneToTwinScene,
  createImportedModelLayerAndNode,
  isImportedGltfModelGroup,
} from "@/components/SceneEditor"
import {
  TwinNodeInspector,
  computeE2AutoExposureWarning,
  countMaterialReferences,
} from "@/components/inspector/TwinNodeInspector"
import { TooltipProvider } from "@/components/ui/tooltip"
import {
  isKitOptionVisible,
  kitPieceOptionDefinitionsFor,
  resolve3dNodeSchemaType,
} from "@/kits/optionSchema"
import {
  resolveLayerTwinScene,
  syncCityBuilderKitToTwinScene,
  syncTwinSceneBackToCityBuilderKit,
} from "@/lib/cityBuilderTwinSync"
import {
  DEFAULT_BOARD_SETTINGS,
  createDefaultTwinScene,
  isWhaleTwinLayer,
  type EditableLayer,
  type EditableScene,
  type TwinSelectedTarget,
} from "@/lib/editorTypes"
import {
  OFFICIAL_3D_SUBCOMPONENT_COUNT,
  TWIN_3D_CATEGORIES,
  TWIN_3D_PRESETS,
} from "@/lib/twin3dCatalog"
import {
  createDefaultTwinCamera,
  createDefaultTwinSceneSettings,
  createDefaultTwinSkySettings,
  type TwinSceneDocument,
} from "@/lib/twinSceneTypes"

const noop = () => {}
const editorRoot = path.resolve(import.meta.dirname, "../..")
const kitsAssetsDir = path.resolve(editorRoot, "../kits/assets")

function makeEmptyBoardScene(cuboids: EditableLayer[] = []): EditableScene {
  return {
    view: "board",
    background: "#11161f",
    cuboids,
  }
}

function makeTwinSceneDoc(
  overrides: Partial<TwinSceneDocument> = {},
): EditableScene & { schemaVersion: number } {
  const base = createDefaultTwinScene("3d-whaletwin")
  const cuboids: EditableLayer[] = (base.cuboids ?? []).map((c, idx) => ({
    ...c,
    id: c.id ?? `cuboid-${idx + 1}`,
    category: "3d" as const,
    twinScene: null,
  }))
  const overrideCuboids: EditableLayer[] | undefined = overrides.cuboids?.map((c, idx) => ({
    ...c,
    id: c.id ?? `cuboid-${idx + 1}`,
    category: "3d" as const,
    twinScene: null,
  }))
  return {
    ...base,
    ...overrides,
    schemaVersion: base.schemaVersion ?? 2,
    view: "scene",
    cuboids: overrideCuboids ?? cuboids,
  }
}

describe("M4.2 Deliverable 1: Workbench Shell, Top 3D Menu & city-builder Bridge", () => {
  it("detects both 3d-whaletwin* and widget.3d.city-builder (kit-3d) layers via isWhaleTwinLayer", () => {
    const whale: EditableLayer = {
      id: "w-1",
      name: "鲸孪生场景",
      category: "3d",
      presetId: "3d-whaletwin",
      center: [0, 0, 0],
      size: [19.2, 1, 10.8],
      color: [0, 0.54, 1],
    }
    const cityBuilder: EditableLayer = {
      id: "cb-1",
      name: "CityBuilder",
      category: "3d",
      presetId: "kit-3d",
      center: [0, 0, 0],
      size: [19.2, 1, 10.8],
      color: [0, 0.54, 1],
      kit: {
        templateId: "china-red-084",
        familyId: "free",
        widgetType: "widget.3d.city-builder",
        sourceUid: "scene-root",
        label: "CityBuilder",
        source: {
          uid: "scene-root",
          type: "widget.3d.city-builder",
          options: {},
          pieces: [],
        },
      },
    }
    const chart2d: EditableLayer = {
      id: "c-1",
      name: "柱状图",
      category: "chart",
      presetId: "chart-bar",
      center: [0, 0, 0],
      size: [3.6, 1, 2.2],
      color: [0, 0.54, 1],
    }
    assert.equal(isWhaleTwinLayer(whale), true)
    assert.equal(isWhaleTwinLayer(cityBuilder), true)
    assert.equal(isWhaleTwinLayer(chart2d), false)
    assert.equal(isWhaleTwinLayer(null), false)
  })

  it("hydrates city-builder kit pieces via resolveLayerTwinScene and reverse-syncs on exit", () => {
    const cityLayer: EditableLayer = {
      id: "cb-sync",
      name: "城市沙盘",
      category: "3d",
      presetId: "kit-3d",
      center: [0, 0, 0],
      size: [19.2, 1, 10.8],
      color: [0, 0.54, 1],
      kit: {
        templateId: "china-red-084",
        familyId: "free",
        widgetType: "widget.3d.city-builder",
        sourceUid: "scene-root",
        label: "城市沙盘",
        source: {
          uid: "scene-root",
          type: "widget.3d.city-builder",
          options: {},
          pieces: [
            {
              uid: "scene-root",
              name: "场景",
              type: "scene",
              options: {
                "viewport-shading": "rendered",
                daytime: 10,
              },
              pieces: [
                {
                  uid: "sky-root",
                  name: "天空",
                  type: "sky",
                  options: {
                    "sun-intensity": 5000,
                  },
                },
                {
                  uid: "cam-main",
                  name: "主相机",
                  type: "arc-rotate-camera",
                  options: {},
                },
              ],
            },
          ],
        },
      },
    }

    const hydrated = resolveLayerTwinScene(cityLayer)
    assert.equal(hydrated.view, "scene")
    assert.equal(hydrated.sceneSettings?.dayNight?.hour, 10)
    assert.equal(hydrated.sky?.sun?.intensity, 5000)
    assert.ok((hydrated.cameras?.length ?? 0) >= 1)

    const editedTwin: TwinSceneDocument = {
      ...hydrated,
      sceneSettings: {
        ...(hydrated.sceneSettings ?? createDefaultTwinSceneSettings()),
        viewportShading: "wireframe",
        dayNight: { mode: "custom", hour: 21, cycleMinutes: 60, timezone: 8 },
      },
      sky: {
        ...(hydrated.sky ?? createDefaultTwinSkySettings()),
        sun: {
          ...(hydrated.sky?.sun ?? createDefaultTwinSkySettings().sun),
          intensity: 10000,
          affectSky: true,
        },
      },
    }

    const syncedKit = syncTwinSceneBackToCityBuilderKit(cityLayer, editedTwin)
    const scenePiece = syncedKit?.source?.pieces?.[0]
    assert.equal(scenePiece?.options?.["viewport-shading"], "wireframe")
    assert.equal(scenePiece?.options?.daytime, 21)
    const skyPiece = scenePiece?.pieces?.find((p) => p.type === "sky")
    assert.equal(skyPiece?.options?.["sun-intensity"], 10000)

    const forwardSynced = syncCityBuilderKitToTwinScene({ ...cityLayer, kit: syncedKit })
    assert.equal(forwardSynced?.sceneSettings?.dayNight?.hour, 21)
    assert.equal(forwardSynced?.sky?.sun?.intensity, 10000)
  })

  it("wires selectedIsWhaleTwin gating in EditorToolbar and popup double-click isolation in EditorViewport", () => {
    const toolbarSource = fs.readFileSync(
      path.join(editorRoot, "src/components/EditorToolbar.tsx"),
      "utf8",
    )
    assert.ok(toolbarSource.includes("disabled={busy || isTwinEditMode || !selectedIsWhaleTwin}"))

    const viewportSource = fs.readFileSync(
      path.join(editorRoot, "src/components/EditorViewport.tsx"),
      "utf8",
    )
    assert.ok(viewportSource.includes('data-testid="viewport-3d-popup"'))
    assert.ok(viewportSource.includes("onDoubleClick={(e) => e.stopPropagation()}"))
  })
})

describe("M4.2 Deliverable 2: Left Layer Tree (场景/材质/辅助), Root Delete Guard & Pruning", () => {
  it("renders @shadcn/tabs with role=tab & aria-selected, non-deletable 场景/天空, 鸟瞰相机, and deduplicated nodes", () => {
    const shadowedCuboid: EditableLayer = {
      id: "layer-gltf-1",
      name: "园区大楼",
      category: "3d",
      presetId: "3d-equipment",
      center: [0, 1, 0],
      size: [2, 2, 2],
      color: [0.3, 0.6, 0.9],
      nodeKind: "gltfModel",
      nodeExt: { gltfUrl: "/kits/assets/demo.glb" },
    }
    const standaloneCuboid: EditableLayer = {
      id: "layer-box-1",
      name: "体块A",
      category: "3d",
      presetId: "3d-building",
      center: [3, 1, 0],
      size: [1, 2, 1],
      color: [0.4, 0.5, 0.8],
    }
    const twinScene = makeTwinSceneDoc({
      cuboids: [shadowedCuboid, standaloneCuboid],
      cameras: [createDefaultTwinCamera()],
      nodes: [
        {
          id: "grp-1",
          name: "建筑分组",
          kind: "transformGroup",
          visible: true,
          position: [0, 0, 0],
        },
        {
          id: "node-layer-gltf-1",
          name: "园区大楼",
          kind: "gltfModel",
          parentId: "grp-1",
          visible: true,
          position: [0, 1, 0],
          props: { sourceLayerId: "layer-gltf-1", gltfUrl: "/kits/assets/demo.glb" },
        },
      ],
    })

    const html = renderToStaticMarkup(
      React.createElement(LayerList, {
        layers: twinScene.cuboids,
        board: false,
        isTwinEditMode: true,
        twinName: "测试孪生",
        twinScene,
        selectedTwinTarget: { kind: "scene" },
        onSelect: noop,
        onUpdate: noop,
        onDuplicate: noop,
        onRemove: noop,
        onMove: noop,
      }),
    )

    assert.ok(html.includes('role="tablist"'))
    assert.ok(html.includes('role="tab"'))
    assert.ok(html.includes('aria-selected="true"'))
    assert.ok(html.includes(">场景<"))
    assert.ok(html.includes(">材质<"))
    assert.ok(html.includes(">辅助<"))
    assert.ok(html.includes('role="tree"'))
    assert.ok(html.includes(">天空<"))
    assert.ok(html.includes(">鸟瞰相机<"))
    assert.ok(html.includes(">建筑分组<"))
    assert.ok(html.includes(">体块A<"))
    // Shadowed cuboid must NOT appear twice alongside node-layer-gltf-1
    assert.equal(html.split(">园区大楼<").length - 1, 1)
    // Scene and Sky must never have delete buttons
    assert.equal(html.includes('aria-label="删除 场景"'), false)
    assert.equal(html.includes('aria-label="删除 天空"'), false)
  })

  it("wires material tab 清理未使用材质 & delete guard in SceneEditor/LayerList", () => {
    const layerListSource = fs.readFileSync(
      path.join(editorRoot, "src/components/LayerList.tsx"),
      "utf8",
    )
    assert.ok(layerListSource.includes("新建材质"))
    assert.ok(layerListSource.includes("清理未使用材质"))
    assert.ok(layerListSource.includes("地面网格"))
    assert.ok(layerListSource.includes("小坐标轴"))
    assert.ok(layerListSource.includes("指北针"))

    const sceneEditorSource = fs.readFileSync(
      path.join(editorRoot, "src/components/SceneEditor.tsx"),
      "utf8",
    )
    assert.ok(
      sceneEditorSource.includes(
        'selectedTwinTarget?.kind === "scene" || selectedTwinTarget?.kind === "sky"',
      ),
    )
  })

  const assertNoColorfulLayerClasses = (html: string, treeLabel: string) => {
    for (const forbidden of [
      "text-amber-",
      "text-sky-",
      "text-emerald-",
      /\btext-primary(?!-foreground)\b/,
    ]) {
      const matched =
        typeof forbidden === "string"
          ? html.includes(forbidden)
          : forbidden.test(html)
      assert.equal(matched, false, `${treeLabel} must not contain colorful icon class ${String(forbidden)}`)
    }
  }

  it("renders monochrome outline layer icons in 3D edit mode (white on selection, muted-foreground unselected)", () => {
    const twinScene = makeTwinSceneDoc({
      cuboids: [],
      cameras: [createDefaultTwinCamera()],
      materials: [
        {
          id: "mat-plane",
          name: "平面材质",
          kind: "pbr",
          pbr: { albedoColor: "#94a3b8", roughness: 0.5, metallic: 0.1 },
        },
      ],
      nodes: [
        {
          id: "grp-shapes",
          name: "形状",
          kind: "transformGroup",
          visible: true,
          position: [0, 0, 0],
        },
        {
          id: "node-plane",
          name: "平面",
          kind: "primitive",
          parentId: "grp-shapes",
          materialId: "mat-plane",
          visible: true,
          position: [0, 0, 0],
        },
        {
          id: "patrol-cam-main",
          name: "巡视动画",
          kind: "pathAnimation",
          visible: true,
          position: [0, 0, 0],
          props: { cameraId: "cam-main" },
        },
        {
          id: "node-gltf",
          name: "园区大楼",
          kind: "gltfModel",
          visible: true,
          position: [0, 1, 0],
          props: { gltfUrl: "/kits/assets/demo.glb" },
        },
        {
          id: "node-terrain",
          name: "地形",
          kind: "terrain",
          visible: true,
          position: [0, 0, 0],
        },
        {
          id: "node-spot",
          name: "聚光灯",
          kind: "spotLight",
          visible: true,
          position: [0, 6, 0],
        },
      ],
    })

    const renderTree = (
      selectedTwinTarget: Parameters<typeof LayerList>[0]["selectedTwinTarget"],
      twinSubTab: "scene" | "helper" = "scene",
    ) =>
      renderToStaticMarkup(
        React.createElement(LayerList, {
          layers: twinScene.cuboids,
          board: false,
          isTwinEditMode: true,
          twinName: "测试孪生",
          twinScene,
          twinSubTab,
          selectedTwinTarget,
          onSelect: noop,
          onUpdate: noop,
          onDuplicate: noop,
          onRemove: noop,
          onMove: noop,
        }),
      )

    const camSelectedHtml = renderTree({ kind: "camera", id: "cam-main" })
    const treeStart = camSelectedHtml.indexOf('aria-label="3D模型图层"')
    assert.ok(treeStart > 0)
    const treeHtml = camSelectedHtml.slice(treeStart)

    assertNoColorfulLayerClasses(treeHtml, "3D layer tree")

    // Selected camera uses crisp white outline (`text-primary-foreground`), unselected nodes use `text-muted-foreground`
    assert.match(treeHtml, /<svg[^>]*lucide-camera[^>]*text-primary-foreground/)
    assert.match(treeHtml, /<svg[^>]*lucide-cloud-sun[^>]*text-muted-foreground/)
    assert.match(treeHtml, /<svg[^>]*lucide-paintbrush[^>]*text-muted-foreground/)
    assert.match(treeHtml, /<svg[^>]*lucide-box[^>]*text-muted-foreground/)

    // Selecting sky or model-role node switches its icon to `text-primary-foreground`
    const skySelectedHtml = renderTree({ kind: "sky" })
    assert.match(skySelectedHtml, /<svg[^>]*lucide-cloud-sun[^>]*text-primary-foreground/)
    const gltfSelectedHtml = renderTree({ kind: "node", id: "node-gltf" })
    assert.match(gltfSelectedHtml, /<svg[^>]*lucide-box[^>]*text-primary-foreground/)

    // Helper tab icons also use monochrome outline style
    const helperHtml = renderTree({ kind: "node", id: "node-spot" }, "helper")
    const helperBodyStart = helperHtml.indexOf("辅助工具")
    assert.ok(helperBodyStart > 0)
    const helperBodyHtml = helperHtml.slice(helperBodyStart)
    assert.equal(helperBodyHtml.includes("text-amber-"), false)
    assert.match(helperBodyHtml, /<svg[^>]*lucide-lightbulb[^>]*text-primary-foreground/)
    assert.match(helperBodyHtml, /<svg[^>]*lucide-camera[^>]*text-muted-foreground/)

    const helperUnselectedHtml = renderTree({ kind: "scene" }, "helper")
    const helperUnselectedBody = helperUnselectedHtml.slice(
      helperUnselectedHtml.indexOf("辅助工具"),
    )
    assert.match(helperUnselectedBody, /<svg[^>]*lucide-lightbulb[^>]*text-muted-foreground/)
  })

  it("renders monochrome outline layer icons in board LayerList (no amber whale-twin or blue folder icons)", () => {
    const boardLayers = [
      {
        id: "whale-1",
        name: "鲸孪生 · 3D空场景",
        category: "3d" as const,
        presetId: "3d-whaletwin",
        center: [0, 0, 0] as [number, number, number],
        size: [1920, 0.2, 1080] as [number, number, number],
        color: [0.16, 0.48, 0.88] as [number, number, number],
      },
      {
        id: "ctrl-1",
        name: "分组面板",
        category: "control" as const,
        groupId: "grp-1",
        groupName: "分组1",
        center: [0, 0, 0] as [number, number, number],
        size: [200, 1, 100] as [number, number, number],
        color: [0.5, 0.5, 0.5] as [number, number, number],
      },
    ]

    const renderBoardTree = (selectedId: string) => {
      const html = renderToStaticMarkup(
        React.createElement(LayerList, {
          layers: boardLayers,
          selectedId,
          board: true,
          boardName: "主看板",
          isTwinEditMode: false,
          onEnterTwin3D: noop,
          onSelect: noop,
          onUpdate: noop,
          onDuplicate: noop,
          onRemove: noop,
          onMove: noop,
        }),
      )
      const treeStart = html.indexOf('aria-label="看板图层"')
      assert.ok(treeStart > 0)
      return html.slice(treeStart)
    }

    const ctrlSelectedHtml = renderBoardTree("ctrl-1")
    assertNoColorfulLayerClasses(ctrlSelectedHtml, "board layer tree")
    assert.match(ctrlSelectedHtml, /<svg[^>]*lucide-box[^>]*text-muted-foreground/)
    assert.match(ctrlSelectedHtml, /<svg[^>]*lucide-folder-open[^>]*text-foreground/)
    assert.match(ctrlSelectedHtml, /<svg[^>]*lucide-sliders-vertical[^>]*text-primary-foreground/)

    const whaleSelectedHtml = renderBoardTree("whale-1")
    assert.match(whaleSelectedHtml, /<svg[^>]*lucide-box[^>]*text-primary-foreground/)
    assert.match(whaleSelectedHtml, /<svg[^>]*lucide-folder-open[^>]*text-muted-foreground/)
    assert.match(whaleSelectedHtml, /<svg[^>]*lucide-sliders-vertical[^>]*text-muted-foreground/)
  })
})

describe("M4.2 Deliverable 3: 7-Category Catalog, ComponentRail & Alt+Drag Clone", () => {
  it("populates all 7 categories + all with 69 material presets and verifies all 58 /kits/assets/* files on disk", () => {
    assert.equal(TWIN_3D_CATEGORIES.length, 8)
    for (const cat of TWIN_3D_CATEGORIES) {
      const items = filterComponentPresets({
        is3DMode: true,
        themeTab: "dark",
        activeCategory: cat.id,
        subCategory: "全部",
        normalizedQuery: "",
      })
      assert.ok(items.length > 0, `Category ${cat.id} (${cat.label}) must not be empty`)
    }

    const materialItems = TWIN_3D_PRESETS.filter((p) => p.twinCategory === "material")
    assert.equal(materialItems.length, 69, `Expected 69 material items (68 synced + 1 AO region), got ${materialItems.length}`)

    const assetUrls = new Set<string>()
    for (const preset of TWIN_3D_PRESETS) {
      if (preset.assetUrl && preset.assetUrl.startsWith("/kits/assets/")) {
        assetUrls.add(preset.assetUrl)
      }
      if (preset.nodeProps) {
        for (const val of Object.values(preset.nodeProps)) {
          if (typeof val === "string" && val.startsWith("/kits/assets/")) {
            assetUrls.add(val)
          }
        }
      }
      const pbr = preset.materialPreset?.pbr as Record<string, unknown> | undefined
      if (pbr && typeof pbr.albedoTextureUrl === "string" && pbr.albedoTextureUrl.startsWith("/kits/assets/")) {
        assetUrls.add(pbr.albedoTextureUrl)
      }
    }
    assert.ok(assetUrls.size >= 24, `expected >= 24 /kits/assets refs, got ${assetUrls.size}`)
    for (const url of assetUrls) {
      const rel = url.replace(/^\/kits\/assets\//, "")
      const fullPath = path.join(kitsAssetsDir, rel)
      assert.ok(fs.existsSync(fullPath), `Missing asset on disk: ${url}`)
    }
  })

  it("matches tags and assetUrl in presetMatchesQuery and preserves button.mold + B9 boundary in ComponentRail", () => {
    const glbPreset = TWIN_3D_PRESETS.find((p) => p.assetUrl?.endsWith(".glb"))
    assert.ok(glbPreset)
    assert.equal(presetMatchesQuery(glbPreset, ".glb"), true)

    const counts = computeCategoryCounts(TWIN_3D_PRESETS, "dark", "", true)
    assert.equal(counts.get("all"), TWIN_3D_PRESETS.length)

    const railSource = fs.readFileSync(
      path.join(editorRoot, "src/components/ComponentRail.tsx"),
      "utf8",
    )
    assert.ok(railSource.includes('className="mold '))
    assert.ok(railSource.includes("asset-library-dta-boundary"))
    assert.equal(railSource.includes("<select"), false)

    const railHtml = renderToStaticMarkup(
      React.createElement(ComponentRail, {
        mode: "3d",
        onAddPreset: noop,
      }),
    )
    assert.ok(railHtml.includes("三维模型分类"))
  })

  it("clones library/primitive models on Alt+drag while blocking imported gltfModel groups (gewaktfaernrm9wb)", () => {
    const imported = createImportedModelLayerAndNode({
      fileName: "factory.glb",
      assetUrl: "/api/project-assets/factory.glb",
      modelId: "imp-1",
      existingCuboids: [],
    })
    assert.equal(imported.modelLayer.nodeExt?.isImportedGroup, true)
    assert.equal(imported.modelNode.props?.isImportedGroup, true)
    assert.equal(isImportedGltfModelGroup(imported.modelLayer, [imported.modelNode]), true)

    const libraryLayer: EditableLayer = {
      id: "lib-1",
      name: "科技风建筑11",
      category: "3d",
      presetId: "3d-model-tech",
      center: [1, 1, 2],
      size: [2, 2, 2],
      color: [0.2, 0.6, 0.9],
      nodeKind: "gltfModel",
      nodeExt: { gltfUrl: "/kits/assets/demo.glb", isLibraryModel: true },
    }
    const libraryNode = {
      id: "node-lib-1",
      name: "科技风建筑11",
      kind: "gltfModel" as const,
      visible: true,
      position: [1, 1, 2] as [number, number, number],
      props: { gltfUrl: "/kits/assets/demo.glb", sourceLayerId: "lib-1", isLibraryModel: true },
    }
    assert.equal(isImportedGltfModelGroup(libraryLayer, [libraryNode]), false)

    const scene = makeTwinSceneDoc({
      cuboids: [imported.modelLayer, libraryLayer],
      nodes: [imported.modelNode, libraryNode],
    })

    // 1. Imported GLTF model group must be blocked and restored to startCenter
    const blocked = applyAltCloneToTwinScene(scene, {
      id: "imp-1",
      startCenter: [0, 0.75, 0],
      startSize: [1.5, 1.5, 1.5],
      targetCenter: [8, 0.75, 8],
      targetSize: [1.5, 1.5, 1.5],
    })
    assert.equal(blocked.blockedReason, "gewaktfaernrm9wb")
    assert.equal(blocked.clonedId, null)
    assert.equal(blocked.nextScene.cuboids.length, 2)
    assert.deepEqual(blocked.nextScene.cuboids[0]?.center, [0, 0.75, 0])

    // 2. Library model must clone cleanly at targetCenter while restoring original to startCenter
    const cloned = applyAltCloneToTwinScene(
      scene,
      {
        id: "lib-1",
        startCenter: [1, 1, 2],
        startSize: [2, 2, 2],
        targetCenter: [6, 1, 5],
        targetSize: [2, 2, 2],
      },
      () => "lib-1-clone",
    )
    assert.equal(cloned.blockedReason, null)
    assert.equal(cloned.clonedId, "lib-1-clone")
    assert.equal(cloned.nextScene.cuboids.length, 3)
    assert.deepEqual(cloned.nextScene.cuboids[1]?.center, [1, 1, 2])
    assert.deepEqual(cloned.nextScene.cuboids[2]?.center, [6, 1, 5])
    assert.equal(cloned.nextScene.nodes?.length, 3)
    assert.equal(cloned.nextScene.nodes?.[2]?.props?.sourceLayerId, "lib-1-clone")
  })
})

describe("M4.2 Deliverable 4: Viewport Shading Switcher & TelemetryFooter 子组件数", () => {
  it("renders 线框/实体/渲染 buttons with aria-pressed in 3D canvas top-right bar and omits them in 2D mode & top menu bar", () => {
    const toolbar3d = renderToStaticMarkup(
      React.createElement(EditorToolbar, {
        name: "测试项目",
        isTwinEditMode: true,
        selectedIsWhaleTwin: false,
        dirty: false,
        invalidName: false,
        pending: null,
        onName: noop,
        onBack: noop,
        onSave: noop,
        onAddBoard: noop,
        onPreview: noop,
        onPublish: noop,
      }),
    )
    assert.equal(toolbar3d.includes("视口着色模式"), false)

    const html3d = renderToStaticMarkup(
      React.createElement(EditorViewport, {
        boardId: "board-1::whaletwin-1",
        boardName: "鲸孪生",
        scene: { ...createDefaultTwinScene(), view: "scene", cuboids: [] },
        settings: DEFAULT_BOARD_SETTINGS,
        zoom: "fit",
        grid: true,
        rulers: true,
        disabled: false,
        onZoomChange: noop,
        onFitPercentChange: noop,
        isTwinEditMode: true,
        viewportShading: "wireframe",
        onViewportShadingChange: noop,
        onSelect: noop,
        onMoveLayer: noop,
        onResizeLayer: noop,
      }),
    )
    assert.ok(html3d.includes('data-render-control="true"'))
    assert.ok(html3d.includes('aria-label="视口着色模式"'))
    assert.ok(html3d.includes('aria-label="线框"'))
    assert.ok(html3d.includes('aria-label="实体"'))
    assert.ok(html3d.includes('aria-label="渲染"'))
    assert.ok(html3d.includes('aria-pressed="true"'))
    assert.equal(html3d.includes('role="radio"'), false)

    const html2d = renderToStaticMarkup(
      React.createElement(EditorViewport, {
        boardId: "board-1",
        boardName: "主看板",
        scene: makeEmptyBoardScene([]),
        settings: DEFAULT_BOARD_SETTINGS,
        zoom: "fit",
        grid: true,
        rulers: true,
        disabled: false,
        onZoomChange: noop,
        onFitPercentChange: noop,
        isTwinEditMode: false,
        viewportShading: "rendered",
        onViewportShadingChange: noop,
        onSelect: noop,
        onMoveLayer: noop,
        onResizeLayer: noop,
      }),
    )
    assert.equal(html2d.includes("视口着色模式"), false)
  })

  it("preserves 组件数: 0 / 0 & 4.7.14 on empty 2D boards and renders 子组件数 in 3D contexts", () => {
    const empty2dHtml = renderToStaticMarkup(
      React.createElement(
        TooltipProvider,
        null,
        React.createElement(InspectorPanel, {
          boardName: "主看板",
          scene: makeEmptyBoardScene([]),
          settings: DEFAULT_BOARD_SETTINGS,
          selectedLayer: null,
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
    assert.ok(empty2dHtml.includes("组件数: 0 / 0"))
    assert.ok(empty2dHtml.includes(">4.7.14<"))
    assert.equal(empty2dHtml.includes("子组件数"), false)

    const twin3dHtml = renderToStaticMarkup(
      React.createElement(
        TooltipProvider,
        null,
        React.createElement(InspectorPanel, {
          boardName: "3D场景",
          scene: makeTwinSceneDoc({ cuboids: [], nodes: [] }),
          settings: DEFAULT_BOARD_SETTINGS,
          selectedLayer: null,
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
    assert.ok(twin3dHtml.includes(`子组件数: ${OFFICIAL_3D_SUBCOMPONENT_COUNT}`))
    assert.ok(twin3dHtml.includes(">4.7.14<"))
  })
})

describe("M4.2 Deliverable 5: Dynamic TwinNodeInspector, P38/P39 Schemas, visibleWhen & E2 Warning", () => {
  it("resolves P38 volumetric-cloud & P39 v2 schemas and evaluates visibleWhen rules", () => {
    const cloudDefs = kitPieceOptionDefinitionsFor("volumetric-cloud")
    assert.ok(cloudDefs.length > 0)
    const tpCameraDefs = kitPieceOptionDefinitionsFor("third-person-camera")
    assert.ok(tpCameraDefs.some((d) => d.key === "preset-avatar"))
    assert.equal(resolve3dNodeSchemaType("volumetricCloud"), "volumetric-cloud")
    assert.equal(resolve3dNodeSchemaType("shallowWater"), "shallow-water")
    assert.equal(resolve3dNodeSchemaType("pointLight"), "point-light")
    assert.equal(resolve3dNodeSchemaType("tiles3d"), "tiles3d")
    assert.equal(resolve3dNodeSchemaType("gisTerrain"), "gis-terrain")
    assert.equal(resolve3dNodeSchemaType("gisVector"), "gis-vector")

    const sceneDefs = kitPieceOptionDefinitionsFor("scene")
    const sceneMap = new Map(sceneDefs.map((d) => [d.key, d]))
    const daytimeDef = sceneMap.get("daytime")!
    const timeScaleDef = sceneMap.get("time-scale")!
    assert.equal(isKitOptionVisible(daytimeDef, { "day-night-switching-mode": "custom" }, sceneMap), true)
    assert.equal(isKitOptionVisible(daytimeDef, { "day-night-switching-mode": "pass" }, sceneMap), false)
    assert.equal(isKitOptionVisible(timeScaleDef, { "day-night-switching-mode": "pass" }, sceneMap), true)

    const bloomWeight = sceneMap.get("bloom-weight")!
    assert.equal(isKitOptionVisible(bloomWeight, { bloom: false }, sceneMap), false)
    assert.equal(isKitOptionVisible(bloomWeight, { bloom: true }, sceneMap), true)
  })

  it("triggers E2 auto-exposure warning iff basicAuto/histogramAuto and sunIntensity < 1000", () => {
    const baseScene = makeTwinSceneDoc()
    assert.equal(computeE2AutoExposureWarning(baseScene), false)

    const darkAutoScene = makeTwinSceneDoc({
      sceneSettings: {
        ...createDefaultTwinSceneSettings(),
        postProcess: {
          ...createDefaultTwinSceneSettings().postProcess,
          exposure: { mode: "histogramAuto", value: 1, compensation: 0 },
        },
      },
      sky: {
        ...createDefaultTwinSkySettings(),
        sun: { ...createDefaultTwinSkySettings().sun, intensity: 5 },
      },
    })
    assert.equal(computeE2AutoExposureWarning(darkAutoScene), true)

    const brightAutoScene = makeTwinSceneDoc({
      ...darkAutoScene,
      sky: {
        ...darkAutoScene.sky!,
        sun: { ...darkAutoScene.sky!.sun, intensity: 10000 },
      },
    })
    assert.equal(computeE2AutoExposureWarning(brightAutoScene), false)

    const e2Html = renderToStaticMarkup(
      React.createElement(
        TooltipProvider,
        null,
        React.createElement(TwinNodeInspector, {
          scene: darkAutoScene,
          selectedTarget: { kind: "sky" },
          selectedLayer: null,
          onSelectTarget: noop,
          onUpdateScene: noop,
        }),
      ),
    )
    assert.ok(e2Html.includes('data-testid="e2-auto-exposure-warning"'))
    assert.ok(e2Html.includes("应用推荐参数 (10000)"))
  })

  it("renders TwinNodeInspector for scene (P01), sky (P02), camera (P07/P08/P39), and node with X/Y/Z inputs", () => {
    const layer: EditableLayer = {
      id: "node-box-1",
      name: "测试体块",
      category: "3d",
      presetId: "3d-building",
      center: [4.5, 1.5, -2],
      size: [2, 3, 2],
      color: [0.3, 0.6, 0.9],
      nodeKind: "primitive",
      nodeExt: { shape: "box" },
    }
    const scene = makeTwinSceneDoc({
      cuboids: [layer],
      cameras: [
        createDefaultTwinCamera(),
        { ...createDefaultTwinCamera(), id: "cam-tp", name: "第三人称", kind: "thirdPerson", presetAvatar: "avatar-1" },
      ],
    })

    const targets: TwinSelectedTarget[] = [
      { kind: "scene" },
      { kind: "sky" },
      { kind: "camera", id: "cam-tp" },
      { kind: "cuboid", id: "node-box-1" },
    ]
    for (const t of targets) {
      const html = renderToStaticMarkup(
        React.createElement(
          TooltipProvider,
          null,
          React.createElement(TwinNodeInspector, {
            scene,
            selectedTarget: t,
            selectedLayer: t?.kind === "cuboid" ? layer : null,
            onSelectTarget: noop,
            onUpdateScene: noop,
            onUpdateLayer: noop,
          }),
        ),
      )
      assert.ok(html.length > 100)
      if (t?.kind === "cuboid") {
        assert.ok(html.includes('aria-label="位置 X"'))
        assert.ok(html.includes('value="4.5"'))
      }
      if (t?.kind === "camera") {
        assert.ok(html.includes("第三人称"))
      }
    }
  })

  it("enforces zero JSON wire/protocol serialization across M4.2 modules", () => {
    const filesToCheck = [
      "src/lib/cityBuilderTwinSync.ts",
      "src/lib/twin3dCatalog.ts",
      "src/components/inspector/TwinNodeInspector.tsx",
      "src/components/EditorToolbar.tsx",
      "src/components/LayerList.tsx",
      "src/components/ComponentRail.tsx",
    ]
    for (const rel of filesToCheck) {
      const content = fs.readFileSync(path.join(editorRoot, rel), "utf8")
      assert.equal(content.includes("JSON.stringify"), false, `${rel} must not use JSON.stringify`)
      assert.equal(content.includes("JSON.parse"), false, `${rel} must not use JSON.parse`)
    }
  })
})

describe("M4.2 Iteration 2 Regression Guards", () => {
  it("deduplicates paired node + cuboid material 引用 counts in TwinNodeInspector (renders 引用 1, not 引用 2)", () => {
    const pairedCuboid: EditableLayer & { materialId?: string } = {
      id: "c-1",
      name: "配对体块",
      category: "3d",
      presetId: "3d-building",
      center: [0, 1, 0],
      size: [2, 2, 2],
      color: [0.3, 0.6, 0.9],
      materialId: "mat-1",
    }
    const pairedByIdCuboid: EditableLayer & { materialId?: string } = {
      id: "c-2",
      name: "同ID体块",
      category: "3d",
      presetId: "3d-building",
      center: [4, 1, 0],
      size: [2, 2, 2],
      color: [0.3, 0.6, 0.9],
      materialId: "mat-1",
    }
    const standaloneCuboid: EditableLayer & { materialId?: string } = {
      id: "c-3",
      name: "独立体块",
      category: "3d",
      presetId: "3d-building",
      center: [8, 1, 0],
      size: [2, 2, 2],
      color: [0.3, 0.6, 0.9],
      materialId: "mat-1",
    }

    // 1. Direct helper parity checks against LayerList deduplication rules
    assert.equal(
      countMaterialReferences(
        [
          {
            id: "node-c-1",
            name: "配对节点",
            kind: "primitive",
            materialId: "mat-1",
            props: { sourceLayerId: "c-1" },
          },
        ],
        [pairedCuboid],
        "mat-1",
      ),
      1,
    )
    assert.equal(
      countMaterialReferences(
        [
          {
            id: "c-2",
            name: "同ID节点",
            kind: "primitive",
            materialId: "mat-1",
          },
        ],
        [pairedByIdCuboid],
        "mat-1",
      ),
      1,
    )
    assert.equal(
      countMaterialReferences(
        [
          {
            id: "n-unpaired",
            name: "独立节点",
            kind: "primitive",
            materialId: "mat-1",
          },
        ],
        [standaloneCuboid],
        "mat-1",
      ),
      2,
    )
    assert.equal(
      countMaterialReferences(
        [
          {
            id: "node-c-1",
            name: "不同材质节点",
            kind: "primitive",
            materialId: "mat-2",
            props: { sourceLayerId: "c-1" },
          },
        ],
        [pairedCuboid],
        "mat-1",
      ),
      1,
    )

    // 2. Rendered TwinNodeInspector badge must display "引用 1" (matching LayerList), NOT "引用 2"
    const scene = makeTwinSceneDoc({
      materials: [{ id: "mat-1", name: "材质 1", kind: "pbr" }],
      cuboids: [pairedCuboid],
      nodes: [
        {
          id: "node-c-1",
          name: "配对节点",
          kind: "primitive",
          visible: true,
          position: [0, 1, 0],
          materialId: "mat-1",
          props: { sourceLayerId: "c-1" },
        },
      ],
    })
    const html = renderToStaticMarkup(
      React.createElement(
        TooltipProvider,
        null,
        React.createElement(TwinNodeInspector, {
          scene,
          selectedTarget: { kind: "material", id: "mat-1" },
          selectedLayer: null,
          onSelectTarget: noop,
          onUpdateScene: noop,
        }),
      ),
    )
    assert.ok(html.includes("引用 1"), "Expected deduplicated badge '引用 1'")
    assert.equal(html.includes("引用 2"), false, "Must not double-count paired node + cuboid as '引用 2'")
  })

  it("registers capture-phase Escape interception with stopImmediatePropagation in ComponentRail when popup is open", () => {
    // 1. Behavioral verification of handleComponentRailEscapeKeyDown
    let preventCount = 0
    let stopPropCount = 0
    let stopImmCount = 0
    let closeCount = 0

    const handledEnter = handleComponentRailEscapeKeyDown(
      {
        key: "Enter",
        preventDefault: () => {
          preventCount += 1
        },
        stopPropagation: () => {
          stopPropCount += 1
        },
        stopImmediatePropagation: () => {
          stopImmCount += 1
        },
      },
      () => {
        closeCount += 1
      },
    )
    assert.equal(handledEnter, false)
    assert.equal(preventCount, 0)
    assert.equal(stopPropCount, 0)
    assert.equal(stopImmCount, 0)
    assert.equal(closeCount, 0)

    // 2. Capture-phase vs bubble-phase dispatch simulation (ComponentRail capture vs SceneEditor bubble)
    let sceneEditorExited3d = false
    const captureListeners: Array<(ev: {
      key: string
      preventDefault: () => void
      stopPropagation: () => void
      stopImmediatePropagation: () => void
    }) => void> = []
    const bubbleListeners: Array<(ev: { key: string }) => void> = []

    captureListeners.push((ev) => {
      handleComponentRailEscapeKeyDown(ev, () => {
        closeCount += 1
      })
    })
    bubbleListeners.push((ev) => {
      if (ev.key === "Escape") {
        sceneEditorExited3d = true
      }
    })

    let propagationStopped = false
    const escapeEvent = {
      key: "Escape",
      preventDefault: () => {
        preventCount += 1
      },
      stopPropagation: () => {
        stopPropCount += 1
        propagationStopped = true
      },
      stopImmediatePropagation: () => {
        stopImmCount += 1
        propagationStopped = true
      },
    }
    for (const listener of captureListeners) {
      listener(escapeEvent)
      if (propagationStopped) break
    }
    if (!propagationStopped) {
      for (const listener of bubbleListeners) {
        listener(escapeEvent)
      }
    }

    assert.equal(preventCount, 1)
    assert.equal(stopPropCount, 1)
    assert.equal(stopImmCount, 1)
    assert.equal(closeCount, 1)
    assert.equal(sceneEditorExited3d, false, "Escape with ComponentRail popup open must not exit 3D edit mode")

    // 3. Verify ComponentRail.tsx mounts/cleans up the capture-phase keydown listener only when activeCategory !== null
    const railSource = fs.readFileSync(
      path.join(editorRoot, "src/components/ComponentRail.tsx"),
      "utf8",
    )
    assert.match(
      railSource,
      /if\s*\(activeCategory\s*===\s*null\)\s*return[\s\S]*handleComponentRailEscapeKeyDown\(event,\s*closePopup\)[\s\S]*window\.addEventListener\("keydown",\s*handleKeyDown,\s*true\)[\s\S]*window\.removeEventListener\("keydown",\s*handleKeyDown,\s*true\)/,
    )
  })

  it("isolates [data-testid='viewport-3d-popup'] onDoubleClick via stopPropagation() to prevent parent container double-click", () => {
    const viewportSource = fs.readFileSync(
      path.join(editorRoot, "src/components/EditorViewport.tsx"),
      "utf8",
    )

    // Verify popup overlay is rendered after <canvas> and carries onDoubleClick={(e) => e.stopPropagation()}
    const canvasEndIdx = viewportSource.indexOf("</canvas>")
    const popupTestIdIdx = viewportSource.indexOf('data-testid="viewport-3d-popup"')
    assert.ok(popupTestIdIdx > 0, "Expected data-testid='viewport-3d-popup' in EditorViewport.tsx")
    assert.ok(
      canvasEndIdx === -1 || popupTestIdIdx > canvasEndIdx,
      "3D popup overlay must be a sibling outside <canvas>, not nested inside it",
    )

    const popupTagStart = viewportSource.lastIndexOf("<div", popupTestIdIdx)
    const popupBlock = viewportSource.slice(popupTagStart, popupTestIdIdx + 350)
    assert.ok(
      popupBlock.includes("onDoubleClick={(e) => e.stopPropagation()}"),
      `Expected popup element to isolate double-click via stopPropagation(), got: ${popupBlock}`,
    )

    // Verify stopPropagation() prevents bubbling from popup child handler to parent container handler
    let parentDoubleClicked = false
    let bubbleStopped = false
    const onParentDoubleClick = () => {
      parentDoubleClicked = true
    }
    const onPopupDoubleClick = (e: { stopPropagation: () => void }) => e.stopPropagation()

    const syntheticDoubleClickEvent = {
      stopPropagation: () => {
        bubbleStopped = true
      },
    }
    onPopupDoubleClick(syntheticDoubleClickEvent)
    if (!bubbleStopped) {
      onParentDoubleClick()
    }

    assert.equal(bubbleStopped, true)
    assert.equal(parentDoubleClicked, false)
  })
})
