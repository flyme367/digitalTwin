import { useMemo, useState } from "react"
import { ArrowDownToLine, ChevronRight, Plus, Trash2 } from "lucide-react"
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogDescription,
  DialogFooter,
} from "@/components/ui/dialog"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { StationSelect } from "@/components/TwinStationTools"
import type { EditableScene, EditableLayer, TwinDataBinding } from "@/lib/editorTypes"
import { boardLayerLabels, isEditableObject } from "@/lib/twinTargets"
import { readAlarmHistory, alarmAddress, type HistoryScope } from "@/lib/twinAlarmHistory"
import { resolveBindingSourceRows, type TwinDataBindingEvalContext } from "@/lib/twinDataBinding"
import { csvDocument, downloadStationCsv } from "@/lib/twinStationLedger"
import {
  measurementLayer,
  acceptsReadingLayer,
  pointKey,
  finiteReading,
  evaluateReading,
  readingEnabled,
  readSamples,
  STATUS_TEXT,
  type AlarmEvent,
  type ReadingLayerField,
} from "@/lib/twinMeasurements"
import {
  readStationRules,
  setStationRules,
  matchesStationRule,
  ruleConditions,
  ruleEffects,
  type StationRule,
} from "@/lib/twinStationRules"

const CREATE = "__new_alarm_output__"
const options = (entries: Record<string, string>) =>
  Object.entries(entries).map(([id, label]) => ({ id, label }))
const empty = { id: "", label: "不联动" }
const time = (n?: number) => (n === undefined ? "" : new Date(n).toLocaleString("zh-CN", { hour12: false }))
const headers = ["测点编号", "类型", "触发读数", "来源", "触发时间", "确认时间", "结束时间", "状态"]
const phase = (event: AlarmEvent) =>
  event.end !== undefined ? "已恢复" : event.acknowledged !== undefined ? "已确认" : "待确认"
