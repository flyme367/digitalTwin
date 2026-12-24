import { useEffect, useMemo, useRef, useState, type PointerEvent } from "react"
import { Crosshair, FileUp, Hand, MousePointer2, Minus, Plus, Scan, Ruler, Trash2 } from "lucide-react"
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
import { projectsApi } from "@/lib/projects"
import type { EditableScene } from "@/lib/editorTypes"
import { createStationAssetNode, STATION_ASSET_PRESETS } from "@/lib/twinStationAssets"
import { parsePlanDxf, type Drawing, type PlanPoint } from "@/lib/twinStationCad"
import {
  alignLayout,
  calibratePlan,
  checkPlanScale,
  decodePlan,
  defaultPlan,
  drawingPoint,
  layoutItem,
  layoutItems,
  planModel,
  planNode,
  planPoint,
  type LayoutEdit,
  type PlanSettings,
  type LayoutItem,
} from "@/lib/twinStationLayout"

type Plan = { drawing: Drawing; settings: PlanSettings; bitmap?: ImageBitmap }
type View = { x: number; z: number; zoom: number }
type Mode = "move" | "calibrate" | "pan" | "place"
const W = 920,
  H = 620
const digits = (v: number) => Number(v.toFixed(4))
const paper = ["#76cedf", "#e0bb78", "#9cc9fc", "#c3aaf4", "#8ae3b8", "#ff9e9d"]
function drawPlan(d: Drawing, bitmap: ImageBitmap | undefined, muted: string[] | undefined) {
  const canvas = document.createElement("canvas")
  const scale =
    d.kind === "image" ? Math.min(1, 4096 / Math.max(d.width, d.height)) : 3072 / Math.max(d.width, d.height)
  canvas.width = Math.max(1, Math.round(d.width * scale))
  canvas.height = Math.max(1, Math.round(d.height * scale))
  const ctx = canvas.getContext("2d")!
  if (bitmap) ctx.drawImage(bitmap, 0, 0, canvas.width, canvas.height)
  else {
    ctx.fillStyle = "#142538"
    ctx.fillRect(0, 0, canvas.width, canvas.height)
    const colors = new Map<string, string>()
    const hidden = new Set(muted)
    ctx.lineWidth = 4
    for (const { layer, points, text, height } of d.paths) {
      if (!colors.has(layer)) colors.set(layer, paper[colors.size % paper.length])
      if (hidden.has(layer) || !points.length) continue
      ctx.strokeStyle = ctx.fillStyle = colors.get(layer)!
      ctx.beginPath()
      for (const [x, y] of points) ctx.lineTo(x * scale, y * scale)
      ctx.stroke()
      if (text) {
        ctx.font = Math.min(160, Math.max(24, (height || 0) * scale)) + "px sans-serif"
        ctx.fillText(text, points[0][0] * scale, points[0][1] * scale)
      }
    }
  }
  return canvas
}

async function loadPlan(file: File): Promise<Plan> {
  if (file.size > 20 * 1024 ** 2) throw Error("单张底图最大支持 20 MB。")
  if (/\.dwg$/i.test(file.name)) throw Error("请将 DWG 另存为 ASCII DXF，再选择图纸。")
  if (/\.dxf$/i.test(file.name)) {
    const bytes = await file.arrayBuffer()
    let text = new TextDecoder().decode(bytes)
    if (text.includes("�")) text = new TextDecoder("gb18030").decode(bytes)
    const drawing = parsePlanDxf(text, file.name)
    const scale =
      drawing.metres * Math.max(drawing.width, drawing.height) > 100000
        ? 100 / Math.max(drawing.width, drawing.height)
        : drawing.metres
    return { drawing, settings: { ...defaultPlan, scale } }
  }
  if (!/\.(png|jpe?g|webp)$/i.test(file.name)) throw Error("请选择 DXF、PNG、JPG 或 WebP 文件。")
  const bitmap = await createImageBitmap(file)
  const { width, height } = bitmap
  if (width * height > 60_000_000) {
    bitmap.close()
    throw Error("图片超过 6000 万像素，请缩小后导入。")
  }
  const drawing: Drawing = {
    kind: "image",
    width,
    height,
    paths: [],
    metres: 1,
    unit: "像素，请标定",
    skipped: 0,
    name: file.name,
  }
  return { drawing, settings: { ...defaultPlan, scale: 100 / width }, bitmap }
}

