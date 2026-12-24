import { useId, useState } from "react"
import { ArrowDown, ArrowUp, Camera, GripVertical, Plus, Trash2 } from "lucide-react"
import { Button } from "@/components/ui/button"
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog"
import { Input } from "@/components/ui/input"
import { StationSelect } from "@/components/TwinStationTools"
import type { EditableLayer } from "@/lib/editorTypes"
import {
  hasStationTour,
  readStationTour,
  tourChoices,
  tourTiming,
  type StationTour,
  type TourStep,
} from "@/lib/twinStationTour"
import type { TwinCameraPose } from "@/lib/twinSceneTypes"

const numberLabel = (when: number) => (Number.isFinite(when) ? when.toFixed(2) : "—")

export function StationTourDialog({
  layers,
  initialSlotId,
  initialSourceId = "",
  currentPose,
  close,
  save,
}: {
  layers: readonly EditableLayer[]
  initialSlotId?: string
  initialSourceId?: string
  currentPose?: TwinCameraPose
  close: () => void
  save: (tour: StationTour) => void
}) {
  const slots = layers.filter((l) => l.twinScene && !l.locked)
  const [tour, setTour] = useState(() =>
    readStationTour(layers, initialSlotId ?? slots[0]?.id ?? "", initialSourceId),
  )
  const [dragging, setDragging] = useState<string>()
  const [error, setError] = useState("")
  const fieldId = useId()
  const slot = slots.find((l) => l.id === tour.slotId)
  const choices = tourChoices(slot, tour.captures)
  const timing = tourTiming(tour)
  const total = Math.max(0.001, timing.at(-1)?.next ?? 0)
  const preview = tour.steps.length > 0
  const sources = layers.filter(
    (l) => !l.twinScene && !l.locked && !l.widgetConfig?.mouseThrough &&
      (!l.hidden || hasStationTour(l, tour.slotId)),
  )
  function load(slotId: string, sourceId: string) {
    setError("")
    setTour(readStationTour(layers, slotId, sourceId))
  }
  function patchStep(id: string, patch: Partial<TourStep>) {
    setError("")
    setTour((old) => ({
      ...old,
      steps: old.steps.map((step) => (step.id === id ? { ...step, ...patch } : step)),
    }))
  }
  function reorder(from: number, to: number) {
    if (from < 0 || to < 0 || from === to || to >= tour.steps.length) return
    setTour((old) => {
      const steps = [...old.steps]
      const [step] = steps.splice(from, 1)
      steps.splice(to, 0, step!)
      return { ...old, steps }
    })
  }
  function insert(choice = choices[0]) {
    if (!choice) return
    setTour((old) => ({
      ...old,
      steps: [
        ...old.steps,
        {
          id: crypto.randomUUID(),
          target: choice.id,
          travel: choice.travel,
          hold: 2,
        },
      ],
    }))
  }
  function capture() {
    const found =
      slot?.twinScene?.cameras?.find((cam) => cam.id === slot.twinScene?.sceneSettings?.mainCameraId) ??
      slot?.twinScene?.cameras?.[0]
    if (!found || !currentPose) return
    const id = crypto.randomUUID()
    const name = "巡航机位 " + (tour.captures.length + 1)
    setTour((old) => ({
      ...old,
      captures: [
        ...old.captures,
        {
          cameraId: found.id,
          pose: {
            id,
            name,
            position: currentPose.position,
            target: currentPose.target,
            fov: found.fov,
          },
        },
      ],
      steps: [
        ...old.steps,
        {
          id: crypto.randomUUID(),
          target: "camera:" + JSON.stringify([found.id, id]),
          travel: 1.5,
          hold: 2,
        },
      ],
    }))
  }
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) close()
      }}
    >
      <DialogContent className="max-h-[90vh] grid-rows-[auto_minmax(0,1fr)_auto] sm:max-w-[900px]">
        <DialogHeader>
          <DialogTitle>巡航时间轴</DialogTitle>
          <DialogDescription>
            拖动调整镜头顺序。场景视图会在镜头开始时同步切换物体和看板组件。
          </DialogDescription>
        </DialogHeader>
        <div className="min-h-0 space-y-3 overflow-y-auto p-0.5">
          <div className="grid gap-2 sm:grid-cols-3">
            <StationSelect
              label="所属三维场景"
              value={tour.slotId}
              options={slots.map((layer) => ({ id: layer.id, label: layer.name || layer.id }))}
              onValue={(id) => load(id, tour.sourceId)}
            />
            <StationSelect
              label="播放组件"
              value={tour.sourceId}
              options={[
                { id: "", label: "新建播放按钮" },
                ...sources.map((layer) => ({
                  id: layer.id, label: (layer.name || layer.id) + (layer.hidden ? "（初始隐藏）" : ""),
                })),
              ]}
              onValue={(id) => load(tour.slotId, id)}
            />
            {!tour.sourceId ? (
              <label className="grid gap-1.5 text-xs" htmlFor={fieldId + "-title"}>
                按钮名称
                <Input
                  id={fieldId + "-title"}
                  className="h-8"
                  value={tour.title}
                  maxLength={80}
                  onChange={(e) => {
                    const title = e.target.value
                    setTour((old) => ({ ...old, title }))
                  }}
                />
              </label>
            ) : (
              <label className="grid gap-1.5 text-xs" htmlFor={fieldId + "-delay"}>
                开始前等待（秒）
                <Input
                  id={fieldId + "-delay"}
                  className="h-8"
                  type="number"
                  min={0}
                  max={600}
                  step="any"
                  value={Number.isFinite(tour.startDelay) ? tour.startDelay : ""}
                  onChange={(e) => setTour((old) => ({ ...old, startDelay: e.target.valueAsNumber }))}
                />
              </label>
            )}
          </div>
          {preview && (
            <div className="rounded-md border bg-muted/35 p-2.5">
              <div className="mb-1.5 flex justify-between font-mono text-xs">
                <span>0.00 s</span>
                <span>{numberLabel(total)} s</span>
              </div>
              <div className="relative h-5 overflow-hidden rounded bg-background">
                {timing.map((step, i) => (
                  <div
                    key={step.id}
                    title={`第 ${i + 1} 步 · ${numberLabel(step.start)} s`}
                    className="absolute inset-y-0 min-w-[2px] overflow-hidden border-r border-background bg-teal-800/80 text-center font-mono text-xs leading-5 text-white"
                    style={{
                      left: (100 * step.start) / total + "%",
                      width: (100 * (step.next - step.start)) / total + "%",
                    }}
                  >
                    <span
                      className="absolute inset-y-0 left-0 bg-teal-600/60"
                      style={{
                        width:
                          Math.min(
                            100,
                            (100 * (step.finish - step.start)) / Math.max(0.001, step.next - step.start),
                          ) + "%",
                      }}
                    />
                    <span className="relative">{i + 1}</span>
                  </div>
                ))}
              </div>
              <p className="mt-1.5 text-xs text-muted-foreground">浅色为转场，深色为停留。</p>
            </div>
          )}
          <ol className="space-y-2">
            {tour.steps.map((step, i) => {
              const choice = choices.find((option) => option.id === step.target)
              const options = choices.map((option) => ({ id: option.id, label: option.label }))
              if (!choice) options.unshift({ id: step.target, label: "已失效，请重新选择" })
              return (
                // oxlint-disable-next-line jsx-a11y/no-noninteractive-element-interactions -- Keyboard reordering is available through the move buttons.
                <li
                  key={step.id}
                  className="flex flex-wrap items-end gap-2 rounded-md border p-2"
                  onDragOver={(e) => {
                    if (dragging) e.preventDefault()
                  }}
                  onDrop={(e) => {
                    if (!dragging) return
                    e.preventDefault()
                    reorder(
                      tour.steps.findIndex((option) => option.id === dragging),
                      i,
                    )
                    setDragging(undefined)
                  }}
                >
                  <span
                    draggable
                    aria-label={`拖动第 ${i + 1} 步`}
                    title="拖动调整顺序"
                    className="flex h-8 cursor-grab items-center gap-1 text-xs text-muted-foreground"
                    onDragStart={(e) => {
                      e.dataTransfer.effectAllowed = "move"
                      e.dataTransfer.setData("text/plain", step.id)
                      setDragging(step.id)
                    }}
                    onDragEnd={() => setDragging(undefined)}
                  >
                    <GripVertical className="size-4" />
                    {i + 1}
                  </span>
                  <div className="min-w-40 flex-1">
                    <StationSelect
                      label={`第 ${i + 1} 步 · ${numberLabel(timing[i].start)} s`}
                      value={step.target}
                      options={options}
                      onValue={(target) =>
                        patchStep(step.id, {
                          target,
                          travel: choices.find((c) => c.id === target)?.travel ?? 0,
                          legacyGap: undefined,
                        })
                      }
                    />
                  </div>
                  <label className="grid w-[76px] gap-1.5 text-xs" htmlFor={fieldId + step.id + "-travel"}>
                    转场秒数
                    <Input
                      id={fieldId + step.id + "-travel"}
                      className="h-8 px-1.5"
                      type="number"
                      min={0}
                      max={600}
                      step="any"
                      disabled={!choice?.camera}
                      value={Number.isFinite(step.travel) ? step.travel : ""}
                      onChange={(e) =>
                        patchStep(step.id, { travel: e.target.valueAsNumber, legacyGap: undefined })
                      }
                    />
                  </label>
                  <label className="grid w-[76px] gap-1.5 text-xs" htmlFor={fieldId + step.id + "-hold"}>
                    停留秒数
                    <Input
                      id={fieldId + step.id + "-hold"}
                      className="h-8 px-1.5"
                      type="number"
                      min={0}
                      max={600}
                      step="any"
                      value={Number.isFinite(step.hold) ? step.hold : ""}
                      onChange={(e) =>
                        patchStep(step.id, { hold: e.target.valueAsNumber, legacyGap: undefined })
                      }
                    />
                  </label>
                  <div className="flex gap-1">
                    <Button
                      size="icon-sm"
                      variant="ghost"
                      type="button"
                      disabled={i === 0}
                      aria-label={`上移第 ${i + 1} 步`}
                      onClick={() => reorder(i, i - 1)}
                    >
                      <ArrowUp />
                    </Button>
                    <Button
                      size="icon-sm"
                      variant="ghost"
                      type="button"
                      disabled={i === tour.steps.length - 1}
                      aria-label={`下移第 ${i + 1} 步`}
                      onClick={() => reorder(i, i + 1)}
                    >
                      <ArrowDown />
                    </Button>
                    <Button
                      size="icon-sm"
                      variant="ghost"
                      type="button"
                      aria-label={`删除第 ${i + 1} 步`}
                      onClick={() =>
                        setTour((old) => ({ ...old, steps: old.steps.filter((s) => s.id !== step.id) }))
                      }
                    >
                      <Trash2 />
                    </Button>
                  </div>
                  {step.legacyGap !== undefined && (
                    <p className="basis-full pl-6 text-xs text-muted-foreground">
                      原巡航在 {step.legacyGap.toFixed(2)} 秒后开始下一步。修改转场或停留会重新计时。
                    </p>
                  )}
                </li>
              )
            })}
          </ol>
          <div className="flex flex-wrap gap-2">
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={!choices.length}
              onClick={() => insert()}
            >
              <Plus /> 添加镜头
            </Button>
            {currentPose && slot?.id === initialSlotId && (
              <Button type="button" variant="outline" size="sm" onClick={capture}>
                <Camera /> 记录当前机位
              </Button>
            )}
          </div>
          {!preview && (
            <p className="text-xs text-muted-foreground">
              添加已有机位、共享视图，或记录三维画布中的当前机位。
            </p>
          )}
          {error && (
            <p role="alert" className="text-sm text-destructive">
              {error}
            </p>
          )}
        </div>
        <DialogFooter>
          <Button type="button" variant="outline" onClick={close}>
            取消
          </Button>
          <Button
            type="button"
            disabled={
              !slot || !preview || tour.steps.some((step) => !choices.some((c) => c.id === step.target))
            }
            onClick={() => {
              try {
                save(tour)
              } catch (cause) {
                setError(cause instanceof Error ? cause.message : "无法保存巡航")
              }
            }}
          >
            保存巡航
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
