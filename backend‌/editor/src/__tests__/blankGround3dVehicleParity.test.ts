import { describe, it } from "node:test"
import assert from "node:assert/strict"
import fs from "node:fs"
import path from "node:path"
import { createElement } from "react"
import { renderToStaticMarkup } from "react-dom/server"
import { TooltipProvider } from "@/components/ui/tooltip"
import { InspectorPanel } from "@/components/InspectorPanel"
import { serializeSceneData } from "@/components/SceneEditor"
import { extractGlbPbrMaterials, registerGlbPbrMaterialsOnScene } from "@/lib/glbMaterialExtractor"
import { TWIN_3D_PRESETS } from "@/lib/twin3dCatalog"
import { getLoadedModelLibManifest } from "@/lib/twin3dModelLibCatalog"
import {
  createLibraryModelFromPreset,
  resolveModelInspectorRole,
} from "@/lib/twinModelAuthoring"
import { canDeleteTwinNode } from "@/lib/twinFxSceneAuthoring"
import { serializeCanvasDocument } from "@/lib/twinRenderer"
import { decodeTwinNodePayload, encodeTwinNodePayload } from "@/lib/twinSceneWire"
import { createDefaultTwinScene, DEFAULT_BOARD_SETTINGS, type EditableScene } from "@/lib/editorTypes"
import type { TwinSceneNode } from "@/lib/twinSceneTypes"

const EXPECTED_CAR_MATERIALS = [
  "Car_Mercedes_A45-2015_Wheel.001_TextureMerged_2_Material",
  "Car_Mercedes_A45-2015_Wheel.034_TextureMerged_2_Material",
  "材质",
  "车身_TextureMerged_2_Material",
  "车漆",
  "黑色",
  "金属",
  "车牌",
  "车玻璃",
  "中网",
  "刹车卡钳",
] as const

