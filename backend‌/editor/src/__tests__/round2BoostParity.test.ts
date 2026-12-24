import assert from "node:assert/strict"
import { describe, test } from "node:test"
import React from "react"
import { renderToStaticMarkup } from "react-dom/server"
import * as flatbuffers from "flatbuffers"

import {
  canDropBoardLayer,
  reparentAndReorderBoardLayer,
  ungroupBoardPanels,
  wrapLayersInBoardPanel,
} from "@/lib/boardGroupPanels"
import { extractStyleWidgetConfig } from "@/lib/layerStyleCopy"
import { applyKitRuntimeToLayers } from "@/kits/runtime"
import {
  applyFormulaAutocompleteSelection,
  collectFormulaVariableGroups,
  detectActiveFormulaToken,
  filterFormulaVariableGroups,
} from "@/lib/formulaAutocomplete"
import {
  buildSelectionHighlightColorPatch,
  resolveLayerSelectionHighlightColor,
  SelectionTransferStyleSection,
} from "@/components/inspector/SelectionTransferStyleSection"
import { resolveLayerChartState } from "@/lib/dataEngine"
import { DEFAULT_BOARD_SETTINGS, DEFAULT_SELECTION_HIGHLIGHT_COLOR, type EditableLayer } from "@/lib/editorTypes"
import {
  buildSelectionTransferLayerPatch,
  buildSelectionWithdrawLayerPatch,
  propagateSelectionTransfer,
  resolveSelectionActiveIndexForLayer,
} from "@/lib/linkageSelectionRuntime"
import { serializeCanvasDocument, TwinCanvasHost } from "@/lib/twinRenderer"
import { encodeKitSnapshot } from "@/kits/wire"
import { CanvasDocumentSnapshot } from "@/lib/generated/canvas-document/canvas-document-snapshot"
import { KitSnapshot } from "@/kits/protocol/kit"
import {
  collectLua54ExtensionScriptsFromScenes,
  collectLuaNodeSnapshotsFromScenes,
  type LuaScriptWorkerLike,
  type LuaWorkerOutboundMessage,
} from "@/lib/luaScriptHost"
import { LuaScriptSandboxEngine } from "@/lib/luaScriptSandbox"
import {
  dispatchPreviewCustomEventRules,
  resolvePreviewOverlaySourceScene,
} from "@/components/ProjectPreview"
import { mountPublishedProject } from "@/charts/publishedBoard"

function makeLayer(id: string, extra: Partial<EditableLayer> = {}): EditableLayer {
  return {
    id,
    name: id,
    center: [0, 0, 0],
    size: [2, 1, 1],
    color: [0.2, 0.6, 1],
    ...extra,
  }
}

