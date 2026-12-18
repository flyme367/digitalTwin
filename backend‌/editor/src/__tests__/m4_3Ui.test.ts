import assert from "node:assert/strict"
import fs from "node:fs"
import path from "node:path"
import { describe, it } from "node:test"
import React from "react"
import { renderToStaticMarkup } from "react-dom/server"

import { dispatchEditorViewport3dDtevEvent } from "@/components/EditorViewport"
import {
  DEV_SCRIPT_HOOK_OPTIONS,
  InspectorPanel,
  TRIGGER_LABEL_MAP,
  TWIN_3D_ACTION_ITEMS,
  TWIN_3D_BASE_TRIGGERS,
  TWIN_3D_MARKER_TRIGGERS,
  TWIN_3D_PRIMITIVE_TRIGGERS,
  getTwin3dTriggerOptions,
  isFrustumTriggerAllowedForNode,
  mergeScopedTwinExtensions,
  mergeScopedTwinRules,
  normalizeTwinSceneChineseCommas,
  resolveActiveTwinNodeId,
  resolveTwinFrustumCheckChecked,
  scopeTwinExtensionsForTarget,
  scopeTwinRulesForTarget,
} from "@/components/InspectorPanel"
import {
  ProjectPreview,
  collectPreviewScriptsForScene,
  collectSceneCustomEventRules,
  dispatchPreviewCustomEventRules,
  matchCustomEventInteractionRules,
} from "@/components/ProjectPreview"
import {
  applyChartSwitchStateCallback,
  dispatchViewportSwitchState,
  resolveEditorViewportTarget,
  resolvePreviewStartBoardId,
} from "@/components/SceneEditor"
import { Checkbox } from "@/components/ui/checkbox"
import { Switch } from "@/components/ui/switch"
import { TooltipProvider } from "@/components/ui/tooltip"
import {
  CESIUM_VIEWER_ANTI_PATTERN_WARNING,
  createMountedCesiumBridge,
  detectCesiumViewerAntiPattern,
} from "@/lib/cesiumCompatBridge"
import {
  DEFAULT_BOARD_SETTINGS,
  createDefaultTwinScene,
  type EditableLayer,
  type EditableScene,
} from "@/lib/editorTypes"
import type { ProjectBoard } from "@/lib/projects"
import {
  createDefaultTwinCamera,
  type TwinSceneDocument,
  type TwinSceneNode,
} from "@/lib/twinSceneTypes"

const noop = () => {}
const editorRoot = path.resolve(import.meta.dirname, "../..")

function makeTwinEditScene(overrides: Partial<TwinSceneDocument> = {}): EditableScene & {
  schemaVersion: number
} {
  const base = createDefaultTwinScene("3d-whaletwin")
  const cuboids: EditableLayer[] = (base.cuboids ?? []).map((c, idx) => ({
    ...c,
    id: c.id ?? `cuboid-${idx + 1}`,
    category: "3d" as const,
    twinScene: null,
  }))
  return {
    ...base,
    ...overrides,
    view: "scene",
    schemaVersion: 2,
    cameras: overrides.cameras ?? [createDefaultTwinCamera()],
    cuboids,
  }
}

