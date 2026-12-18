import assert from "node:assert/strict"
import { describe, it } from "node:test"
import React from "react"
import { renderToStaticMarkup } from "react-dom/server"
import { Builder } from "flatbuffers"
import { TooltipProvider } from "../components/ui/tooltip"
import {
  CanvasEventSnapshot,
  EventKind,
} from "../lib/generated/canvas-event/canvas_event"
import {
  InspectorPanel,
  TWIN_3D_ACTION_ITEMS,
  TWIN_3D_BASE_TRIGGERS,
  TWIN_3D_CAMERA_TRIGGERS,
  TWIN_3D_PRIMITIVE_TRIGGERS,
  getTwin3dTriggerOptions,
  mergeScopedTwinRules,
  scopeTwinRulesForTarget,
} from "../components/InspectorPanel"
import { LayerList } from "../components/LayerList"
import { TwinFxViewportToolbar } from "../components/TwinFxViewportToolbar"
import {
  cancelEditorViewportDelayTimers,
  dispatchEditorViewport3dDtevEvent,
} from "../components/EditorViewport"
import {
  createPublished3dDtevDispatcher,
  matchTwin3dInteractionRules,
} from "../charts/publishedBoard"
import {
  TwinNodeInspector,
  applyCameraOptionPatch,
  applyNodeSchemaOptionPatch,
  defaultThirdPersonColliderSize,
  findCameraMetaNode,
  twinCameraToOptions,
  twinNodeToSchemaOptions,
  upsertCameraMetaProps,
} from "../components/inspector/TwinNodeInspector"
import {
  getTwinCameraManualUrl,
  isKitOptionVisible,
  kitPieceOptionDefinitionsFor,
} from "../kits/optionSchema"
import {
  LayerInteractions,
  computeObjectFocusCameraPose,
  parseCameraActionTarget,
  parseFocusObjectActionTarget,
  twinInteractionRuleToLayerRule,
} from "../lib/layerInteractions"
import {
  DEFAULT_BOARD_SETTINGS,
  createDefaultTwinScene,
  type EditableLayer,
  type EditableScene,
  type Twin3DPreset,
} from "../lib/editorTypes"
import { TWIN_3D_PRESETS } from "../lib/twin3dCatalog"
import { buildTwinFxOrSceneCreationResult } from "../lib/twinFxSceneAuthoring"
import {
  TwinCanvasHost,
  decodeCanvasEvent,
  executeChartInteractionAction,
  serializeCanvasDocument,
  type ChartInteractionCallbacks,
} from "../lib/twinRenderer"
import {
  createDefaultTwinCamera,
  createDefaultTwinSceneSettings,
  createDefaultTwinSkySettings,
  type TwinCameraDef,
  type TwinSceneDocument,
  type TwinSceneNode,
} from "../lib/twinSceneTypes"
import { decodeCanvasDocumentToBoard } from "../lib/twinSceneWire"

const noop = () => {}

function makeIdFactory() {
  let i = 0
  return () => {
    i += 1
    return `id-${i}`
  }
}

function makeBaseScene(): EditableScene {
  const base = createDefaultTwinScene("3d-whaletwin")
  return {
    schemaVersion: 2,
    view: "scene",
    background: "#131820",
    cuboids: [],
    cameras: base.cameras ?? [createDefaultTwinCamera()],
    materials: base.materials ?? [],
    nodes: base.nodes ?? [],
    sceneSettings: base.sceneSettings ?? createDefaultTwinSceneSettings(),
    sky: base.sky ?? createDefaultTwinSkySettings(),
  }
}

function buildTestLayer(args: {
  id: string
  name: string
  center: [number, number, number]
  size: [number, number, number]
  materialId?: string
  nodeExt?: Record<string, unknown>
}): EditableLayer {
  return {
    id: args.id,
    name: args.name,
    category: "3d",
    center: args.center,
    size: args.size,
    color: [0.5, 0.7, 0.9],
    materialId: args.materialId,
    nodeExt: args.nodeExt,
  }
}

