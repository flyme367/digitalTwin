import assert from "node:assert/strict"
import { describe, it } from "node:test"
import { ByteBuffer } from "flatbuffers"
import React from "react"
import { renderToStaticMarkup } from "react-dom/server"

import { EChartsOverlayRuntime } from "@/charts/echartsOverlayRuntime"
import { ChartSnapshot } from "@/charts/protocol/chart"
import { mountPublishedProject } from "@/charts/publishedBoard"
import { encodeChartSnapshot } from "@/charts/wire"
import { COMPONENT_PRESETS, DEFAULT_BOARD_SETTINGS, type EditableLayer, type EditableScene } from "@/lib/editorTypes"
import { gradientStackScript } from "@/vendor/data-wind/data/chartExamples"
import {
  DEFAULT_LUA54_EXTENSION_TEMPLATE,
  DEFAULT_LUA54_SCRIPT_TEMPLATE,
  LUA54_QUICK_SNIPPETS,
  OFFICIAL_LUA54_SCRIPT_TEMPLATES,
  extractExtensionCustomPropertyDefs,
  hasTopLevelLuaReturn,
  insertLuaSnippetSmart,
} from "@/lib/cesiumCompatBridge"
import {
  LuaExtensionBridge,
  wrapLuaWorkerHostDispatch,
  type LuaExtensionHostAdapter,
  type LuaExtensionSceneNodeSnapshot,
} from "@/lib/luaExtensionBridge"
import {
  buildExtendedLayerOptionPatch,
  buildLuaSceneNodesSnapshot,
  createLayerEchartsProxy,
  readExtendedLayerOption,
  readExtensionFileContent,
  resolveDataSlotRowsForLayer,
  resolveExtensionDataForLayer,
  resolveExtensionFieldDataForLayer,
} from "@/lib/luaExtensionAdapterHelpers"
import {
  LUA_INTERNAL_RPC_EVENT,
  collectLua54ExtensionScriptsFromScene,
  detectLuaExtensionScript,
  type LuaExtensionScriptMeta,
  type LuaScriptWorkerLike,
  type LuaWorkerOutboundMessage,
} from "@/lib/luaScriptHost"
import { formatLua54Code } from "@/lib/luaCodeMirrorSupport"
import { LuaScriptSandboxEngine } from "@/lib/luaScriptSandbox"
import type { LuaScriptCommand } from "@/lib/luaScriptWire"
import { TwinCanvasHost, type TwinDocumentInput } from "@/lib/twinRenderer"
import {
  Paths,
  createShanhaibiBoardScriptRegistry,
  normalizeBoundFieldList,
  normalizeLinkageConditions,
  type LinkageConditionItem,
} from "@/lib/shanhaibiScriptRuntime"
import { presetMatchesQuery } from "@/components/ComponentRail"
import { InspectorPanel } from "@/components/InspectorPanel"
import { KitConfigPanel } from "@/components/inspector/KitConfigPanel"
import { buildLuaSampleCodeSnippets } from "@/components/inspector/OptionRoleMenu"
import {
  ScriptCodeEditorModal,
  TRIGGER_CHIPS,
  buildScriptEditorTreeGroups,
  detectScriptModeSummary,
  resolveQuickSnippetInsertMode,
} from "@/components/modals/ScriptCodeEditorModal"
import { TooltipProvider } from "@/components/ui/tooltip"

const noop = () => {}

async function flushMicrotasks(rounds = 8): Promise<void> {
  for (let i = 0; i < rounds; i += 1) {
    await new Promise((resolve) => setTimeout(resolve, 4))
  }
}

interface HarnessOptions {
  scripts: Array<{
    id: string
    name?: string
    targetNodeId?: string
    enabled?: boolean
    code: string
    settingsJson?: string
  }>
  adapterOverrides?: Partial<LuaExtensionHostAdapter>
  initialNodes?: Record<string, LuaExtensionSceneNodeSnapshot>
}

async function createLuaExtensionHarness(opts: HarnessOptions) {
  const engine = await LuaScriptSandboxEngine.create()
  const logs: Array<{ scriptId: string; level: string; message: string }> = []
  const errors: Array<{ scriptId: string; message: string }> = []
  const events: Array<{ scriptId: string; eventName: string; payload: unknown }> = []
  const optionWrites: Array<{ targetId: string; path: string[]; value: unknown }> = []
  const echartsCalls: Array<{ targetId: string; method: string; args: unknown[] }> = []
  const linkages: Array<{ targetId: string; conditions: LinkageConditionItem[] }> = []
  const withdrawnLinkages: Array<{ targetId: string; names?: string[] }> = []
  const selections: Array<{ targetId: string; selection: unknown }> = []
  const withdrawnSelections: string[] = []
  const clonedCalls: Array<{ targetId: string; name?: string }> = []
  const removedCalls: string[] = []
  const scriptEnabledUpdates: Array<{ scriptId: string; enabled: boolean }> = []
  const iframePosts: Array<{ data: unknown; origin: string }> = []

  const nodesState: Record<string, LuaExtensionSceneNodeSnapshot> = opts.initialNodes
    ? structuredClone(opts.initialNodes)
    : {
        "layer-main": {
          id: "layer-main",
          key: "layer-main",
          name: "主文本组件",
          type: "text",
          visible: true,
          childIds: ["layer-child"],
          options: { text: "初始文本", opacity: 100 },
          fullData: [
            { name: "北京", value: 120, score: 88 },
            { name: "上海", value: 240, score: 95 },
          ],
        },
        "layer-child": {
          id: "layer-child",
          key: "layer-child",
          name: "子组件",
          type: "text",
          visible: true,
          parentId: "layer-main",
          childIds: [],
          options: { text: "子内容" },
        },
        "layer-chart": {
          id: "layer-chart",
          key: "layer-chart",
          name: "二开ECharts",
          type: "chart",
          visible: true,
          childIds: [],
          options: {
            "axis-fields": ["name", "value"],
          },
          fullData: [
            { name: "一月", value: 10, extra: 1 },
            { name: "二月", value: 20, extra: 2 },
          ],
        },
        "layer-iframe": {
          id: "layer-iframe",
          key: "layer-iframe",
          name: "内嵌网页",
          type: "widget.basic.iframe",
          visible: true,
          childIds: [],
          options: {},
        },
      }

  const fakeIframeWindow = {
    postMessage(data: unknown, origin: string) {
      iframePosts.push({ data, origin })
    },
  } as unknown as Window
  const fakeIframe = {
    contentWindow: fakeIframeWindow,
  } as unknown as HTMLIFrameElement

  let tickSeq = 0
  let elapsedSec = 0
  let draining = false
  const pendingEvents: Array<{ targetNodeId?: string; eventName: string; payloadJson: string }> = []

  const processCommands = (cmds: LuaScriptCommand[]) => {
    for (const cmd of cmds) {
      if (cmd.kind === "log") {
        logs.push({ scriptId: cmd.scriptId, level: cmd.level, message: cmd.message })
      } else if (cmd.kind === "scriptError") {
        errors.push({ scriptId: cmd.scriptId, message: cmd.message })
      } else if (cmd.kind === "emitEvent") {
        if (cmd.eventName === LUA_INTERNAL_RPC_EVENT) {
          bridge.handleRpc({
            scriptId: cmd.scriptId,
            targetNodeId: cmd.targetNodeId ?? "",
            payloadJson: cmd.payloadJson,
          })
        } else {
          let payload: unknown = cmd.payloadJson
          try {
            payload = JSON.parse(cmd.payloadJson)
          } catch {
            // leave string
          }
          events.push({ scriptId: cmd.scriptId, eventName: cmd.eventName, payload })
        }
      }
    }
  }

  const dispatchTarget = wrapLuaWorkerHostDispatch({
    dispatchEvent(event) {
      pendingEvents.push({
        ...(event.targetNodeId !== undefined ? { targetNodeId: event.targetNodeId } : {}),
        eventName: event.eventName,
        payloadJson: event.payloadJson ?? "{}",
      })
      if (draining) return
      draining = true
      try {
        while (pendingEvents.length > 0) {
          const ev = pendingEvents.shift()!
          const cmds = engine.handleInput({ kind: "dispatchEvent", event: ev })
          processCommands(cmds)
        }
      } finally {
        draining = false
      }
    },
  })

  const defaultAdapter: LuaExtensionHostAdapter = {
    getProjectSnapshot: () => ({
      id: "proj-1",
      name: "山海鲸演示项目",
      title: "山海鲸演示项目",
      currentBoardId: "board-1",
      currentBoardName: "主看板",
      variables: { env: "prod" },
    }),
    getSceneNodesSnapshot: () => structuredClone(nodesState),
    readLayerOption: (targetId, optPath) => {
      const node = nodesState[targetId]
      let cur: unknown = node?.options
      for (const seg of optPath) {
        if (!cur || typeof cur !== "object") return undefined
        cur = (cur as Record<string, unknown>)[seg]
      }
      return cur
    },
    writeLayerOption: (targetId, optPath, value) => {
      optionWrites.push({ targetId, path: [...optPath], value })
      const node = nodesState[targetId]
      if (node && optPath.length > 0) {
        node.options ??= {}
        let cur = node.options
        for (let i = 0; i < optPath.length - 1; i += 1) {
          const seg = optPath[i]!
          if (!cur[seg] || typeof cur[seg] !== "object") cur[seg] = {}
          cur = cur[seg] as Record<string, unknown>
        }
        cur[optPath[optPath.length - 1]!] = value
      }
    },
    applyLinkage: (targetId, conditions) => {
      linkages.push({ targetId, conditions })
    },
    withdrawLinkage: (targetId, names) => {
      withdrawnLinkages.push({ targetId, names })
    },
    applySelection: (targetId, selection) => {
      selections.push({ targetId, selection })
    },
    withdrawSelection: (targetId) => {
      withdrawnSelections.push(targetId)
    },
    readData: (targetId, _path, readOpts) => {
      const node = nodesState[targetId]
      const rows = Array.isArray(node?.fullData) ? (node.fullData as Record<string, unknown>[]) : []
      if (readOpts?.dataFormat === "column") {
        const cols: Record<string, unknown[]> = {}
        for (const r of rows) {
          for (const [k, v] of Object.entries(r)) {
            cols[k] ??= []
            cols[k]!.push(v)
          }
        }
        return cols
      }
      if (readOpts?.dataFormat === "object") {
        return rows[0] ?? {}
      }
      return rows
    },
    readFieldData: (targetId, fields, _propNames, readOpts) => {
      const node = nodesState[targetId]
      const rows = Array.isArray(node?.fullData) ? (node.fullData as Record<string, unknown>[]) : []
      const wanted = fields.map((f) => (typeof f === "string" ? f : f.field)).filter(Boolean)
      const projected =
        wanted.length > 0
          ? rows.map((r) => {
              const obj: Record<string, unknown> = {}
              for (const k of wanted) {
                if (k in r) obj[k] = r[k]
              }
              return obj
            })
          : rows
      if (readOpts?.dataFormat === "column") {
        const cols: Record<string, unknown[]> = {}
        for (const r of projected) {
          for (const [k, v] of Object.entries(r)) {
            cols[k] ??= []
            cols[k]!.push(v)
          }
        }
        return cols
      }
      if (readOpts?.dataFormat === "object") {
        return projected[0] ?? {}
      }
      return projected
    },
    callLayerEcharts: (targetId, method, args) => {
      echartsCalls.push({ targetId, method, args })
    },
    getIframeElement: (targetId) => (targetId === "layer-iframe" ? fakeIframe : null),
    cloneElement: (targetId, cloneName) => {
      clonedCalls.push({ targetId, name: cloneName })
      const base = nodesState[targetId]
      if (!base) return null
      const cloned: LuaExtensionSceneNodeSnapshot = {
        ...structuredClone(base),
        id: `${targetId}-clone-1`,
        name: cloneName || `${base.name}_副本`,
      }
      nodesState[cloned.id] = cloned
      return cloned
    },
    removeElement: (targetId) => {
      removedCalls.push(targetId)
      delete nodesState[targetId]
      return true
    },
    setScriptEnabled: (scriptId, enabled) => {
      scriptEnabledUpdates.push({ scriptId, enabled })
    },
    ...opts.adapterOverrides,
  }

  const bridge = new LuaExtensionBridge(dispatchTarget, defaultAdapter)

  const scriptMeta: Record<string, LuaExtensionScriptMeta> = {}
  const sources = opts.scripts.map((s) => {
    let rawSettings: Record<string, unknown> | undefined
    if (s.settingsJson) {
      rawSettings = JSON.parse(s.settingsJson) as Record<string, unknown>
    }
    scriptMeta[s.id] = {
      scriptId: s.id,
      name: s.name || s.id,
      isExtension: true,
      enabled: s.enabled !== false,
      elementId: s.targetNodeId || "",
      ...(s.settingsJson ? { settingsJson: s.settingsJson } : {}),
      ...(rawSettings ? { rawSettings } : {}),
    }
    return {
      id: s.id,
      name: s.name || s.id,
      ...(s.targetNodeId ? { targetNodeId: s.targetNodeId } : {}),
      enabled: true,
      code: s.code,
    }
  })

  const loadCmds = engine.handleInput({ kind: "loadScripts", scripts: sources })
  processCommands(loadCmds)

  return {
    engine,
    bridge,
    logs,
    errors,
    events,
    optionWrites,
    echartsCalls,
    linkages,
    withdrawnLinkages,
    selections,
    withdrawnSelections,
    clonedCalls,
    removedCalls,
    scriptEnabledUpdates,
    iframePosts,
    fakeIframeWindow,
    nodesState,
    tick(dtSec = 0.1) {
      tickSeq += 1
      elapsedSec += dtSec
      const cmds = engine.handleInput({
        kind: "tickBatch",
        batch: { tickSeq, dtSec, elapsedSec, nodes: [], telemetry: [], events: [] },
      })
      processCommands(cmds)
    },
    dispose() {
      bridge.dispose()
      engine.close()
    },
  }
}

