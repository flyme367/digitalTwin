import { parseCsvTextLocal, type Row } from "@/lib/data/tableParser"
import type { EditableScene, TwinDataBinding, TwinSceneNode } from "@/lib/editorTypes"
import type { TwinVector3 } from "@/lib/twinSceneTypes"
import { finiteReading, readSamples, readingEnabled, type ReadingSample } from "@/lib/twinMeasurements"
import { equipmentAssembly, readEquipment } from "@/lib/twinStationEquipment"
import { STATION_ASSET_PRESETS } from "@/lib/twinStationAssets"
import { deviceModels, packageDevice } from "@/lib/twinStationScene"

export type LedgerRow = {
  id: string
  name: string
  group: string
  code: string
  initial: string
  reading: string
  unit: string
  lowerLimit: string
  upperLimit: string
  modelId?: string
  markerId?: string
  binding?: TwinDataBinding
  multi?: boolean
  selected: boolean
}
export type LedgerFeed = {
  mode: "keep" | "sample" | "source"
  sourceId: string
  tableId: string
  key: string
  readingField: string
  timestampField: string
  staleSeconds: string
}
export const defaultLedgerFeed: LedgerFeed = {
  mode: "keep",
  sourceId: "",
  tableId: "",
  key: "",
  readingField: "",
  timestampField: "",
  staleSeconds: "",
}
export type LedgerColumn = "code" | "reading" | "unit" | "lowerLimit" | "upperLimit"
const headers: Record<LedgerColumn, string> = {
  code: "测点编号",
  reading: "模拟读数",
  unit: "单位",
  lowerLimit: "下限",
  upperLimit: "上限",
}
export const ledgerColumns = Object.keys(headers) as LedgerColumn[]
export const ledgerLabels = headers

export function ledgerRows(scene: EditableScene, selectedId?: string) {
  const nodes = scene.nodes ?? []
  const byId = new Map(nodes.map((n) => [n.id, n]))
  const rows: LedgerRow[] = []
  for (const binding of scene.dataBindings ?? []) {
    const marker = byId.get(binding.targetNodeId)
    const fm = binding.fieldMap ?? {}
    if (
      !marker ||
      marker.props?.locked ||
      marker.kind !== "marker" ||
      binding.mode !== "space" ||
      !readingEnabled(fm)
    )
      continue
    const parent = byId.get(marker.parentId ?? "")
    const group = parent?.props?.stationDevice ? parent : undefined
    if (group?.props?.locked) continue
    const model = group
      ? nodes.find((n) => n.parentId === group.id && (n.kind === "gltfModel" || n.kind === "primitive"))
      : undefined
    const samples = readSamples(marker)
    const items: Array<{ key: string; name?: string }> = Array.isArray(marker.props?.items)
      ? marker.props.items
      : []
    const keys = new Set<string>(
      [...items, ...samples].map((s) => String(s.key ?? "").trim()).filter(Boolean),
    )
    const codes = fm.markerKeyFilter ? [fm.markerKeyFilter] : Array.from(keys)
    const multi = codes.length > 1
    for (const code of codes) {
      const sample = samples.find((s) => s.key === code)
      const item = items.find((i) => i.key === code)
      const name = group?.name ?? marker.name
      rows.push({
        id: multi ? marker.id + "/" + code : (model?.id ?? marker.id),
        group: binding.id,
        name: multi ? name + " · " + (item?.name || sample?.name || code) : name,
        modelId: model?.id,
        markerId: marker.id,
        binding,
        multi,
        code,
        initial: code,
        reading: sample?.reading ?? "",
        unit: fm.unit ?? "",
        lowerLimit: fm.lowerLimit ?? "",
        upperLimit: fm.upperLimit ?? "",
        selected: !!selectedId && [model?.id, parent?.id, marker.id].includes(selectedId),
      })
    }
  }
  for (const model of deviceModels(nodes)) {
    rows.push({
      id: model.id,
      name: model.name,
      group: model.id,
      modelId: model.id,
      selected: model.id === selectedId,
      code: "",
      initial: "",
      reading: "",
      unit: "",
      lowerLimit: "",
      upperLimit: "",
    })
  }
  return rows
}

export function csvDocument(rows: string[][]) {
  const quote = (v: string) => {
    const value = /^\s*[=+@-]/.test(v) && finiteReading(v) === null ? "'" + v : v
    return '"' + value.replaceAll('"', '""') + '"'
  }
  return "\uFEFF" + rows.map((cells) => cells.map(quote).join(",")).join("\r\n") + "\r\n"
}
export function downloadStationCsv(filename: string, content: string) {
  const url = URL.createObjectURL(new Blob([content], { type: "text/csv;charset=utf-8" }))
  const link = document.createElement("a")
  link.href = url
  link.download = filename
  link.click()
  setTimeout(() => URL.revokeObjectURL(url), 1000)
}
export function exportLedger(rows: LedgerRow[]) {
  return csvDocument([
    ["设备ID", "设备名称", ...Object.values(headers)],
    ...rows.map((r) => [r.id, r.name, ...ledgerColumns.map((key) => r[key])]),
  ])
}