type Scope = { projectId: string; boardId: string; slotId: string }
function History({ projectId, boardId, slotId }: Scope) {
  const [origin, setOrigin] = useState<HistoryScope>("preview")
  const [search, setSearch] = useState("")
  const [state, setState] = useState("")
  const [day, setDay] = useState("")
  const [tick, refresh] = useState(0)
  const events = useMemo(() => {
    void tick
    const rows = readAlarmHistory(projectId, origin).get(boardId) ?? []
    return rows
      .filter((e) => alarmAddress(e)?.[0] === slotId)
      .slice()
      .sort((a, b) => b.start - a.start)
  }, [origin, projectId, boardId, slotId, tick])
  const rows = events
    .filter((e) => {
      const start = new Date(e.start)
      const date = [
        start.getFullYear(),
        String(start.getMonth() + 1).padStart(2, "0"),
        String(start.getDate()).padStart(2, "0"),
      ].join("-")
      return (
        (!state || state === phase(e)) &&
        (!day || day === date) &&
        e.key.toLowerCase().includes(search.toLowerCase().trim())
      )
    })
    .map((e) => [
      e.key,
      STATUS_TEXT[e.status],
      e.display,
      e.simulated ? "模拟" : "数据源",
      time(e.start),
      time(e.acknowledged),
      time(e.end),
      phase(e),
    ])
  return (
    <div className="grid min-w-0 gap-4 py-2 text-xs">
      <div className="flex flex-wrap items-end gap-2">
        <StationSelect
          label="记录来源"
          value={origin}
          options={[
            { id: "preview", label: "编辑预览" },
            { id: "published", label: "发布运行" },
          ]}
          onValue={(v) => setOrigin(v as HistoryScope)}
        />
        <StationSelect
          label="处理状态"
          value={state}
          options={["", "待确认", "已确认", "已恢复"].map((id) => ({ id, label: id || "全部" }))}
          onValue={setState}
        />
        <Input
          aria-label="按触发日期筛选"
          type="date"
          className="h-8 w-40"
          value={day}
          onChange={(e) => setDay(e.target.value)}
        />
        <Input
          aria-label="搜索历史测点"
          placeholder="输入测点编号"
          className="h-8 w-36"
          value={search}
          onChange={(e) => setSearch(e.target.value)}
        />
        <Button size="sm" variant="outline" onClick={() => refresh((i) => i + 1)}>
          刷新
        </Button>
        <Button
          size="sm"
          className="ml-auto"
          disabled={!rows.length}
          onClick={() => downloadStationCsv("报警历史.csv", csvDocument([headers, ...rows]))}
        >
          <ArrowDownToLine />
          导出记录
        </Button>
      </div>
      <div className="min-h-56 max-h-[45vh] overflow-auto rounded-md border">
        <table className="w-full whitespace-nowrap text-left">
          <thead className="sticky top-0 bg-muted text-muted-foreground">
            <tr>
              {headers.map((h) => (
                <th key={h} className="p-2">
                  {h}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {rows.map((cells, index) => (
              <tr key={index} className="border-t">
                {cells.map((c, j) => (
                  <td key={j} className={"p-2.5 " + (j === 7 && c === "待确认" ? "text-orange-500" : "")}>
                    {c || "—"}
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
        {!rows.length && (
          <div className="mx-auto max-w-xl p-8 text-center leading-6 text-muted-foreground">
            {events.length
              ? "没有符合筛选条件的报警。"
              : "暂无记录。请在「联动规则」中开启本机历史，再进入预览或发布页触发一次越限。"}
          </div>
        )}
      </div>
      <p className="leading-5 text-muted-foreground">
        共 {rows.length} 条。仅显示本浏览器同一站点、本工程当前三维图层的记录。各看板保留未恢复的报警和最近
        100 条已恢复记录。清除站点数据会移除历史。
      </p>
    </div>
  )
}

type Props = Scope &
  Pick<TwinDataBindingEvalContext, "dataSources" | "resolvedTablesBySourceId"> & {
    scene: EditableScene
    hostLayers: EditableLayer[]
    selectedId?: string
    newId: () => string
    onClose: () => void
    onSave: (bindings: TwinDataBinding[], layers: EditableLayer[]) => void
  }
const outputs = ["alarmPanelId", "alarmAckId", "alarmLogId"] as const
const outputLabels = { alarmPanelId: "报警时显示", alarmAckId: "确认按钮", alarmLogId: "记录表格" }
type Fields = Record<string, string>
export default function StationLogicDialog({
  scene,
  hostLayers,
  selectedId,
  newId,
  onSave,
  onClose,
  dataSources,
  resolvedTablesBySourceId,
  ...scope
}: Props) {
  const nodes = scene.nodes ?? []
  const bindings = (scene.dataBindings ?? []).filter(
    (b) =>
      readingEnabled(b.fieldMap) &&
      nodes.some((n) => n.kind === "marker" && n.id === b.targetNodeId && !n.props?.locked),
  )
  const [active, setActive] = useState(() => {
    const picked = nodes.find((n) => n.id === selectedId)
    const initial =
      selectedId &&
      bindings.find(
        (b) =>
          b.targetNodeId === selectedId ||
          b.fieldMap?.alarmTargetId === selectedId ||
          nodes.some(
            (n) =>
              n.id === b.targetNodeId &&
              n.parentId &&
              (n.parentId === selectedId || n.parentId === picked?.parentId),
          ),
      )
    return initial ? initial.id : bindings[0]?.id
  })
  const [page, setPage] = useState<"logic" | "history">(bindings.length ? "logic" : "history")
  const [drafts, setDrafts] = useState<Map<string, Fields>>(() => new Map())
  const [error, setError] = useState("")
  const [probe, setProbe] = useState("")
  const [quality, setQuality] = useState("value")
  const binding = bindings.find((b) => b.id === active)
  const marker = nodes.find((n) => n.id === binding?.targetNodeId)
  const labels = boardLayerLabels(hostLayers)
  const fields: Fields = drafts.get(active) ?? binding?.fieldMap ?? {}
  const rules = readStationRules(fields)
  const targets = nodes.filter((n) => isEditableObject(n) && !n.props?.stationUnderlay)
  const targetOptions = targets.map((n) => ({ id: n.id, label: n.name }))
  const keys = (() => {
    const saved = Array.isArray(marker?.props?.items)
      ? marker.props.items.map((item) => String(item.key ?? "").trim())
      : []
    const samples = marker ? readSamples(marker).map((s) => s.key) : []
    const fm = binding?.fieldMap ?? {}
    if (fm.markerKeyFilter) return [fm.markerKeyFilter]
    const source =
      binding && fm.readingMode === "source" && fm.stationKeyScope !== "items"
        ? resolveBindingSourceRows(binding, { dataSources, resolvedTablesBySourceId }).map((row) =>
            pointKey(row, fm),
          )
        : []
    return [...new Set([...saved, ...samples, ...source].filter(Boolean))]
  })()
  function patch(next: Fields) {
    setDrafts(new Map(drafts).set(active, { ...fields, ...next }))
    setError("")
  }
  function changeRules(next: StationRule[]) {
    const copy = { ...fields }
    setStationRules(copy, next)
    setDrafts(new Map(drafts).set(active, copy))
    setError("")
  }
  function changeRule(index: number, values: Partial<StationRule>) {
    changeRules(rules.map((rule, i) => (i === index ? { ...rule, ...values } : rule)))
  }
  function add() {
    const target = fields.alarmTargetId || targetOptions.find((t) => t.id !== marker?.id)?.id || marker?.id
    if (target)
      changeRules([
        ...rules,
        { targetId: target, condition: "unavailable", effect: "highlight", color: "#f6b954" },
      ])
  }
  function candidates(field: ReadingLayerField) {
    return hostLayers.filter((layer) => acceptsReadingLayer(field, layer))
  }
  const probeReading = evaluateReading(
    { key: "试算", reading: probe },
    { ...fields, key: "key", readingField: "reading", timestampField: "", staleSeconds: "" },
    0,
  )
  if (quality === "missing" || quality === "stale" || quality === "duplicate") {
    probeReading.status = quality
    probeReading.alarm = false
    probeReading.display = "—"
  }
  const ready = quality !== "value" || finiteReading(probe) !== null
  const submit = () => {
    try {
      const layers = new Map<string, EditableLayer>()
      const updated: TwinDataBinding[] = []
      for (const original of bindings) {
        if (!drafts.has(original.id)) continue
        const fm = { ...drafts.get(original.id) }
        const owner = nodes.find((n) => n.id === original.targetNodeId)?.name || "测点"
        const high = finiteReading(fm.upperLimit),
          low = finiteReading(fm.lowerLimit)
        if ([fm.upperLimit, fm.lowerLimit].some((v) => v?.trim() && finiteReading(v) === null))
          throw Error(owner + " 的阈值应为数字。")
        if (high !== null && low !== null && low >= high) throw Error(owner + " 的下限应小于上限。")
        const extra = readStationRules(fm)
        if (
          [fm.alarmTargetId, ...extra.map((rule) => rule.targetId)].some(
            (id) => id && !targets.some((t) => t.id === id),
          )
        )
          throw Error(owner + " 的联动物体已移除。")
        if (
          extra.some(
            (r) =>
              (r.condition === "high" && high === null) ||
              (r.condition === "low" && low === null) ||
              (r.condition === "alarm" && low === null && high === null),
          )
        )
          throw Error(owner + " 请填写对应的报警阈值。")
        for (const key of outputs) {
          if (fm[key] === CREATE && key !== "alarmPanelId") {
            const layer = layers.get(key) ?? measurementLayer(key, newId(), "场站")
            layers.set(key, layer)
            fm[key] = layer.id
          } else if (fm[key] && !candidates(key).some((layer) => layer.id === fm[key]))
            throw Error(owner + " 的" + outputLabels[key] + "已不可用。")
        }
        if (fm.tableLayerId && fm.tableLayerId === fm.alarmLogId)
          throw Error("测点表与报警记录应使用不同表格。")
        if (
          [fm.alarmPanelId, fm.alarmAckId].some(
            (id) => id && [fm.tableLayerId, fm.alarmLogId, fm.valueLayerId].includes(id),
          )
        )
          throw Error("提示或确认按钮不能占用测点读数和记录表格。")
        updated.push({ ...original, fieldMap: fm })
      }
      onSave(updated, [...layers.values()])
    } catch (e) {
      setError(e instanceof Error ? e.message : "无法保存联动规则。")
    }
  }
  return (
    <Dialog
      open
      onOpenChange={(v) => {
        if (!v) onClose()
      }}
    >
      <DialogContent className="max-h-[94vh] gap-4 overflow-y-auto sm:max-w-[min(1060px,96vw)]">
        <DialogHeader>
          <DialogTitle>联动与报警</DialogTitle>
          <DialogDescription>
            根据测点状态控制三维物体和看板组件。应用后的规则会在预览和发布时运行。
          </DialogDescription>
        </DialogHeader>
        <div className="flex items-center gap-2 border-b pb-2">
          <Button
            size="sm"
            variant={page === "logic" ? "secondary" : "ghost"}
            aria-pressed={page === "logic"}
            onClick={() => setPage("logic")}
          >
            联动规则
          </Button>
          <Button
            size="sm"
            variant={page === "history" ? "secondary" : "ghost"}
            aria-pressed={page === "history"}
            onClick={() => setPage("history")}
          >
            历史报警
          </Button>
        </div>
        {page === "history" ? (
          <History {...scope} />
        ) : !binding || !marker ? (
          <p className="p-10 text-center text-sm text-muted-foreground">
            请先在「设备台账」为模型添加测点，或在标牌的数据设置中配置测点读数。
          </p>
        ) : (
          <div className="grid min-w-0 gap-4 text-xs">
            <div className="grid min-w-0 gap-3 md:grid-cols-[1.6fr_1.4fr_1fr_1fr]">
              <StationSelect
                label="测点组"
                value={active}
                options={bindings.map((b) => ({
                  id: b.id,
                  label:
                    (nodes.find((n) => n.id === b.targetNodeId)?.name || b.targetNodeId) +
                    (drafts.has(b.id) ? " · 已修改" : ""),
                }))}
                onValue={(value) => {
                  setActive(value)
                  setProbe("")
                  setQuality("value")
                  setError("")
                }}
              />
              <StationSelect
                label="监测范围"
                value={fields.monitorKey || ""}
                options={[
                  { id: "", label: "组内任一测点" },
                  ...[...new Set([...keys, fields.monitorKey].filter(Boolean))].map((id) => ({
                    id,
                    label: id,
                  })),
                ]}
                onValue={(monitorKey) => patch({ monitorKey })}
              />
              {(["lowerLimit", "upperLimit"] as const).map((key, i) => (
                <label key={key} htmlFor={"logic-" + key} className="grid gap-1.5">
                  {i ? "上限" : "下限"}
                  {fields.unit ? "（" + fields.unit + "）" : ""}
                  <Input
                    id={"logic-" + key}
                    type="number"
                    step="any"
                    placeholder="不限"
                    className="h-8"
                    value={fields[key] ?? ""}
                    onChange={(e) => patch({ [key]: e.target.value })}
                  />
                </label>
              ))}
            </div>
            <div className="grid min-w-0 gap-3 rounded-lg border bg-muted/20 p-3">
              <h3 className="font-medium">越限报警</h3>
              <div className="grid min-w-0 items-end gap-3 md:grid-cols-[2fr_1.3fr_1.5fr_90px]">
                <StationSelect
                  label="报警物体"
                  value={fields.alarmTargetId || ""}
                  options={[empty, ...targetOptions]}
                  onValue={(alarmTargetId) => patch({ alarmTargetId, alarmMesh: "" })}
                />
                <StationSelect
                  label="越限时"
                  value={fields.alarmMode || "highlight"}
                  options={[
                    { id: "highlight", label: "高亮物体" },
                    { id: "show", label: "仅报警时显示" },
                  ]}
                  onValue={(alarmMode) => patch({ alarmMode })}
                />
                <label htmlFor="logic-alarm-mesh" className="grid gap-1.5">
                  局部网格名
                  <Input
                    id="logic-alarm-mesh"
                    className="h-8"
                    disabled={!fields.alarmTargetId || fields.alarmMode === "show"}
                    value={fields.alarmMesh ?? ""}
                    placeholder="留空时作用于整体"
                    onChange={(e) => patch({ alarmMesh: e.target.value })}
                  />
                </label>
                <label className="grid gap-1.5">
                  报警颜色
                  <input
                    type="color"
                    className="h-8 w-full cursor-pointer rounded border p-1"
                    value={fields.alarmColor || "#ff634f"}
                    onChange={(e) => patch({ alarmColor: e.target.value })}
                  />
                </label>
              </div>
              <div className="grid min-w-0 gap-3 md:grid-cols-3">
                {outputs.map((key) => (
                  <StationSelect
                    key={key}
                    label={outputLabels[key]}
                    value={fields[key] || ""}
                    options={[
                      empty,
                      ...(key === "alarmPanelId"
                        ? []
                        : [{ id: CREATE, label: key === "alarmAckId" ? "新建确认按钮" : "新建报警记录表" }]),
                      ...candidates(key).map((layer) => ({
                        id: layer.id,
                        label: labels.get(layer.id) || layer.name || layer.id,
                      })),
                    ]}
                    onValue={(v) => patch({ [key]: v })}
                  />
                ))}
              </div>
              <label className="flex items-center gap-2">
                <input
                  type="checkbox"
                  checked={fields.alarmHistory === "local"}
                  onChange={(e) => patch({ alarmHistory: e.target.checked ? "local" : "" })}
                />
                在本机保留报警历史
              </label>
              <p className="leading-5 text-muted-foreground">
                确认不等于恢复。只有读数重新进入正常范围才会解除越限。预览和发布记录分开保存，关闭后停止新增本机记录。
              </p>
            </div>
            <div className="grid min-w-0 gap-3">
              <div className="flex items-center justify-between">
                <h3 className="font-medium">附加联动 · {rules.length} 条</h3>
                <Button
                  size="sm"
                  variant="outline"
                  disabled={rules.length >= 32 || !targets.length}
                  onClick={add}
                >
                  <Plus />
                  添加规则
                </Button>
              </div>
              <div className="grid max-h-52 min-w-0 gap-2 overflow-y-auto">
                {rules.map((rule, i) => (
                  <div
                    key={i}
                    className="grid min-w-0 grid-cols-[1.1fr_16px_1fr_1.7fr_52px_40px] items-end gap-2 rounded-md border p-2"
                  >
                    <StationSelect
                      label={"条件 " + (i + 1)}
                      value={rule.condition}
                      options={options(ruleConditions)}
                      onValue={(condition) =>
                        changeRule(i, { condition: condition as StationRule["condition"] })
                      }
                    />
                    <ChevronRight className="mb-2 size-4 text-muted-foreground" />
                    <StationSelect
                      label={"执行动作 " + (i + 1)}
                      value={rule.effect}
                      options={options(ruleEffects)}
                      onValue={(effect) => changeRule(i, { effect: effect as StationRule["effect"] })}
                    />
                    <StationSelect
                      label={"目标物体 " + (i + 1)}
                      value={rule.targetId}
                      options={targetOptions}
                      onValue={(targetId) => changeRule(i, { targetId })}
                    />
                    {rule.effect === "highlight" ? (
                      <input
                        type="color"
                        value={rule.color}
                        aria-label={"高亮颜色 " + (i + 1)}
                        className="h-8 w-full cursor-pointer rounded border p-1"
                        onChange={(e) => changeRule(i, { color: e.target.value })}
                      />
                    ) : (
                      <span />
                    )}
                    <Button
                      size="sm"
                      variant="ghost"
                      aria-label={"删除规则 " + (i + 1)}
                      onClick={() => changeRules(rules.filter((_, j) => j !== i))}
                    >
                      <Trash2 />
                    </Button>
                  </div>
                ))}
              </div>
              <p className="text-muted-foreground">
                满足条件时按顺序执行，同一物体的相同属性以后面的规则为准。条件消失后恢复原状态。
              </p>
            </div>
            <div className="flex min-w-0 flex-wrap items-end gap-3 rounded-md bg-muted/40 p-3">
              <StationSelect
                label="试算状态"
                value={quality}
                options={options({
                  value: "有效数值",
                  missing: "无数据",
                  stale: "已过期",
                  duplicate: "编号重复",
                })}
                onValue={setQuality}
              />
              <label htmlFor="logic-probe" className="grid w-32 gap-1.5">
                试算读数
                <Input
                  type="number"
                  step="any"
                  id="logic-probe"
                  className="h-8"
                  value={probe}
                  disabled={quality !== "value"}
                  onChange={(e) => setProbe(e.target.value)}
                />
              </label>
              <output className="min-w-44 flex-1 pb-1 leading-5">
                {ready ? (
                  <>
                    <strong>{STATUS_TEXT[probeReading.status]}</strong>
                    {probeReading.alarm ? " · 触发越限报警" : ""}
                    {rules.map((r, i) =>
                      matchesStationRule(r, probeReading) ? (
                        <span key={i}>
                          {" "}
                          · 规则 {i + 1} {ruleEffects[r.effect]}「
                          {targets.find((t) => t.id === r.targetId)?.name}」
                        </span>
                      ) : null,
                    )}
                  </>
                ) : (
                  <span className="text-muted-foreground">输入读数或选择异常状态，试算不会写入历史。</span>
                )}
              </output>
            </div>
          </div>
        )}
        {error && (
          <p role="alert" className="text-xs text-destructive">
            {error}
          </p>
        )}
        <DialogFooter className="items-center">
          <span className="mr-auto text-xs text-muted-foreground">
            {drafts.size ? "已修改 " + drafts.size + " 个测点组" : ""}
          </span>
          <Button variant="outline" onClick={onClose}>
            {drafts.size ? "取消" : "关闭"}
          </Button>
          <Button disabled={!drafts.size} onClick={submit}>
            应用联动
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
