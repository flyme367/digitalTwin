import { useId, useState, type ReactNode } from "react"
import {
  AlignCenter,
  Clapperboard,
  ClipboardList,
  DraftingCompass,
  Grid2X2,
  PackagePlus,
  Route,
  SlidersHorizontal,
  Sun,
  Workflow,
  Wrench,
} from "lucide-react"
import { Button } from "@/components/ui/button"
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog"
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu"
import { Input } from "@/components/ui/input"
import type { EditableScene } from "@/lib/editorTypes"
import { isStationPoint, stationPorts } from "@/lib/twinStationGeometry"
import {
  activePipeRun,
  pipeNetworkPoints,
  pipePortChoices,
  setPipePort,
  PIPE_MAX_POINTS,
  type PipeDraft,
  type PipeRun,
} from "@/lib/twinStationPipes"
import {
  deviceMarkers,
  deviceModels,
  STATION_ENVIRONMENTS,
  type DevicePackage,
  type EnvironmentChoice,
  type EnvironmentEdit,
} from "@/lib/twinStationScene"
import type { TwinSceneNode, TwinVector3 } from "@/lib/twinSceneTypes"

export type StationTool = "pipe" | "equipment" | "device" | "position" | "tour" | "environment" | "layout" | "ledger" | "logic"

const selectClass =
  "h-8 w-full min-w-0 rounded-md border border-input bg-background px-2 text-sm text-foreground"
const formRows = "grid min-w-0 gap-3"

export function TwinStationMenu({ open }: { open: (tool: StationTool) => void }) {
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button type="button" variant="ghost" size="sm" className="h-7 shrink-0 gap-1.5 px-2 text-xs">
          <Wrench aria-hidden="true" className="size-3.5" /> 场站工具
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-44">
        <DropdownMenuItem onSelect={() => open("layout")}>
          <DraftingCompass /> 底图与布局
        </DropdownMenuItem>
        <DropdownMenuItem onSelect={() => open("pipe")}>
          <Route /> 管网绘制
        </DropdownMenuItem>
        <DropdownMenuItem onSelect={() => open("equipment")}>
          <SlidersHorizontal /> 参数化设备
        </DropdownMenuItem>
        <DropdownMenuItem onSelect={() => open("device")}>
          <PackagePlus /> 封装设备
        </DropdownMenuItem>
        <DropdownMenuItem onSelect={() => open("ledger")}>
          <ClipboardList /> 设备台账
        </DropdownMenuItem>
        <DropdownMenuItem onSelect={() => open("logic")}>
          <Workflow /> 联动与报警
        </DropdownMenuItem>
        <DropdownMenuItem onSelect={() => open("position")}>
          <Grid2X2 /> 尺寸与吸附
        </DropdownMenuItem>
        <DropdownMenuItem onSelect={() => open("tour")}>
          <Clapperboard /> 巡航时间轴
        </DropdownMenuItem>
        <DropdownMenuItem onSelect={() => open("environment")}>
          <Sun /> 环境预设
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  )
}

export function StationSelect({
  label,
  value,
  options,
  onValue,
}: {
  label: string
  value: string
  options: { id: string; label: string }[]
  onValue: (value: string) => void
}) {
  return (
    <label className="grid min-w-0 gap-1.5 text-xs font-medium">
      <span>{label}</span>
      <select className={selectClass} value={value} onChange={(e) => onValue(e.target.value)}>
        {options.map((option) => (
          <option key={option.id} value={option.id}>
            {option.label}
          </option>
        ))}
      </select>
    </label>
  )
}

export function NumberField({
  label,
  value,
  min,
  max,
  onValue,
  step = "any",
}: {
  label: string
  value: number
  min?: number
  max?: number
  onValue: (n: number) => void
  step?: number | "any"
}) {
  return (
    <label className="grid min-w-0 gap-1.5 text-xs font-medium">
      <span>{label}</span>
      <Input
        className="h-8 min-w-0 px-2"
        type="number"
        value={Number.isFinite(value) ? value : ""}
        min={min}
        max={max}
        step={step}
        onChange={(e) => onValue(e.target.valueAsNumber)}
      />
    </label>
  )
}