export function importLedger(rows: LedgerRow[], text: string) {
  const parsed = parseCsvTextLocal(text, ",", true, false)
  if (!parsed.columns.includes("测点编号") || !["设备ID", "设备名称"].some((c) => parsed.columns.includes(c)))
    throw Error("CSV 需有测点编号，以及设备ID或设备名称。可先导出当前台账。")
  if (new Set(parsed.columns).size !== parsed.columns.length) throw Error("CSV 有重复的列名。")
  if (!parsed.rows.length) throw Error("CSV 没有数据行。")
  const byId = new Map(rows.map((r) => [r.id, r]))
  const changes = new Map<string, LedgerRow>()
  const groups = new Set<string>()
  for (const [i, record] of parsed.rows.entries()) {
    const read = (key: string) =>
      String(record[key] ?? "")
        .trim()
        .replace(/^'(?=[=+@-])/, "")
    const id = read("设备ID"),
      name = read("设备名称")
    const matches = id ? [] : rows.filter((r) => r.name === name)
    const row = id ? byId.get(id) : matches[0]
    const line = "CSV 第 " + (i + 2) + " 行"
    if (matches.length > 1) throw Error(line + "存在重名设备，请使用设备ID。")
    if (!row) throw Error(line + "找不到设备 " + (id || name) + "。")
    if (changes.has(row.id)) throw Error(line + "重复指定了 " + row.name + "。")
    const updated = { ...row, selected: true }
    for (const column of ledgerColumns)
      if (parsed.columns.includes(headers[column])) updated[column] = read(headers[column])
    // A full template also lists buildings and unassigned models. Leave empty rows unbound.
    if (!row.binding && ledgerColumns.every((key) => !updated[key])) continue
    if (row.multi && row.initial !== updated.code) throw Error(line + "的分组测点需保留原编号。")
    changes.set(row.id, updated)
    groups.add(row.group)
  }
  if (!changes.size) throw Error("没有带测点编号的设备，请先在 CSV 中填写编号。")
  return rows.map((r) => changes.get(r.id) ?? { ...r, selected: groups.has(r.group) })
}

export function ledgerIssues(
  rows: LedgerRow[],
  feed: LedgerFeed,
  columns: string[] = [],
  sourceRows: Row[] = [],
) {
  const checked = rows.filter((r) => r.selected)
  const report = new Map<string, string>()
  const duplicates = new Set<string>()
  const codes = new Set<string>()
  const groups = new Map<string, LedgerRow>()
  const source = new Map<string, number>()
  if (feed.mode === "source") {
    for (const row of sourceRows) {
      const code = String(row[feed.key] ?? "").trim()
      source.set(code, (source.get(code) ?? 0) + 1)
    }
  }
  for (const row of rows) {
    const code = (row.selected ? row.code : row.initial).trim()
    if (codes.has(code)) duplicates.add(code)
    codes.add(code)
  }
  for (const row of checked) {
    const group = groups.get(row.group)
    const code = row.code.trim()
    const lower = finiteReading(row.lowerLimit),
      upper = finiteReading(row.upperLimit)
    const message = !code
      ? "缺少编号"
      : duplicates.has(code)
        ? "编号重复"
        : row.multi && code !== row.initial
          ? "分组编号不可变更"
          : [row.lowerLimit, row.upperLimit].some((v) => v.trim() && finiteReading(v) === null)
            ? "阈值无效"
            : lower !== null && upper !== null && lower >= upper
              ? "下限应小于上限"
              : row.reading.trim() && finiteReading(row.reading) === null
                ? "模拟读数无效"
                : group &&
                    (["unit", "lowerLimit", "upperLimit"] as const).some((key) => group[key] !== row[key])
                  ? "同标牌的单位和阈值需一致"
                  : (source.get(code) ?? 0) > 1
                    ? "来源编号重复"
                    : ""
    if (message) report.set(row.id, message)
    groups.set(row.group, row)
  }
  const ttl = finiteReading(feed.staleSeconds)
  const fields = [feed.key, feed.readingField, feed.timestampField].filter(Boolean)
  const sourceError =
    !feed.sourceId || !feed.key || !feed.readingField
      ? "请选择数据源、编号列和读数列。"
      : new Set(fields).size !== fields.length
        ? "编号、读数和时间请使用不同的字段。"
        : columns.length && fields.some((field) => !columns.includes(field))
          ? "数据表没有所选字段，请重新选择。"
          : feed.staleSeconds && (ttl === null || ttl < 0)
            ? "过期秒数不能为负数。"
            : ttl && !feed.timestampField
              ? "启用过期判断时需指定时间列。"
              : ""
  const message = !checked.length
    ? "请选择要应用的设备。"
    : feed.mode === "source" && sourceError
      ? sourceError
      : report.size
        ? checked.find((r) => report.has(r.id))!.name + " · " + report.values().next().value
        : ""
  return { message, report, source, count: checked.length }
}

function markerOffset(model: TwinSceneNode): TwinVector3 {
  const preset = STATION_ASSET_PRESETS.find(
    (p) => p.id === model.props?.presetId || p.assetUrl === model.props?.modelUrl,
  )
  const equipment = readEquipment(model)
  const h = equipment ? equipmentAssembly(equipment).size[1] : (preset?.defaultSize3D?.[1] ?? 1.5)
  return [0, Math.abs((model.scale?.[1] ?? 1) * h) + 0.65, 0]
}
export function applyLedger(scene: EditableScene, rows: LedgerRow[], feed: LedgerFeed, newId: () => string) {
  const { message } = ledgerIssues(rows, feed)
  if (message) throw Error(message)
  let next = scene
  const changes = new Map<string, LedgerRow[]>()
  for (const row of rows) {
    if (!row.selected) continue
    const group = changes.get(row.group) ?? []
    group.push(row)
    changes.set(row.group, group)
  }
  const bindingUpdates = new Map<string, TwinDataBinding>()
  const markerUpdates = new Map<string, TwinSceneNode>()
  for (const group of changes.values()) {
    const row = group[0]
    let bindingId = row.binding?.id
    if (!bindingId) {
      const model = next.nodes?.find((n) => n.id === row.modelId)
      if (!model) throw Error("设备已移除，请重新打开台账。")
      bindingId = newId()
      next = packageDevice(next, {
        id: newId(),
        modelId: model.id,
        markerId: newId(),
        bindingId,
        existingMarker: false,
        name: model.name,
        offset: markerOffset(model),
        code: row.code.trim(),
        reading: row.reading,
        unit: row.unit,
        upperLimit: row.upperLimit,
      })
    }
    const binding = next.dataBindings?.find((b) => b.id === bindingId)
    const marker = next.nodes?.find((n) => n.id === binding?.targetNodeId)
    if (!binding || !marker) throw Error("测点已移除，请重新打开台账。")
    const fm: Record<string, string> = {
      ...binding.fieldMap,
      unit: row.unit.trim(),
      lowerLimit: row.lowerLimit.trim(),
      upperLimit: row.upperLimit.trim(),
    }
    const items: Array<{ key: string; name?: string; position?: TwinVector3 }> = Array.isArray(
      marker.props?.items,
    )
      ? marker.props.items
      : []
    const samples = readSamples(marker)
    const updatedItems = [...items],
      updatedSamples = [...samples]
    for (const change of group) {
      const code = change.code.trim(),
        before = change.initial || code
      const i = items.findIndex((item) => String(item.key) === before)
      const j = samples.findIndex((sample) => sample.key === before)
      const original = items[i]
      const previous = samples[j]
      const position = original?.position ?? parseAnchor(previous?.position || fm.stationAnchor)
      const name = original?.name || previous?.name || before
      const label = name === before ? code : name
      const sample: ReadingSample = {
        key: code,
        name: label,
        position: previous?.position || position.join(","),
        reading: change.reading.trim(),
        timestamp: previous?.timestamp ?? "",
      }
      updatedItems[i < 0 ? updatedItems.length : i] = { ...original, key: code, name: label, position }
      updatedSamples[j < 0 ? updatedSamples.length : j] = sample
      if (fm.monitorKey === before) fm.monitorKey = code
      if (fm.markerKeyFilter === before) fm.markerKeyFilter = code
    }
    if (feed.mode !== "keep") {
      fm.readingMode = feed.mode
      if (feed.mode === "source") {
        Object.assign(fm, {
          tableId: feed.tableId,
          key: feed.key,
          readingField: feed.readingField,
          timestampField: feed.timestampField,
          staleSeconds: feed.staleSeconds,
        })
      } else fm.staleSeconds = ""
    }
    if (!row.binding || feed.mode === "source" || fm.stationAnchor) {
      if (row.multi) {
        fm.stationKeyScope = "items"
        delete fm.markerKeyFilter
      } else {
        fm.markerKeyFilter = row.code.trim()
        const item = updatedItems.find((item) => item.key === fm.markerKeyFilter)
        if (!fm.stationAnchor && item?.position) fm.stationAnchor = item.position.join(",")
      }
    }
    bindingUpdates.set(bindingId, {
      ...binding,
      sourceId: feed.mode === "source" ? feed.sourceId : binding.sourceId,
      fieldMap: fm,
    })
    markerUpdates.set(marker.id, {
      ...marker,
      props: { ...marker.props, items: updatedItems, measurementSamples: updatedSamples },
    })
  }
  return {
    ...next,
    nodes: next.nodes?.map((n) => markerUpdates.get(n.id) ?? n),
    dataBindings: next.dataBindings?.map((b) => bindingUpdates.get(b.id) ?? b),
  }
}

function parseAnchor(value?: string): TwinVector3 {
  const point = value?.split(/[,，]/).map(Number)
  return point?.length === 3 && point.every(Number.isFinite) ? (point as TwinVector3) : [0, 0, 0]
}
