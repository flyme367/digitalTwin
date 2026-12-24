import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import { test } from "node:test"
import type { EditableScene } from "@/lib/editorTypes"
import type { TwinSceneNode } from "@/lib/twinSceneTypes"
import { parsePlanDxf, type PlanPoint } from "@/lib/twinStationCad"
import {
  alignLayout,
  applyLayout,
  calibratePlan,
  decodePlan,
  defaultPlan,
  drawingPoint,
  layoutItems,
  planModel,
  planNode,
  planPoint,
} from "@/lib/twinStationLayout"
import { createStationAssetNode } from "@/lib/twinStationAssets"
import { deviceModels } from "@/lib/twinStationScene"
import { parseGltfJsonFromBytes } from "@/lib/glbMaterialExtractor"
import {
  applyLedger,
  defaultLedgerFeed,
  exportLedger,
  importLedger,
  ledgerIssues,
  ledgerRows,
} from "@/lib/twinStationLedger"
import { resolveSceneWithTwinDataBindings } from "@/lib/twinDataBinding"
import { collectTwinAsset, detachReadingOutputs, instantiateTwinAsset } from "@/lib/twinAssetBundle"
import { readStationRules, setStationRules } from "@/lib/twinStationRules"
import {
  acknowledgeAlarms,
  applyReadingAlarms,
  evaluateReading,
  updateAlarms,
  type AlarmBook,
  type MeasurementSet,
} from "@/lib/twinMeasurements"
import { readAlarmHistory, recoverAlarmEvents, writeAlarmHistory } from "@/lib/twinAlarmHistory"
import { compilePublishedProjectBytes, decodePublishedProject } from "@/lib/publishedProject"
import { projectReferenceIssues } from "@/lib/projectDependencies"
import { hasStationTour, readStationTour } from "@/lib/twinStationTour"
import { stationTemplates } from "@/lib/stationTemplates"

const kit = (file: string) => readFileSync("backend\u200c/kits/" + file)
const example = () => parsePlanDxf(kit("station-authoring/layout-example.dxf").toString(), "场站.dxf")
const ids = () => {
  let next = 0
  return () => "asset-" + ++next
}
const gauge = (index: number, name = "表 " + index) =>
  createStationAssetNode("g" + index, "3d-station-gauge", [index * 4, 0, 0], name)!