function AxisFields({
  point,
  title,
  onValue,
}: {
  point: TwinVector3
  title: string
  onValue: (p: TwinVector3) => void
}) {
  return (
    <div className="grid grid-cols-3 gap-2">
      {["X", "Y", "Z"].map((axis, i) => (
        <NumberField
          key={axis}
          label={title + " " + axis + "（m）"}
          value={point[i]}
          onValue={(value) => {
            const next = [...point] as TwinVector3
            next[i] = value
            onValue(next)
          }}
        />
      ))}
    </div>
  )
}

function StationDialog({
  title,
  description,
  cancel,
  submit,
  action,
  disabled,
  children,
}: {
  title: string
  description: string
  cancel: () => void
  submit: () => void
  action: string
  disabled?: boolean
  children: ReactNode
}) {
  const formId = useId()
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) cancel()
      }}
    >
      <DialogContent className="max-h-[90vh] grid-rows-[auto_minmax(0,1fr)_auto] sm:max-w-[560px]">
        <DialogHeader>
          <DialogTitle>{title}</DialogTitle>
          <DialogDescription>{description}</DialogDescription>
        </DialogHeader>
        <form
          className={formRows + " overflow-y-auto px-0.5 py-1"}
          id={formId}
          onSubmit={(event) => {
            event.preventDefault()
            if (!disabled) submit()
          }}
        >
          {children}
        </form>
        <DialogFooter>
          <Button variant="outline" type="button" onClick={cancel}>
            取消
          </Button>
          <Button type="submit" form={formId} disabled={disabled}>
            {action}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}

