import assert from "node:assert/strict"
import { describe, test } from "node:test"
import { ByteBuffer } from "flatbuffers"
import {
  cssPaintPrimaryRgbaBytes,
  kitValueToCssColorOrGradient,
  parseCssPaint,
  sanitizeCssColorOrGradient,
} from "@/lib/cssPaint"
import {
  DEFAULT_BOARD_SETTINGS,
  computeAlignedCenters,
  computeDistributedCenters,
  type EditableLayer,
  type InteractionRule,
} from "@/lib/editorTypes"
import { applyFluidBoardLayout, layerToPixelRect } from "@/lib/boardResponsiveLayout"
import { moveLayersIntoBoardPanel } from "@/lib/boardGroupPanels"
import { computeSmartAlignmentGuides } from "@/lib/canvasGuides"
import {
  executeInteractionRulesWithOrder,
  serializeCanvasDocument,
} from "@/lib/twinRenderer"
import { decodeCanvasDocumentToBoard } from "@/lib/twinSceneWire"
import { serializeSceneData } from "@/components/SceneEditor"
import {
  compilePublishedProjectBytes,
  decodePublishedProject,
  type PublishedProjectCompileInput,
} from "@/lib/publishedProject"
import { kitGradient, kitWidgetToChartState } from "@/kits/chartAdapter"
import { encodeKitSnapshot } from "@/kits/wire"
import { KitSnapshot } from "@/kits/protocol/kit-snapshot"
import {
  extractLayerRowsForStateEval,
  isLayerGeometryStateSynced,
} from "@/lib/componentStates"
import { applyStateAwareLayerPatch, resolveStateLayer } from "@/lib/dataEngine"
import { evaluateOptionRoleOverrides } from "@/lib/optionRoleRuntime"
import { resolveSceneWithTwinDataBindings } from "@/lib/twinDataBinding"
import { parsePayloadToTables } from "@/lib/data/tableParser"
import { buildConditionContext } from "@/lib/data/operations"
import type { DataConditionDef, DataSourceDef } from "@/lib/api"

function makeDataSource(overrides: Partial<DataSourceDef> & Pick<DataSourceDef, "id" | "name" | "type">): DataSourceDef {
  return {
    endpoint: "",
    refreshSec: 0,
    sampleJson: "[]",
    updatedAt: "2026-01-01T00:00:00Z",
    ...overrides,
  }
}