describe("Round 2 Boost parity & optimization regressions", () => {
  test("Item 1: reparentAndReorderBoardLayer supports drag-in, drag-out, sibling reorder, nested subtrees, and cycle/lock guards", () => {
    const a = makeLayer("a", { name: "图层A" })
    const b = makeLayer("b", { name: "图层B" })
    const c = makeLayer("c", { name: "图层C" })
    const wrapped = wrapLayersInBoardPanel([a, b, c], ["a"], "panel-1")
    assert.ok(wrapped, "wrapLayersInBoardPanel should create panel-1")

    // 1. Drag top-level layer "b" INSIDE "panel-1": sets parentId and places above panel-1.
    const draggedIn = reparentAndReorderBoardLayer(wrapped.layers, "b", "panel-1", "inside")
    const bIn = draggedIn.find((l) => l.id === "b")
    assert.equal(bIn?.parentId, "panel-1")
    assert.ok(
      draggedIn.findIndex((l) => l.id === "b") > draggedIn.findIndex((l) => l.id === "panel-1"),
      "child dragged inside panel must render above panel background",
    )

    // 2. Drag child "b" OUT to root board header (targetId = null): clears parentId and places at top.
    const draggedToRoot = reparentAndReorderBoardLayer(draggedIn, "b", null, "before")
    assert.equal(draggedToRoot.find((l) => l.id === "b")?.parentId, undefined)
    assert.equal(draggedToRoot[draggedToRoot.length - 1]?.id, "b")

    // 3. Drag child "a" OUT by dropping "after" top-level sibling "c": clears parentId and positions below "c".
    const draggedOutAfterC = reparentAndReorderBoardLayer(draggedIn, "a", "c", "after")
    assert.equal(draggedOutAfterC.find((l) => l.id === "a")?.parentId, undefined)
    assert.ok(
      draggedOutAfterC.findIndex((l) => l.id === "a") <
        draggedOutAfterC.findIndex((l) => l.id === "c"),
    )

    // 4. Reorder inside panel: drag "a" before "b" keeps parentId = "panel-1" and puts "a" above "b" & "panel-1".
    const reorderedInside = reparentAndReorderBoardLayer(draggedIn, "a", "b", "before")
    assert.equal(reorderedInside.find((l) => l.id === "a")?.parentId, "panel-1")
    assert.ok(
      reorderedInside.findIndex((l) => l.id === "a") >
        reorderedInside.findIndex((l) => l.id === "b"),
    )
    assert.ok(
      reorderedInside.findIndex((l) => l.id === "b") >
        reorderedInside.findIndex((l) => l.id === "panel-1"),
    )

    // 5. Cycle guard: nested panel cannot be dragged into its own descendant panel.
    const nested = wrapLayersInBoardPanel(draggedIn, ["a"], "panel-2")
    assert.ok(nested)
    assert.equal(canDropBoardLayer(nested.layers, "panel-1", "panel-2", "inside"), false)
    assert.equal(
      reparentAndReorderBoardLayer(nested.layers, "panel-1", "panel-2", "inside"),
      nested.layers,
    )

    // 6. Lock guard: locked panel rejects drops inside, locked child rejects being dragged out.
    const lockedPanelLayers = draggedIn.map((l) => (l.id === "panel-1" ? { ...l, locked: true } : l))
    assert.equal(canDropBoardLayer(lockedPanelLayers, "c", "panel-1", "inside"), false)
    assert.equal(canDropBoardLayer(lockedPanelLayers, "a", null, "before"), false)

    // 7. Reparenting/ungrouping clears stale `kit.parentUid`, and non-panel kit containers reject foreign drops.
    const kitContainer = makeLayer("kit-box", {
      category: "suite",
      kit: {
        templateId: "tab-panel",
        widgetType: "widget.group.panel-tab",
        sourceUid: "u-box",
        source: { uid: "u-box", type: "widget.group.panel-tab", options: {} },
      },
    })
    const kitChild = makeLayer("kit-child", {
      category: "suite",
      kit: {
        templateId: "text-item",
        widgetType: "widget.basic.text",
        sourceUid: "u-child",
        parentUid: "u-box",
        source: { uid: "u-child", type: "widget.basic.text", options: {} },
      },
    })
    const withKit = [...draggedIn, kitContainer, kitChild]
    assert.equal(
      canDropBoardLayer(withKit, "c", "kit-child", "before"),
      false,
      "foreign layers must not attach to non-panel kit containers",
    )
    const movedIntoPanel = reparentAndReorderBoardLayer(withKit, "kit-child", "panel-1", "inside")
    assert.equal(movedIntoPanel.find((l) => l.id === "kit-child")?.parentId, "panel-1")
    assert.equal(
      movedIntoPanel.find((l) => l.id === "kit-child")?.kit?.parentUid,
      undefined,
      "dragging a kit child into a group panel must clear stale kit.parentUid",
    )
    const ungrouped = ungroupBoardPanels(movedIntoPanel, ["panel-1"])
    assert.ok(ungrouped)
    assert.equal(ungrouped.layers.find((l) => l.id === "kit-child")?.kit?.parentUid, undefined)
  })

  test("Item 2: formulaAutocomplete categorizes Payload fields & project params, detects {: tokens, filters, and inserts cleanly", () => {
    const tableLayer = makeLayer("tbl-1", {
      category: "text",
      presetId: "text-table",
      widgetConfig: {
        textColumns: ["设备名", "温度", "status"],
      },
    })
    const groups = collectFormulaVariableGroups({
      layer: tableLayer,
      projectParams: [
        { key: "count", value: "0", type: "number" },
        { key: "selectedRegion", value: "华东", type: "string" },
        { key: "count", value: "duplicate", type: "number" },
      ],
    })

    assert.equal(groups.length, 2)
    assert.equal(groups[0]?.id, "payload")
    assert.equal(groups[1]?.id, "param")
    assert.ok(groups[0]?.items.some((i) => i.token === "{:payload.rowNumber}"))
    assert.ok(groups[0]?.items.some((i) => i.token === "{:payload.row.设备名}"))
    assert.ok(groups[0]?.items.some((i) => i.token === "{:payload.row.status}"))
    assert.equal(groups[1]?.items.length, 2, "duplicate project params must be deduplicated")
    assert.ok(groups[1]?.items.some((i) => i.token === "{:count}"))

    // Token detection
    assert.deepEqual(detectActiveFormulaToken("selected={:pay", 14), {
      start: 9,
      end: 14,
      query: "pay",
    })
    assert.deepEqual(detectActiveFormulaToken("count={:cou} + 1", 11), {
      start: 6,
      end: 12,
      query: "cou",
    })
    assert.equal(detectActiveFormulaToken("count={:count} + 1", 18), null)
    assert.equal(
      detectActiveFormulaToken("count={:count + 1", 17),
      null,
      "unquoted operator/whitespace must dismiss open {: autocomplete token",
    )
    assert.deepEqual(
      detectActiveFormulaToken('{:payload.row["a b"', 19),
      { start: 0, end: 19, query: 'payload.row["a b"' },
      "quoted spaces inside bracket property access remain active",
    )

    // Filtering
    const filteredParam = filterFormulaVariableGroups(groups, "count")
    assert.equal(filteredParam.length, 1)
    assert.equal(filteredParam[0]?.id, "param")
    assert.equal(filteredParam[0]?.items[0]?.token, "{:count}")

    // Insertion replaces active span without doubling `}`
    const replaced = applyFormulaAutocompleteSelection("count={:cou} + 1", 11, "{:count}")
    assert.equal(replaced.nextValue, "count={:count} + 1")
    assert.equal(replaced.nextCaret, 14)

    // Manual insertion at caret when no active `{:` exists
    const manual = applyFormulaAutocompleteSelection("selected=", 9, "{:payload.row.设备名}")
    assert.equal(manual.nextValue, "selected={:payload.row.设备名}")
    assert.equal(manual.nextCaret, "selected={:payload.row.设备名}".length)
  })

  test("Item 3: customizable selection highlight color flows through Style UI, chart dataEngine, DTCD table wire, and Kit wire", () => {
    const chartLayer = makeLayer("chart-dst", {
      category: "chart",
      chart: {
        kind: "bar",
        data: {
          rows: [
            { name: "北京", value: 120 },
            { name: "上海", value: 180 },
          ],
          selectionPass: { enabled: true, selectionIn: true, mode: "all" },
        },
      } as EditableLayer["chart"],
      widgetConfig: {
        activeSelectionTransfer: { name: "上海" },
      },
    })

    // 1. Default highlight color is `#38bdf8`
    assert.equal(resolveLayerSelectionHighlightColor(chartLayer), DEFAULT_SELECTION_HIGHLIGHT_COLOR)
    const defaultResolved = resolveLayerChartState(chartLayer, { dataSources: [] })
    const defaultConds = (defaultResolved.chartState?.data as Record<string, unknown>)?.chart as {
      colorConditions?: Array<{ color: string; matchedRows: number[] }>
    }
    assert.equal(defaultConds?.colorConditions?.[0]?.color, "#38bdf8ff")
    assert.deepEqual(defaultConds?.colorConditions?.[0]?.matchedRows, [1])
    const defaultData = defaultResolved.chartState?.data as Record<string, unknown> | undefined
    const defaultRows = Array.isArray(defaultData?.rows) ? defaultData.rows : []
    assert.equal(defaultRows.length, 2, "selection transfer must never drop rows")

    // 2. Customized highlight color updates both widgetConfig & chart.data.selectionPass and flows to chart colorConditions
    const patch = buildSelectionHighlightColorPatch(chartLayer, "#f43f5e")
    const customChart: EditableLayer = {
      ...chartLayer,
      ...patch,
    }
    assert.equal(resolveLayerSelectionHighlightColor(customChart), "#f43f5e")
    const customResolved = resolveLayerChartState(customChart, { dataSources: [] })
    const customConds = (customResolved.chartState?.data as Record<string, unknown>)?.chart as {
      colorConditions?: Array<{ color: string; matchedRows: number[] }>
    }
    assert.equal(customConds?.colorConditions?.[0]?.color, "#f43f5eff")

    // 3. Style panel SSR markup renders section & preview swatch
    const html = renderToStaticMarkup(
      React.createElement(SelectionTransferStyleSection, {
        layer: customChart,
        onUpdateLayer: () => {},
      }),
    )
    assert.ok(html.includes("选中传递高亮"))
    assert.ok(html.includes("#f43f5e"))

    // 4. DTCD FlatBuffers WidgetConfig round-trips `selectionHighlightColor` for native Rust tables
    const tableLayer = makeLayer("tbl-dst", {
      category: "text",
      presetId: "text-table",
      widgetConfig: {
        textColumns: ["城市", "值"],
        textRows: [["北京", "10"], ["上海", "20"]],
        selectionIn: true,
        selectionHighlightColor: "#f43f5e",
        activeSelectionTransfer: { 城市: "上海" },
      },
    })
    const wire = serializeCanvasDocument({
      mode: "preview",
      activeRole: "board",
      activeBoard: {
        id: "b1",
        name: "主看板",
        settings: DEFAULT_BOARD_SETTINGS,
        scene: { view: "board", background: "#0b1120", cuboids: [tableLayer], settings: DEFAULT_BOARD_SETTINGS },
      },
      selectedIds: [],
      showGrid: false,
      showRulers: false,
      zoom: "fit",
      panOffset: [0, 0],
    })
    const bb = new flatbuffers.ByteBuffer(wire.snapshot)
    const snap = CanvasDocumentSnapshot.getRootAsCanvasDocumentSnapshot(bb)
    const wireLayer = snap.activeBoard()?.layers(0)
    const wireCfg = wireLayer?.widgetConfig()
    assert.equal(wireCfg?.tableActiveRow(), 1)
    const wireColor = wireCfg?.selectionHighlightColor()
    assert.ok(wireColor, "DTCD WidgetConfig must carry selectionHighlightColor")
    assert.equal(wireColor.r(), 0xf4)
    assert.equal(wireColor.g(), 0x3f)
    assert.equal(wireColor.b(), 0x5e)

    // 5. Kit snapshot encodes custom selectionHighlightColor onto activeStyle when receiving selection transfer
    const kitLayer = makeLayer("btn-dst", {
      category: "suite",
      widgetConfig: {
        selectionIn: true,
        selectionHighlightColor: "#10b981",
        activeSelectionTransfer: { name: "上海" },
      },
      kit: {
        templateId: "buttons-v2",
        widgetType: "widget.group.buttons-v2",
        activeItemIndex: 1,
        source: {
          type: "widget.group.buttons-v2",
          uid: "u-kit",
          options: {
            "selection-in": true,
            "buttons-data": [
              { name: "北京", value: "bj" },
              { name: "上海", value: "sh" },
            ],
          },
        },
      },
    })
    const kitEncoded = encodeKitSnapshot(kitLayer)
    assert.ok(kitEncoded, "encodeKitSnapshot must return snapshot for buttons-v2")
    const kitSnap = KitSnapshot.getRootAsKitSnapshot(new flatbuffers.ByteBuffer(kitEncoded.snapshot))
    assert.equal(kitSnap.activeStyle()?.fill()?.bgColor(), 0x10b981ff)

    // 6. Kit Table receiving selection transfer with unset selectionHighlightColor gets clear default #38bdf8 & showSelected
    const kitTableLayer = makeLayer("tbl-kit-dst", {
      category: "suite",
      widgetConfig: {
        selectionIn: true,
        activeSelectionTransfer: { name: "上海" },
      },
      kit: {
        templateId: "table-v2",
        widgetType: "widget.basic.table-v2",
        activeItemIndex: 1,
        source: {
          type: "widget.basic.table-v2",
          uid: "u-tbl-kit",
          options: { "selection-in": true },
          privateData: {
            rows: [
              { name: "北京", value: 10 },
              { name: "上海", value: 20 },
            ],
          },
        },
      },
    })
    const kitTableEncoded = encodeKitSnapshot(kitTableLayer)
    assert.ok(kitTableEncoded)
    const kitTableSnap = KitSnapshot.getRootAsKitSnapshot(
      new flatbuffers.ByteBuffer(kitTableEncoded.snapshot),
    )
    assert.equal(kitTableSnap.showSelected(), true)
    assert.equal(kitTableSnap.activeIndex(), 1, "KitKind.Table must encode activeItemIndex onto activeIndex")
    assert.equal(kitTableSnap.activeStyle()?.fill()?.bgColor(), 0x38bdf8ff)

    // 7. Style copy (`DEF-BOARD-01`) preserves custom `selectionHighlightColor`
    const copiedStyle = extractStyleWidgetConfig({
      selectionHighlightColor: "#f43f5e",
      title: "secret-content",
    })
    assert.equal(copiedStyle?.selectionHighlightColor, "#f43f5e")
    assert.equal((copiedStyle as Record<string, unknown> | undefined)?.title, undefined)
  })

  test("Item 5: design-time applySelection / withdrawSelection matches activeKeyByLayerId labels & keys for buttons-v2", () => {
    const srcChart = makeLayer("chart-src", {
      category: "chart",
      chart: {
        kind: "bar",
        data: { selectionPass: { enabled: true, selectionOut: true, mode: "all" } },
      } as EditableLayer["chart"],
    })
    const btnKit = makeLayer("btn-v2", {
      category: "suite",
      control: {
        kind: "menuHorizontal",
        items: [{ label: "北京" }, { label: "上海" }, { label: "深圳" }],
        active: 0,
        value: "北京",
      } as EditableLayer["control"],
      kit: {
        templateId: "buttons-v2",
        widgetType: "widget.group.buttons-v2",
        activeItemIndex: 0,
        source: {
          type: "widget.group.buttons-v2",
          uid: "u-btn-v2",
          options: {
            "selection-in": true,
            "last-button-list": [
              { key: "bj", label: "北京" },
              { key: "sh", label: "上海" },
              { key: "sz", label: "深圳" },
            ],
          },
        },
      },
    })

    // Label match ("上海" -> index 1)
    const propByLabel = propagateSelectionTransfer({
      sourceLayer: srcChart,
      selection: { city: "上海" },
      allLayers: [srcChart, btnKit],
      forceAllowOutgoing: true,
    })
    assert.equal(propByLabel.activeKeyByLayerId.get("btn-v2"), "上海")
    const patchByLabel = buildSelectionTransferLayerPatch(btnKit, {
      transfer: propByLabel.selectionTransferByLayerId.get("btn-v2"),
      tabIdx: propByLabel.tabIndexByLayerId.get("btn-v2"),
      rowIdx: propByLabel.activeRowIndexByLayerId.get("btn-v2"),
      keyVal: propByLabel.activeKeyByLayerId.get("btn-v2"),
      mapFocus: propByLabel.mapFocusQueryByLayerId.get("btn-v2"),
    })
    assert.equal(patchByLabel.kit?.activeItemIndex, 1)
    assert.equal(patchByLabel.control?.active, 1)
    assert.equal(patchByLabel.control?.value, "上海")
    assert.equal(patchByLabel.widgetConfig?.activeOption, 1)

    // Key match via `last-button-list` ("sz" -> index 2)
    assert.equal(resolveSelectionActiveIndexForLayer(btnKit, "sz", undefined), 2)

    // Fallback to rowIdx when key doesn't match any label/key
    assert.equal(resolveSelectionActiveIndexForLayer(btnKit, "unknown-key", 2), 2)

    // Withdraw clears activeOption & kit.activeItemIndex & activeSelectionTransfer
    const withdrawn = propagateSelectionTransfer({
      sourceLayer: srcChart,
      selection: null,
      allLayers: [srcChart, btnKit],
      forceAllowOutgoing: true,
    })
    const withdrawPatch = buildSelectionWithdrawLayerPatch(btnKit, {
      tabCleared: withdrawn.tabIndexByLayerId.get("btn-v2") === null,
      rowCleared: withdrawn.activeRowIndexByLayerId.get("btn-v2") === null,
      keyCleared: withdrawn.activeKeyByLayerId.get("btn-v2") === null,
    })
    assert.equal(withdrawPatch.widgetConfig?.activeSelectionTransfer, undefined)
    assert.equal(withdrawPatch.widgetConfig?.activeOption, undefined)
    assert.equal(withdrawPatch.kit?.activeItemIndex, undefined)
    assert.equal(withdrawPatch.control?.active, -1)
    assert.equal(withdrawPatch.control?.value, "")

    // applyKitRuntimeToLayers handles empty control.items safely without throwing TypeError
    const emptyItemsBtnKit: EditableLayer = {
      ...btnKit,
      control: {
        kind: "menuHorizontal",
        items: [],
        active: 0,
        value: "",
      } as unknown as EditableLayer["control"],
    }
    const overridden = applyKitRuntimeToLayers([emptyItemsBtnKit], {
      activeKeyByLayerId: { "btn-v2": "sz" },
    })
    assert.equal(overridden[0]?.kit?.activeItemIndex, 2)
    assert.equal(overridden[0]?.widgetConfig?.activeOption, 2)
  })

  test("5. Foreboard with unset background keeps transparent backgroundColor=null on DTCD wire for WebGPU backdrop blur", () => {
    const wire = serializeCanvasDocument({
      mode: "preview",
      activeRole: "board",
      activeBoard: {
        id: "b-3d",
        name: "3D场景",
        settings: DEFAULT_BOARD_SETTINGS,
        scene: { view: "scene", background: "#12263a", cuboids: [], settings: DEFAULT_BOARD_SETTINGS },
      },
      foreboard: {
        id: "b-fore",
        name: "前景看板",
        settings: { ...DEFAULT_BOARD_SETTINGS, backgroundEnabled: true, backgroundBlurPx: 20 },
        scene: {
          view: "board",
          cuboids: [],
          settings: { ...DEFAULT_BOARD_SETTINGS, backgroundEnabled: true, backgroundBlurPx: 20 },
        },
      },
      selectedIds: [],
      showGrid: false,
      showRulers: false,
      zoom: "fit",
    })
    const snap = CanvasDocumentSnapshot.getRootAsCanvasDocumentSnapshot(
      new flatbuffers.ByteBuffer(wire.snapshot),
    )
    const foreSettings = snap.foreboard()?.settings()
    assert.ok(foreSettings, "foreboard settings must be serialized")
    assert.equal(foreSettings.backgroundEnabled(), true)
    assert.equal(foreSettings.backgroundBlurPx(), 20)
    assert.equal(
      foreSettings.backgroundColor(),
      null,
      "foreboard with unset background must not fall back to opaque #1c222a",
    )
  })

  test("6. Foreboard & backboard direct Lua 5.4 scripts collect, deduplicate, and execute in Wasmoon Lua 5.4 (preview & published)", async () => {
    const mainScene = {
      view: "board" as const,
      cuboids: [
        makeLayer("main-tbl", {
          name: "主表",
          category: "text",
          presetId: "text-table",
          widgetConfig: {
            textColumns: ["城市", "值"],
            textRows: [
              ["北京", "10"],
              ["上海", "20"],
            ],
            selectionIn: true,
            selectionHighlightColor: "#f43f5e",
          },
        }),
      ],
      extensions: [
        {
          id: "ext-dup",
          name: "主板重名脚本",
          targetNodeId: "__board__",
          enabled: true,
          code: "local M = Extension.define({}); function M:ready() end; return M",
        },
      ],
    }
    const foreScene = {
      view: "board" as const,
      extensions: [
        {
          id: "ext-fore-board",
          name: "前景看板直挂脚本",
          targetNodeId: "__board__",
          enabled: true,
          code: [
            "local M = Extension.define({})",
            "function M:ready()",
            "  self.project:set_variable('foreBoardRan', 'yes')",
            "end",
            "return M",
          ].join("\n"),
        },
        {
          id: "ext-dup",
          name: "重复ID应去重",
          targetNodeId: "__board__",
          enabled: true,
          code: "local M = Extension.define({}); function M:ready() end; return M",
        },
      ],
      cuboids: [
        makeLayer("fore-btn", {
          name: "前景触发按钮",
          category: "text",
          presetId: "text-title",
          widgetConfig: {
            title: "触发",
            selectionOut: true,
            tBarScripts: [
              {
                id: "ext-fore-widget",
                name: "前景组件触发选中传递",
                enabled: true,
                code: [
                  "local M = Extension.define({})",
                  "function M:ready()",
                  "  local found = self.project:get_element_by_id('fore-btn')",
                  "  if found then self.project:set_variable('foreLookupOk', found.id or 'ok') end",
                  "  self.element:apply_selection({ ['城市'] = '上海' })",
                  "end",
                  "return M",
                ].join("\n"),
              },
            ],
          } as EditableLayer["widgetConfig"],
        }),
      ],
      nodes: [
        { id: "fore-node-1", name: "前景3D", kind: "primitive" as const, position: [1, 2, 3] as [number, number, number] },
      ],
    }
    const backScene = {
      view: "board" as const,
      extensions: [
        {
          id: "ext-back-board",
          name: "背景看板直挂脚本",
          targetNodeId: "__board__",
          enabled: true,
          code: [
            "local M = Extension.define({})",
            "function M:ready()",
            "  self.project:set_variable('backBoardRan', 'yes')",
            "end",
            "return M",
          ].join("\n"),
        },
      ],
      cuboids: [],
      nodes: [
        { id: "back-node-1", name: "背景3D", kind: "primitive" as const, position: [4, 5, 6] as [number, number, number] },
      ],
    }

    // 1. Multi-scene collection merges main + fore + back and deduplicates shared IDs
    const collected = collectLua54ExtensionScriptsFromScenes([mainScene, foreScene, backScene, null, undefined])
    assert.deepEqual(
      collected.sources.map((s) => s.id),
      ["ext-dup", "ext-fore-board", "ext-fore-widget", "ext-back-board"],
    )
    assert.equal(collected.scriptMeta["ext-fore-board"]?.elementId, "__board__")
    assert.equal(collected.scriptMeta["ext-fore-widget"]?.elementId, "fore-btn")
    assert.equal(collected.scriptMeta["ext-back-board"]?.elementId, "__board__")

    const nodeSnaps = collectLuaNodeSnapshotsFromScenes([mainScene, foreScene, backScene])
    assert.deepEqual(
      nodeSnaps.map((n) => n.nodeId),
      ["fore-node-1", "back-node-1"],
    )

    // 2. Preview overlay source resolution respects prop override, explicit null opt-out, and home fallback
    assert.equal(resolvePreviewOverlaySourceScene(foreScene, null, backScene), foreScene)
    assert.equal(resolvePreviewOverlaySourceScene(null, null, foreScene), null)
    assert.equal(resolvePreviewOverlaySourceScene(undefined, undefined, foreScene), foreScene)
    assert.equal(resolvePreviewOverlaySourceScene(undefined, backScene, foreScene), backScene)

    // 3. End-to-end published board runtime executes foreboard & backboard Lua 5.4 scripts in Wasmoon
    //    AND propagates cross-board selection transfer from a foreboard widget to a main-board table.
    const prevDoc = (globalThis as { document?: unknown }).document
    const prevWin = (globalThis as { window?: unknown }).window
    const winListeners = new Map<string, Set<(e: Event) => void>>()
    const stubEl = () => ({
      style: {},
      className: "",
      append() {},
      after() {},
      setAttribute() {},
      replaceChildren() {},
      addEventListener() {},
      removeEventListener() {},
      remove() {},
      getBoundingClientRect: () => ({ left: 0, top: 0, width: 1920, height: 1080 }),
      requestFullscreen: async () => {},
    })
    ;(globalThis as { document?: unknown }).document = {
      createElement: stubEl,
      documentElement: stubEl(),
      fullscreenElement: null,
      baseURI: new URL("../../node_modules/wasmoon/dist/index.html", import.meta.url).href,
    }
    ;(globalThis as { window?: unknown }).window = {
      addEventListener(type: string, cb: (e: Event) => void) {
        let set = winListeners.get(type)
        if (!set) {
          set = new Set()
          winListeners.set(type, set)
        }
        set.add(cb)
      },
      removeEventListener(type: string, cb: (e: Event) => void) {
        winListeners.get(type)?.delete(cb)
      },
      dispatchEvent(evt: Event) {
        const set = winListeners.get(evt.type)
        if (set) for (const cb of Array.from(set)) cb(evt)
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
    }
    const origInit = hostProto.init
    const snapshots: Uint8Array[] = []
    hostProto.init = async function (this: TwinCanvasHost, initialInput: unknown) {
      const mutable = this as unknown as {
        instance?: unknown
        backend?: string
        pendingInput?: unknown
        redraw?: (input: unknown) => void
        onStatus?: (s: { ready: boolean; backend?: string }) => void
      }
      mutable.instance = {
        update_document(s: Uint8Array) {
          snapshots.push(s.slice())
        },
        update_control() {},
        register_image() {},
        update_media_runtime() {},
        pointer_down() {},
        pointer_move() {},
        pointer_up() {},
        wheel() {},
        resize() {},
        dispose() {},
        free() {},
        set_chart_snapshot() {},
        set_kit_snapshot() {},
      }
      mutable.backend = "webgl2"
      mutable.pendingInput = initialInput
      mutable.redraw?.(initialInput)
      mutable.onStatus?.({ ready: true, backend: "webgl2" })
    }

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

    try {
      const player = await mountPublishedProject(
        stubEl() as unknown as HTMLCanvasElement,
        {
          id: "proj-overlay-lua",
          name: "前景背景Lua测试",
          boards: [
            {
              id: "b1",
              name: "主看板",
              scene: {
                view: "board",
                cuboids: mainScene.cuboids,
                // Main board has NO Lua scripts; scripts live ONLY on foreboard & backboard!
                foreboard: foreScene,
                backboard: backScene,
              },
            },
          ],
          dataSources: [],
        },
        null,
        { luaWorkerFactory: createLuaWorker },
      )
      try {
        const deadline = Date.now() + 8_000
        while (Date.now() < deadline) {
          const params = player.getParams()
          const foreRan = params.find((p) => p.key === "foreBoardRan")?.value === "yes"
          const backRan = params.find((p) => p.key === "backBoardRan")?.value === "yes"
          const latestSnap = snapshots[snapshots.length - 1]
          const mainTblActiveRow = latestSnap
            ? CanvasDocumentSnapshot.getRootAsCanvasDocumentSnapshot(new flatbuffers.ByteBuffer(latestSnap))
                .activeBoard()
                ?.layers(0)
                ?.widgetConfig()
                ?.tableActiveRow()
            : -1
          if (foreRan && backRan && mainTblActiveRow === 1) break
          await new Promise((r) => setTimeout(r, 20))
        }
        assert.equal(
          player.getParams().find((p) => p.key === "foreBoardRan")?.value,
          "yes",
          "foreboard direct Lua 5.4 Extension must execute ready() and write project variable",
        )
        assert.equal(
          player.getParams().find((p) => p.key === "foreLookupOk")?.value,
          "fore-btn",
          "Lua get_element_by_id must resolve widgets located on foreboard/backboard",
        )
        assert.equal(
          player.getParams().find((p) => p.key === "backBoardRan")?.value,
          "yes",
          "backboard direct Lua 5.4 Extension must execute ready() and write project variable",
        )
        const latestSnap = snapshots[snapshots.length - 1]
        assert.ok(latestSnap, "must have published DTCD snapshot")
        const mainTblCfg = CanvasDocumentSnapshot.getRootAsCanvasDocumentSnapshot(
          new flatbuffers.ByteBuffer(latestSnap),
        )
          .activeBoard()
          ?.layers(0)
          ?.widgetConfig()
        assert.equal(
          mainTblCfg?.tableActiveRow(),
          1,
          "foreboard widget Lua set_selected must propagate selection transfer across boards to main-board table row 1 (上海)",
        )
      } finally {
        player.dispose()
      }
    } finally {
      hostProto.init = origInit
      ;(globalThis as { document?: unknown }).document = prevDoc
      ;(globalThis as { window?: unknown }).window = prevWin
    }
  })

  test("7. Foreboard Lua custom-event routing, foreboard set_option/clone_element, and board switch to foreboard:null teardown", async () => {
    // Part A: Preview `dispatchPreviewCustomEventRules` executes rules on foreboard/backboard via `extraScenes`
    const updatedLayers: Array<{ id: string; hidden?: boolean }> = []
    const mainEmptyScene = { view: "board" as const, cuboids: [] }
    const foreCustomScene = {
      view: "board" as const,
      cuboids: [
        makeLayer("fore-card", {
          name: "前景卡片",
          hidden: false,
          interactions: [
            {
              id: "r-fore-ev",
              enabled: true,
              trigger: "custom-event" as const,
              eventName: "hideForeCard",
              action: "hide-layer" as const,
              target: "fore-card",
              delayMs: 0,
            },
          ],
        }),
      ],
    }
    const dispatchRes = dispatchPreviewCustomEventRules(
      { eventName: "hideForeCard", layerId: "__board__" },
      {
        boardScene: mainEmptyScene,
        extraScenes: [foreCustomScene, null],
        orderedBoardIds: ["b1"],
        host: null,
        getLayerEntry: (id) =>
          id === "fore-card"
            ? { boardId: "foreboard", layer: foreCustomScene.cuboids[0]! }
            : undefined,
        updateLayer: (id, patch) => {
          updatedLayers.push({ id, ...(patch.hidden !== undefined ? { hidden: patch.hidden } : {}) })
        },
        updateKitPopup: () => {},
        updateKitTab: () => {},
        setCarouselPlaying: () => {},
        isCarouselPlaying: () => false,
        navigateBoard: () => {},
      },
    )
    assert.equal(dispatchRes.matchedCount, 1, "custom-event rule on foreboard must match in ProjectPreview")
    assert.deepEqual(updatedLayers, [{ id: "fore-card", hidden: true }])

    // Part B: Published runtime — foreboard Lua script mutates foreboard widget option + emits custom event
    // targeting a foreboard interaction rule + clones a foreboard element, then switches to Board 2 with
    // `foreboard: null` opt-out and verifies clean destroy & zero post-switch leaks.
    const prevDoc = (globalThis as { document?: unknown }).document
    const prevWin = (globalThis as { window?: unknown }).window
    const winListeners = new Map<string, Set<(e: Event) => void>>()
    const stubEl = () => ({
      style: {},
      className: "",
      append() {},
      after() {},
      setAttribute() {},
      replaceChildren() {},
      addEventListener() {},
      removeEventListener() {},
      remove() {},
      getBoundingClientRect: () => ({ left: 0, top: 0, width: 1920, height: 1080 }),
      requestFullscreen: async () => {},
    })
    ;(globalThis as { document?: unknown }).document = {
      createElement: stubEl,
      documentElement: stubEl(),
      fullscreenElement: null,
      baseURI: new URL("../../node_modules/wasmoon/dist/index.html", import.meta.url).href,
    }
    ;(globalThis as { window?: unknown }).window = {
      addEventListener(type: string, cb: (e: Event) => void) {
        let set = winListeners.get(type)
        if (!set) {
          set = new Set()
          winListeners.set(type, set)
        }
        set.add(cb)
      },
      removeEventListener(type: string, cb: (e: Event) => void) {
        winListeners.get(type)?.delete(cb)
      },
      dispatchEvent(evt: Event) {
        const set = winListeners.get(evt.type)
        if (set) for (const cb of Array.from(set)) cb(evt)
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
    }
    const origInit = hostProto.init
    const snapshots: Uint8Array[] = []
    hostProto.init = async function (this: TwinCanvasHost, initialInput: unknown) {
      const mutable = this as unknown as {
        instance?: unknown
        backend?: string
        pendingInput?: unknown
        redraw?: (input: unknown) => void
        onStatus?: (s: { ready: boolean; backend?: string }) => void
      }
      mutable.instance = {
        update_document(s: Uint8Array) {
          snapshots.push(s.slice())
        },
        update_control() {},
        register_image() {},
        update_media_runtime() {},
        pointer_down() {},
        pointer_move() {},
        pointer_up() {},
        wheel() {},
        resize() {},
        dispose() {},
        free() {},
        set_chart_snapshot() {},
        set_kit_snapshot() {},
      }
      mutable.backend = "webgl2"
      mutable.pendingInput = initialInput
      mutable.redraw?.(initialInput)
      mutable.onStatus?.({ ready: true, backend: "webgl2" })
    }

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

    const foreSceneB1 = {
      view: "board" as const,
      extensions: [
        {
          id: "ext-fore-lifecycle",
          name: "前景完整生命周期脚本",
          targetNodeId: "__board__",
          enabled: true,
          code: [
            "local M = Extension.define({})",
            "local tickCount = 0",
            "function M:ready()",
            "  local titleEl = self.project:get_element_by_id('fore-title')",
            "  if titleEl then",
            "    titleEl:set_option('title', '前景Lua改写成功')",
            "    titleEl:clone('前景克隆副本')",
            "  end",
            "  self.element:emit('foreRulePing', { ok = true })",
            "  self.element:add_event_listener('postSwitchPing', function()",
            "    self.project:set_variable('leakedAfterSwitch', 'BAD')",
            "  end)",
            "end",
            "function M:update()",
            "  tickCount = tickCount + 1",
            "  self.project:set_variable('foreTicks', tostring(tickCount))",
            "end",
            "function M:destroy()",
            "  self.project:set_variable('foreDestroyed', 'yes')",
            "end",
            "return M",
          ].join("\n"),
        },
      ],
      cuboids: [
        makeLayer("fore-title", {
          name: "前景标题",
          category: "text",
          presetId: "text-title",
          widgetConfig: { title: "原始标题" },
        }),
        makeLayer("fore-rule-target", {
          name: "前景自定义事件目标",
          hidden: false,
          interactions: [
            {
              id: "fore-custom-hide",
              enabled: true,
              trigger: "custom-event",
              eventName: "foreRulePing",
              action: "hide-layer",
              target: "fore-rule-target",
              delayMs: 0,
            },
          ],
        }),
      ],
    }

    try {
      const player = await mountPublishedProject(
        stubEl() as unknown as HTMLCanvasElement,
        {
          id: "proj-fore-switch-teardown",
          name: "前景切板卸载测试",
          boards: [
            {
              id: "b1",
              name: "看板1",
              scene: { view: "board", cuboids: [], foreboard: foreSceneB1 },
            },
            {
              id: "b2",
              name: "看板2（关闭前景）",
              scene: { view: "board", cuboids: [], foreboard: null },
            },
          ],
          dataSources: [],
        },
        null,
        { luaWorkerFactory: createLuaWorker },
      )
      try {
        const deadline = Date.now() + 8_000
        while (Date.now() < deadline) {
          const latest = snapshots[snapshots.length - 1]
          if (latest) {
            const snap = CanvasDocumentSnapshot.getRootAsCanvasDocumentSnapshot(
              new flatbuffers.ByteBuffer(latest),
            )
            const fore = snap.foreboard()
            const titleText = fore?.layers(0)?.widgetConfig()?.title()
            const ruleTargetHidden = fore?.layers(1)?.hidden()
            const foreLayerCount = fore?.layersLength() ?? 0
            if (
              titleText === "前景Lua改写成功" &&
              ruleTargetHidden === true &&
              foreLayerCount === 3
            ) {
              break
            }
          }
          await new Promise((r) => setTimeout(r, 20))
        }
        const snapBeforeSwitch = CanvasDocumentSnapshot.getRootAsCanvasDocumentSnapshot(
          new flatbuffers.ByteBuffer(snapshots[snapshots.length - 1]!),
        )
        const foreBefore = snapBeforeSwitch.foreboard()
        assert.ok(foreBefore, "Board 1 must have foreboard")
        assert.equal(
          foreBefore.layers(0)?.widgetConfig()?.title(),
          "前景Lua改写成功",
          "foreboard Lua set_option must update foreboard widget title",
        )
        assert.equal(
          foreBefore.layers(1)?.hidden(),
          true,
          "foreboard Lua emit must trigger custom-event rule located on foreboard",
        )
        assert.equal(
          foreBefore.layersLength(),
          3,
          "foreboard Lua clone_element must append cloned widget onto foreboard",
        )

        // Switch to Board 2 (`foreboard: null` opt-out, zero scripts)
        player.selectBoard("b2")
        const destroyDeadline = Date.now() + 5_000
        while (Date.now() < destroyDeadline) {
          if (player.getParams().find((p) => p.key === "foreDestroyed")?.value === "yes") break
          await new Promise((r) => setTimeout(r, 20))
        }
        assert.equal(
          player.getParams().find((p) => p.key === "foreDestroyed")?.value,
          "yes",
          "switching from Board 1 to Board 2 (foreboard: null) must call foreboard Lua destroy()",
        )
        const snapAfterSwitch = CanvasDocumentSnapshot.getRootAsCanvasDocumentSnapshot(
          new flatbuffers.ByteBuffer(snapshots[snapshots.length - 1]!),
        )
        assert.equal(
          snapAfterSwitch.foreboard(),
          null,
          "Board 2 with explicit foreboard: null must not inherit Board 1 foreboard",
        )

        // Verify post-switch ticks and stale listeners do NOT fire on Board 2
        const ticksAtSwitch = player.getParams().find((p) => p.key === "foreTicks")?.value ?? "0"
        ;(globalThis as { window: { dispatchEvent: (e: Event) => boolean } }).window.dispatchEvent(
          new CustomEvent("dt:dev-event", {
            detail: { eventName: "postSwitchPing", layerId: "__board__" },
          }),
        )
        await new Promise((r) => setTimeout(r, 450))
        assert.equal(
          player.getParams().find((p) => p.key === "foreTicks")?.value ?? "0",
          ticksAtSwitch,
          "foreboard Lua update() ticks must stop after switching to Board 2 with foreboard: null",
        )
        assert.equal(
          player.getParams().find((p) => p.key === "leakedAfterSwitch"),
          undefined,
          "foreboard Lua event listeners must not leak after switching to Board 2",
        )
      } finally {
        player.dispose()
      }
    } finally {
      hostProto.init = origInit
      ;(globalThis as { document?: unknown }).document = prevDoc
      ;(globalThis as { window?: unknown }).window = prevWin
    }
  })
})