export function StationPipePanel({
  draft,
  nodes,
  update,
  patchRun,
  append,
  branch,
  finish,
  close,
}: {
  draft: PipeDraft
  nodes: readonly TwinSceneNode[]
  update: (patch: Partial<PipeDraft>) => void
  patchRun: (patch: Partial<PipeRun>) => void
  append: (point: TwinVector3, world?: boolean) => void
  branch: () => void
  finish: () => void
  close: () => void
}) {
  const [manual, setManual] = useState<TwinVector3>([0, 0.5, 0])
  const fieldId = useId()
  const run = activePipeRun(draft)
  if (!run) return null
  let points = run.points
  let turns = 0
  try {
    points = pipeNetworkPoints(draft.network).get(run.id) ?? points
    if (run.orthogonal && run.points.length === 2 && points.length > 2) {
      turns = points.length - 2
      points = [points[0], points[points.length - 1]]
    }
  } catch {
    /* Show the saved entries for repair. */
  }
  const isAttach = draft.attachTo !== undefined
  const choices = pipePortChoices(nodes, draft.networkId)
  const portField = (key: "startPort" | "endPort", label: string) => {
    const linked = run[key]
    const current =
      linked &&
      choices.find(
        (c) =>
          c.port.nodeId === linked.nodeId && c.port.index === linked.index && c.port.name === linked.name,
      )
    return (
      <StationSelect
        label={label}
        value={current?.id ?? (linked ? "missing" : "")}
        options={[
          { id: "", label: "自由坐标" },
          ...(linked && !current ? [{ id: "missing", label: "接口已失效 · " + linked.name }] : []),
          ...choices,
        ]}
        onValue={(id) =>
          patchRun(
            setPipePort(
              run,
              key,
              choices.find((c) => c.id === id),
            ),
          )
        }
      />
    )
  }
  return (
    // oxlint-disable-next-line jsx-a11y/no-noninteractive-element-interactions -- Keep form events away from the viewport gestures.
    <aside
      aria-label="管网绘制"
      data-gizmo-control="true"
      className="pointer-events-auto absolute bottom-3 left-3 z-30 flex max-h-[calc(100%-5rem)] w-[min(21rem,calc(100%-1.5rem))] flex-col gap-3 overflow-y-auto rounded-lg border bg-card p-3 text-card-foreground shadow-lg"
      onPointerDown={(event) => event.stopPropagation()}
      onPointerUp={(event) => event.stopPropagation()}
      onDoubleClick={(event) => event.stopPropagation()}
    >
      <div className="flex items-center justify-between gap-2">
        <h2 className="text-sm font-semibold">管网绘制</h2>
        <Button
          type="button"
          size="sm"
          variant={draft.picking ? "secondary" : "outline"}
          aria-pressed={draft.picking}
          onClick={() => update({ picking: !draft.picking })}
        >
          {draft.picking ? "暂停拾点" : "在画布拾点"}
        </Button>
      </div>
      <div className="grid grid-cols-2 gap-2">
        <label className="grid gap-1 text-xs" htmlFor={fieldId + "-network"}>
          管网名称
          <Input
            id={fieldId + "-network"}
            maxLength={80}
            className="h-8"
            value={draft.network.name}
            onChange={(event) => update({ network: { ...draft.network, name: event.target.value } })}
          />
        </label>
        <StationSelect
          label="正在编辑"
          value={run.id}
          options={draft.network.runs.map((item) => ({ id: item.id, label: item.name }))}
          onValue={(id) => update({ runId: id, attachTo: undefined, error: undefined, picking: false })}
        />
        <label className="col-span-2 grid gap-1 text-xs" htmlFor={fieldId + "-run"}>
          管线名称
          <Input
            id={fieldId + "-run"}
            maxLength={80}
            className="h-8"
            value={run.name}
            onChange={(e) => patchRun({ name: e.target.value })}
          />
        </label>
      </div>
      <div className="grid grid-cols-3 gap-2">
        <NumberField
          label="管径（m）"
          value={run.diameter}
          min={0.04}
          max={40}
          onValue={(diameter) => patchRun({ diameter })}
        />
        <NumberField
          label="弯头半径（m）"
          value={run.bend}
          min={0}
          max={40}
          onValue={(bend) => patchRun({ bend })}
        />
        <NumberField label="拾点高程（m）" value={draft.planeY} onValue={(planeY) => update({ planeY })} />
      </div>
      <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs">
        <label className="flex items-center gap-1.5">
          <input type="checkbox" checked={draft.snap} onChange={(e) => update({ snap: e.target.checked })} />
          网格 {draft.gridStep} m
        </label>
        <label className="flex items-center gap-1.5">
          <input
            type="checkbox"
            checked={run.flanges}
            onChange={(e) => patchRun({ flanges: e.target.checked })}
          />{" "}
          端部法兰
        </label>
        <label className="flex items-center gap-1.5">
          <input
            aria-label="管线颜色"
            type="color"
            className="size-6 bg-transparent"
            value={run.color}
            onChange={(e) => patchRun({ color: e.target.value })}
          />{" "}
          管色
        </label>
      </div>
      {!isAttach && (!!choices.length || run.startPort || run.endPort) && (
        <details className="rounded-md border px-2 py-1.5 text-xs" open={!!(run.startPort || run.endPort)}>
          <summary className="cursor-pointer select-none">连接设备接口</summary>
          <div className="mt-2 grid gap-2">
            {run.junction ? <span>起点已连接主管</span> : portField("startPort", "起点接口")}
            {points.length > 0 && portField("endPort", "终点接口")}
            <p className="leading-relaxed text-muted-foreground">
              选择接口会替换对应端点，端点跟随设备。改为自由坐标可解除连接。
              {run.endPort && "新增路径点会插在终点之前。"}
            </p>
          </div>
        </details>
      )}
      {points.length === 2 && (
        <div className="grid gap-1">
          <StationSelect
            label="布管方式"
            value={run.orthogonal ?? ""}
            options={[
              { id: "", label: "手动路径" },
              ...["X", "Z", "Y"].map((id) => ({ id, label: "直角布管 · " + id + " 向进出" })),
            ]}
            onValue={(value) =>
              patchRun({ orthogonal: value === "X" || value === "Y" || value === "Z" ? value : undefined })
            }
          />
          {run.orthogonal && (
            <span className="text-xs text-muted-foreground">
              自动生成 {turns} 个转角，添加中间点会切回手动路径。
            </span>
          )}
        </div>
      )}
      <p className="text-xs leading-relaxed text-muted-foreground">
        {isAttach
          ? "请点主管的直管段，起点会吸附并生成三通。"
          : "单击画布增加路径点。改变拾点高程可绘制立管。编辑坐标可精确定位。"}
      </p>
      {points.length > 0 && (
        <div className="max-h-36 space-y-1 overflow-auto" aria-label="管线坐标">
          {points.map((point, index) => (
            <div className="grid grid-cols-[1.3rem_repeat(3,minmax(0,1fr))] items-center gap-1" key={index}>
              <span className="text-right font-mono text-[11px] text-muted-foreground">{index + 1}</span>
              {["X", "Y", "Z"].map((axis, i) => (
                <Input
                  type="number"
                  step="any"
                  key={axis}
                  aria-label={`第 ${index + 1} 点 ${axis}`}
                  className="h-7 px-1.5 font-mono text-xs"
                  disabled={
                    (index === 0 && !!(run.junction || run.startPort)) ||
                    (index === points.length - 1 && !!run.endPort)
                  }
                  value={Number.isFinite(point[i]) ? Number(point[i].toFixed(5)) : ""}
                  onChange={(e) => {
                    const next = run.points.map((p, row) =>
                      row === index
                        ? (p.map((n, column) => (column === i ? e.target.valueAsNumber : n)) as TwinVector3)
                        : p,
                    )
                    patchRun({ points: next })
                  }}
                />
              ))}
            </div>
          ))}
        </div>
      )}
      <details className="rounded-md border px-2 py-1.5 text-xs">
        <summary className="cursor-pointer select-none">输入坐标点</summary>
        <div className="mt-2 space-y-2">
          <AxisFields title="场景" point={manual} onValue={setManual} />
          <Button
            type="button"
            size="sm"
            variant="outline"
            disabled={!isStationPoint(manual) || run.points.length >= PIPE_MAX_POINTS}
            onClick={() => append(manual, true)}
          >
            添加坐标点
          </Button>
        </div>
      </details>
      {draft.error && (
        <p role="alert" className="text-xs text-destructive">
          {draft.error}
        </p>
      )}
      <div className="flex flex-wrap justify-between gap-1">
        <Button size="sm" type="button" variant="ghost" onClick={close}>
          取消
        </Button>
        <Button
          size="sm"
          type="button"
          variant="outline"
          disabled={points.length === 0 || (points.length === 1 && !!run.junction)}
          onClick={() =>
            patchRun({
              points: run.points.slice(0, -1),
              endPort: undefined,
              ...(run.points.length === 1 && { startPort: undefined }),
            })
          }
        >
          撤回点
        </Button>
        <Button size="sm" type="button" variant="outline" disabled={points.length < 2} onClick={branch}>
          添加支线
        </Button>
        <Button
          size="sm"
          type="button"
          disabled={draft.network.runs.some((item) => item.points.length < 2)}
          onClick={finish}
        >
          保存管网
        </Button>
      </div>
    </aside>
  )
}

