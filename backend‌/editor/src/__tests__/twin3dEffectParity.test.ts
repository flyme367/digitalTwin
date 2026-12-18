import assert from "node:assert/strict"
import fs from "node:fs"
import path from "node:path"
import { describe, it } from "node:test"
import React from "react"
import { renderToStaticMarkup } from "react-dom/server"
import { InspectorPanel, getTwin3dTriggerOptions } from "@/components/InspectorPanel"
import { TwinFxViewportToolbar } from "@/components/TwinFxViewportToolbar"
import { EffectNodeInspector } from "@/components/inspector/EffectNodeInspector"
import { TooltipProvider } from "@/components/ui/tooltip"
import {
  DEFAULT_BOARD_SETTINGS,
  type EditableLayer,
  type EditableScene,
  type Twin3DPreset,
  type TwinSelectedTarget,
} from "@/lib/editorTypes"
import { TWIN_3D_PRESETS } from "@/lib/twin3dCatalog"
import {
  buildTwinFxOrSceneCreationResult,
  canDeleteTwinNode,
  capturePathAnimationFrameBaseline,
  computePathAnimationTotalFrames,
  createChildParticleNode,
  createDefaultParticleBody,
  getSceneTargetGizmoModes,
  isAnimationsFolderNode,
  isParticleChildNode,
  isParticleManagerNode,
  isParticlesFolderNode,
  isPhysicsConstraintNode,
  readParticleBodiesFromProps,
  restorePathAuthoringBaseline,
  syncParticleChildrenFromManager,
  syncPathAnimationFramesOnWaypointsChange,
  writeParticleBodiesToProps,
} from "@/lib/twinFxSceneAuthoring"
import {
  PRACTICE_BUILDING_ROOT_ID,
  PRACTICE_LAYER_ANIM_ID,
  injectBuildingFloorAndElevatorTemplate,
} from "@/lib/twinPracticeTemplates"
import { serializeCanvasDocument } from "@/lib/twinRenderer"
import {
  applyTwinDataBindings,
  boardHasTwinBindings,
  resolveSceneWithTwinDataBindings,
  type TwinBindingTweenState,
} from "@/lib/twinDataBinding"
import { applyTwin3dFxActionToBoardScene } from "@/lib/layerInteractions"
import {
  createDefaultTwinCamera,
  createDefaultTwinSceneSettings,
  type TwinSceneDocument,
  type TwinSceneNode,
} from "@/lib/twinSceneTypes"
import { decodeCanvasDocumentToBoard } from "@/lib/twinSceneWire"

const noop = () => {}

const KITS_ROOT = path.resolve(import.meta.dirname, "../../../kits")

function selectedNodeId(target: TwinSelectedTarget | undefined): string {
  assert.ok(target && target.kind === "node", "Expected node selection target")
  return target.id
}

function makeBaseScene(extraNodes: TwinSceneNode[] = []): EditableScene {
  const mainCam = { ...createDefaultTwinCamera(), id: "cam-main", name: "鸟瞰相机" }
  return {
    schemaVersion: 2,
    cuboids: [],
    cameras: [mainCam],
    materials: [],
    nodes: [
      {
        id: "group-models",
        name: "模型层",
        kind: "transformGroup",
        visible: true,
        props: { folderRole: "models", isBuiltinGroup: true },
        children: ["mesh-host", "mesh-other"],
      },
      {
        id: "mesh-host",
        name: "示例建筑",
        kind: "transformGroup",
        parentId: "group-models",
        visible: true,
        position: [0, 0, 0],
        rotationDeg: [0, 0, 0],
        scale: [1, 1, 1],
        children: ["mesh-floor-1", "mesh-floor-2"],
        physics: { enabled: true, dynamic: true, mass: 1 },
        props: { enablePhysics: true, "enable-physics": true, dynamic: true },
      },
      {
        id: "mesh-floor-1",
        name: "一层",
        kind: "primitive",
        parentId: "mesh-host",
        visible: true,
        position: [0, 1, 0],
        props: { shape: "box" },
      },
      {
        id: "mesh-floor-2",
        name: "二层",
        kind: "primitive",
        parentId: "mesh-host",
        visible: true,
        position: [0, 3, 0],
        props: { shape: "box" },
      },
      {
        id: "mesh-other",
        name: "目标刚体",
        kind: "primitive",
        parentId: "group-models",
        visible: true,
        position: [5, 0, 0],
        physics: { enabled: true, dynamic: true, mass: 1 },
        props: { shape: "box", enablePhysics: true, "enable-physics": true, dynamic: true },
      },
      ...extraNodes,
    ],
    sceneSettings: { mainCameraId: mainCam.id },
  }
}

function buildStubLayer(args: { id: string; name: string; center: [number, number, number]; size: [number, number, number] }): EditableLayer {
  return {
    id: args.id,
    name: args.name,
    category: "3d",
    center: args.center,
    size: args.size,
    color: [0.4, 0.6, 0.9],
  }
}

