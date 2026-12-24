import { useMemo, useState } from "react"
import { Button } from "@/components/ui/button"
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog"
import { Field, FieldContent, FieldDescription, FieldGroup, FieldLabel } from "@/components/ui/field"
import { Input } from "@/components/ui/input"
import { Select, SelectContent, SelectGroup, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select"
import { Switch } from "@/components/ui/switch"
import type { DataSourceDef } from "@/lib/api"
import { resolveBindingSourceRows } from "@/lib/twinDataBinding"
import { pointKey, readingDetails, readSamples, sampleFields } from "@/lib/twinMeasurements"
import {
  assetCandidates, assetReferenceOptions, dependencyKey, detachReadingOutputs, matchAssetReferences, withMarkerFields,
  type AssetContext, type MarkerFields, type TwinAssetBundle,
} from "@/lib/twinAssetBundle"

const labels = { source: "数据源", condition: "条件", object: "目标对象", view: "视角", sceneView: "场景视图", layer: "看板组件" }

export function TwinAssetDialog({ bundle, context, dataSources, initialName, onCancel, onInsert }: {
  bundle: TwinAssetBundle
  context: AssetContext
  dataSources: readonly DataSourceDef[]
  initialName: string
  onCancel: () => void
  onInsert: (bundle: TwinAssetBundle, name: string, includeLogic: boolean, links: Map<string, string>) => void
}) {
  const [name, setName] = useState(initialName)
  const [logic, setLogic] = useState(true)
  const [expanded, setExpanded] = useState(false)
  const [keepOutputs, setKeepOutputs] = useState(true)
  const choices = useMemo(() => assetCandidates(context), [context])
  const [links, setLinks] = useState(() => matchAssetReferences(bundle, choices))
  const [edits, setEdits] = useState(new Map<string, Partial<MarkerFields>>())
  const edited = useMemo(() => withMarkerFields(bundle, edits), [bundle, edits])
  const detached = useMemo(() => detachReadingOutputs(edited), [edited])
  const pending = keepOutputs ? edited : detached
  const missing = pending.references.filter(ref => !links.get(dependencyKey(ref.kind, ref.id)))
  const markerBindings = useMemo(() => pending.dataBindings.flatMap(binding => {
    const node = pending.nodes.find(n => n.id === binding.targetNodeId)
    if (node?.kind !== "marker") return []
    const sourceId = links.get(dependencyKey("source", binding.sourceId ?? ""))
    const fm = binding.fieldMap ?? {}
    const simulated = fm.readingMode === "sample"
    const fields = simulated ? sampleFields(fm) : fm
    const rows = simulated ? readSamples(node) : resolveBindingSourceRows({
      ...binding, sourceId, fieldMap: sourceId === binding.sourceId ? fields : undefined,
    }, { dataSources })
    const columns = new Set(rows.slice(0, 128).flatMap(row => Object.keys(row)))
    const unique = new Set(rows.map(row => pointKey(row, fields)).filter(Boolean))
    const filter = fields.markerKeyFilter?.trim()
    const inputs: [keyof MarkerFields, string, string][] = [
      ["key", "编号字段", fields.key || fields["mark-key"] || ""],
      ["coord", "复合坐标字段", fields.coord || fields["mark-location-data"] || ""],
    ]
    if (fm.readingMode === "source") {
      inputs.push(["readingField", "数值字段", fields.readingField || ""],
        ["timestampField", "时间字段", fields.timestampField || ""])
      for (const index of readingDetails) {
        const key = `detailField${index}` as const
        if (fm[key] || fields[key]) inputs.push([key, "附加字段 " + index, fields[key] || ""])
      }
    }
    const absent = columns.size ? inputs.filter(([, , v]) => v && !columns.has(v)).map(([, l]) => l) : []
    const issue = filter && rows.length && !unique.has(filter) ? "当前数据中没有该编号" :
      absent.length ? "请重新匹配" + absent.join("、") : ""
    const mesh = fm.alarmTargetId && fm.alarmMode !== "show" ? fm.alarmMesh || "" : undefined
    return [{ id: binding.id, label: node.name, simulated, inputs, columns, unique, filter, issue, mesh }]
  }), [pending, links, dataSources])
  const changeField = (id: string, field: keyof MarkerFields, value: string) =>
    setEdits(current => new Map(current).set(id, { ...current.get(id), [field]: value }))
  const [error, setError] = useState("")
  const remaining = pending.references.filter(ref => ref.kind !== "source" && ref.kind !== "condition")
  const show = pending.references.filter(ref => ref.kind === "source" || ref.kind === "condition" ||
    missing.includes(ref) || expanded)
  return (
    <Dialog open onOpenChange={open => { if (!open) onCancel() }}>
      <DialogContent className="flex max-h-[85vh] flex-col sm:max-w-xl">
        <DialogHeader>
          <DialogTitle>复用三维资产</DialogTitle>
          <DialogDescription>
            {bundle.nodes.length} 个物体 · {bundle.dataBindings.length} 条数据绑定 · {bundle.interactions.length} 条交互
          </DialogDescription>
        </DialogHeader>
        <FieldGroup className="min-h-0 gap-4 overflow-y-auto px-1 py-1">
          <Field>
            <FieldLabel htmlFor="twin-copy-name">副本名称</FieldLabel>
            <Input value={name} onChange={e => setName(e.target.value)} id="twin-copy-name" maxLength={120} />
          </Field>
          <Field orientation="horizontal">
            <FieldContent>
              <FieldLabel htmlFor="twin-copy-logic">包含绑定与交互</FieldLabel>
              <FieldDescription>关闭时仅复制物体和外观。可在插入后调整点位和字段。</FieldDescription>
            </FieldContent>
            <Switch id="twin-copy-logic" checked={logic} onCheckedChange={setLogic} />
          </Field>
          {logic && detached !== edited && (
            <Field orientation="horizontal">
              <FieldContent>
                <FieldLabel htmlFor="keep-reading-outputs">沿用测点的外部联动</FieldLabel>
                <FieldDescription>
                  {keepOutputs
                    ? "更换测点编号后，原报警物体和看板仍会响应。可展开检查或关闭此项。"
                    : "只解除外部报警物体和看板联动。保留读数、阈值、组内联动和点击动作。"}
                </FieldDescription>
              </FieldContent>
              <Switch id="keep-reading-outputs" checked={keepOutputs} onCheckedChange={setKeepOutputs} />
            </Field>
          )}
          {logic && missing.length > 0 && (
            <p role="alert" className="text-sm text-destructive">
              还有 {missing.length} 项需要重新选择。若当前项目缺少数据源，可先连接数据。
            </p>
          )}
          {logic && remaining.length > 0 && (
            <Button type="button" variant="outline" size="sm" aria-expanded={expanded}
              onClick={() => setExpanded(!expanded)}>
              {expanded ? "收起已匹配项" : `检查交互与外部目标（${remaining.length}）`}
            </Button>
          )}
          {logic && show.map(ref => {
            const key = dependencyKey(ref.kind, ref.id)
            const value = links.get(key) ?? ""
            const label = `${labels[ref.kind]} · ${ref.name}`
            return (
              <Field key={key} data-invalid={!value}>
                <FieldLabel htmlFor={key} className="truncate" title={label}>{label}</FieldLabel>
                <Select value={value} onValueChange={v => setLinks(prev => new Map(prev).set(key, v))}>
                  <SelectTrigger id={key} aria-label={label} aria-invalid={!value} className="w-full">
                    <SelectValue placeholder="选择当前项目中的引用" />
                  </SelectTrigger>
                  <SelectContent position="popper">
                    <SelectGroup>
                      {assetReferenceOptions(pending, choices, ref).map(item => (
                        <SelectItem key={item.id} value={item.id}>{item.name}</SelectItem>
                      ))}
                    </SelectGroup>
                  </SelectContent>
                </Select>
              </Field>
            )
          })}
          {logic && markerBindings.map(({ id, label, simulated, inputs, columns, unique, filter, issue, mesh }) => (
            <fieldset key={id} className="grid min-w-0 grid-cols-2 gap-3 rounded-md border p-3">
              <legend className="px-1 text-xs">{label} · {simulated ? "模拟输入" : "匹配测点"}</legend>
              {!simulated && inputs.map(([key, title, value]) => (
                <Field key={key} className="gap-1.5">
                  <FieldLabel className="text-xs" htmlFor={id + key}>{title}</FieldLabel>
                  <Input id={id + key} list={id + "-cols"} className="h-8 text-xs"
                    value={value} onChange={e => changeField(id, key, e.target.value)} />
                </Field>
              ))}
              {mesh !== undefined && (
                <Field className="col-span-2 gap-1.5">
                  <FieldLabel htmlFor={id + "-mesh"} className="text-xs">报警网格名（可选）</FieldLabel>
                  <Input id={id + "-mesh"} className="h-8 text-xs" placeholder="留空高亮整个物体"
                    value={mesh} onChange={e => changeField(id, "alarmMesh", e.target.value)} />
                  <FieldDescription className="text-xs">更换报警物体后，请核对新模型的网格名。</FieldDescription>
                </Field>
              )}
              <datalist id={id + "-cols"}>{[...columns].map(c => <option key={c} value={c}>{c}</option>)}</datalist>
              <Field className="col-span-2 gap-1.5">
                <FieldLabel htmlFor={id + "-device"} className="text-xs">只复用指定测点</FieldLabel>
                <Input id={id + "-device"} list={id + "-tags"} placeholder="留空复用全部测点"
                  className="h-8 text-xs" value={filter ?? ""}
                  onChange={e => changeField(id, "markerKeyFilter", e.target.value)} />
                <datalist id={id + "-tags"}>{[...unique].slice(0, 500).map(c => <option key={c} value={c}>{c}</option>)}</datalist>
                <FieldDescription className="text-xs">{unique.size ? "可用编号 " +
                  [...unique].slice(0, 5).join("、") + (unique.size > 5 ? " 等" : "") : "暂无预览数据，可直接填写编号。"}
                  {filter ? " 读数和报警将仅使用此测点。" : ""}</FieldDescription>
                {issue && <p role="alert" className="text-xs text-destructive">{issue}</p>}
              </Field>
            </fieldset>
          ))}
        </FieldGroup>
        {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
        <DialogFooter>
          <Button type="button" variant="outline" onClick={onCancel}>取消</Button>
          <Button type="button" disabled={!name.trim() || (logic && (missing.length > 0 || markerBindings.some(b => b.issue)))}
            onClick={() => {
              try { onInsert(pending, name.trim(), logic, links) }
              catch (cause) { setError(cause instanceof Error ? cause.message : "无法添加资产") }
            }}>添加到场景</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