describe("Phase 3 Board Defect & Optimization Regression Suite", () => {
  test("DEF-BOARD-22/23/24/25: cssPaint preserves all 9 gradient directions, #RRGGBBAA alpha, and rejects unsafe CSS", () => {
    const angles = [0, 45, 90, 135, 180, 225, 270, 315]
    for (const deg of angles) {
      const css = `linear-gradient(${deg}deg, #112233cc 0%, #44556699 100%)`
      const parsed = parseCssPaint(css)
      assert.ok(parsed && parsed.kind === "linear", `expected linear for ${deg}deg`)
      assert.equal(parsed.angleDeg, deg, `${deg}deg must not flip (e.g. 180deg -> 0deg bug)`)
      assert.equal(parsed.stops.length, 2)
      assert.equal(Math.round(parsed.stops[0]!.rgba.a * 255), 0xcc)
      assert.equal(Math.round(parsed.stops[1]!.rgba.a * 255), 0x99)
      const sanitized = sanitizeCssColorOrGradient(css)
      assert.ok(sanitized && sanitized.includes(`${deg}deg`), `sanitized ${sanitized} should keep ${deg}deg`)
    }

    const radial = parseCssPaint("radial-gradient(circle, #ff000080 0%, #0000ff40 100%)")
    assert.ok(radial && radial.kind === "radial")
    assert.equal(Math.round(radial.stops[0]!.rgba.a * 255), 0x80)
    assert.equal(Math.round(radial.stops[1]!.rgba.a * 255), 0x40)

    const kw = parseCssPaint("linear-gradient(to bottom right, #00ff00, #0000ff)")
    assert.ok(kw && kw.kind === "linear")
    assert.equal(kw.angleDeg, 135)

    assert.equal(sanitizeCssColorOrGradient("#38BDF880"), "#38bdf880")
    assert.equal(
      sanitizeCssColorOrGradient("linear-gradient(180deg, #112233aa 0%, #445566ff 100%)"),
      "linear-gradient(180deg, #112233AA 0%, #445566FF 100%)",
    )
    assert.equal(sanitizeCssColorOrGradient("url(javascript:alert(1))"), undefined)
    assert.equal(sanitizeCssColorOrGradient("expression(alert(1))"), undefined)
    assert.equal(sanitizeCssColorOrGradient(""), undefined)

    const kitCss = kitValueToCssColorOrGradient({
      isGradient: true,
      angle: 180,
      colors: [
        { color: "#112233", offset: 0 },
        { color: "#44556680", offset: 1 },
      ],
    })
    assert.ok(kitCss && kitCss.startsWith("linear-gradient(180deg,"))
    assert.deepEqual(cssPaintPrimaryRgbaBytes("rgba(16, 32, 48, 0.5)"), [16, 32, 48, 128])
  })

  test("DEF-BOARD-24: kitGradient & Kit FlatBuffers wire encode radial gradient sentinel (-9999)", () => {
    const spec = kitGradient("radial-gradient(circle, #112233ff 0%, #aabbcc80 100%)")
    assert.ok(spec)
    assert.equal(spec.radial, true)
    assert.equal(spec.colors.length, 2)

    const layer: EditableLayer = {
      id: "kit-radial",
      name: "渐变卡片",
      category: "suite",
      center: [0, 0, 0],
      size: [4, 0.05, 2],
      color: [0.1, 0.2, 0.3],
      kit: {
        templateId: "tpl-radial",
        widgetType: "widget.group.panel",
        source: {
          uid: "u1",
          type: "widget.group.panel",
          options: {
            "background-color": "radial-gradient(circle, #112233ff 0%, #aabbcc80 100%)",
          },
        },
      },
    }
    const encoded = encodeKitSnapshot(layer)
    assert.ok(encoded && encoded.snapshot.length > 0)
    const snap = KitSnapshot.getRootAsKitSnapshot(new ByteBuffer(encoded.snapshot))
    assert.equal(snap.fill()?.gradientAngleDeg(), -9999)
  })

  test("DEF-LAYOUT-04 / DEF-BOARD-24: board gradient, board 9-slice, and layer 9-slice survive JSON & DTCD FlatBuffers round-trip", () => {
    const grad = "linear-gradient(135deg, #0B1220FF 0%, #1E3A5FCC 100%)"
    const settings = {
      ...DEFAULT_BOARD_SETTINGS,
      backgroundNinePatchEnabled: true,
      backgroundNinePatch: [12, 16, 14, 18] as [number, number, number, number],
    }
    const layer: EditableLayer = {
      id: "panel-1",
      name: "面板",
      center: [0, 0, 0],
      size: [4, 0.05, 2],
      color: [0.2, 0.3, 0.4],
      borderColor: "#38bdf880",
      panelBackground: "#0f172acc",
      panelBackgroundNinePatch: true,
      panelBackgroundNinePatchInsets: [8, 10, 8, 10],
    }
    const serialized = serializeSceneData(
      { view: "board", background: grad, cuboids: [layer] },
      settings,
    )
    assert.equal(serialized.background, grad)
    assert.equal(serialized.cuboids?.[0]?.borderColor, "#38bdf880")
    assert.equal(serialized.cuboids?.[0]?.panelBackground, "#0f172acc")
    assert.equal(serialized.cuboids?.[0]?.panelBackgroundNinePatch, true)
    assert.deepEqual(serialized.cuboids?.[0]?.panelBackgroundNinePatchInsets, [8, 10, 8, 10])

    const wire = serializeCanvasDocument({
      mode: "preview",
      activeRole: "board",
      activeBoard: {
        id: "b1",
        name: "看板 1",
        scene: serialized,
        settings,
      },
    })
    const decoded = decodeCanvasDocumentToBoard(wire.snapshot)
    assert.ok(decoded)
    assert.equal(decoded.scene.background, grad)
    assert.equal(decoded.scene.settings?.backgroundNinePatchEnabled, true)
    assert.deepEqual(decoded.scene.settings?.backgroundNinePatch, [12, 16, 14, 18])

    const compileInput: PublishedProjectCompileInput = {
      id: "p1",
      name: "P1",
      kind: "project",
      folderId: null,
      tags: [],
      templateId: null,
      scene: serialized,
      createdAt: "2026-01-01T00:00:00Z",
      updatedAt: "2026-01-01T00:00:00Z",
      draftRevision: "1",
      publishedHash: null,
      publishedSlug: null,
      boards: [{ id: "b1", name: "看板 1", scene: serialized }],
    }
    const pubBytes = compilePublishedProjectBytes(compileInput)
    const pubDecoded = decodePublishedProject(
      pubBytes.buffer.slice(pubBytes.byteOffset, pubBytes.byteOffset + pubBytes.byteLength) as ArrayBuffer,
    )
    assert.equal(pubDecoded.boards?.[0]?.scene.background, grad)
  })

  test("DEF-LAYOUT-02 / DEF-BOARD-47: applyFluidBoardLayout recursively translates panel descendants & honors viewportSize", () => {
    const panel: EditableLayer = {
      id: "gp-1",
      name: "分组面板",
      presetId: "group-panel",
      center: [0, 0, 0],
      size: [4, 0.05, 2],
      color: [0.2, 0.2, 0.2],
    }
    const child: EditableLayer = {
      id: "child-1",
      name: "子文本",
      parentId: "gp-1",
      center: [0.5, 0, 0.25],
      size: [1.5, 0.05, 0.8],
      color: [1, 1, 1],
    }
    const secondPanel: EditableLayer = {
      id: "gp-2",
      name: "分组面板2",
      presetId: "group-panel",
      center: [0, 0, 0],
      size: [4, 0.05, 2],
      color: [0.2, 0.2, 0.2],
    }
    const settings = {
      ...DEFAULT_BOARD_SETTINGS,
      widthPx: 1920,
      heightPx: 1080,
      layoutMode: "fluid" as const,
      displayMode: "responsive" as const,
      fluidDirection: "vertical" as const,
      fluidGapMode: "fixed" as const,
      fluidGapPx: 16,
      fluidPadding: [20, 20, 20, 20] as [number, number, number, number],
    }
    const origPanelRect = layerToPixelRect(panel, 1920, 1080)
    const origChildRect = layerToPixelRect(child, 1920, 1080)
    const narrowResult = applyFluidBoardLayout([panel, child, secondPanel], settings, {
      widthPx: 700,
      heightPx: 900,
    })
    assert.deepEqual(
      narrowResult.map((l) => l.id),
      ["gp-1", "child-1", "gp-2"],
      "must preserve layer array order",
    )
    const movedPanelRect = layerToPixelRect(narrowResult[0]!, 700, 900)
    const movedChildRect = layerToPixelRect(narrowResult[1]!, 700, 900)
    const movedSecondRect = layerToPixelRect(narrowResult[2]!, 700, 900)
    assert.ok(
      Math.abs(movedChildRect.leftPx - movedPanelRect.leftPx - (origChildRect.leftPx - origPanelRect.leftPx)) < 1,
      "descendant must preserve pixel X offset relative to moved parent panel",
    )
    assert.ok(
      Math.abs(movedChildRect.topPx - movedPanelRect.topPx - (origChildRect.topPx - origPanelRect.topPx)) < 1,
      "descendant must preserve pixel Y offset relative to moved parent panel",
    )
    assert.ok(
      movedSecondRect.topPx >= movedPanelRect.topPx + movedPanelRect.heightPx + 15,
      "second top-level panel must flow below first panel with fluidGapPx",
    )
  })

  test("DEF-BOARD-02: computeAlignedCenters & computeDistributedCenters use rotated AABB half-extents", () => {
    const wideRotated: EditableLayer = {
      id: "r1",
      center: [0, 0, 0],
      size: [4, 0.05, 1],
      rotation: 90,
      color: [1, 1, 1],
    }
    const unrotated: EditableLayer = {
      id: "r2",
      center: [5, 0, 0],
      size: [2, 0.05, 2],
      rotation: 0,
      color: [1, 1, 1],
    }
    const alignedLeft = computeAlignedCenters([wideRotated, unrotated], "left", true, 16, 9)
    assert.equal(alignedLeft.get("r1")?.[0], 0)
    assert.equal(alignedLeft.get("r2")?.[0], 0.5)

    const third: EditableLayer = {
      id: "r3",
      center: [10, 0, 0],
      size: [2, 0.05, 2],
      rotation: 0,
      color: [1, 1, 1],
    }
    const dist = computeDistributedCenters([wideRotated, unrotated, third], "left")
    assert.equal(dist.get("r2")?.[0], 5.25)
  })

  test("DEF-BOARD-12/13: moveLayersIntoBoardPanel enforces inherited lock and places moved children above panel", () => {
    const lockedPanel: EditableLayer = {
      id: "gp-locked",
      presetId: "board-group-panel",
      locked: true,
      center: [0, 0, 0],
      size: [4, 0.05, 3],
      color: [0.1, 0.1, 0.1],
      kit: {
        templateId: "board-group-panel",
        widgetType: "widget.group.panel",
        source: { uid: "gp-locked", type: "widget.group.panel", options: {} },
      },
    }
    const inheritedLockedChild: EditableLayer = {
      id: "child-locked",
      parentId: "gp-locked",
      locked: false,
      center: [0, 0, 0],
      size: [1, 0.05, 1],
      color: [1, 1, 1],
    }
    const freeLayer: EditableLayer = {
      id: "free-1",
      center: [0, 0, 0],
      size: [1, 0.05, 1],
      color: [1, 1, 1],
    }
    const targetPanel: EditableLayer = {
      id: "gp-target",
      presetId: "board-group-panel",
      center: [2, 0, 0],
      size: [4, 0.05, 3],
      color: [0.2, 0.2, 0.2],
      kit: {
        templateId: "board-group-panel",
        widgetType: "widget.group.panel",
        source: { uid: "gp-target", type: "widget.group.panel", options: {} },
      },
    }
    const blocked = moveLayersIntoBoardPanel(
      [lockedPanel, inheritedLockedChild, freeLayer, targetPanel],
      ["child-locked"],
      "gp-target",
    )
    assert.equal(
      blocked.find((l) => l.id === "child-locked")?.parentId,
      "gp-locked",
      "ancestor-locked child must not move to target panel",
    )

    const moved = moveLayersIntoBoardPanel(
      [freeLayer, targetPanel],
      ["free-1"],
      "gp-target",
    )
    assert.equal(moved.find((l) => l.id === "free-1")?.parentId, "gp-target")
    const panelIdx = moved.findIndex((l) => l.id === "gp-target")
    const childIdx = moved.findIndex((l) => l.id === "free-1")
    assert.ok(childIdx > panelIdx, "moved child must render above target panel")
  })

  test("DEF-BOARD-03: computeSmartAlignmentGuides preserves off-canvas coordinates and snaps resize edges", () => {
    const offCanvas = computeSmartAlignmentGuides(
      [-9, 0, -5],
      [2, 0.05, 1],
      [],
      6,
      { mode: "move", boardSizePx: { widthPx: 1920, heightPx: 1080 } },
    )
    assert.ok(offCanvas.rectPx.x < 0, `off-canvas rectPx.x (${offCanvas.rectPx.x}) must not clamp to 0`)
    assert.ok(offCanvas.rectPx.y < 0, `off-canvas rectPx.y (${offCanvas.rectPx.y}) must not clamp to 0`)

    const resized = computeSmartAlignmentGuides(
      [0, 0, 0],
      [2, 0.05, 1],
      [{ center: [1.03, 0, 0], size: [2, 0.05, 1] }],
      8,
      { mode: "resize", activeEdges: ["right"], boardSizePx: { widthPx: 1920, heightPx: 1080 } },
    )
    assert.ok(resized.snappedSize, "resize mode must emit snappedSize")
  })

  test("DEF-BOARD-32: executeInteractionRulesWithOrder honors delayMs, sequential ordering, AbortSignal, and honorDelayMs=false", async () => {
    const syncLog: string[] = []
    const syncRet = executeInteractionRulesWithOrder(
      [
        { id: "a", enabled: true, trigger: "click", action: "noop", target: "__self__", delayMs: 0 },
        { id: "b", enabled: true, trigger: "click", action: "noop", target: "__self__", delayMs: 0 },
      ],
      (r) => {
        syncLog.push(r.id)
      },
    )
    assert.equal(syncRet, undefined)
    assert.deepEqual(syncLog, ["a", "b"])

    const delayedLog: string[] = []
    const t0 = Date.now()
    const rules: InteractionRule[] = [
      { id: "d1", enabled: true, trigger: "click", action: "noop", target: "__self__", delayMs: 25, order: "sequential" },
      { id: "d2", enabled: true, trigger: "click", action: "noop", target: "__self__", delayMs: 15, order: "sequential" },
    ]
    await executeInteractionRulesWithOrder(rules, (r) => {
      delayedLog.push(r.id)
    })
    assert.deepEqual(delayedLog, ["d1", "d2"])
    assert.ok(Date.now() - t0 >= 30, "sequential delays must accumulate")

    const ac = new AbortController()
    const cancelledLog: string[] = []
    const p = executeInteractionRulesWithOrder(
      [{ id: "c1", enabled: true, trigger: "click", action: "noop", target: "__self__", delayMs: 80 }],
      (r) => {
        cancelledLog.push(r.id)
      },
      { signal: ac.signal },
    )
    ac.abort()
    await p
    assert.deepEqual(cancelledLog, [])

    const noDelayLog: string[] = []
    const retNoDelay = executeInteractionRulesWithOrder(
      [{ id: "nd1", enabled: true, trigger: "click", action: "noop", target: "__self__", delayMs: 500 }],
      (r) => {
        noDelayLog.push(r.id)
      },
      { honorDelayMs: false },
    )
    assert.equal(retNoDelay, undefined)
    assert.deepEqual(noDelayLog, ["nd1"])
  })

  test("DEF-STATE-01 / DEF-BOARD-30: default geometry sync is true, state isolation preserves hidden/kit statesOptions/chart sort, and Kit reads __dt_public_table_id", () => {
    const baseLayer: EditableLayer = {
      id: "l-state",
      name: "图层",
      center: [0, 0, 0],
      size: [2, 0.05, 1],
      color: [1, 1, 1],
      hidden: false,
      borderStyle: "solid",
      widgetConfig: {},
    }
    assert.equal(isLayerGeometryStateSynced(baseLayer), true)
    assert.equal(
      isLayerGeometryStateSynced({
        ...baseLayer,
        widgetConfig: { lockedSections: { "size-position": false } } as EditableLayer["widgetConfig"],
      }),
      false,
    )

    const patch = applyStateAwareLayerPatch(baseLayer, "alarm", {
      hidden: true,
      borderStyle: "dashed",
      panelBackgroundBlur: 12,
    })
    const merged: EditableLayer = { ...baseLayer, ...patch }
    assert.equal(merged.hidden, false, "default state hidden must stay unchanged")
    const resolvedAlarm = resolveStateLayer(merged, "alarm")
    assert.equal(resolvedAlarm.hidden, true)
    assert.equal(resolvedAlarm.borderStyle, "dashed")
    assert.equal(resolvedAlarm.panelBackgroundBlur, 12)

    const nativeKit: EditableLayer = {
      id: "kit-st",
      center: [0, 0, 0],
      size: [2, 0.05, 1],
      color: [1, 1, 1],
      kit: {
        templateId: "tpl-st",
        widgetType: "widget.basic.panel",
        source: {
          uid: "k1",
          type: "widget.basic.panel",
          options: { text: "默认", __dt_public_source_id: "ds-1", __dt_public_table_id: "tbl-2" },
          statesOptions: { s2: { text: "告警" } },
        },
      },
    }
    const resolvedKit = resolveStateLayer(nativeKit, "s2")
    assert.equal(resolvedKit.kit?.source.options?.text, "告警")

    const ds = makeDataSource({
      id: "ds-1",
      name: "多表",
      type: "json",
      tables: [
        { id: "tbl-1", name: "表1", columns: ["v"], rows: [{ v: 1 }] },
        { id: "tbl-2", name: "表2", columns: ["v"], rows: [{ v: 99 }] },
      ],
    })
    const rows = extractLayerRowsForStateEval(nativeKit, [], [ds])
    assert.deepEqual(rows, [{ v: 99 }])
  })

  test("DEF-BOARD-42: Kit charts & 3D markers/paths do not revive fake fallback or stale items on 0-row filters", () => {
    const filteredKit = kitWidgetToChartState({
      uid: "k-bar",
      type: "widget.echarts.bar-v2",
      data: {
        rows: [
          { f_name: "A", f_value: 10 },
          { f_name: "B", f_value: 20 },
        ],
      },
      options: {
        filter: true,
        "filter-condition": "direct-judge",
        "filter-table": "$current",
        "filter-table-field": "f_name",
        "filter-table-field-condition": "eq",
        "filter-table-field-value": "NON_EXISTENT",
      },
    })
    assert.ok(filteredKit)
    assert.deepEqual(filteredKit.data.rows, [], "filtered 0-row Kit chart must stay empty")

    const twinRes = resolveSceneWithTwinDataBindings(
      {
        view: "scene",
        cuboids: [],
        nodes: [
          {
            id: "m1",
            name: "标记组",
            kind: "marker",
            visible: true,
            position: [0, 0, 0],
            rotationDeg: [0, 0, 0],
            scale: [1, 1, 1],
            props: {
              dataSourceScope: "own",
              ownDataJson: JSON.stringify([{ name: "P1", pos: "1,0,1", status: "ok" }]),
              dataFilterEnabled: true,
              dataFilterMode: "direct-judgment",
              "filter-table-field": "status",
              "filter-table-field-condition": "=",
              "filter-table-field-value": "alarm",
              items: [
                { id: "manual-1", name: "手动点", fromDataLayer: false },
                { id: "stale-data-1", name: "旧数据点", fromDataLayer: true },
              ],
            },
          },
          {
            id: "p1",
            name: "路径",
            kind: "pathAnimation",
            visible: true,
            position: [0, 0, 0],
            rotationDeg: [0, 0, 0],
            scale: [1, 1, 1],
            props: {
              dataSourceScope: "own",
              ownDataJson: JSON.stringify([
                { pos: "0,0,0", status: "ok" },
                { pos: "5,0,5", status: "ok" },
              ]),
              dataCoordType: "space",
              dataFilterEnabled: true,
              dataFilterMode: "direct-judgment",
              "filter-table-field": "status",
              "filter-table-field-condition": "=",
              "filter-table-field-value": "alarm",
              points: [[0, 0, 0], [5, 0, 5]],
            },
          },
        ],
      },
      { dataSources: [], dataConditions: [], projectParams: [] },
    )
    const markerNode = twinRes.scene.nodes?.find((n) => n.id === "m1")
    const markerItems = (markerNode?.props?.items as Array<{ id: string }>) ?? []
    assert.deepEqual(
      markerItems.map((it) => it.id),
      ["manual-1"],
      "0-row marker filter must strip stale fromDataLayer items while preserving manual items",
    )
    const pathNode = twinRes.scene.nodes?.find((n) => n.id === "p1")
    assert.deepEqual(pathNode?.props?.points, [], "0-row path filter must clear stale points")
  })

  test("DEF-BOARD-35 / Opt Cat 5: unmet condition style without fallbackValue preserves relatedFields, and Excel sheet re-import keeps stable table IDs", () => {
    const ds = makeDataSource({
      id: "ds-excel",
      name: "月报.xlsx",
      type: "excel",
      tables: [
        { id: "sheet-stable-0", name: "1月", columns: ["k"], rows: [{ k: 1 }] },
        { id: "sheet-stable-1", name: "2月", columns: ["k"], rows: [{ k: 2 }] },
      ],
    })
    const tables = parsePayloadToTables(
      {
        sheets: [
          { name: "Q1一月", rows: [{ k: 10 }] },
          { name: "Q1二月", rows: [{ k: 20 }] },
        ],
      },
      ds,
    )
    assert.deepEqual(
      tables.map((t) => t.id),
      ["sheet-stable-0", "sheet-stable-1"],
      "renamed sheets with matching count must preserve existing table.id",
    )

    const condDef: DataConditionDef = {
      id: "cond-gt-999",
      name: "k>999",
      field: "k",
      operator: "gt",
      value: "999",
      groups: [
        {
          id: "g1",
          rules: [{ field: "k", operator: "gt", value: "999" }],
        },
      ],
    }

    const layer: EditableLayer = {
      id: "txt-1",
      name: "标题",
      category: "text",
      presetId: "text-single",
      center: [0, 0, 0],
      size: [3, 0.05, 1],
      color: [1, 1, 1],
      widgetConfig: {
        title: "初始标题",
        optionRoleMeta: {
          relatedFields: {
            "widgetConfig.title": {
              key: "widgetConfig.title",
              label: "标题",
              boundSourceId: "ds-excel",
              boundTableId: "sheet-stable-0",
              boundField: "k",
            },
          },
          conditionStyles: {
            "widgetConfig.title": {
              // fallbackValue omitted: must NOT clobber relatedFields when branch misses!
              branches: [
                {
                  id: "b1",
                  conditionId: "cond-gt-999",
                  value: "告警标题",
                },
              ],
            },
          },
        },
      },
    }
    const condCtx = buildConditionContext({
      dataSources: [ds],
      dataConditions: [condDef],
    })
    const evaluated = evaluateOptionRoleOverrides(layer, {
      dataSources: [ds],
      dataConditions: [condDef],
      conditionContext: condCtx,
      layerRows: [{ k: 1 }],
    })
    assert.equal(
      String(evaluated.widgetConfig?.title),
      "1",
      "unmet condition style with undefined fallbackValue must preserve relatedFields bound value",
    )
  })
})
