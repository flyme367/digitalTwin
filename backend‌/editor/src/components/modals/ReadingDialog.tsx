import { useEffect, useMemo, useState, type ComponentProps } from "react"
import { Plus, Trash2 } from "lucide-react"
import { ChoiceField } from "@/components/inspector/ChoiceField"
import { Button } from "@/components/ui/button"
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog"
import { Field, FieldGroup, FieldLabel } from "@/components/ui/field"
import { Input } from "@/components/ui/input"
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs"
import type { DataSourceDef } from "@/lib/api"
import type { Row } from "@/lib/data/tableParser"
import type { EditableLayer, TwinDataBinding, TwinSceneNode } from "@/lib/editorTypes"
import { resolveBindingSourceRows, resolveBindingSourceTables, resolveCoordFromRow } from "@/lib/twinDataBinding"
import { boardLayerLabels, isEditableObject } from "@/lib/twinTargets"
import {
  acceptsReadingLayer, finiteReading, measuredRows, measurementLayer, pointKey, readingDetails, readingLabel, readSamples, sampleFields, STATUS_TEXT,
  type ReadingEdit, type ReadingSample,
} from "@/lib/twinMeasurements"

const NONE = "__none__"
const CREATE = "__create_layer__"
type Pair = [string, string]

function initialSamples(node: TwinSceneNode, binding: TwinDataBinding, sourceRows: Row[]): ReadingSample[] {
  const saved = readSamples(node)
  if (saved.length) return saved
  const fields = binding.fieldMap ?? {}
  const items: Row[] = Array.isArray(node.props?.items) ? node.props.items : []
  return (sourceRows.length ? sourceRows : items).slice(0, 128).map((row, i) => {
    const key = pointKey(row, fields) || String(items[i]?.key ?? i + 1)
    const item = items.find(item => item.key === key)
    const position = sourceRows.length ? resolveCoordFromRow(row, binding, fields).vec : undefined
    return {
      name: String(row[fields.name || "name"] ?? row.name ?? key), key,
      position: String(position ?? (binding.mode === "lonLatAlt" ? item?.lonLatAlt : item?.position) ?? "0,0,0"),
      reading: String(row[fields.readingField || "reading"] ?? row.value ?? ""),
      timestamp: String(row[fields.timestampField || "timestamp"] ?? ""),
    }
  })
}

