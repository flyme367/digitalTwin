import { boardHeight, boardPixelsPerUnit, boardWidth } from "@/lib/boardGeometry"
import { applyStationRules } from "@/lib/twinStationRules"
import type { Row } from "@/lib/data/tableParser"
import type { EditableLayer, EditableScene } from "@/lib/editorTypes"
import type { Cuboid } from "@/lib/projects"
import type { TwinDataBinding, TwinSceneNode } from "@/lib/twinSceneTypes"

export type ReadingSample = { key: string; name: string; position: string; reading: string; timestamp: string }
export type ReadingEdit = {
  binding: TwinDataBinding
  samples?: ReadingSample[]
  newLayers?: EditableLayer[]
}
export type MeasurementOutput = "tableLayerId" | "alarmLogId" | "alarmAckId"

export const readingLayerFields = ["alarmPanelId", "alarmAckId", "alarmLogId", "valueLayerId", "tableLayerId"] as const
export type ReadingLayerField = typeof readingLayerFields[number]

export function acceptsReadingLayer(field: ReadingLayerField, layer: EditableLayer) {
  if (layer.twinScene) return false
  switch (field) {
    case "alarmLogId":
    case "tableLayerId": return ["text-table", "text-table-index"].includes(layer.presetId ?? "")
    case "valueLayerId": return ["text-single", "text-multiline", "text-metric"].includes(layer.presetId ?? "")
    case "alarmAckId": return !layer.widgetConfig?.mouseThrough
    case "alarmPanelId": return true
  }
}

export function measurementLayer(kind: MeasurementOutput, id: string, label: string): EditableLayer {
  const ack = kind === "alarmAckId"
  const history = kind === "alarmLogId"
  const name = label + " · " + (ack ? "确认报警" : history ? "报警记录" : "数据表")
  const width = (ack ? 184 : history ? 900 : 760) / boardPixelsPerUnit
  const height = (ack ? 56 : 210) / boardPixelsPerUnit
  const align = history || ack ? 1 : -1
  return {
    id, category: "text", presetId: ack ? "text-single" : "text-table", name,
    center: [align * ((boardWidth - width) / 2 - 0.26), 0, (ack ? -1 : 1) * ((boardHeight - height) / 2 - 0.26)],
    size: [width, 0.1, height], color: [0.89, 0.98, 1], fontSize: ack ? 21 : 18,
    hidden: ack, panelBackground: ack ? "#c44232" : "#10263e",
    widgetConfig: ack ? { content: "确认报警", textAlign: "center", mouseThrough: false } :
      { textColumns: history ? ["测点编号", "报警类型", "触发读数", "触发时间", "确认时间", "结束时间"] :
        ["测点编号", "当前读数", "状态", "更新时间"], textRows: [] },
  }
}

export type ReadingStatus = "normal" | "high" | "low" | "missing" | "stale" | "duplicate"
export type Reading = {
  key: string
  name: string
  display: string
  status: ReadingStatus
  timestamp: string
  alarm: boolean
  color: string
}
export type MeasurementSet = {
  bindingId: string
  slotId?: string
  fields: Record<string, string>
  readings: Reading[]
}

export const STATUS_TEXT = {
  normal: "正常", high: "超上限", low: "低于下限", stale: "已过期", missing: "无数据", duplicate: "编号重复",
}
const normalColor = "#80f4f6"
const missingColor = "#f8c67b"

export function finiteReading(value: unknown): number | null {
  if (typeof value === "number") return Number.isFinite(value) ? value : null
  if (typeof value !== "string" || !/^[+-]?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?$/i.test(value.trim())) return null
  const number = Number(value)
  return Number.isFinite(number) ? number : null
}

function timestampMillis(value: unknown) {
  const num = finiteReading(value)
  if (num !== null) return Math.abs(num) < 1e11 ? num * 1000 : num
  return typeof value === "string" && value.trim() ? Date.parse(value) : Number.NaN
}

export function readSamples(node: TwinSceneNode): ReadingSample[] {
  const samples = node.props?.measurementSamples
  return Array.isArray(samples) ? samples.filter(r => typeof r?.key === "string") : []
}

export function readingEnabled(fields?: Record<string, string>) {
  return fields?.readingMode === "sample" || fields?.readingMode === "source"
}

