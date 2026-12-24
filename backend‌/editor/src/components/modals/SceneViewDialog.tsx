import { useMemo, useState } from "react"
import { Eye, EyeOff } from "lucide-react"
import { Button } from "@/components/ui/button"
import { Checkbox } from "@/components/ui/checkbox"
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog"
import { Field, FieldGroup, FieldLabel } from "@/components/ui/field"
import { Input } from "@/components/ui/input"
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select"
import { ChoiceField as Picker } from "@/components/inspector/ChoiceField"
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs"
import type { EditableLayer, InteractionRule } from "@/lib/editorTypes"
import { nodeClickRules, viewFromClickRules } from "@/lib/sceneViewCapture"
import { isEditableObject } from "@/lib/twinTargets"
import {
  sceneViewUsers, captureSceneView, captureViewNode, missingViewTargets,
  sceneViews, type SceneView, type SceneViewEdit, type ViewNode,
} from "@/lib/twinSceneViews"

export function SceneViewDialog({ layers, source, ownerSlotId, rules, editing, onClose, onCommit }: {
  layers: readonly EditableLayer[]
  source: Pick<EditableLayer, "id" | "name">
  ownerSlotId?: string
  rules: InteractionRule[]
  editing?: InteractionRule
  onClose: () => void
  onCommit: (edit: SceneViewEdit) => void
}) {
  const slots = layers.filter(l => l.twinScene?.nodes?.length && (!ownerSlotId || l.id === ownerSlotId))
  const [slotId, setSlotId] = useState(() => slots.find(l => l.id === editing?.target)?.id ?? slots[0]!.id)
  const slot = slots.find(l => l.id === slotId) ?? slots[0]!
  const [newId] = useState(() => crypto.randomUUID())
  const views = sceneViews(slot)
  const extracted = useMemo(() => viewFromClickRules(layers, slot,
    ownerSlotId ? nodeClickRules(slot, source.id, rules) : rules, source.name || "新视图", newId),
    [layers, slot, rules, ownerSlotId, source.id, source.name, newId])
  const original = views.find(v => v.id === editing?.targetStateId)
  const canExtract = !editing && extracted.ruleIds.length > 0
  const [choice, setChoice] = useState(original?.id ?? (canExtract ? "extract" : "create"))
  const [view, setView] = useState<SceneView>(() =>
    original ?? (canExtract ? extracted.view : captureSceneView(slot, source.name || "新视图", newId)))
  const [replace, setReplace] = useState(canExtract)
  const [search, setSearch] = useState("")
  const [tab, setTab] = useState("nodes")
  const nodes = useMemo(() => (slot.twinScene?.nodes ?? []).filter(isEditableObject), [slot])
  const cameras = (slot.twinScene?.cameras ?? []).flatMap(c =>
    (c.presets ?? []).map(p => ({ key: c.id + "::" + p.id, label: c.name + " · " + p.name,
      value: { cameraId: c.id, presetId: p.id, durationSec: p.durationSec ?? 1.2 } })))
  const camera = view.camera
  const invalid = missingViewTargets(layers, slot.id, view)
  const existing = views.find(v => v.id === view.id)
  const usedBy = existing ? sceneViewUsers(layers, slot, view.id) : []
  const duplicate = views.some(v => v.name === view.name.trim() && v.id !== view.id)
  const nodeMap = new Map(view.nodes.map(n => [n.id, n]))
  const panelMap = new Map(view.panels.map(p => [p.id, p]))
  const keyword = search.trim().toLowerCase()
  const objects = tab === "nodes" ? nodes : layers
  const filtered = objects.filter(o => (o.name + " " + o.id).toLowerCase().includes(keyword))
  const choose = (id: string) => {
    setChoice(id)
    setView(views.find(v => v.id === id) ??
      (id === "extract" ? extracted.view : captureSceneView(slot, source.name || "新视图", newId)))
    setReplace(canExtract && id !== "create")
    setSearch("")
  }
  const setNode = (id: string, patch?: Partial<ViewNode>) => {
    if (!patch) nodeMap.delete(id)
    else nodeMap.set(id, { ...nodeMap.get(id), id, ...patch })
    setView({ ...view, nodes: [...nodeMap.values()] })
  }
  const setPanel = (id: string, visible?: boolean) => {
    if (visible === undefined) panelMap.delete(id)
    else panelMap.set(id, { id, visible })
    setView({ ...view, panels: [...panelMap.values()] })
  }
  function commit(remove = false) {
    onCommit({ sourceId: source.id, fromNode: !!ownerSlotId, slotId: slot.id, view: { ...view, name: view.name.trim() },
      editRuleId: editing?.id, replaceRuleIds: replace ? extracted.ruleIds : [], remove })
    onClose()
  }
  return (
    <Dialog open onOpenChange={open => { if (!open) onClose() }}>
      <DialogContent className="flex max-h-[92vh] flex-col gap-4 sm:max-w-3xl">
        <DialogHeader>
          <DialogTitle>切换场景视图</DialogTitle>
          <DialogDescription>点击「{source.name}」时应用此视图。未勾选的对象保持当前状态。将地面设为「穿透」，可点选下方的管线。</DialogDescription>
        </DialogHeader>
        <FieldGroup className="min-h-0 gap-3 overflow-y-auto px-1 py-1">
          <div className="grid grid-cols-2 gap-3">
            <Picker label="三维场景" current={slot.id}
              options={slots.map((s, i) => [s.id, (i + 1) + " · " + s.name])}
              change={id => {
                const next = slots.find(s => s.id === id)!
                setSlotId(id)
                setChoice("create")
                setReplace(false)
                setView(captureSceneView(next, source.name || "新视图", newId))
              }}
            />
            <Picker label="使用视图" current={choice} change={choose} options={[
              ...(canExtract ? [["extract", "从当前点击动作生成"] as [string, string]] : []),
              ["create", "新建 · 记录编辑中的场景"], ...views.map(v => [v.id, v.name] as [string, string]),
            ]} />
            <Field className="gap-1.5">
              <FieldLabel htmlFor="view-name" className="text-xs">视图名称</FieldLabel>
              <Input id="view-name" value={view.name} className="h-8 text-xs" maxLength={80}
                onChange={e => setView({ ...view, name: e.target.value })} />
            </Field>
            <div className="flex min-w-0 items-end gap-2">
              <Picker label="相机预设" current={camera ? camera.cameraId + "::" + camera.presetId : "none"}
                options={[["none", "保持当前视角"], ...cameras.map(c => [c.key, c.label] as [string, string])]}
                change={key => setView({ ...view, camera: cameras.find(c => c.key === key)?.value })} />
              {camera && <Field className="w-20 shrink-0 gap-1.5">
                <FieldLabel htmlFor="view-duration" className="text-xs">过渡秒数</FieldLabel>
                <Input id="view-duration" type="number" min={0} max={120} step={0.1}
                  className="h-8 text-xs" value={camera.durationSec ?? 1.2}
                  onChange={e => setView({ ...view, camera: { ...camera,
                    durationSec: Math.max(0, Math.min(120, Number(e.target.value))) } })} />
              </Field>}
            </div>
          </div>
          <div className="flex items-center gap-2">
            <Tabs value={tab} onValueChange={v => { setTab(v); setSearch("") }}>
              <TabsList className="h-8">
                <TabsTrigger value="nodes" className="text-xs">物体与标牌 · {view.nodes.length}</TabsTrigger>
                <TabsTrigger value="panels" className="text-xs">看板组件 · {view.panels.length}</TabsTrigger>
              </TabsList>
            </Tabs>
            <Input className="h-8 min-w-0 flex-1 text-xs" aria-label="查找视图对象" placeholder="搜索名称或编号"
              value={search} onChange={e => setSearch(e.target.value)} />
          </div>
          <div className="max-h-[34vh] min-h-28 shrink-0 overflow-auto rounded-md border">
            <div className="sticky top-0 z-10 flex items-center gap-3 border-b bg-muted px-3 py-1.5 text-xs text-muted-foreground">
              <span className="flex-1">参与切换 · {filtered.length} 项</span>
              {tab === "nodes" && <><span className="w-24 text-center">不透明度</span><span className="w-20 text-center">鼠标点击</span><span className="w-16">高亮</span></>}
              <span>显隐</span>
            </div>
            {filtered.slice(0, 150).map(obj => {
              const id = obj.id
              const node = tab === "nodes" ? nodes.find(n => n.id === id) : undefined
              const item = nodeMap.get(id)
              const panel = panelMap.get(id)
              const active = Boolean(node ? item : panel)
              const visible = node ? item?.visible ?? (node.visible !== false) : panel?.visible ?? !("hidden" in obj && obj.hidden)
              const label = obj.name || id
              return (
                <div key={id} className="flex h-10 items-center gap-3 border-b px-3 text-xs last:border-0">
                  <Checkbox aria-label={"参与切换 " + label} checked={active} onCheckedChange={checked =>
                    node ? setNode(id, checked ? captureViewNode(node) : undefined)
                      : setPanel(id, checked ? visible : undefined)} />
                  <span className="min-w-0 flex-1 truncate" title={label + " · " + id}>{label}</span>
                  {node && <>
                    <div className="flex w-24 items-center gap-1">
                      <Input aria-label={label + " 不透明度"} disabled={!active} type="number" min={0} max={100}
                        placeholder="保持" className="h-7 text-xs" value={item?.opacity ?? ""}
                        onChange={e => setNode(id, { opacity: e.target.value === "" ? undefined : Math.max(0, Math.min(100, Number(e.target.value))) })} />
                      <span className="text-muted-foreground">%</span>
                    </div>
                    <Select disabled={!active} value={item?.selectable === undefined ? "keep" : item.selectable ? "pick" : "pass"}
                      onValueChange={value => setNode(id, { selectable: value === "keep" ? undefined : value === "pick" })}>
                      <SelectTrigger aria-label={label + " 鼠标点击"} size="sm" className="h-7 w-20 text-xs"><SelectValue /></SelectTrigger>
                      <SelectContent position="popper">
                        <SelectItem value="keep">保持</SelectItem>
                        <SelectItem value="pick">可选</SelectItem>
                        <SelectItem value="pass">穿透</SelectItem>
                      </SelectContent>
                    </Select>
                    <div className="flex w-16 items-center gap-1">
                      <Checkbox aria-label={label + " 高亮"} disabled={!active} checked={Boolean(item?.highlighted)}
                        onCheckedChange={value => setNode(id, { highlighted: value === true })} />
                      {item?.highlighted && <Input type="color" aria-label={label + " 高亮颜色"} className="size-6 p-0.5"
                        value={item.color ?? "#ffae23"} onChange={e => setNode(id, { color: e.target.value })} />}
                    </div>
                  </>}
                  <Button type="button" size="icon-xs" variant="ghost" disabled={!active}
                    aria-label={(visible ? "隐藏 " : "显示 ") + label}
                    onClick={() => node ? setNode(id, { visible: !visible }) : setPanel(id, !visible)}>
                    {visible ? <Eye /> : <EyeOff className="text-muted-foreground" />}
                  </Button>
                </div>
              )
            })}
            {filtered.length > 150 && <p className="p-2 text-xs text-muted-foreground">当前显示前 150 项，请搜索更多对象。</p>}
            {!filtered.length && <p className="p-4 text-center text-xs text-muted-foreground">没有匹配的对象</p>}
          </div>
          {canExtract && <FieldLabel className="text-xs">
            <Checkbox checked={replace} onCheckedChange={value => setReplace(value === true)} />
            用一条视图动作替换 {extracted.ruleIds.length} 条可合并的点击动作
          </FieldLabel>}
          {existing && <div className="flex items-center justify-between gap-2 text-xs text-muted-foreground">
            <span className="min-w-0 flex-1">修改会同步到 {usedBy.length} 个对象。{usedBy.slice(0, 5).join("、")}</span>
            <Button size="xs" type="button" variant="outline" onClick={() => {
              setView({ ...view, id: newId, name: view.name + " 副本" })
              setChoice("create")
            }}>另存为新视图</Button>
            {!usedBy.length && <Button size="xs" type="button" variant="outline" onClick={() => commit(true)}>删除视图</Button>}
          </div>}
          {!!invalid.length && <div className="flex items-center gap-2 text-xs text-destructive">
            <span role="alert" className="flex-1">已失效 {invalid.length} 项。{invalid.slice(0, 3).join("、")}</span>
            <Button size="xs" type="button" variant="outline" onClick={() => setView({
              ...view, nodes: view.nodes.filter(n => nodes.some(obj => obj.id === n.id)),
              panels: view.panels.filter(p => layers.some(l => l.id === p.id)),
              camera: cameras.some(c => c.key === camera?.cameraId + "::" + camera?.presetId) ? camera : undefined,
            })}>移除失效项</Button>
          </div>}
          {duplicate && <p role="alert" className="text-xs text-destructive">该场景已有同名视图，请修改名称或选择已保存的视图。</p>}
        </FieldGroup>
        <DialogFooter>
          <Button type="button" variant="outline" size="sm" onClick={onClose}>取消</Button>
          <Button type="button" size="sm" disabled={!!invalid.length || !view.name.trim() || duplicate ||
            !!slot.locked || (!view.nodes.length && !view.panels.length && !camera)}
            onClick={() => commit()}>保存并绑定</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