export function ReadingDialog({ node, binding, nodes, hostLayers, dataSources, onClose, onSave }: {
  node: TwinSceneNode; binding: TwinDataBinding; nodes: TwinSceneNode[]
  hostLayers: readonly EditableLayer[]; dataSources: DataSourceDef[]
  onClose: () => void; onSave: (edit: ReadingEdit) => void
}) {
  const [sourceId, setSourceId] = useState(binding.sourceId ?? "")
  const [tableId, setTableId] = useState(binding.fieldMap?.tableId ?? "")
  const availableTables = useMemo(
    () => (sourceId ? resolveBindingSourceTables(sourceId, { dataSources }) : []),
    [dataSources, sourceId],
  )
  const effectiveTableId = tableId && availableTables.some((t) => t.id === tableId || t.name === tableId)
    ? tableId
    : availableTables[0]?.id ?? tableId
  const sourceRows = useMemo(() => resolveBindingSourceRows({
    ...binding, sourceId,
    fieldMap: {
      ...(sourceId === binding.sourceId ? binding.fieldMap : {}),
      ...(effectiveTableId ? { tableId: effectiveTableId } : {}),
    },
  }, { dataSources }), [binding, dataSources, effectiveTableId, sourceId])
  const columns = useMemo(() => [...new Set(sourceRows.slice(0, 50).flatMap(row => Object.keys(row)))], [sourceRows])
  const [fields, setFields] = useState<Record<string, string>>(() => ({
    precision: "2", alarmColor: "#ff5544", alarmMode: "highlight", normalColor: "#80f4f6", readingTextSize: "14",
    key: binding.fieldMap?.["mark-key"] || columns.find(c => ["key", "id", "mark-key"].includes(c)) || "",
    readingField: columns.find(c => ["reading", "value"].includes(c)) || "",
    ...binding.fieldMap,
  }))
  const [samples, setSamples] = useState(() => initialSamples(node, binding, sourceRows))
  const [mode, setMode] = useState(fields.readingMode || (fields.readingField ? "source" : "sample"))
  const [section, setSection] = useState("data")
  const simulated = mode === "sample"
  const enabled = mode !== "off"
  const filterKey = fields.markerKeyFilter?.trim()
  const rows = simulated ? samples : filterKey ? sourceRows.filter(row => pointKey(row, fields) === filterKey) : sourceRows
  const fmt = simulated ? sampleFields(fields) : fields
  const [now, setNow] = useState(Date.now)
  useEffect(() => {
    if (!Number(fields.staleSeconds)) return
    const timer = window.setInterval(() => setNow(Date.now()), 1000)
    return () => window.clearInterval(timer)
  }, [fields.staleSeconds])
  const readings = measuredRows(rows, fmt, now)
  const set = (key: string, value: string) => setFields(old => ({
    ...old, [key]: value === NONE ? "" : value,
    ...(key === "markerKeyFilter" ? { monitorKey: value.trim() } : {}),
    ...(key === "alarmTargetId" && old.alarmTargetId !== value ? { alarmMesh: "" } : {}),
  }))
  const changeRow = (index: number, patch: Partial<ReadingSample>) => {
    const before = samples[index]?.key.trim()
    if (before && patch.key !== undefined) {
      const key = patch.key.trim()
      setFields(old => ({
        ...old,
        ...(old.markerKeyFilter === before ? { markerKeyFilter: key } : {}),
        ...(old.monitorKey === before ? { monitorKey: key } : {}),
      }))
    }
    setSamples(current => current.map((row, i) => i === index ? { ...row, ...patch } : row))
  }
  const field = (key: string, label: string, props?: ComponentProps<typeof Input>) => (
    <Field className="min-w-0 gap-1.5">
      <FieldLabel htmlFor={"read-" + key} className="text-xs">{label}</FieldLabel>
      <Input id={"read-" + key} className="h-8 text-xs" value={fields[key] ?? ""}
        onChange={e => set(key, e.target.value)} {...props} />
    </Field>
  )
  const select = (key: string, label: string, pairs: Pair[], none = "不联动") => {
    const value = fields[key]
    const missing = value && !pairs.some(([id]) => id === value)
    return <ChoiceField label={label} current={value || NONE}
      options={[[NONE, none], ...(missing ? [[value, "已失效 · " + value] as Pair] : []), ...pairs]}
      change={value => set(key, value)} />
  }
  const labels = useMemo(() => boardLayerLabels(hostLayers), [hostLayers])
  const layerPairs = (layers: readonly EditableLayer[]): Pair[] => layers.map(l => [l.id, labels.get(l.id) || l.id])
  const tables = hostLayers.filter(layer => acceptsReadingLayer("tableLayerId", layer))
  const texts = hostLayers.filter(layer => acceptsReadingLayer("valueLayerId", layer))
  const targets = nodes.filter(n => n.id !== node.id && isEditableObject(n))
  const panels = hostLayers.filter(layer => acceptsReadingLayer("alarmPanelId", layer))
  const readingTarget = fields.monitorKey
  const lower = finiteReading(fields.lowerLimit)
  const upper = finiteReading(fields.upperLimit)
  const invalidRef = (key: string, list: { id: string }[]) => !!fields[key] && !list.some(obj => obj.id === fields[key])
  const invalidDetail = !simulated && readingDetails.some(i => {
    const col = fields["detailField" + i]
    const precision = fields["detailPrecision" + i]
    return !!col && ((columns.length > 0 && !columns.includes(col)) ||
      (!!precision && !/^[0-6]$/.test(precision)))
  })
  const error =
    !enabled ? "" :
    !simulated && (!sourceId || !fields.key || !fields.readingField) ? "请选择数据源，并指定测点编号和数值字段。" :
    !simulated && !dataSources.some(s => s.id === sourceId || s.name === sourceId) ? "原数据源已失效，请重新选择。" :
    !simulated && columns.length > 0 && [fields.key, fields.readingField, fields.timestampField].some(c => c && !columns.includes(c))
      ? "预览中缺少所选字段，请检查数据列。" :
    !simulated && fields.key === fields.readingField ? "编号和读数需要选择不同的字段。" :
    !simulated && fields.stationAnchor && (fields.stationAnchor.split(/[,，]/).length !== 3 ||
      fields.stationAnchor.split(/[,，]/).some(v => finiteReading(v) === null) || !filterKey)
      ? "使用设备锚点时，请填写三个有效的局部坐标和一个测点编号。" :
    invalidDetail ? "请检查标牌中的附加字段和小数位（0 至 6）。" :
    !Number.isInteger(Number(fields.readingTextSize)) || Number(fields.readingTextSize) < 10 ||
      Number(fields.readingTextSize) > 32 ? "标牌字号应为 10 至 32 的整数。" :
    simulated && !samples.length ? "请至少添加一个测点。" :
    simulated && samples.some(s => !s.key.trim() || s.position.split(/[,，]/).length !== 3 ||
      s.position.split(/[,，]/).some(v => finiteReading(v) === null)) ? "请填写测点编号和三个有效坐标。" :
    simulated && readings.some(r => r.status === "duplicate") ? "模拟表中的测点编号不能重复。" :
    simulated && samples.some(s => s.reading.trim() && finiteReading(s.reading) === null) ? "读数应为数字，留空表示无数据。" :
    !Number.isInteger(finiteReading(fields.precision)) || Number(fields.precision) < 0 || Number(fields.precision) > 6
      ? "小数位应为 0 至 6 的整数。" :
    fields.staleSeconds && (finiteReading(fields.staleSeconds) === null || Number(fields.staleSeconds) < 0)
      ? "过期秒数应为非负数。" :
    simulated && !!filterKey && !readings.some(r => r.key === filterKey) ? "模拟表没有所选测点，请检查编号。" :
    filterKey && fields.monitorKey && fields.monitorKey !== filterKey ? "触发联动的测点必须在显示范围内。" :
    simulated && !!fields.monitorKey && !readings.some(r => r.key === fields.monitorKey) ? "触发联动的测点已移除，请重新选择。" :
    lower !== null && upper !== null && lower >= upper ? "下限应小于上限。" :
    Number(fields.staleSeconds) > 0 && !fmt.timestampField ? "请设置更新时间字段，或清空过期秒数。" :
    invalidRef("alarmTargetId", targets) || invalidRef("alarmPanelId", panels) ||
      (fields.alarmAckId !== CREATE && invalidRef("alarmAckId", panels)) ||
      (fields.alarmLogId !== CREATE && invalidRef("alarmLogId", tables)) ||
      invalidRef("valueLayerId", texts) || (fields.tableLayerId !== CREATE && invalidRef("tableLayerId", tables))
      ? "联动对象已失效，请在联动中重新选择。" :
    fields.tableLayerId && fields.tableLayerId !== CREATE && fields.tableLayerId === fields.alarmLogId
      ? "测点读数与报警记录需要使用不同表格。" :
    [fields.alarmPanelId, fields.alarmAckId].some(id => id && id !== CREATE &&
      [fields.valueLayerId, fields.tableLayerId, fields.alarmLogId].includes(id))
      ? "常驻读数与报警提示需要使用不同组件。" :
    panels.some(l => l.id === fields.alarmAckId && l.widgetConfig?.mouseThrough)
      ? "确认组件开启了鼠标穿透，请先关闭穿透或另选组件。" : ""

  function commit() {
    if (error) return
    const fm: Record<string, string> = { ...fields, readingMode: mode }
    const next: TwinDataBinding = { ...binding, fieldMap: fm }
    if (mode === "source") {
      next.sourceId = sourceId
      if (effectiveTableId) {
        fm.tableId = effectiveTableId
      } else {
        delete fm.tableId
      }
    }
    const edit: ReadingEdit = { binding: next }
    if (simulated) edit.samples = samples.map(s => ({ ...s, key: s.key.trim(), name: s.name.trim() || s.key.trim() }))
    if (simulated && fields.stationAnchor && edit.samples?.length === 1) fm.stationAnchor = edit.samples[0].position
    if (enabled) {
      for (const key of ["tableLayerId", "alarmLogId", "alarmAckId"] as const) {
        if (fields[key] !== CREATE) continue
        const layer = measurementLayer(key, crypto.randomUUID(), node.name || "测点")
        fm[key] = layer.id
        edit.newLayers = [...(edit.newLayers ?? []), layer]
      }
    } else {
      for (const key of ["alarmTargetId", "alarmPanelId", "alarmAckId", "alarmLogId", "valueLayerId", "tableLayerId"]) {
        delete fm[key]
      }
    }
    onSave(edit)
    onClose()
  }

  return (
    <Dialog open onOpenChange={v => { if (!v) onClose() }}>
      <DialogContent className="flex max-h-[92vh] flex-col gap-4 sm:max-w-3xl">
        <DialogHeader>
          <DialogTitle>测点读数与报警</DialogTitle>
          <DialogDescription>为「{node.name}」显示实时文字。关闭后恢复原有标牌样式。</DialogDescription>
        </DialogHeader>
        <FieldGroup className="min-h-0 gap-3 overflow-y-auto px-1 py-1">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <Tabs value={mode} onValueChange={v => { setMode(v); setSection("data") }}>
              <TabsList>
                <TabsTrigger value="source">使用数据源</TabsTrigger>
                <TabsTrigger value="sample">模拟输入</TabsTrigger>
                <TabsTrigger value="off">关闭</TabsTrigger>
              </TabsList>
            </Tabs>
            {enabled && <Tabs value={section} onValueChange={setSection}>
              <TabsList>
                <TabsTrigger value="data">读数与预览</TabsTrigger>
                <TabsTrigger value="label">标牌内容</TabsTrigger>
                <TabsTrigger value="targets">联动对象</TabsTrigger>
              </TabsList>
            </Tabs>}
          </div>
          {!enabled ? (
            <p className="text-sm text-muted-foreground">保存后将移除模拟数据和读数联动。已添加到看板的表格会保留。</p>
          ) : section === "data" ? <>
            <div className="grid grid-cols-3 gap-3 sm:grid-cols-5">
              {field("unit", "单位", { placeholder: "如 MPa", maxLength: 24 })}
              {field("precision", "小数位", { type: "number", min: 0, max: 6, step: 1 })}
              {field("lowerLimit", "下限", { type: "number", placeholder: "不限", step: "any" })}
              {field("upperLimit", "上限", { type: "number", placeholder: "不限", step: "any" })}
              {field("staleSeconds", "过期秒数", { type: "number", min: 0, placeholder: "不检查" })}
            </div>
            {field("markerKeyFilter", "只显示指定测点编号", { placeholder: "留空显示全部" })}
            {simulated ? (
              <p className="text-xs text-muted-foreground">模拟表单独保存在标记点中，不写回原数据源。留空模拟断数，修改读数会更新该行时间。模拟模式对外显示「模拟」。</p>
            ) : <>
              <ChoiceField label="读数数据源" current={sourceId || NONE}
                options={[[NONE, "请选择数据源"], ...dataSources.map(s => [s.id, s.name] as Pair)]}
                change={value => {
                  const nextSrc = value === NONE ? "" : value
                  setSourceId(nextSrc)
                  if (nextSrc !== sourceId) setTableId("")
                }} />
              {availableTables.length > 1 && (
                <ChoiceField label="数据表 / Sheet" current={effectiveTableId || NONE}
                  options={availableTables.map(t => [t.id, t.name || t.id] as Pair)}
                  change={value => setTableId(value === NONE ? "" : value)} />
              )}
              <p className="text-xs text-muted-foreground">数据按编号匹配，时间支持 ISO 日期、秒或毫秒时间戳。</p>
              {Object.hasOwn(fields, "stationAnchor") && <div>
                {field("stationAnchor", "设备标牌局部坐标（X, Y, Z）", { placeholder: "留空使用数据源中的坐标" })}
                <p className="mt-1 text-xs text-muted-foreground">使用局部坐标时，标牌随设备移动。请填写要显示的测点编号。</p>
              </div>}
              <div className="grid grid-cols-3 gap-3">
                {field("key", "测点编号字段", { list: "reading-columns" })}
                {field("readingField", "数值字段", { list: "reading-columns" })}
                {field("timestampField", "更新时间字段", { list: "reading-columns" })}
                <datalist id="reading-columns">{columns.map(col => <option key={col} value={col}>{col}</option>)}</datalist>
              </div>
            </>}
            <div className="max-h-[38vh] min-h-20 shrink-0 overflow-auto rounded-md border text-xs">
              {simulated && <div className="sticky top-0 z-10 grid grid-cols-[1fr_1fr_1.6fr_0.85fr_1.2fr_24px] gap-2 bg-muted p-2 text-muted-foreground">
                <span>测点编号</span><span>显示名称</span><span>{binding.mode === "space" ? "坐标 X, Y, Z" : "经度, 纬度, 高度"}</span>
                <span>模拟读数</span><span>预览</span>
              </div>}
              {readings.slice(0, 128).map((r, i) => {
                const s = samples[i]
                const preview = <span className={r.alarm ? "text-destructive" : "text-foreground"}>
                  {r.display}<span className="block text-[11px]">{STATUS_TEXT[r.status]}</span>
                </span>
                if (!simulated || !s) return (
                  <div className="grid grid-cols-4 items-center gap-2 border-b px-3 py-2" key={i}>
                    <span>{r.key || "缺少编号"}</span><span>{r.name}</span>{preview}<span>{r.timestamp || "—"}</span>
                  </div>
                )
                return (
                  <div key={i} className="grid grid-cols-[1fr_1fr_1.6fr_0.85fr_1.2fr_24px] items-center gap-2 border-b p-2 last:border-0">
                    <Input className="h-8 text-xs" value={s.key} aria-label={"测点编号 " + (i + 1)}
                      onChange={e => changeRow(i, { key: e.target.value })} />
                    <Input className="h-8 text-xs" value={s.name} aria-label={"显示名称 " + (i + 1)}
                      onChange={e => changeRow(i, { name: e.target.value })} />
                    <Input className="h-8 text-xs" value={s.position} aria-label={"测点坐标 " + (i + 1)}
                      onChange={e => changeRow(i, { position: e.target.value })} />
                    <Input className="h-8 text-xs" inputMode="decimal" value={s.reading} aria-label={"模拟读数 " + (i + 1)}
                      onChange={e => changeRow(i, { reading: e.target.value, timestamp: new Date().toISOString() })} />
                    {preview}
                    <Button size="icon-xs" variant="ghost" aria-label={"移除测点 " + s.key}
                      type="button" onClick={() => setSamples(samples.filter((_, j) => i !== j))}><Trash2 /></Button>
                  </div>
                )
              })}
              {!rows.length && <p className="p-3 text-muted-foreground">暂无数据。可切换到模拟输入添加测点。</p>}
            </div>
            {simulated && <Button type="button" size="sm" variant="outline" disabled={samples.length >= 128}
              onClick={() => setSamples([...samples, { key: "", name: "", position: "0,0,0", reading: "", timestamp: "" }])}>
              <Plus data-icon="inline-start" /> 添加测点
            </Button>}
          </> : section === "label" ? <>
            <div className="grid grid-cols-3 gap-3">
              {field("readingCaption", "主读数名称", { maxLength: 24, placeholder: "留空只显示数值" })}
              {field("readingTextSize", "标牌字号", { type: "number", min: 10, max: 32, step: 1 })}
              {field("normalColor", "正常颜色", { type: "color" })}
            </div>
            {!simulated && <>
              <p className="text-xs text-muted-foreground">可再显示同一行中的三项数值。报警和表格使用主读数，过期或断数时隐藏附加项。</p>
              <datalist id="detail-columns">{columns.map(col => <option key={col} value={col}>{col}</option>)}</datalist>
              {readingDetails.map(i => (
                <div className="grid grid-cols-[1.4fr_1fr_1fr_1fr] gap-3" key={i}>
                  {field("detailField" + i, "附加字段 " + i, { list: "detail-columns", placeholder: "留空不显示" })}
                  {field("detailCaption" + i, "显示名称 " + i, { maxLength: 24, placeholder: "同字段名" })}
                  {field("detailUnit" + i, "单位 " + i, { maxLength: 24 })}
                  {field("detailPrecision" + i, "小数位 " + i, { type: "number", min: 0, max: 6, placeholder: "自动" })}
                </div>
              ))}
            </>}
            <div className="flex max-h-52 flex-wrap items-center justify-center gap-3 overflow-auto rounded-md bg-muted/60 p-3">
              {readings.slice(0, 5).map((r, i) => (
                <div key={i} className="max-w-full rounded border bg-[#041625] px-2 py-1 whitespace-pre-line break-all tabular-nums"
                  style={{ color: r.color, borderColor: r.color, fontSize: Math.min(32, Number(fields.readingTextSize) || 14) }}>
                  {readingLabel(r, simulated, rows[i], fields)}
                </div>
              ))}
              {!readings.length && <span className="text-xs text-muted-foreground">暂无可预览的测点</span>}
            </div>
          </> : <>
            <p className="text-xs text-muted-foreground">严格超过上限或低于下限时报警。无数据和过期读数单独标记。表格展示全部测点。</p>
            <div className="grid grid-cols-2 gap-3">
              {select("monitorKey", "触发联动的测点", Array.from(new Set(readings.map(r => r.key).filter(Boolean))).map(key => [key, key]), "任一测点")}
              {select("tableLayerId", "测点表格", [[CREATE, "在看板新建测点表"], ...layerPairs(tables)])}
              {select("alarmTargetId", "报警物体", targets.map(n => [n.id, n.name || n.id]))}
              <ChoiceField label="物体响应" current={fields.alarmMode} change={v => set("alarmMode", v)}
                options={[["highlight", "高亮物体或指定网格"], ["show", "只在报警时显示"]]} />
              {fields.alarmMode !== "show" && <>
                {field("alarmMesh", "网格名（可选）", { placeholder: "留空高亮整个物体" })}
                {field("alarmColor", "报警颜色", { type: "color" })}
              </>}
              {select("alarmPanelId", "报警时显示组件", layerPairs(panels))}
              {select("valueLayerId", "同步读数文本", layerPairs(texts))}
              {select("alarmAckId", "报警确认按钮", [[CREATE, "在看板新建确认按钮"], ...layerPairs(panels.filter(l => acceptsReadingLayer("alarmAckId", l)))])}
              {select("alarmLogId", "报警记录表", [[CREATE, "在看板新建报警记录表"], ...layerPairs(tables)])}
            </div>
            <p className="text-xs text-muted-foreground">当前联动范围为 {readingTarget || "全部测点"}。确认只会隐藏提示和确认按钮，读数恢复后才解除高亮。确认时间与结束时间分别记录，最多显示本次预览或发布页面中的 100 条记录，刷新页面后清空。</p>
          </>}
          {error && <p role="alert" className="text-xs text-destructive">{error}</p>}
        </FieldGroup>
        <DialogFooter>
          <Button size="sm" variant="outline" type="button" onClick={onClose}>取消</Button>
          <Button size="sm" type="button" disabled={!!error} onClick={commit}>应用到场景</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