export function needsReadingClock(scene?: { dataBindings?: TwinDataBinding[]; cuboids?: Cuboid[] } | null) {
  const enabled = (b: TwinDataBinding) => readingEnabled(b.fieldMap) &&
    Boolean(b.fieldMap?.timestampField || b.fieldMap?.readingMode === "sample") &&
    Number(b.fieldMap?.staleSeconds) > 0
  return !!scene?.dataBindings?.some(enabled) ||
    !!scene?.cuboids?.some(layer => layer.twinScene?.dataBindings?.some(enabled))
}

export function sampleFields(fm: Record<string, string>): Record<string, string> {
  return {
    ...fm, key: "key", name: "name", coord: "position", axisOrder: "xyz",
    readingField: "reading", timestampField: "timestamp",
  }
}

export function pointKey(row: Row, fm: Record<string, string>, fallback = "") {
  const keyField = fm.key || fm["mark-key"]
  return String((keyField ? row[keyField] : row["mark-key"] ?? row.key ?? row.id ?? row.name) ?? fallback).trim()
}

export function evaluateReading(
  row: Row, fm: Record<string, string>, now: number, duplicate = false,
): Reading {
  const key = pointKey(row, fm)
  const name = String(row[fm.name || fm["mark-name"] || "name"] ?? key)
  const value = finiteReading(row[fm.readingField])
  const upper = finiteReading(fm.upperLimit)
  const lower = finiteReading(fm.lowerLimit)
  const time = fm.timestampField ? timestampMillis(row[fm.timestampField]) : Number.NaN
  const ttl = (finiteReading(fm.staleSeconds) ?? 0) * 1000
  const validTime = Number.isFinite(time) && Math.abs(time) <= 8.64e15
  const precision = Math.max(0, Math.min(6, Math.trunc(finiteReading(fm.precision) ?? 2)))
  const status: ReadingStatus = duplicate ? "duplicate"
    : !key || value === null || (ttl > 0 && !validTime) ? "missing"
    : ttl > 0 && (time > now + 60_000 || now - time > ttl) ? "stale"
    : upper !== null && value > upper ? "high"
    : lower !== null && value < lower ? "low" : "normal"
  const alarm = status === "high" || status === "low"
  const display = value !== null && (alarm || status === "normal")
    ? value.toFixed(precision) + (fm.unit?.trim() ? " " + fm.unit.trim() : "")
    : "—"
  return {
    key, name, status, display, alarm,
    timestamp: validTime ? new Date(time).toLocaleString("zh-CN", { hour12: false }) : "",
    color: alarm ? fm.alarmColor || "#ff634f" : status === "normal" ? fm.normalColor || normalColor : missingColor,
  }
}

export function measuredRows(rows: Row[], fields: Record<string, string>, now: number): Reading[] {
  const counts = new Map<string, number>()
  for (const row of rows) {
    const key = pointKey(row, fields)
    counts.set(key, (counts.get(key) ?? 0) + 1)
  }
  return rows.map(row => evaluateReading(row, fields, now, (counts.get(pointKey(row, fields)) ?? 0) > 1))
}

export const readingDetails = [1, 2, 3] as const

export function readingLabel(
  reading: Reading, sample: boolean, row?: Row, fields: Record<string, string> = {},
) {
  const state = reading.status === "normal" ? "" : " · " + STATUS_TEXT[reading.status]
  const caption = fields.readingCaption?.trim()
  const primary = (caption ? caption + " " : "") + (sample ? "模拟 " : "") + reading.display + state
  const lines = [reading.name || reading.key, primary]
  if (row && !sample && (reading.status === "normal" || reading.alarm)) {
    for (const index of readingDetails) {
      const key = fields["detailField" + index]
      if (!key) continue
      const label = fields["detailCaption" + index]?.trim() || key
      const value = finiteReading(row[key])
      const precision = finiteReading(fields["detailPrecision" + index])
      const unit = fields["detailUnit" + index]?.trim()
      const number = value === null ? "—" : precision === null ? String(value) :
        value.toFixed(Math.max(0, Math.min(6, Math.trunc(precision))))
      lines.push(label + " " + number + (unit && value !== null ? " " + unit : ""))
    }
  }
  return lines.join("\n")
}