export function StationDeviceDialog({
  scene,
  selectedId,
  onClose,
  onSave,
}: {
  scene: EditableScene
  selectedId?: string
  onClose: () => void
  onSave: (options: Omit<DevicePackage, "id" | "bindingId">) => void
}) {
  const models = deviceModels(scene.nodes ?? [])
  const markers = deviceMarkers(scene)
  const [modelId, setModel] = useState(models.find((n) => n.id === selectedId)?.id ?? models[0]?.id ?? "")
  const [markerId, setMarker] = useState("")
  const [name, setName] = useState("")
  const [code, setCode] = useState("")
  const [offset, setOffset] = useState<TwinVector3>([0, 1.65, 0])
  const [reading, setReading] = useState("0.42")
  const [unit, setUnit] = useState("MPa")
  const [limit, setLimit] = useState("")
  const fieldId = useId()
  const model = models.find((n) => n.id === modelId)
  const title = name.trim() || model?.name || ""
  function save() {
    onSave({
      name: title,
      code,
      modelId,
      markerId,
      offset,
      reading,
      unit,
      upperLimit: limit,
      existingMarker: !!markerId,
    })
  }
  return (
    <StationDialog
      title="封装设备"
      description="把模型和标牌设为同一组。拖动设备组时，标牌、数据绑定和点击规则会随组保留。"
      cancel={onClose}
      submit={save}
      action="创建可复用设备"
      disabled={!model || (!markerId && (!code.trim() || !isStationPoint(offset)))}
    >
      {models.length ? (
        <StationSelect
          label="设备模型"
          value={modelId}
          onValue={setModel}
          options={models.map((node) => ({ id: node.id, label: node.name }))}
        />
      ) : (
        <p className="text-sm text-muted-foreground">
          先从「模型库 → 燃气场站」拖入一个设备，或导入独立 GLB。
        </p>
      )}
      <label className="grid gap-1.5 text-xs" htmlFor={fieldId + "-device"}>
        设备名称
        <Input
          id={fieldId + "-device"}
          maxLength={80}
          value={name}
          placeholder={model?.name}
          onChange={(e) => setName(e.target.value)}
        />
      </label>
      <StationSelect
        label="标牌"
        value={markerId}
        onValue={setMarker}
        options={[
          { id: "", label: "新建模拟测点" },
          ...markers.map((node) => ({ id: node.id, label: node.name })),
        ]}
      />
      {!markerId && (
        <>
          <div className="grid grid-cols-2 gap-3">
            <label className="grid gap-1.5 text-xs" htmlFor={fieldId + "-code"}>
              测点编号
              <Input
                id={fieldId + "-code"}
                value={code}
                maxLength={80}
                placeholder="PT-101"
                onChange={(e) => setCode(e.target.value)}
              />
            </label>
            <label className="grid gap-1.5 text-xs" htmlFor={fieldId + "-unit"}>
              单位
              <Input
                id={fieldId + "-unit"}
                value={unit}
                maxLength={20}
                onChange={(e) => setUnit(e.target.value)}
              />
            </label>
            <label className="grid gap-1.5 text-xs" htmlFor={fieldId + "-reading"}>
              模拟读数
              <Input
                id={fieldId + "-reading"}
                type="number"
                step="any"
                value={reading}
                onChange={(e) => setReading(e.target.value)}
              />
            </label>
            <label className="grid gap-1.5 text-xs" htmlFor={fieldId + "-limit"}>
              报警上限
              <Input
                id={fieldId + "-limit"}
                type="number"
                step="any"
                value={limit}
                placeholder="可留空"
                onChange={(e) => setLimit(e.target.value)}
              />
            </label>
          </div>
          <AxisFields point={offset} title="标牌偏移" onValue={setOffset} />
        </>
      )}
      <p className="text-xs text-muted-foreground">
        创建后可在「模型 → 资产库」保存选中的设备组，再拖入其他场景。
      </p>
    </StationDialog>
  )
}