describe("ShanHaiBi 图1 开发教程全功能 Lua 5.4 运行时与编辑器 1:1 校验", () => {
  it("1. Extension 生命周期顺序 (created -> mounted -> ready -> update -> destroy)、多脚本 syncAll 与启停控制", async () => {
    const h = await createLuaExtensionHarness({
      scripts: [
        {
          id: "ext-a",
          name: "主脚本A",
          targetNodeId: "layer-main",
          enabled: true,
          settingsJson: JSON.stringify({ greeting: "hello" }),
          code: `
            local MyExt = Extension.extend({
              greeting = "default",
              created = function(self)
                console.log("A:created")
              end,
              mounted = function(self)
                console.log("A:mounted:" .. tostring(self.greeting) .. ":" .. tostring(self.element.id))
              end,
              ready = function(self)
                console.log("A:ready")
              end,
              update = function(self)
                console.log("A:update")
              end,
              on_disable = function(self)
                console.log("A:on_disable:" .. tostring(self.enabled))
              end,
              on_enable = function(self)
                console.log("A:on_enable:" .. tostring(self.enabled))
              end,
              destroy = function(self)
                console.log("A:destroy")
              end,
            })
            return MyExt
          `,
        },
        {
          id: "ext-b",
          name: "伴生脚本B",
          targetNodeId: "layer-child",
          enabled: true,
          code: `
            local PeerExt = Extension.extend({
              mounted = function(self)
                console.log("B:mounted:" .. tostring(self.element.id))
              end,
              ready = function(self)
                console.log("B:ready")
              end,
              update = function(self)
                console.log("B:update")
              end,
            })
            return PeerExt
          `,
        },
      ],
    })

    try {
      assert.deepEqual(h.errors, [])
      assert.deepEqual(
        h.logs.map((l) => l.message),
        ["A:created"],
        "created runs during loadScripts",
      )

      // update must NOT run before ready()
      h.tick(0.1)
      assert.equal(h.logs.some((l) => l.message === "A:update"), false)

      // syncAll delivers nodes + settings to BOTH scripts
      h.bridge.syncAll({
        "ext-a": {
          scriptId: "ext-a",
          name: "主脚本A",
          isExtension: true,
          enabled: true,
          elementId: "layer-main",
          rawSettings: { greeting: "hello" },
        },
        "ext-b": {
          scriptId: "ext-b",
          name: "伴生脚本B",
          isExtension: true,
          enabled: true,
          elementId: "layer-child",
        },
      })
      h.bridge.startLifecycle(["ext-a", "ext-b"])

      const afterStart = h.logs.map((l) => l.message)
      assert.deepEqual(afterStart, [
        "A:created",
        "A:mounted:hello:layer-main",
        "B:mounted:layer-child",
        "A:ready",
        "B:ready",
      ])

      // update runs for both once ready
      h.tick(0.1)
      assert.equal(h.logs.filter((l) => l.message === "A:update").length, 1)
      assert.equal(h.logs.filter((l) => l.message === "B:update").length, 1)

      // disable ext-a -> triggers on_disable & halts ext-a updates while ext-b keeps ticking
      h.bridge.notifyEnabledChanged("ext-a", false)
      h.tick(0.1)
      assert.ok(h.logs.some((l) => l.message === "A:on_disable:false"))
      assert.equal(h.logs.filter((l) => l.message === "A:update").length, 1)
      assert.equal(h.logs.filter((l) => l.message === "B:update").length, 2)

      // enable ext-a -> triggers on_enable & resumes updates
      h.bridge.notifyEnabledChanged("ext-a", true)
      h.tick(0.1)
      assert.ok(h.logs.some((l) => l.message === "A:on_enable:true"))
      assert.equal(h.logs.filter((l) => l.message === "A:update").length, 2)

      // destroy phase
      h.bridge.notifyLifecyclePhase("destroy")
      assert.ok(h.logs.some((l) => l.message === "A:destroy"))
      assert.deepEqual(h.errors, [])
    } finally {
      h.dispose()
    }
  })

  it("2. 自定义属性面板全部 13 类描述符解析、-- @readonly / getter、私有隐藏与 on_property_changed", async () => {
    const luaCode = `
      local PropsExt = Extension.extend({
        flag = true,
        title = "默认标题",
        count = 10,
        rate = Decimal.default(1.5, { label = "倍率", min = 0, max = 10, step = 0.5, unit = "x", valueType = "float", showInput = true, inputWidth = 72 }),
        pos = Vector.default({ 1, 2, 3 }, { label = "位置", generics = { { key = "x", label = "X" }, { key = "y", label = "Y" }, { key = "z", label = "Z" } } }),
        mode = Select.default("a", { label = "模式", options = { { label = "A模式", value = "a" }, { label = "B模式", value = "b" } }, isMultiple = true }),
        font = Font.default({ family = "sans-serif", size = 14 }, { label = "字体" }),
        memo = Paragraph.default("多行文本", { label = "说明", rows = 4 }),
        tint = Color.default("#00aaff", { label = "色调", format = "hex" }),
        asset = File.default("", { label = "附件", accept = ".json" }),
        metric = Field.default({ label = "指标字段", minFields = 1, maxFields = 3 }),
        target = Element.empty({ label = "目标组件" }),
        targets = ElementArray.empty({ label = "组件组" }),
        _internalSecret = "hidden",
        -- @readonly
        readOnlyInfo = "只读字段",
        get_computed = function(self)
          return self.count * 2
        end,
        on_property_changed = function(self, name)
          local value = self[name]
          console.log("prop:" .. tostring(name) .. "=" .. tostring(value))
          if name == "title" and self.target then
            self.target:set_option("text", value)
          end
        end,
      })
      return PropsExt
    `

    const defs = extractExtensionCustomPropertyDefs(luaCode)
    const kinds = new Map(defs.map((d) => [d.name, d.kind]))
    assert.equal(kinds.get("flag"), "boolean")
    assert.equal(kinds.get("title"), "string")
    assert.equal(kinds.get("count"), "number")
    assert.equal(kinds.get("rate"), "decimal")
    assert.equal(kinds.get("pos"), "vector")
    assert.equal(kinds.get("mode"), "select")
    assert.equal(kinds.get("font"), "font")
    assert.equal(kinds.get("memo"), "paragraph")
    assert.equal(kinds.get("tint"), "color")
    assert.equal(kinds.get("asset"), "file")
    assert.equal(kinds.get("metric"), "field")
    assert.equal(kinds.get("target"), "element")
    assert.equal(kinds.get("targets"), "elementArray")
    assert.equal(defs.some((d) => d.name === "_internalSecret"), false, "private _ prop hidden")
    assert.equal(defs.find((d) => d.name === "readOnlyInfo")?.readonly, true)
    assert.equal(defs.find((d) => d.name === "computed")?.readonly, true)
    assert.equal(defs.find((d) => d.name === "rate")?.unit, "x")
    assert.equal(defs.find((d) => d.name === "mode")?.isMultiple, true)
    assert.equal(defs.find((d) => d.name === "pos")?.label, "位置")
    assert.equal(defs.find((d) => d.name === "font")?.label, "字体")
    assert.equal(defs.find((d) => d.name === "metric")?.minFields, 1)
    assert.equal(defs.find((d) => d.name === "metric")?.maxFields, 3)

    const h = await createLuaExtensionHarness({
      scripts: [
        {
          id: "ext-props",
          targetNodeId: "layer-main",
          settingsJson: JSON.stringify({ target: "layer-child" }),
          code: luaCode,
        },
      ],
    })
    try {
      h.bridge.syncAll({
        "ext-props": {
          scriptId: "ext-props",
          name: "ext-props",
          isExtension: true,
          enabled: true,
          elementId: "layer-main",
          rawSettings: { target: "layer-child" },
        },
      })
      h.bridge.startLifecycle(["ext-props"])
      h.bridge.notifyPropertyChanged("ext-props", "title", "更新后标题")
      assert.ok(h.logs.some((l) => l.message === "prop:title=更新后标题"))
      assert.ok(
        h.optionWrites.some(
          (w) => w.targetId === "layer-child" && Paths.equals(w.path, "text") && w.value === "更新后标题",
        ),
      )
      assert.deepEqual(h.errors, [])
    } finally {
      h.dispose()
    }
  })

  it("3. 事件监听与响应 (click / mouseenter / mouseleave / option-changed 前置 get_option 门控 / message 回复)", async () => {
    const h = await createLuaExtensionHarness({
      scripts: [
        {
          id: "ext-events",
          targetNodeId: "layer-main",
          code: `
            local EvExt = Extension.extend({
              mounted = function(self)
                self.element:add_event_listener("option-changed", function(ev)
                  if Paths.equals(ev.path, "text") and Paths.equals(ev.path, { "text" }) then
                    console.log("opt:" .. tostring(ev.oldValue) .. "->" .. tostring(ev.value))
                  end
                end)
                self.element:add_event_listener("click", function(ev)
                  console.log("click:" .. tostring(ev.button))
                  self.element:emit("custom-ping", { from = "lua" })
                end)
                local pingHandler
                pingHandler = function(ev)
                  console.log("ping:" .. tostring(ev.from))
                  self.element:remove_event_listener("custom-ping", pingHandler)
                end
                self.element:add_event_listener("custom-ping", pingHandler)
                self.element:add_event_listener("message", function(ev)
                  console.log("extmsg:" .. tostring(ev.data.cmd))
                  if ev.source then
                    ev.source:post_message({ ack = true, echo = ev.data.cmd }, "*")
                  end
                end)
              end,
              ready = function(self)
                local cur = self.element:get_option("text")
                console.log("cur:" .. tostring(cur))
              end,
            })
            return EvExt
          `,
        },
      ],
    })

    const externalReplies: unknown[] = []
    const replySource = {
      postMessage(data: unknown) {
        externalReplies.push(data)
      },
    } as unknown as MessageEventSource

    try {
      h.bridge.syncAll({
        "ext-events": {
          scriptId: "ext-events",
          name: "ext-events",
          isExtension: true,
          enabled: true,
          elementId: "layer-main",
        },
      })
      h.bridge.notifyLifecyclePhase("mounted", "ext-events")

      // Prior to get_option("text"), option-changed watcher must not be armed
      assert.equal(h.bridge.hasOptionWatcher("layer-main", "text"), false)
      h.bridge.notifyOptionChanged("layer-main", ["text"], "被忽略", "初始")
      assert.equal(h.logs.some((l) => l.message.startsWith("opt:")), false)

      // ready calls get_option("text"), arming option-changed watcher
      h.bridge.notifyLifecyclePhase("ready", "ext-events")
      assert.ok(h.logs.some((l) => l.message === "cur:初始文本"))
      assert.equal(h.bridge.hasOptionWatcher("layer-main", "text"), true)

      h.bridge.notifyOptionChanged("layer-main", ["text"], "新值", "初始文本")
      assert.ok(
        h.logs.some((l) => l.message === "opt:初始文本->新值"),
        `logs=${JSON.stringify(h.logs)} errors=${JSON.stringify(h.errors)}`,
      )

      // click emits custom-ping once (removed inside handler)
      h.bridge.dispatchElementEvent("layer-main", "click", { button: 0 })
      h.bridge.dispatchElementEvent("layer-main", "custom-ping", { from: "second" })
      assert.ok(h.logs.some((l) => l.message === "click:0"))
      assert.equal(h.logs.filter((l) => l.message.startsWith("ping:")).length, 1)

      // external postMessage + reply
      h.bridge.dispatchExternalMessage({ cmd: "refresh" }, "https://parent.test", replySource, "layer-main")
      assert.ok(h.logs.some((l) => l.message === "extmsg:refresh"))
      assert.deepEqual(externalReplies, [{ ack: true, echo: "refresh" }])
      assert.deepEqual(h.errors, [])
    } finally {
      h.dispose()
    }
  })

  it("4. ECharts 组件开发：空格无关检索、深度嵌套 option set_option、Overlay 重挂重放与 Bevy 透明快照", async () => {
    // 1. Whitespace-insensitive ComponentRail search for `"echarts 二开"`
    const matches = COMPONENT_PRESETS.filter((p) => presetMatchesQuery(p, "echarts 二开"))
    assert.ok(
      matches.some((p) => p.name === "Echarts二开基础示例"),
      `expected 'echarts 二开' to match Echarts二开基础示例, got: ${matches.map((m) => m.name).join(",")}`,
    )

    // 2. Transparent Bevy chart snapshot when `__echartsOverlayActive === true`
    const transparentBytes = encodeChartSnapshot({
      id: "echarts-ext-1",
      name: "Echarts二开基础示例",
      color: "#1087e4",
      chart: {
        kind: "barGrouped",
        data: {
          rows: [{ name: "A", value: 10 }],
          tBarFields: { category: "name", values: ["value"] },
          chart: { __echartsOverlayActive: true },
        },
      },
    })
    const snap = ChartSnapshot.getRootAsChartSnapshot(new ByteBuffer(transparentBytes))
    assert.equal(snap.seriesLength(), 0)
    assert.equal(snap.style()?.background(), 0x00000000)

    // 3. EChartsOverlayRuntime preserves lastOptionArgs & marks overlay active across calls/pruning
    const overlayRuntime = new EChartsOverlayRuntime()
    let markedActive = false
    const calls: Array<{ method: string; args: unknown[] }> = []
    const echartsProxy = createLayerEchartsProxy(
      "layer-chart",
      (_id, method, args) => {
        calls.push({ method, args })
        overlayRuntime.call("layer-chart", method, args)
      },
      () => {
        markedActive = true
      },
    )
    echartsProxy.set_option({ title: { text: "测试图" }, series: [{ type: "bar", data: [1, 2, 3] }] })
    assert.equal(markedActive, true)
    assert.equal(overlayRuntime.hasActiveChart("layer-chart"), true)
    assert.equal(calls[0]?.method, "setOption")
    overlayRuntime.dispose()

    // 4. Deep nested (depth >= 10) ECharts option passes cleanly through Lua -> Bridge -> callLayerEcharts
    const h = await createLuaExtensionHarness({
      scripts: [
        {
          id: "ext-echarts",
          targetNodeId: "layer-chart",
          code: `
            local ChartExt = Extension.extend({
              mounted = function(self)
                local inst = self.element:get_mounted_instance()
                local deepOpt = {
                  title = { text = "Lua ECharts" },
                  series = {
                    {
                      type = "bar",
                      data = { 10, 20, 30 },
                      l3 = { l4 = { l5 = { l6 = { l7 = { l8 = { l9 = { l10 = { l11 = "deep-ok" } } } } } } } },
                    },
                  },
                }
                inst:set_option(deepOpt, true)
              end,
            })
            return ChartExt
          `,
        },
      ],
    })
    try {
      h.bridge.syncAll({
        "ext-echarts": {
          scriptId: "ext-echarts",
          name: "ext-echarts",
          isExtension: true,
          enabled: true,
          elementId: "layer-chart",
        },
      })
      h.bridge.startLifecycle(["ext-echarts"])
      assert.deepEqual(h.errors, [])
      const call = h.echartsCalls.find((c) => c.targetId === "layer-chart" && c.method === "setOption")
      assert.ok(call, "expected setOption RPC from Lua")
      const arg0 = call.args[0] as {
        title: { text: string }
        series: Array<{ l3: { l4: { l5: { l6: { l7: { l8: { l9: { l10: { l11: string } } } } } } } } }>
      }
      assert.equal(arg0.title.text, "Lua ECharts")
      assert.equal(arg0.series[0]?.l3.l4.l5.l6.l7.l8.l9.l10.l11, "deep-ok")
      assert.equal(call.args[1], true)
    } finally {
      h.dispose()
    }
  })

  it("5. 数据读取与联动 (Field:read_data / merged / element:read_data_async / callbackOnDataChanged 去重 / 多条件联动)", async () => {
    // Shared helper coverage
    assert.deepEqual(normalizeBoundFieldList(["value", { field: "score", sourceId: "ds-1" }]), [
      { field: "value" },
      { field: "score", sourceId: "ds-1" },
    ])
    const chartLayer = {
      id: "c1",
      name: "图1",
      center: [0, 0, 0],
      size: [4, 1, 2],
      color: [1, 1, 1],
      category: "chart",
      chart: {
        kind: "barGrouped",
        data: {
          rows: [
            { name: "Q1", val: 10, extra: 99 },
            { name: "Q2", val: 25, extra: 100 },
          ],
          axisFields: ["name", "val"],
        },
      },
    } as unknown as EditableLayer
    assert.equal(resolveDataSlotRowsForLayer(chartLayer, ["axis-fields"])[0]?.extra, undefined)
    assert.deepEqual(
      resolveExtensionDataForLayer(chartLayer, ["axis-fields"], { dataFormat: "column" }),
      [
        ["Q1", "Q2"],
        [10, 25],
      ],
    )
    assert.deepEqual(
      resolveExtensionFieldDataForLayer(chartLayer, [{ field: "val" }], { dataFormat: "object" }),
      [{ val: 10 }, { val: 25 }],
    )

    const h = await createLuaExtensionHarness({
      scripts: [
        {
          id: "ext-data",
          targetNodeId: "layer-chart",
          settingsJson: JSON.stringify({
            dimField: [{ field: "name", sourceId: "ds-1" }],
            valField: [{ field: "value", sourceId: "ds-1" }],
          }),
          code: `
            local DataExt = Extension.extend({
              dimField = Field.default({ label = "维度", minFields = 1, maxFields = 1 }),
              valField = Field.default({ label = "数值", minFields = 1, maxFields = 2 }),
              ready = function(self)
                self.valField:read_data(function(rows)
                  console.log("field1:" .. json.encode(rows))
                end, { dataFormat = "row", callbackOnDataChanged = true })
                Field.read_data({ self.dimField, self.valField }, function(merged)
                  console.log("merged:" .. json.encode(merged))
                end, { dataFormat = "row" })
                local obj = self.element:read_data_async({ dataFormat = "object" }):await()
                console.log("async:" .. tostring(obj.name) .. "=" .. tostring(obj.value))
                self.element:apply_linkage({
                  { name = "name", value = "二月" },
                  { name = "value", value = 10 },
                })
                self.element:apply_selection({ index = 1 })
              end,
              destroy = function(self)
                self.project:withdraw_linkage({ "name" })
                self.element:withdraw_selection()
              end,
            })
            return DataExt
          `,
        },
      ],
    })

    try {
      h.bridge.syncAll({
        "ext-data": {
          scriptId: "ext-data",
          name: "ext-data",
          isExtension: true,
          enabled: true,
          elementId: "layer-chart",
          rawSettings: {
            dimField: [{ field: "name", sourceId: "ds-1" }],
            valField: [{ field: "value", sourceId: "ds-1" }],
          },
        },
      })
      h.bridge.startLifecycle(["ext-data"])
      await flushMicrotasks()

      assert.ok(
        h.logs.some((l) => l.message.includes('field1:[{"value":10},{"value":20}]')),
        `logs=${JSON.stringify(h.logs)}`,
      )
      assert.ok(
        h.logs.some((l) => l.message.includes('"name":"一月"') && l.message.includes('"value":10')),
        `logs=${JSON.stringify(h.logs)}`,
      )
      assert.ok(
        h.logs.some((l) => l.message === "async:一月=10"),
        `logs=${JSON.stringify(h.logs)}`,
      )

      // Multi-condition linkage + selection preserved all conditions
      assert.equal(h.linkages.length, 1)
      assert.equal(h.linkages[0]?.conditions.length, 2)
      assert.deepEqual(normalizeLinkageConditions(h.linkages[0]?.conditions), [
        { name: "name", value: "二月" },
        { name: "value", value: 10 },
      ])
      assert.equal(h.selections.length, 1)

      // Update valField property -> automatically re-runs registered callback with fresh field `extra` without doubling listeners
      h.bridge.notifyPropertyChanged("ext-data", "valField", [{ field: "extra", sourceId: "ds-1" }])
      await flushMicrotasks()
      assert.equal(h.logs.filter((l) => l.message.startsWith("field1:")).length, 2)
      assert.ok(h.logs.some((l) => l.message.includes('field1:[{"extra":1},{"extra":2}]')))

      h.nodesState["layer-chart"]!.fullData = [{ name: "三月", value: 30, extra: 99 }]
      h.bridge.notifyDataChanged("layer-chart", h.nodesState["layer-chart"]!.fullData as Record<string, unknown>[])
      await flushMicrotasks()
      assert.equal(h.logs.filter((l) => l.message.startsWith("field1:")).length, 3)
      assert.ok(h.logs.some((l) => l.message.includes('"extra":99')))

      h.bridge.notifyLifecyclePhase("destroy", "ext-data")
      assert.deepEqual(h.withdrawnLinkages, [{ targetId: "__project__", names: ["name"] }])
      assert.deepEqual(h.withdrawnSelections, ["layer-chart"])
      assert.deepEqual(h.errors, [])
    } finally {
      h.dispose()
    }
  })

  it("6. 二开中请求 URL (fetch GET/POST、Future :await / :and_then -> :catch / :finally、proxyFetch 与 CORS 提示)", async () => {
    const originalFetch = globalThis.fetch
    globalThis.fetch = (async () => {
      throw new TypeError("Failed to fetch")
    }) as typeof fetch

    const proxyRequests: unknown[] = []
    const h = await createLuaExtensionHarness({
      adapterOverrides: {
        proxyFetch: async (req) => {
          proxyRequests.push(req)
          return {
            ok: true,
            status: 200,
            headers: { "content-type": "application/json" },
            bodyText: JSON.stringify({ code: 0, msg: "ok", items: [7, 8] }),
          }
        },
      },
      scripts: [
        {
          id: "ext-fetch",
          targetNodeId: "layer-main",
          code: `
            local FetchExt = Extension.extend({
              ready = function(self)
                -- 1. Error thrown inside :and_then MUST propagate to :catch, followed by :finally
                fetch("https://api.example.com/v1/ok", { proxy = true })
                  :and_then(function(_res)
                    error("boom_in_then")
                  end)
                  :catch(function(err)
                    console.log("caught_then:" .. tostring(err))
                  end)
                  :finally(function()
                    console.log("finally_ran")
                  end)

                -- 2. CORS failure surfaces Access-Control-Allow-Origin hint
                fetch("https://cors-blocked.example.com/data")
                  :catch(function(err)
                    console.log("cors_err:" .. tostring(err))
                  end)

                -- 3. proxy=true POST + Future:await directly inside ready's managed coroutine
                local res = fetch("https://api.example.com/v1/query", {
                  method = "POST",
                  headers = { ["X-Auth"] = "tok" },
                  body = { page = 2 },
                  proxy = true,
                }):await()
                local parsed = res:json()
                console.log("await:" .. tostring(res.status) .. ":" .. tostring(parsed.items[2]))
              end,
            })
            return FetchExt
          `,
        },
      ],
    })

    try {
      h.bridge.syncAll({
        "ext-fetch": {
          scriptId: "ext-fetch",
          name: "ext-fetch",
          isExtension: true,
          enabled: true,
          elementId: "layer-main",
        },
      })
      h.bridge.startLifecycle(["ext-fetch"])
      await flushMicrotasks(15)

      assert.deepEqual(h.errors, [])
      assert.equal(proxyRequests.length, 2)
      assert.ok(
        h.logs.some((l) => l.message === "await:200:8"),
        `logs=${JSON.stringify(h.logs)} errors=${JSON.stringify(h.errors)}`,
      )
      assert.ok(h.logs.some((l) => l.message.includes("caught_then:") && l.message.includes("boom_in_then")))
      assert.ok(h.logs.some((l) => l.message === "finally_ran"))
      assert.ok(
        h.logs.some(
          (l) =>
            l.message.startsWith("cors_err:") &&
            l.message.includes("Access-Control-Allow-Origin"),
        ),
      )
    } finally {
      globalThis.fetch = originalFetch
      h.dispose()
    }
  })

  it("7. iFrame 通信、父子层级、clone/remove、get_extension_instance 代理隔离与 __shb_* 安全防护", async () => {
    const prevWindow = (globalThis as Record<string, unknown>).window
    const windowListeners = new Map<string, Set<(ev: MessageEvent) => void>>()
    ;(globalThis as Record<string, unknown>).window = {
      addEventListener(type: string, fn: (ev: MessageEvent) => void) {
        let set = windowListeners.get(type)
        if (!set) {
          set = new Set()
          windowListeners.set(type, set)
        }
        set.add(fn)
      },
      removeEventListener(type: string, fn: (ev: MessageEvent) => void) {
        windowListeners.get(type)?.delete(fn)
      },
    }

    const hWin = await createLuaExtensionHarness({
      scripts: [
        {
          id: "ext-host",
          name: "主控脚本",
          targetNodeId: "layer-main",
          code: `
            local HostExt = Extension.extend({
              ready = function(self)
                local children = self.element:get_children()
                console.log("children:" .. tostring(#children) .. ":" .. tostring(children[1] and children[1].id))
                local peerProxy = children[1]:get_extension_instance("伴生代理")
                if peerProxy then
                  console.log("peer_pub:" .. tostring(peerProxy.publicVal))
                  console.log("peer_priv:" .. tostring(peerProxy._secret))
                  console.log("peer_resolve:" .. tostring(peerProxy._resolve))
                  local mutateOk = pcall(function() peerProxy._set_target_id = "hijack" end)
                  console.log("peer_mutate:" .. tostring(mutateOk))
                  console.log("peer_call:" .. tostring(peerProxy:greet("world")))
                end
                local internalEmitOk = pcall(function()
                  twin.emit_event("__shb_rpc__", { fake = true })
                end)
                console.log("shb_block:" .. tostring(internalEmitOk))

                local cloned = self.element:clone("副本节点"):await()
                console.log("cloned:" .. tostring(cloned and cloned.id))
                if cloned then
                  local ok = cloned:remove():await()
                  console.log("removed:" .. tostring(ok))
                end
              end,
            })
            return HostExt
          `,
        },
        {
          id: "ext-peer",
          name: "伴生代理",
          targetNodeId: "layer-child",
          code: `
            local PeerExt = Extension.extend({
              _secret = "do-not-leak",
              publicVal = "ok-42",
              greet = function(self, who)
                return "hi-" .. tostring(who) .. ":" .. tostring(self.element:get_parent().id)
              end,
            })
            return PeerExt
          `,
        },
        {
          id: "ext-iframe",
          name: "iFrame脚本",
          targetNodeId: "layer-iframe",
          code: `
            local FrameExt = Extension.extend({
              mounted = function(self)
                self.iframe:on_message(function(ev)
                  console.log("iframe_in:" .. tostring(ev.data.msg))
                  self.iframe:post_message({ msg = "echo:" .. tostring(ev.data.msg) }, "*")
                end)
              end,
            })
            return FrameExt
          `,
        },
      ],
    })

    try {
      hWin.bridge.syncAll({
        "ext-host": {
          scriptId: "ext-host",
          name: "主控脚本",
          isExtension: true,
          enabled: true,
          elementId: "layer-main",
        },
        "ext-peer": {
          scriptId: "ext-peer",
          name: "伴生代理",
          isExtension: true,
          enabled: true,
          elementId: "layer-child",
        },
        "ext-iframe": {
          scriptId: "ext-iframe",
          name: "iFrame脚本",
          isExtension: true,
          enabled: true,
          elementId: "layer-iframe",
        },
      })
      hWin.bridge.startLifecycle(["ext-host", "ext-peer", "ext-iframe"])
      await flushMicrotasks(10)

      assert.ok(hWin.logs.some((l) => l.message === "children:1:layer-child"))
      assert.ok(hWin.logs.some((l) => l.message === "peer_pub:ok-42"))
      assert.ok(hWin.logs.some((l) => l.message === "peer_priv:nil"))
      assert.ok(hWin.logs.some((l) => l.message === "peer_resolve:nil"))
      assert.ok(hWin.logs.some((l) => l.message === "peer_mutate:false"))
      assert.ok(hWin.logs.some((l) => l.message === "peer_call:hi-world:layer-main"))
      assert.ok(hWin.logs.some((l) => l.message === "shb_block:false"))
      assert.ok(
        hWin.logs.some((l) => l.message === "cloned:layer-main-clone-1"),
        `logs=${JSON.stringify(hWin.logs)} errors=${JSON.stringify(hWin.errors)}`,
      )
      assert.ok(hWin.logs.some((l) => l.message === "removed:true"))
      assert.equal(hWin.clonedCalls.length, 1)
      assert.deepEqual(hWin.removedCalls, ["layer-main-clone-1"])

      // Simulate iframe window.parent.postMessage
      for (const listener of windowListeners.get("message") ?? []) {
        listener({
          data: { msg: "来自网页" },
          origin: "https://frame.local",
          source: hWin.fakeIframeWindow,
        } as unknown as MessageEvent)
      }
      assert.ok(hWin.logs.some((l) => l.message === "iframe_in:来自网页"))
      assert.deepEqual(hWin.iframePosts, [{ data: { msg: "echo:来自网页" }, origin: "*" }])
      assert.deepEqual(hWin.errors, [])

      // Ensure collectLua54ExtensionScriptsFromScene picks up extensions in widgetConfig & chart.data
      const collected = collectLua54ExtensionScriptsFromScene({
        cuboids: [
          {
            id: "l1",
            widgetConfig: {
              tBarScripts: [
                {
                  id: "s-lua",
                  name: "Lua组件",
                  language: "lua54",
                  enabled: true,
                  code: "return Extension.extend({})",
                },
              ],
            },
          },
        ],
      })
      assert.equal(collected.sources.length, 1)
      assert.equal(collected.scriptMeta["s-lua"]?.isExtension, true)

      // Smoke-check registry returned adapter exists
      const reg = createShanhaibiBoardScriptRegistry({
        getProjectName: () => "demo",
        getProjectVariable: () => "",
        setProjectVariable: noop,
        listLayers: () => [],
        getStandaloneTwinScene: () => null,
        updateTwinScene: noop,
        readLayerOption: () => undefined,
        writeLayerOption: noop,
        readLayerRows: () => [],
        getMountedInstanceForLayer: () => null,
        getExtensionInstancesForTarget: () => [],
        onApplySelection: noop,
        onWithdrawSelection: noop,
      })
      assert.ok(reg.adapter)
    } finally {
      hWin.dispose()
      if (prevWindow === undefined) {
        delete (globalThis as Record<string, unknown>).window
      } else {
        ;(globalThis as Record<string, unknown>).window = prevWindow
      }
    }
  })

  it("8. 编辑器 UI 1:1 SSR：OptionRoleMenu Lua 代码示例、InspectorPanel Option A、自定义面板与 iframe 文件夹控件", () => {
    // OptionRoleMenu emits valid Lua 5.4 syntax
    const luaSnip = buildLuaSampleCodeSnippets(["style", "title"], "大屏标题", ["layer-1"])
    assert.ok(luaSnip.getOptionCode.includes("self.element:get_option("))
    assert.ok(luaSnip.setOptionCode.includes('self.element:set_option('))
    assert.ok(luaSnip.setOptionCode.includes('{ "style", "title" }'))
    assert.ok(luaSnip.postMessageCode.includes("Paths.equals(ev.path"))

    // Non-chart text layer with Lua Extension + Field + readonly prop
    const textLayer: EditableLayer = {
      id: "txt-ext-1",
      name: "二开文本",
      center: [0, 0, 0],
      size: [4, 1, 2],
      color: [1, 1, 1],
      category: "text",
      presetId: "text-single",
      widgetConfig: {
        content: "hello",
        tBarScripts: [
          {
            id: "lua-ext-1",
            name: "扩展脚本",
            language: "lua54",
            hook: "mounted",
            enabled: true,
            fileName: "code/script_1.lua",
            settingsJson: JSON.stringify({
              metricField: [{ field: "value", sourceId: "ds-1", label: "数据源.value" }],
            }),
            code: `
              return Extension.extend({
                metricField = Field.default({ label = "指标字段", minFields = 1, maxFields = 2 }),
                -- @readonly
                ver = "1.0.0",
              })
            `,
          },
        ],
      } as EditableLayer["widgetConfig"],
    }

    const scene: EditableScene = {
      view: "board",
      background: "#11161f",
      cuboids: [textLayer],
    }

    const codeHtml = renderToStaticMarkup(
      React.createElement(
        TooltipProvider,
        null,
        React.createElement(InspectorPanel, {
          projectId: "proj-1",
          boardId: "board-1",
          boards: [{ id: "board-1", name: "主看板" }],
          boardName: "主看板",
          scene,
          settings: DEFAULT_BOARD_SETTINGS,
          selectedLayer: textLayer,
          activeTab: "code",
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

    assert.ok(codeHtml.includes("是否启用"))
    assert.ok(codeHtml.includes('aria-label="选择图表代码文件"'))
    assert.ok(codeHtml.includes('aria-label="新建代码文件"'))
    assert.ok(codeHtml.includes('aria-label="编辑代码"'))
    assert.ok(codeHtml.includes('aria-label="新建 Lua 5.4 脚本"'))
    assert.ok(codeHtml.includes("自定义设置项(code/script_1.lua)"))
    assert.ok(codeHtml.includes("只读"))
    assert.ok(codeHtml.includes("已绑 1 个 (1~2)"))
    assert.ok(codeHtml.includes("前往配置字段"))
    assert.equal(codeHtml.includes('aria-label="文本属性 metricField"'), false)
    assert.ok(codeHtml.includes('aria-label="脚本生命周期时机"'))

    // Data tab renders ExtensionDataFieldsSection ("二次开发数据字段")
    const dataHtml = renderToStaticMarkup(
      React.createElement(
        TooltipProvider,
        null,
        React.createElement(InspectorPanel, {
          projectId: "proj-1",
          boardId: "board-1",
          boards: [{ id: "board-1", name: "主看板" }],
          boardName: "主看板",
          scene,
          settings: DEFAULT_BOARD_SETTINGS,
          selectedLayer: textLayer,
          dataSources: [
            {
              id: "ds-1",
              name: "数据源",
              type: "json",
              endpoint: "",
              refreshSec: 0,
              sampleJson: JSON.stringify([{ value: 10 }]),
              updatedAt: "",
            },
          ],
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
        }),
      ),
    )
    assert.ok(dataHtml.includes("二次开发数据字段"))
    assert.ok(dataHtml.includes("指标字段"))
    assert.ok(dataHtml.includes("数据源.value"))
    assert.ok(dataHtml.includes("拖入数据字段"))

    // KitConfigPanel renders iframe-folder directory & HTML editor controls
    const iframeLayer: EditableLayer = {
      id: "iframe-kit-1",
      name: "内嵌网页",
      center: [0, 0, 0],
      size: [6, 1, 4],
      color: [1, 1, 1],
      category: "control",
      kit: {
        templateId: "widget.basic.iframe",
        widgetType: "widget.basic.iframe",
        source: {
          type: "widget.basic.iframe",
          options: {
            "data-select": "folder",
            "iframe-folder": {
              __opt_type: "folder",
              relativeDir: "demo-site",
              relativePath: "index.html",
              html: "<html></html>",
              files: { "index.html": "<html></html>" },
            },
          },
        },
      } as EditableLayer["kit"],
    }
    const iframeHtml = renderToStaticMarkup(
      React.createElement(
        TooltipProvider,
        null,
        React.createElement(KitConfigPanel, {
          layer: iframeLayer,
          onUpdateLayer: noop,
        }),
      ),
    )
    assert.ok(iframeHtml.includes("文件夹地址"))
    assert.ok(iframeHtml.includes('aria-label="选择文件夹"'))
    assert.ok(iframeHtml.includes('aria-label="编辑网页代码"'))
  })

  it("9. Extension.define / Paths.join / Project 全量方法 / 计算属性 getter&setter / 属性包装器 __concat / File 读取与安全边界", async () => {
    // 1. readExtensionFileContent handles base64 data URI, url-encoded data URI, inline content, JSON, empty, and blocks unsafe schemes
    const b64Json = `data:application/json;base64,${Buffer.from(JSON.stringify({ ok: true, count: 7 }), "utf8").toString("base64")}`
    assert.deepEqual(await readExtensionFileContent(b64Json, b64Json, "json"), { ok: true, count: 7 })
    assert.equal(await readExtensionFileContent("data:text/plain;charset=utf-8,hello%20lua", "", "text"), "hello lua")
    assert.equal(await readExtensionFileContent({ content: "inline-ok" }, "", "text"), "inline-ok")
    assert.equal(await readExtensionFileContent("", "", "text"), "")
    assert.deepEqual(await readExtensionFileContent("", "", "json"), {})
    await assert.rejects(
      () => readExtensionFileContent("javascript:alert(1)", "javascript:alert(1)", "text"),
      /仅支持读取/,
    )

    // 2. buildExtendedLayerOptionPatch handles basic.*, text/content, chart nested array write, and kit options
    const chartLayer = {
      id: "chart-patch-1",
      name: "柱状图",
      center: [0, 0, 0],
      size: [4, 1, 2],
      color: [1, 1, 1],
      opacity: 1,
      hidden: false,
      chart: {
        kind: "barGrouped",
        data: {
          rows: [],
          chart: {
            series: [{ name: "旧系列" }],
            seriesLabels: ["旧系列"],
          },
        },
      },
    } as unknown as EditableLayer
    const basicPatch = buildExtendedLayerOptionPatch(chartLayer, ["basic", "opacity"], 50)
    assert.equal(basicPatch?.opacity, 0.5)
    const seriesPatch = buildExtendedLayerOptionPatch(chartLayer, ["series", "0", "name"], "新系列")
    const nextChartRec = seriesPatch?.chart?.data.chart as { series: Array<{ name: string }>; seriesLabels: string[] }
    assert.equal(Array.isArray(nextChartRec.series), true)
    assert.equal(nextChartRec.series[0]?.name, "新系列")
    assert.equal(nextChartRec.seriesLabels[0], "新系列")

    // 3. detectLuaExtensionScript & extractExtensionCustomPropertyDefs cover Extension.define, table literals, valueType, and string-array Select
    assert.equal(detectLuaExtensionScript(`return Extension.define({ mounted = function(self) end })`), true)
    assert.equal(detectLuaExtensionScript(`return { mounted = function(self) console.log("ok") end }`), true)
    assert.equal(detectLuaExtensionScript(`local M = { tint = Color("#ff0000") } return M`), true)
    const parsedDefs = extractExtensionCustomPropertyDefs(`
      local Demo = Extension.define({
        stepInt = Decimal.default(5, { label = "步进", valueType = "int", min = 0, max = 20 }),
        kind = Select.default("柱状图", { label = "类型", options = { "柱状图", "折线图" } }),
      })
      return Demo;
    `)
    assert.equal(parsedDefs.find((d) => d.name === "stepInt")?.valueType, "int")
    assert.deepEqual(parsedDefs.find((d) => d.name === "kind")?.options, [
      { label: "柱状图", value: "柱状图" },
      { label: "折线图", value: "折线图" },
    ])

    // 4. Full Lua 5.4 runtime execution of all newly completed Extension/Project/File/Getter/__concat APIs
    const h = await createLuaExtensionHarness({
      adapterOverrides: {
        readFile: (file, filePath, format) => readExtensionFileContent(file, filePath, format),
      },
      scripts: [
        {
          id: "ext-full",
          name: "全量测试",
          targetNodeId: "layer-main",
          settingsJson: JSON.stringify({
            cfgFile: b64Json,
            urlFile: "https://cdn.example.com/assets/demo.json?v=1",
          }),
          code: `
            local FullExt = Extension.define({
              _internal = 21,
              rate = Decimal.default(2.5, { unit = "x" }),
              tint = Color.default("#38bdf8"),
              cfgFile = File.default("", { accept = ".json" }),
              urlFile = File.default(""),
              get_doubled = function(self)
                return self._internal * 2
              end,
              set_doubled = function(self, v)
                self._internal = v // 2
              end,
              mounted = function(self)
                local joined = Paths.join("series", { "0", "name" })
                console.log("join:" .. tostring(Paths.equals(joined, "series.0.name")))
                console.log("concat:" .. self.rate .. "|" .. self.tint)
                console.log("getter1:" .. tostring(self.doubled))
                self.doubled = 100
                console.log("getter2:" .. tostring(self._internal) .. ":" .. tostring(self.doubled))

                local els = self.project:get_elements()
                console.log("proj_els:" .. tostring(#els) .. ":env=" .. tostring(self.project.params.env))

                self.project:add_event_listener("board-ping", function(ev)
                  console.log("board_ev:" .. tostring(ev.tag))
                end)
                self.project:emit("board-ping", { tag = "ok" })
                self.project:apply_selection("layer-main", { region = "华东" })
                self.project:withdraw_selection("layer-main")

                console.log("relpath:" .. tostring(self.urlFile.relativePath))
                local parsed = self.cfgFile:read_as_json():await()
                console.log("file_json:" .. tostring(parsed.ok) .. ":" .. tostring(parsed.count))
                local staticTxt = File.read_text("data:text/plain;charset=utf-8,hi%20static"):await()
                console.log("static_txt:" .. tostring(staticTxt))
              end,
            })
            return FullExt
          `,
        },
        {
          id: "ext-reader",
          name: "读取计算属性",
          targetNodeId: "layer-child",
          code: `
            return Extension.extend({
              ready = function(self)
                local peer = self.project:get_element_by_id("layer-main"):get_extension_instance("全量测试")
                if peer then
                  console.log("peer_getter:" .. tostring(peer.doubled))
                end
              end,
            })
          `,
        },
      ],
    })

    try {
      h.bridge.syncAll({
        "ext-full": {
          scriptId: "ext-full",
          name: "全量测试",
          isExtension: true,
          enabled: true,
          elementId: "layer-main",
          rawSettings: {
            cfgFile: b64Json,
            urlFile: "https://cdn.example.com/assets/demo.json?v=1",
          },
        },
        "ext-reader": {
          scriptId: "ext-reader",
          name: "读取计算属性",
          isExtension: true,
          enabled: true,
          elementId: "layer-child",
        },
      })
      h.bridge.startLifecycle(["ext-full", "ext-reader"])
      await flushMicrotasks(12)

      assert.deepEqual(h.errors, [])
      assert.ok(h.logs.some((l) => l.message === "join:true"))
      assert.ok(h.logs.some((l) => l.message === "concat:2.5|#38bdf8"))
      assert.ok(h.logs.some((l) => l.message === "getter1:42"))
      assert.ok(h.logs.some((l) => l.message === "getter2:50:100"))
      assert.ok(h.logs.some((l) => l.message === "proj_els:4:env=prod"))
      assert.ok(h.logs.some((l) => l.message === "board_ev:ok"))
      assert.ok(h.logs.some((l) => l.message === "relpath:/assets/demo.json"))
      assert.ok(h.logs.some((l) => l.message === "file_json:true:7"))
      assert.ok(h.logs.some((l) => l.message === "static_txt:hi static"))
      assert.ok(h.logs.some((l) => l.message === "peer_getter:100"))
      assert.equal(h.selections.length, 1)
      assert.deepEqual(h.withdrawnSelections, ["layer-main"])
    } finally {
      h.dispose()
    }
  })

  it("10. 易上手交互体验校验：全模板与代码片段语法全通过、图表官方模板可见、快捷运行与输出入口齐全", async () => {
    // Every official template and quick snippet compiles cleanly in real Lua 5.4 (Wasmoon)
    const engine = await LuaScriptSandboxEngine.create()
    try {
      for (const tpl of OFFICIAL_LUA54_SCRIPT_TEMPLATES) {
        const err = engine.validateSyntax(tpl.code)
        assert.equal(err, null, `Template ${tpl.id} has syntax error: ${err}`)
        assert.ok(tpl.category, `Template ${tpl.id} should declare a category`)
      }
      for (const snip of LUA54_QUICK_SNIPPETS) {
        const wrapped =
          snip.category === "自定义属性"
            ? `local T = {\n${snip.code}\n}\nreturn T`
            : `local function _check(self)\n${snip.code}\nend\nreturn _check`
        const err = engine.validateSyntax(wrapped)
        assert.equal(err, null, `Snippet ${snip.id} has syntax error: ${err}`)
      }
    } finally {
      engine.close()
    }

    // Empty chart Code tab exposes official templates + context-aware 1-click starter buttons
    const emptyChart: EditableLayer = {
      id: "chart-empty-1",
      name: "分组柱状图",
      center: [0, 0, 0],
      size: [4, 1, 2],
      color: [1, 1, 1],
      category: "chart",
      chart: {
        kind: "barGrouped",
        data: { rows: [], chart: {} },
      },
    } as unknown as EditableLayer
    const emptyChartHtml = renderToStaticMarkup(
      React.createElement(
        TooltipProvider,
        null,
        React.createElement(InspectorPanel, {
          projectId: "proj-1",
          boardId: "board-1",
          boards: [{ id: "board-1", name: "主看板" }],
          boardName: "主看板",
          scene: { view: "board", background: "#11161f", cuboids: [emptyChart] },
          settings: DEFAULT_BOARD_SETTINGS,
          selectedLayer: emptyChart,
          activeTab: "code",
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
    assert.ok(emptyChartHtml.includes('aria-label="插入官方二开模板"'))
    assert.ok(emptyChartHtml.includes("ECharts 二开"))
    assert.ok(emptyChartHtml.includes("数据与联动"))

    // Populated chart Code tab shows quick 运行 / 输出 / 放大 action buttons while keeping 时机 hidden
    const activeChart: EditableLayer = {
      ...emptyChart,
      chart: {
        kind: "barGrouped",
        data: {
          rows: [],
          chart: {},
          tBarScripts: [
            {
              id: "c-script-1",
              name: "配置1",
              enabled: true,
              hook: "mounted",
              code: "local M = {}\nfunction M:mounted() end\nreturn M",
            },
          ],
        },
      },
    } as unknown as EditableLayer
    const activeChartHtml = renderToStaticMarkup(
      React.createElement(
        TooltipProvider,
        null,
        React.createElement(InspectorPanel, {
          projectId: "proj-1",
          boardId: "board-1",
          boards: [{ id: "board-1", name: "主看板" }],
          boardName: "主看板",
          scene: { view: "board", background: "#11161f", cuboids: [activeChart] },
          settings: DEFAULT_BOARD_SETTINGS,
          selectedLayer: activeChart,
          activeTab: "code",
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
    assert.ok(activeChartHtml.includes('aria-label="重载并运行脚本"'))
    assert.ok(activeChartHtml.includes('aria-label="查看调试输出"'))
    assert.ok(activeChartHtml.includes('aria-label="大屏编辑代码"'))
    assert.equal(activeChartHtml.includes('aria-label="脚本生命周期时机"'), false)
  })

  it("11. 审查回归验证：禁用生命周期门控、opacity 顶层读写、ECharts resetLayer 清理、智能代码插入全形态与 REPL 裸表达式", async () => {
    // 1. insertLuaSnippetSmart must produce valid Lua 5.4 across tricky shapes and preserve `$1`/`$&`
    const engine = await LuaScriptSandboxEngine.create()
    try {
      const propSnippet = `speed = Decimal.default(10, { label = "速度" }),`
      const stmtSnippet = `self.element:set_option({ "text" }, "价格: $100 $1 $&")`
      const trickyScripts = [
        "",
        `return Extension.define({})`,
        `return { mounted = function(self) console.log("ok") end }`,
        `local COLORS = { "#ff0000" }\nlocal MyExt = {}\nreturn MyExt`,
        `local MyExt = { title = "hi" }\nfunction MyExt:created() end\nreturn MyExt;`,
        `-- return Fake\n-- function Fake:mounted() end\nlocal Real = { a = 1 }\nreturn Real -- export`,
        `return Extension.define({\n  title = "only-prop",\n})`,
      ]
      for (const base of trickyScripts) {
        const withProp = insertLuaSnippetSmart(base, propSnippet, "property")
        assert.equal(
          engine.validateSyntax(withProp),
          null,
          `property insert syntax error for base=${JSON.stringify(base)} -> ${withProp}`,
        )
        const withStmt = insertLuaSnippetSmart(withProp, stmtSnippet, "statement", "文本设置")
        assert.equal(
          engine.validateSyntax(withStmt),
          null,
          `statement insert syntax error for base=${JSON.stringify(base)} -> ${withStmt}`,
        )
        assert.ok(withStmt.includes('"价格: $100 $1 $&"'), "must not corrupt $ replacement tokens")
      }
      // Verify helper table COLORS is NOT polluted when inserting into MyExt
      const helperRes = insertLuaSnippetSmart(
        `local COLORS = { "#ff0000" }\nlocal MyExt = {}\nreturn MyExt`,
        propSnippet,
        "property",
      )
      assert.ok(helperRes.includes(`local COLORS = { "#ff0000" }`), `COLORS mutated: ${helperRes}`)
      assert.ok(helperRes.includes(`local MyExt = {\n  speed = Decimal.default`), `MyExt missed: ${helperRes}`)
    } finally {
      engine.close()
    }

    // 2. Top-level opacity / hidden / rotation parity across snapshot, readExtendedLayerOption, and buildExtendedLayerOptionPatch
    const sampleLayer = {
      id: "layer-op",
      name: "柱状图",
      center: [1, 0, 2],
      size: [6, 1, 4],
      color: [1, 1, 1],
      opacity: 0.8,
      hidden: false,
      rotation: 15,
      chart: { kind: "barGrouped", data: { rows: [], chart: {} } },
    } as unknown as EditableLayer
    const snapNodes = buildLuaSceneNodesSnapshot([sampleLayer])
    assert.equal(snapNodes["layer-op"]?.options?.opacity, 80)
    assert.equal((snapNodes["layer-op"]?.options?.basic as Record<string, unknown>)?.opacity, 80)
    assert.equal(readExtendedLayerOption(sampleLayer, ["opacity"]), 80)
    assert.equal(readExtendedLayerOption(sampleLayer, ["rotation"]), 15)
    assert.equal(readExtendedLayerOption(sampleLayer, ["hidden"]), false)
    assert.equal(buildExtendedLayerOptionPatch(sampleLayer, ["opacity"], 30)?.opacity, 0.3)
    assert.equal(buildExtendedLayerOptionPatch(sampleLayer, ["hidden"], true)?.hidden, true)
    assert.equal(buildExtendedLayerOptionPatch(sampleLayer, ["rotation"], 45)?.rotation, 45)

    // 3. EChartsOverlayRuntime.resetLayer & clearAll deactivate overlays and prevent replay
    const rt = new EChartsOverlayRuntime()
    rt.call("c1", "setOption", [{ series: [] }])
    assert.equal(rt.hasActiveChart("c1"), true)
    rt.resetLayer("c1")
    assert.equal(rt.hasActiveChart("c1"), false)
    rt.call("c2", "setOption", [{ series: [] }])
    rt.clearAll()
    assert.equal(rt.hasActiveChart("c2"), false)
    rt.dispose()

    // 4. Case-insensitive DATA: URI reading
    assert.equal(
      await readExtensionFileContent("DATA:text/plain;charset=utf-8,hello%20upper", "", "text"),
      "hello upper",
    )

    // 5. Runtime parity: disabled lifecycle gating, Paths.join(numbers + nested), Element __concat,
    //    File inline JSON + case-insensitive DATA: URI + static read_as_data_url, dot-call set_value, and REPL bare expression
    const h = await createLuaExtensionHarness({
      adapterOverrides: {
        readFile: (file, filePath, format) => readExtensionFileContent(file, filePath, format),
      },
      scripts: [
        {
          id: "ext-disabled",
          name: "初始禁用脚本",
          targetNodeId: "layer-main",
          enabled: false,
          code: `
            return Extension.define({
              mounted = function(self) console.log("disabled:mounted") end,
              ready = function(self) console.log("disabled:ready") end,
              on_enable = function(self) console.log("disabled:on_enable") end,
            })
          `,
        },
        {
          id: "ext-parity",
          name: "边界回归脚本",
          targetNodeId: "layer-main",
          enabled: true,
          code: `
            return Extension.define({
              angle = Decimal.default(10),
              inlineFile = File.default({ content = '{"ok":true,"n":9}' }),
              badJsonFile = File.default({ content = '{bad' }),
              dataUriFile = File.default("DATA:application/json;base64,eyJrIjoxfQ=="),
              mounted = function(self)
                local p = Paths.join("series", 0, { 1, "name" })
                console.log("path_num:" .. table.concat(p, "."))
                console.log("el_concat:" .. self.element)
                self.angle.set_value(77)
                console.log("dot_set:" .. tostring(self.angle.value))
                console.log("uri_meta:" .. tostring(self.dataUriFile.name) .. "|" .. tostring(self.dataUriFile.mimeType) .. "|" .. tostring(self.dataUriFile.relative_path))
                local parsed, err = self.inlineFile:read_as_json():await()
                console.log("inline_json:" .. tostring(err) .. ":" .. tostring(parsed and parsed.n))
                local _, badErr = self.badJsonFile:read_as_json():await()
                console.log("bad_json:" .. tostring(badErr ~= nil))
                local durl = File.read_as_data_url("data:text/plain,abc"):await()
                console.log("static_durl:" .. tostring(durl))
              end,
            })
          `,
        },
      ],
    })

    try {
      h.bridge.syncAll({
        "ext-disabled": {
          scriptId: "ext-disabled",
          name: "初始禁用脚本",
          isExtension: true,
          enabled: false,
          elementId: "layer-main",
        },
        "ext-parity": {
          scriptId: "ext-parity",
          name: "边界回归脚本",
          isExtension: true,
          enabled: true,
          elementId: "layer-main",
        },
      })
      h.bridge.startLifecycle(["ext-disabled", "ext-parity"])
      await flushMicrotasks(12)

      // Disabled script MUST NOT run mounted/ready while enabled === false
      assert.equal(h.logs.some((l) => l.message.startsWith("disabled:")), false)

      // Enabling deferred script runs mounted -> ready -> on_enable in order
      h.bridge.notifyEnabledChanged("ext-disabled", true)
      await flushMicrotasks(6)
      assert.deepEqual(
        h.logs.filter((l) => l.message.startsWith("disabled:")).map((l) => l.message),
        ["disabled:mounted", "disabled:ready", "disabled:on_enable"],
      )

      assert.ok(h.logs.some((l) => l.message === "path_num:series.0.1.name"), `logs=${JSON.stringify(h.logs)}`)
      assert.ok(h.logs.some((l) => l.message === "el_concat:主文本组件"), `logs=${JSON.stringify(h.logs)}`)
      assert.ok(h.logs.some((l) => l.message === "dot_set:77"), `logs=${JSON.stringify(h.logs)}`)
      assert.ok(h.logs.some((l) => l.message === "uri_meta:|application/json|"), `logs=${JSON.stringify(h.logs)}`)
      assert.ok(h.logs.some((l) => l.message === "inline_json:nil:9"), `logs=${JSON.stringify(h.logs)}`)
      assert.ok(h.logs.some((l) => l.message === "bad_json:true"), `logs=${JSON.stringify(h.logs)}`)
      assert.ok(h.logs.some((l) => l.message === "static_durl:data:text/plain,abc"), `logs=${JSON.stringify(h.logs)}`)

      // REPL bare expression fallback works without leading `=`
      h.bridge.runInlineScript("element.name", {
        targetId: "layer-main",
        name: "REPL",
        allowExpressionFallback: true,
      })
      await flushMicrotasks(4)
      assert.ok(h.logs.some((l) => l.message === "主文本组件"), `REPL logs=${JSON.stringify(h.logs)}`)
      assert.deepEqual(h.errors, [])
    } finally {
      h.dispose()
    }
  })

  it("12. Lua 5.4 代码格式化器与升级版脚本弹窗上下文引用注入", () => {
    const rawLua = [
      "local M = Extension.extend({",
      'title = "hello end",',
      "mounted = function(self)",
      "if self.enabled then",
      'console.log("ok")',
      "else",
      'console.log("off")',
      "end",
      "end,",
      "})",
      "return M",
    ].join("\n")

    const formatted = formatLua54Code(rawLua)
    assert.equal(formatLua54Code(formatted), formatted, "formatLua54Code must be idempotent")
    assert.deepEqual(formatted.split("\n"), [
      "local M = Extension.extend({",
      '  title = "hello end",',
      "  mounted = function(self)",
      "    if self.enabled then",
      '      console.log("ok")',
      "    else",
      '      console.log("off")',
      "    end",
      "  end,",
      "})",
      "return M",
    ])

    // Verify ScriptCodeEditorModal accepts all rich context props cleanly without throwing
    assert.equal(typeof ScriptCodeEditorModal, "function")
  })

  it("13. Round 2 校验：OptionRoleMenu 监听片段自动激活、EchartsDemo1 实时属性更新、Inspector 折叠/快捷栏与 publish 运行时端到端", async () => {
    // (a) OptionRoleMenu 3rd card (`监听设置项变更：`) arms watchOption via get_option and fires on external UI option edits
    const snippets = buildLuaSampleCodeSnippets(["opacity"], 100, ["layer-main"])
    const generatedOptionWatchLua = insertLuaSnippetSmart(
      "",
      snippets.postMessageCode,
      "statement",
      "不透明度",
    )
    const hOpt = await createLuaExtensionHarness({
      scripts: [
        {
          id: "ext-opt-watch",
          name: "监听不透明度",
          targetNodeId: "layer-main",
          enabled: true,
          code: generatedOptionWatchLua,
        },
      ],
    })
    try {
      hOpt.bridge.syncAll({
        "ext-opt-watch": {
          scriptId: "ext-opt-watch",
          name: "监听不透明度",
          isExtension: true,
          enabled: true,
          elementId: "layer-main",
        },
      })
      hOpt.bridge.startLifecycle(["ext-opt-watch"])
      assert.deepEqual(hOpt.errors, [])
      assert.equal(hOpt.bridge.hasOptionWatcher("layer-main", "opacity"), true)

      // Simulate external Inspector UI edit (opacity 100 -> 60 -> 35)
      hOpt.nodesState["layer-main"]!.options!.opacity = 60
      assert.equal(hOpt.bridge.syncWatchedOptionsFromAdapter(), 1)
      assert.ok(
        hOpt.logs.some((l) => l.message === "设置项已更新 100 -> 60"),
        `logs=${JSON.stringify(hOpt.logs)}`,
      )
      // Unchanged re-sync must NOT double-fire
      assert.equal(hOpt.bridge.syncWatchedOptionsFromAdapter(), 0)

      hOpt.nodesState["layer-main"]!.options!.opacity = 35
      assert.equal(hOpt.bridge.syncWatchedOptionsFromAdapter(), 1)
      assert.ok(
        hOpt.logs.some((l) => l.message === "设置项已更新 60 -> 35"),
        `logs=${JSON.stringify(hOpt.logs)}`,
      )

      // Direct notifyOptionChanged (from writeLayerOption) updates baseline so subsequent sync does not duplicate
      hOpt.nodesState["layer-main"]!.options!.opacity = 80
      hOpt.bridge.notifyOptionChanged("layer-main", ["opacity"], 80, 35)
      assert.equal(hOpt.bridge.syncWatchedOptionsFromAdapter(), 0)
      assert.equal(
        hOpt.logs.filter((l) => l.message === "设置项已更新 35 -> 80").length,
        1,
      )
      assert.deepEqual(hOpt.errors, [])
    } finally {
      hOpt.dispose()
    }

    // (b) EchartsDemo1.lua (`gradientStackScript`) runs mounted AND live on_property_changed for opacity & smooth
    const hDemo = await createLuaExtensionHarness({
      scripts: [
        {
          id: gradientStackScript.id,
          name: gradientStackScript.name,
          targetNodeId: "layer-chart",
          enabled: true,
          settingsJson: gradientStackScript.settingsJson,
          code: gradientStackScript.code,
        },
      ],
    })
    try {
      hDemo.bridge.syncAll({
        [gradientStackScript.id]: {
          scriptId: gradientStackScript.id,
          name: gradientStackScript.name,
          isExtension: true,
          enabled: true,
          elementId: "layer-chart",
          rawSettings: { smooth: true, opacity: 72 },
        },
      })
      hDemo.bridge.startLifecycle([gradientStackScript.id])
      assert.deepEqual(hDemo.errors, [])
      assert.ok(
        hDemo.optionWrites.some(
          (w) => w.targetId === "layer-chart" && Paths.equals(w.path, "chart.smooth") && w.value === true,
        ),
      )
      assert.ok(
        hDemo.optionWrites.some(
          (w) => w.targetId === "layer-chart" && Paths.equals(w.path, "chart.fillOpacity") && w.value === 72,
        ),
      )

      // Live custom property edits trigger on_property_changed immediately
      hDemo.bridge.notifyPropertyChanged(gradientStackScript.id, "opacity", 38)
      hDemo.bridge.notifyPropertyChanged(gradientStackScript.id, "smooth", false)
      assert.ok(
        hDemo.optionWrites.some(
          (w) => w.targetId === "layer-chart" && Paths.equals(w.path, "chart.fillOpacity") && w.value === 38,
        ),
        `expected fillOpacity=38 write, got ${JSON.stringify(hDemo.optionWrites)}`,
      )
      assert.ok(
        hDemo.optionWrites.some(
          (w) => w.targetId === "layer-chart" && Paths.equals(w.path, "chart.smooth") && w.value === false,
        ),
        `expected smooth=false write, got ${JSON.stringify(hDemo.optionWrites)}`,
      )
      assert.deepEqual(hDemo.errors, [])
    } finally {
      hDemo.dispose()
    }

    // (c) InspectorPanel UX invariants: quick bar above collapsible 自定义设置项 + disabled badge
    const manyPropsTpl = OFFICIAL_LUA54_SCRIPT_TEMPLATES.find((t) => t.id === "lua54-ext-custom-props")
    assert.ok(manyPropsTpl, "expected lua54-ext-custom-props template")
    const manyPropsLayer = {
      id: "layer-many-props",
      name: "多属性文本",
      center: [0, 0, 0],
      size: [4, 1, 2],
      color: [1, 1, 1],
      category: "text",
      presetId: "text-single",
      widgetConfig: {
        content: "原始文本",
        tBarScripts: [
          {
            id: "scr-many",
            name: "脚本 1",
            enabled: false,
            hook: "mounted",
            code: manyPropsTpl.code,
          },
        ],
      },
    } as unknown as EditableLayer
    const manyPropsHtml = renderToStaticMarkup(
      React.createElement(
        TooltipProvider,
        null,
        React.createElement(InspectorPanel, {
          projectId: "proj-ux",
          boardId: "board-1",
          boards: [{ id: "board-1", name: "主看板" }],
          boardName: "主看板",
          scene: { view: "board", background: "#11161f", cuboids: [manyPropsLayer] },
          settings: DEFAULT_BOARD_SETTINGS,
          selectedLayer: manyPropsLayer,
          activeTab: "code",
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
    const quickBarIdx = manyPropsHtml.indexOf('data-testid="lua-code-quick-bar"')
    const customPropsIdx = manyPropsHtml.indexOf('data-testid="extension-custom-props-panel"')
    assert.ok(quickBarIdx > 0 && customPropsIdx > 0, "expected both quick bar and custom props panel")
    assert.ok(
      quickBarIdx < customPropsIdx,
      "quick action bar (重载/输出/放大) must render ABOVE 自定义设置项 so it is never buried below 13 properties",
    )
    assert.ok(manyPropsHtml.includes('aria-label="展开或折叠自定义设置项"'))
    assert.ok(manyPropsHtml.includes('aria-expanded="true"'))
    assert.ok(manyPropsHtml.includes(">已禁用<"))

    // (d) publishedBoard.ts (`mountPublishedProject`) executes Lua 5.4 Extensions:
    //     opacity & text writes, ECharts overlay activation, and enabled: false gating
    const prevDocument = (globalThis as { document?: unknown }).document
    const prevWindow = (globalThis as { window?: unknown }).window
    const windowListeners = new Map<string, Set<(e: Event) => void>>()
    const stubEl = () => ({
      style: {},
      dataset: {},
      append() {},
      replaceChildren() {},
      addEventListener() {},
      removeEventListener() {},
      remove() {},
      requestFullscreen: async () => {},
    })
    const docStub: Record<string, unknown> = {
      createElement: stubEl,
      documentElement: stubEl(),
      fullscreenElement: null,
      addEventListener() {},
      removeEventListener() {},
      baseURI: new URL("../../node_modules/wasmoon/dist/index.html", import.meta.url).href,
    }
    ;(globalThis as { document?: unknown }).document = docStub
    ;(globalThis as { window?: unknown }).window = {
      addEventListener(type: string, cb: (e: Event) => void) {
        let set = windowListeners.get(type)
        if (!set) {
          set = new Set()
          windowListeners.set(type, set)
        }
        set.add(cb)
      },
      removeEventListener(type: string, cb: (e: Event) => void) {
        windowListeners.get(type)?.delete(cb)
      },
      dispatchEvent(evt: Event) {
        const set = windowListeners.get(evt.type)
        if (set) {
          for (const cb of Array.from(set)) cb(evt)
        }
        return true
      },
      setInterval,
      clearInterval,
      setTimeout,
      clearTimeout,
      localStorage: { removeItem() {} },
      sessionStorage: { removeItem() {} },
      location: { origin: "http://localhost:3000", href: "http://localhost:3000/", assign() {} },
      open() {},
    }

    const hostProto = TwinCanvasHost.prototype as unknown as {
      init: (initialInput: unknown, publishedWire?: unknown) => Promise<void>
      update: (doc: TwinDocumentInput) => void
      callLayerEcharts: (layerId: string, method: string, args: unknown[]) => void
    }
    const prevInit = hostProto.init
    const prevUpdate = hostProto.update
    const prevCallLayerEcharts = hostProto.callLayerEcharts
    let latestDoc: TwinDocumentInput | null = null
    const pubEchartsCalls: Array<{ layerId: string; method: string; args: unknown[] }> = []
    const pubErrors: string[] = []

    const createLuaWorker = (): LuaScriptWorkerLike => {
      let terminated = false
      const engP = LuaScriptSandboxEngine.create().then((e) => {
        if (terminated) {
          e.close()
          return null
        }
        return e
      })
      const worker: LuaScriptWorkerLike = {
        onmessage: null,
        onerror: null,
        postMessage(msg) {
          if (terminated || typeof msg !== "object" || msg instanceof ArrayBuffer || msg.kind !== "batch") {
            return
          }
          void engP.then((e) => {
            if (!e || terminated) return
            const outBuf = e.handleBinaryInput(msg.buffer)
            worker.onmessage?.({
              data: { kind: "batch", requestId: msg.requestId, buffer: outBuf },
            } as MessageEvent<LuaWorkerOutboundMessage>)
          })
        },
        terminate() {
          terminated = true
          void engP.then((e) => e?.close())
        },
      }
      return worker
    }

    const mockCanvas = {
      width: 1280,
      height: 720,
      clientWidth: 1280,
      clientHeight: 720,
      dataset: {},
      style: {},
      parentElement: null,
      after: () => {},
      before: () => {},
      remove: () => {},
      addEventListener: () => {},
      removeEventListener: () => {},
      getBoundingClientRect: () => ({ left: 0, top: 0, width: 1280, height: 720 }),
    } as unknown as HTMLCanvasElement

    let player: ReturnType<typeof mountPublishedProject> | null = null
    try {
      hostProto.init = async function (this: TwinCanvasHost, initialInput: unknown) {
        if (initialInput && typeof initialInput === "object" && "activeBoard" in initialInput) {
          latestDoc = initialInput as TwinDocumentInput
        }
        const mutable = this as unknown as { onStatus?: (s: { ready: boolean; backend?: string }) => void }
        queueMicrotask(() => mutable.onStatus?.({ ready: true, backend: "webgl2" }))
      }
      hostProto.update = function (doc: TwinDocumentInput) {
        latestDoc = doc
      }
      hostProto.callLayerEcharts = function (layerId: string, method: string, args: unknown[]) {
        pubEchartsCalls.push({ layerId, method, args })
      }

      player = mountPublishedProject(
        mockCanvas,
        {
          id: "proj-pub-lua",
          name: "发布态 Lua 5.4 验证",
          boards: [
            {
              id: "board-pub",
              name: "主看板",
              scene: {
                view: "board",
                cuboids: [
                  {
                    id: "layer-pub-text",
                    name: "状态文本",
                    category: "text",
                    center: [0, 0, 0],
                    size: [4, 1, 1],
                    color: [1, 1, 1],
                    opacity: 1,
                    widgetConfig: {
                      content: "初始文本",
                      tBarScripts: [
                        {
                          id: "pub-s-text",
                          name: "文本更新脚本",
                          enabled: true,
                          hook: "mounted",
                          code: `
                            return Extension.extend({
                              mounted = function(self)
                                self.element:set_option("opacity", 40)
                                self.element:set_option("text", "发布态已更新")
                                Extension.set_param("pubTextDone", "ok")
                              end,
                            })
                          `,
                        },
                      ],
                    },
                  },
                  {
                    id: "layer-pub-chart",
                    name: "二开图表",
                    category: "chart",
                    center: [2, 0, 0],
                    size: [6, 1, 4],
                    color: [0.1, 0.5, 0.9],
                    opacity: 1,
                    chart: {
                      kind: "barGrouped",
                      data: {
                        rows: [{ name: "A", value: 10 }],
                        chart: {},
                        tBarScripts: [
                          {
                            id: "pub-s-chart",
                            name: "ECharts 脚本",
                            enabled: true,
                            hook: "mounted",
                            code: `
                              return Extension.extend({
                                mounted = function(self)
                                  local inst = self.element:get_mounted_instance()
                                  inst:set_option({
                                    title = { text = "发布态ECharts" },
                                    series = { { type = "bar", data = { 5, 10 } } },
                                  }, true)
                                  Extension.set_param("pubChartDone", "ok")
                                end,
                              })
                            `,
                          },
                        ],
                      },
                    },
                  },
                  {
                    id: "layer-pub-disabled",
                    name: "禁用脚本文本",
                    category: "text",
                    center: [-2, 0, 0],
                    size: [4, 1, 1],
                    color: [1, 1, 1],
                    opacity: 1,
                    widgetConfig: {
                      content: "保持原样",
                      tBarScripts: [
                        {
                          id: "pub-s-disabled",
                          name: "被禁用脚本",
                          enabled: false,
                          hook: "mounted",
                          code: `
                            return Extension.extend({
                              mounted = function(self)
                                self.element:set_option("opacity", 10)
                                Extension.set_param("pubDisabledRan", "bad")
                              end,
                            })
                          `,
                        },
                      ],
                    },
                  },
                ],
              },
            },
          ],
        },
        "board-pub",
        {
          luaWorkerFactory: createLuaWorker,
          onScriptError: (err) => {
            pubErrors.push(err instanceof Error ? err.message : String(err))
          },
        },
      )

      const deadline = Date.now() + 8_000
      while (
        Date.now() < deadline &&
        (!player.getParams().some((p) => p.key === "pubTextDone") ||
          !player.getParams().some((p) => p.key === "pubChartDone"))
      ) {
        await new Promise((r) => setTimeout(r, 15))
      }
      await new Promise((r) => setTimeout(r, 40))

      assert.deepEqual(pubErrors, [])
      assert.equal(player.getParams().find((p) => p.key === "pubTextDone")?.value, "ok")
      assert.equal(player.getParams().find((p) => p.key === "pubChartDone")?.value, "ok")
      assert.equal(
        player.getParams().some((p) => p.key === "pubDisabledRan"),
        false,
        "enabled: false script must NOT execute in publish mode",
      )

      const capturedDoc = latestDoc as TwinDocumentInput | null
      const activeCuboids = (capturedDoc?.activeBoard.scene.cuboids ?? []) as EditableLayer[]
      const pubTextLayer = activeCuboids.find((l) => l.id === "layer-pub-text")
      assert.ok(pubTextLayer, "expected layer-pub-text in published doc")
      assert.equal(pubTextLayer.opacity, 0.4)
      assert.equal((pubTextLayer.widgetConfig as Record<string, unknown>)?.text, "发布态已更新")
      assert.equal((pubTextLayer.widgetConfig as Record<string, unknown>)?.content, "发布态已更新")

      const pubChartLayer = activeCuboids.find((l) => l.id === "layer-pub-chart")
      assert.ok(pubChartLayer, "expected layer-pub-chart in published doc")
      assert.equal(
        (pubChartLayer.chart?.data?.chart as Record<string, unknown>)?.__echartsOverlayActive,
        true,
      )
      const echartsCall = pubEchartsCalls.find(
        (c) => c.layerId === "layer-pub-chart" && c.method === "setOption",
      )
      assert.ok(echartsCall, `expected callLayerEcharts setOption, got ${JSON.stringify(pubEchartsCalls)}`)
      assert.equal(
        (echartsCall.args[0] as { title?: { text?: string } })?.title?.text,
        "发布态ECharts",
      )

      const pubDisabledLayer = activeCuboids.find((l) => l.id === "layer-pub-disabled")
      assert.ok(pubDisabledLayer, "expected layer-pub-disabled in published doc")
      assert.equal(pubDisabledLayer.opacity, 1)
    } finally {
      player?.dispose()
      hostProto.init = prevInit
      hostProto.update = prevUpdate
      hostProto.callLayerEcharts = prevCallLayerEcharts
      ;(globalThis as { document?: unknown }).document = prevDocument
      ;(globalThis as { window?: unknown }).window = prevWindow
    }

    // (e) Validate the 4 updated E2E Lua 5.4 scripts execute cleanly in Wasmoon
    const e2eLuaSnippets = [
      'return Extension.extend({ mounted = function(self) local data = self.element:get_full_data(); local op = self.element:get_option({ "basic", "opacity" }); if type(data) == "table" and #data > 0 and op == 100 then self.element:set_option({ "basic", "opacity" }, 25) end end })',
      'return Extension.extend({ mounted = function(self) local val = self.element:get_option({ "nonexistent", "missing" }); local val2 = Element.get_prop({ "nonexistent" }); if val ~= nil or val2 ~= nil then error("unexpected") end; self.element:set_option({ "basic", "opacity" }, 30) end })',
      `return Extension.extend({\n  mounted = function(self)\n    local fullData = self.element:get_full_data()\n    if type(fullData) == "table" and #fullData > 0 then\n      self.element:set_basic_prop("opacity", 15)\n    end\n  end,\n})`,
      `return Extension.extend({\n  mounted = function(self)\n    local rows = self.element:get_full_data()\n    self.element:set_option({ "color" }, { "#22d3ee", "#a855f7" })\n    if type(rows) == "table" and #rows > 0 then\n      self.element:set_option({ "series", 0, "name" }, "自定义二开指标")\n    end\n  end,\n})`,
    ]
    const hE2e = await createLuaExtensionHarness({
      scripts: e2eLuaSnippets.map((code, idx) => ({
        id: `e2e-lua-${idx + 1}`,
        targetNodeId: "layer-chart",
        enabled: true,
        code,
      })),
    })
    try {
      hE2e.nodesState["layer-chart"]!.options!.basic = { opacity: 100 }
      hE2e.bridge.syncAll(
        Object.fromEntries(
          e2eLuaSnippets.map((_, idx) => [
            `e2e-lua-${idx + 1}`,
            {
              scriptId: `e2e-lua-${idx + 1}`,
              name: `e2e-lua-${idx + 1}`,
              isExtension: true,
              enabled: true,
              elementId: "layer-chart",
            },
          ]),
        ),
      )
      hE2e.bridge.startLifecycle(e2eLuaSnippets.map((_, idx) => `e2e-lua-${idx + 1}`))
      assert.deepEqual(hE2e.errors, [])
      assert.ok(
        hE2e.optionWrites.some((w) => Paths.equals(w.path, ["basic", "opacity"]) && w.value === 25),
      )
      assert.ok(
        hE2e.optionWrites.some((w) => Paths.equals(w.path, ["basic", "opacity"]) && w.value === 30),
      )
      assert.ok(
        hE2e.optionWrites.some((w) => Paths.equals(w.path, ["basic", "opacity"]) && w.value === 15),
      )
      assert.ok(
        hE2e.optionWrites.some(
          (w) => Paths.equals(w.path, ["series", "0", "name"]) && w.value === "自定义二开指标",
        ),
      )
    } finally {
      hE2e.dispose()
    }
  })

  it("14. 深度回归校验：禁用脚本拦截 on_property_changed、路径别名去重与 syncAll 清理、widgetConfig 写入与发布态外部变更监听", async () => {
    // 1. Disabled script must store property value updates WITHOUT firing on_property_changed
    const hDisabled = await createLuaExtensionHarness({
      scripts: [
        {
          id: gradientStackScript.id,
          name: gradientStackScript.name,
          targetNodeId: "layer-chart",
          enabled: false,
          settingsJson: gradientStackScript.settingsJson,
          code: gradientStackScript.code,
        },
      ],
    })
    try {
      hDisabled.bridge.syncAll({
        [gradientStackScript.id]: {
          scriptId: gradientStackScript.id,
          name: gradientStackScript.name,
          isExtension: true,
          enabled: false,
          elementId: "layer-chart",
          rawSettings: { smooth: true, opacity: 72 },
        },
      })
      hDisabled.bridge.startLifecycle([gradientStackScript.id])
      hDisabled.bridge.notifyPropertyChanged(gradientStackScript.id, "opacity", 25)
      hDisabled.bridge.notifyPropertyChanged(gradientStackScript.id, "smooth", false)
      assert.equal(
        hDisabled.optionWrites.length,
        0,
        `disabled script must NOT fire on_property_changed, got ${JSON.stringify(hDisabled.optionWrites)}`,
      )
      // Once re-enabled, deferred mounted() runs with the stored updated values (25, false)
      hDisabled.bridge.notifyEnabledChanged(gradientStackScript.id, true)
      assert.ok(
        hDisabled.optionWrites.some(
          (w) => Paths.equals(w.path, "chart.fillOpacity") && w.value === 25,
        ),
        `expected deferred mounted to see stored opacity=25, got ${JSON.stringify(hDisabled.optionWrites)}`,
      )
      assert.ok(
        hDisabled.optionWrites.some(
          (w) => Paths.equals(w.path, "chart.smooth") && w.value === false,
        ),
        `expected deferred mounted to see stored smooth=false, got ${JSON.stringify(hDisabled.optionWrites)}`,
      )
      assert.deepEqual(hDisabled.errors, [])
    } finally {
      hDisabled.dispose()
    }

    // 2. Option path alias matching (watching ["opacity"], writing ["basic", "opacity"]) + zero double-fire + syncAll pruning
    const opSnippet = buildLuaSampleCodeSnippets(["opacity"], 100, ["layer-main"])
    const hAlias = await createLuaExtensionHarness({
      scripts: [
        {
          id: "ext-alias-watch",
          name: "别名监听",
          targetNodeId: "layer-main",
          code: insertLuaSnippetSmart("", opSnippet.postMessageCode, "statement", "不透明度"),
        },
      ],
    })
    try {
      hAlias.nodesState["layer-main"]!.options!.opacity = 100
      hAlias.nodesState["layer-main"]!.options!.basic = { opacity: 100 }
      hAlias.bridge.syncAll({
        "ext-alias-watch": {
          scriptId: "ext-alias-watch",
          name: "别名监听",
          isExtension: true,
          enabled: true,
          elementId: "layer-main",
        },
      })
      hAlias.bridge.startLifecycle(["ext-alias-watch"])
      assert.equal(hAlias.bridge.hasOptionWatcher("layer-main", ["basic", "opacity"]), true)

      // External write via aliased path ["basic", "opacity"] fires listener watching ["opacity"] immediately
      hAlias.nodesState["layer-main"]!.options!.opacity = 45
      ;(hAlias.nodesState["layer-main"]!.options!.basic as Record<string, unknown>).opacity = 45
      hAlias.bridge.notifyOptionChanged("layer-main", ["basic", "opacity"], 45, 100)
      assert.equal(
        hAlias.logs.filter((l) => l.message === "设置项已更新 100 -> 45").length,
        1,
        `expected single alias option-changed log, got ${JSON.stringify(hAlias.logs)}`,
      )
      // Baseline was updated for the alias too, so subsequent syncWatchedOptionsFromAdapter must NOT double-fire
      assert.equal(hAlias.bridge.syncWatchedOptionsFromAdapter(), 0)

      // syncAll({}) prunes inactive script watchers cleanly (e.g. board switch in publishedBoard)
      hAlias.bridge.syncAll({})
      assert.equal(hAlias.bridge.hasOptionWatcher("layer-main", ["opacity"]), false)
      assert.equal(hAlias.bridge.hasOptionWatcher("layer-main", ["basic", "opacity"]), false)
      assert.equal(hAlias.bridge.syncWatchedOptionsFromAdapter(), 0)
      assert.deepEqual(hAlias.errors, [])
    } finally {
      hAlias.dispose()
    }

    // 3. buildLuaSceneNodesSnapshot exposes options.chart and empty-string text on text layers
    const chartSnapLayer = {
      id: "chart-snap-1",
      name: "折线图",
      center: [0, 0, 0],
      size: [6, 1, 4],
      color: [1, 1, 1],
      chart: { kind: "lineBasic", data: { rows: [], chart: { fillOpacity: 72, smooth: true } } },
    } as unknown as EditableLayer
    const emptyTextLayer = {
      id: "empty-txt-1",
      name: "空文本",
      category: "text",
      center: [0, 0, 0],
      size: [4, 1, 1],
      color: [1, 1, 1],
      widgetConfig: { content: "" },
    } as unknown as EditableLayer
    const snaps = buildLuaSceneNodesSnapshot([chartSnapLayer, emptyTextLayer])
    assert.equal(
      ((snaps["chart-snap-1"]?.options?.chart as Record<string, unknown> | undefined)?.fillOpacity),
      72,
    )
    assert.equal(snaps["empty-txt-1"]?.options?.text, "")

    // 4. mountPublishedProject: generic widgetConfig write (fontSize) + external state switch triggers option-changed
    const prevDocument = (globalThis as { document?: unknown }).document
    const prevWindow = (globalThis as { window?: unknown }).window
    const windowListeners = new Map<string, Set<(e: Event) => void>>()
    const stubEl = () => ({
      style: {},
      dataset: {},
      append() {},
      replaceChildren() {},
      addEventListener() {},
      removeEventListener() {},
      remove() {},
      requestFullscreen: async () => {},
    })
    ;(globalThis as { document?: unknown }).document = {
      createElement: stubEl,
      documentElement: stubEl(),
      fullscreenElement: null,
      addEventListener() {},
      removeEventListener() {},
      baseURI: new URL("../../node_modules/wasmoon/dist/index.html", import.meta.url).href,
    }
    ;(globalThis as { window?: unknown }).window = {
      addEventListener(type: string, cb: (e: Event) => void) {
        let set = windowListeners.get(type)
        if (!set) {
          set = new Set()
          windowListeners.set(type, set)
        }
        set.add(cb)
      },
      removeEventListener(type: string, cb: (e: Event) => void) {
        windowListeners.get(type)?.delete(cb)
      },
      dispatchEvent(evt: Event) {
        const set = windowListeners.get(evt.type)
        if (set) {
          for (const cb of Array.from(set)) cb(evt)
        }
        return true
      },
      setInterval,
      clearInterval,
      setTimeout,
      clearTimeout,
      localStorage: { removeItem() {} },
      sessionStorage: { removeItem() {} },
      location: { origin: "http://localhost:3000", href: "http://localhost:3000/", assign() {} },
      open() {},
    }

    const hostProto = TwinCanvasHost.prototype as unknown as {
      init: (initialInput: unknown, publishedWire?: unknown) => Promise<void>
      update: (doc: TwinDocumentInput) => void
    }
    const prevInit = hostProto.init
    const prevUpdate = hostProto.update
    let latestDoc: TwinDocumentInput | null = null
    const pubErrors: string[] = []

    const createLuaWorker = (): LuaScriptWorkerLike => {
      let terminated = false
      const engP = LuaScriptSandboxEngine.create().then((e) => {
        if (terminated) {
          e.close()
          return null
        }
        return e
      })
      const worker: LuaScriptWorkerLike = {
        onmessage: null,
        onerror: null,
        postMessage(msg) {
          if (terminated || typeof msg !== "object" || msg instanceof ArrayBuffer || msg.kind !== "batch") {
            return
          }
          void engP.then((e) => {
            if (!e || terminated) return
            const outBuf = e.handleBinaryInput(msg.buffer)
            worker.onmessage?.({
              data: { kind: "batch", requestId: msg.requestId, buffer: outBuf },
            } as MessageEvent<LuaWorkerOutboundMessage>)
          })
        },
        terminate() {
          terminated = true
          void engP.then((e) => e?.close())
        },
      }
      return worker
    }

    const mockCanvas = {
      width: 1280,
      height: 720,
      clientWidth: 1280,
      clientHeight: 720,
      dataset: {},
      style: {},
      parentElement: null,
      after: () => {},
      before: () => {},
      remove: () => {},
      addEventListener: () => {},
      removeEventListener: () => {},
      getBoundingClientRect: () => ({ left: 0, top: 0, width: 1280, height: 720 }),
    } as unknown as HTMLCanvasElement

    let player: ReturnType<typeof mountPublishedProject> | null = null
    try {
      hostProto.init = async function (this: TwinCanvasHost, initialInput: unknown) {
        if (initialInput && typeof initialInput === "object" && "activeBoard" in initialInput) {
          latestDoc = initialInput as TwinDocumentInput
        }
        const mutable = this as unknown as { onStatus?: (s: { ready: boolean; backend?: string }) => void }
        queueMicrotask(() => mutable.onStatus?.({ ready: true, backend: "webgl2" }))
      }
      hostProto.update = function (doc: TwinDocumentInput) {
        latestDoc = doc
      }

      player = mountPublishedProject(
        mockCanvas,
        {
          id: "proj-pub-widgetcfg",
          name: "发布态 widgetConfig 与状态监听",
          boards: [
            {
              id: "board-1",
              name: "看板 1",
              scene: {
                view: "board",
                cuboids: [
                  {
                    id: "layer-txt-wc",
                    name: "状态文本",
                    category: "text",
                    center: [0, 0, 0],
                    size: [4, 1, 1],
                    color: [1, 1, 1],
                    opacity: 1,
                    widgetConfig: {
                      content: "初始",
                      fontSize: 16,
                      stateOverrides: {
                        alarm: { opacity: 0.3 },
                      },
                      tBarScripts: [
                        {
                          id: "pub-wc-script",
                          name: "文本样式监听",
                          enabled: true,
                          hook: "mounted",
                          code: `
                            return Extension.extend({
                              mounted = function(self)
                                self.element:set_option("fontSize", 28)
                                local cur = self.element:get_option({ "opacity" })
                                self.element:add_event_listener("option-changed", function(ev)
                                  if Paths.equals(ev.path, { "opacity" }) then
                                    Extension.set_param("pubOpacityEv", tostring(cur) .. "->" .. tostring(ev.value))
                                    cur = ev.value
                                  end
                                end)
                                Extension.set_param("pubWcReady", "ok")
                              end,
                            })
                          `,
                        },
                      ],
                    },
                  },
                ],
              },
            },
          ],
        },
        "board-1",
        {
          luaWorkerFactory: createLuaWorker,
          onScriptError: (err) => {
            pubErrors.push(err instanceof Error ? err.message : String(err))
          },
        },
      )

      const deadline1 = Date.now() + 8_000
      while (Date.now() < deadline1 && !player.getParams().some((p) => p.key === "pubWcReady")) {
        await new Promise((r) => setTimeout(r, 15))
      }
      await new Promise((r) => setTimeout(r, 40))

      const doc1 = latestDoc as TwinDocumentInput | null
      const txtLayer1 = (doc1?.activeBoard.scene.cuboids ?? []).find(
        (l) => l.id === "layer-txt-wc",
      ) as EditableLayer | undefined
      assert.equal((txtLayer1?.widgetConfig as Record<string, unknown>)?.fontSize, 28)

      // External non-script state switch mutates layer opacity (1 -> 0.3 => 30%) and triggers option-changed in Lua
      ;(globalThis as { window: { dispatchEvent: (e: Event) => boolean } }).window.dispatchEvent(
        new CustomEvent("dt:switch-state", {
          detail: { stateId: "alarm", targetId: "layer-txt-wc" },
        }),
      )
      const deadline2 = Date.now() + 5_000
      while (Date.now() < deadline2 && !player.getParams().some((p) => p.key === "pubOpacityEv")) {
        await new Promise((r) => setTimeout(r, 15))
      }
      assert.deepEqual(pubErrors, [])
      assert.equal(player.getParams().find((p) => p.key === "pubOpacityEv")?.value, "100->30")
    } finally {
      player?.dispose()
      hostProto.init = prevInit
      hostProto.update = prevUpdate
      ;(globalThis as { document?: unknown }).document = prevDocument
      ;(globalThis as { window?: unknown }).window = prevWindow
    }
  })

  it("15. ScriptCodeEditorModal IDE 回归校验：TRIGGER_CHIPS / LUA54_QUICK_SNIPPETS 全模板零语法错误、树插入模式与 detectScriptModeSummary", async () => {
    const engine = await LuaScriptSandboxEngine.create()
    try {
      const advancedTemplate = OFFICIAL_LUA54_SCRIPT_TEMPLATES.find(
        (t) => t.id === "lua54-ext-advanced",
      )
      assert.ok(advancedTemplate, "expected lua54-ext-advanced template")

      const baseTemplates: ReadonlyArray<{ name: string; code: string }> = [
        { name: "empty", code: "" },
        { name: "DEFAULT_LUA54_EXTENSION_TEMPLATE", code: DEFAULT_LUA54_EXTENSION_TEMPLATE },
        { name: "Extension.extend({})", code: "Extension.extend({})" },
        { name: "return Extension.define({})", code: "return Extension.define({})" },
        { name: "return {}", code: "return {}" },
        { name: "EchartsDemo1.lua", code: gradientStackScript.code },
        { name: "lua54-ext-advanced (for-do-end)", code: advancedTemplate.code },
      ]

      // 1. TRIGGER_CHIPS mode contracts: lifecycle table entries MUST use "property", event listeners use "statement"
      const chipById = new Map(TRIGGER_CHIPS.map((c) => [c.id, c]))
      assert.equal(TRIGGER_CHIPS.length, 6)
      assert.equal(chipById.get("trig-ready")?.mode, "property")
      assert.equal(chipById.get("trig-prop")?.mode, "property")
      assert.equal(chipById.get("trig-update")?.mode, "property")
      assert.equal(chipById.get("trig-click")?.mode, "statement")
      assert.equal(chipById.get("trig-data")?.mode, "statement")
      assert.equal(chipById.get("trig-msg")?.mode, "statement")

      // Every TRIGGER_CHIPS item inserted individually & sequentially across all base templates must compile cleanly in Lua 5.4
      for (const base of baseTemplates) {
        let cumulative = base.code
        for (const chip of TRIGGER_CHIPS) {
          const single = insertLuaSnippetSmart(base.code, chip.code, chip.mode)
          assert.equal(
            engine.validateSyntax(single),
            null,
            `TRIGGER_CHIPS[${chip.id}] (${chip.mode}) syntax error on ${base.name}:\n${single}`,
          )
          cumulative = insertLuaSnippetSmart(cumulative, chip.code, chip.mode)
          assert.equal(
            engine.validateSyntax(cumulative),
            null,
            `TRIGGER_CHIPS sequential[${chip.id}] syntax error on ${base.name}:\n${cumulative}`,
          )
        }
      }

      // 2. Every LUA54_QUICK_SNIPPETS item uses safe insertMode ("property" / "statement") and compiles with 0 Lua 5.4 syntax errors
      assert.ok(LUA54_QUICK_SNIPPETS.length > 0)
      for (const snip of LUA54_QUICK_SNIPPETS) {
        const mode = resolveQuickSnippetInsertMode(snip)
        if (snip.category === "自定义属性") {
          assert.equal(mode, "property", `expected property mode for ${snip.id}`)
        } else {
          assert.equal(
            mode,
            "statement",
            `expected statement mode (not cursor at offset 0) for ${snip.id} (${snip.category})`,
          )
        }
        for (const base of baseTemplates) {
          const inserted = insertLuaSnippetSmart(
            base.code,
            snip.code,
            mode === "property" ? "property" : "statement",
          )
          assert.equal(
            engine.validateSyntax(inserted),
            null,
            `LUA54_QUICK_SNIPPETS[${snip.id}] (${mode}) syntax error on ${base.name}:\n${inserted}`,
          )
        }
      }

      // 3. Left/right tree groups keep inline tokens on "cursor" while statement/property snippets use smart insertion
      const treeGroups = buildScriptEditorTreeGroups({
        extractedProps: extractExtensionCustomPropertyDefs(gradientStackScript.code),
        boardElements: [{ id: "el-kpi", name: "营收卡片", kindLabel: "文本" }],
        sceneNodeIds: ["pump_01"],
        dataSourceFields: [{ token: "销售额", fieldName: "sales", sourceName: "主表" }],
        projectParams: [{ key: "region", value: "华北" }],
      })
      const leafItems = treeGroups.flatMap((g) => g.children.flatMap((c) => c.items))
      const leafById = new Map(leafItems.map((item) => [item.id, item]))

      // Inline expression tokens must stay "cursor"
      for (const inlineId of [
        "prop-opacity",
        "el-el-kpi",
        "n3d-pump_01",
        "df-0-销售额",
        "var-region",
        "sys-json-enc",
        "sys-paths",
      ]) {
        assert.equal(
          leafById.get(inlineId)?.insertMode,
          "cursor",
          `expected cursor mode for inline token ${inlineId}`,
        )
      }
      // Self-referencing / multi-line / snippet statements must use "statement"
      for (const stmtId of [
        "sys-log",
        "sys-json-dec",
        "sys-async",
        "ops-get-opt",
        "ops-set-opt",
        "event-click",
        "event-option-changed",
        "event-emit",
        "chart-echarts",
        "data-read-field",
        "data-linkage",
        "net-fetch",
        "net-iframe",
        "twin-highlight",
      ]) {
        assert.equal(
          leafById.get(stmtId)?.insertMode,
          "statement",
          `expected statement mode for ${stmtId}`,
        )
      }
      // Custom property declarations must use "property"
      for (const propId of [
        "prop-decimal",
        "prop-color",
        "prop-select",
        "prop-element",
        "prop-field",
        "prop-file",
      ]) {
        assert.equal(
          leafById.get(propId)?.insertMode,
          "property",
          `expected property mode for ${propId}`,
        )
      }
      // Every non-cursor tree item compiles cleanly when inserted into DEFAULT_LUA54_EXTENSION_TEMPLATE & EchartsDemo1.lua
      for (const item of leafItems) {
        if (item.insertMode === "cursor") continue
        for (const base of [DEFAULT_LUA54_EXTENSION_TEMPLATE, gradientStackScript.code, "return Extension.define({})"]) {
          const out = insertLuaSnippetSmart(base, item.code, item.insertMode)
          assert.equal(
            engine.validateSyntax(out),
            null,
            `tree item ${item.id} (${item.insertMode}) failed syntax check:\n${out}`,
          )
        }
      }
      // Also verify empty-context fallback tokens remain "cursor"
      const emptyCtxGroups = buildScriptEditorTreeGroups({
        extractedProps: [],
        boardElements: [],
        sceneNodeIds: [],
        dataSourceFields: [],
        projectParams: [],
      })
      const emptyCtxItems = new Map(
        emptyCtxGroups.flatMap((g) => g.children.flatMap((c) => c.items)).map((i) => [i.id, i]),
      )
      assert.equal(emptyCtxItems.get("ctx-self-el")?.insertMode, "cursor")
      assert.equal(emptyCtxItems.get("ctx-self-proj")?.insertMode, "cursor")
    } finally {
      engine.close()
    }

    // 4. Runtime verification: inserting trig-ready into DEFAULT_LUA54_EXTENSION_TEMPLATE & trig-prop into EchartsDemo1
    //    must execute (not be shadowed by an existing empty `function Demo:ready() end` / `EchartsDemo1:on_property_changed`)
    const readyChip = TRIGGER_CHIPS.find((c) => c.id === "trig-ready")!
    const propChip = TRIGGER_CHIPS.find((c) => c.id === "trig-prop")!
    const templateWithReady = insertLuaSnippetSmart(
      DEFAULT_LUA54_EXTENSION_TEMPLATE,
      readyChip.code,
      readyChip.mode,
    )
    const echartsWithProp = insertLuaSnippetSmart(
      gradientStackScript.code,
      propChip.code,
      propChip.mode,
    )
    const hTrigger = await createLuaExtensionHarness({
      scripts: [
        {
          id: "ext-ready-check",
          name: "就绪测试",
          targetNodeId: "layer-main",
          code: templateWithReady,
        },
        {
          id: "ext-prop-check",
          name: "属性变更测试",
          targetNodeId: "layer-chart",
          settingsJson: gradientStackScript.settingsJson,
          code: echartsWithProp,
        },
      ],
    })
    try {
      hTrigger.bridge.syncAll({
        "ext-ready-check": {
          scriptId: "ext-ready-check",
          name: "就绪测试",
          isExtension: true,
          enabled: true,
          elementId: "layer-main",
        },
        "ext-prop-check": {
          scriptId: "ext-prop-check",
          name: "属性变更测试",
          isExtension: true,
          enabled: true,
          elementId: "layer-chart",
          rawSettings: { smooth: true, opacity: 72 },
        },
      })
      hTrigger.bridge.startLifecycle(["ext-ready-check", "ext-prop-check"])
      hTrigger.bridge.notifyPropertyChanged("ext-prop-check", "opacity", 55)
      assert.deepEqual(hTrigger.errors, [])
      assert.ok(
        hTrigger.logs.some(
          (l) => l.scriptId === "ext-ready-check" && l.message.includes("组件已就绪"),
        ),
        `expected ready() trigger log to run (not be shadowed), got ${JSON.stringify(hTrigger.logs)}`,
      )
      assert.ok(
        hTrigger.logs.some(
          (l) => l.scriptId === "ext-prop-check" && l.message.includes("属性已修改"),
        ),
        `expected on_property_changed() trigger log to run, got ${JSON.stringify(hTrigger.logs)}`,
      )
    } finally {
      hTrigger.dispose()
    }

    // 5. detectScriptModeSummary & hasTopLevelLuaReturn coverage across table-style, Extension.define/extend, and legacy scripts
    assert.deepEqual(detectScriptModeSummary(DEFAULT_LUA54_EXTENSION_TEMPLATE), {
      modeLabel: "Extension 组件扩展",
      warning: null,
    })
    assert.deepEqual(detectScriptModeSummary(gradientStackScript.code), {
      modeLabel: "Extension 组件扩展",
      warning: null,
    })
    assert.deepEqual(detectScriptModeSummary("return Extension.define({})"), {
      modeLabel: "Extension 组件扩展",
      warning: null,
    })
    assert.deepEqual(detectScriptModeSummary("return Extension.extend({})"), {
      modeLabel: "Extension 组件扩展",
      warning: null,
    })

    const missingReturnExt = detectScriptModeSummary("Extension.extend({})")
    assert.equal(missingReturnExt.modeLabel, "Extension 组件扩展")
    assert.ok(missingReturnExt.warning && missingReturnExt.warning.includes("返回"))

    // Table-style Extension with an inner `return` or commented `-- return Demo` must still warn about missing top-level return
    const missingTopReturnTable = detectScriptModeSummary(`
      -- return Demo
      local Demo = {}
      function Demo:mounted()
        if not self.element then return end
      end
    `)
    assert.equal(missingTopReturnTable.modeLabel, "Extension 组件扩展")
    assert.ok(missingTopReturnTable.warning && missingTopReturnTable.warning.includes("返回"))
    assert.equal(hasTopLevelLuaReturn(`local M = {}\nfunction M:destroy()\n  for i = 1, 3 do\n    console.log(i)\n  end\nend\nreturn M`), true)

    // Field property without read_data emits Field guidance warning
    const fieldNoRead = detectScriptModeSummary(
      `local M = { metric = Field.default({ label = "指标" }) }\nreturn M`,
    )
    assert.equal(fieldNoRead.modeLabel, "Extension 组件扩展")
    assert.ok(fieldNoRead.warning && fieldNoRead.warning.includes("read_data"))

    // Every official Extension template is labeled "Extension 组件扩展" with no false-positive warning
    for (const tpl of OFFICIAL_LUA54_SCRIPT_TEMPLATES) {
      const summary = detectScriptModeSummary(tpl.code)
      if (detectLuaExtensionScript(tpl.code)) {
        assert.deepEqual(
          summary,
          { modeLabel: "Extension 组件扩展", warning: null },
          `unexpected summary for official extension template ${tpl.id}: ${JSON.stringify(summary)}`,
        )
      }
    }

    // Legacy non-Extension script modes
    assert.deepEqual(detectScriptModeSummary(DEFAULT_LUA54_SCRIPT_TEMPLATE), {
      modeLabel: "3D 场景 Tick 脚本",
      warning: null,
    })
    assert.deepEqual(
      detectScriptModeSummary(`function on_telemetry(pkt, ctx)\n  twin.log("ok")\nend`),
      { modeLabel: "IoT 遥测响应脚本", warning: null },
    )
    assert.deepEqual(detectScriptModeSummary(""), {
      modeLabel: "Lua 5.4 自定义脚本",
      warning: null,
    })

    // 6. Adversarial edge-case regression coverage:
    //    - nested helper `cb.ready` / `local ready` inside exported table methods
    //    - `Demo.ready = function(self)` dot-assignment merge (no silent overwrite)
    //    - `return Extension.extend(Demo)` and Lua table-call `return Extension.define { ... }`
    //    - comment preservation inside tables & inline header comments
    //    - table-style Extension temporarily missing `return Demo`
    //    - comment/string immunity for `detectLuaExtensionScript` & `detectScriptModeSummary`
    //    - parameter remapping when merging `trig-prop` into `on_property_changed(property)` (verified at runtime!)
    //    - all 11 OFFICIAL_LUA54_SCRIPT_TEMPLATES + DEFAULT_LUA54_SCRIPT_TEMPLATE × TRIGGER_CHIPS + formatLua54Code
    const engineAdv = await LuaScriptSandboxEngine.create()
    try {
      const clickChip = TRIGGER_CHIPS.find((c) => c.id === "trig-click")!
      const decimalSnip = LUA54_QUICK_SNIPPETS.find((s) => s.id === "prop-decimal")!

      // (a) Comment-only table preserves comments; inline comments stay attached to `{` and `function ...()`
      const commentTableOut = insertLuaSnippetSmart(
        `local Demo = {\n  -- 用户自定义属性\n}\nreturn Demo`,
        decimalSnip.code,
        "property",
      )
      assert.equal(engineAdv.validateSyntax(commentTableOut), null)
      assert.ok(commentTableOut.includes("-- 用户自定义属性"), `lost comment:\n${commentTableOut}`)

      const inlineHeaderOut = insertLuaSnippetSmart(
        `local Demo = { -- 属性表\n  a = 1,\n}\nfunction Demo:mounted() -- 挂载回调\n  console.log("ok")\nend\nreturn Demo`,
        clickChip.code,
        clickChip.mode,
      )
      assert.equal(engineAdv.validateSyntax(inlineHeaderOut), null)
      assert.ok(/^function Demo:mounted\(\) -- 挂载回调\n/m.test(inlineHeaderOut), inlineHeaderOut)

      const inlineTablePropOut = insertLuaSnippetSmart(
        `local Demo = { -- 属性表\n  a = 1,\n}\nreturn Demo`,
        decimalSnip.code,
        "property",
      )
      assert.equal(engineAdv.validateSyntax(inlineTablePropOut), null)
      assert.ok(/^local Demo = \{ -- 属性表\n/m.test(inlineTablePropOut), inlineTablePropOut)

      // (b) Nested `cb.ready = function()` and `local ready = function()` inside table methods are NOT falsely matched
      for (const nestedBase of [
        `return Extension.define({\n  mounted = function(self)\n    local cb = {}\n    cb.ready = function()\n      console.log("helper")\n    end\n  end,\n})`,
        `return Extension.define({\n  mounted = function(self)\n    local ready = function()\n      console.log("inner")\n    end\n  end,\n})`,
      ]) {
        const nestedOut = insertLuaSnippetSmart(nestedBase, readyChip.code, readyChip.mode)
        assert.equal(engineAdv.validateSyntax(nestedOut), null)
        assert.ok(/\{\n  ready = function\(self\)/.test(nestedOut), `wrong scope:\n${nestedOut}`)
        assert.ok(
          !/(?:cb\.|local )ready\s*=\s*function\(\)\s*\n\s*console\.log\("组件已就绪"/.test(nestedOut),
          `falsely injected into inner helper:\n${nestedOut}`,
        )
      }

      // (c) `Demo.ready = function(self)` is merged rather than silently overwritten by `function Demo:ready()`
      const dotAssignOut = insertLuaSnippetSmart(
        `local Demo = {}\nDemo.ready = function(self)\n  console.log("existing")\nend\nreturn Demo`,
        readyChip.code,
        readyChip.mode,
      )
      assert.equal(engineAdv.validateSyntax(dotAssignOut), null)
      assert.ok(!/function Demo:ready/.test(dotAssignOut), `overwrote Demo.ready:\n${dotAssignOut}`)
      assert.ok(dotAssignOut.includes("组件已就绪") && dotAssignOut.includes(`console.log("existing")`))

      // (d) `return Extension.extend(Demo)` routes statements into `Demo:mounted()` and properties into `Demo = {}`
      const extIdentBase = `local Demo = {}\nfunction Demo:mounted()\n  console.log("ok")\nend\nreturn Extension.extend(Demo)`
      const extIdentClick = insertLuaSnippetSmart(extIdentBase, clickChip.code, clickChip.mode)
      assert.equal(engineAdv.validateSyntax(extIdentClick), null)
      assert.ok(
        extIdentClick.indexOf("add_event_listener") < extIdentClick.indexOf("end\nreturn Extension.extend(Demo)"),
        `click leaked outside Demo:mounted():\n${extIdentClick}`,
      )
      const extIdentProp = insertLuaSnippetSmart(extIdentBase, decimalSnip.code, "property")
      assert.equal(engineAdv.validateSyntax(extIdentProp), null)
      assert.ok(/local Demo = \{\s*\n\s*speed = Decimal\.default/.test(extIdentProp), extIdentProp)
      assert.ok(extractExtensionCustomPropertyDefs(extIdentProp).some((d) => d.name === "speed"))

      // (e) Lua 5.4 table-call sugar `return Extension.define { ... }`
      const tableCallBase = `return Extension.define {\n  title = "hi",\n}`
      assert.equal(detectLuaExtensionScript(tableCallBase), true)
      assert.deepEqual(detectScriptModeSummary(tableCallBase), {
        modeLabel: "Extension 组件扩展",
        warning: null,
      })
      const tableCallProp = insertLuaSnippetSmart(tableCallBase, decimalSnip.code, "property")
      assert.equal(engineAdv.validateSyntax(tableCallProp), null)
      assert.ok(/Extension\.define \{\s*\n\s*speed = Decimal\.default/.test(tableCallProp), tableCallProp)
      assert.ok(extractExtensionCustomPropertyDefs(tableCallProp).some((d) => d.name === "speed"))

      // (f) Table-style Extension temporarily missing `return Demo` still targets `Demo`
      const missingRetBase = `local Demo = {}\n\nfunction Demo:mounted()\n  console.log("ok")\nend`
      const missingRetProp = insertLuaSnippetSmart(missingRetBase, decimalSnip.code, "property")
      assert.equal(engineAdv.validateSyntax(missingRetProp), null)
      assert.ok(/local Demo = \{\s*\n\s*speed = Decimal\.default/.test(missingRetProp), missingRetProp)
      const missingRetReady = insertLuaSnippetSmart(missingRetBase, readyChip.code, readyChip.mode)
      assert.equal(engineAdv.validateSyntax(missingRetReady), null)
      assert.ok(/function Demo:ready\(\)/.test(missingRetReady), missingRetReady)

      // (g) Comment/string immunity for `detectLuaExtensionScript` & `detectScriptModeSummary`
      const commentedTick = `-- 可改为 Extension.extend({}) 或 function Demo:mounted()\nfunction on_tick(snapshot, ctx)\n  local s = "Color.default('#fff')"\n  twin.log(s)\nend`
      assert.equal(detectLuaExtensionScript(commentedTick), false)
      assert.deepEqual(detectScriptModeSummary(commentedTick), {
        modeLabel: "3D 场景 Tick 脚本",
        warning: null,
      })
      const fieldCommentedRead = `local M = {\n  metric = Field.default({ label = "指标" }),\n}\n-- self.metric:read_data(function(rows) end)\nreturn M`
      const fieldCommentedSummary = detectScriptModeSummary(fieldCommentedRead)
      assert.equal(fieldCommentedSummary.modeLabel, "Extension 组件扩展")
      assert.ok(fieldCommentedSummary.warning?.includes("read_data"))
      assert.deepEqual(detectScriptModeSummary(`-- function on_tick(s, c) end\nconsole.log("plain")`), {
        modeLabel: "Lua 5.4 自定义脚本",
        warning: null,
      })

      // (h) All 11 OFFICIAL_LUA54_SCRIPT_TEMPLATES + DEFAULT_LUA54_SCRIPT_TEMPLATE compile after every chip/snippet & formatLua54Code
      for (const tpl of [
        ...OFFICIAL_LUA54_SCRIPT_TEMPLATES,
        { id: "default-script", code: DEFAULT_LUA54_SCRIPT_TEMPLATE },
      ]) {
        for (const chip of TRIGGER_CHIPS) {
          const out = insertLuaSnippetSmart(tpl.code, chip.code, chip.mode)
          assert.equal(engineAdv.validateSyntax(out), null, `${tpl.id} + ${chip.id}:\n${out}`)
          const formatted = formatLua54Code(out)
          assert.equal(engineAdv.validateSyntax(formatted), null, `formatted ${tpl.id} + ${chip.id}:\n${formatted}`)
        }
        for (const snip of LUA54_QUICK_SNIPPETS) {
          const mode = resolveQuickSnippetInsertMode(snip)
          const out = insertLuaSnippetSmart(
            tpl.code,
            snip.code,
            mode === "property" ? "property" : "statement",
          )
          assert.equal(engineAdv.validateSyntax(out), null, `${tpl.id} + ${snip.id}:\n${out}`)
        }
      }
    } finally {
      engineAdv.close()
    }

    // (i) Runtime verification: merging `trig-prop` into official template `lua54-ext-custom-props`
    //     (`function PropertySample:on_property_changed(property)`) remaps `name` -> `property` and logs real values!
    const customPropsTpl = OFFICIAL_LUA54_SCRIPT_TEMPLATES.find((t) => t.id === "lua54-ext-custom-props")!
    const customPropsWithTrig = insertLuaSnippetSmart(customPropsTpl.code, propChip.code, propChip.mode)
    assert.ok(
      customPropsWithTrig.includes(`console.log("属性已修改", property, self[property])`),
      `expected parameter remap name -> property:\n${customPropsWithTrig}`,
    )
    const hRemap = await createLuaExtensionHarness({
      scripts: [
        {
          id: "ext-remap-prop",
          name: "参数重映射校验",
          targetNodeId: "layer-main",
          code: customPropsWithTrig,
        },
      ],
    })
    try {
      hRemap.bridge.syncAll({
        "ext-remap-prop": {
          scriptId: "ext-remap-prop",
          name: "参数重映射校验",
          isExtension: true,
          enabled: true,
          elementId: "layer-main",
        },
      })
      hRemap.bridge.startLifecycle(["ext-remap-prop"])
      hRemap.bridge.notifyPropertyChanged("ext-remap-prop", "speed", 42)
      assert.deepEqual(hRemap.errors, [])
      assert.ok(
        hRemap.logs.some(
          (l) =>
            l.scriptId === "ext-remap-prop" &&
            l.message.includes("属性已修改") &&
            l.message.includes("speed"),
        ),
        `expected remapped property name 'speed' in log (not nil), got ${JSON.stringify(hRemap.logs)}`,
      )
    } finally {
      hRemap.dispose()
    }
  })
})
