import { useEffect, useId, useMemo, useRef, useState } from "react"
import { Box, LoaderCircle } from "lucide-react"
import { SceneCanvas } from "@/components/SceneCanvas"
import { StationMeshPreview } from "@/components/modals/StationMeshPreview"
import { NumberField, StationSelect } from "@/components/TwinStationTools"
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
import { offlineAssetUrl } from "@/lib/canvasImages"
import type { EditableScene } from "@/lib/editorTypes"
import { projectsApi, type Scene } from "@/lib/projects"
import {
  assembleEquipmentGlb,
  defaultBank,
  defaultVessel,
  equipmentAssembly,
  equipmentCamera,
  equipmentIssue,
  equipmentPosition,
  readEquipment,
  readUploadedBank,
  type Equipment,
  type EquipmentEdit,
  type MeterBank,
} from "@/lib/twinStationEquipment"
import { isStationPoint } from "@/lib/twinStationGeometry"
import {
  createDefaultTwinCamera,
  createDefaultTwinSceneSettings,
  type TwinSceneNode,
  type TwinVector3,
} from "@/lib/twinSceneTypes"

function previewModel(config: Equipment, template: Uint8Array) {
  const assembly = equipmentAssembly(config)
  const { size } = assembly
  const pose = equipmentCamera(config.type, assembly)
  const blob = assembleEquipmentGlb(template, assembly)
  const { url, dispose } = offlineAssetUrl(blob)
  const scene: Scene = {
    schemaVersion: 2,
    view: "scene",
    cuboids: [],
    camera: pose,
    cameras: [createDefaultTwinCamera(pose)],
    sceneSettings: createDefaultTwinSceneSettings("#192533"),
    sky: {
      type: "static",
      skyColor: "#24384a",
      skyAlpha: 1,
      sun: { intensity: 4, azimuthDeg: -25, color: "#fff8ee", shadowsEnabled: false },
      ambient: { intensity: 1.65, topColor: "#e0edff", bottomColor: "#b6c4d7" },
    },
    nodes: [
      {
        id: "equipment-preview",
        kind: "gltfModel",
        name: "设备预览",
        position: [0, 0, 0],
        props: { kitPieceType: "gltf", modelUrl: url },
      },
    ],
  }
  return { config, blob, scene, pose, size, ports: assembly.ports.length, dispose }
}

function useEquipmentPreview(config: Equipment) {
  const [preview, setPreview] = useState<ReturnType<typeof previewModel>>()
  const [error, setError] = useState("")
  const [version, retry] = useState(0)
  const cache = useRef(new Map<Equipment["type"], Uint8Array>())
  const issue = equipmentIssue(config)
  useEffect(() => {
    if (issue) return
    const controller = new AbortController()
    const { signal } = controller
    async function update() {
      setError("")
      try {
        let template = cache.current.get(config.type)
        if (!template) {
          const response = await fetch("/kits/station-authoring/" + config.type + "-parts.glb", { signal })
          if (!response.ok) throw Error("加载设备分件失败，请检查网络后重试。")
          template = new Uint8Array(await response.arrayBuffer())
        }
        if (signal.aborted) return
        const result = previewModel(config, template)
        cache.current.set(config.type, template)
        setPreview(result)
      } catch (cause) {
        if (!signal.aborted) setError(cause instanceof Error ? cause.message : "无法创建设备预览。")
      }
    }
    const timer = window.setTimeout(() => void update(), 150)
    return () => {
      window.clearTimeout(timer)
      controller.abort()
    }
  }, [config, issue, version])
  useEffect(() => () => preview?.dispose(), [preview])
  return { preview, issue, error, retry: () => retry((v) => v + 1) }
}

function MeterFields({ config, change }: { config: MeterBank; change: (next: Equipment) => void }) {
  return (
    <>
      <StationSelect
        label="管路形式"
        value={config.variant}
        options={[
          { id: "east", label: "标准计量管线" },
          { id: "west", label: "长管双阀组" },
        ]}
        onValue={(value) => change({ ...config, variant: value === "west" ? "west" : "east" })}
      />
      <div className="grid grid-cols-2 gap-3">
        <NumberField
          label="计量路数"
          min={1}
          max={24}
          step={1}
          value={config.runs}
          onValue={(runs) => change({ ...config, runs })}
        />
        <NumberField
          label="中心距（m）"
          min={1}
          max={4}
          value={config.spacing}
          onValue={(spacing) => change({ ...config, spacing })}
        />
      </div>
      <div className="grid grid-cols-2 gap-3 py-1 text-xs">
        <label className="flex items-center gap-2">
          <input
            type="checkbox"
            checked={config.walkway}
            onChange={(event) => change({ ...config, walkway: event.target.checked })}
          />
          检修走台
        </label>
        <label className="flex items-center gap-2">
          <input
            type="checkbox"
            checked={config.bypass}
            onChange={(event) => change({ ...config, bypass: event.target.checked })}
          />
          旁通管
        </label>
      </div>
    </>
  )
}