const station = (...nodes: TwinSceneNode[]): EditableScene => ({ view: "scene", cuboids: [], nodes })
const close = (a: number, b: number) => assert(Math.abs(a - b) < 1e-7, String(a) + " != " + String(b))
test("plan reads millimetres, four tank circles and ignores unsupported formats", () => {
  const d = example()
  assert.deepEqual([d.metres, d.width * d.metres, d.height * d.metres], [0.001, 80, 50])
  assert.equal(d.skipped, 0)
  assert.equal(d.paths.filter((p) => p.layer === "TANKS").length, 4)
  assert.equal(d.paths.filter((p) => p.layer === "LABELS").length, 8)
  assert.throws(() => parsePlanDxf("AC1027", "a.dwg"), /ASCII DXF/)
  assert.throws(() => parsePlanDxf("AutoCAD Binary DXF", "a.dxf"), /ASCII DXF/)
  assert.throws(() => parsePlanDxf("0\nEOF", "a.dxf"), /未找到/)
  assert.throws(
    () => parsePlanDxf("0\nSECTION\n2\nENTITIES\n0\nLINE\n10\nNaN\n11\n1\n0\nENDSEC", "a.dxf"),
    /无效坐标/,
  )
})
test("DXF blocks inherit the insertion layer, transform repeat arrays and avoid recursive inserts", () => {
  const d = parsePlanDxf(
    [
      0,
      "SECTION",
      2,
      "BLOCKS",
      0,
      "BLOCK",
      2,
      "A",
      10,
      2,
      20,
      1,
      0,
      "LINE",
      8,
      "0",
      10,
      2,
      20,
      1,
      11,
      5,
      21,
      1,
      0,
      "INSERT",
      2,
      "A",
      0,
      "ENDBLK",
      0,
      "ENDSEC",
      0,
      "SECTION",
      2,
      "ENTITIES",
      0,
      "INSERT",
      2,
      "A",
      8,
      "PIPES",
      10,
      20,
      20,
      2,
      41,
      2,
      50,
      90,
      70,
      2,
      44,
      10,
      0,
      "LINE",
      10,
      0,
      20,
      0,
      11,
      5,
      21,
      0,
      0,
      "CIRCLE",
      67,
      1,
      10,
      999,
      20,
      20,
      40,
      20,
      0,
      "ENDSEC",
      0,
      "EOF",
    ].join("\n"),
    "a.dxf",
  )
  close(d.width, 20)
  close(d.height, 18)
  assert.equal(d.paths.filter((p) => p.layer === "PIPES").length, 2)
  assert.equal(d.skipped, 2)
})
test("DXF handles a bulged polyline, legacy vertices and a wrap-around arc", () => {
  const d = parsePlanDxf(
    [
      0,
      "SECTION",
      2,
      "ENTITIES",
      0,
      "LWPOLYLINE",
      10,
      0,
      20,
      0,
      42,
      1,
      10,
      2,
      20,
      0,
      0,
      "POLYLINE",
      70,
      1,
      0,
      "VERTEX",
      10,
      3,
      20,
      0,
      0,
      "VERTEX",
      10,
      5,
      20,
      0,
      0,
      "VERTEX",
      10,
      3,
      20,
      1,
      0,
      "SEQEND",
      0,
      "ARC",
      10,
      2,
      20,
      1,
      40,
      1,
      50,
      350,
      51,
      10,
      0,
      "SPLINE",
      0,
      "ENDSEC",
      0,
      "EOF",
    ].join("\n"),
    "arc.dxf",
  )
  assert.equal(d.paths.length, 3)
  assert(d.paths[0].points.length > 24)
  assert.deepEqual(d.paths[1].points.at(-1), d.paths[1].points[0])
  assert.equal(d.paths[2].points.length, 5)
  assert.equal(d.skipped, 1)
})
test("two-point calibration preserves the first survey mark even on a rotated drawing", () => {
  const d = example()
  const settings = {
    ...defaultPlan,
    scale: d.metres,
    yaw: 38,
    origin: [18, 0.1, -20] as [number, number, number],
  }
  const a: PlanPoint = [14000, 44900],
    b: PlanPoint = [24000, 44900]
  const before = drawingPoint(d, settings, a)
  const calibrated = calibratePlan(d, settings, a, b, 25)
  const first = drawingPoint(d, calibrated, a),
    last = drawingPoint(d, calibrated, b)
  close(first[0], before[0])
  close(first[1], before[1])
  close(Math.hypot(last[0] - first[0], last[1] - first[1]), 25)
  const back = planPoint(d, calibrated, last)
  close(back[0], b[0])
  close(back[1], b[1])
  assert.throws(() => calibratePlan(d, settings, a, a, 1), /不同位置/)
  assert.throws(() => calibratePlan(d, settings, a, b, 0), /实际距离/)
  assert.throws(() => calibratePlan(d, settings, a, b, 1e9), /最长边/)
})
test("portable underlays contain the PNG, source geometry and exact editable settings", async () => {
  const d = example(),
    s = { ...defaultPlan, scale: 0.001, hidden: ["ROAD"], yaw: 17 }
  const png = Uint8Array.from(kit("gas-station-demo/PT-101.png"))
  const bytes = new Uint8Array(await planModel(d, s, png).arrayBuffer())
  const doc = parseGltfJsonFromBytes(bytes)
  assert(doc)
  const copy = decodePlan(bytes)
  assert.deepEqual(copy.drawing, JSON.parse(JSON.stringify(d)))
  assert.deepEqual(copy.settings, s)
  assert.deepEqual(new Uint8Array(await copy.png.arrayBuffer()), png)
  assert.throws(() => decodePlan(bytes.subarray(0, 48)))
  const model = planNode("plan", "/api/project-assets/plan.glb", d, s)
  const nodes = [gauge(1), gauge(3), gauge(2), model]
  assert.equal(deviceModels(nodes).length, 3)
  const original = station(...nodes)
  const items = layoutItems(original)
  items[1].x = 20
  items[0].z = 8
  items[2].z = 1
  const selected = ["g1", "g3", "g2"]
  const placed = alignLayout(alignLayout(items, selected, "z", false), selected, "x", true)
  const next = applyLayout(original, { items: placed, plan: model, baseId: "plan", fit: true })
  assert.deepEqual(next.nodes?.find((n) => n.id === "g2")?.position, [12, 0, 8])
  assert.equal(next.nodes?.filter((n) => n.id === "plan").length, 1)
  assert.equal(next.camera?.target[1], s.origin[1])
  assert.equal(applyLayout(next, { items: placed, baseId: "plan", fit: false }).nodes?.length, 3)
  assert.deepEqual(original.nodes?.[2].position, [8, 0, 0])
})