describe("ShanHaiBi v4.7.14 3D编辑 > 动效 (27 components + 2 folders) 1:1 Parity", () => {
  it("catalogs exact 27 动效 presets with valid local thumbnails & textures and zero external PBR material leaks", () => {
    const fxPresets = TWIN_3D_PRESETS.filter((p) => p.twinCategory === "effect")
    assert.equal(fxPresets.length, 27, "Expected exactly 27 动效 presets")

    const anims = fxPresets.filter((p) => p.subCategory === "动画")
    const particles = fxPresets.filter((p) => p.subCategory === "粒子")
    const constraints = fxPresets.filter((p) => p.subCategory === "约束")

    assert.deepEqual(
      anims.map((p) => p.name),
      ["路径动画", "分层动画", "爆炸动画", "轮播动画"],
    )
    assert.equal(particles.length, 18)
    assert.deepEqual(
      constraints.map((p) => p.name),
      ["铰链约束", "球和套接约束", "距离约束", "棱柱约束", "滑动约束"],
    )

    // Verify every thumbnail and texture file exists on disk
    for (const preset of fxPresets) {
      assert.ok(preset.thumbnailUrl?.startsWith("/kits/effects/thumbs/"), `${preset.id} thumb path`)
      const thumbAbs = path.join(KITS_ROOT, preset.thumbnailUrl!.replace(/^\/kits\//, ""))
      assert.equal(fs.existsSync(thumbAbs), true, `Missing thumbnail on disk: ${thumbAbs}`)

      if (preset.subCategory === "粒子") {
        const bodyCount = Number(preset.nodeProps?.bodyCount ?? 1)
        assert.ok(bodyCount >= 1, `${preset.id} must define >= 1 body`)
        for (let b = 1; b <= bodyCount; b += 1) {
          const tex = String(preset.nodeProps?.[`body:${b}:textureUrl`] ?? "")
          assert.ok(tex.startsWith("/kits/effects/textures/"), `${preset.id} body ${b} textureUrl: ${tex}`)
          const texAbs = path.join(KITS_ROOT, tex.replace(/^\/kits\//, ""))
          assert.equal(fs.existsSync(texAbs), true, `Missing particle texture: ${texAbs}`)
        }
      }
      if (preset.subCategory === "约束") {
        assert.equal(preset.nodeProps?.vipBadge, true, `${preset.id} must carry VIP badge`)
        assert.equal(preset.nodeProps?.kitPieceType, "physics-constraint")
      }
    }

    // Verify path trail textures exist on disk
    for (const rel of ["effects/textures/unpass-travel.webp", "effects/textures/pass-travel.webp"]) {
      assert.equal(fs.existsSync(path.join(KITS_ROOT, rel)), true, `Missing trail texture: ${rel}`)
    }

    // Verify inserting any 动效 preset registers ZERO external PBR materials
    let seq = 1
    const defaultPose = createDefaultTwinCamera().pose!
    for (const preset of fxPresets) {
      const base = makeBaseScene()
      const res = buildTwinFxOrSceneCreationResult({
        scene: base,
        preset,
        selectedTwinTarget: { kind: "node", id: "mesh-host" },
        selectedIds: ["mesh-host"],
        size: preset.defaultSize3D,
        center: [0, 0, 0],
        interactiveClick: true,
        defaultCameraPose: defaultPose,
        makeId: () => `id-${seq++}`,
        buildLayer: buildStubLayer,
      })
      assert.equal(res.ok, true, `${preset.id} creation should succeed: ${res.ok ? "" : res.error}`)
      if (res.ok) {
        assert.equal(
          res.nextScene.materials?.length ?? 0,
          0,
          `${preset.id} must not auto-register external PBR materials`,
        )
      }
    }
  })

  it("enforces exact live v4.7.14 layer folders, deletion rules, gizmo modes, and canvas top-left buttons", () => {
    let seq = 1
    const defaultPose = createDefaultTwinCamera().pose!
    let scene = makeBaseScene()

    const addPreset = (presetId: string, interactiveClick = true) => {
      const preset = TWIN_3D_PRESETS.find((p) => p.id === presetId) as Twin3DPreset
      assert.ok(preset, `Preset ${presetId} must exist`)
      const res = buildTwinFxOrSceneCreationResult({
        scene,
        preset,
        selectedTwinTarget: { kind: "node", id: "mesh-host" },
        selectedIds: ["mesh-host"],
        size: preset.defaultSize3D,
        center: [0, 0, 0],
        interactiveClick,
        defaultCameraPose: defaultPose,
        makeId: () => `fx-${seq++}`,
        buildLayer: buildStubLayer,
      })
      if (!res.ok) throw new Error(`Failed to add ${presetId}: ${res.error}`)
      scene = res.nextScene
      return res
    }

    const pathRes = addPreset("3d-fx-path-animation", true)
    const layerRes = addPreset("3d-fx-layer-animation", true)
    const explodeRes = addPreset("3d-fx-explode-animation", true)
    const carouselRes = addPreset("3d-fx-carousel-animation", true)
    const fireRes = addPreset("3d-fx-particle-flame", true)
    const hingeRes = addPreset("3d-fx-constraint-hinge", true)
    const ballRes = addPreset("3d-fx-constraint-ball-socket", true)
    const distRes = addPreset("3d-fx-constraint-distance", true)
    const prismRes = addPreset("3d-fx-constraint-prismatic", true)
    const sliderRes = addPreset("3d-fx-constraint-slider", true)

    assert.ok(pathRes.pathAuthoring, "Click-creating 路径动画 must enter pathAuthoring")
    assert.ok(fireRes.particleAuthoring, "Click-creating 火焰 must enter particleAuthoring")

    // Place 自由粒子1 under 火焰
    const fireMgrId = fireRes.particleAuthoring!.managerId
    const fireMgrBeforeChild = (scene.nodes ?? []).find((n) => n.id === fireMgrId)!
    const fireChild = createChildParticleNode({
      parentManager: fireMgrBeforeChild,
      scene,
      center: [2, 0, 3],
      size: [1.8, 2, 1.8],
      makeId: () => `fx-${seq++}`,
      buildLayer: buildStubLayer,
    })
    scene = fireChild.nextScene
    const freeParticleNode = fireChild.childNode
    assert.equal(freeParticleNode.name, "自由粒子1")
    assert.equal(isParticleChildNode(freeParticleNode), true)

    const nodes = scene.nodes ?? []
    const animFolder = nodes.find((n) => isAnimationsFolderNode(n))
    const particleFolder = nodes.find((n) => isParticlesFolderNode(n))
    assert.ok(animFolder, "轮播动画 must create 动画层 folder")
    assert.ok(particleFolder, "火焰 must create 粒子特效 folder")

    const pathNode = nodes.find((n) => n.id === selectedNodeId(pathRes.selectedTwinTarget))!
    const layerNode = nodes.find((n) => n.id === selectedNodeId(layerRes.selectedTwinTarget))!
    const explodeNode = nodes.find((n) => n.id === selectedNodeId(explodeRes.selectedTwinTarget))!
    const carouselNode = nodes.find((n) => n.id === selectedNodeId(carouselRes.selectedTwinTarget))!
    const fireMgrNode = nodes.find((n) => n.id === fireMgrId)!
    const constraintNodes = [hingeRes, ballRes, distRes, prismRes, sliderRes].map(
      (r) => nodes.find((n) => n.id === selectedNodeId(r.selectedTwinTarget))!,
    )

    assert.equal(isParticleManagerNode(fireMgrNode), true)
    for (const c of constraintNodes) {
      assert.equal(isPhysicsConstraintNode(c), true)
    }

    // 1. Deletion restrictions (live v4.7.14: BOTH 动画层 & 粒子特效 are deletable; path blocked while authoring)
    assert.equal(canDeleteTwinNode(animFolder, null, nodes), true)
    assert.equal(canDeleteTwinNode(particleFolder, null, nodes), true)
    assert.equal(canDeleteTwinNode(pathNode, pathRes.pathAuthoring, nodes), false)
    assert.equal(canDeleteTwinNode(pathNode, null, nodes), true)
    assert.equal(canDeleteTwinNode(layerNode, null, nodes), true)
    assert.equal(canDeleteTwinNode(explodeNode, null, nodes), true)
    assert.equal(canDeleteTwinNode(carouselNode, null, nodes), true)
    assert.equal(canDeleteTwinNode(fireMgrNode, null, nodes), true)
    assert.equal(canDeleteTwinNode(freeParticleNode, null, nodes), true)
    for (const c of constraintNodes) {
      assert.equal(canDeleteTwinNode(c, null, nodes), true)
    }

    // 2. Canvas 3D gizmo mode matrix
    assert.deepEqual(getSceneTargetGizmoModes(scene, { kind: "node", id: animFolder.id }), [])
    assert.deepEqual(getSceneTargetGizmoModes(scene, { kind: "node", id: particleFolder.id }), [])
    assert.deepEqual(getSceneTargetGizmoModes(scene, { kind: "node", id: pathNode.id }), [])
    assert.deepEqual(getSceneTargetGizmoModes(scene, { kind: "node", id: layerNode.id }), [])
    assert.deepEqual(getSceneTargetGizmoModes(scene, { kind: "node", id: explodeNode.id }), [])
    assert.deepEqual(getSceneTargetGizmoModes(scene, { kind: "node", id: carouselNode.id }), [])
    assert.deepEqual(getSceneTargetGizmoModes(scene, { kind: "node", id: fireMgrNode.id }), [])
    assert.deepEqual(getSceneTargetGizmoModes(scene, { kind: "node", id: freeParticleNode.id }), [
      "translate",
    ])
    for (const c of constraintNodes) {
      assert.deepEqual(getSceneTargetGizmoModes(scene, { kind: "node", id: c.id }), [
        "translate",
        "rotate",
        "scale",
      ])
    }

    // 3. Canvas top-left function buttons (TwinFxViewportToolbar) 1:1 ShanHaiBi DOM parity
    const pathNormalHtml = renderToStaticMarkup(
      React.createElement(TwinFxViewportToolbar, {
        scene,
        selectedTwinTarget: { kind: "node", id: pathNode.id },
        pathAuthoring: null,
        onChangePathAuthoring: noop,
      }),
    )
    assert.ok(pathNormalHtml.includes("editor-control"))
    assert.ok(pathNormalHtml.includes("piece-control"))
    assert.ok(pathNormalHtml.includes(">编辑<"))
    assert.ok(pathNormalHtml.includes("播放速度"))
    assert.ok(pathNormalHtml.includes("循环播放"))
    assert.ok(pathNormalHtml.includes("播放动画"))
    assert.equal(pathNormalHtml.includes("fx-path-progress-slider"), false)

    const pathEditHtml = renderToStaticMarkup(
      React.createElement(TwinFxViewportToolbar, {
        scene,
        selectedTwinTarget: { kind: "node", id: pathNode.id },
        pathAuthoring: pathRes.pathAuthoring!,
        onChangePathAuthoring: noop,
      }),
    )
    assert.ok(pathEditHtml.includes("偏移"))
    assert.ok(pathEditHtml.includes(">取消<"))
    assert.ok(pathEditHtml.includes(">完成<"))
    assert.ok(pathEditHtml.includes('title="完成绘制 (右键)"'))

    // 粒子组 normal selected (inactive) vs active placement mode -> exact 40x32px place-by-point button
    const fireInactiveHtml = renderToStaticMarkup(
      React.createElement(TwinFxViewportToolbar, {
        scene,
        selectedTwinTarget: { kind: "node", id: fireMgrNode.id },
        pathAuthoring: null,
        particleAuthoring: null,
        onChangePathAuthoring: noop,
        onChangeParticleAuthoring: noop,
      }),
    )
    assert.ok(fireInactiveHtml.includes("scene-edit-mode-control"))
    assert.ok(fireInactiveHtml.includes('title="添加"'))
    assert.ok(fireInactiveHtml.includes('aria-pressed="false"'))

    const fireActiveHtml = renderToStaticMarkup(
      React.createElement(TwinFxViewportToolbar, {
        scene,
        selectedTwinTarget: { kind: "node", id: fireMgrNode.id },
        pathAuthoring: null,
        particleAuthoring: fireRes.particleAuthoring!,
        onChangePathAuthoring: noop,
        onChangeParticleAuthoring: noop,
      }),
    )
    assert.ok(fireActiveHtml.includes("scene-edit-mode-control"))
    assert.ok(fireActiveHtml.includes('aria-pressed="true"'))
    assert.ok(fireActiveHtml.includes("bg-[#3b5aaf]"))

    // 分层动画, 爆炸动画, 轮播动画 hide `.city-control` completely in normal state
    for (const quietNode of [layerNode, explodeNode, carouselNode]) {
      const html = renderToStaticMarkup(
        React.createElement(TwinFxViewportToolbar, {
          scene,
          selectedTwinTarget: { kind: "node", id: quietNode.id },
          pathAuthoring: null,
          onChangePathAuthoring: noop,
        }),
      )
      assert.equal(html, "", `${quietNode.name} must hide top-left toolbar in normal state`)
    }
  })

  it("matches exact live v4.7.14 Style, Interaction, Data, and Code panels for all FX types & folders", () => {
    const base = makeBaseScene()
    const defaultPose = createDefaultTwinCamera().pose!
    let seq = 1
    let scene = base
    const add = (id: string) => {
      const preset = TWIN_3D_PRESETS.find((p) => p.id === id)!
      const res = buildTwinFxOrSceneCreationResult({
        scene,
        preset,
        selectedTwinTarget: { kind: "node", id: "mesh-host" },
        selectedIds: ["mesh-host"],
        size: preset.defaultSize3D,
        center: [0, 0, 0],
        interactiveClick: false,
        defaultCameraPose: defaultPose,
        makeId: () => `p-${seq++}`,
        buildLayer: buildStubLayer,
      })
      if (!res.ok) throw new Error(res.error)
      scene = res.nextScene
      return scene.nodes!.find((n) => n.id === selectedNodeId(res.selectedTwinTarget))!
    }

    const pathNode = add("3d-fx-path-animation")
    const layerNode = add("3d-fx-layer-animation")
    const explodeNode = add("3d-fx-explode-animation")
    const carouselNode = add("3d-fx-carousel-animation")
    const fireMgr = add("3d-fx-particle-flame")
    const freeParticle = scene.nodes!.find((n) => n.parentId === fireMgr.id && isParticleChildNode(n))!
    const hingeNode = add("3d-fx-constraint-hinge")
    const distNode = add("3d-fx-constraint-distance")
    const prismNode = add("3d-fx-constraint-prismatic")
    const animFolder = scene.nodes!.find((n) => isAnimationsFolderNode(n))!
    const particleFolder = scene.nodes!.find((n) => isParticlesFolderNode(n))!

    const allNodes = scene.nodes ?? []

    // 1. Style Panel (EffectNodeInspector)
    const renderStyle = (node: TwinSceneNode) =>
      renderToStaticMarkup(
        React.createElement(
          TooltipProvider,
          null,
          React.createElement(EffectNodeInspector, {
            node,
            allNodes,
            onPatchNode: noop,
          }),
        ),
      )

    const pathStyle = renderStyle(pathNode)
    assert.ok(pathStyle.includes("动画 | v4.7.14"))
    assert.ok(pathStyle.includes("俯仰角"))
    assert.ok(pathStyle.includes("路径设置"))
    assert.ok(pathStyle.includes("历史轨迹动画"))
    assert.ok(pathStyle.includes("/kits/effects/textures/unpass-travel.webp"))
    assert.ok(pathStyle.includes("/kits/effects/textures/pass-travel.webp"))
    assert.equal(pathStyle.includes("unpassTravelAlbedo"), false)

    const layerStyle = renderStyle(layerNode)
    assert.ok(layerStyle.includes("分层动画 | v4.7.14"))
    assert.ok(layerStyle.includes("楼层抬升距离"))

    const explodeStyle = renderStyle(explodeNode)
    assert.ok(explodeStyle.includes("爆炸动画 | v4.7.14"))
    assert.ok(explodeStyle.includes("基础设置"))
    assert.ok(explodeStyle.includes(">动画<"))
    assert.ok(explodeStyle.includes("爆炸距离系数"))

    const carouselStyle = renderStyle(carouselNode)
    assert.ok(carouselStyle.includes("轮播动画 | v4.7.14"))
    assert.ok(carouselStyle.includes("切换视角"))
    assert.ok(carouselStyle.includes("选择物体"))

    // 粒子组 with multiColor: false still exposes 使用颜色渐变 & 使用梯度渐变 + texture preview!
    const fireWithNoMulti: TwinSceneNode = {
      ...fireMgr,
      props: writeParticleBodiesToProps(fireMgr.props, [
        createDefaultParticleBody(0, { multiColor: false, useColorGradient: false, useRampGradient: false }),
      ]),
    }
    const fireStyle = renderStyle(fireWithNoMulti)
    assert.ok(fireStyle.includes("粒子组 | v4.7.14"))
    assert.ok(fireStyle.includes("fx-texture-preview"))
    assert.ok(fireStyle.includes("开启朝向"))
    assert.ok(fireStyle.includes("每帧最大发射数"))
    assert.ok(fireStyle.includes("使用颜色渐变"))
    assert.ok(fireStyle.includes("使用梯度渐变"))

    const freeStyle = renderStyle(freeParticle)
    assert.ok(freeStyle.includes("子组件 | v4.7.14"))
    assert.ok(freeStyle.includes("是否显示"))
    assert.ok(freeStyle.includes("是否发射"))
    assert.ok(freeStyle.includes("跟随物体"))
    assert.ok(freeStyle.includes("位置"))
    assert.ok(freeStyle.includes("旋转"))
    assert.equal(freeStyle.includes(">缩放<"), false, "自由粒子 must not expose 缩放")

    const hingeStyle = renderStyle(hingeNode)
    assert.ok(hingeStyle.includes("铰链约束 | v4.7.14"))
    assert.ok(hingeStyle.includes("角度限制"))
    assert.equal(hingeStyle.includes("当前物体"), false)
    assert.equal(hingeStyle.includes("行程限制"), false)

    const distStyle = renderStyle(distNode)
    assert.ok(distStyle.includes("距离约束 | v4.7.14"))
    assert.ok(distStyle.includes(">距离<"))

    const prismStyle = renderStyle(prismNode)
    assert.ok(prismStyle.includes("棱柱约束 | v4.7.14"))
    assert.equal(prismStyle.includes("行程限制"), false)

    // 2. Interaction triggers exact live v4.7.14 lists
    const triggerLabels = (node: TwinSceneNode) =>
      getTwin3dTriggerOptions(node, allNodes, { kind: "node", id: node.id }, scene.cameras).map(
        (t) => t.label,
      )
    assert.deepEqual(triggerLabels(pathNode), [
      "点击",
      "鼠标移入时",
      "鼠标移出时",
      "动画状态为",
      "动画结束",
      "接收到二次开发中的事件",
    ])
    assert.deepEqual(triggerLabels(layerNode), [
      "选中分层动画",
      "分层动画开启",
      "分层动画关闭",
      "选中分层时",
      "接收到二次开发中的事件",
    ])
    assert.deepEqual(triggerLabels(explodeNode), [
      "点击",
      "鼠标移入时",
      "鼠标移出时",
      "爆炸动画开启",
      "爆炸动画关闭",
      "接收到二次开发中的事件",
    ])
    assert.deepEqual(triggerLabels(carouselNode), ["轮播动画结束", "接收到二次开发中的事件"])
    for (const simple of [fireMgr, freeParticle, hingeNode, animFolder, particleFolder]) {
      assert.deepEqual(
        triggerLabels(simple),
        ["点击", "鼠标移入时", "鼠标移出时", "接收到二次开发中的事件"],
        `Triggers mismatch for ${simple.name}`,
      )
    }

    // 3. Data & Code tabs via InspectorPanel SSR
    const renderTab = (s: EditableScene, nodeId: string, activeTab: "data" | "code") =>
      renderToStaticMarkup(
        React.createElement(
          TooltipProvider,
          null,
          React.createElement(InspectorPanel, {
            boardName: "动效测试",
            scene: s,
            settings: DEFAULT_BOARD_SETTINGS,
            selectedLayer: null,
            activeTab,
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
            selectedTwinTarget: { kind: "node", id: nodeId },
            isTwinEditMode: true,
          }),
        ),
      )

    const pathDataHistory = renderTab(scene, pathNode.id, "data")
    assert.ok(pathDataHistory.includes("历史位置数据"))
    assert.ok(pathDataHistory.includes("历史轨迹数据"))
    assert.ok(pathDataHistory.includes("是否闭合"))

    const realtimeScene: EditableScene = {
      ...scene,
      nodes: scene.nodes!.map((n) =>
        n.id === pathNode.id ? { ...n, props: { ...n.props, pathDataKind: "realtimePos" } } : n,
      ),
    }
    const pathDataRealtime = renderTab(realtimeScene, pathNode.id, "data")
    assert.ok(pathDataRealtime.includes("实时位置数据"))
    assert.equal(pathDataRealtime.includes("是否闭合"), false)

    const animFolderCode = renderTab(scene, animFolder.id, "code")
    assert.ok(animFolderCode.includes("子组件组"))
    assert.ok(animFolderCode.includes(">4.7.14<"))

    const particleFolderCode = renderTab(scene, particleFolder.id, "code")
    assert.ok(particleFolderCode.includes("子组件组"))
    assert.ok(particleFolderCode.includes(">4.7.14<"))

    const freeParticleCode = renderTab(scene, freeParticle.id, "code")
    assert.ok(freeParticleCode.includes("子组件"))
    assert.ok(freeParticleCode.includes(">4.7.14<"))

    // 4. FlatBuffers DTCD roundtrip preserves updated defaults & props
    const { snapshot } = serializeCanvasDocument({
      mode: "editor",
      activeBoard: { id: "b-fx-parity", name: "动效1:1", scene: realtimeScene },
    })
    const decoded = decodeCanvasDocumentToBoard(snapshot)
    assert.ok(decoded)
    const decPath = decoded.scene.nodes?.find((n) => n.id === pathNode.id)
    assert.equal(decPath?.props?.curveSmooth, 1)
    assert.equal(decPath?.props?.upDownAngle, 0)
    assert.equal(decPath?.props?.pathDataKind, "realtimePos")
    assert.equal(decPath?.props?.unpassedTextureUrl, "/kits/effects/textures/unpass-travel.webp")
    const decLayer = decoded.scene.nodes?.find((n) => n.id === layerNode.id)
    assert.equal(decLayer?.props?.expandDistance, 2)
  })

  it("binds pathAnimation realtimePos vs historyPos in 数据层 (single-row streaming & multi-row closed trail)", () => {
    const doc: TwinSceneDocument = {
      schemaVersion: 2,
      sceneSettings: {
        ...createDefaultTwinSceneSettings(),
        worldOrigin: { lon: 120.0, lat: 30.0, alt: 0, adaptive: false },
      },
      nodes: [
        {
          id: "path-realtime",
          name: "实时路径",
          kind: "pathAnimation",
          position: [0, 0, 0],
          props: {
            targetNodeId: "car-rt",
            dataCoordType: "space",
            pathDataKind: "realtimePos",
            dataPosField: "pos",
            dataClosedField: "closedFlag",
            waypoints: [[0, 0, 0]],
          },
        },
        {
          id: "path-history",
          name: "历史路径",
          kind: "pathAnimation",
          position: [0, 0, 0],
          props: {
            targetNodeId: "car-hist",
            dataCoordType: "space",
            pathDataKind: "historyPos",
            dataPosField: "pos",
            dataClosedField: "closedFlag",
          },
        },
      ],
      dataBindings: [
        {
          id: "b-rt",
          targetNodeId: "path-realtime",
          mode: "space",
          sourceId: "src-rt",
          fieldMap: {},
        },
        {
          id: "b-hist",
          targetNodeId: "path-history",
          mode: "space",
          sourceId: "src-hist",
          fieldMap: {},
        },
      ],
    }

    const tick1 = applyTwinDataBindings(doc, {
      resolvedTablesBySourceId: new Map([
        [
          "src-rt",
          [
            {
              id: "t-rt",
              name: "t-rt",
              columns: [],
              columnTypes: {},
              rows: [{ pos: "4,0,6", closedFlag: "true" }],
            },
          ],
        ],
        [
          "src-hist",
          [
            {
              id: "t-hist",
              name: "t-hist",
              columns: [],
              columnTypes: {},
              rows: [
                { pos: "0,0,0", closedFlag: "true" },
                { pos: "5,0,0", closedFlag: "true" },
                { pos: "5,0,5", closedFlag: "true" },
              ],
            },
          ],
        ],
      ]),
    })

    const rt1 = tick1.doc.nodes?.find((n) => n.id === "path-realtime")
    assert.equal(rt1?.props?.movementTracksType, "realtime")
    assert.equal(rt1?.props?.closed, false, "realtimePos must never close the path")
    // Default ShanHaiBi space tuple is (X, Z, Y) -> "4,0,6" maps to [4, 6, 0]
    assert.deepEqual(rt1?.props?.waypoints, [
      [0, 0, 0],
      [4, 6, 0],
    ])

    const tick2 = applyTwinDataBindings(tick1.doc, {
      resolvedTablesBySourceId: new Map([
        [
          "src-rt",
          [
            {
              id: "t-rt",
              name: "t-rt",
              columns: [],
              columnTypes: {},
              rows: [{ pos: "8,9,1", closedFlag: "true" }],
            },
          ],
        ],
      ]),
    })
    const rt2 = tick2.doc.nodes?.find((n) => n.id === "path-realtime")
    assert.deepEqual(rt2?.props?.waypoints, [
      [0, 0, 0],
      [4, 6, 0],
      [8, 1, 9],
    ])

    const hist = tick1.doc.nodes?.find((n) => n.id === "path-history")
    assert.equal(hist?.props?.movementTracksType, "history")
    assert.equal(hist?.props?.closed, true)
    assert.deepEqual(hist?.props?.waypoints, [
      [0, 0, 0],
      [5, 0, 0],
      [5, 5, 0],
    ])
  })

  it("allows 爆炸动画 on imported gltfModel with a single gltfSubGroup root wrapper containing >1 sub-meshes while rejecting single-mesh gltfModels", () => {
    const explodePreset = TWIN_3D_PRESETS.find((p) => p.id === "3d-fx-explode-animation")!
    assert.ok(explodePreset)

    let idCounter = 1
    const makeId = () => `id-${idCounter++}`

    const multiMeshGltfNodes: TwinSceneNode[] = [
      { id: "gltf-multi", name: "ZeroPivotModel", kind: "gltfModel", visible: true },
      {
        id: "gltf-root-grp",
        name: "ZeroPivotRoot",
        parentId: "gltf-multi",
        kind: "transformGroup",
        visible: true,
        props: { gltfSubGroup: true, gltfRootId: "gltf-multi", kitPieceType: "transform-node" },
      },
      {
        id: "gltf-p1",
        name: "PartA",
        parentId: "gltf-root-grp",
        kind: "primitive",
        visible: true,
        props: { gltfSubMesh: true, gltfRootId: "gltf-multi", kitPieceType: "mesh" },
      },
      {
        id: "gltf-p2",
        name: "PartB",
        parentId: "gltf-root-grp",
        kind: "primitive",
        visible: true,
        props: { gltfSubMesh: true, gltfRootId: "gltf-multi", kitPieceType: "mesh" },
      },
    ]
    const okRes = buildTwinFxOrSceneCreationResult({
      scene: { ...makeBaseScene(), nodes: multiMeshGltfNodes },
      preset: explodePreset,
      selectedTwinTarget: { kind: "node", id: "gltf-multi" },
      selectedIds: [],
      size: [1, 1, 1],
      center: [0, 0, 0],
      interactiveClick: true,
      defaultCameraPose: { position: [10, 8, 12], target: [0, 0, 0] },
      makeId,
      buildLayer: buildStubLayer,
    })
    assert.equal(okRes.ok, true)
    if (okRes.ok) {
      const created = okRes.nextScene.nodes?.find((n) => n.kind === "explodeAnimation")
      assert.equal(created?.parentId, "gltf-multi")
      assert.deepEqual(created?.props?.fragmentBindings, ["gltf-p1", "gltf-p2"])
    }

    // Single sub-mesh inside wrapper must still be rejected
    const singleMeshGltfNodes = multiMeshGltfNodes.filter((n) => n.id !== "gltf-p2")
    const badRes = buildTwinFxOrSceneCreationResult({
      scene: { ...makeBaseScene(), nodes: singleMeshGltfNodes },
      preset: explodePreset,
      selectedTwinTarget: { kind: "node", id: "gltf-multi" },
      selectedIds: [],
      size: [1, 1, 1],
      center: [0, 0, 0],
      interactiveClick: true,
      defaultCameraPose: { position: [10, 8, 12], target: [0, 0, 0] },
      makeId,
      buildLayer: buildStubLayer,
    })
    assert.equal(badRes.ok, false)
    if (!badRes.ok) {
      assert.equal(badRes.error, "当前物体无法添加爆炸动画！")
    }

    // 分层动画 must also unwrap a single gltfSubGroup wrapper on imported building GLBs
    const layerPreset = TWIN_3D_PRESETS.find((p) => p.id === "3d-fx-layer-animation")!
    const layerRes = buildTwinFxOrSceneCreationResult({
      scene: { ...makeBaseScene(), nodes: multiMeshGltfNodes },
      preset: layerPreset,
      selectedTwinTarget: { kind: "node", id: "gltf-multi" },
      selectedIds: [],
      size: [1, 1, 1],
      center: [0, 0, 0],
      interactiveClick: true,
      defaultCameraPose: { position: [10, 8, 12], target: [0, 0, 0] },
      makeId,
      buildLayer: buildStubLayer,
    })
    assert.equal(layerRes.ok, true)
    if (layerRes.ok) {
      const createdLayer = layerRes.nextScene.nodes?.find((n) => n.kind === "layerAnimation")
      assert.deepEqual(createdLayer?.props?.floorBindings, ["gltf-p1", "gltf-p2"])
    }
  })

  it("accumulates realtimePos ticks across immutable base scenes via tweenState and supports inline 数据层 ownDataJson/publicDataSourceId", () => {
    const baseScene: TwinSceneDocument = {
      schemaVersion: 2,
      sceneSettings: {
        ...createDefaultTwinSceneSettings(),
        worldOrigin: { lon: 120.0, lat: 30.0, alt: 0, adaptive: false },
      },
      nodes: [
        {
          id: "path-inline-rt",
          name: "实时路径",
          kind: "pathAnimation",
          position: [0, 0, 0],
          props: {
            targetNodeId: "box-1",
            dataCoordType: "space",
            pathDataKind: "realtimePos",
            dataPosField: "pos",
            dataSourceScope: "public",
            publicDataSourceId: "ds-live",
            waypoints: [],
          },
        },
        {
          id: "path-inline-own",
          name: "自有历史路径",
          kind: "pathAnimation",
          position: [0, 0, 0],
          props: {
            targetNodeId: "box-2",
            dataCoordType: "space",
            pathDataKind: "historyPos",
            dataPosField: "coord",
            dataClosedField: "loop",
            dataSourceScope: "own",
            ownDataJson: JSON.stringify([
              { coord: "1,0,0", loop: true },
              { coord: "5,0,0", loop: true },
              { coord: "5,4,0", loop: true },
            ]),
          },
        },
      ],
    }

    assert.equal(boardHasTwinBindings(baseScene), true)

    // Simulate SceneEditor / publishedBoard: pass the SAME immutable baseScene on every tick
    // while keeping tweenState across ticks.
    const tweenState: TwinBindingTweenState = new Map()
    const makeCtx = (posStr: string) => ({
      dataSources: [
        {
          id: "ds-live",
          name: "实时流",
          type: "json" as const,
          endpoint: "",
          refreshSec: 0,
          sampleJson: "",
          updatedAt: "",
        },
      ],
      resolvedTablesBySourceId: new Map([
        [
          "ds-live",
          [
            {
              id: "t-live",
              name: "t-live",
              columns: ["pos"],
              columnTypes: {},
              rows: [{ pos: posStr }],
            },
          ],
        ],
      ]),
    })

    const r1 = resolveSceneWithTwinDataBindings(baseScene, makeCtx("2,0,0"), tweenState)
    const r2 = resolveSceneWithTwinDataBindings(baseScene, makeCtx("6,3,1"), tweenState)
    const r3 = resolveSceneWithTwinDataBindings(baseScene, makeCtx("10,8,2"), tweenState)

    const p1 = r1.scene.nodes?.find((n) => n.id === "path-inline-rt")
    const p2 = r2.scene.nodes?.find((n) => n.id === "path-inline-rt")
    const p3 = r3.scene.nodes?.find((n) => n.id === "path-inline-rt")
    assert.deepEqual(p1?.props?.waypoints, [[2, 0, 0]])
    assert.deepEqual(p2?.props?.waypoints, [
      [2, 0, 0],
      [6, 1, 3],
    ])
    assert.deepEqual(p3?.props?.waypoints, [
      [2, 0, 0],
      [6, 1, 3],
      [10, 2, 8],
    ])
    assert.equal(p3?.props?.movementTracksType, "realtime")
    assert.equal(p3?.props?.closed, false)

    // Inline ownDataJson historyPos must also resolve waypoints & closed flag
    const ownHist = r1.scene.nodes?.find((n) => n.id === "path-inline-own")
    assert.equal(ownHist?.props?.movementTracksType, "history")
    assert.equal(ownHist?.props?.closed, true)
    assert.deepEqual(ownHist?.props?.waypoints, [
      [1, 0, 0],
      [5, 0, 0],
      [5, 0, 4],
    ])

    // restorePathAuthoringBaseline restores waypoints, points, offset, and pathAnimation frame fields atomically
    const editedDoc: TwinSceneDocument = {
      schemaVersion: 2,
      nodes: [
        {
          id: "path-edit",
          name: "路径",
          kind: "pathAnimation",
          props: {
            animFps: 30,
            waypoints: [
              [0, 0, 0],
              [5, 0, 0],
              [9, 0, 9],
            ],
            points: [
              [0, 0, 0],
              [5, 0, 0],
              [9, 0, 9],
            ],
            totalFrames: 445,
            startFrame: 0,
            "start-frame": 0,
            endFrame: 445,
            "end-frame": 445,
            offset: [4, 2, -3],
          },
        },
        {
          id: "streamer-edit",
          name: "流光",
          kind: "streamer",
          props: {
            waypoints: [
              [0, 0, 0],
              [5, 0, 0],
              [9, 0, 9],
            ],
          },
        },
      ],
    }
    const restored = restorePathAuthoringBaseline(editedDoc, {
      kind: "node",
      id: "path-edit",
      waypoints: [
        [0, 0, 0],
        [5, 0, 0],
        [9, 0, 9],
      ],
      initialWaypoints: [
        [0, 0, 0],
        [5, 0, 0],
      ],
      initialOffset: [0, 0, 0],
    })
    const rn = restored.nodes?.[0]
    assert.deepEqual(rn?.props?.waypoints, [
      [0, 0, 0],
      [5, 0, 0],
    ])
    assert.deepEqual(rn?.props?.points, [
      [0, 0, 0],
      [5, 0, 0],
    ])
    assert.deepEqual(rn?.props?.offset, [0, 0, 0])
    assert.equal(rn?.props?.totalFrames, 150)
    assert.equal(rn?.props?.startFrame, 0)
    assert.equal(rn?.props?.["start-frame"], 0)
    assert.equal(rn?.props?.endFrame, 150)
    assert.equal(rn?.props?.["end-frame"], 150)

    // Explicit captured frame baseline restores custom subframe bounds even after edit mutations
    const baseline = capturePathAnimationFrameBaseline({
      totalFrames: 300,
      startFrame: 25,
      endFrame: 120,
    })
    const editedCustomSubframeDoc: TwinSceneDocument = {
      schemaVersion: 2,
      nodes: [
        {
          id: "path-custom",
          name: "自定义分段路径",
          kind: "pathAnimation",
          props: {
            animFps: 30,
            ...syncPathAnimationFramesOnWaypointsChange(
              { animFps: 30, totalFrames: 300, startFrame: 25, endFrame: 120 },
              [
                [0, 0, 0],
                [2, 0, 0],
              ],
            ),
          },
        },
      ],
    }
    assert.equal(editedCustomSubframeDoc.nodes?.[0]?.props?.totalFrames, 60)
    assert.equal(editedCustomSubframeDoc.nodes?.[0]?.props?.endFrame, 60)
    const restoredCustom = restorePathAuthoringBaseline(editedCustomSubframeDoc, {
      kind: "node",
      id: "path-custom",
      waypoints: [
        [0, 0, 0],
        [2, 0, 0],
      ],
      initialWaypoints: [
        [0, 0, 0],
        [10, 0, 0],
      ],
      ...baseline,
    })
    const rCustom = restoredCustom.nodes?.[0]
    assert.equal(rCustom?.props?.totalFrames, 300)
    assert.equal(rCustom?.props?.startFrame, 25)
    assert.equal(rCustom?.props?.["start-frame"], 25)
    assert.equal(rCustom?.props?.endFrame, 120)
    assert.equal(rCustom?.props?.["end-frame"], 120)

    // Partial captured baseline (initialTotalFrames set, initialEndFrame omitted) must clamp/default endFrame to initialTotalFrames (never endFrame > totalFrames)
    const partialBaseline = capturePathAnimationFrameBaseline({
      totalFrames: 100,
      startFrame: 60,
    })
    assert.deepEqual(partialBaseline, { initialTotalFrames: 100, initialStartFrame: 60 })
    const editedPartialDoc: TwinSceneDocument = {
      schemaVersion: 2,
      nodes: [
        {
          id: "path-partial",
          name: "部分基线路径",
          kind: "pathAnimation",
          props: {
            animFps: 30,
            ...syncPathAnimationFramesOnWaypointsChange(
              { animFps: 30, totalFrames: 100, startFrame: 60 },
              [
                [0, 0, 0],
                [10, 0, 0],
                [20, 0, 0],
              ],
            ),
          },
        },
      ],
    }
    const restoredPartial = restorePathAuthoringBaseline(editedPartialDoc, {
      kind: "node",
      id: "path-partial",
      waypoints: [
        [0, 0, 0],
        [10, 0, 0],
        [20, 0, 0],
      ],
      initialWaypoints: [
        [0, 0, 0],
        [10, 0, 0],
      ],
      ...partialBaseline,
    })
    const rPartial = restoredPartial.nodes?.[0]
    assert.equal(rPartial?.props?.totalFrames, 100)
    assert.equal(rPartial?.props?.endFrame, 100)
    assert.equal(rPartial?.props?.["end-frame"], 100)
    assert.equal(rPartial?.props?.startFrame, 60)
    assert.equal(rPartial?.props?.["start-frame"], 60)

    // Non-pathAnimation nodes do not receive pathAnimation frame fields on cancel
    const restoredStreamer = restorePathAuthoringBaseline(editedDoc, {
      kind: "node",
      id: "streamer-edit",
      waypoints: [
        [0, 0, 0],
        [5, 0, 0],
        [9, 0, 9],
      ],
      initialWaypoints: [
        [0, 0, 0],
        [5, 0, 0],
      ],
    })
    const rStreamer = restoredStreamer.nodes?.[1]
    assert.deepEqual(rStreamer?.props?.waypoints, [
      [0, 0, 0],
      [5, 0, 0],
    ])
    assert.equal("totalFrames" in (rStreamer?.props ?? {}), false)
    assert.equal("startFrame" in (rStreamer?.props ?? {}), false)
    assert.equal("endFrame" in (rStreamer?.props ?? {}), false)
  })

  it("recomputes pathAnimation totalFrames dynamically, gates subframes UI, and round-trips primitive sync-rotation & layerAnimation clickTrigger in DTCD", () => {
    // 1. Dynamic totalFrames from waypoints (10m at 30fps -> 300 frames; closed square 16m -> 480 frames)
    assert.equal(
      computePathAnimationTotalFrames(
        [
          [0, 0, 0],
          [10, 0, 0],
        ],
        30,
        false,
      ),
      300,
    )
    assert.equal(
      computePathAnimationTotalFrames(
        [
          [0, 0, 0],
          [4, 0, 0],
          [4, 0, 4],
          [0, 0, 4],
        ],
        30,
        true,
      ),
      480,
    )
    // Edge case: < 2 waypoints falls back to default 5305
    assert.equal(computePathAnimationTotalFrames([[0, 0, 0]], 30, false), 5305)

    // Syncing waypoints when endFrame == prevTotal tracks new totalFrames
    const syncedFull = syncPathAnimationFramesOnWaypointsChange(
      { animFps: 30, totalFrames: 5305, startFrame: 0, endFrame: 5305 },
      [
        [0, 0, 0],
        [5, 0, 0],
      ],
    )
    assert.equal(syncedFull.totalFrames, 150)
    assert.equal(syncedFull.endFrame, 150)
    assert.equal(syncedFull.startFrame, 0)

    // Syncing waypoints preserves custom subframe endFrame when still inside new totalFrames
    const syncedCustom = syncPathAnimationFramesOnWaypointsChange(
      { animFps: 30, totalFrames: 300, startFrame: 20, endFrame: 120 },
      [
        [0, 0, 0],
        [10, 0, 0],
        [10, 0, 10],
      ],
    )
    assert.equal(syncedCustom.totalFrames, 600)
    assert.equal(syncedCustom.startFrame, 20)
    assert.equal(syncedCustom.endFrame, 120)

    // 2. EffectNodeInspector SSR dims & disables subframe inputs when subframes === false
    const pathNodeSubOff: TwinSceneNode = {
      id: "path-sub-off",
      name: "路径动画1",
      kind: "pathAnimation",
      props: {
        subframes: false,
        totalFrames: 300,
        startFrame: 0,
        endFrame: 300,
        waypoints: [
          [0, 0, 0],
          [10, 0, 0],
        ],
      },
    }
    const htmlOff = renderToStaticMarkup(
      React.createElement(
        TooltipProvider,
        null,
        React.createElement(EffectNodeInspector, {
          node: pathNodeSubOff,
          allNodes: [pathNodeSubOff],
          onPatchNode: noop,
        }),
      ),
    )
    assert.ok(htmlOff.includes("opacity-55"), "subframes=false must dim subframe controls")

    // 3. FlatBuffers DTCD roundtrip preserves primitive sync-rotation -> followPathRotation & layerAnimation clickTrigger -> allowClick
    const wireScene: EditableScene = {
      schemaVersion: 2,
      cuboids: [],
      cameras: [createDefaultTwinCamera()],
      materials: [],
      nodes: [
        {
          id: "plane-rot-on",
          name: "平面开启跟随",
          kind: "primitive",
          visible: true,
          props: { shape: "plane", "sync-rotation": true },
        },
        {
          id: "plane-rot-off",
          name: "平面关闭跟随",
          kind: "primitive",
          visible: true,
          props: { shape: "plane", "sync-rotation": false },
        },
        {
          id: "layer-click-off",
          name: "分层禁用点击",
          kind: "layerAnimation",
          visible: true,
          props: { targetBuildingId: "bldg-1", clickTrigger: false },
        },
      ],
      sceneSettings: createDefaultTwinSceneSettings(),
    }
    const { snapshot } = serializeCanvasDocument({
      mode: "editor",
      activeBoard: { id: "b-wire-sync", name: "syncRot", scene: wireScene },
    })
    const decoded = decodeCanvasDocumentToBoard(snapshot)
    assert.ok(decoded)
    const decOn = decoded.scene.nodes?.find((n) => n.id === "plane-rot-on")
    const decOff = decoded.scene.nodes?.find((n) => n.id === "plane-rot-off")
    const decLayer = decoded.scene.nodes?.find((n) => n.id === "layer-click-off")
    assert.equal(decOn?.props?.followPathRotation, true)
    assert.equal(decOff?.props?.followPathRotation, false)
    assert.equal(decLayer?.props?.allowClick, false)

    // 4. Practice building floor + dual-elevator template serializes canonical layerAnimation payload
    const drawerScene = injectBuildingFloorAndElevatorTemplate(makeBaseScene(), {
      floorCount: 4,
      animationStyle: "drawer",
      expanded: true,
      activeFloor: 3,
      passengerStatus: "up",
    })
    const { snapshot: practiceSnap } = serializeCanvasDocument({
      mode: "editor",
      activeBoard: { id: "b-practice-drawer", name: "practiceDrawer", scene: drawerScene },
    })
    const decodedPractice = decodeCanvasDocumentToBoard(practiceSnap)
    assert.ok(decodedPractice)
    const decPracticeLayer = decodedPractice.scene.nodes?.find((n) => n.id === PRACTICE_LAYER_ANIM_ID)
    assert.ok(decPracticeLayer)
    assert.equal(decPracticeLayer.props?.targetBuildingId, PRACTICE_BUILDING_ROOT_ID)
    assert.equal(decPracticeLayer.props?.selectMode, "drawerPull")
    assert.equal(decPracticeLayer.props?.allowClick, true)
    assert.equal(decPracticeLayer.props?.clickAnimEnabled, true)
    assert.ok(
      Math.abs(Number(decPracticeLayer.props?.expandDistance ?? 0) - 2.2) < 1e-4,
      `Expected expandDistance ~2.2, got ${String(decPracticeLayer.props?.expandDistance)}`,
    )
    assert.deepEqual(decPracticeLayer.props?.floorBindings, [
      "practice-bldg-1-f1",
      "practice-bldg-1-f2",
      "practice-bldg-1-f3",
      "practice-bldg-1-f4",
    ])
    const pullXz = decPracticeLayer.props?.pullDistanceXz as number[] | undefined
    assert.ok(
      Array.isArray(pullXz) && Math.abs(pullXz[0] - 0) < 1e-4 && Math.abs(pullXz[1] - 4.2) < 1e-4,
      `Expected pullDistanceXz ~[0, 4.2], got ${JSON.stringify(pullXz)}`,
    )
    assert.equal(decPracticeLayer.props?.initialExpand, false, "drawer mode must not double-expand vertically")
    assert.equal(decPracticeLayer.props?.previewFloorIndex, 2, "drawer mode activeFloor=3 maps to previewFloorIndex=2")

    // 5. ExplodeAnimation explodeEasingName/gatherEasingName survive DTCD roundtrip & EffectNodeInspector SSR
    const explodeScene: EditableScene = {
      ...makeBaseScene(),
      nodes: [
        {
          id: "exp-easing-rt",
          name: "爆炸缓动测试",
          kind: "explodeAnimation",
          visible: true,
          props: {
            targetGroupId: "grp-1",
            explodeEasing: "Cubic.easeOut",
            explodeEasingName: "Cubic.easeOut",
            gatherEasing: "expIn",
            gatherEasingName: "expIn",
          },
        },
      ],
    }
    const { snapshot: expSnap } = serializeCanvasDocument({
      mode: "editor",
      activeBoard: { id: "b-exp-easing", name: "expEasing", scene: explodeScene },
    })
    const decExpBoard = decodeCanvasDocumentToBoard(expSnap)
    const decExpNode = decExpBoard?.scene.nodes?.find((n) => n.id === "exp-easing-rt")
    assert.ok(decExpNode)
    assert.equal(decExpNode.props?.explodeEasingName, "Cubic.easeOut")
    assert.equal(decExpNode.props?.gatherEasingName, "expIn")
    // Re-serialize after updating both easing fields (same payload shape as EffectNodeInspector)
    const updatedExpScene: EditableScene = {
      ...makeBaseScene(),
      nodes: [
        {
          ...decExpNode,
          props: {
            ...decExpNode.props,
            explodeEasing: "expInOut",
            explodeEasingName: "expInOut",
            gatherEasing: "Cubic.easeIn",
            gatherEasingName: "Cubic.easeIn",
          },
        },
      ],
    }
    const { snapshot: expSnap2 } = serializeCanvasDocument({
      mode: "editor",
      activeBoard: { id: "b-exp-easing-2", name: "expEasing2", scene: updatedExpScene },
    })
    const decExpNode2 = decodeCanvasDocumentToBoard(expSnap2)?.scene.nodes?.find(
      (n) => n.id === "exp-easing-rt",
    )
    assert.equal(decExpNode2?.props?.explodeEasingName, "expInOut")
    assert.equal(decExpNode2?.props?.gatherEasingName, "Cubic.easeIn")
    const expHtml = renderToStaticMarkup(
      React.createElement(EffectNodeInspector, {
        node: decExpNode2!,
        allNodes: [decExpNode2!],
        onPatchNode: () => {},
      }),
    )
    assert.ok(expHtml.includes('data-testid="explode-anim-inspector"'))
  })

  it("particle system v4.7.14 parity: 数据粒子层 bindings, cluster list/ramp/noise/sprite SSR, sync children & DTCD roundtrip", () => {
    let seq = 1
    const base = makeBaseScene()
    const defaultPose = createDefaultTwinCamera().pose!
    const preset = TWIN_3D_PRESETS.find((p) => p.id === "3d-fx-particle-smoke")!
    const created = buildTwinFxOrSceneCreationResult({
      scene: base,
      preset,
      selectedTwinTarget: { kind: "node", id: "mesh-host" },
      selectedIds: ["mesh-host"],
      size: preset.defaultSize3D,
      center: [0, 0, 0],
      interactiveClick: false,
      defaultCameraPose: defaultPose,
      makeId: () => `ps-${seq++}`,
      buildLayer: buildStubLayer,
    })
    assert.ok(created.ok)
    const mgrOrig = created.nextScene.nodes!.find(
      (n) => n.id === selectedNodeId(created.selectedTwinTarget),
    )!
    const mgrNode: TwinSceneNode = {
      ...mgrOrig,
      props: {
        ...mgrOrig.props,
        useGpu: false,
        "body:1:useGpu": false,
        emitMode: "once",
        "body:1:emitMode": "once",
        manualEmitCount: 80,
        "body:1:manualEmitCount": 80,
        useRampGradient: true,
        "body:1:useRampGradient": true,
        rampColorSteps: ["0.0|#ff0000ff", "1.0|#0000ffff"],
        "body:1:rampColorSteps": ["0.0|#ff0000ff", "1.0|#0000ffff"],
        preWarmCycles: 5,
        "body:1:preWarmCycles": 5,
        preWarmStepOffset: 2,
        "body:1:preWarmStepOffset": 2,
        clusterLayout: "list",
        dataSourceScope: "own",
        dataPosField: "pos",
        dataNameField: "name",
        dataKeyField: "key",
        dataCoordType: "space",
        dataFilterMode: "direct-judgment",
        dataFilterEnabled: true,
        "filter-table-field": "visible",
        "filter-table-field-condition": "=",
        "filter-table-field-value": "true",
        dataChildOverrides: {
          "dev-1": { emitting: false, rotationDeg: [15, 30, 0], followMeshId: "mesh-other" },
        },
        ownDataJson: JSON.stringify([
          { pos: "10,2,5", name: "点A", key: "dev-1", visible: "true" },
          { pos: "0,0,0", name: "点B", key: "dev-2", visible: "false" },
          { pos: [4, 6, -3], name: "点C", key: "dev-3", visible: "true" },
        ]),
      },
    }
    const freeRes = createChildParticleNode({
      parentManager: mgrNode,
      scene: created.nextScene,
      center: [1, 2, 3],
      size: [1, 1, 1],
      makeId: () => `free-${seq++}`,
      buildLayer: buildStubLayer,
    })
    const freeChild: TwinSceneNode = {
      ...freeRes.childNode,
      rotationDeg: [0, 45, 0],
    }
    const nodes: TwinSceneNode[] = [
      ...created.nextScene.nodes!.filter((n) => n.id !== mgrNode.id),
      mgrNode,
      freeChild,
    ]

    // 1. syncParticleChildrenFromManager updates manual free child from manager without overwriting its own transform/emitting
    const syncedNodes = syncParticleChildrenFromManager(
      nodes.map((n) =>
        n.id === mgrNode.id
          ? { ...n, props: { ...n.props, "body:1:coneAngle": 77 } }
          : n,
      ),
      mgrNode.id,
    )
    const syncedChild = syncedNodes.find((n) => n.id === freeChild.id)!
    assert.equal(syncedChild.props?.["body:1:coneAngle"], 77)
    assert.deepEqual(syncedChild.position, [1, 2, 3])
    assert.deepEqual(syncedChild.rotationDeg, [0, 45, 0])

    // 2. 数据粒子层 runtime binding generates undeletable `particle-data` nodes with direct-judgment filtering + overrides
    const sceneSpace: EditableScene = {
      ...base,
      nodes: syncedNodes,
    }
    const docSpace: TwinSceneDocument = {
      schemaVersion: 2,
      sceneSettings: createDefaultTwinSceneSettings(),
      nodes: syncedNodes,
    }
    assert.equal(boardHasTwinBindings(docSpace), true)
    const bound = applyTwinDataBindings(docSpace, {
      resolvedTablesBySourceId: new Map(),
    })
    const boundNodes = bound.doc.nodes ?? []
    const boundScene: EditableScene = { ...sceneSpace, nodes: boundNodes }
    const dataChildren = boundNodes.filter(
      (n) => n.parentId === mgrNode.id && n.props?.particleRole === "particle-data",
    )
    assert.equal(dataChildren.length, 2, "visible:false row filtered out by direct-judgment")
    assert.equal(dataChildren[0]!.name, "点A")
    assert.deepEqual(dataChildren[0]!.position, [10, 5, 2])
    assert.deepEqual(dataChildren[0]!.rotationDeg, [15, 30, 0])
    assert.equal(dataChildren[0]!.props?.emitting, false, "emitting override")
    assert.equal(dataChildren[0]!.props?.followMeshId, "mesh-other", "followMeshId override")
    assert.equal(dataChildren[0]!.props?.canRemove, false, "canRemove flag")
    assert.equal(isParticleManagerNode(dataChildren[0]!), false, "isParticleManagerNode false on particle-data")
    assert.equal(canDeleteTwinNode(dataChildren[0]!, null, boundNodes), false, "canDeleteTwinNode false on particle-data")
    assert.deepEqual(
      getSceneTargetGizmoModes(boundScene, { kind: "node", id: dataChildren[0]!.id }),
      [],
    )
    assert.deepEqual(dataChildren[1]!.position, [4, -3, 6])

    // lonLat coordinate mode projects around worldOrigin ENU meters
    const mgrLonLat: TwinSceneNode = {
      ...mgrNode,
      props: {
        ...mgrNode.props,
        dataCoordType: "lonLat",
        dataFilterMode: "none",
        dataFilterEnabled: false,
        ownDataJson: JSON.stringify([
          { pos: "120.151,30.28,12", name: "经纬点", key: "ll-1" },
        ]),
      },
    }
    const docLonLat: TwinSceneDocument = {
      schemaVersion: 2,
      sceneSettings: {
        ...createDefaultTwinSceneSettings(),
        worldOrigin: { lon: 120.15, lat: 30.28, alt: 0, adaptive: false },
      },
      nodes: [mgrLonLat],
    }
    const boundLonLat = applyTwinDataBindings(docLonLat, {
      resolvedTablesBySourceId: new Map(),
    })
    const llChild = (boundLonLat.doc.nodes ?? []).find(
      (n) => n.props?.particleRole === "particle-data",
    )!
    const llPos = llChild.position!
    assert.ok(
      llPos[0] > 80 && llPos[0] < 120,
      `east meters ~96, got ${llPos[0]}`,
    )
    assert.ok(
      Math.abs(llPos[1] - 12) < 1e-2,
      `ENU alt should match WGS84 ~12m, got ${llPos[1]}`,
    )

    // 3. EffectNodeInspector & InspectorPanel SSR for list layout, rampColorSteps, emitMode, particle-data child
    const mgrHtml = renderToStaticMarkup(
      React.createElement(
        TooltipProvider,
        null,
        React.createElement(EffectNodeInspector, {
          node: mgrNode,
          allNodes: syncedNodes,
          onPatchNode: noop,
        }),
      ),
    )
    assert.ok(mgrHtml.includes("发射模式"))
    assert.ok(mgrHtml.includes("单次发射数量"))
    assert.ok(mgrHtml.includes("梯度渐变"))
    assert.ok(mgrHtml.includes("aria-label=\"复制"))
    assert.ok(mgrHtml.includes("噪点贴图类型"))

    const dataChildHtml = renderToStaticMarkup(
      React.createElement(
        TooltipProvider,
        null,
        React.createElement(EffectNodeInspector, {
          node: dataChildren[0]!,
          allNodes: boundNodes,
          onPatchNode: noop,
        }),
      ),
    )
    assert.ok(dataChildHtml.includes("子组件 | v4.7.14"))
    assert.ok(dataChildHtml.includes("跟随物体"))

    const dataPanelOnChild = renderToStaticMarkup(
      React.createElement(
        TooltipProvider,
        null,
        React.createElement(InspectorPanel, {
          boardName: "粒子数据",
          scene: { ...base, nodes: boundNodes },
          settings: DEFAULT_BOARD_SETTINGS,
          selectedLayer: null,
          activeTab: "data",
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
          selectedTwinTarget: { kind: "node", id: dataChildren[0]!.id },
          isTwinEditMode: true,
        }),
      ),
    )
    assert.equal(dataPanelOnChild.includes("数据粒子层"), false, "dataPanelOnChild hides 数据粒子层")

    // 4. FlatBuffers DTCD roundtrip preserves particle parity fields
    const { snapshot } = serializeCanvasDocument({
      mode: "editor",
      activeBoard: {
        id: "b-ps-rt",
        name: "粒子roundtrip",
        scene: { ...base, nodes: [mgrNode] },
      },
    })
    const decoded = decodeCanvasDocumentToBoard(snapshot)
    const decMgr = decoded?.scene.nodes?.find((n) => n.id === mgrNode.id)
    assert.ok(decMgr)
    assert.deepEqual(decMgr.props?.rampColorSteps, ["0.0|#ff0000ff", "1.0|#0000ffff"])
    assert.equal(decMgr.props?.noiseType, "procedural")
    assert.equal(decMgr.props?.noiseBrightness, 0.5)
    assert.equal(decMgr.props?.noiseOctaves, 4)
    assert.equal(decMgr.props?.noisePersistence, 0.2)
    assert.equal(decMgr.props?.noiseAnimationSpeed, 1)
    assert.deepEqual(decMgr.props?.spriteCell, [128, 128])
    assert.equal(decMgr.props?.emitMode, "only-once")
    assert.equal(readParticleBodiesFromProps(decMgr.props)[0]!.emitMode, "once")
    assert.equal(decMgr.props?.manualEmitCount, 80)
    assert.equal(decMgr.props?.preWarmStepOffset, 2)
    assert.deepEqual(decMgr.props?.dataChildOverrides, {
      "dev-1": { emitting: false, rotationDeg: [15, 30, 0], followMeshId: "mesh-other" },
    })

    // 5. `readParticleBodiesFromProps` keeps body 2 isolated from body 1 optional flags
    const twoBodyProps = writeParticleBodiesToProps(undefined, [
      createDefaultParticleBody(0, {
        noiseType: "procedural",
        useRampGradient: true,
        emitMode: "once",
      }),
      createDefaultParticleBody(1, { emitMode: "continuous" }),
    ])
    delete twoBodyProps["body:2:noiseType"]
    delete twoBodyProps["body:2:useRampGradient"]
    const parsedBodies = readParticleBodiesFromProps(twoBodyProps)
    assert.equal(parsedBodies[0]!.noiseType, "procedural")
    assert.equal(parsedBodies[1]!.noiseType, "none")
    assert.equal(parsedBodies[1]!.useRampGradient, false)

    // 6. Direct `reset-particle` targeting a `particle-data` child survives `applyTwinDataBindings`
    const resetRes = applyTwin3dFxActionToBoardScene(
      { nodes: boundNodes },
      "reset-particle",
      { target: dataChildren[0]!.id },
    )
    assert.equal(resetRes.changed, true)
    const afterResetBind = applyTwinDataBindings(
      { ...docSpace, nodes: resetRes.scene.nodes },
      { resolvedTablesBySourceId: new Map() },
    )
    const reboundChild = (afterResetBind.doc.nodes ?? []).find(
      (n) => n.id === dataChildren[0]!.id,
    )!
    assert.equal(reboundChild.props?.emitting, true)
    assert.equal(reboundChild.visible, true)
    assert.equal(reboundChild.props?.fxTriggerAction, "reset-particle")
    assert.ok(Number(reboundChild.props?.particleResetRevision ?? 0) >= 1)

    // 7. Wire encoding clamps out-of-range ENU positions (> MAX_CAMERA_POS) and zero scale so
    // switching `坐标类型` with space data does not violate `twin_v2_codec` bounds.
    const farLonLatDoc = {
      ...docSpace,
      nodes: [
        {
          ...mgrNode,
          id: "mgr-far",
          props: {
            ...mgrNode.props,
            dataCoordType: "lonLat",
            dataFilterMode: "none",
            dataFilterEnabled: false,
            ownDataJson: JSON.stringify([{ pos: "2,1,0", name: "点Far", key: "k-far" }]),
          },
        },
      ],
    }
    const farBound = applyTwinDataBindings(farLonLatDoc, { resolvedTablesBySourceId: new Map() })
    const farChild = (farBound.doc.nodes ?? []).find((n) => n.id.includes("__data__k-far"))
    assert.ok(farChild)
    assert.ok(Math.abs(farChild.position?.[0] ?? 0) > 1_000_000)
    const { snapshot: farSnap } = serializeCanvasDocument({
      mode: "editor",
      activeBoard: {
        id: "b-far-clamp",
        name: "farClamp",
        scene: {
          ...farBound.doc,
          nodes: (farBound.doc.nodes ?? []).map((n) =>
            n.id === farChild.id ? { ...n, scale: [0, 0, 0] } : n,
          ),
        },
      },
    })
    const decFar = decodeCanvasDocumentToBoard(farSnap)
    const decFarChild = decFar?.scene.nodes?.find((n) => n.id === farChild.id)
    assert.ok(decFarChild)
    assert.ok((decFarChild.position ?? []).every((v) => Math.abs(v) <= 1_000_000))
    assert.ok((decFarChild.scale ?? []).every((v) => v !== 0 && Math.abs(v) <= 1_000_000))
  })
})