describe("ShanHaiBi v4.7.14 Camera, Distance & Frustum 1:1 Parity", () => {
  it("omits external camera documentation URLs and defines 9 场景 > 相机 presets", () => {
    for (const kind of [
      "arcRotate",
      "follow",
      "walk",
      "fps",
      "thirdPerson",
      "distance-check",
      "frustum-check",
    ]) {
      assert.equal(getTwinCameraManualUrl(kind), "")
    }

    const cameraPresets = TWIN_3D_PRESETS.filter(
      (p) => p.twinCategory === "scene" && p.subCategory === "相机",
    )
    assert.equal(cameraPresets.length, 9)
    assert.ok(cameraPresets.some((p) => p.name === "鸟瞰相机"))
    assert.ok(cameraPresets.some((p) => p.name === "跟随相机"))
    assert.ok(cameraPresets.some((p) => p.name === "漫游相机"))
    assert.ok(cameraPresets.some((p) => p.name === "第一人称相机"))
    assert.ok(cameraPresets.some((p) => p.name === "机器人(第3人称)"))
    assert.equal(
      cameraPresets.filter((p) => p.cameraPreset?.kind === "thirdPerson").length,
      5,
    )
  })

  it("enforces all 5 camera schemas, walk-patrol child authoring, collider helper, and 获取当前视角", () => {
    const uniqueOrderedGroups = (defs: ReturnType<typeof kitPieceOptionDefinitionsFor>) => {
      const seen: string[] = []
      for (const d of defs) {
        if (!d.hidden && !seen.includes(d.group)) seen.push(d.group)
      }
      return seen
    }

    const arcDefs = kitPieceOptionDefinitionsFor("arc-rotate-camera")
    assert.deepEqual(uniqueOrderedGroups(arcDefs), [
      "基础设置",
      "视角设置",
      "相机控制",
      "轻3D",
      "空间位置检测",
    ])
    assert.ok(arcDefs.some((d) => d.key === "z-distance" && d.label === "Z轴距离"))
    assert.ok(
      arcDefs.some(
        (d) =>
          d.key === "camera-mode" &&
          d.label === "选择视图" &&
          d.options?.some((o) => o.label === "透视视图") &&
          d.options?.some((o) => o.label === "正交视图"),
      ),
    )
    assert.ok(arcDefs.some((d) => d.key === "fov" && d.label === "视角大小" && d.min === 0.01 && d.max === 2.8))

    const followDefs = kitPieceOptionDefinitionsFor("follow-camera")
    assert.deepEqual(uniqueOrderedGroups(followDefs), [
      "基础设置",
      "视角设置",
      "控制设置",
      "空间位置检测",
    ])
    assert.ok(followDefs.some((d) => d.key === "view-size" && d.label === "视角大小" && d.defaultValue === 0.8))
    assert.ok(followDefs.some((d) => d.key === "follow-target-select" && d.label === "跟随目标"))
    assert.ok(followDefs.some((d) => d.key === "follow-distance" && d.label === "目标距离" && d.defaultValue === 10))
    assert.ok(followDefs.some((d) => d.key === "sync-target-rotation" && d.label === "同步目标朝向" && d.defaultValue === false))
    assert.ok(followDefs.some((d) => d.key === "follow-height-offset" && d.label === "上下偏移" && d.defaultValue === 10))
    assert.ok(followDefs.some((d) => d.key === "follow-rotation" && d.label === "左右旋转" && d.defaultValue === 180))
    assert.ok(followDefs.some((d) => d.key === "wheelPrecision" && d.label === "鼠标滚动速度" && d.defaultValue === 5))
    assert.ok(followDefs.some((d) => d.key === "panning-speed" && d.label === "鼠标平移灵敏度" && d.defaultValue === 1))
    assert.equal(followDefs.some((d) => d.group === "轻3D"), false)
    assert.equal(followDefs.some((d) => d.key === "fast3d-index"), false)
    assert.equal(followDefs.some((d) => d.key === "light3d-prerender-url"), false)

    for (const schemaName of [
      "arc-rotate-camera",
      "follow-camera",
      "walk-camera",
      "fps-camera",
      "third-person-camera",
    ] as const) {
      const defs = kitPieceOptionDefinitionsFor(schemaName)
      for (const d of defs) {
        assert.ok(
          !/^[a-z0-9_.\s-]+$/i.test(d.group),
          `expected localized Chinese group on ${schemaName}.${d.key}, got ${d.group}`,
        )
      }
    }
    const walkDefs = kitPieceOptionDefinitionsFor("walk-camera")
    assert.deepEqual(uniqueOrderedGroups(walkDefs), [
      "基础设置",
      "视角设置",
      "轻3D",
      "空间位置检测",
      "巡视路径",
    ])
    assert.ok(walkDefs.some((d) => d.key === "walk-path" && d.label === "巡视路径"))
    assert.ok(walkDefs.some((d) => d.key === "patrol-playing" && d.label === "播放巡视动画"))
    assert.ok(walkDefs.some((d) => d.key === "patrol-loop" && d.label === "循环巡视"))
    assert.ok(walkDefs.some((d) => d.key === "sync-rotation" && d.label === "跟随路径旋转"))
    assert.ok(walkDefs.some((d) => d.key === "gravity" && d.label === "受到重力" && d.defaultValue === false))
    assert.ok(walkDefs.some((d) => d.key === "pointer-lock" && d.label === "移动锁定鼠标" && d.defaultValue === false))
    assert.ok(walkDefs.some((d) => d.key === "wheel-fov" && d.label === "滚轮控制FOV"))

    const fpsDefs = kitPieceOptionDefinitionsFor("fps-camera")
    assert.deepEqual(uniqueOrderedGroups(fpsDefs), [
      "基础设置",
      "视角设置",
      "轻3D",
      "空间位置检测",
    ])
    assert.ok(fpsDefs.some((d) => d.key === "enable-jumping" && d.label === "空格跳跃" && d.defaultValue === true))
    assert.ok(fpsDefs.some((d) => d.key === "camera-mode" && d.label === "选择视图"))
    assert.ok(fpsDefs.some((d) => d.key === "fov" && d.label === "视角大小" && d.defaultValue === 0.8))
    assert.ok(fpsDefs.some((d) => d.key === "sync-rotation" && d.label === "跟随路径旋转"))
    assert.equal(fpsDefs.some((d) => d.key === "gravity"), false)
    assert.equal(fpsDefs.some((d) => d.key === "wheel-fov"), false)

    const thirdDefs = kitPieceOptionDefinitionsFor("third-person-camera")
    assert.deepEqual(uniqueOrderedGroups(thirdDefs), [
      "基础设置",
      "模型",
      "轻3D",
      "空间位置检测",
    ])
    assert.ok(thirdDefs.some((d) => d.key === "vertical-angular-speed" && d.label === "竖直旋转速度"))
    assert.ok(thirdDefs.some((d) => d.key === "radial-lock" && d.label === "径向锁定"))
    assert.ok(thirdDefs.some((d) => d.key === "focus-offset" && d.label === "聚焦点偏移"))
    assert.ok(thirdDefs.some((d) => d.key === "collider-offset" && d.label === "碰撞检测偏移"))
    assert.ok(thirdDefs.some((d) => d.key === "speed" && d.label === "移动速度" && d.defaultValue === 2.3))

    assert.deepEqual(defaultThirdPersonColliderSize("robot"), [0.4, 2.0, 0.4])
    assert.deepEqual(defaultThirdPersonColliderSize("ambulance"), [5.495, 2.426, 5.495])
    assert.deepEqual(defaultThirdPersonColliderSize("sedan-black"), [4.955, 1.433, 4.955])
    assert.deepEqual(defaultThirdPersonColliderSize("balloon"), [17.171, 21.755, 17.171])
    assert.deepEqual(defaultThirdPersonColliderSize("staff"), [0.378, 1.809, 0.378])

    let cam: TwinCameraDef = { ...createDefaultTwinCamera(), id: "cam-follow-1", kind: "follow" }
    cam = applyCameraOptionPatch(cam, "view-size", 2.5)
    assert.equal(cam.viewSize, 2.5)
    const metaNodes = upsertCameraMetaProps([], cam.id, { syncTargetRotation: false })
    const optsWithMeta = twinCameraToOptions(cam, findCameraMetaNode(metaNodes, cam.id))
    assert.equal(optsWithMeta["view-size"], 2.5)
    assert.equal(optsWithMeta["sync-target-rotation"], false)

    const baseScene = makeBaseScene()
    const walkCam: TwinCameraDef = {
      ...createDefaultTwinCamera(),
      id: "cam-walk-1",
      name: "漫游相机",
      kind: "walk",
      speed: 6,
    }
    const pathAnimPreset = TWIN_3D_PRESETS.find((p) => p.nodeKind === "pathAnimation") as Twin3DPreset
    const patrolRes = buildTwinFxOrSceneCreationResult({
      scene: { ...baseScene, cameras: [baseScene.cameras![0]!, walkCam] },
      preset: pathAnimPreset,
      selectedTwinTarget: { kind: "camera", id: "cam-walk-1" },
      selectedIds: [],
      size: [2, 2, 2],
      center: [0, 0, 0],
      interactiveClick: false,
      defaultCameraPose: { position: [10, 8, 10], target: [0, 0, 0] },
      makeId: makeIdFactory(),
      buildLayer: buildTestLayer,
    })
    assert.equal(patrolRes.ok, true)
    if (patrolRes.ok) {
      const patrolChild = (patrolRes.nextScene.nodes ?? []).find(
        (n) => n.id === "patrol-cam-walk-1",
      )
      assert.ok(patrolChild)
      assert.equal(patrolChild.name, "巡视动画")
      assert.equal(patrolChild.props?.kitPieceType, "walk-patrol")
      assert.equal(patrolChild.props?.cameraId, "cam-walk-1")

      const patrolHtml = renderToStaticMarkup(
        React.createElement(
          TooltipProvider,
          null,
          React.createElement(TwinNodeInspector, {
            scene: { ...patrolRes.nextScene, schemaVersion: 2 } as TwinSceneDocument,
            selectedTarget: { kind: "node", id: patrolChild.id },
            selectedLayer: null,
            onSelectTarget: noop,
            onUpdateScene: noop,
            onDeleteTarget: noop,
          }),
        ),
      )
      assert.ok(patrolHtml.includes("巡视动画"))
      assert.ok(patrolHtml.includes("播放动画"))
      assert.ok(patrolHtml.includes("循环播放"))
      assert.ok(patrolHtml.includes("播放速度"))
      assert.ok(patrolHtml.includes("总帧数"))
      assert.ok(patrolHtml.includes("起始帧数"))
      assert.ok(patrolHtml.includes("结束帧数"))
      assert.ok(patrolHtml.includes("跟随路径旋转"))
    }

    const arcCam: TwinCameraDef = {
      ...createDefaultTwinCamera(),
      id: "cam-arc-test",
      name: "鸟瞰相机",
      kind: "arcRotate",
      presets: [
        {
          id: "preset-1",
          name: "总览视角",
          position: [20, 15, 20],
          target: [0, 0, 0],
          durationSec: 0.8,
          fov: 45,
        },
      ],
    }
    const arcHtml = renderToStaticMarkup(
      React.createElement(
        TooltipProvider,
        null,
        React.createElement(TwinNodeInspector, {
          scene: { ...baseScene, schemaVersion: 2, cameras: [arcCam] } as TwinSceneDocument,
          selectedTarget: { kind: "camera", id: arcCam.id },
          selectedLayer: null,
          onSelectTarget: noop,
          onUpdateScene: noop,
        }),
      ),
    )
    assert.ok(arcHtml.includes("添加预设视角"))
    assert.ok(arcHtml.includes("获取当前视角"))
    assert.ok(arcHtml.includes("当前视角"))
    assert.equal(arcHtml.includes("查看官方文档"), false)

    const followHtml = renderToStaticMarkup(
      React.createElement(
        TooltipProvider,
        null,
        React.createElement(TwinNodeInspector, {
          scene: { ...baseScene, schemaVersion: 2, cameras: [arcCam, cam] } as TwinSceneDocument,
          selectedTarget: { kind: "camera", id: cam.id },
          selectedLayer: null,
          onSelectTarget: noop,
          onUpdateScene: noop,
        }),
      ),
    )
    assert.equal(followHtml.includes("添加预设视角"), false)
    assert.ok(followHtml.includes("目标距离"))
    assert.ok(followHtml.includes("上下偏移"))

    const thirdCam: TwinCameraDef = {
      ...createDefaultTwinCamera(),
      id: "cam-third-1",
      name: "机器人",
      kind: "thirdPerson",
      presetAvatar: "robot",
      collision: { enabled: true, size: [0.4, 2.0, 0.4], gravity: true, jump: true },
    }
    const thirdHtml = renderToStaticMarkup(
      React.createElement(
        TooltipProvider,
        null,
        React.createElement(TwinNodeInspector, {
          scene: { ...baseScene, schemaVersion: 2, cameras: [arcCam, thirdCam] } as TwinSceneDocument,
          selectedTarget: { kind: "camera", id: thirdCam.id },
          selectedLayer: null,
          onSelectTarget: noop,
          onUpdateScene: noop,
        }),
      ),
    )
    assert.ok(thirdHtml.includes("自动更新碰撞检测大小"))
    assert.ok(thirdHtml.includes("竖直旋转速度"))
  })

  it("enforces LayerList main-camera protection, non-main visibility/lock, walk-patrol child row, and hides internal meta nodes", () => {
    const mainCam: TwinCameraDef = {
      ...createDefaultTwinCamera(),
      id: "cam-main",
      name: "鸟瞰相机",
      kind: "arcRotate",
    }
    const walkCam: TwinCameraDef = {
      ...createDefaultTwinCamera(),
      id: "cam-walk-2",
      name: "漫游相机 2",
      kind: "walk",
      walkPath: [
        [0, 2, 0],
        [10, 2, 0],
      ],
    }
    const twinScene: TwinSceneDocument = {
      schemaVersion: 2,
      cuboids: [],
      cameras: [mainCam, walkCam],
      materials: [],
      nodes: [
        {
          id: "__cam_meta_cam-walk-2",
          kind: "transformGroup",
          name: "HIDDEN_META_DO_NOT_SHOW",
          visible: false,
          selectable: false,
          props: { locked: true, syncRotation: false },
        },
        {
          id: "patrol-cam-walk-2",
          kind: "pathAnimation",
          name: "巡视动画",
          visible: true,
          selectable: false,
          props: { kitPieceType: "walk-patrol", cameraId: "cam-walk-2" },
        },
      ],
      sceneSettings: {
        ...createDefaultTwinSceneSettings(),
        mainCameraId: "cam-main",
      },
      sky: createDefaultTwinSkySettings(),
    }

    const html = renderToStaticMarkup(
      React.createElement(LayerList, {
        layers: [],
        board: false,
        isTwinEditMode: true,
        twinScene,
        selectedTwinTarget: { kind: "camera", id: "cam-main" },
        onSelect: noop,
        onUpdate: noop,
        onDuplicate: noop,
        onRemove: noop,
        onMove: noop,
        onUpdateTwinScene: noop,
        onDeleteTwinTarget: noop,
      }),
    )

    assert.equal(html.includes("HIDDEN_META_DO_NOT_SHOW"), false)
    assert.ok(html.includes("巡视动画"))
    const lockButtonMatches = html.match(/aria-label="(?:锁定相机|解锁相机)"/g) ?? []
    const hideButtonMatches = html.match(/aria-label="(?:隐藏相机|显示相机)"/g) ?? []
    assert.equal(lockButtonMatches.length, 1)
    assert.equal(hideButtonMatches.length, 1)
  })

  it("populates 3-part 空间位置检测 on shapes vs distance-only on glTF models and patches props accurately", () => {
    const boxDefs = kitPieceOptionDefinitionsFor("box")
    assert.ok(boxDefs.some((d) => d.key === "camera-distance-check" && d.group === "空间位置检测"))
    assert.ok(boxDefs.some((d) => d.key === "always-select-as-active-mesh" && d.label === "画面外也渲染"))
    assert.ok(boxDefs.some((d) => d.key === "camera-frustum-check" && d.label === "相机视锥关系"))
    assert.ok(boxDefs.some((d) => d.key === "check-frustum-camera" && d.label === "检测相机"))
    assert.ok(boxDefs.some((d) => d.key === "camera-enter-check" && d.label === "相机进入检测"))
    assert.ok(boxDefs.some((d) => d.key === "hide-inside-when-outside" && d.label === "在外隐藏内部"))
    assert.ok(boxDefs.some((d) => d.key === "hide-outside-when-inside" && d.label === "在内隐藏外部"))

    const gltfDefs = kitPieceOptionDefinitionsFor("gltf")
    assert.ok(gltfDefs.some((d) => d.key === "camera-distance-check"))
    assert.ok(gltfDefs.some((d) => d.key === "always-select-as-active-mesh"))
    assert.equal(gltfDefs.some((d) => d.key === "camera-frustum-check"), false)
    assert.equal(gltfDefs.some((d) => d.key === "camera-enter-check"), false)

    let boxNode: TwinSceneNode = {
      id: "box-spatial-1",
      kind: "primitive",
      name: "触发盒",
      visible: true,
      props: { kitPieceType: "box" },
    }
    boxNode = applyNodeSchemaOptionPatch(boxNode, "camera-frustum-check", true)
    boxNode = applyNodeSchemaOptionPatch(boxNode, "check-frustum-camera", "cam-aux")
    boxNode = applyNodeSchemaOptionPatch(boxNode, "always-select-as-active-mesh", true)
    boxNode = applyNodeSchemaOptionPatch(boxNode, "camera-enter-check", true)
    assert.equal(boxNode.props?.["room-inside-culling"], false)
    assert.equal(boxNode.props?.["room-outside-culling"], false)
    assert.equal(boxNode.props?.["room-sky-culling"], false)
    assert.equal(boxNode.props?.["room-foliage-culling"], false)
    boxNode = applyNodeSchemaOptionPatch(boxNode, "hide-inside-when-outside", true)
    assert.equal(boxNode.props?.["room-inside-culling"], true)
    assert.equal(boxNode.props?.["room-outside-culling"], false)
    assert.equal(boxNode.props?.["room-sky-culling"], false)
    boxNode = applyNodeSchemaOptionPatch(boxNode, "hide-outside-when-inside", true)
    assert.equal(boxNode.props?.["room-outside-culling"], true)
    assert.equal(boxNode.frustumCheck, true)
    assert.equal(boxNode.props?.["check-frustum-camera"], "cam-aux")
    assert.equal(boxNode.props?.["always-select-as-active-mesh"], true)
    assert.equal(boxNode.props?.["camera-enter-check"], true)
    assert.equal(boxNode.props?.["hide-inside-when-outside"], true)
    assert.equal(boxNode.props?.["hide-outside-when-inside"], true)

    const opts = twinNodeToSchemaOptions(boxNode)
    assert.equal(opts["camera-frustum-check"], true)
    assert.equal(opts["check-frustum-camera"], "cam-aux")
    assert.equal(opts["always-select-as-active-mesh"], true)
    assert.equal(opts["camera-enter-check"], true)
    assert.equal(opts["hide-inside-when-outside"], true)
    assert.equal(opts["hide-outside-when-inside"], true)

    for (const camPieceType of [
      "arc-rotate-camera",
      "follow-camera",
      "walk-camera",
      "fps-camera",
      "third-person-camera",
    ]) {
      const camDefs = kitPieceOptionDefinitionsFor(camPieceType)
      const camDefsMap = new Map(camDefs.map((d) => [d.key, d]))
      const checkCamDef = camDefsMap.get("check-camera")
      assert.ok(checkCamDef, `${camPieceType} must define check-camera`)
      assert.equal(
        isKitOptionVisible(checkCamDef, { "camera-distance-check": true }, camDefsMap),
        false,
        `${camPieceType} must keep check-camera hidden`,
      )
    }
    const followDefs = kitPieceOptionDefinitionsFor("follow-camera")
    const followDefsMap = new Map(followDefs.map((d) => [d.key, d]))
    for (const key of [
      "follow-height-offset",
      "follow-height-limit-enabled",
      "follow-height-offset-limits",
      "follow-rotation",
      "follow-rotation-limit-enabled",
      "follow-rotation-limits",
    ]) {
      const d = followDefsMap.get(key)
      assert.ok(d, `follow-camera must define ${key}`)
      assert.equal(
        isKitOptionVisible(
          d,
          {
            "sync-target-rotation": true,
            "follow-height-limit-enabled": true,
            "follow-rotation-limit-enabled": true,
          },
          followDefsMap,
        ),
        false,
        `follow-camera must hide ${key} when sync-target-rotation is true`,
      )
    }

    let gltfNode: TwinSceneNode = {
      id: "gltf-1",
      kind: "gltfModel",
      name: "建筑模型",
      visible: true,
    }
    gltfNode = applyNodeSchemaOptionPatch(gltfNode, "camera-frustum-check", true)
    assert.equal(gltfNode.frustumCheck, false)
  })

  it("wires official triggers/actions, computeObjectFocusCameraPose, InspectorPanel metadata, and DTCD FlatBuffers roundtrip", () => {
    assert.equal(TWIN_3D_BASE_TRIGGERS.find((t) => t.value === "distanceNear")?.label, "距离检测对象靠近时")
    assert.equal(TWIN_3D_BASE_TRIGGERS.find((t) => t.value === "distanceFar")?.label, "距离检测对象远离时")
    assert.equal(
      TWIN_3D_PRIMITIVE_TRIGGERS.find((t) => t.value === "frustumEnter")?.label,
      "当前物体进入相机可视范围",
    )
    assert.equal(
      TWIN_3D_PRIMITIVE_TRIGGERS.find((t) => t.value === "frustumExit")?.label,
      "当前物体离开相机可视范围",
    )
    assert.equal(
      TWIN_3D_CAMERA_TRIGGERS.find((t) => t.value === "cameraFocusNearVertical")?.label,
      "垂直方向靠近焦点时",
    )
    assert.equal(
      TWIN_3D_CAMERA_TRIGGERS.find((t) => t.value === "cameraFocusFarVertical")?.label,
      "垂直方向远离焦点时",
    )
    assert.ok(TWIN_3D_ACTION_ITEMS.some((a) => a.value === "camera-preset-flyto" && a.label === "视角变换动画"))
    assert.ok(TWIN_3D_ACTION_ITEMS.some((a) => a.value === "focus-object-view" && a.label === "切换到物体视角"))

    const camTriggers = getTwin3dTriggerOptions(undefined, [], { kind: "camera", id: "cam-main" })
    assert.deepEqual(
      camTriggers.map((t) => t.value),
      ["cameraFocusNearVertical", "cameraFocusFarVertical", "custom-event"],
    )

    const focusPose = computeObjectFocusCameraPose(
      { position: [20, 4, -10], scale: [10, 4, 10] },
      { position: [30, 14, 0], target: [20, 4, -10] },
    )
    assert.deepEqual(focusPose.target, [20, 4, -10])
    const dist = Math.hypot(
      focusPose.position[0] - focusPose.target[0],
      focusPose.position[1] - focusPose.target[1],
      focusPose.position[2] - focusPose.target[2],
    )
    assert.ok(dist >= 29.9 && dist <= 30.1, `expected focus distance ~30 (3x extent), got ${dist}`)

    const calls: string[] = []
    const cb: ChartInteractionCallbacks = {
      switchCamera: (cameraId, presetId, durationSec) => {
        calls.push(`cam:${cameraId}:${presetId ?? ""}:${durationSec ?? ""}`)
      },
      focusObjectView: (slotId, nodeId, durationSec) => {
        calls.push(`focus:${slotId}:${nodeId}:${durationSec ?? ""}`)
      },
    }
    executeChartInteractionAction(
      {
        id: "r-flyto",
        enabled: true,
        trigger: "objectClick",
        action: "camera-preset-flyto",
        target: "cam-main",
        actionPayload: JSON.stringify({ cameraId: "cam-main", presetId: "p-1", durationSec: 1.5 }),
        order: "parallel",
        delayMs: 0,
      },
      { layerId: "scene", seriesIndex: 0, dataIndex: 0, category: "box-1" },
      cb,
    )
    executeChartInteractionAction(
      {
        id: "r-focus",
        enabled: true,
        trigger: "distanceNear",
        action: "focus-object-view",
        target: "__self__",
        actionPayload: JSON.stringify({ durationSec: 0.9 }),
        order: "parallel",
        delayMs: 0,
      },
      { layerId: "slot-1", seriesIndex: 0, dataIndex: 0, category: "box-2" },
      cb,
    )
    assert.deepEqual(calls, ["cam:cam-main:p-1:1.5", "focus::box-2:0.9"])

    const parsedSelfFocus = parseFocusObjectActionTarget(
      twinInteractionRuleToLayerRule(
        {
          id: "r-self",
          enabled: true,
          trigger: "distanceNear",
          targetNodeId: "box-9",
          action: "focus-object-view",
          target: "__self__",
          actionPayload: "1.4",
          delayMs: 0,
        },
        "slot-a",
      ),
      "fallback",
    )
    assert.equal(parsedSelfFocus.slotId, "slot-a")
    assert.equal(parsedSelfFocus.nodeId, "box-9")
    assert.equal(parsedSelfFocus.durationSec, 1.4)

    const baseScene = makeBaseScene()
    const layerState = new LayerInteractions()
    const runOut = layerState.run(
      {
        mode: "preview",
        activeBoard: {
          id: "board-main",
          name: "主场景",
          settings: DEFAULT_BOARD_SETTINGS,
          scene: {
            ...baseScene,
            cuboids: [
              {
                id: "twin-layer-1",
                category: "3d",
                center: [0, 0, 0],
                size: [10, 10, 1],
                color: [1, 1, 1],
              },
            ],
          },
        },
      },
      "twin-layer-1",
      "distanceNear",
      {
        id: "test-focus",
        enabled: true,
        trigger: "distanceNear",
        action: "focus-object-view",
        target: "box-target",
        actionPayload: JSON.stringify({ slotId: "twin-layer-1", nodeId: "box-target", durationSec: 1.1 }),
        order: "parallel",
        delayMs: 0,
      },
    )
    assert.deepEqual(runOut.effects, [
      { type: "focusObjectView", slotId: "twin-layer-1", nodeId: "box-target", durationSec: 1.1 },
    ])

    const codeHtml = renderToStaticMarkup(
      React.createElement(InspectorPanel, {
        boardId: "board-scene",
        boardName: "场景",
        scene: baseScene,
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
        selectedTwinTarget: { kind: "camera", id: "cam-main" },
        isTwinEditMode: true,
      }),
    )
    assert.ok(codeHtml.includes("4.7.14"))
    assert.ok(codeHtml.includes("[&quot;cam-main&quot;]") || codeHtml.includes('["cam-main"]'))
    assert.equal(codeHtml.includes("查看相机文档"), false)

    const wireScene: EditableScene = {
      ...baseScene,
      cameras: [
        {
          ...createDefaultTwinCamera(),
          id: "cam-main",
          kind: "arcRotate",
          presets: [
            {
              id: "p1",
              name: "近景",
              position: [8, 6, 8],
              target: [0, 1, 0],
              durationSec: 1.0,
              fov: 40,
            },
          ],
        },
        {
          ...createDefaultTwinCamera(),
          id: "cam-follow-wire",
          name: "跟随相机",
          kind: "follow",
          followTargetId: "box-wire",
          followDistance: 12,
          followDistanceLimits: [4, 24],
          panningSpeed: 1.5,
          wheelPrecision: 4,
          enabled: false,
        },
      ],
      nodes: [
        {
          id: "box-wire",
          kind: "primitive",
          name: "检测方块",
          visible: true,
          frustumCheck: true,
          distanceCheck: {
            enabled: true,
            nearM: 5,
            farM: 35,
            cameraId: "cam-follow-wire",
          },
          props: {
            kitPieceType: "box",
            "check-frustum-camera": "cam-follow-wire",
            "always-select-as-active-mesh": true,
            "camera-enter-check": true,
            "hide-inside-when-outside": true,
            "hide-outside-when-inside": false,
          },
        },
        {
          id: "__cam_meta_cam-follow-wire",
          kind: "transformGroup",
          name: "__cam_meta_cam-follow-wire",
          visible: false,
          selectable: false,
          props: { syncTargetRotation: false },
        },
      ],
    }

    const { snapshot } = serializeCanvasDocument({
      mode: "editor",
      activeBoard: {
        id: "board-wire",
        name: "相机协议测试",
        settings: DEFAULT_BOARD_SETTINGS,
        scene: wireScene,
      },
    })
    assert.equal(snapshot[0] !== 123, true, "DTCD snapshot must not be JSON")
    const decoded = decodeCanvasDocumentToBoard(snapshot)
    assert.ok(decoded)
    const decodedBox = decoded.scene.nodes?.find((n) => n.id === "box-wire")
    assert.ok(decodedBox)
    assert.equal(decodedBox.frustumCheck, true)
    assert.equal(decodedBox.distanceCheck?.enabled, true)
    assert.equal(decodedBox.distanceCheck?.cameraId, "cam-follow-wire")
    assert.equal(decodedBox.props?.["always-select-as-active-mesh"], true)
    assert.equal(decodedBox.props?.["camera-enter-check"], true)
    const decodedMeta = decoded.scene.nodes?.find((n) => n.id === "__cam_meta_cam-follow-wire")
    assert.ok(decodedMeta)
    assert.equal(decodedMeta.props?.syncTargetRotation, false)
  })

  it("renders segmented 选择视图, unprefixed range inputs, rounded floats, and 2-col thirdPerson collider size", () => {
    const baseScene = makeBaseScene()
    const arcCam: TwinCameraDef = {
      ...createDefaultTwinCamera(),
      id: "cam-arc-native",
      name: "鸟瞰相机",
      kind: "arcRotate",
      pose: { position: [11, 1.7000000476837158, 13], target: [0, 0.699999988079071, 0] },
    }
    const arcOpts = twinCameraToOptions(arcCam)
    assert.deepEqual(arcOpts.position, [11, 1.7, 13])
    assert.deepEqual(arcOpts["camera-target"], [0, 0.7, 0])

    const arcHtml = renderToStaticMarkup(
      React.createElement(
        TooltipProvider,
        null,
        React.createElement(TwinNodeInspector, {
          scene: { ...baseScene, schemaVersion: 2, cameras: [arcCam] } as TwinSceneDocument,
          selectedTarget: { kind: "camera", id: arcCam.id },
          selectedLayer: null,
          onSelectTarget: noop,
          onUpdateScene: noop,
        }),
      ),
    )
    assert.ok(arcHtml.includes('role="radiogroup"'))
    assert.ok(arcHtml.includes('aria-label="选择视图"'))
    assert.ok(arcHtml.includes('type="radio"'))
    assert.ok(arcHtml.includes('aria-label="Z轴距离 最小"'))
    assert.ok(arcHtml.includes('aria-label="Z轴距离 最大"'))
    assert.equal(arcHtml.includes(">最小<"), false)
    assert.equal(arcHtml.includes(">最大<"), false)

    const thirdCamBase: TwinCameraDef = {
      ...createDefaultTwinCamera(),
      id: "cam-third-native",
      name: "机器人(第3人称)",
      kind: "thirdPerson",
      presetAvatar: "robot",
      collision: { enabled: true, size: [0.4, 2, 0.4], gravity: true, jump: true },
    }
    const patchedThird = applyCameraOptionPatch(thirdCamBase, "collision-ellipsoid-size", [0.6, 2.2])
    assert.deepEqual(patchedThird.collision?.size, [0.6, 2.2, 0.6])

    const thirdHtml = renderToStaticMarkup(
      React.createElement(
        TooltipProvider,
        null,
        React.createElement(TwinNodeInspector, {
          scene: { ...baseScene, schemaVersion: 2, cameras: [arcCam, thirdCamBase] } as TwinSceneDocument,
          selectedTarget: { kind: "camera", id: thirdCamBase.id },
          selectedLayer: null,
          onSelectTarget: noop,
          onUpdateScene: noop,
        }),
      ),
    )
    assert.ok(thirdHtml.includes('aria-label="碰撞检测大小 X"'))
    assert.ok(thirdHtml.includes('aria-label="碰撞检测大小 Y"'))
    assert.equal(thirdHtml.includes('aria-label="碰撞检测大小 Z"'), false)
  })

  it("roundtrips vertical focus DTEV/DTCD triggerThreshold, filters rules in EditorViewport & publishedBoard, and wires flyTo easing + delayMs", async () => {
    const nearRule = {
      id: "rule-near-10",
      name: "垂直靠近",
      enabled: true,
      trigger: "cameraFocusNearVertical",
      triggerThreshold: 12.5,
      targetNodeId: "cam-arc-vert",
      action: "camera-preset-flyto",
      target: "cam-arc-vert",
      actionPayload: JSON.stringify({
        cameraId: "cam-arc-vert",
        presetId: "preset-1",
        durationSec: 1.5,
        easing: "easeIn",
      }),
      delayMs: 250,
    }
    const tightNearRule = {
      id: "rule-near-5",
      enabled: true,
      trigger: "cameraFocusNearVertical",
      triggerThreshold: 5,
      targetNodeId: "cam-arc-vert",
      action: "switch-state",
      target: "box-1",
      targetStateId: "tight",
      delayMs: 0,
    }
    const farRule = {
      id: "rule-far-18",
      enabled: true,
      trigger: "cameraFocusFarVertical",
      triggerThreshold: 18,
      targetNodeId: "cam-arc-vert",
      action: "switch-state",
      target: "box-1",
      targetStateId: "far-state",
      delayMs: 0,
    }

    // 1. Scope & merge preserve triggerThreshold and delayMs
    const scoped = scopeTwinRulesForTarget([nearRule, tightNearRule, farRule], "cam-arc-vert")
    assert.equal(scoped.length, 3)
    assert.equal(scoped[0]?.triggerThreshold, 12.5)
    assert.equal(scoped[0]?.delayMs, 250)
    const merged = mergeScopedTwinRules([], "cam-arc-vert", scoped)
    assert.equal(merged[0]?.triggerThreshold, 12.5)
    assert.equal(merged[2]?.triggerThreshold, 18)

    // 2. DTCD roundtrip preserves triggerThreshold & easing payload
    const baseScene = makeBaseScene()
    const docScene: EditableScene = {
      ...baseScene,
      view: "scene",
      cameras: [
        {
          ...createDefaultTwinCamera(),
          id: "cam-arc-vert",
          name: "主相机",
          kind: "arcRotate",
          presets: [{ id: "preset-1", name: "预设视角 1", position: [4, 5, 6], target: [0, 0, 0], fov: 45, durationSec: 1.5 }],
        },
      ],
      interactions: merged,
    }
    const { snapshot } = serializeCanvasDocument({
      mode: "editor",
      activeBoard: {
        id: "b-vert",
        name: "b-vert",
        settings: DEFAULT_BOARD_SETTINGS,
        scene: docScene,
      },
    })
    const decoded = decodeCanvasDocumentToBoard(snapshot)
    assert.ok(decoded)
    assert.equal(decoded.scene.interactions?.[0]?.triggerThreshold, 12.5)
    assert.equal(decoded.scene.interactions?.[0]?.delayMs, 250)
    assert.equal(decoded.scene.interactions?.[2]?.triggerThreshold, 18)

    // 3. DTEV FlatBuffers decode for CameraFocusNearVertical & CameraFocusFarVertical (including prevDistanceM)
    const buildVertEvent = (
      kind: EventKind,
      camId: string,
      distanceM: number,
      prevDistanceM?: number,
    ) => {
      const b = new Builder(128)
      const camOff = b.createString(camId)
      CanvasEventSnapshot.startCanvasEventSnapshot(b)
      CanvasEventSnapshot.addKind(b, kind)
      CanvasEventSnapshot.addCameraId(b, camOff)
      CanvasEventSnapshot.addDistanceM(b, distanceM)
      if (prevDistanceM !== undefined) {
        CanvasEventSnapshot.addHasPrevDistance(b, true)
        CanvasEventSnapshot.addPrevDistanceM(b, prevDistanceM)
      }
      const root = CanvasEventSnapshot.endCanvasEventSnapshot(b)
      CanvasEventSnapshot.finishCanvasEventSnapshotBuffer(b, root)
      return b.asUint8Array()
    }
    const nearEvt = decodeCanvasEvent(buildVertEvent(EventKind.CameraFocusNearVertical, "cam-arc-vert", 9.2))
    const nearDropBothEvt = decodeCanvasEvent(
      buildVertEvent(EventKind.CameraFocusNearVertical, "cam-arc-vert", 3.0, 25.0),
    )
    const nearSecondStepEvt = decodeCanvasEvent(
      buildVertEvent(EventKind.CameraFocusNearVertical, "cam-arc-vert", 3.0, 9.2),
    )
    const farEvt = decodeCanvasEvent(
      buildVertEvent(EventKind.CameraFocusFarVertical, "cam-arc-vert", 22.4, 15.0),
    )
    assert.ok(nearEvt && nearEvt.type === "cameraFocusNearVertical")
    assert.equal(nearEvt.cameraId, "cam-arc-vert")
    assert.ok(Math.abs(nearEvt.distanceM - 9.2) < 1e-5)
    assert.equal(nearEvt.prevDistanceM, undefined)
    assert.ok(nearDropBothEvt && nearDropBothEvt.type === "cameraFocusNearVertical")
    assert.ok(Math.abs((nearDropBothEvt.prevDistanceM ?? 0) - 25.0) < 1e-5)
    assert.ok(nearSecondStepEvt && nearSecondStepEvt.type === "cameraFocusNearVertical")
    assert.ok(Math.abs((nearSecondStepEvt.prevDistanceM ?? 0) - 9.2) < 1e-5)
    assert.ok(farEvt && farEvt.type === "cameraFocusFarVertical")
    assert.equal(farEvt.cameraId, "cam-arc-vert")
    assert.ok(Math.abs(farEvt.distanceM - 22.4) < 1e-5)
    assert.ok(Math.abs((farEvt.prevDistanceM ?? 0) - 15.0) < 1e-5)

    // 4. matchTwin3dInteractionRules filters by cameraId & threshold crossing without double-firing
    const matchedNear = matchTwin3dInteractionRules(merged, nearEvt!)
    assert.deepEqual(
      matchedNear.map((r) => r.id),
      ["rule-near-10"],
    )
    assert.deepEqual(
      matchTwin3dInteractionRules(merged, nearDropBothEvt!).map((r) => r.id),
      ["rule-near-10", "rule-near-5"],
    )
    assert.deepEqual(
      matchTwin3dInteractionRules(merged, nearSecondStepEvt!).map((r) => r.id),
      ["rule-near-5"],
    )
    const matchedFar = matchTwin3dInteractionRules(merged, farEvt!)
    assert.deepEqual(
      matchedFar.map((r) => r.id),
      ["rule-far-18"],
    )

    // 5. parseCameraActionTarget & executeChartInteractionAction forward easing to TwinCanvasHost
    const parsedTarget = parseCameraActionTarget({
      target: nearRule.target,
      actionPayload: nearRule.actionPayload,
    })
    assert.equal(parsedTarget.easing, "easeIn")
    assert.equal(parsedTarget.durationSec, 1.5)

    const easedCalls: Array<[string, string, number, string]> = []
    const plainCalls: Array<[string, string, number]> = []
    const fakeHost = {
      instance: {
        fly_to_camera_preset_eased: (c: string, p: string, d: number, e: string) =>
          easedCalls.push([c, p, d, e]),
        fly_to_camera_preset: (c: string, p: string, d: number) =>
          plainCalls.push([c, p, d]),
      },
    } as unknown as TwinCanvasHost
    TwinCanvasHost.prototype.flyToCameraPreset.call(fakeHost, "cam-arc-vert", "preset-1", 1.5, "easeIn")
    TwinCanvasHost.prototype.flyToCameraPreset.call(fakeHost, "cam-arc-vert", "preset-1", 1.0)
    assert.deepEqual(easedCalls, [["cam-arc-vert", "preset-1", 1.5, "easeIn"]])
    assert.deepEqual(plainCalls, [["cam-arc-vert", "preset-1", 1.0]])

    // 6. EditorViewport & publishedBoard dispatchers route vertical focus triggers & delayMs
    const vpSwitchStates: Array<[string, string | undefined]> = []
    const vpCamCalls: Array<[string, string | undefined, number | undefined, string | undefined]> = []
    assert.equal(
      dispatchEditorViewport3dDtevEvent(nearEvt!, {
        scene: docScene,
        isBoard: false,
        onSwitchState: (sid, tid) => vpSwitchStates.push([sid, tid]),
        onSwitchCamera: (cid, pid, dur, easing) => vpCamCalls.push([cid, pid, dur, easing]),
      }),
      true,
    )
    // nearRule has delayMs: 250 -> queued asynchronously, whereas farRule has delayMs: 0
    assert.equal(
      dispatchEditorViewport3dDtevEvent(farEvt!, {
        scene: docScene,
        isBoard: false,
        onSwitchState: (sid, tid) => vpSwitchStates.push([sid, tid]),
      }),
      true,
    )
    assert.deepEqual(vpSwitchStates, [["far-state", "box-1"]])
    await new Promise((r) => setTimeout(r, 290))
    assert.deepEqual(vpCamCalls, [["cam-arc-vert", "preset-1", 1.5, "easeIn"]])

    // Cancelling delayed camera-preset-flyto timer prevents stale transition from firing
    const cancelledCalls: string[] = []
    dispatchEditorViewport3dDtevEvent(nearEvt!, {
      scene: docScene,
      isBoard: false,
      scopeKey: "board-cancel-test",
      onSwitchCamera: (cid) => cancelledCalls.push(cid),
    })
    cancelEditorViewportDelayTimers({
      scopeKey: "board-cancel-test",
      actionFilter: "camera-preset-flyto",
    })
    await new Promise((r) => setTimeout(r, 290))
    assert.deepEqual(cancelledCalls, [])

    const pubDispatched: string[] = []
    const pubDispatcher = createPublished3dDtevDispatcher({
      getSceneContext: () => ({ twinScene: docScene, layerRows: [] }),
      runLayerRules: () => {},
      runTwinRule: (rule) => {
        pubDispatched.push(`${rule.id}:${rule.delayMs}`)
      },
      controlPopup: () => {},
    })
    const nearRes = pubDispatcher(nearEvt as Parameters<typeof pubDispatcher>[0])
    assert.equal(nearRes.matchedTwinRules, 1)
    assert.deepEqual(pubDispatched, ["rule-near-10:250"])
  })

  it("isolates thirdPerson 模型位置, removes header/GIS clutter, renders 预设视角 cluster & 3 空间位置检测 subgroups, and wires walk-patrol toolbar play", () => {
    const baseScene = makeBaseScene()
    const thirdCam: TwinCameraDef = {
      ...createDefaultTwinCamera(),
      id: "cam-third-iso",
      name: "漫游人物",
      kind: "thirdPerson",
      presetAvatar: "worker",
      pose: { position: [11, 8.5, 13], target: [0, 0.7, 0] },
    }
    const metaNode: TwinSceneNode = {
      id: "__cam_meta_cam-third-iso",
      name: "__cam_meta_cam-third-iso",
      kind: "transformGroup",
      visible: false,
      props: { metaForCameraId: "cam-third-iso", modelPosition: [4, 0, -3] },
    }
    const opts = twinCameraToOptions(thirdCam, metaNode)
    assert.deepEqual(opts.position, [4, 0, -3])
    const afterPatch = applyCameraOptionPatch(thirdCam, "position", [9, 1, 2])
    assert.deepEqual(afterPatch.pose?.position, [11, 8.5, 13])

    // ArcRotate with 0 presets -> empty prompt & clean header (no camera kind dropdown / no GIS buttons / no 同步视口 banner)
    const arcCam0: TwinCameraDef = {
      ...createDefaultTwinCamera(),
      id: "cam-arc-0",
      name: "鸟瞰相机",
      kind: "arcRotate",
      presets: [],
    }
    const emptyArcHtml = renderToStaticMarkup(
      React.createElement(
        TooltipProvider,
        null,
        React.createElement(TwinNodeInspector, {
          scene: { ...baseScene, schemaVersion: 2, cameras: [arcCam0] } as TwinSceneDocument,
          selectedTarget: { kind: "camera", id: arcCam0.id },
          selectedLayer: null,
          onSelectTarget: noop,
          onUpdateScene: noop,
        }),
      ),
    )
    assert.ok(emptyArcHtml.includes("未设置，请点击右上角加号添加"))
    assert.ok(emptyArcHtml.includes('aria-label="添加预设视角"'))
    assert.ok(emptyArcHtml.includes('aria-label="获取当前视角"'))
    assert.ok(emptyArcHtml.includes("相机位姿"))
    assert.equal(emptyArcHtml.includes('aria-label="相机类型"'), false)
    assert.equal(emptyArcHtml.includes("当前主相机"), false)
    assert.equal(emptyArcHtml.includes("同步视口角度与目标距离"), false)
    assert.equal(emptyArcHtml.includes("GIS 底图正交俯视配准"), false)

    // ArcRotate with 1 preset -> inline editable 视角名称, 位置, 目标 & click-to-fly button
    const arcCam1: TwinCameraDef = {
      ...arcCam0,
      presets: [{ id: "p1", name: "预设视角 1", position: [3, 4, 5], target: [1, 0, -1], fov: 45, durationSec: 0.8 }],
    }
    const onePresetHtml = renderToStaticMarkup(
      React.createElement(
        TooltipProvider,
        null,
        React.createElement(TwinNodeInspector, {
          scene: { ...baseScene, schemaVersion: 2, cameras: [arcCam1] } as TwinSceneDocument,
          selectedTarget: { kind: "camera", id: arcCam1.id },
          selectedLayer: null,
          onSelectTarget: noop,
          onUpdateScene: noop,
        }),
      ),
    )
    assert.ok(onePresetHtml.includes("预设视角 1"))
    assert.ok(onePresetHtml.includes('aria-label="视角名称-预设视角 1"'))
    assert.ok(onePresetHtml.includes('aria-label="获取当前视角-预设视角 1"'))
    assert.ok(onePresetHtml.includes('aria-label="预设视角 1 位置 X"'))
    assert.ok(onePresetHtml.includes('aria-label="预设视角 1 目标 Z"'))

    // Primitive shape -> 3 panel-subgroup boxes inside 空间位置检测
    const shapeNode: TwinSceneNode = {
      id: "shape-sub",
      name: "长方体1",
      kind: "primitive",
      visible: true,
      frustumCheck: true,
      position: [0, 0, 0],
      scale: [1, 1, 1],
      props: { kitPieceType: "box", "camera-frustum-check": true },
    }
    const shapeHtml = renderToStaticMarkup(
      React.createElement(
        TooltipProvider,
        null,
        React.createElement(TwinNodeInspector, {
          scene: { ...baseScene, schemaVersion: 2, nodes: [shapeNode] } as TwinSceneDocument,
          selectedTarget: { kind: "node", id: shapeNode.id },
          selectedLayer: null,
          onSelectTarget: noop,
          onUpdateScene: noop,
        }),
      ),
    )
    assert.ok(shapeHtml.includes('data-testid="spatial-subbox-distance"'))
    assert.ok(shapeHtml.includes("距离检测"))
    assert.ok(shapeHtml.includes('data-testid="spatial-subbox-frustum"'))
    assert.ok(shapeHtml.includes("相机视锥关系"))
    assert.ok(shapeHtml.includes('data-testid="spatial-subbox-entry"'))
    assert.ok(shapeHtml.includes("相机位置关系"))

    // walk-patrol TwinFxViewportToolbar renders with play/loop/speed controls
    const patrolNode: TwinSceneNode = {
      id: "patrol-tb-1",
      name: "巡视动画1",
      kind: "pathAnimation",
      visible: true,
      position: [0, 0, 0],
      scale: [1, 1, 1],
      props: {
        kitPieceType: "walk-patrol",
        cameraId: "cam-walk-tb",
        waypoints: [[0, 1.7, 0], [5, 1.7, 5]],
        animationLoop: false,
        playAnimation: false,
        animationSpeed: 2,
      },
    }
    const tbHtml = renderToStaticMarkup(
      React.createElement(TwinFxViewportToolbar, {
        scene: {
          ...baseScene,
          nodes: [patrolNode],
          cameras: [{ ...createDefaultTwinCamera(), id: "cam-walk-tb", kind: "walk", name: "漫游相机" }],
        },
        selectedTwinTarget: { kind: "node", id: patrolNode.id },
        pathAuthoring: null,
        onChangePathAuthoring: noop,
        onStartWalkPatrol: noop,
      }),
    )
    assert.ok(tbHtml.includes("编辑"))
    assert.ok(tbHtml.includes("播放速度"))
    assert.ok(tbHtml.includes("循环播放"))
    assert.ok(tbHtml.includes("播放动画"))
  })
})