function fitView(plan: Plan | undefined, items: LayoutItem[], all = false): View {
  const points: PlanPoint[] = []
  if (plan) {
    const { drawing: d, settings: s } = plan
    for (const x of [0, d.width]) for (const y of [0, d.height]) points.push(drawingPoint(d, s, [x, y]))
  }
  if (!plan || all)
    for (const n of items)
      points.push([n.x - n.width / 2, n.z - n.depth / 2], [n.x + n.width / 2, n.z + n.depth / 2])
  if (!points.length) return { x: 0, z: 0, zoom: 8 }
  const xs = points.map((p) => p[0]),
    zs = points.map((p) => p[1])
  const left = Math.min(...xs),
    right = Math.max(...xs),
    front = Math.min(...zs),
    back = Math.max(...zs)
  return {
    x: (left + right) / 2,
    z: (front + back) / 2,
    zoom: Math.min((W - 108) / Math.max(1, right - left), (H - 108) / Math.max(1, back - front)),
  }
}
const screen = (view: View, [x, z]: PlanPoint): PlanPoint => [
  (x - view.x) * view.zoom + W / 2,
  (z - view.z) * view.zoom + H / 2,
]
const ground = (view: View, [x, z]: PlanPoint): PlanPoint => [
  (x - W / 2) / view.zoom + view.x,
  (z - H / 2) / view.zoom + view.z,
]
function mousePoint(e: PointerEvent<HTMLCanvasElement>): PlanPoint {
  const box = e.currentTarget.getBoundingClientRect()
  return [((e.clientX - box.left) * W) / box.width, ((e.clientY - box.top) * H) / box.height]
}

function drawMap(
  ctx: CanvasRenderingContext2D,
  view: View,
  plan: Plan | undefined,
  image: HTMLCanvasElement | undefined,
  items: LayoutItem[],
  ids: string[],
  picks: PlanPoint[],
) {
  const { zoom } = view
  const [ox, oz] = screen(view, [0, 0])
  ctx.setTransform(2, 0, 0, 2, 0, 0)
  ctx.fillStyle = "#0f1925"
  ctx.fillRect(0, 0, W, H)
  const grid = Math.pow(10, Math.ceil(Math.log10(24 / zoom)))
  const g = grid * zoom
  ctx.lineWidth = 1
  ctx.strokeStyle = "#26384b"
  ctx.beginPath()
  for (let x = ox % g; x < W; x += g) {
    ctx.moveTo(x, 0)
    ctx.lineTo(x, H)
  }
  for (let y = oz % g; y < H; y += g) {
    ctx.moveTo(0, y)
    ctx.lineTo(W, y)
  }
  ctx.stroke()
  if (plan && image && plan.settings.visible) {
    const { drawing: d, settings: s } = plan
    const w = d.width * s.scale * zoom,
      h = d.height * s.scale * zoom
    ctx.save()
    ctx.translate(...screen(view, [s.origin[0], s.origin[2]]))
    ctx.rotate((-s.yaw * Math.PI) / 180)
    ctx.globalAlpha = s.opacity
    ctx.drawImage(image, -w / 2, -h / 2, w, h)
    ctx.strokeStyle = "#89bce5"
    ctx.lineWidth = 1
    ctx.strokeRect(-w / 2, -h / 2, w, h)
    ctx.restore()
  }
  ctx.strokeStyle = "#c1d4e660"
  ctx.lineWidth = 1
  ctx.beginPath()
  ctx.moveTo(ox - 9, oz)
  ctx.lineTo(ox + 9, oz)
  ctx.moveTo(ox, oz - 9)
  ctx.lineTo(ox, oz + 9)
  ctx.stroke()
  ctx.font = "500 15px sans-serif"
  ctx.textAlign = "center"
  ctx.textBaseline = "middle"
  const selected = new Set(ids)
  for (const n of items) {
    const [x, z] = screen(view, [n.x, n.z])
    const active = selected.has(n.id),
      color = active ? "#ffbf52" : "#5ae3d1"
    const w = Math.max(n.width * zoom, 12),
      h = Math.max(n.depth * zoom, 12)
    ctx.save()
    ctx.translate(x, z)
    ctx.rotate((-n.yaw * Math.PI) / 180)
    ctx.fillStyle = color + "30"
    ctx.strokeStyle = color
    ctx.lineWidth = active ? 3 : 1.8
    ctx.fillRect(-w / 2, -h / 2, w, h)
    ctx.strokeRect(-w / 2, -h / 2, w, h)
    ctx.fillStyle = color
    ctx.beginPath()
    ctx.arc(0, 0, 5, 0, Math.PI * 2)
    ctx.fill()
    ctx.beginPath()
    ctx.moveTo(0, -h / 2 - 6)
    ctx.lineTo(-6, -h / 2 + 4)
    ctx.lineTo(6, -h / 2 + 4)
    ctx.fill()
    ctx.restore()
    const label = n.name.length > 16 ? n.name.slice(0, 16) + "…" : n.name
    const width = ctx.measureText(label).width + 14
    ctx.fillStyle = "#081724e0"
    ctx.fillRect(x - width / 2, z + 9, width, 22)
    ctx.fillStyle = color
    ctx.fillText(label, x, z + 20)
  }
  if (plan && picks.length) {
    const projected = picks.map((p) => screen(view, drawingPoint(plan.drawing, plan.settings, p)))
    ctx.fillStyle = ctx.strokeStyle = "#fbcc54"
    ctx.lineWidth = 2
    ctx.beginPath()
    for (const p of projected) ctx.lineTo(...p)
    ctx.stroke()
    for (const p of projected) {
      ctx.beginPath()
      ctx.arc(...p, 6, 0, 2 * Math.PI)
      ctx.fill()
    }
  }
  ctx.textAlign = "left"
  ctx.font = "15px monospace"
  ctx.fillStyle = ctx.strokeStyle = "#e4f3ff"
  ctx.lineWidth = 2
  const length = g * (g < 55 ? 3 : 1)
  ctx.fillText(digits(length / zoom) + " m", 18, H - 38)
  ctx.beginPath()
  ctx.moveTo(18, H - 26)
  ctx.lineTo(18, H - 19)
  ctx.lineTo(18 + length, H - 19)
  ctx.lineTo(18 + length, H - 26)
  ctx.stroke()
  ctx.fillText("↑ −Z", W - 74, 24)
  ctx.fillText("→ +X", W - 74, 45)
}
type Props = {
  scene: EditableScene
  newId: () => string
  selectedId?: string
  onSave: (edit: LayoutEdit) => void
  onClose: () => void
}
type Drag = { from: PlanPoint; view: View; items: LayoutItem[]; ids: string[]; pan: boolean }