export function measurementAppearance(fields: Record<string, string>) {
  const textSize = Math.max(10, Math.min(32, finiteReading(fields.readingTextSize) ?? 14))
  const extras = fields.readingMode === "source" ? readingDetails.filter(i => fields["detailField" + i]).length : 0
  return {
    showText: true, "mark-show-text": true, "mark-follow-text": true,
    "mark-size": [0.18, 0.18], "mark-text-offset": [0, -25 - Math.round(extras * textSize * 0.75)], "mark-avoid-text-overlap": true,
    states: Object.keys(STATUS_TEXT).map(id => ({
      stateId: id, label: STATUS_TEXT[id as ReadingStatus], bodyKind: 0,
      textSize,
      textColor: id === "normal" ? fields.normalColor || normalColor :
        id === "low" || id === "high" ? fields.alarmColor || "#ff634f" : missingColor,
    })),
  }
}

function targetReadings(set: MeasurementSet) {
  return set.fields.monitorKey ? set.readings.filter(r => r.key === set.fields.monitorKey) : set.readings
}

export type AlarmEvent = {
  id: string
  key: string
  status: "high" | "low"
  display: string
  simulated: boolean
  local?: true
  start: number
  acknowledged?: number
  end?: number
  ackLayer?: string
  logLayer?: string
}

export type AlarmBook = ReadonlyMap<string, readonly AlarmEvent[]>
const noEvents: readonly AlarmEvent[] = []
const alarmId = (set: MeasurementSet, key: string) => JSON.stringify([set.slotId, set.bindingId, key])

/** One episode per binding, slot, device and direction. Missing data is never proof of recovery. */
export function updateAlarms(
  sets: MeasurementSet[], previous: readonly AlarmEvent[] = noEvents, now = Date.now(),
): readonly AlarmEvent[] {
  const active = new Map(previous.filter(e => e.end === undefined).map(e => [e.id, e]))
  const ended = new Set<string>()
  const added: AlarmEvent[] = []
  for (const set of sets) {
    const { alarmAckId, alarmLogId, readingMode } = set.fields
    const local = set.fields.alarmHistory === "local"
    if (!local && !alarmAckId && !alarmLogId && !set.fields.alarmPanelId && !set.fields.alarmTargetId) continue
    for (const { key, status, display } of targetReadings(set)) {
      const id = alarmId(set, key)
      const last = active.get(id)
      if (status !== "high" && status !== "low" && status !== "normal") continue
      if (last && last.status === status) continue
      if (last) ended.add(id)
      if (status !== "normal") {
        added.push({ id, key, status, display, simulated: readingMode === "sample", ...(local ? { local: true } : {}),
          start: now, ackLayer: alarmAckId, logLayer: alarmLogId })
      }
    }
  }
  if (!ended.size && !added.length) return previous
  let closed = 0
  return [...added, ...previous.map(e =>
    e.end === undefined && ended.has(e.id) ? { ...e, end: now } : e)]
    .filter(e => e.end === undefined || ++closed <= 100)
}

export function acknowledgeAlarms(
  book: AlarmBook, layerId: string, now = Date.now(), boardId?: string,
): AlarmBook {
  if (!layerId) return book
  let result: Map<string, readonly AlarmEvent[]> | undefined
  for (const [id, events] of book) {
    if (boardId && id !== boardId) continue
    const matches = (e: AlarmEvent) =>
      e.ackLayer === layerId && e.end === undefined && e.acknowledged === undefined
    if (!events.some(matches)) continue
    result ??= new Map(book)
    result.set(id, events.map(e => matches(e) ? { ...e, acknowledged: now } : e))
  }
  return result ?? book
}