const inputCsv = "设备名称,测点编号,模拟读数,单位,下限,上限\n表 1,001,4,MPa,1,3\n表 2,002,2,MPa,1,3"
const source = {
  ...defaultLedgerFeed,
  mode: "source" as const,
  sourceId: "samples",
  key: "k",
  readingField: "v",
  tableId: "realtime",
}
const pointItems = (node: TwinSceneNode) => {
  const items = node.props?.items
  assert(Array.isArray(items))
  return items as Array<{ key: string; name: string; position: number[] }>
}
const feed = (rows: Record<string, unknown>[]) => ({
  resolvedTablesBySourceId: new Map([
    [
      "samples",
      [
        { id: "other", name: "历史", columns: ["k", "v"], rows: [{ k: "001", v: 50 }], columnTypes: {} },
        { id: "realtime", name: "实时", columns: ["k", "v"], rows, columnTypes: {} },
      ],
    ],
  ]),
})
test("CSV retains identifiers, quotes and units and validates the entire file atomically", () => {
  const original = ledgerRows(station(gauge(1), gauge(2)))
  const rows = importLedger(original, inputCsv)
  assert.deepEqual(
    rows.map((r) => r.code),
    ["001", "002"],
  )
  assert.deepEqual(
    original.map((r) => r.code),
    ["", ""],
  )
  assert.equal(ledgerIssues(rows, defaultLedgerFeed).message, "")
  assert.throws(() => importLedger(original, inputCsv.replace("表 2", "其他")), /找不到设备/)
  assert.throws(() => importLedger(original, inputCsv.replace("表 2", "表 1")), /重复指定/)
  assert.throws(() => importLedger(ledgerRows(station(gauge(1), gauge(2, "表 1"))), inputCsv), /重名/)
  rows[0].name = '阀,"测试"'
  rows[1].unit = "=FORMULA"
  const text = exportLedger(rows)
  assert(text.includes("'=FORMULA"))
  assert.deepEqual(importLedger(rows, text), rows)
  rows[1].code = "001"
  assert.match(ledgerIssues(rows, source).message, /编号重复/)
  rows[1].code = "002"
  rows[0].lowerLimit = "3"
  assert.match(ledgerIssues(rows, defaultLedgerFeed).message, /小于上限/)
  assert.throws(() => applyLedger(station(gauge(1), gauge(2)), rows, source, ids()), /小于上限/)
})
test("shared source filters by key and keeps the local marker anchor through rebinding and lost data", () => {
  const nextId = ids()
  const scene = station(gauge(1), gauge(2))
  const rows = importLedger(ledgerRows(scene), inputCsv)
  assert.match(ledgerIssues(rows, source, ["a", "v"]).message, /没有所选字段/)
  assert.match(ledgerIssues(rows, source, [], [{ k: "001" }, { k: "001" }]).message, /来源编号重复/)
  assert.match(ledgerIssues(rows, { ...source, staleSeconds: "2" }).message, /时间列/)
  const result = applyLedger(scene, rows, source, nextId)
  assert.equal(result.dataBindings?.length, 2)
  const ctx = feed([
    { k: "002", v: 1.5 },
    { k: "001", v: 4.1 },
    { k: "unrelated", v: 10 },
  ])
  const live = resolveSceneWithTwinDataBindings(result, ctx)
  const markers = live.scene.nodes!.filter((n) => n.kind === "marker")
  const first = pointItems(markers[0])
  assert.equal(first.length, 1)
  assert.match(first[0].name, /4.10 MPa.*超上限/)
  assert.match(pointItems(markers[1])[0].name, /1.50 MPa/)
  assert.deepEqual(
    first[0].position,
    pointItems(result.nodes!.find((n) => n.id === markers[0].id)!)[0].position,
  )
  assert.equal(live.scene.nodes![0].props?.highlighted, true)
  assert(!live.scene.nodes![1].props?.highlighted)
  const missing = resolveSceneWithTwinDataBindings(result, feed([]))
  assert.match(pointItems(missing.scene.nodes!.find((n) => n.id === markers[0].id)!)[0].name, /无数据/)
  const updated = applyLedger(
    result,
    importLedger(ledgerRows(result), exportLedger(rows)),
    { ...defaultLedgerFeed, mode: "sample" },
    nextId,
  )
  assert.deepEqual(
    updated.nodes?.map((n) => n.id),
    result.nodes?.map((n) => n.id),
  )
  assert.deepEqual(
    updated.dataBindings?.map((b) => b.id),
    result.dataBindings?.map((b) => b.id),
  )
  assert.match(
    pointItems(
      resolveSceneWithTwinDataBindings(updated, {}).scene.nodes!.find((n) => n.id === markers[0].id)!,
    )[0].name,
    /模拟.*4.00 MPa/,
  )
})
test("station templates remain ordinary editable layers and can change a grouped source without moving points", () => {
  assert.equal(stationTemplates.length, 2)
  for (const item of stationTemplates) {
    assert.equal(item.category, "twin")
    assert(kit(item.scene.settings!.coverDataUrl!.slice("/kits/".length)).length > 2000)
  }
  const project = decodePublishedProject(Uint8Array.from(kit("gas-station-demo/v2/editable.dtpj")).buffer)
  const host = project.boards![0].scene as EditableScene
  const layer = host.cuboids.find((l) => l.twinScene)!
  const scene = layer.twinScene as EditableScene
  const tour = host.cuboids.find((l) => l.hidden && hasStationTour(l, layer.id) && l.name === "视频巡航")!
  assert(tour)
  assert(readStationTour(host.cuboids, layer.id, tour.id).steps.length > 2)
  const rows = ledgerRows(scene)
  assert.equal(rows.filter((r) => r.binding).length, 16)
  const selected = rows.filter((r) => r.markerId === "gauge")
  assert.equal(selected.length, 4)
  selected.forEach((row) => (row.selected = true))
  const updated = applyLedger(scene, rows, source, ids())
  const fields = updated.dataBindings?.find((b) => b.targetNodeId === "gauge")!.fieldMap
  assert.equal(fields?.monitorKey, "PT-103")
  assert.equal(fields?.alarmTargetId, "branch")
  assert.equal(fields?.stationKeyScope, "items")
  const node = (s: EditableScene) => s.nodes!.find((n) => n.id === "gauge")!
  const sourceRows = [
    { k: "PT-102", v: 0.5, position: "90,90,90" },
    { k: "other", v: 1 },
  ]
  const result = resolveSceneWithTwinDataBindings(updated, feed(sourceRows))
  const items = pointItems(node(result.scene))
  assert.equal(items.length, 4)
  assert.equal(items[0].key, "PT-102")
  assert.deepEqual(items[0].position, pointItems(node(scene)).find((i) => i.key === "PT-102")!.position)
  assert.equal(items.filter((i) => i.name.includes("无数据")).length, 3)
})