function equipmentName(config: Equipment) {
  return config.type === "meter"
    ? Number.isFinite(config.runs)
      ? config.runs + " 路计量撬"
      : "计量撬"
    : "立式储罐"
}

function customName(node?: TwinSceneNode, config?: Equipment) {
  if (
    !node ||
    !config ||
    node.name === equipmentName(config) ||
    (config.type === "meter" && node.name === "五路计量撬")
  )
    return ""
  return node.name
}

type Props = {
  scene: EditableScene
  selected?: TwinSceneNode
  onClose: () => void
  onSave: (edit: EquipmentEdit) => void
}

export default function StationEquipmentDialog({ scene, selected, onClose, onSave }: Props) {
  const nameId = useId()
  const [glPreview] = useState(
    () =>
      typeof document !== "undefined" &&
      (!!document.querySelector('canvas[data-engine="webgl2"]') || !("gpu" in navigator && navigator.gpu)),
  )
  const candidates = useMemo(() => {
    const nodes = scene.nodes ?? []
    const expanded = new Set(nodes.map((n) => n.props?.gltfRootId).filter(Boolean))
    return nodes.filter(
      (n) => n.kind === "gltfModel" && !n.props?.locked && !n.props?.gltfSubMesh && !expanded.has(n.id),
    )
  }, [scene.nodes])
  const picked = candidates.find(
    (n) => n.id === selected?.id || (selected?.props?.stationDevice && n.parentId === selected.id),
  )
  const [legacy, setLegacy] = useState<{ id: string; config: MeterBank }>()
  const options = candidates.flatMap((node) => {
    const config = readEquipment(node) ?? (legacy?.id === node.id ? legacy.config : undefined)
    return config ? [{ node, config }] : []
  })
  const initial = options.find((o) => o.node.id === picked?.id)
  const [targetId, setTarget] = useState(initial?.node.id ?? "")
  const [config, setConfig] = useState<Equipment>(() => initial?.config ?? defaultBank())
  const [name, setName] = useState(() => customName(initial?.node, initial?.config))
  const [saving, setSaving] = useState(false)
  const [manual, setManual] = useState<TwinVector3>()
  const [failure, setFailure] = useState("")
  const upload = useRef<AbortController | null>(null)
  const changed = useRef(false)
  const target = options.find((o) => o.node.id === targetId)?.node
  const { preview, issue, error, retry } = useEquipmentPreview(config)
  const ready = preview?.config === config && !issue && !error
  const autoPosition = useMemo(
    () => (targetId || issue ? undefined : equipmentPosition(scene, config)),
    [targetId, issue, scene, config],
  )
  const position = manual ?? autoPosition
  const invalidPosition = manual && !isStationPoint(manual) ? "请填写有效的放置坐标。" : ""

  useEffect(() => () => upload.current?.abort(), [])
  const legacyUrl = !initial && !legacy && picked?.props?.modelUrl
  useEffect(() => {
    if (!picked || typeof legacyUrl !== "string") return
    const controller = new AbortController()
    void readUploadedBank(legacyUrl, controller.signal)
      .then((found) => {
        if (!found || controller.signal.aborted) return
        setLegacy({ id: picked.id, config: found })
        if (!changed.current) {
          setTarget(picked.id)
          setConfig(found)
          setName(customName(picked, found))
        }
      })
      .catch(() => {
        /* An unrecognized or unavailable model stays untouched. */
      })
    return () => controller.abort()
  }, [picked, legacyUrl])

  function change(next: Equipment) {
    changed.current = true
    setFailure("")
    setConfig(next)
  }
  function selectTarget(id: string) {
    const entry = options.find((o) => o.node.id === id)
    setTarget(id)
    setManual(undefined)
    setName(customName(entry?.node, entry?.config))
    change(entry?.config ?? defaultBank())
  }
  function close() {
    upload.current?.abort()
    onClose()
  }
  async function save() {
    if (!preview || !ready || invalidPosition || upload.current || (targetId && !target)) return
    const controller = new AbortController()
    upload.current = controller
    changed.current = true
    setSaving(true)
    setFailure("")
    try {
      const result = await projectsApi.uploadAsset(preview.blob, "station-" + config.type + ".glb", {
        signal: controller.signal,
      })
      if (!controller.signal.aborted)
        onSave({ target, position, name: name.trim() || equipmentName(config), config, modelUrl: result.url })
    } catch (cause) {
      if (!controller.signal.aborted)
        setFailure(cause instanceof Error ? cause.message : "设备保存失败，请重试。")
    } finally {
      upload.current = null
      if (!controller.signal.aborted) setSaving(false)
    }
  }

  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) close()
      }}
    >
      <DialogContent className="max-h-[90vh] gap-4 overflow-y-auto sm:max-w-[880px]">
        <DialogHeader>
          <DialogTitle>参数化设备</DialogTitle>
          <DialogDescription>
            {target
              ? "在原位置更新模型，保留分组、数据绑定和点击交互。"
              : "默认避开已有参数化设备，也可直接填写地面坐标。"}
          </DialogDescription>
        </DialogHeader>
        <div className="grid min-w-0 items-start gap-5 md:grid-cols-[278px_minmax(0,1fr)]">
          <fieldset className="grid min-w-0 gap-3" disabled={saving}>
            <StationSelect
              label="操作对象"
              value={targetId}
              onValue={selectTarget}
              options={[
                { id: "", label: "新建设备" },
                ...options.map(({ node }) => ({ id: node.id, label: node.name })),
              ]}
            />
            {!target && (
              <StationSelect
                label="设备类型"
                value={config.type}
                onValue={(value) => change(value === "vessel" ? defaultVessel : defaultBank())}
                options={[
                  { id: "meter", label: "计量撬" },
                  { id: "vessel", label: "立式储罐" },
                ]}
              />
            )}
            <label htmlFor={nameId} className="grid min-w-0 gap-1.5 text-xs font-medium">
              设备名称
              <Input
                id={nameId}
                className="h-8 px-2"
                value={name}
                placeholder={equipmentName(config)}
                onChange={(event) => {
                  changed.current = true
                  setName(event.target.value)
                }}
              />
            </label>
            {config.type === "meter" ? (
              <MeterFields config={config} change={change} />
            ) : (
              <>
                <div className="grid grid-cols-2 gap-3">
                  <NumberField
                    label="筒体直径（m）"
                    min={0.8}
                    max={5}
                    value={config.diameter}
                    onValue={(diameter) => change({ ...config, diameter })}
                  />
                  <NumberField
                    label="直筒高度（m）"
                    min={1.2}
                    max={12}
                    value={config.height}
                    onValue={(height) => change({ ...config, height })}
                  />
                </div>
                <NumberField
                  label="支腿数量"
                  min={3}
                  max={8}
                  step={1}
                  value={config.legs}
                  onValue={(legs) => change({ ...config, legs })}
                />
              </>
            )}
            {target && (
              <p className="text-xs leading-5 text-muted-foreground">
                已连接接口的管线会跟随设备。独立标牌和自由坐标管线需另行对齐。
              </p>
            )}
            {!target && position && (
              <div className="grid grid-cols-2 gap-x-3 gap-y-1.5 border-t pt-3">
                <NumberField
                  label="放置 X（m）"
                  value={position[0]}
                  onValue={(x) => {
                    changed.current = true
                    setManual([x, 0, position[2]])
                  }}
                />
                <NumberField
                  label="放置 Z（m）"
                  value={position[2]}
                  onValue={(z) => {
                    changed.current = true
                    setManual([position[0], 0, z])
                  }}
                />
                {manual && (
                  <button
                    type="button"
                    className="col-span-2 justify-self-start text-xs text-primary hover:underline"
                    onClick={() => setManual(undefined)}
                  >
                    恢复自动放置
                  </button>
                )}
              </div>
            )}
          </fieldset>
          <div className="grid min-w-0 gap-2">
            <div
              aria-label="设备三维预览"
              className="relative aspect-video overflow-hidden rounded-lg border bg-[#192533]"
            >
              {preview &&
                (glPreview ? (
                  <StationMeshPreview file={preview.blob} camera={preview.pose} />
                ) : (
                  <SceneCanvas scene={preview.scene} className="h-full w-full" interactive />
                ))}
              {!ready && (
                <div className="absolute inset-0 flex items-center justify-center gap-2 bg-slate-950/60 text-sm text-white">
                  {error ? (
                    <Button type="button" variant="secondary" size="sm" onClick={retry}>
                      重新加载分件
                    </Button>
                  ) : issue ? (
                    "请修正参数"
                  ) : (
                    <>
                      <LoaderCircle className="size-4 animate-spin" />
                      正在生成模型
                    </>
                  )}
                </div>
              )}
            </div>
            {ready && (
              <div className="flex flex-wrap items-center justify-between gap-1 text-xs tabular-nums text-muted-foreground">
                <span className="flex items-center gap-1.5">
                  <Box className="size-3.5" />宽 × 高 × 深　
                  {preview.size.map((v) => v.toFixed(2)).join(" × ")} m
                </span>
                <span>{preview.ports} 个设备接口</span>
              </div>
            )}
          </div>
        </div>
        {(issue || invalidPosition || error || failure) && (
          <div role="alert" className="text-sm text-destructive">
            {issue || invalidPosition || error || failure}
          </div>
        )}
        <DialogFooter>
          <Button type="button" variant="outline" onClick={close}>
            取消
          </Button>
          <Button
            type="button"
            onClick={() => void save()}
            disabled={!ready || !!invalidPosition || saving || (!!targetId && !target)}
          >
            {saving ? "正在保存…" : target ? "应用参数" : "添加设备"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