export function applyReadingAlarms(
  nodes: TwinSceneNode[], sets: MeasurementSet[], previous: readonly AlarmEvent[] = noEvents,
) {
  if (!sets.length) return nodes
  const unresolved = new Set(previous.filter(e => e.end === undefined).map(e => e.id))
  const active = (s: MeasurementSet) => targetReadings(s).some(r =>
    r.alarm || (r.status !== "normal" && unresolved.has(alarmId(s, r.key))))
  const result = nodes.map(node => {
    const targets = sets.filter(set => set.fields.alarmTargetId === node.id)
    if (!targets.length) return node
    const visible = targets.filter(s => s.fields.alarmMode === "show")
    const highlight = targets.find(s => s.fields.alarmMode !== "show" && active(s))
    let next = node
    if (visible.length) {
      next = { ...next, visible: visible.some(active) }
    }
    if (highlight) {
      const color = highlight.fields.alarmColor || "#ff634f"
      const mesh = highlight.fields.alarmMesh?.trim()
      next = mesh
        ? { ...next, props: { ...next.props, "color-mesh-name": mesh, "color-mesh-value": color } }
        : { ...next, highlightOnPick: true, highlightColor: color,
            props: { ...next.props, highlighted: true, highlightColor: color, "highlight-color": color } }
    }
    return next
  })
  return applyStationRules(result, sets)
}

export function applyMeasurementPanels(
  layers: Cuboid[], sets: MeasurementSet[], events: readonly AlarmEvent[] = noEvents,
): Cuboid[] {
  if (!sets.length) return layers
  const unresolved = new Set(events.filter(e => e.end === undefined).map(e => e.id))
  const confirmed = new Set(events.filter(e => e.acknowledged !== undefined && e.end === undefined).map(e => e.id))
  const time = (ms?: number) => ms === undefined ? "—" : new Date(ms).toLocaleTimeString("zh-CN", { hour12: false })
  return layers.map(layer => {
    if (!layer.id) return layer
    const tables = sets.filter(s => s.fields.tableLayerId === layer.id)
    const panels = sets.filter(s => s.fields.alarmPanelId === layer.id || s.fields.alarmAckId === layer.id)
    const history = sets.some(s => s.fields.alarmLogId === layer.id)
    const value = sets.find(s => s.fields.valueLayerId === layer.id)
    let next = layer
    if (panels.length) {
      const pending = panels.some(s =>
        targetReadings(s).some(r => {
          const id = alarmId(s, r.key)
          return (r.alarm || unresolved.has(id)) && !confirmed.has(id)
        }))
      next = { ...next, hidden: !pending }
    }
    if (history) {
      const textRows = events.filter(e => e.logLayer === layer.id).slice(0, 100).map(e => [
        e.key, (e.simulated ? "模拟 · " : "") + STATUS_TEXT[e.status], e.display,
        time(e.start), time(e.acknowledged), time(e.end),
      ])
      next = { ...next, widgetConfig: { ...next.widgetConfig,
        textColumns: ["测点编号", "报警类型", "触发读数", "触发时间", "确认时间", "结束时间"],
        textRows: textRows.length ? textRows : [["—", "暂无报警", "—", "—", "—", "—"]],
      } }
    } else if (tables.length) {
      const textRows = tables.flatMap(s => s.readings.map(r => [
        r.key, r.display, (s.fields.readingMode === "sample" ? "模拟 · " : "") + STATUS_TEXT[r.status] +
          (!r.alarm && unresolved.has(alarmId(s, r.key)) ? " · 报警待恢复" :
            r.alarm && confirmed.has(alarmId(s, r.key)) ? " · 已确认" : ""),
        r.timestamp || "—",
      ]))
      next = { ...next, widgetConfig: {
        ...next.widgetConfig, textColumns: ["测点编号", "当前读数", "状态", "更新时间"],
        textRows: textRows.length ? textRows : [["—", "—", "无数据", "—"]],
      } }
    } else if (value) {
      const selected = targetReadings(value)
      const row = selected.find(r => r.alarm) ?? selected[0]
      const display = (value.fields.readingMode === "sample" ? "模拟 " : "") +
        (row?.display && row.display !== "—" ? row.display : STATUS_TEXT[row?.status ?? "missing"])
      next = {
        ...next, widgetConfig: { ...next.widgetConfig, value: display, content: display, unit: "" },
      }
    }
    return next
  })
}

export function saveReadingSettings(scene: EditableScene, edit: ReadingEdit) {
  const binding = edit.binding
  return {
    ...scene,
    nodes: scene.nodes?.map(n => {
      if (n.id !== binding.targetNodeId) return n
      const props = { ...n.props }
      if (edit.samples) props.measurementSamples = edit.samples
      else delete props.measurementSamples
      return { ...n, props }
    }),
    dataBindings: scene.dataBindings?.map(b => b.id === binding.id ? binding : b),
  }
}