test("a partial CSV skips unassigned facilities, keeps the group orientation and leaves other layers untouched", () => {
  const model = { ...gauge(1), rotationDeg: [0, 75, 0] as [number, number, number] }
  const other = gauge(2)
  const original = station(model, other)
  const rows = ledgerRows(original)
  rows[0].code = "P-1"
  const imported = importLedger(ledgerRows(original), exportLedger(rows))
  assert.deepEqual(
    imported.map((r) => r.selected),
    [true, false],
  )
  const packaged = applyLedger(original, imported, defaultLedgerFeed, ids())
  const items = layoutItems(packaged)
  const group = items.find((i) => i.id !== other.id)!
  assert.equal(group.yaw, 75)
  group.yaw = -30
  const changed = applyLayout(packaged, { items, fit: false })
  assert.equal(layoutItems(changed).find((i) => i.id === group.id)?.yaw, -30)
  assert.equal(
    changed.nodes!.find((n) => n.id === other.id),
    other,
  )
  assert.equal(changed.nodes!.find((n) => n.id === model.id)!.rotationDeg![1], 75)
  assert.equal(changed.nodes!.find((n) => n.id === group.id)!.rotationDeg![1], -105)
})
test("incomplete, malformed and out-of-range underlays are rejected before editing", async () => {
  const d = example(),
    s = { ...defaultPlan, scale: 0.001 }
  const png = Uint8Array.from(kit("gas-station-demo/PT-101.png"))
  assert.throws(() => planModel({ ...d, width: 0 }, s, png), /最长边/)
  const broken = await planModel(d, s, new Uint8Array([5, 4, 3, 2, 1])).arrayBuffer()
  assert.throws(() => decodePlan(new Uint8Array(broken)), /图片数据不完整/)
  const malformed = await planModel(
    { ...d, paths: [{ layer: "bad", points: [[0, Number.NaN]] }] },
    s,
    png,
  ).arrayBuffer()
  assert.throws(() => decodePlan(new Uint8Array(malformed)), /几何信息无效/)
})