// Preserve incomplete typed decimals and signs without passing them into the map transform.
function NumberField({
  label,
  value,
  min,
  onValue,
}: {
  label: string
  value: number
  min?: number
  onValue: (v: number) => void
}) {
  const [draft, setDraft] = useState<string>()
  return (
    <label className="grid min-w-0 gap-1.5 text-xs font-medium">
      <span>{label}</span>
      <input
        className="h-8 min-w-0 rounded-md border border-input bg-background px-2 text-sm"
        type="number"
        step="any"
        min={min}
        value={draft ?? value}
        onBlur={() => setDraft(undefined)}
        onChange={(e) => {
          setDraft(e.target.value)
          if (Number.isFinite(e.target.valueAsNumber)) onValue(e.target.valueAsNumber)
        }}
      />
    </label>
  )
}

export default function StationLayoutDialog({ scene, newId, selectedId, onSave, onClose }: Props) {
  const original = scene.nodes?.find((n) => n.props?.stationUnderlay)
  const [items, setItems] = useState(() => layoutItems(scene))
  const [plan, setPlan] = useState<Plan>()
  const [mode, setMode] = useState<Mode>("move")
  const [picks, setPicks] = useState<PlanPoint[]>([])
  const [metres, setMetres] = useState(10)
  const [view, setView] = useState<View>(() => fitView(undefined, items))
  const [ids, setIds] = useState<string[]>(() => {
    const parent = scene.nodes?.find((n) => n.id === selectedId)?.parentId
    return items.filter((n) => n.id === selectedId || n.id === parent).map((n) => n.id)
  })
  const [step, setStep] = useState(0.5)
  const [preset, setPreset] = useState(STATION_ASSET_PRESETS.find((p) => p.id === "3d-station-eastBank")!.id)
  const [snap, setSnap] = useState(true)
  const [fit, setFit] = useState(!original)
  const [error, setError] = useState("")
  const [busy, setBusy] = useState(!!original)
  const [removed, setRemoved] = useState(false)
  const [panel, setPanel] = useState<"plan" | "items">("plan")
  const [changed, setChanged] = useState(false)
  const canvas = useRef<HTMLCanvasElement>(null)
  const drag = useRef<Drag | null>(null)
  const abort = useRef<AbortController | null>(null)
  const file = useRef<HTMLInputElement>(null)
  const layers = useMemo(() => [...new Set(plan?.drawing.paths.map((p) => p.layer))], [plan?.drawing])
  const drawing = plan?.drawing,
    bitmap = plan?.bitmap,
    muted = plan?.settings.hidden
  const vertices = useMemo(() => {
    const hidden = new Set(muted)
    return drawing?.paths.flatMap((path) => (hidden.has(path.layer) ? [] : path.points)) ?? []
  }, [drawing, muted])
  const image = useMemo(() => drawing && drawPlan(drawing, bitmap, muted), [drawing, bitmap, muted])
  const current = items.find((n) => n.id === ids[0])
  const selectMode = (next: Mode) => {
    setMode(next)
    setPicks([])
    setError("")
  }
  function setSettings(patch: Partial<PlanSettings>) {
    if (plan) {
      setPlan({ ...plan, settings: { ...plan.settings, ...patch } })
      setChanged(true)
      setError("")
    }
  }
  useEffect(() => {
    if (!original) return
    const controller = new AbortController()
    async function load() {
      const url = String(original?.props?.modelUrl ?? "")
      if (!url.startsWith("/api/project-assets/") && !url.startsWith("/kits/"))
        throw Error("底图引用不可用。")
      const response = await fetch(url, { signal: controller.signal })
      if (!response.ok) throw Error("无法读取底图，请检查工程素材。")
      const { drawing, settings, png } = decodePlan(new Uint8Array(await response.arrayBuffer()))
      const bitmap = drawing.kind === "image" ? await createImageBitmap(png) : undefined
      if (controller.signal.aborted) {
        bitmap?.close()
        return
      }
      const loaded = {
        drawing,
        settings: {
          ...settings,
          origin: original?.position ?? settings.origin,
          yaw: original?.rotationDeg?.[1] ?? settings.yaw,
          visible: original?.visible !== false,
        },
        bitmap,
      }
      setPlan(loaded)
      setView(fitView(loaded, []))
    }
    void load()
      .catch((e) => {
        if (!controller.signal.aborted) setError(e instanceof Error ? e.message : "底图载入失败。")
      })
      .finally(() => {
        if (!controller.signal.aborted) setBusy(false)
      })
    return () => controller.abort()
  }, [original])
  useEffect(() => () => plan?.bitmap?.close(), [plan?.bitmap])
  useEffect(() => () => abort.current?.abort(), [])
  useEffect(() => {
    const ctx = canvas.current?.getContext("2d")
    if (ctx) drawMap(ctx, view, plan, image, items, ids, picks)
  }, [view, plan, image, items, ids, picks])
  async function choose(input: File) {
    setBusy(true)
    setError("")
    try {
      const loaded = await loadPlan(input)
      setPlan(loaded)
      setRemoved(false)
      setChanged(true)
      setFit(true)
      setView(fitView(loaded, []))
      selectMode("move")
    } catch (e) {
      setError(e instanceof Error ? e.message : "文件读取失败。")
    } finally {
      setBusy(false)
    }
  }
  function patch(id: string, values: Partial<LayoutItem>) {
    setItems((all) => all.map((n) => (n.id === id ? { ...n, ...values } : n)))
    setError("")
  }
  function snapPoint(pos: PlanPoint, calibration = false): PlanPoint {
    if (!snap) return pos
    let best = 12 / view.zoom,
      point: PlanPoint | undefined
    if (plan?.settings.visible) {
      const p = planPoint(plan.drawing, plan.settings, pos)
      const tolerance = best / plan.settings.scale
      for (const candidate of vertices) {
        const dx = candidate[0] - p[0],
          dy = candidate[1] - p[1]
        if (Math.abs(dx) > tolerance || Math.abs(dy) > tolerance) continue
        const length = Math.hypot(dx, dy) * plan.settings.scale
        if (length < best) {
          best = length
          point = candidate
        }
      }
      if (point) return drawingPoint(plan.drawing, plan.settings, point)
    }
    return calibration || !(step > 0)
      ? pos
      : (pos.map((n) => digits(Math.round(n / step) * step)) as PlanPoint)
  }
  function down(e: PointerEvent<HTMLCanvasElement>) {
    if (busy) return
    const from = mousePoint(e)
    const world = ground(view, from)
    const pan = mode === "pan" || e.button === 1
    if (!pan && mode === "calibrate" && plan) {
      const p = planPoint(plan.drawing, plan.settings, snapPoint(world, true))
      if (
        p[0] < -1e-6 ||
        p[1] < -1e-6 ||
        p[0] > plan.drawing.width + 1e-6 ||
        p[1] > plan.drawing.height + 1e-6
      ) {
        setError("请在图纸范围内取点。")
        return
      }
      setError("")
      setPicks(picks.length === 2 ? [p] : [...picks, p])
      return
    }
    if (!pan && mode === "place") {
      const [x, z] = snapPoint(world)
      const node = createStationAssetNode(newId(), preset, [x, 0, z])
      if (!node) return
      const names = new Set(items.map((n) => n.name)),
        root = node.name
      let i = 2
      while (names.has(node.name)) node.name = root + " " + i++
      setItems([...items, { ...layoutItem(node), added: node }])
      setIds([node.id])
      setPanel("items")
      selectMode("move")
      return
    }
    let next = ids
    if (!pan) {
      const hit = items
        .map((item) => ({ item, d: Math.hypot(item.x - world[0], item.z - world[1]) }))
        .filter(({ item, d }) => {
          if (d * view.zoom < 15) return true
          const a = (item.yaw * Math.PI) / 180,
            dx = world[0] - item.x,
            dz = world[1] - item.z
          return (
            Math.abs(dx * Math.cos(a) - dz * Math.sin(a)) <= item.width / 2 &&
            Math.abs(dx * Math.sin(a) + dz * Math.cos(a)) <= item.depth / 2
          )
        })
        .sort((a, b) => a.d - b.d)[0]?.item
      if (!hit) {
        setIds([])
        return
      }
      const included = ids.includes(hit.id)
      next = e.shiftKey
        ? included
          ? ids.filter((id) => id !== hit.id)
          : [...ids, hit.id]
        : included
          ? [hit.id, ...ids.filter((id) => id !== hit.id)]
          : [hit.id]
      setIds(next)
      setPanel("items")
      if (e.shiftKey) return
    }
    e.currentTarget.setPointerCapture(e.pointerId)
    drag.current = { from, view, items, ids: next, pan }
  }
  function move(e: PointerEvent<HTMLCanvasElement>) {
    const d = drag.current
    if (!d || !e.currentTarget.hasPointerCapture(e.pointerId)) return
    const p = mousePoint(e),
      dx = (p[0] - d.from[0]) / d.view.zoom,
      dz = (p[1] - d.from[1]) / d.view.zoom
    if (d.pan) {
      setView({ ...d.view, x: d.view.x - dx, z: d.view.z - dz })
      return
    }
    const first = d.items.find((n) => n.id === d.ids[0])
    if (!first) return
    const [x, z] = snapPoint([first.x + dx, first.z + dz])
    setItems(
      d.items.map((n) =>
        d.ids.includes(n.id) ? { ...n, x: digits(n.x + x - first.x), z: digits(n.z + z - first.z) } : n,
      ),
    )
  }
  async function submit() {
    if (busy || abort.current) return
    if (mode === "calibrate" && picks.length) {
      setError("请先应用标定，或切换到移动工具取消取点。")
      return
    }
    const controller = new AbortController()
    abort.current = controller
    setBusy(true)
    setError("")
    try {
      let node = removed ? undefined : original
      if (items.some((n) => ![n.x, n.z, n.yaw].every(Number.isFinite)))
        throw Error("设备坐标和朝向不能为空。")
      if (plan && changed && image) {
        if (layers.length && layers.every((layer) => plan.settings.hidden.includes(layer)))
          throw Error("请至少保留一个图纸图层。")
        const png = await new Promise<Blob>((resolve, reject) =>
          image.toBlob((blob) => (blob ? resolve(blob) : reject(Error("无法生成底图图片。"))), "image/png"),
        )
        const model = planModel(plan.drawing, plan.settings, new Uint8Array(await png.arrayBuffer()))
        const result = await projectsApi.uploadAsset(model, "station-plan.glb", { signal: controller.signal })
        node = planNode(original?.id ?? newId(), result.url, plan.drawing, plan.settings, original)
      }
      if (!controller.signal.aborted) onSave({ items, baseId: original?.id, plan: node, fit })
    } catch (e) {
      if (!controller.signal.aborted) setError(e instanceof Error ? e.message : "保存布局失败。")
    } finally {
      abort.current = null
      if (!controller.signal.aborted) setBusy(false)
    }
  }
  const s = plan?.settings,
    d = plan?.drawing
  const tool = (id: Mode, title: string, icon: React.ReactNode) => (
    <Button
      type="button"
      size="sm"
      variant={mode === id ? "secondary" : "ghost"}
      aria-pressed={mode === id}
      onClick={() => selectMode(id)}
      disabled={id === "calibrate" && !plan}
    >
      {icon}
      {title}
    </Button>
  )
  const updateZoom = (factor: number) =>
    setView((v) => ({ ...v, zoom: Math.max(0.001, Math.min(200000, v.zoom * factor)) }))
  const hint =
    mode === "place"
      ? "在图纸上单击放置设备"
      : mode === "calibrate"
        ? picks.length === 2
          ? "填写实际距离后应用标定"
          : "点击图纸选第 " + (picks.length + 1) + " 个参照点"
        : mode === "pan"
          ? "拖动平移视图"
          : "拖动设备调整位置，按住 Shift 可多选"

  function calibrate() {
    if (!d || !s || picks.length !== 2) return
    try {
      const settings = calibratePlan(d, s, picks[0], picks[1], metres)
      setSettings(settings)
      setView(fitView({ drawing: d, settings }, []))
      selectMode("move")
    } catch (e) {
      setError(e instanceof Error ? e.message : "标定失败。")
    }
  }
  const stop = () => {
    drag.current = null
  }
  const cancel = () => {
    abort.current?.abort()
    onClose()
  }
  const remove = () => {
    setRemoved(true)
    setPlan(undefined)
    setChanged(false)
    setFit(false)
    selectMode("move")
    setView(fitView(undefined, items))
  }
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) cancel()
      }}
    >
      <DialogContent className="max-h-[95vh] overflow-y-auto sm:max-w-[min(1180px,96vw)]">
        <DialogHeader>
          <DialogTitle>底图与布局</DialogTitle>
          <DialogDescription>
            在俯视图中标定比例和放置设备。X 向右，Z 向下，单位为米。应用后可整体撤销。
          </DialogDescription>
        </DialogHeader>
        <div className="grid min-w-0 gap-4 md:grid-cols-[minmax(0,1fr)_286px]">
          <div className="flex min-w-0 flex-col gap-2">
            <div className="flex flex-wrap items-center gap-1">
              {tool("move", "移动", <MousePointer2 />)}
              {tool("pan", "平移", <Hand />)}
              {tool("calibrate", "两点标定", <Ruler />)}
              <div className="ml-auto flex">
                <Button variant="ghost" size="sm" aria-label="缩小布局" onClick={() => updateZoom(0.75)}>
                  <Minus />
                </Button>
                <Button variant="ghost" size="sm" aria-label="放大布局" onClick={() => updateZoom(1 / 0.75)}>
                  <Plus />
                </Button>
                <Button variant="ghost" size="sm" onClick={() => setView(fitView(plan, items, true))}>
                  <Scan />
                  适配全部
                </Button>
              </div>
            </div>
            <canvas
              width={W * 2}
              height={H * 2}
              ref={canvas}
              aria-label="场站布局俯视图"
              onPointerDown={down}
              onPointerMove={move}
              onPointerCancel={stop}
              onLostPointerCapture={stop}
              onPointerUp={stop}
              className={
                "w-full touch-none rounded-lg border " +
                (mode === "pan"
                  ? "cursor-grab active:cursor-grabbing"
                  : mode === "move"
                    ? "cursor-move"
                    : "cursor-crosshair")
              }
            />
            <div className="flex flex-wrap items-center gap-2 text-xs">
              <span className="mr-auto text-muted-foreground">{hint}</span>
              <label className="flex items-center gap-1">
                <input type="checkbox" checked={snap} onChange={(e) => setSnap(e.target.checked)} />
                吸附端点和网格
              </label>
              <label className="flex items-center gap-1" htmlFor="station-layout-step">
                间距（m）
                <Input
                  id="station-layout-step"
                  className="h-7 w-20 px-2"
                  type="number"
                  min={0}
                  step="any"
                  value={Number.isFinite(step) ? step : ""}
                  onChange={(e) => setStep(e.target.valueAsNumber)}
                />
              </label>
            </div>
            {mode === "calibrate" && (
              <div className="flex flex-wrap items-end gap-3 rounded-md border p-2">
                <div className="w-40">
                  <NumberField label="实际距离（m）" value={metres} min={0} onValue={setMetres} />
                </div>
                <Button size="sm" disabled={picks.length !== 2} onClick={calibrate}>
                  应用标定
                </Button>
                <Button size="sm" variant="ghost" onClick={() => selectMode("calibrate")}>
                  重新取点
                </Button>
                <span className="mb-2 text-xs text-muted-foreground">固定第一个点，按实际距离缩放。</span>
              </div>
            )}
          </div>
          <div className="flex min-w-0 flex-col gap-3 border-l pl-4 text-xs">
            <div className="grid grid-cols-2 gap-1 rounded-lg bg-muted p-1">
              {(["plan", "items"] as const).map((key) => (
                <Button
                  key={key}
                  variant={panel === key ? "outline" : "ghost"}
                  size="sm"
                  aria-pressed={panel === key}
                  onClick={() => setPanel(key)}
                >
                  {key === "plan" ? "底图设置" : "设备布局"}
                </Button>
              ))}
            </div>
            {panel === "plan" ? (
              <>
                <input
                  ref={file}
                  aria-label="选择底图文件"
                  type="file"
                  className="hidden"
                  accept=".dxf,.dwg,.png,.jpg,.jpeg,.webp"
                  onChange={(e) => {
                    const f = e.target.files?.[0]
                    e.target.value = ""
                    if (f) void choose(f)
                  }}
                />
                <Button size="sm" variant="outline" disabled={busy} onClick={() => file.current?.click()}>
                  <FileUp />
                  {d ? "替换底图" : "导入底图"}
                </Button>
                <div className="text-muted-foreground leading-5">
                  支持 ASCII DXF、PNG、JPG 和 WebP，最大 20 MB。DWG 请先转存为 DXF。
                  <a
                    href="/kits/station-authoring/layout-example.dxf"
                    download
                    className="ml-1 text-primary underline"
                  >
                    下载示例图
                  </a>
                </div>
                {s && d ? (
                  <>
                    <div className="rounded-md bg-muted p-2 leading-5">
                      <strong className="block truncate" title={d.name}>
                        {d.name}
                      </strong>
                      <div>
                        {d.unit} · {digits(d.width * s.scale)} × {digits(d.height * s.scale)} m
                      </div>
                      {d.skipped > 0 && <div>已略过 {d.skipped} 个不支持的图元。</div>}
                    </div>
                    <div className="grid grid-cols-2 gap-2">
                      <NumberField
                        label="图纸宽度（m）"
                        value={digits(s.scale * d.width)}
                        min={0}
                        onValue={(v) => {
                          const scale = v / d.width
                          try {
                            checkPlanScale(d, scale)
                            setSettings({ scale })
                            setView(fitView({ drawing: d, settings: { ...s, scale } }, []))
                          } catch (e) {
                            setError(e instanceof Error ? e.message : "宽度无效。")
                          }
                        }}
                      />
                      <NumberField
                        label="旋转（°）"
                        value={s.yaw}
                        onValue={(v) => {
                          if (Number.isFinite(v)) setSettings({ yaw: v })
                        }}
                      />
                      {["中心 X", "标高 Y", "中心 Z"].map((label, i) => (
                        <NumberField
                          key={label}
                          label={label}
                          value={digits(s.origin[i])}
                          onValue={(v) => {
                            if (!Number.isFinite(v)) return
                            const origin: PlanSettings["origin"] = [...s.origin]
                            origin[i] = v
                            setSettings({ origin })
                          }}
                        />
                      ))}
                      <label className="mt-4 flex items-center gap-2">
                        <input
                          type="checkbox"
                          checked={s.visible}
                          onChange={(e) => setSettings({ visible: e.target.checked })}
                        />
                        显示底图
                      </label>
                    </div>
                    <label className="flex items-center gap-2">
                      不透明度
                      <input
                        type="range"
                        min={1}
                        max={100}
                        value={Math.round(s.opacity * 100)}
                        onChange={(e) => setSettings({ opacity: e.target.valueAsNumber / 100 })}
                      />
                      {Math.round(s.opacity * 100)}%
                    </label>
                    {layers.length > 0 && (
                      <div>
                        <div className="mb-2 font-medium">图纸图层</div>
                        <div className="grid max-h-28 gap-2 overflow-y-auto rounded-md border p-2">
                          {layers.map((layer) => (
                            <label className="flex min-w-0 items-center gap-2" key={layer}>
                              <input
                                type="checkbox"
                                checked={!s.hidden.includes(layer)}
                                onChange={(e) =>
                                  setSettings({
                                    hidden: e.target.checked
                                      ? s.hidden.filter((x) => x !== layer)
                                      : [...s.hidden, layer],
                                  })
                                }
                              />
                              <span className="truncate">{layer}</span>
                            </label>
                          ))}
                        </div>
                      </div>
                    )}
                  </>
                ) : (
                  <p className="text-muted-foreground leading-5">
                    可先在「设备布局」中放置设备。导入图纸后，确认单位或用两个已知点标定实际距离。
                  </p>
                )}
                {(d || (original && !removed)) && (
                  <Button
                    variant="ghost"
                    size="sm"
                    className="text-destructive"
                    disabled={busy}
                    onClick={remove}
                  >
                    <Trash2 />
                    移除底图
                  </Button>
                )}
              </>
            ) : (
              <>
                <StationSelect
                  label="场站模型"
                  value={preset}
                  options={STATION_ASSET_PRESETS.map((p) => ({ id: p.id, label: p.name }))}
                  onValue={setPreset}
                />
                {tool("place", "点选放置", <Crosshair />)}
                <div className="flex items-center justify-between">
                  设备 {items.length} · 已选 {ids.length}
                  <button
                    className="text-primary underline"
                    onClick={() => setIds(ids.length === items.length ? [] : items.map((i) => i.id))}
                  >
                    {ids.length === items.length ? "清空选择" : "全选"}
                  </button>
                </div>
                <div className="flex max-h-44 min-h-20 flex-col gap-1 overflow-y-auto rounded-md border p-1">
                  {!items.length && (
                    <p className="p-2 text-muted-foreground">选择场站模型，点击「点选放置」后在左图单击。</p>
                  )}
                  {items.map((n) => (
                    <div
                      key={n.id}
                      className={
                        "flex items-center gap-2 rounded p-1.5 " + (ids.includes(n.id) ? "bg-muted" : "")
                      }
                    >
                      <input
                        type="checkbox"
                        aria-label={"选择 " + n.name}
                        checked={ids.includes(n.id)}
                        onChange={(e) =>
                          setIds(e.target.checked ? [...ids, n.id] : ids.filter((id) => id !== n.id))
                        }
                      />
                      <button
                        className="flex-1 truncate text-left"
                        title={n.name}
                        onClick={() => {
                          setIds([n.id])
                          selectMode("move")
                          setView({ ...view, x: n.x, z: n.z })
                        }}
                      >
                        {n.name}
                      </button>
                      {n.added && (
                        <button
                          aria-label={"删除 " + n.name}
                          onClick={() => {
                            setItems(items.filter((i) => i !== n))
                            setIds(ids.filter((id) => id !== n.id))
                          }}
                        >
                          <Trash2 className="size-3.5" />
                        </button>
                      )}
                    </div>
                  ))}
                </div>
                {current && (
                  <>
                    <strong className="truncate">{current.name}</strong>
                    <div className="grid grid-cols-3 gap-2">
                      {(["x", "z", "yaw"] as const).map((field, i) => (
                        <NumberField
                          key={field}
                          label={["位置 X", "位置 Z", "朝向（°）"][i]}
                          value={digits(current[field])}
                          onValue={(v) => {
                            if (Number.isFinite(v)) patch(current.id, { [field]: v })
                          }}
                        />
                      ))}
                    </div>
                  </>
                )}
                <div className="grid grid-cols-2 gap-1">
                  {[false, true].map((even) =>
                    (["x", "z"] as const).map((axis) => (
                      <Button
                        key={axis + even}
                        size="sm"
                        variant="outline"
                        disabled={ids.length < (even ? 3 : 2)}
                        onClick={() => setItems(alignLayout(items, ids, axis, even))}
                      >
                        {even ? "等距" : "对齐"} {axis.toUpperCase()}
                      </Button>
                    )),
                  )}
                </div>
                <p className="text-muted-foreground leading-5">
                  以第一个选中设备为对齐基准。等距排列保留两端设备的位置。
                </p>
              </>
            )}
          </div>
        </div>
        {error && (
          <p role="alert" className="text-xs text-destructive">
            {error}
          </p>
        )}
        <DialogFooter>
          {plan && (
            <label className="mr-auto flex items-center gap-2 text-xs">
              <input type="checkbox" checked={fit} onChange={(e) => setFit(e.target.checked)} />
              主相机适配底图
            </label>
          )}
          <Button variant="outline" onClick={cancel}>
            取消
          </Button>
          <Button disabled={busy} onClick={() => void submit()}>
            {busy ? "处理中…" : "应用布局"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