describe("M4.3 UI: @shadcn/checkbox, 11 Triggers + Primitive Guard, 8 Actions & F1.4 Isolation", () => {
  it("provides @shadcn/checkbox with radix-nova tokens and removes raw checkbox inputs from InspectorPanel", () => {
    const checkboxFile = fs.readFileSync(
      path.join(editorRoot, "src/components/ui/checkbox.tsx"),
      "utf8",
    )
    assert.match(checkboxFile, /from "radix-ui"/)
    assert.match(checkboxFile, /CheckIcon/)
    assert.match(checkboxFile, /data-slot="checkbox"/)
    assert.match(checkboxFile, /data-checked:/)

    const html = renderToStaticMarkup(
      React.createElement(Checkbox, { checked: true, "aria-label": "批量选择测试" }),
    )
    assert.match(html, /data-slot="checkbox"/)
    assert.match(html, /aria-checked="true"/)

    const inspectorSource = fs.readFileSync(
      path.join(editorRoot, "src/components/InspectorPanel.tsx"),
      "utf8",
    )
    assert.equal(
      /<input\b[^>]*type=["']checkbox["']/.test(inspectorSource),
      false,
      "InspectorPanel.tsx must not use raw <input type=\"checkbox\">",
    )
    assert.match(inspectorSource, /<Checkbox\b/)
  })

  it("exposes all 13 3D triggers with labels and enforces strict primitive-only frustum guard", () => {
    const all13: string[] = [
      ...TWIN_3D_BASE_TRIGGERS,
      ...TWIN_3D_MARKER_TRIGGERS,
      ...TWIN_3D_PRIMITIVE_TRIGGERS,
    ].map((item) => item.value)
    assert.equal(all13.length, 13)
    for (const trigger of [
      "objectClick",
      "objectSelect",
      "objectDeselect",
      "objectHoverEnter",
      "objectHoverLeave",
      "custom-event",
      "markerClick",
      "markerSelect",
      "markerDeselect",
      "distanceNear",
      "distanceFar",
      "frustumEnter",
      "frustumExit",
    ]) {
      assert.ok(all13.includes(trigger), `Missing 3D trigger ${trigger}`)
      assert.ok(TRIGGER_LABEL_MAP[trigger], `Missing label in TRIGGER_LABEL_MAP for ${trigger}`)
    }

    const primitiveNode: TwinSceneNode = { id: "prim-1", name: "方块", kind: "primitive" }
    const gltfNode: TwinSceneNode = { id: "gltf-1", name: "模型", kind: "gltfModel" }
    const markerNode: TwinSceneNode = { id: "mark-1", name: "标记", kind: "marker" }
    const gisNode: TwinSceneNode = { id: "gis-1", name: "矢量", kind: "gisVector" }

    assert.equal(isFrustumTriggerAllowedForNode(primitiveNode), true)
    assert.equal(isFrustumTriggerAllowedForNode(gltfNode), false)
    assert.equal(isFrustumTriggerAllowedForNode(markerNode), false)
    assert.equal(isFrustumTriggerAllowedForNode(gisNode), false)
    assert.equal(isFrustumTriggerAllowedForNode(null), false)

    const primOpts = getTwin3dTriggerOptions(primitiveNode).map((o) => o.value)
    assert.ok(primOpts.includes("frustumEnter"))
    assert.ok(primOpts.includes("frustumExit"))

    for (const node of [gltfNode, markerNode, gisNode, null]) {
      const opts = getTwin3dTriggerOptions(node).map((o) => o.value)
      assert.equal(opts.includes("frustumEnter"), false)
      assert.equal(opts.includes("frustumExit"), false)
    }

    const markerOpts = getTwin3dTriggerOptions(markerNode).map((o) => o.value)
    assert.ok(markerOpts.includes("markerClick"))
    assert.ok(markerOpts.includes("markerSelect"))
    assert.ok(markerOpts.includes("markerDeselect"))
  })

  it("exposes the 4 new 3D control actions alongside existing actions", () => {
    const values = TWIN_3D_ACTION_ITEMS.map((i) => i.value)
    for (const value of [
      "switch-camera",
      "camera-preset-flyto",
      "focus-object-view",
      "select-marker",
      "deselect-marker",
      "switch-marker-view",
    ]) assert.ok(values.includes(value as (typeof values)[number]))
  })

  it("isolates 3D scene interactions/data/extensions by activeTwinNodeId and never leaks outer boardInteractions", () => {
    const nodeA: TwinSceneNode = { id: "node-a", name: "节点A", kind: "primitive" }
    const nodeB: TwinSceneNode = { id: "node-b", name: "节点B", kind: "marker" }
    const scene = makeTwinEditScene({
      nodes: [nodeA, nodeB],
      interactions: [
        {
          id: "rule-a",
          name: "inner-3d-rule-sentinel",
          enabled: true,
          trigger: "objectClick",
          targetNodeId: "node-a",
          action: "switch-camera",
          target: "cam-1",
          delayMs: 0,
        },
        {
          id: "rule-b",
          name: "other-node-rule",
          enabled: true,
          trigger: "markerClick",
          targetNodeId: "node-b",
          action: "select-marker",
          target: "node-b",
          delayMs: 0,
        },
      ],
      extensions: [
        {
          id: "ext-a",
          targetNodeId: "node-a",
          name: "节点A脚本",
          enabled: true,
          code: "// @hook: ready\nconsole.log('a')",
        },
        {
          id: "ext-b",
          targetNodeId: "node-b",
          name: "节点B脚本",
          enabled: true,
          code: "// @hook: update\nconsole.log('b')",
        },
      ],
    })

    assert.equal(
      resolveActiveTwinNodeId(scene, { kind: "node", id: "node-a" }, null),
      "node-a",
    )
    const scopedRulesA = scopeTwinRulesForTarget(scene.interactions, "node-a")
    assert.equal(scopedRulesA.length, 1)
    assert.equal(scopedRulesA[0]?.name, "inner-3d-rule-sentinel")

    const mergedRules = mergeScopedTwinRules(scene.interactions, "node-a", [])
    assert.equal(mergedRules.length, 1)
    assert.equal(mergedRules[0]?.id, "rule-b", "Editing node-a must preserve node-b rules")

    const scopedExtA = scopeTwinExtensionsForTarget(scene.extensions, "node-a")
    assert.equal(scopedExtA.length, 1)
    assert.equal(scopedExtA[0]?.hook, "ready")
    assert.equal(scopedExtA[0]?.code, "console.log('a')")

    const mergedExts = mergeScopedTwinExtensions(scene.extensions, "node-a", [
      { id: "ext-a", name: "节点A脚本", hook: "click", enabled: true, code: "console.log('a2')" },
    ])
    assert.equal(mergedExts.length, 2)
    assert.equal(mergedExts.find((e) => e.id === "ext-b")?.targetNodeId, "node-b")
    assert.match(mergedExts.find((e) => e.id === "ext-a")?.code ?? "", /^\/\/ @hook: click\n/)

    const html = renderToStaticMarkup(
      React.createElement(
        TooltipProvider,
        null,
        React.createElement(InspectorPanel, {
          boardId: "board-1::whale-1",
          boardName: "三维孪生",
          scene,
          settings: DEFAULT_BOARD_SETTINGS,
          selectedLayer: null,
          activeTab: "interaction",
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
          selectedTwinTarget: { kind: "node", id: "node-a" },
          isTwinEditMode: true,
          boardInteractions: [
            {
              id: "outer-2d",
              name: "outer-2d-rule-sentinel",
              enabled: true,
              trigger: "board-enter",
              action: "noop",
              target: "",
              delayMs: 0,
            },
          ],
        }),
      ),
    )
    assert.ok(html.includes("inner-3d-rule-sentinel"))
    assert.equal(html.includes("outer-2d-rule-sentinel"), false)
  })
})

describe("M4.3 UI: E8 Data Diagnostics, E4 Cesium Static Warning & Preview Non-Mutation", () => {
  it("renders TwinSceneDataTab with E8 Chinese comma & duplicate mark-key alerts and normalizes commas", () => {
    const markerNode: TwinSceneNode = {
      id: "mark-e8",
      name: "异常标记",
      kind: "marker",
      props: {
        "mark-offset": "1，2，0",
        items: [
          { key: "dup-1", name: "点1", position: "10，20，30" },
          { key: "dup-1", name: "点2", position: "15,25,35" },
        ],
      },
    }
    const scene = makeTwinEditScene({
      nodes: [markerNode],
      dataBindings: [
        {
          id: "bind-1",
          targetNodeId: "mark-e8",
          mode: "lonLatAlt",
          sourceId: "ds-1",
          fieldMap: { lon: "lng", lat: "lat", "mark-key": "id" },
          tweenMs: 500,
          microScript: "return {:value};",
        },
      ],
    })

    const html = renderToStaticMarkup(
      React.createElement(
        TooltipProvider,
        null,
        React.createElement(InspectorPanel, {
          boardId: "board-1::whale-1",
          boardName: "三维孪生",
          scene,
          settings: DEFAULT_BOARD_SETTINGS,
          selectedLayer: null,
          activeTab: "data",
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
          onUpdateTwinScene: noop,
          selectedTwinTarget: { kind: "node", id: "mark-e8" },
          isTwinEditMode: true,
          plottingDiagnostics: [
            { layerId: "whale-1", nodeId: "mark-e8", code: 2, message: "实时引擎标绘告警" },
          ],
        }),
      ),
    )
    assert.ok(html.includes("三维数据绑定"))
    assert.equal(html.includes("看板公共数据"), false)
    assert.equal(html.includes("动态数据字段"), false)
    assert.ok(html.includes("检测到中文逗号"))
    assert.ok(html.includes("规范化为英文逗号"))
    assert.ok(html.includes("重复 mark-key 警告"))
    assert.ok(html.includes("实时引擎标绘告警"))

    const normalized = normalizeTwinSceneChineseCommas(scene)
    const normProps = normalized.nodes?.[0]?.props as Record<string, unknown>
    assert.equal(normProps["mark-offset"], "1,2,0")
    assert.equal((normProps.items as Array<Record<string, unknown>>)[0]?.position, "10,20,30")
  })

  it("renders E4 Cesium anti-pattern alert, 7 lifecycle hooks, and node-scoped elementUID in code tab", () => {
    const node: TwinSceneNode = { id: "cam-script-node", name: "桥接节点", kind: "gltfModel" }
    const scene = makeTwinEditScene({
      nodes: [node],
      extensions: [
        {
          id: "ext-e4",
          targetNodeId: "cam-script-node",
          name: "E4测试脚本",
          enabled: true,
          code: '// @hook: ready\nconst viewer = new Cesium.Viewer("cesiumContainer");',
        },
      ],
    })

    assert.equal(detectCesiumViewerAntiPattern('new Cesium.Viewer("x")'), true)
    assert.equal(DEV_SCRIPT_HOOK_OPTIONS.length, 7)

    const html = renderToStaticMarkup(
      React.createElement(
        TooltipProvider,
        null,
        React.createElement(InspectorPanel, {
          boardId: "board-1::whale-1",
          boardName: "三维孪生",
          scene,
          settings: DEFAULT_BOARD_SETTINGS,
          selectedLayer: null,
          activeTab: "code",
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
          selectedTwinTarget: { kind: "node", id: "cam-script-node" },
          isTwinEditMode: true,
        }),
      ),
    )
    assert.ok(html.includes("E4 Cesium 兼容警告"))
    assert.ok(html.includes(CESIUM_VIEWER_ANTI_PATTERN_WARNING))
    assert.ok(html.includes("插入 getMountedInstance() 桥接"))
    assert.ok(html.includes("[&quot;cam-script-node&quot;]"))
  })

  it("keeps editor activeId non-mutated on onPreviewFromStart / onPreviewHome", () => {
    const startId = resolvePreviewStartBoardId(
      [{ id: "b1" }, { id: "b2" }, { id: "b3" }],
      ["b2", "b3"],
    )
    assert.equal(startId, "b2")

    const sceneEditorSource = fs.readFileSync(
      path.join(editorRoot, "src/components/SceneEditor.tsx"),
      "utf8",
    )
    const homeBlock = /onPreviewHome=\{\(\) => \{([\s\S]*?)\}\}/.exec(sceneEditorSource)?.[1] ?? ""
    const startBlock =
      /onPreviewFromStart=\{\(\) => \{([\s\S]*?)\}\}/.exec(sceneEditorSource)?.[1] ?? ""
    assert.ok(homeBlock.length > 0 && startBlock.length > 0)
    assert.equal(homeBlock.includes("setActiveId("), false, "onPreviewHome must not mutate activeId")
    assert.equal(
      startBlock.includes("setActiveId("),
      false,
      "onPreviewFromStart must not mutate activeId",
    )
    assert.ok(startBlock.includes("setPreviewInitialBoardId("))
  })
})

describe("M4.3 UI: EditorViewport DTEV Dispatch & ProjectPreview Lifecycle/Banner/CustomEvent", () => {
  it("populates payload.row, triggers selectionPass updateParam, and forwards camera/marker actions in EditorViewport", () => {
    const updatedParams: Array<{ key: string; value: string }> = []
    const cameraCalls: Array<{ cameraId: string; presetId?: string }> = []
    const markerCalls: Array<{ action: string; nodeId: string; markerKey?: string }> = []

    const scene = makeTwinEditScene({
      nodes: [
        {
          id: "marker-node-1",
          name: "站点标记",
          kind: "marker",
          props: {
            items: [{ key: "m-1", name: "一号泵房", stateId: "normal" }],
          },
        },
      ],
      dataBindings: [
        {
          id: "db-1",
          targetNodeId: "marker-node-1",
          mode: "space",
          fieldMap: { selectionParam: "selectedStation", selectionField: "stationName" },
        },
      ],
      interactions: [
        {
          id: "r-param",
          enabled: true,
          trigger: "markerClick",
          targetNodeId: "marker-node-1",
          action: "update-param",
          target: "__board__",
          actionPayload: "stationCode={:payload.row.code}",
          delayMs: 0,
        },
        {
          id: "r-cam",
          enabled: true,
          trigger: "markerClick",
          targetNodeId: "marker-node-1",
          action: "switch-camera",
          target: "cam-main",
          actionPayload: "preset-top",
          delayMs: 0,
        },
        {
          id: "r-mark",
          enabled: true,
          trigger: "markerClick",
          targetNodeId: "marker-node-1",
          action: "switch-marker-view",
          target: "__board__",
          actionPayload: "m-1",
          delayMs: 0,
        },
      ],
    })

    const boundRowsByNode = new Map<string, Array<Record<string, unknown>>>([
      ["marker-node-1", [{ key: "m-1", stationName: "东区泵站", code: "ST-09" }]],
    ])

    const handled = dispatchEditorViewport3dDtevEvent(
      {
        type: "markerClicked",
        layerId: "",
        nodeId: "marker-node-1",
        markerId: "m-1",
        markerKey: "m-1",
      },
      {
        scene,
        isBoard: false,
        boundRowsByNode,
        onUpdateParam: (key, value) => updatedParams.push({ key, value }),
        onSwitchCamera: (cameraId, presetId) => cameraCalls.push({ cameraId, presetId }),
        onMarkerAction: (action, nodeId, markerKey) =>
          markerCalls.push({ action, nodeId, markerKey }),
        dispatchWindowEvent: noop,
      },
    )

    assert.equal(handled, true)
    assert.deepEqual(updatedParams, [
      { key: "selectedStation", value: "东区泵站" },
      { key: "stationCode", value: "ST-09" },
    ])
    assert.deepEqual(cameraCalls, [{ cameraId: "cam-main", presetId: "preset-top" }])
    assert.deepEqual(markerCalls, [
      { action: "switch-marker-view", nodeId: "", markerKey: "m-1" },
    ])
  })

  it("renders ProjectPreview timed banner and collects all 7 hooks + twinScene.extensions + custom-event rules", () => {
    const board: ProjectBoard = {
      id: "b-twin",
      name: "3D看板",
      scene: {
        view: "scene",
        background: "#101620",
        cuboids: [
          {
            id: "layer-chart",
            name: "图表",
            center: [0, 0, 0],
            size: [4, 1, 2],
            color: [0.2, 0.5, 0.9],
            chart: {
              kind: "bar",
              data: {
                tBarScripts: [
                  {
                    id: "s-mounted",
                    name: "挂载脚本",
                    hook: "mounted",
                    enabled: true,
                    code: "getOption();",
                  },
                ],
              },
            },
          },
          {
            id: "layer-whale",
            name: "鲸孪生",
            center: [0, 0, 0],
            size: [10, 1, 8],
            color: [0.1, 0.4, 0.8],
            presetId: "3d-whaletwin",
            twinScene: {
              schemaVersion: 2,
              view: "scene",
              cuboids: [],
              extensions: [
                {
                  id: "ext-ready",
                  targetNodeId: "node-1",
                  name: "就绪扩展",
                  enabled: true,
                  code: "// @hook: ready\nconst b = Element.getMountedInstance();",
                },
                {
                  id: "ext-custom",
                  targetNodeId: "node-1",
                  name: "自定义事件扩展",
                  enabled: true,
                  code: "// @hook: custom\nreturn true;",
                },
              ],
            },
          },
        ],
        extensions: [
          {
            id: "root-destroy",
            name: "销毁扩展",
            enabled: true,
            code: "// @hook: destroy\nreturn;",
          },
        ],
      },
    }

    const collected = collectPreviewScriptsForScene(board.id, board.scene)
    assert.equal(collected.length, 4)
    assert.deepEqual(
      collected.map((c) => c.script.hook),
      ["destroy", "mounted", "ready", "custom"],
    )
    assert.equal(collected[2]?.script.code, "const b = Element.getMountedInstance();")

    const customMatched = matchCustomEventInteractionRules(
      [
        {
          id: "ce-1",
          enabled: true,
          trigger: "custom-event",
          eventName: "alarm:trigger",
          action: "switch-state",
          target: "__board__",
          delayMs: 0,
        },
        {
          id: "ce-2",
          enabled: true,
          trigger: "custom-event",
          eventName: "other",
          action: "noop",
          target: "",
          delayMs: 0,
        },
      ],
      "alarm:trigger",
    )
    assert.equal(customMatched.length, 1)
    assert.equal(customMatched[0]?.id, "ce-1")

    const bridge = createMountedCesiumBridge({
      host: null,
      twinScene: board.scene,
    })
    assert.ok(bridge.Cesium && bridge.viewer && bridge.viewer.camera)

    const previewHtml = renderToStaticMarkup(
      React.createElement(ProjectPreview, {
        name: "M4.3 预览项目",
        boards: [board],
        initialId: board.id,
        previewNotice: "已从起始页「3D看板」进入预览",
        host: null,
        onClose: noop,
      }),
    )
    assert.ok(previewHtml.includes('data-testid="preview-timed-banner"'))
    assert.ok(previewHtml.includes("已从起始页「3D看板」进入预览"))
  })
})

describe("M4.3 Remediation UI Regressions", () => {
  it("collects and matches custom-event rules from embedded 3d-whaletwin l.twinScene.interactions in ProjectPreview", () => {
    const board: ProjectBoard = {
      id: "b-2d-with-twin",
      name: "Embedded Twin Board",
      scene: {
        view: "board",
        interactions: [
          {
            id: "scene-ce",
            enabled: true,
            trigger: "custom-event",
            eventName: "alarm:fire",
            action: "switch-camera",
            target: "cam-root",
            delayMs: 0,
          },
        ],
        cuboids: [
          {
            id: "whale-embedded",
            name: "鲸孪生",
            presetId: "3d-whaletwin",
            center: [0, 0, 0],
            size: [600, 1, 400],
            color: [0, 0, 0],
            twinScene: {
              schemaVersion: 2,
              view: "scene",
              cuboids: [],
              interactions: [
                {
                  id: "twin-ce-state",
                  enabled: true,
                  trigger: "custom-event",
                  eventName: "alarm:fire",
                  targetNodeId: "node-x",
                  action: "switch-state",
                  target: "__self__",
                  targetStateId: "fault",
                  delayMs: 0,
                },
                {
                  id: "twin-ce-marker",
                  enabled: true,
                  trigger: "custom-event",
                  eventName: "alarm:fire",
                  targetNodeId: "mk-node",
                  action: "select-marker",
                  target: "__board__",
                  actionPayload: "mk-9",
                  delayMs: 0,
                },
              ],
            },
          },
        ],
      },
    }

    const collected = collectSceneCustomEventRules(board.scene)
    assert.equal(collected.length, 3)
    const matched = matchCustomEventInteractionRules(
      collected.map((entry) => entry.rule),
      "alarm:fire",
    )
    assert.equal(matched.length, 3)
    assert.equal(matched[1]?.id, "twin-ce-state")
    assert.equal(matched[1]?.target, "whale-embedded::node-x")
    assert.equal(matched[2]?.id, "twin-ce-marker")
    assert.equal(collected[2]?.ownerLayerId, "whale-embedded")
    assert.equal(collected[2]?.fromTwinScene, true)
  })

  it("passes active preview board id, name, scene, and boundRowsByNode to EditorViewport across onPreviewFromStart / onPreviewHome / navigate-board", () => {
    const editorBoard = {
      id: "b-edit",
      name: "编辑看板",
      settings: DEFAULT_BOARD_SETTINGS,
      scene: makeTwinEditScene({
        nodes: [{ id: "edit-node", name: "EditNode", kind: "marker" }],
        interactions: [
          {
            id: "edit-rule",
            enabled: true,
            trigger: "markerClick",
            targetNodeId: "edit-node",
            action: "update-param",
            target: "__board__",
            actionPayload: "board=edit",
            delayMs: 0,
          },
        ],
      }),
    }
    const startBoard = {
      id: "b-start",
      name: "起始预览看板",
      settings: DEFAULT_BOARD_SETTINGS,
      scene: makeTwinEditScene({
        nodes: [{ id: "start-node", name: "StartNode", kind: "marker" }],
        interactions: [
          {
            id: "start-rule",
            enabled: true,
            trigger: "markerClick",
            targetNodeId: "start-node",
            action: "update-param",
            target: "__board__",
            actionPayload: "board={:payload.row.tag}",
            delayMs: 0,
          },
        ],
      }),
    }
    const homeBoard = {
      id: "b-home",
      name: "首页看板",
      settings: DEFAULT_BOARD_SETTINGS,
      scene: makeTwinEditScene({
        nodes: [{ id: "home-node", name: "HomeNode", kind: "marker" }],
      }),
    }
    const navigatedBoard = {
      id: "b-nav",
      name: "跳转看板",
      settings: DEFAULT_BOARD_SETTINGS,
      scene: makeTwinEditScene({
        nodes: [{ id: "nav-node", name: "NavNode", kind: "marker" }],
      }),
    }

    const editRows = new Map([["edit-node", [{ key: "e1", tag: "from-edit" }]]])
    const startRows = new Map([["start-node", [{ key: "s1", tag: "from-start" }]]])
    const homeRows = new Map([["home-node", [{ key: "h1", tag: "from-home" }]]])
    const navRows = new Map([["nav-node", [{ key: "n1", tag: "from-nav" }]]])

    // 1. Editing mode (preview=false) uses editor board & twin layer
    const editTarget = resolveEditorViewportTarget({
      preview: false,
      isTwinEditMode: true,
      editingBoard: editorBoard,
      editingTwinLayer: {
        id: "whale-edit",
        name: "编辑鲸孪生",
        center: [0, 0, 0],
        size: [10, 1, 10],
        color: [0, 0, 0],
      },
      resolvedScene: editorBoard.scene,
      boundRowsByNode: editRows,
      previewActiveBoard: startBoard,
      previewBoundRowsByNode: startRows,
    })
    assert.equal(editTarget.boardId, "b-edit::whale-edit")
    assert.equal(editTarget.boardName, "编辑鲸孪生")
    assert.equal(editTarget.scene, editorBoard.scene)
    assert.equal(editTarget.boundRowsByNode, editRows)

    // 2. Preview from start / home / navigate-board uses active preview board's scene & bindings
    for (const [targetBoard, targetRows, expectedTag] of [
      [startBoard, startRows, "from-start"],
      [homeBoard, homeRows, "from-home"],
      [navigatedBoard, navRows, "from-nav"],
    ] as const) {
      const previewTarget = resolveEditorViewportTarget({
        preview: true,
        isTwinEditMode: true,
        editingBoard: editorBoard,
        editingTwinLayer: {
          id: "whale-edit",
          name: "编辑鲸孪生",
          center: [0, 0, 0],
          size: [10, 1, 10],
          color: [0, 0, 0],
        },
        resolvedScene: editorBoard.scene,
        boundRowsByNode: editRows,
        previewActiveBoard: targetBoard,
        previewBoundRowsByNode: targetRows,
      })
      assert.equal(previewTarget.boardId, targetBoard.id)
      assert.equal(previewTarget.boardName, targetBoard.name)
      assert.equal(previewTarget.scene, targetBoard.scene)
      assert.equal(previewTarget.boundRowsByNode, targetRows)
      assert.equal(
        previewTarget.boundRowsByNode.get(targetBoard.scene.nodes![0]!.id)?.[0]?.tag,
        expectedTag,
      )
    }

    // Verify DTEV dispatch against previewTarget uses startBoard's scene & rows (not editorBoard)
    const startTarget = resolveEditorViewportTarget({
      preview: true,
      isTwinEditMode: false,
      editingBoard: editorBoard,
      editingTwinLayer: null,
      resolvedScene: editorBoard.scene,
      boundRowsByNode: editRows,
      previewActiveBoard: startBoard,
      previewBoundRowsByNode: startRows,
    })
    const paramsUpdated: Array<{ key: string; value: string }> = []
    dispatchEditorViewport3dDtevEvent(
      {
        type: "markerClicked",
        layerId: "",
        nodeId: "start-node",
        markerId: "s1",
        markerKey: "s1",
      },
      {
        scene: startTarget.scene,
        isBoard: false,
        boundRowsByNode: startTarget.boundRowsByNode,
        onUpdateParam: (key, value) => paramsUpdated.push({ key, value }),
        dispatchWindowEvent: noop,
      },
    )
    assert.deepEqual(paramsUpdated, [{ key: "board", value: "from-start" }])

    // Verify SceneEditor.tsx wires viewportTarget into <EditorViewport>
    const sceneEditorSource = fs.readFileSync(
      path.join(editorRoot, "src/components/SceneEditor.tsx"),
      "utf8",
    )
    assert.ok(sceneEditorSource.includes("boardId={viewportTarget.boardId}"))
    assert.ok(sceneEditorSource.includes("boardName={viewportTarget.boardName}"))
    assert.ok(sceneEditorSource.includes("scene={viewportTarget.scene}"))
    assert.ok(sceneEditorSource.includes("boundRowsByNode={viewportTarget.boundRowsByNode}"))
  })

  it("defaults interact-frustum-check Switch to unchecked (false) when frustumCheck is undefined", () => {
    const primUndefined: TwinSceneNode = { id: "p-undef", name: "P", kind: "primitive" }
    const primFalse: TwinSceneNode = { id: "p-false", name: "P", kind: "primitive", frustumCheck: false }
    const primTrue: TwinSceneNode = { id: "p-true", name: "P", kind: "primitive", frustumCheck: true }

    assert.equal(resolveTwinFrustumCheckChecked(primUndefined), false)
    assert.equal(resolveTwinFrustumCheckChecked(primFalse), false)
    assert.equal(resolveTwinFrustumCheckChecked(primTrue), true)

    const uncheckedHtml = renderToStaticMarkup(
      React.createElement(Switch, {
        id: "interact-frustum-check",
        checked: resolveTwinFrustumCheckChecked(primUndefined),
      }),
    )
    assert.match(uncheckedHtml, /aria-checked="false"/)

    const checkedHtml = renderToStaticMarkup(
      React.createElement(Switch, {
        id: "interact-frustum-check",
        checked: resolveTwinFrustumCheckChecked(primTrue),
      }),
    )
    assert.match(checkedHtml, /aria-checked="true"/)

    const inspectorSource = fs.readFileSync(
      path.join(editorRoot, "src/components/InspectorPanel.tsx"),
      "utf8",
    )
    assert.equal(inspectorSource.includes("activeTwinNode.frustumCheck !== false"), false)
    assert.ok(inspectorSource.includes("checked={resolveTwinFrustumCheckChecked(activeTwinNode)}"))
  })
})

describe("M4.3 R3 Remediation UI Regressions", () => {
  it("wires full ChartInteractionCallbacks, dataConditionId gating, and ownerLayerId on fromTwinScene in ProjectPreview custom-event dispatch", () => {
    const layers: EditableLayer[] = [
      {
        id: "layer-hidden",
        name: "HiddenPanel",
        center: [0, 0, 0],
        size: [200, 1, 100],
        color: [0, 0, 0],
        hidden: true,
      },
      {
        id: "popup-layer",
        name: "PopupPanel",
        center: [0, 0, 0],
        size: [200, 1, 100],
        color: [0, 0, 0],
        hidden: true,
      },
      {
        id: "whale-slot-1",
        name: "鲸孪生",
        presetId: "3d-whaletwin",
        center: [0, 0, 0],
        size: [400, 1, 300],
        color: [0, 0, 0],
        interactions: [
          {
            id: "ce-show",
            enabled: true,
            trigger: "custom-event",
            eventName: "probe:custom",
            action: "show-layer",
            target: "layer-hidden",
            delayMs: 0,
          },
          {
            id: "ce-param-gated-false",
            enabled: true,
            trigger: "custom-event",
            eventName: "probe:custom",
            dataConditionId: "cond-false",
            action: "update-param",
            target: "__board__",
            actionPayload: "gatedParam=should-not-run",
            delayMs: 0,
          },
          {
            id: "ce-param-gated-true",
            enabled: true,
            trigger: "custom-event",
            eventName: "probe:custom",
            dataConditionId: "cond-true",
            action: "update-param",
            target: "__board__",
            actionPayload: "gatedParam=allowed",
            delayMs: 0,
          },
          {
            id: "ce-popup",
            enabled: true,
            trigger: "custom-event",
            eventName: "probe:custom",
            action: "control-popup",
            target: "popup-layer",
            actionPayload: "open",
            delayMs: 0,
          },
          {
            id: "ce-payload-write",
            enabled: true,
            trigger: "custom-event",
            eventName: "probe:custom",
            action: "payload-write",
            target: "ds-live",
            actionPayload: '{"ok":true}',
            delayMs: 0,
          },
        ],
        twinScene: {
          schemaVersion: 2,
          view: "scene",
          cuboids: [],
          interactions: [
            {
              id: "twin-self-marker",
              enabled: true,
              trigger: "custom-event",
              eventName: "probe:custom",
              targetNodeId: "mk-node",
              action: "select-marker",
              target: "__self__",
              actionPayload: "mk-9",
              delayMs: 0,
            },
          ],
        },
      },
    ]

    const updatedLayers: Array<{ id: string; patch: Partial<EditableLayer> }> = []
    const updatedParams: Array<{ key: string; value: string }> = []
    const writtenPayloads: Array<{ sourceId: string; payload: unknown }> = []
    const markerSelections: Array<{ slotId: string; markerId: string }> = []

    const mockHost = {
      selectMarker: (slotId: string, markerId: string) => {
        markerSelections.push({ slotId, markerId })
        return true
      },
      deselectMarker: () => true,
      focusMarkerView: () => true,
      setActiveCamera: () => {},
      flyToCameraPreset: () => {},
      switchNodeState: () => true,
    } as unknown as NonNullable<React.ComponentProps<typeof ProjectPreview>["host"]>

    const result = dispatchPreviewCustomEventRules(
      {
        eventName: "probe:custom",
        // Intentionally different detail.layerId to verify Reviewer R2 minor note on fromTwinScene
        layerId: "unrelated-detail-layer",
      },
      {
        boardScene: { view: "board", cuboids: layers },
        orderedBoardIds: ["b1"],
        conditionContext: {
          conditions: [
            {
              id: "cond-false",
              name: "Fails",
              groups: [
                [
                  {
                    sourceId: "builtin:project-params",
                    field: "mode",
                    operator: "=",
                    value: "prod",
                    selector: "first",
                    index: 1,
                  },
                ],
              ],
            },
            {
              id: "cond-true",
              name: "Passes",
              groups: [
                [
                  {
                    sourceId: "builtin:project-params",
                    field: "mode",
                    operator: "=",
                    value: "dev",
                    selector: "first",
                    index: 1,
                  },
                ],
              ],
            },
          ],
          sources: { "builtin:project-params": { mode: "dev" } },
        },
        host: mockHost,
        getLayerEntry: (id) => {
          const found = layers.find((l) => l.id === id)
          return found ? { boardId: "b1", layer: found } : undefined
        },
        updateLayer: (id, patch) => {
          updatedLayers.push({ id, patch })
          const target = layers.find((l) => l.id === id)
          if (target) Object.assign(target, patch)
        },
        updateKitPopup: () => {},
        updateKitTab: () => {},
        setCarouselPlaying: () => {},
        isCarouselPlaying: () => false,
        navigateBoard: () => {},
        onUpdateParam: (key, value) => updatedParams.push({ key, value }),
        onPayloadWrite: (sourceId, payload) => writtenPayloads.push({ sourceId, payload }),
      },
    )

    assert.equal(result.matchedCount, 5)
    assert.ok(updatedLayers.some((u) => u.id === "layer-hidden" && u.patch.hidden === false))
    assert.ok(updatedLayers.some((u) => u.id === "popup-layer" && u.patch.hidden === false))
    assert.deepEqual(updatedParams, [{ key: "gatedParam", value: "allowed" }])
    assert.deepEqual(writtenPayloads, [{ sourceId: "ds-live", payload: { ok: true } }])
    assert.deepEqual(markerSelections, [{ slotId: "whale-slot-1", markerId: "mk-9" }])

    const sceneEditorSource = fs.readFileSync(
      path.join(editorRoot, "src/components/SceneEditor.tsx"),
      "utf8",
    )
    assert.ok(sceneEditorSource.includes("onUpdateLayer={(layerId, patch) =>"))
    assert.ok(sceneEditorSource.includes("onUpdateParam={(key, value) =>"))
    assert.ok(sceneEditorSource.includes("onPayloadWrite={(sourceId, payload) =>"))
  })

  it("keeps mergeScopedTwinRules(__scene__) scoped to board/layer rather than slot::__scene__ in ProjectPreview", () => {
    const mergedSceneRules = mergeScopedTwinRules([], undefined, [
      {
        id: "r-scene-switch",
        enabled: true,
        trigger: "custom-event",
        eventName: "evt-scene-scope",
        action: "switch-state",
        target: "__self__",
        targetStateId: "state-2",
        delayMs: 0,
      },
    ])
    assert.equal(mergedSceneRules[0]?.targetNodeId, "__scene__")

    const embeddedScene: EditableScene = {
      view: "board",
      cuboids: [
        {
          id: "whale-1",
          name: "鲸孪生",
          presetId: "3d-whaletwin",
          center: [0, 0, 0],
          size: [400, 1, 300],
          color: [0, 0, 0],
          twinScene: {
            schemaVersion: 2,
            view: "scene",
            cuboids: [],
            interactions: mergedSceneRules,
          },
        },
      ],
    }
    const collectedEmbedded = collectSceneCustomEventRules(embeddedScene)
    assert.equal(collectedEmbedded[0]?.rule.target, "whale-1")
    assert.notEqual(collectedEmbedded[0]?.rule.target, "whale-1::__scene__")

    const rootScene: EditableScene = {
      view: "scene",
      cuboids: [],
      interactions: mergedSceneRules,
    }
    const collectedRoot = collectSceneCustomEventRules(rootScene)
    assert.equal(collectedRoot[0]?.rule.target, "__scene__")
    assert.ok(!collectedRoot[0]?.rule.target.includes("::__scene__"))

    const nodeStateCalls: Array<[string, string, string]> = []
    const boardStateCalls: Array<[string, string | undefined]> = []
    const mockHost = {
      switchNodeState: (slotId: string, nodeId: string, stateName: string) => {
        nodeStateCalls.push([slotId, nodeId, stateName])
        return true
      },
    } as unknown as NonNullable<React.ComponentProps<typeof ProjectPreview>["host"]>

    dispatchPreviewCustomEventRules(
      { eventName: "evt-scene-scope" },
      {
        boardScene: embeddedScene,
        orderedBoardIds: ["b1"],
        host: mockHost,
        getLayerEntry: (id) => {
          const found = embeddedScene.cuboids.find((l) => l.id === id)
          return found ? { boardId: "b1", layer: found } : undefined
        },
        updateLayer: () => {},
        updateKitPopup: () => {},
        updateKitTab: () => {},
        setCarouselPlaying: () => {},
        isCarouselPlaying: () => false,
        navigateBoard: () => {},
        onSwitchState: (stateId, targetLayerId) => boardStateCalls.push([stateId, targetLayerId]),
      },
    )

    assert.equal(nodeStateCalls.length, 0)
    assert.deepEqual(boardStateCalls, [["state-2", "whale-1"]])

    boardStateCalls.length = 0
    dispatchPreviewCustomEventRules(
      { eventName: "evt-scene-scope" },
      {
        boardScene: rootScene,
        orderedBoardIds: ["b1"],
        host: mockHost,
        getLayerEntry: () => undefined,
        updateLayer: () => {},
        updateKitPopup: () => {},
        updateKitTab: () => {},
        setCarouselPlaying: () => {},
        isCarouselPlaying: () => false,
        navigateBoard: () => {},
        onSwitchState: (stateId, targetLayerId) => boardStateCalls.push([stateId, targetLayerId]),
      },
    )
    assert.equal(nodeStateCalls.length, 0)
    assert.deepEqual(boardStateCalls, [["state-2", undefined]])
  })
})

describe("M4.3 R4 Remediation UI Regressions", () => {
  it("resolves embedded 3d-whaletwin marker/popup targets and gates DTEV rules by dataConditionId in EditorViewport", () => {
    const scene: EditableScene = {
      view: "board",
      cuboids: [
        {
          id: "popup-pump-1",
          name: "PumpPopup",
          center: [0, 0, 0],
          size: [200, 1, 120],
          color: [0, 0, 0],
          hidden: true,
        },
        {
          id: "whale-slot-1",
          name: "鲸孪生",
          presetId: "3d-whaletwin",
          center: [0, 0, 0],
          size: [400, 1, 300],
          color: [0, 0, 0],
          interactions: [
            {
              id: "layer-cond-false",
              enabled: true,
              trigger: "objectClick",
              dataConditionId: "cond-false",
              action: "update-param",
              target: "__board__",
              actionPayload: "layerParam=blocked",
              delayMs: 0,
            },
            {
              id: "layer-cond-true",
              enabled: true,
              trigger: "objectClick",
              dataConditionId: "cond-true",
              action: "update-param",
              target: "__board__",
              actionPayload: "layerParam=passed",
              delayMs: 0,
            },
          ],
          twinScene: {
            schemaVersion: 2,
            view: "scene",
            cuboids: [],
            nodes: [
              {
                id: "pump-1",
                name: "Pump 1",
                kind: "gltfModel",
                popup: { enabled: true, panelUid: "popup-pump-1", mode: "2dFollow", showMode: "carousel" },
              },
            ],
            interactions: [
              {
                id: "twin-select-mk",
                enabled: true,
                trigger: "objectClick",
                targetNodeId: "pump-1",
                action: "select-marker",
                target: "__board__",
                actionPayload: "mk-1",
                delayMs: 0,
              },
              {
                id: "twin-deselect-mk",
                enabled: true,
                trigger: "objectClick",
                targetNodeId: "pump-1",
                action: "deselect-marker",
                target: "__board__",
                actionPayload: "",
                delayMs: 0,
              },
              {
                id: "twin-popup-self",
                enabled: true,
                trigger: "objectClick",
                targetNodeId: "pump-1",
                action: "control-popup",
                target: "__self__",
                actionPayload: "open",
                delayMs: 0,
              },
              {
                id: "twin-cond-false",
                enabled: true,
                trigger: "objectClick",
                targetNodeId: "pump-1",
                dataConditionId: "cond-false",
                action: "update-param",
                target: "__board__",
                actionPayload: "twinParam=blocked",
                delayMs: 0,
              },
              {
                id: "twin-cond-true",
                enabled: true,
                trigger: "objectClick",
                targetNodeId: "pump-1",
                dataConditionId: "cond-true",
                action: "update-param",
                target: "__board__",
                actionPayload: "twinParam=passed",
                delayMs: 0,
              },
            ],
          },
        },
      ],
    }

    const markerActions: Array<{
      action: "select-marker" | "deselect-marker" | "switch-marker-view"
      slotId: string
      markerKey?: string
    }> = []
    const popupControls: Array<{ targetId: string; payload?: string }> = []
    const updatedParams: Array<{ key: string; value: string }> = []

    const handled = dispatchEditorViewport3dDtevEvent(
      {
        type: "objectClicked",
        layerId: "whale-slot-1",
        nodeId: "pump-1",
        hitPoint: [0, 0, 0],
        button: 0,
      },
      {
        scene,
        isBoard: true,
        conditionContext: {
          conditions: [
            {
              id: "cond-false",
              name: "Fails",
              groups: [
                [
                  {
                    sourceId: "builtin:project-params",
                    field: "env",
                    operator: "=",
                    value: "prod",
                    selector: "first",
                    index: 1,
                  },
                ],
              ],
            },
            {
              id: "cond-true",
              name: "Passes",
              groups: [
                [
                  {
                    sourceId: "builtin:project-params",
                    field: "env",
                    operator: "=",
                    value: "dev",
                    selector: "first",
                    index: 1,
                  },
                ],
              ],
            },
          ],
          sources: { "builtin:project-params": { env: "dev" } },
        },
        onMarkerAction: (action, slotId, markerKey) =>
          markerActions.push({ action, slotId, markerKey }),
        onControlPopup: (targetId, payload) => popupControls.push({ targetId, payload }),
        onUpdateParam: (key, value) => updatedParams.push({ key, value }),
        dispatchWindowEvent: noop,
      },
    )

    assert.equal(handled, true)
    assert.deepEqual(markerActions, [
      { action: "select-marker", slotId: "whale-slot-1", markerKey: "mk-1" },
      { action: "deselect-marker", slotId: "whale-slot-1", markerKey: "" },
    ])
    assert.deepEqual(popupControls, [{ targetId: "popup-pump-1", payload: "open" }])
    assert.deepEqual(updatedParams, [
      { key: "twinParam", value: "passed" },
      { key: "layerParam", value: "passed" },
    ])
  })

  it("routes __scene__ switch-state to setStateMode and excludes * sentinels from switchNodeState in SceneEditor", () => {
    const nodeCalls: Array<[string, string, string]> = []
    const layerStateOverrides: Array<[string, string]> = []
    let clearedLayerOverrides = 0
    const stateModes: string[] = []

    const makeDeps = (overrides?: Partial<Parameters<typeof dispatchViewportSwitchState>[2]>) => ({
      preview: true,
      activeSceneIs3d: true,
      previewLookupLayers: [{ id: "layer-1" }],
      switchNodeState: (slotId: string, nodeId: string, stateName: string) => {
        nodeCalls.push([slotId, nodeId, stateName])
      },
      setPreviewLayerStateOverride: (id: string, nextState: string) => {
        layerStateOverrides.push([id, nextState])
      },
      clearPreviewLayerStateOverrides: () => {
        clearedLayerOverrides += 1
      },
      setStateMode: (nextState: string) => {
        stateModes.push(nextState)
      },
      ...overrides,
    })

    // 1) Top-level 3D scene DTEV switch-state ("__scene__") must call setStateMode, not return early
    dispatchViewportSwitchState("night", "__scene__", makeDeps())
    assert.equal(nodeCalls.length, 0)
    assert.equal(clearedLayerOverrides, 1)
    assert.deepEqual(stateModes, ["night"])

    // 2) Direct callback call with "__scene__" also calls setStateMode
    applyChartSwitchStateCallback("alarm", "__scene__", makeDeps())
    assert.equal(clearedLayerOverrides, 2)
    assert.deepEqual(stateModes, ["night", "alarm"])

    // 3) "*" and "whale-slot-1::*" must NOT invoke switchNodeState
    dispatchViewportSwitchState("fault", "*", makeDeps({ activeSceneIs3d: true }))
    dispatchViewportSwitchState("fault", "*", makeDeps({ activeSceneIs3d: false }))
    dispatchViewportSwitchState("fault", "whale-slot-1::*", makeDeps({ activeSceneIs3d: false }))
    assert.equal(nodeCalls.length, 0)

    // 4) Embedded concrete node "whale-slot-1::pump-1" still routes to switchNodeState
    dispatchViewportSwitchState("running", "whale-slot-1::pump-1", makeDeps({ activeSceneIs3d: false }))
    assert.deepEqual(nodeCalls, [["whale-slot-1", "pump-1", "running"]])

    // 5) Embedded layer state override "layer-1" routes to setPreviewLayerStateOverride
    dispatchViewportSwitchState("active", "layer-1", makeDeps({ activeSceneIs3d: false }))
    assert.deepEqual(layerStateOverrides, [["layer-1", "active"]])
  })

  it("resolves control-popup node.popup.panelUid and marker targetNodeId fallback for target='__self__' in ProjectPreview", () => {
    const layers: EditableLayer[] = [
      {
        id: "popup-kit",
        name: "PopupKit",
        center: [0, 0, 0],
        size: [240, 1, 160],
        color: [0, 0, 0],
        hidden: true,
        kit: {
          templateId: "popup-template",
          widgetType: "widget.group.popup",
          source: { name: "弹窗", width: 240, height: 160, layer_props: {} } as NonNullable<
            EditableLayer["kit"]
          >["source"],
          popupOpen: false,
        },
      },
      {
        id: "whale-1",
        name: "鲸孪生",
        presetId: "3d-whaletwin",
        center: [0, 0, 0],
        size: [400, 1, 300],
        color: [0, 0, 0],
        twinScene: {
          schemaVersion: 2,
          view: "scene",
          cuboids: [],
          nodes: [
            {
              id: "pump-1",
              name: "Pump 1",
              kind: "gltfModel",
              popup: { enabled: true, panelUid: "popup-kit", mode: "2dFollow", showMode: "click" },
            },
            {
              id: "marker-1",
              name: "Marker 1",
              kind: "marker",
            },
          ],
          interactions: [
            {
              id: "ce-popup-self",
              enabled: true,
              trigger: "custom-event",
              eventName: "probe:twin-self",
              targetNodeId: "pump-1",
              action: "control-popup",
              target: "__self__",
              actionPayload: "open",
              delayMs: 0,
            },
            {
              id: "ce-marker-self",
              enabled: true,
              trigger: "custom-event",
              eventName: "probe:twin-self",
              targetNodeId: "marker-1",
              action: "select-marker",
              target: "__self__",
              actionPayload: "",
              delayMs: 0,
            },
            {
              id: "ce-marker-view-self",
              enabled: true,
              trigger: "custom-event",
              eventName: "probe:twin-self",
              targetNodeId: "marker-1",
              action: "switch-marker-view",
              target: "__self__",
              actionPayload: "",
              delayMs: 0,
            },
          ],
        },
      },
    ]

    const collected = collectSceneCustomEventRules({ view: "board", cuboids: layers })
    assert.equal(collected.find((c) => c.rule.id === "ce-popup-self")?.rule.target, "popup-kit")
    assert.equal(collected.find((c) => c.rule.id === "ce-marker-self")?.rule.target, "whale-1::marker-1")
    assert.equal(collected.find((c) => c.rule.id === "ce-marker-view-self")?.rule.target, "whale-1::marker-1")

    const updatedLayers: Array<{ id: string; patch: Partial<EditableLayer> }> = []
    const kitPopups: Array<{ boardId: string; layerId: string; openNext: boolean }> = []
    const markerSelections: Array<{ slotId: string; markerId: string }> = []
    const markerViews: Array<{ slotId: string; markerId: string }> = []

    const mockHost = {
      selectMarker: (slotId: string, markerId: string) => {
        markerSelections.push({ slotId, markerId })
        return true
      },
      focusMarkerView: (slotId: string, markerId: string) => {
        markerViews.push({ slotId, markerId })
        return true
      },
    } as unknown as NonNullable<React.ComponentProps<typeof ProjectPreview>["host"]>

    const result = dispatchPreviewCustomEventRules(
      { eventName: "probe:twin-self" },
      {
        boardScene: { view: "board", cuboids: layers },
        orderedBoardIds: ["b1"],
        host: mockHost,
        getLayerEntry: (id) => {
          const found = layers.find((l) => l.id === id)
          return found ? { boardId: "b1", layer: found } : undefined
        },
        updateLayer: (id, patch) => updatedLayers.push({ id, patch }),
        updateKitPopup: (boardId, layerId, openNext) =>
          kitPopups.push({ boardId, layerId, openNext }),
        updateKitTab: () => {},
        setCarouselPlaying: () => {},
        isCarouselPlaying: () => false,
        navigateBoard: () => {},
      },
    )

    assert.equal(result.matchedCount, 3)
    assert.equal(updatedLayers.length, 0)
    assert.deepEqual(kitPopups, [{ boardId: "b1", layerId: "popup-kit", openNext: true }])
    assert.deepEqual(markerSelections, [{ slotId: "whale-1", markerId: "marker-1" }])
    assert.deepEqual(markerViews, [{ slotId: "whale-1", markerId: "marker-1" }])
  })
})