export type StationPositionEdit = {
  step: number
  gridSize: number
  showGrid: boolean
  nodeId?: string
  position?: TwinVector3
  scale?: TwinVector3
  align?: { sourcePort: number; targetId: string; targetPort: number }
  addPort?: { name: string; point: TwinVector3 }
}

export function StationPositionDialog({
  scene,
  selected,
  onClose,
  onSave,
}: {
  scene: EditableScene
  selected?: TwinSceneNode
  onClose: () => void
  onSave: (edit: StationPositionEdit) => void
}) {
  const [visible, setVisible] = useState(scene.sceneSettings?.grid?.enabled ?? true)
  const [step, setStep] = useState(scene.sceneSettings?.grid?.step ?? 0.5)
  const [gridSize, setGridSize] = useState(scene.sceneSettings?.grid?.size ?? 120)
  const [position, setPosition] = useState<TwinVector3>(selected?.position ?? [0, 0, 0])
  const [scale, setScale] = useState<TwinVector3>(selected?.scale ?? [1, 1, 1])
  const [length, setLength] = useState(NaN)
  const [actual, setActual] = useState(NaN)
  const [newPort, setNewPort] = useState(false)
  const [portName, setPortName] = useState("")
  const [portPoint, setPortPoint] = useState<TwinVector3>([0, 0, 0])
  const [sourcePort, setSourcePort] = useState("0")
  const [targetId, setTargetId] = useState("")
  const [targetPort, setTargetPort] = useState("0")
  const targets = (scene.nodes ?? []).filter((n) => n.id !== selected?.id && stationPorts(n).length)
  const ownPorts = stationPorts(selected)
  const targetsPorts = stationPorts(targets.find((n) => n.id === targetId))
  const indexOptions = (nodePorts: ReturnType<typeof stationPorts>) =>
    nodePorts.map((port, index) => ({ id: String(index), label: port.name }))
  const selectedModel =
    selected?.kind === "gltfModel" || selected?.kind === "primitive" || selected?.kind === "transformGroup"
  const factor = actual / length
  function submit() {
    onSave({
      step,
      gridSize,
      showGrid: visible,
      ...(selectedModel && { nodeId: selected!.id, position, scale }),
      ...(targetId && {
        align: { sourcePort: Number(sourcePort), targetId, targetPort: Number(targetPort) },
      }),
      ...(selectedModel && newPort ? { addPort: { name: portName.trim(), point: portPoint } } : {}),
    })
  }
  return (
    <StationDialog
      title="尺寸与吸附"
      description="调整米制网格、物体坐标和缩放。启用三维变换栏中的「吸附对齐」后，拖动会使用网格步长。"
      cancel={onClose}
      action="应用尺寸与吸附"
      submit={submit}
      disabled={
        !(step >= 0.01 && step <= 1000 && gridSize >= step && gridSize <= 10000) ||
        (selectedModel && (!isStationPoint(position) || !scale.every((n) => n >= 0.001 && n <= 10000))) ||
        (newPort && (!portName.trim() || !isStationPoint(portPoint)))
      }
    >
      <div className="grid grid-cols-2 gap-3">
        <NumberField label="网格步长（m）" min={0.01} max={1000} value={step} onValue={setStep} />
        <NumberField label="网格范围（m）" min={1} max={10000} value={gridSize} onValue={setGridSize} />
      </div>
      <label className="flex items-center gap-2 text-xs">
        <input type="checkbox" checked={visible} onChange={(e) => setVisible(e.target.checked)} />{" "}
        在场景显示网格
      </label>
      {selectedModel && (
        <>
          <div className="border-t pt-2 text-sm font-medium">{selected?.name}</div>
          <AxisFields point={position} title="局部坐标" onValue={setPosition} />
          <div className="grid grid-cols-3 gap-2">
            {["X", "Y", "Z"].map((axis, i) => (
              <NumberField
                key={axis}
                label={"缩放 " + axis}
                min={0.001}
                max={10000}
                value={scale[i]}
                onValue={(value) => setScale(scale.map((n, j) => (j === i ? value : n)) as TwinVector3)}
              />
            ))}
          </div>
          <div className="rounded-md border p-2.5">
            <p className="mb-2 text-xs font-medium">按基准长度等比校准此物体</p>
            <div className="grid grid-cols-2 gap-2">
              <NumberField label="模型测得长度（m）" min={0.001} value={length} onValue={setLength} />
              <NumberField label="实测长度（m）" min={0.001} value={actual} onValue={setActual} />
            </div>
            <Button
              size="sm"
              variant="outline"
              className="mt-2"
              type="button"
              disabled={!(length > 0 && actual > 0 && Number.isFinite(factor))}
              onClick={() => {
                setScale(scale.map((n) => Number((n * factor).toPrecision(9))) as TwinVector3)
                setLength(NaN)
                setActual(NaN)
              }}
            >
              计算等比缩放
            </Button>
          </div>
          {ownPorts.length > 0 && (
            <div className="grid gap-2 rounded-md border p-2.5">
              <div className="flex items-center gap-1.5 text-xs font-medium">
                <AlignCenter className="size-3.5" /> 对齐接口位置
              </div>
              <StationSelect
                label="本物体接口"
                value={sourcePort}
                options={indexOptions(ownPorts)}
                onValue={setSourcePort}
              />
              <StationSelect
                label="目标物体"
                value={targetId}
                options={[
                  { id: "", label: "不执行对接" },
                  ...targets.map((n) => ({ id: n.id, label: n.name })),
                ]}
                onValue={(id) => {
                  setTargetId(id)
                  setTargetPort("0")
                }}
              />
              {targetId && (
                <StationSelect
                  label="目标接口"
                  value={targetPort}
                  options={indexOptions(targetsPorts)}
                  onValue={setTargetPort}
                />
              )}
            </div>
          )}
          <label className="flex items-center gap-2 text-xs">
            <input type="checkbox" checked={newPort} onChange={(e) => setNewPort(e.target.checked)} />{" "}
            添加自定义接口
          </label>
          {newPort && (
            <>
              <Input
                aria-label="接口名称"
                placeholder="接口名称"
                value={portName}
                onChange={(e) => setPortName(e.target.value)}
              />
              <AxisFields title="接口局部" point={portPoint} onValue={setPortPoint} />
            </>
          )}
        </>
      )}
    </StationDialog>
  )
}