test("an indexed ledger feed keeps duplicates and refreshes each time the source changes", () => {
  const original = station(gauge(1), gauge(2))
  const bound = applyLedger(original, importLedger(ledgerRows(original), inputCsv), source, ids())
  const rows = [
    { k: "001", v: 1.2 },
    { k: "001", v: 2.1 },
    { k: "002", v: 3 },
  ]
  const ctx = feed(rows)
  const first = resolveSceneWithTwinDataBindings(bound, ctx)
  const marker = bound.dataBindings![0].targetNodeId
  assert.equal(first.boundRowsByNode.get(marker)?.length, 2)
  assert.match(pointItems(first.scene.nodes!.find((n) => n.id === marker)!)[0].name, /编号重复/)
  rows.shift()
  const refreshed = resolveSceneWithTwinDataBindings(bound, ctx)
  assert.equal(refreshed.boundRowsByNode.get(marker)?.length, 1)
  assert.match(pointItems(refreshed.scene.nodes!.find((n) => n.id === marker)!)[0].name, /2.10 MPa/)
})

test("retained history keeps other groups and caps resolved entries independently of active ones", () => {
  const mem = new Map<string, string>()
  const store = {
    getItem: (k: string) => mem.get(k) ?? null,
    setItem: (k: string, v: string) => {
      mem.set(k, v)
    },
  }
  const events = updateAlarms([reading(6)], [], 100)
  writeAlarmHistory("p", "preview", new Map([["board", events]]), store)
  const rows = Array.from({ length: 110 }, (_, i) => ({
    ...events[0],
    id: JSON.stringify(["slot", "b-" + i, "T-1"]),
    start: i + 200,
    end: i + 205,
  }))
  writeAlarmHistory("p", "preview", new Map([["board", rows]]), store)
  const saved = readAlarmHistory("p", "preview", store).get("board")!
  assert.equal(saved.length, 101)
  assert.equal(saved[0].start, 309)
  assert.equal(saved.at(-1)!.end, undefined)
  assert.equal(saved.at(-1)!.start, 100)
})

function reading(value: unknown, extra: Record<string, string> = {}): MeasurementSet {
  const fields = {
    readingMode: "sample",
    readingField: "reading",
    upperLimit: "4",
    lowerLimit: "1",
    alarmHistory: "local",
    ...extra,
  }
  return {
    bindingId: "sensor",
    slotId: "slot",
    fields,
    readings: [evaluateReading({ key: "T-1", reading: value }, fields, 0)],
  }
}