describe("空白地面3D场景 · 俩厢车白 & Plan B 浮动弹窗 1:1 ShanHaiBi Parity", () => {
  it("extracts all 11 PBR materials and 2 wheel animations from real Sculta hatchback-white.glb", () => {
    const glbPath = path.resolve(
      import.meta.dirname,
      "../../../kits/modellib/glb/vehicles/hatchback-white.glb",
    )
    const bytes = new Uint8Array(fs.readFileSync(glbPath))
    const extracted = extractGlbPbrMaterials(bytes)
    assert.ok(extracted, "hatchback-white.glb must parse cleanly")
    assert.deepEqual(
      extracted.materials.map((m) => m.name),
      [...EXPECTED_CAR_MATERIALS],
      "must preserve all 11 exact ShanHaiBi car PBR material names",
    )
    assert.deepEqual(extracted.animationClips, ["前轮滚动动画", "后轮滚动动画"])
    const glass = extracted.materials.find((m) => m.name === "车玻璃")
    assert.equal(glass?.transparencyMode, "alphaBlend")
    assert.ok((glass?.ior ?? 0) > 1.5)
    const caliper = extracted.materials.find((m) => m.name === "刹车卡钳")
    assert.ok((caliper?.emissiveIntensity ?? 0) > 0.5)
  })

  it("loads 俩厢车白 in 模型库 > 交通工具 > 中小型汽车, spawns exact layerTree, auto-registers & deduplicates 11 PBR materials, and enforces ShanHaiBi delete restrictions", () => {
    const manifest = getLoadedModelLibManifest("vehicles")
    assert.ok(manifest, "vehicles manifest must be loaded")
    const preset = TWIN_3D_PRESETS.find((p) => p.id === "3d-modellib-vehicles-hatchback-white")
    assert.ok(preset, "俩厢车白 preset must exist in TWIN_3D_PRESETS")
    assert.equal(preset.name, "俩厢车白")
    assert.equal(preset.subGroup, "模型库")
    assert.equal(preset.subCategory, "交通工具")
    assert.equal(preset.tertiaryTag, "中小型汽车")
    assert.equal(preset.assetUrl, "/kits/modellib/glb/vehicles/hatchback-white.glb")

    let seq = 0
    const baseScene = createDefaultTwinScene("3d-whaletwin") as EditableScene
    const attachToModelsFolder = (list: TwinSceneNode[], node: TwinSceneNode) => {
      const modelsFolder = list.find((n) => n.id === "group-models")
      const attachedNode: TwinSceneNode = { ...node, parentId: modelsFolder?.id ?? "group-models" }
      const next = list.map((n) =>
        n.id === (modelsFolder?.id ?? "group-models")
          ? { ...n, children: [...(n.children ?? []), attachedNode.id] }
          : n,
      )
      return { nodes: [...next, attachedNode], attachedNode }
    }
    const added = createLibraryModelFromPreset({
      scene: baseScene,
      preset,
      center: [0, 0, 0],
      size: preset.defaultSize3D,
      makeId: () => `id-${++seq}`,
      attachToModelsFolder,
    })
    const nodes = added.nextScene.nodes ?? []
    const materials = added.nextScene.materials ?? []

    // 1 ground material + 11 car PBR materials = 12 materials
    for (const matName of EXPECTED_CAR_MATERIALS) {
      assert.ok(
        materials.some((m) => m.name === matName),
        `missing auto-registered car PBR material: ${matName}`,
      )
    }

    const mgr = nodes.find((n) => n.name === "俩厢车白")
    const piece = nodes.find((n) => n.name === "俩厢车白1")
    const frontAnim = nodes.find((n) => n.name === "前轮滚动动画")
    const rearAnim = nodes.find((n) => n.name === "后轮滚动动画")
    const directSpotLights = nodes.filter(
      (n) => n.parentId === piece?.id && n.kind === "spotLight",
    )
    const inlineGroup = nodes.find((n) => n.parentId === piece?.id && n.name === "内联节点")
    const bodyNode = nodes.find((n) => n.parentId === inlineGroup?.id && n.name === "车身")
    const prim0 = nodes.find((n) => n.parentId === bodyNode?.id && n.name === "车身_primitive0")
    const inlineLights = nodes.filter(
      (n) => n.parentId === inlineGroup?.id && (n.name === "右大灯" || n.name === "左大灯"),
    )

    assert.ok(mgr && piece && frontAnim && rearAnim && inlineGroup && bodyNode && prim0)
    assert.equal(directSpotLights.length, 2, "must spawn both 右大灯 & 左大灯 directly under 俩厢车白1")
    assert.equal(inlineLights.length, 2, "must keep inline 右大灯 & 左大灯 under 内联节点")
    assert.equal(resolveModelInspectorRole(piece), "library-piece")
    assert.equal(resolveModelInspectorRole(bodyNode), "library-inline-mesh")
    assert.equal(bodyNode.props?.inlineMeshKind, "inline-library-model")
    assert.equal(resolveModelInspectorRole(prim0), "library-inline-mesh")
    assert.equal(prim0.props?.inlineMeshKind, "inline-library-highperf")

    // Delete restrictions 1:1 with live ShanHaiBi v4.7.14
    assert.equal(canDeleteTwinNode(mgr, null, nodes), true, "俩厢车白 [1] can be deleted")
    assert.equal(canDeleteTwinNode(piece, null, nodes), true, "俩厢车白1 can be deleted")
    for (const sl of directSpotLights) {
      assert.equal(canDeleteTwinNode(sl, null, nodes), true, `direct ${sl.name} can be deleted`)
    }
    assert.equal(canDeleteTwinNode(frontAnim, null, nodes), false, "前轮滚动动画 cannot be deleted")
    assert.equal(canDeleteTwinNode(rearAnim, null, nodes), false, "后轮滚动动画 cannot be deleted")
    assert.equal(canDeleteTwinNode(inlineGroup, null, nodes), false, "内联节点 cannot be deleted")
    assert.equal(canDeleteTwinNode(bodyNode, null, nodes), false, "车身 cannot be deleted")
    assert.equal(canDeleteTwinNode(prim0, null, nodes), false, "车身_primitive0 cannot be deleted")
    for (const il of inlineLights) {
      assert.equal(canDeleteTwinNode(il, null, nodes), false, `inline ${il.name} under 内联节点 cannot be deleted`)
    }

    // Re-running runtime GLB extractor must deduplicate cleanly with zero duplicate materials.
    const glbPath = path.resolve(
      import.meta.dirname,
      "../../../kits/modellib/glb/vehicles/hatchback-white.glb",
    )
    const extracted = extractGlbPbrMaterials(new Uint8Array(fs.readFileSync(glbPath)))!
    const dedup = registerGlbPbrMaterialsOnScene({
      scene: added.nextScene,
      targetNodeId: piece.id,
      modelUrl: "/kits/modellib/glb/vehicles/hatchback-white.glb",
      presetId: preset.id,
      extracted,
      makeId: () => `dedup-${++seq}`,
    })
    assert.equal(dedup.createdCount, 0, "runtime GLB PBR registration must create 0 duplicate materials")
    assert.equal(
      (dedup.nextScene.materials ?? []).length,
      materials.length,
      "runtime GLB PBR registration must not duplicate manifest PBR materials",
    )
  })

  it("renders 4-tab inspector with 车辆信息弹窗 selection, path animation controls, and DTCD builtin popup URI encoding", () => {
    const preset = TWIN_3D_PRESETS.find((p) => p.id === "3d-modellib-vehicles-hatchback-white")!
    let seq = 0
    const baseScene = createDefaultTwinScene("3d-whaletwin") as EditableScene
    const attachToModelsFolder = (list: TwinSceneNode[], node: TwinSceneNode) => {
      const attachedNode: TwinSceneNode = { ...node, parentId: "group-models" }
      const next = list.map((n) =>
        n.id === "group-models"
          ? { ...n, children: [...(n.children ?? []), attachedNode.id] }
          : n,
      )
      return { nodes: [...next, attachedNode], attachedNode }
    }
    const added = createLibraryModelFromPreset({
      scene: baseScene,
      preset,
      center: [0, 0, 0],
      size: preset.defaultSize3D,
      makeId: () => `v-${++seq}`,
      attachToModelsFolder,
    })
    const piece = (added.nextScene.nodes ?? []).find((n) => n.name === "俩厢车白1")!
    const pathNode: TwinSceneNode = {
      id: "node-path-1",
      name: "路径动画1",
      parentId: piece.id,
      kind: "pathAnimation",
      visible: true,
      selectable: false,
      position: [0, 0, 0],
      rotationDeg: [0, 0, 0],
      scale: [1, 1, 1],
      children: [],
      props: {
        kitPieceType: "path-animation-v2",
        targetNodeId: piece.id,
        showTrail: true,
        trailSize: 0.4,
        trailKind: "pipe",
        speed: 4,
        playing: true,
        loopAnim: true,
        closedLoop: true,
        unpassedTextureUrl: "resources/Rectangle 1268.p_1.di",
        passedTextureUrl: "resources/Rectangle 1267 (2).p_1.di",
      },
    }
    const sceneWithCarAndPath: EditableScene = {
      ...added.nextScene,
      nodes: [
        ...(added.nextScene.nodes ?? []).map((n) =>
          n.id === piece.id
            ? {
                ...n,
                children: [...(n.children ?? []), pathNode.id],
                popup: {
                  enabled: true,
                  panelUid: "popup-vehicle-info",
                  mode: "3dFollow" as const,
                  size: [20, 10] as [number, number],
                  offset: [0, 10, 0] as [number, number, number],
                  faceMode: "verticalOnly" as const,
                  showMode: "all" as const,
                  syncHoverClick: false,
                },
                props: {
                  ...n.props,
                  panel: true,
                  "panel-uid": "popup-vehicle-info",
                  "panel-way": "3D",
                  "panel-size-3D": [20, 10],
                  "panel-offset-3D": [0, 10, 0],
                },
              }
            : n,
        ),
        pathNode,
      ],
    }

    const parentBoard = {
      id: "board-main",
      name: "子看板1",
      scene: {
        cuboids: [
          {
            id: "popup-vehicle-info",
            name: "车辆信息弹窗",
            category: "suite",
            presetId: "kit-popup",
          },
        ],
      },
    }

    const renderTab = (
      tab: "style" | "interaction" | "data" | "code",
      targetNodeId: string,
    ) =>
      renderToStaticMarkup(
        createElement(
          TooltipProvider,
          null,
          createElement(InspectorPanel, {
            boardId: "board-main::whaletwin-main",
            boardName: "我的空白地面3D场景",
            boards: [parentBoard],
            scene: sceneWithCarAndPath,
            settings: DEFAULT_BOARD_SETTINGS,
            selectedLayer: null,
            activeTab: tab,
            onTabChange: () => {},
            stateMode: "default",
            onStateModeChange: () => {},
            states: [],
            onStatesChange: () => {},
            grid: false,
            onGridChange: () => {},
            rulers: false,
            onRulersChange: () => {},
            onSelectBoard: () => {},
            onUpdateSettings: () => {},
            onBackgroundChange: () => {},
            onUpdateLayer: () => {},
            onUpdateTwinScene: () => {},
            onSelectTwinTarget: () => {},
            isTwinEditMode: true,
            selectedTwinTarget: { kind: "node", id: targetNodeId },
          }),
        ),
      )

    const carStyleHtml = renderTab("style", piece.id)
    assert.ok(carStyleHtml.includes("选择弹窗"), "car style tab must show 选择弹窗")
    assert.ok(carStyleHtml.includes("三维尺寸"), "car style tab must show 三维尺寸")
    assert.ok(carStyleHtml.includes("三维偏移"), "car style tab must show 三维偏移")
    assert.ok(carStyleHtml.includes("弹窗朝向"), "car style tab must show 弹窗朝向")
    assert.ok(carStyleHtml.includes("路径动画1"), "car style tab must link to 路径动画1")

    const carDataHtml = renderTab("data", piece.id)
    assert.ok(carDataHtml.includes("联动字段绑定") || carDataHtml.includes("数据"), "car data tab must render")

    const carCodeHtml = renderTab("code", piece.id)
    assert.ok(carCodeHtml.includes("elementUID"), "car code tab must show elementUID")
    assert.ok(carCodeHtml.includes("mesh数量"), "car code tab must show mesh数量")

    const pathStyleHtml = renderTab("style", pathNode.id)
    assert.ok(pathStyleHtml.includes("轨迹大小"), "path style tab must show 轨迹大小")
    assert.ok(pathStyleHtml.includes("位置偏移"), "path style tab must show 位置偏移")
    assert.ok(pathStyleHtml.includes("未通过轨迹贴图"), "path style tab must show 未通过轨迹贴图")
    assert.ok(pathStyleHtml.includes("通过轨迹贴图"), "path style tab must show 通过轨迹贴图")
    assert.ok(pathStyleHtml.includes("播放速度"), "path style tab must show 播放速度")

    // Verify 车身 renders as `内联库模型节点` (no 使用顶点颜色) and 车身_primitive0 renders as
    // `内联库高性能模型` (with 使用顶点颜色, NOT `图元节点`).
    const bodyNode = (added.nextScene.nodes ?? []).find((n) => n.name === "车身")!
    const prim0Node = (added.nextScene.nodes ?? []).find((n) => n.name === "车身_primitive0")!
    const bodyStyleHtml = renderTab("style", bodyNode.id)
    assert.ok(bodyStyleHtml.includes("内联库模型节点"), "车身 must render 内联库模型节点")
    assert.equal(bodyStyleHtml.includes("使用顶点颜色"), false, "车身 must NOT render 使用顶点颜色")
    const prim0StyleHtml = renderTab("style", prim0Node.id)
    assert.ok(prim0StyleHtml.includes("内联库高性能模型"), "车身_primitive0 must render 内联库高性能模型")
    assert.ok(prim0StyleHtml.includes("使用顶点颜色"), "车身_primitive0 must render 使用顶点颜色")
    assert.equal(prim0StyleHtml.includes("图元节点"), false, "车身_primitive0 must NOT render 图元节点")
    assert.equal(prim0StyleHtml.includes("碰撞检测"), false, "车身_primitive0 must NOT render 碰撞检测")

    // Verify DTCD wire encoding preserves builtin popup image URIs without HTTP fetch registration.
    const encoded = serializeCanvasDocument({
      mode: "preview",
      activeRole: "board",
      activeBoard: {
        id: "board-main",
        name: "子看板1",
        settings: DEFAULT_BOARD_SETTINGS,
        scene: {
          camera: { position: [0, 0, 10], target: [0, 0, 0] },
          cuboids: [
            {
              id: "popup-vehicle-info",
              name: "车辆信息弹窗",
              category: "suite",
              presetId: "kit-popup",
              center: [0, 0, 0],
              size: [3, 1, 2],
              color: [0.05, 0.2, 0.35],
              hidden: true,
              panelBackgroundImage: "resources/图层 2.p_1699965077628.di",
            } as unknown as EditableScene["cuboids"][number],
          ],
        },
      },
      foreboard: null,
      backboard: null,
      selectedIds: [],
      showGrid: false,
      showRulers: false,
      zoom: "fit",
    })
    assert.equal(
      encoded.mediaUrls.has("resources/图层 2.p_1699965077628.di"),
      false,
      "builtin resources/ popup background URI must not be queued for HTTP fetch",
    )
    assert.ok(encoded.snapshot.byteLength > 64)

    // Verify serializeSceneData preserves parentId, transparent 8-hex panelBackground, and panelBackgroundImage
    // across Save / Preview / Publish (regression guard against opaque black card bug in Preview).
    const serialized = serializeSceneData({
      view: "board",
      cuboids: [
        {
          id: "popup-vehicle-info",
          name: "车辆信息弹窗",
          category: "suite",
          presetId: "kit-popup",
          center: [0, 0, 0],
          size: [3, 1, 2],
          color: [0.08, 0.24, 0.42],
          hidden: true,
          panelBackground: "#00000000",
          panelBackgroundImage: "resources/图层 2.p_1699965077628.di",
          panelBackgroundFillMode: "stretch",
        },
        {
          id: "popup-vehicle-icon",
          name: "设备图标",
          parentId: "popup-vehicle-info",
          groupId: "popup-vehicle-info",
          category: "media",
          presetId: "media-image",
          center: [0, 0, 0],
          size: [1, 1, 1],
          color: [0.8, 0.9, 1.0],
          panelBackgroundImage: "resources/设备.png",
          panelBackgroundFillMode: "stretch",
        },
      ],
    })
    assert.equal(serialized.cuboids?.[0]?.panelBackground, "#00000000")
    assert.equal(
      serialized.cuboids?.[0]?.panelBackgroundImage,
      "resources/图层 2.p_1699965077628.di",
    )
    assert.equal(serialized.cuboids?.[0]?.panelBackgroundFillMode, "stretch")
    assert.equal(serialized.cuboids?.[1]?.parentId, "popup-vehicle-info")
    assert.equal(serialized.cuboids?.[1]?.panelBackgroundImage, "resources/设备.png")

    // Verify pathAnimation closed/transparencyMode/blendMode/offset roundtrip cleanly across DTCD wire.
    const [pType, pPayload] = encodeTwinNodePayload("pathAnimation", {
      targetNodeId: "node-hatchback-1",
      waypoints: [
        [0, 0, 0],
        [10, 0, 0],
        [10, 0, 10],
      ],
      showTrail: true,
      closed: false,
      closedLoop: false,
      "closed-loop": false,
      transparencyMode: "alphaTest",
      blendMode: "add",
      alphaModeName: "add",
      offset: [1.5, 0.25, -2.0],
    })
    const decodedPath = decodeTwinNodePayload(pType, pPayload)
    assert.equal(decodedPath.closed, false, "closed=false must survive wire roundtrip")
    assert.equal(decodedPath.transparencyMode, 1, "camelCase alphaTest must encode as 1")
    assert.equal(decodedPath.alphaModeName, "add", "alphaModeName must encode blend mode")
    assert.deepEqual(decodedPath.offset, [1.5, 0.25, -2.0], "offset vec3 must roundtrip")
  })
})