export function StationEnvironmentDialog({
  scene,
  onClose,
  onSave,
}: {
  scene: EditableScene
  onClose: () => void
  onSave: (environment: EnvironmentEdit) => void
}) {
  const old = scene.nodes?.find((n) => n.props?.stationEnvironment === true)
  const [mode, setMode] = useState<EnvironmentChoice>("clear")
  const [landscape, setLandscape] = useState<EnvironmentEdit["landscape"]>("keep")
  const [width, setWidth] = useState(Number(old?.props?.stationTerrainWidth ?? 100))
  const [depth, setDepth] = useState(Number(old?.props?.stationTerrainDepth ?? 68))
  const [height, setHeight] = useState(old?.position?.[1] ?? 0)
  return (
    <StationDialog
      title="场站环境预设"
      description="一次设置太阳、天空、环境光、雾和阴影，也可添加草地、周界树木和远景山体。"
      cancel={onClose}
      action="应用环境"
      submit={() => onSave({ mode, landscape, width, depth, height })}
      disabled={!(width >= 10 && width <= 1000 && depth >= 10 && depth <= 1000 && Number.isFinite(height))}
    >
      <div className="grid grid-cols-2 gap-2">
        {(Object.keys(STATION_ENVIRONMENTS) as EnvironmentChoice[]).map((key) => (
          <Button
            type="button"
            className="h-auto justify-start gap-2 px-2.5 py-2"
            key={key}
            aria-pressed={key === mode}
            variant={key === mode ? "secondary" : "outline"}
            onClick={() => setMode(key)}
          >
            <span
              className="size-3.5 rounded-full border"
              style={{ background: STATION_ENVIRONMENTS[key].sky }}
            />{" "}
            {STATION_ENVIRONMENTS[key].name}
          </Button>
        ))}
      </div>
      <StationSelect
        label="地形和植被"
        value={landscape}
        options={[
          { id: "keep", label: "仅应用光照与天空" },
          { id: "replace", label: old ? "更新已有场站环境" : "添加地形、植被与远山" },
          ...(old ? [{ id: "remove", label: "移除预设的地形与植被" }] : []),
        ]}
        onValue={(value) => setLandscape(value as typeof landscape)}
      />
      {landscape === "replace" && (
        <div className="grid grid-cols-3 gap-2">
          <NumberField label="东西宽（m）" value={width} min={10} max={1000} onValue={setWidth} />
          <NumberField label="南北深（m）" value={depth} min={10} max={1000} onValue={setDepth} />
          <NumberField label="地坪高程（m）" value={height} onValue={setHeight} />
        </div>
      )}
    </StationDialog>
  )
}