test("the visual rules apply to the monitored point, restore the base style and remap with a copied group", () => {
  const base = gauge(1)
  const set = reading(8)
  setStationRules(set.fields, [
    { targetId: base.id, effect: "hide", condition: "high", color: "#ff0000" },
    { targetId: base.id, effect: "highlight", condition: "unavailable", color: "#ceceab" },
  ])
  assert.equal(applyReadingAlarms([base], [set])[0].visible, false)
  assert.equal(applyReadingAlarms([base], [reading(null, set.fields)])[0].highlightColor, "#ceceab")
  assert.equal(applyReadingAlarms([base], [reading(2, set.fields)])[0].visible, true)
  assert.equal(
    applyReadingAlarms([base], [reading(9, { ...set.fields, monitorKey: "other" })])[0].visible,
    true,
  )
  assert.equal(base.visible, true)
  assert.deepEqual(readStationRules({ stationRules: "???" }), [])
  const scene = station(base, gauge(2)),
    newId = ids()
  const packaged = applyLedger(scene, importLedger(ledgerRows(scene), inputCsv), defaultLedgerFeed, newId)
  const group = packaged.nodes!.find((n) => n.props?.stationDevice)!
  const fm = packaged.dataBindings![0].fieldMap!
  setStationRules(fm, [
    ...readStationRules(set.fields),
    { targetId: "g2", effect: "show", condition: "normal", color: "#aabbcc" },
  ])
  const bundle = collectTwinAsset(group.id, { scene: packaged, hostLayers: [], sources: [], conditions: [] })
  assert(bundle.references.some((ref) => ref.id === "g2" && ref.kind === "object"))
  const detached = detachReadingOutputs(bundle)
  const clone = instantiateTwinAsset(detached, {
    name: "计量设备副本",
    center: [24, 0, 0],
    includeLogic: true,
    links: new Map(),
    nextId: newId,
  }).append(packaged)
  const copy = clone.dataBindings!.at(-1)!.fieldMap!
  const rules = readStationRules(copy)
  assert.equal(rules.length, 2)
  assert.notEqual(rules[0].targetId, "g1")
  assert.equal(rules[0].targetId, copy.alarmTargetId)
})
test("station rules survive a published round trip and dependency checking reports removed targets", () => {
  const project = decodePublishedProject(Uint8Array.from(kit("gas-station-demo/v2/editable.dtpj")).buffer)
  const scene = project.boards![0].scene!
  const fm = scene.cuboids!.find((c) => c.twinScene)!.twinScene!.dataBindings![0].fieldMap!
  setStationRules(fm, [{ targetId: "branch", effect: "highlight", condition: "high", color: "#132acf" }])
  const data = compilePublishedProjectBytes({
    ...project,
    id: project.id!,
    kind: "project",
    folderId: null,
    tags: [],
    templateId: null,
    scene,
    activeBoardId: project.boards![0].id,
    draftRevision: null,
    publishedHash: null,
    createdAt: "",
    updatedAt: "",
    publishedSlug: null,
  })
  const decoded = decodePublishedProject(data.slice().buffer)
  const next = decoded.boards![0].scene.cuboids!.find((c) => c.twinScene)!.twinScene!.dataBindings![0]
    .fieldMap!
  assert.deepEqual(readStationRules(next), readStationRules(fm))
  assert.deepEqual(projectReferenceIssues(decoded), [])
  setStationRules(next, [{ targetId: "gone", effect: "hide", condition: "low", color: "#224466" }])
  assert(projectReferenceIssues(decoded).some((issue) => issue.includes("缺少联动物体 gone")))
})

test("durable alarms are opt-in, keep acknowledgements across reloads, and recover only on valid readings", () => {
  const mem = new Map<string, string>()
  const store = {
    getItem: (k: string) => mem.get(k) ?? null,
    setItem: (k: string, v: string) => {
      mem.set(k, v)
    },
  }
  const set = reading(6, { alarmAckId: "ack", alarmLogId: "history" })
  const temp = { ...reading(7, { alarmAckId: "ack", alarmHistory: "" }), bindingId: "temp" }
  const first = updateAlarms([set, temp], [], 10)
  assert.equal(first.length, 2)
  const book: AlarmBook = new Map([["b", first]])
  assert(writeAlarmHistory("p", "published", book, store))
  assert.equal(readAlarmHistory("p", "preview", store).size, 0)
  assert.equal(readAlarmHistory("q", "published", store).size, 0)
  const reloaded = readAlarmHistory("p", "published", store)
  assert.equal(reloaded.get("b")!.length, 1)
  const binding = {
    id: "sensor",
    targetNodeId: "mark",
    mode: "space" as const,
    fieldMap: { ...set.fields, alarmAckId: "next" },
  }
  const restored = recoverAlarmEvents(reloaded.get("b"), {
    cuboids: [{ id: "slot", twinScene: { dataBindings: [binding] } }],
  })!
  assert.equal(restored[0].ackLayer, "next")
  assert.equal(recoverAlarmEvents(restored, { cuboids: [] }), undefined)
  assert.equal(updateAlarms([set], restored, 20), restored)
  const ack = acknowledgeAlarms(new Map([["b", restored]]), "next", 30)
  assert(writeAlarmHistory("p", "published", ack, store))
  const last = readAlarmHistory("p", "published", store).get("b")!
  assert.equal(last[0].acknowledged, 30)
  assert.equal(updateAlarms([reading(null)], last, 40), last)
  const closed = updateAlarms([reading(2)], last, 50)
  assert.equal(closed[0].start, 10)
  assert.equal(closed[0].end, 50)
  assert.equal(updateAlarms([reading(0)], closed, 60).length, 2)
  for (const k of mem.keys()) mem.set(k, "not-json")
  assert.equal(readAlarmHistory("p", "published", store).size, 0)
  assert.equal(
    writeAlarmHistory("p", "published", ack, {
      ...store,
      setItem: () => {
        throw Error("quota")
      },
    }),
    false,
  )
})
