import { useState } from "react"
import { ChevronDown, ChevronRight, Layers, Upload } from "lucide-react"
import { Button } from "@/components/ui/button"
import { FieldGroup } from "@/components/ui/field"
import { Input } from "@/components/ui/input"
import {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select"
import { Switch } from "@/components/ui/switch"
import {
  ColorPickerRow,
  InspectorSection,
  PropertyRow,
  SHANHAIBI_TOOLTIPS,
  ValidatedNumberInput,
} from "@/components/inspector/primitives"
import {
  applyNodePhysicsPatch,
  hasAncestorEnablePhysics,
  hasUnboundConstraintChild,
  isPhysicsEnabledOnNode,
} from "@/lib/twinFxSceneAuthoring"
import type { ModelSpatialCheckScope } from "@/lib/twinModelRoleRegistry"
import { resetModelNodeSectionDefaults } from "@/lib/twinModelRoleRegistry"
import {
  createDefaultTwinSceneSettings,
  type TwinCameraDef,
  type TwinNodePopup,
  type TwinSceneDocument,
  type TwinSceneNode,
  type TwinVector2,
  type TwinVector3,
} from "@/lib/twinSceneTypes"

function asNum(val: unknown, fallback: number): number {
  const n = Number(val)
  return Number.isFinite(n) ? n : fallback
}

function asBool(val: unknown, fallback: boolean): boolean {
  return typeof val === "boolean" ? val : fallback
}

function asStr(val: unknown, fallback = ""): string {
  return typeof val === "string" ? val : fallback
}

function asVec2(val: unknown, fallback: TwinVector2): TwinVector2 {
  if (Array.isArray(val) && val.length >= 2) {
    const x = Number(val[0])
    const y = Number(val[1])
    if (Number.isFinite(x) && Number.isFinite(y)) return [x, y]
  }
  return fallback
}

function asVec3(val: unknown, fallback: TwinVector3): TwinVector3 {
  if (Array.isArray(val) && val.length >= 3) {
    const x = Number(val[0])
    const y = Number(val[1])
    const z = Number(val[2])
    if (Number.isFinite(x) && Number.isFinite(y) && Number.isFinite(z)) return [x, y, z]
  }
  return fallback
}

function normalizePanelWay(raw: unknown): "3D" | "2D" | "2D_static" {
  if (raw === "2D" || raw === "2dFollow") return "2D"
  if (raw === "2D_static" || raw === "2dFixed") return "2D_static"
  return "3D"
}

function normalizePanelFaceMode(raw: unknown): "normal" | "face-sky" | "y" | "all" {
  if (raw === "normal" || raw === "fixed") return "normal"
  if (raw === "face-sky") return "face-sky"
  if (raw === "all" || raw === "always") return "all"
  return "y"
}

function normalizePanelShowMode(raw: unknown): "default-show" | "hover-show" | "click-show" {
  if (raw === "hover-show" || raw === "hover") return "hover-show"
  if (raw === "click-show" || raw === "click") return "click-show"
  return "default-show"
}

/**
 * Shared `选择设置` (`使用独立原点` / `选择原点` / `[经, 纬, 高]`) collapsible card
 * reused across `场景模型`, `源网格组`, `库模型`, and `植被笔刷`.
 */
export function ModelOriginSettingsAccordion({
  scene,
  node,
  onPatchNode,
  disabled = false,
}: {
  scene: TwinSceneDocument
  node: TwinSceneNode
  onPatchNode: (updater: (prev: TwinSceneNode) => TwinSceneNode) => void
  disabled?: boolean
}) {
  const [open, setOpen] = useState(false)
  const props = node.props ?? {}
  const worldOrigin =
    scene.sceneSettings?.worldOrigin ?? createDefaultTwinSceneSettings().worldOrigin!
  const originPresets = worldOrigin.presets ?? []
  const indepEnabled = Boolean(
    node.independentOrigin?.enabled ?? props["independent-origin-enable"],
  )
  const rawOriginPoint = Array.isArray(props["independent-origin-point"])
    ? (props["independent-origin-point"] as unknown[])
    : undefined
  const indepLon = node.independentOrigin?.lon ?? asNum(rawOriginPoint?.[0], 120)
  const indepLat = node.independentOrigin?.lat ?? asNum(rawOriginPoint?.[1], 30.28)
  const indepAlt = node.independentOrigin?.alt ?? asNum(rawOriginPoint?.[2], 0)
  const selectedOriginPreset = asStr(props["origin-current"], "0")
  const effectiveOriginPresets =
    originPresets.length > 0
      ? originPresets
      : [{ name: "位置1", lon: worldOrigin.lon ?? 120, lat: worldOrigin.lat ?? 30.28, alt: worldOrigin.alt ?? 0 }]

  return (
    <div className="rounded-[2px] border border-border/60 bg-background/35">
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        className="flex w-full items-center justify-between px-2 py-1 text-[11px] font-medium text-muted-foreground hover:text-foreground"
      >
        <span>选择设置</span>
        {open ? (
          <ChevronDown className="size-3" aria-hidden="true" />
        ) : (
          <ChevronRight className="size-3" aria-hidden="true" />
        )}
      </button>
      {open && (
        <div className="flex flex-col gap-1.5 border-t border-border/50 px-2 py-2">
          <PropertyRow label="使用独立原点">
            <Switch
              checked={indepEnabled}
              disabled={disabled}
              aria-label="使用独立原点"
              onCheckedChange={(checked) =>
                onPatchNode((prev) => ({
                  ...prev,
                  independentOrigin: {
                    enabled: checked,
                    lon: indepLon,
                    lat: indepLat,
                    alt: indepAlt,
                  },
                  props: { ...prev.props, "independent-origin-enable": checked },
                }))
              }
            />
          </PropertyRow>
          {!indepEnabled ? (
            <PropertyRow label="选择原点">
              <Select
                value={selectedOriginPreset}
                disabled={disabled}
                onValueChange={(val) => {
                  const idx = Number(val)
                  const preset = effectiveOriginPresets[idx]
                  onPatchNode((prev) => ({
                    ...prev,
                    independentOrigin: preset
                      ? { enabled: false, lon: preset.lon, lat: preset.lat, alt: preset.alt }
                      : prev.independentOrigin,
                    props: { ...prev.props, "origin-current": val },
                  }))
                }}
              >
                <SelectTrigger
                  size="sm"
                  aria-label="选择原点"
                  className="h-6 rounded-[2px] text-xs"
                >
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectGroup>
                    {effectiveOriginPresets.map((pr, idx) => (
                      <SelectItem key={idx} value={String(idx)} className="text-xs">
                        {pr.name || `位置${idx + 1}`}
                      </SelectItem>
                    ))}
                  </SelectGroup>
                </SelectContent>
              </Select>
            </PropertyRow>
          ) : (
            <div className="grid grid-cols-3 gap-1">
                <ValidatedNumberInput
                  id={`${node.id}-origin-lon`}
                  ariaLabel="独立原点 经度"
                  prefix="经"
                  value={indepLon}
                  min={-180}
                  max={180}
                  step={0.0001}
                  disabled={disabled}
                  onCommit={(lon) =>
                    onPatchNode((prev) => ({
                      ...prev,
                      independentOrigin: { enabled: true, lon, lat: indepLat, alt: indepAlt },
                    }))
                  }
                />
                <ValidatedNumberInput
                  id={`${node.id}-origin-lat`}
                  ariaLabel="独立原点 纬度"
                  prefix="纬"
                  value={indepLat}
                  min={-90}
                  max={90}
                  step={0.0001}
                  disabled={disabled}
                  onCommit={(lat) =>
                    onPatchNode((prev) => ({
                      ...prev,
                      independentOrigin: { enabled: true, lon: indepLon, lat, alt: indepAlt },
                    }))
                  }
                />
                <ValidatedNumberInput
                  id={`${node.id}-origin-alt`}
                  ariaLabel="独立原点 高程"
                  prefix="高"
                  value={indepAlt}
                  min={-10000}
                  max={100000}
                  step={0.0001}
                  disabled={disabled}
                  onCommit={(alt) =>
                    onPatchNode((prev) => ({
                      ...prev,
                      independentOrigin: { enabled: true, lon: indepLon, lat: indepLat, alt },
                    }))
                  }
                />
              </div>
          )}
        </div>
      )}
    </div>
  )
}

/**
 * Shared `是否可选中` / `选中高亮` / `允许取消高亮` / `高亮颜色` rows reused across
 * `场景模型`, `网格模型`, `网格模型实例`, `模型组`, and `库模型实例`.
 */
export function ModelPickableControls({
  node,
  onPatchNode,
  disabled = false,
}: {
  node: TwinSceneNode
  onPatchNode: (updater: (prev: TwinSceneNode) => TwinSceneNode) => void
  disabled?: boolean
}) {
  const props = node.props ?? {}
  const isPickable = Boolean(node.selectable ?? props.pickable)
  const highlightOnPick = node.highlightOnPick ?? asBool(props["highlight-on-pick"], true)
  const allowUnhighlight = asBool(props["allow-unhighlight-on-pick"], true)
  const highlightColor = node.highlightColor ?? asStr(props["highlight-color"], "#FFFF00")

  return (
    <>
      <PropertyRow label="是否可选中">
        <Switch
          checked={isPickable}
          disabled={disabled}
          aria-label="是否可选中"
          onCheckedChange={(checked) =>
            onPatchNode((prev) => ({
              ...prev,
              selectable: checked,
              props: { ...prev.props, pickable: checked },
            }))
          }
        />
      </PropertyRow>
      {isPickable && (
        <>
          <PropertyRow label="选中高亮">
            <Switch
              checked={highlightOnPick}
              disabled={disabled}
              aria-label="选中高亮"
              onCheckedChange={(checked) =>
                onPatchNode((prev) => ({
                  ...prev,
                  highlightOnPick: checked,
                  props: { ...prev.props, "highlight-on-pick": checked },
                }))
              }
            />
          </PropertyRow>
          {highlightOnPick && (
            <>
              <PropertyRow label="允许取消高亮">
                <Switch
                  checked={allowUnhighlight}
                  disabled={disabled}
                  aria-label="允许取消高亮"
                  onCheckedChange={(checked) =>
                    onPatchNode((prev) => ({
                      ...prev,
                      props: { ...prev.props, "allow-unhighlight-on-pick": checked },
                    }))
                  }
                />
              </PropertyRow>
              <ColorPickerRow
                id={`${node.id}-highlight-color`}
                label="高亮颜色"
                value={highlightColor}
                fallbackHex="#FFFF00"
                disabled={disabled}
                onChange={(hex) =>
                  onPatchNode((prev) => ({
                    ...prev,
                    highlightColor: hex,
                    props: { ...prev.props, "highlight-color": hex },
                  }))
                }
              />
            </>
          )}
        </>
      )}
    </>
  )
}

/**
 * Shared `模型设置` (`模型文件` / `替换` / `解析子网格` / `显示子元素` / `启用预热` / `WASM 优化统计`)
 * section for `场景模型` (`gltf`) roots.
 */
export function ModelSceneFileSection({
  node,
  open,
  onOpenChange,
  hasExpandedSubmeshes,
  onPatchNode,
  onReplaceSceneModel,
  onExpandSceneSubmeshes,
  disabled = false,
}: {
  node: TwinSceneNode
  open: boolean
  onOpenChange: (open: boolean) => void
  hasExpandedSubmeshes?: boolean
  onPatchNode: (updater: (prev: TwinSceneNode) => TwinSceneNode) => void
  onReplaceSceneModel?: (nodeId: string) => void
  onExpandSceneSubmeshes?: (nodeId: string) => void
  disabled?: boolean
}) {
  const props = node.props ?? {}
  const modelAssetUrl = asStr(props.modelUrl ?? props.gltfUrl)

  return (
    <InspectorSection
      title="模型设置"
      open={open}
      onOpenChange={onOpenChange}
      menuDisabled={disabled}
      onReset={() => onPatchNode((prev) => resetModelNodeSectionDefaults(prev, "model-file"))}
    >
      <FieldGroup className="gap-1.5 px-2.5 py-2">
        <PropertyRow label="模型文件">
          <div className="flex min-w-0 items-center gap-1">
            <Input
              readOnly
              aria-label="模型文件"
              value={
                asStr(props.fileName) ||
                modelAssetUrl.split("/").pop() ||
                "未选择模型文件"
              }
              className="h-6 min-w-0 flex-1 rounded-[2px] px-1.5 font-mono text-[11px]"
            />
            {onReplaceSceneModel && (
              <Button
                type="button"
                variant="outline"
                size="sm"
                disabled={disabled}
                aria-label="替换模型文件"
                className="h-6 shrink-0 rounded-[2px] px-2 text-[11px]"
                onClick={() => onReplaceSceneModel(node.id)}
              >
                <Upload className="mr-1 size-3" aria-hidden="true" />
                替换
              </Button>
            )}
          </div>
        </PropertyRow>
        <PropertyRow label="显示子元素">
          <Switch
            checked={asBool(props["show-children"] ?? props.showSubElements, true)}
            disabled={disabled}
            aria-label="显示子元素"
            onCheckedChange={(checked) =>
              onPatchNode((prev) => ({
                ...prev,
                props: {
                  ...prev.props,
                  "show-children": checked,
                  showSubElements: checked,
                },
              }))
            }
          />
        </PropertyRow>
        <PropertyRow label="启用预热">
          <Switch
            checked={asBool(props["warmup-enabled"] ?? props["enable-warmup"], false)}
            disabled={disabled}
            aria-label="启用预热"
            onCheckedChange={(checked) =>
              onPatchNode((prev) => ({
                ...prev,
                props: {
                  ...prev.props,
                  "warmup-enabled": checked,
                  "enable-warmup": checked,
                },
              }))
            }
          />
        </PropertyRow>
        {props.encryptedGlb === true ? (
          <div className="flex items-center justify-between rounded-[2px] border border-border/60 bg-muted/25 px-2 py-1 text-[10px] text-muted-foreground">
            <span>资源保护状态</span>
            <span className="font-mono text-foreground">官方加密保护资源 (B8)</span>
          </div>
        ) : (
          onExpandSceneSubmeshes &&
          modelAssetUrl &&
          !hasExpandedSubmeshes && (
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={disabled}
              aria-label="解析子网格层级"
              onClick={() => onExpandSceneSubmeshes(node.id)}
              className="mt-0.5 h-6 w-full rounded-[2px] text-[11px]"
            >
              <Layers className="mr-1 size-3" aria-hidden="true" />
              解析子网格层级 (WASM)
            </Button>
          )
        )}
        {typeof props.importTriangles === "number" && (
          <div className="flex items-center justify-between rounded-[2px] border border-border/60 bg-background/40 px-2 py-1 text-[10px] text-muted-foreground">
            <span>WASM 优化统计</span>
            <span className="font-mono text-foreground">
              {Number(props.importVertices ?? 0).toLocaleString()} 顶点 ·{" "}
              {Number(props.importTriangles).toLocaleString()} 面 ·{" "}
              {Number(props.importDrawCalls ?? 1)} DC
            </span>
          </div>
        )}
      </FieldGroup>
    </InspectorSection>
  )
}

export interface PopupBoardOptionRef {
  id: string
  name: string
  scene?: {
    cuboids?: readonly {
      id?: string
      name?: string
      category?: string
      presetId?: string
      parentId?: string | null
      groupId?: string | null
      size?: readonly number[]
    }[]
  }
}

/**
 * Shared 1:1 `面板` (all 15 official popup fields) collapsible section reused across
 * `场景模型`, `网格模型`, `网格模型实例`, `模型组`, and `库模型实例`.
 */
export function ModelPopupPanelSection({
  node,
  boards = [],
  open,
  onOpenChange,
  onPatchNode,
  disabled = false,
}: {
  node: TwinSceneNode
  boards?: readonly PopupBoardOptionRef[]
  open: boolean
  onOpenChange: (open: boolean) => void
  onPatchNode: (updater: (prev: TwinSceneNode) => TwinSceneNode) => void
  disabled?: boolean
}) {
  const props = node.props ?? {}
  const popup = node.popup
  const panelEnabled = Boolean(popup?.enabled ?? props.panel)
  const panelUid = popup?.panelUid ?? asStr(props["panel-uid"], "")
  const panelDetailView = asBool(props["panel-detail-view"], false)
  const panelWay = normalizePanelWay(props["panel-way"] ?? popup?.mode)
  const rawSize2D =
    props["panel-size-2D"] ??
    (popup?.mode && popup.mode !== "3dFollow" ? popup.size : undefined)
  const panelSize2D = asVec2(rawSize2D, [280, 160])
  const rawSize3D =
    props["panel-size-3D"] ??
    (!popup?.mode || popup.mode === "3dFollow" ? popup?.size : undefined)
  const panelSize3D = asVec2(rawSize3D, [4, 2.4])
  const panelOffset2D = asVec2(props["panel-offset-2D"], [0, 20])
  const panelOffset3D = asVec3(props["panel-offset-3D"] ?? popup?.offset, [0, 20, 0])
  const panelFaceMode = normalizePanelFaceMode(props["panel-face-mode"] ?? popup?.faceMode)
  const panelShowMode = normalizePanelShowMode(props["panel-show-mode"] ?? popup?.showMode)
  const panelRotation3D = asVec3(props["panel-rotation-3D"], [0, 0, 0])
  const panelUseAncestorRot = asBool(props["panel-use-ancestor-rotation"], false)
  const panelSelectState = asStr(props["panel-select-state"], "")
  const panelHoverState = asStr(props["panel-hover-state"], "")
  const panelSyncClickHover = Boolean(popup?.syncHoverClick ?? props["panel-click-enabled"])

  const popupOptions = (() => {
    const out: Array<{ id: string; label: string }> = []
    const seen = new Set<string>()
    const pushOpt = (id: string, label: string) => {
      const key = id.trim()
      if (!key || seen.has(key)) return
      seen.add(key)
      out.push({ id: key, label })
    }
    for (const b of boards) {
      const layers = b.scene?.cuboids ?? []
      // 1. Prioritize explicit 2D popup containers (`kit-popup` or popup-named layers)
      for (const l of layers) {
        if (!l.id || l.category === "3d") continue
        if (l.presetId === "kit-popup" || (l.name && l.name.includes("弹窗"))) {
          const base = l.name?.trim() || l.id
          pushOpt(l.id, boards.length > 1 ? `${base} (${b.name})` : base)
        }
      }
      // 2. Include other top-level 2D layers that can be bound as custom floating panels
      for (const l of layers) {
        if (!l.id || l.category === "3d" || l.parentId) continue
        const base = l.name?.trim() || l.id
        pushOpt(l.id, boards.length > 1 ? `${base} (${b.name})` : base)
      }
    }
    // 3. Preserve board-level options for legacy / multi-board bindings
    for (const b of boards) {
      pushOpt(b.id, b.name)
    }
    // 4. Preserve an already-bound panelUid even if it came from an imported project
    if (panelUid && !seen.has(panelUid)) {
      pushOpt(panelUid, panelUid)
    }
    return out
  })()

  const commitPopupPatch = (
    popupPatch: Partial<TwinNodePopup>,
    propPatch?: Record<string, unknown>,
  ) => {
    onPatchNode((prev) => ({
      ...prev,
      popup: {
        enabled: prev.popup?.enabled ?? false,
        ...prev.popup,
        ...popupPatch,
      },
      ...(propPatch ? { props: { ...prev.props, ...propPatch } } : {}),
    }))
  }

  const patchProps = (patch: Record<string, unknown>) => {
    onPatchNode((prev) => ({ ...prev, props: { ...prev.props, ...patch } }))
  }

  return (
    <InspectorSection
      title="面板"
      open={open}
      onOpenChange={onOpenChange}
      menuDisabled={disabled}
      onReset={() => {
        onOpenChange(false)
        onPatchNode((prev) => resetModelNodeSectionDefaults(prev, "panel"))
      }}
      switchControl={{
        checked: panelEnabled,
        disabled,
        ariaLabel: "启用面板",
        onCheckedChange: (checked) => {
          onOpenChange(checked)
          commitPopupPatch({ enabled: checked }, { panel: checked })
        },
      }}
    >
      {panelEnabled && (
        <FieldGroup className="gap-1.5 px-2.5 py-2">
          <PropertyRow label="选择弹窗">
            <Select
              value={panelUid || "__none__"}
              disabled={disabled}
              onValueChange={(val) => {
                const resolved = val === "__none__" ? "" : val
                commitPopupPatch({ panelUid: resolved }, { "panel-uid": resolved })
              }}
            >
              <SelectTrigger size="sm" aria-label="选择弹窗" className="h-6 rounded-[2px] text-xs">
                <SelectValue placeholder="请选择面板" />
              </SelectTrigger>
              <SelectContent>
                <SelectGroup>
                  <SelectItem value="__none__" className="text-xs">未选择</SelectItem>
                  {popupOptions.map((opt) => (
                    <SelectItem key={opt.id} value={opt.id} className="text-xs">
                      {opt.label}
                    </SelectItem>
                  ))}
                </SelectGroup>
              </SelectContent>
            </Select>
          </PropertyRow>
          <PropertyRow label="查看面板详情">
            <Switch
              checked={panelDetailView}
              disabled={disabled}
              aria-label="查看面板详情"
              onCheckedChange={(checked) => patchProps({ "panel-detail-view": checked })}
            />
          </PropertyRow>
          {!panelDetailView && (
            <PropertyRow label="显示方式">
              <Select
                value={panelWay}
                disabled={disabled}
                onValueChange={(val) => {
                  const mode =
                    val === "2D" ? "2dFollow" : val === "2D_static" ? "2dFixed" : "3dFollow"
                  const nextSize: [number, number] =
                    val === "3D" ? [...panelSize3D] : [...panelSize2D]
                  commitPopupPatch({ mode, size: nextSize }, { "panel-way": val })
                }}
              >
                <SelectTrigger
                  size="sm"
                  aria-label="显示方式"
                  className="h-6 rounded-[2px] text-xs"
                >
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="3D" className="text-xs">三维跟随</SelectItem>
                  <SelectItem value="2D" className="text-xs">二维跟随</SelectItem>
                  <SelectItem value="2D_static" className="text-xs">二维固定</SelectItem>
                </SelectContent>
              </Select>
            </PropertyRow>
          )}
          {panelWay === "3D" ? (
            <>
              <PropertyRow label="三维尺寸">
                <div className="grid grid-cols-2 gap-1">
                  <ValidatedNumberInput
                    id={`${node.id}-p3d-w`}
                    ariaLabel="三维尺寸 宽"
                    prefix="W"
                    value={panelSize3D[0]}
                    min={0.1}
                    max={1000}
                    step={0.1}
                    disabled={disabled}
                    onCommit={(w) =>
                      commitPopupPatch(
                        { size: [w, panelSize3D[1]] },
                        { "panel-size-3D": [w, panelSize3D[1]] },
                      )
                    }
                  />
                  <ValidatedNumberInput
                    id={`${node.id}-p3d-h`}
                    ariaLabel="三维尺寸 高"
                    prefix="H"
                    value={panelSize3D[1]}
                    min={0.1}
                    max={1000}
                    step={0.1}
                    disabled={disabled}
                    onCommit={(h) =>
                      commitPopupPatch(
                        { size: [panelSize3D[0], h] },
                        { "panel-size-3D": [panelSize3D[0], h] },
                      )
                    }
                  />
                </div>
              </PropertyRow>
              <PropertyRow label="三维偏移">
                <div className="grid grid-cols-3 gap-1">
                  {(["X", "Y", "Z"] as const).map((axis, idx) => (
                    <ValidatedNumberInput
                      key={axis}
                      id={`${node.id}-poff3d-${axis}`}
                      ariaLabel={`三维偏移 ${axis}`}
                      prefix={axis}
                      value={panelOffset3D[idx]!}
                      min={-1000}
                      max={1000}
                      step={0.5}
                      disabled={disabled}
                      onCommit={(val) => {
                        const next: TwinVector3 = [...panelOffset3D] as TwinVector3
                        next[idx] = val
                        commitPopupPatch({ offset: next }, { "panel-offset-3D": next })
                      }}
                    />
                  ))}
                </div>
              </PropertyRow>
              <PropertyRow label="弹窗朝向">
                <Select
                  value={panelFaceMode}
                  disabled={disabled}
                  onValueChange={(val) => {
                    const faceMode =
                      val === "all" ? "always" : val === "y" ? "verticalOnly" : "none"
                    commitPopupPatch({ faceMode }, { "panel-face-mode": val })
                  }}
                >
                  <SelectTrigger
                    size="sm"
                    aria-label="弹窗朝向"
                    className="h-6 rounded-[2px] text-xs"
                  >
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="normal" className="text-xs">普通</SelectItem>
                    <SelectItem value="face-sky" className="text-xs">面朝上</SelectItem>
                    <SelectItem value="y" className="text-xs">垂直转向摄像机</SelectItem>
                    <SelectItem value="all" className="text-xs">一直面向摄像机</SelectItem>
                  </SelectContent>
                </Select>
              </PropertyRow>
              <PropertyRow label="旋转">
                <div className="grid grid-cols-3 gap-1">
                  {(["X", "Y", "Z"] as const).map((axis, idx) => (
                    <ValidatedNumberInput
                      key={axis}
                      id={`${node.id}-prot3d-${axis}`}
                      ariaLabel={`面板旋转 ${axis}`}
                      prefix={axis}
                      value={panelRotation3D[idx]!}
                      min={-360}
                      max={360}
                      step={1}
                      disabled={disabled}
                      onCommit={(val) => {
                        const next: TwinVector3 = [...panelRotation3D] as TwinVector3
                        next[idx] = val
                        patchProps({ "panel-rotation-3D": next })
                      }}
                    />
                  ))}
                </div>
              </PropertyRow>
              <PropertyRow label="应用父级旋转">
                <Switch
                  checked={panelUseAncestorRot}
                  disabled={disabled}
                  aria-label="应用父级旋转"
                  onCheckedChange={(checked) =>
                    patchProps({ "panel-use-ancestor-rotation": checked })
                  }
                />
              </PropertyRow>
            </>
          ) : (
            <>
              <PropertyRow label="二维尺寸">
                <div className="grid grid-cols-2 gap-1">
                  <ValidatedNumberInput
                    id={`${node.id}-p2d-w`}
                    ariaLabel="二维尺寸 宽"
                    prefix="W"
                    value={panelSize2D[0]}
                    min={20}
                    max={4000}
                    step={10}
                    disabled={disabled}
                    onCommit={(w) =>
                      commitPopupPatch(
                        { size: [w, panelSize2D[1]] },
                        { "panel-size-2D": [w, panelSize2D[1]] },
                      )
                    }
                  />
                  <ValidatedNumberInput
                    id={`${node.id}-p2d-h`}
                    ariaLabel="二维尺寸 高"
                    prefix="H"
                    value={panelSize2D[1]}
                    min={20}
                    max={4000}
                    step={10}
                    disabled={disabled}
                    onCommit={(h) =>
                      commitPopupPatch(
                        { size: [panelSize2D[0], h] },
                        { "panel-size-2D": [panelSize2D[0], h] },
                      )
                    }
                  />
                </div>
              </PropertyRow>
              <PropertyRow label="二维偏移">
                <div className="grid grid-cols-2 gap-1">
                  <ValidatedNumberInput
                    id={`${node.id}-poff2d-x`}
                    ariaLabel="二维偏移 X"
                    prefix="X"
                    value={panelOffset2D[0]}
                    min={-2000}
                    max={2000}
                    step={1}
                    disabled={disabled}
                    onCommit={(x) => patchProps({ "panel-offset-2D": [x, panelOffset2D[1]] })}
                  />
                  <ValidatedNumberInput
                    id={`${node.id}-poff2d-y`}
                    ariaLabel="二维偏移 Y"
                    prefix="Y"
                    value={panelOffset2D[1]}
                    min={-2000}
                    max={2000}
                    step={1}
                    disabled={disabled}
                    onCommit={(y) => patchProps({ "panel-offset-2D": [panelOffset2D[0], y] })}
                  />
                </div>
              </PropertyRow>
            </>
          )}
          {!panelDetailView && (
            <PropertyRow label="显示模式">
              <Select
                value={panelShowMode}
                disabled={disabled}
                onValueChange={(val) => {
                  const showMode =
                    val === "hover-show" ? "hover" : val === "click-show" ? "click" : "all"
                  commitPopupPatch({ showMode }, { "panel-show-mode": val })
                }}
              >
                <SelectTrigger
                  size="sm"
                  aria-label="显示模式"
                  className="h-6 rounded-[2px] text-xs"
                >
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="default-show" className="text-xs">默认显示</SelectItem>
                  <SelectItem value="hover-show" className="text-xs">悬停显示</SelectItem>
                  <SelectItem value="click-show" className="text-xs">选中显示</SelectItem>
                </SelectContent>
              </Select>
            </PropertyRow>
          )}
          <PropertyRow label="面板选中状态">
            <Input
              aria-label="面板选中状态"
              value={panelSelectState}
              disabled={disabled}
              placeholder="可选状态名"
              className="h-6 rounded-[2px] px-1.5 text-xs"
              onChange={(e) => patchProps({ "panel-select-state": e.target.value })}
            />
          </PropertyRow>
          <PropertyRow label="面板悬停状态">
            <Input
              aria-label="面板悬停状态"
              value={panelHoverState}
              disabled={disabled}
              placeholder="可选状态名"
              className="h-6 rounded-[2px] px-1.5 text-xs"
              onChange={(e) => patchProps({ "panel-hover-state": e.target.value })}
            />
          </PropertyRow>
          {!panelDetailView && (
            <PropertyRow label="同步点击悬停">
              <Switch
                checked={panelSyncClickHover}
                disabled={disabled}
                aria-label="同步点击悬停"
                onCheckedChange={(checked) =>
                  commitPopupPatch(
                    { syncHoverClick: checked },
                    { "panel-click-enabled": checked },
                  )
                }
              />
            </PropertyRow>
          )}
        </FieldGroup>
      )}
    </InspectorSection>
  )
}

/**
 * Shared 1:1 `物理仿真` collapsible section with ancestor/constraint guards,
 * reused across `场景模型`, `网格模型`, `网格模型实例`, `模型组`, and `库模型实例`.
 */
export function ModelPhysicsSection({
  node,
  allNodes,
  open,
  onOpenChange,
  onUpdateScene,
  onPatchNode,
  disabled = false,
}: {
  node: TwinSceneNode
  allNodes: TwinSceneNode[]
  open: boolean
  onOpenChange: (open: boolean) => void
  onUpdateScene: (updater: (prev: TwinSceneDocument) => TwinSceneDocument) => void
  onPatchNode: (updater: (prev: TwinSceneNode) => TwinSceneNode) => void
  disabled?: boolean
}) {
  const props = node.props ?? {}
  const physicsEnabled = isPhysicsEnabledOnNode(node)
  const ancestorHasPhysics = hasAncestorEnablePhysics(node, allNodes)
  const hasConstraintChild = hasUnboundConstraintChild(node, allNodes)
  const physicsDynamic = Boolean(node.physics?.dynamic ?? props.dynamic ?? true)
  const physicsDisableSync = Boolean(node.physics?.disableSync ?? props["disable-sync"] ?? true)
  const physicsMass = asNum(node.physics?.mass ?? props.mass, 0)
  const physicsShape = asStr(node.physics?.shape ?? props.physicsShape, "box")

  return (
    <InspectorSection
      title="物理仿真"
      open={open}
      onOpenChange={onOpenChange}
      menuDisabled={disabled || (physicsEnabled && hasConstraintChild)}
      onReset={() => {
        onOpenChange(false)
        onPatchNode((prev) => resetModelNodeSectionDefaults(prev, "physics"))
      }}
      switchControl={{
        checked: physicsEnabled,
        disabled:
          disabled ||
          (!physicsEnabled && ancestorHasPhysics) ||
          (physicsEnabled && hasConstraintChild),
        ariaLabel: "启用物理仿真",
        onCheckedChange: (checked) => {
          onOpenChange(checked)
          onUpdateScene((prev) => ({
            ...prev,
            nodes: applyNodePhysicsPatch(prev.nodes ?? [], node.id, { enabled: checked }),
          }))
        },
      }}
    >
      {ancestorHasPhysics && !physicsEnabled && (
        <p className="px-2.5 py-1.5 text-[11px] text-amber-300">
          父级已启用物理仿真，子节点不可重复启用。
        </p>
      )}
      {physicsEnabled && (
        <FieldGroup className="gap-1.5 px-2.5 py-2">
          <PropertyRow
            label="是否动态"
            tooltip={SHANHAIBI_TOOLTIPS.physicsDynamic}
            switchRow
          >
            <Switch
              checked={physicsDynamic}
              disabled={disabled}
              aria-label="是否动态"
              onCheckedChange={(checked) =>
                onUpdateScene((prev) => ({
                  ...prev,
                  nodes: applyNodePhysicsPatch(prev.nodes ?? [], node.id, { dynamic: checked }),
                }))
              }
            />
          </PropertyRow>
          <PropertyRow
            label="禁用同步"
            tooltip={SHANHAIBI_TOOLTIPS.physicsDisableSync}
            switchRow
          >
            <Switch
              checked={physicsDisableSync}
              disabled={disabled}
              aria-label="禁用同步"
              onCheckedChange={(checked) =>
                onUpdateScene((prev) => ({
                  ...prev,
                  nodes: applyNodePhysicsPatch(prev.nodes ?? [], node.id, {
                    disableSync: checked,
                  }),
                }))
              }
            />
          </PropertyRow>
          <PropertyRow label="质量">
            <ValidatedNumberInput
              id={`${node.id}-phys-mass`}
              ariaLabel="质量"
              value={physicsMass}
              min={0}
              max={100000}
              step={0.5}
              disabled={disabled}
              onCommit={(mass) =>
                onUpdateScene((prev) => ({
                  ...prev,
                  nodes: applyNodePhysicsPatch(prev.nodes ?? [], node.id, { mass }),
                }))
              }
            />
          </PropertyRow>
          <PropertyRow label="形状">
            <Select
              value={physicsShape}
              disabled={disabled}
              onValueChange={(shape) =>
                onUpdateScene((prev) => ({
                  ...prev,
                  nodes: applyNodePhysicsPatch(prev.nodes ?? [], node.id, { shape }),
                }))
              }
            >
              <SelectTrigger
                size="sm"
                aria-label="物理形状"
                className="h-6 rounded-[2px] text-xs"
              >
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="box" className="text-xs">盒子</SelectItem>
                <SelectItem value="sphere" className="text-xs">球体</SelectItem>
                <SelectItem value="cylinder" className="text-xs">圆柱体</SelectItem>
                <SelectItem value="capsule" className="text-xs">胶囊体</SelectItem>
                <SelectItem value="convex-hull" className="text-xs">凸包</SelectItem>
                <SelectItem value="mesh" className="text-xs">网格</SelectItem>
              </SelectContent>
            </Select>
          </PropertyRow>
          <PropertyRow label="恢复系数">
            <ValidatedNumberInput
              id={`${node.id}-phys-rest`}
              ariaLabel="恢复系数"
              value={asNum(props.restitution ?? props.bounciness, 0.25)}
              min={0}
              max={0.98}
              step={0.05}
              disabled={disabled}
              onCommit={(restitution) =>
                onPatchNode((prev) => ({
                  ...prev,
                  props: { ...prev.props, restitution },
                }))
              }
            />
          </PropertyRow>
          <PropertyRow label="摩擦力">
            <ValidatedNumberInput
              id={`${node.id}-phys-fric`}
              ariaLabel="摩擦力"
              value={asNum(props.friction, 0.5)}
              min={0}
              max={1}
              step={0.05}
              disabled={disabled}
              onCommit={(friction) =>
                onPatchNode((prev) => ({
                  ...prev,
                  props: { ...prev.props, friction },
                }))
              }
            />
          </PropertyRow>
          <Button
            type="button"
            size="xs"
            variant="outline"
            disabled={disabled}
            className="mt-1 h-6 w-full rounded-[2px] text-[11px]"
            onClick={() =>
              onPatchNode((prev) => {
                const nextRev = asNum(prev.props?.physicsResetRevision, 0) + 1
                return {
                  ...prev,
                  props: {
                    ...prev.props,
                    physicsResetRevision: nextRev,
                    fxResetRevision: nextRev,
                  },
                }
              })
            }
          >
            重置物理模拟
          </Button>
        </FieldGroup>
      )}
    </InspectorSection>
  )
}

/**
 * Shared 1:1 `空间位置检测` section (`距离检测` on all 5 transformable model roles +
 * `相机视锥关系` & `相机位置关系 / 标记为房间` when `scope === "full-3-group"`).
 */
export function ModelSpatialCheckSection({
  node,
  cameras,
  scope,
  open,
  onOpenChange,
  onPatchNode,
  disabled = false,
}: {
  node: TwinSceneNode
  cameras: readonly TwinCameraDef[]
  scope: ModelSpatialCheckScope
  open: boolean
  onOpenChange: (open: boolean) => void
  onPatchNode: (updater: (prev: TwinSceneNode) => TwinSceneNode) => void
  disabled?: boolean
}) {
  if (scope === "none") return null
  const props = node.props ?? {}
  const distCheckEnabled = Boolean(node.distanceCheck?.enabled ?? props["camera-distance-check"])
  const distCameraId = node.distanceCheck?.cameraId ?? asStr(props["check-camera"], "activeCamera")
  const alwaysRender = asBool(props["always-render"], false)
  const frustumCheck = Boolean(node.frustumCheck ?? props["camera-frustum-check"])
  const frustumCameraId = asStr(props["check-frustum-camera"], "activeCamera")
  const roomEnabled = asBool(props.room ?? props.isRoom, false)

  const patchProps = (patch: Record<string, unknown>) => {
    onPatchNode((prev) => ({ ...prev, props: { ...prev.props, ...patch } }))
  }

  return (
    <InspectorSection
      title="空间位置检测"
      open={open}
      onOpenChange={onOpenChange}
      menuDisabled={disabled}
      onReset={() => onPatchNode((prev) => resetModelNodeSectionDefaults(prev, "spatial"))}
    >
      <FieldGroup className="gap-2 px-2.5 py-2">
        <div className="flex flex-col gap-1.5 rounded-[2px] border border-border/60 bg-background/35 p-2">
          <span className="text-[11px] font-medium text-muted-foreground">距离检测</span>
          <PropertyRow label="开启距离检测">
            <Switch
              checked={distCheckEnabled}
              disabled={disabled}
              aria-label="开启距离检测"
              onCheckedChange={(checked) =>
                onPatchNode((prev) => ({
                  ...prev,
                  distanceCheck: {
                    enabled: checked,
                    nearM: prev.distanceCheck?.nearM ?? 0,
                    farM: prev.distanceCheck?.farM ?? 500,
                    cameraId: distCameraId,
                  },
                  props: { ...prev.props, "camera-distance-check": checked },
                }))
              }
            />
          </PropertyRow>
          {distCheckEnabled && (
            <>
              <PropertyRow label="检测对象">
                <Select
                  value={distCameraId}
                  disabled={disabled}
                  onValueChange={(camId) =>
                    onPatchNode((prev) => ({
                      ...prev,
                      distanceCheck: {
                        enabled: true,
                        nearM: prev.distanceCheck?.nearM ?? 0,
                        farM: prev.distanceCheck?.farM ?? 500,
                        cameraId: camId,
                      },
                      props: { ...prev.props, "check-camera": camId },
                    }))
                  }
                >
                  <SelectTrigger
                    size="sm"
                    aria-label="检测对象"
                    className="h-6 rounded-[2px] text-xs"
                  >
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="activeCamera" className="text-xs">当前激活相机</SelectItem>
                    <SelectItem value="sky" className="text-xs">天空</SelectItem>
                    <SelectItem value="camera" className="text-xs">相机</SelectItem>
                    <SelectItem value="models" className="text-xs">模型层</SelectItem>
                    <SelectItem value="shapes" className="text-xs">形状</SelectItem>
                    <SelectItem value="plotting" className="text-xs">标绘层</SelectItem>
                    {cameras.map((cam) => (
                      <SelectItem key={cam.id} value={cam.id} className="text-xs">
                        {cam.name}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </PropertyRow>
              <PropertyRow label="近距 (m)">
                <ValidatedNumberInput
                  id={`${node.id}-dist-near`}
                  ariaLabel="近距距离"
                  disabled={disabled}
                  min={0}
                  max={100_000}
                  step={1}
                  value={node.distanceCheck?.nearM ?? 0}
                  onCommit={(nearM) =>
                    onPatchNode((prev) => ({
                      ...prev,
                      distanceCheck: {
                        enabled: true,
                        nearM: Math.max(0, nearM),
                        farM: Math.max(
                          Math.max(0, nearM),
                          prev.distanceCheck?.farM ?? 500,
                        ),
                        cameraId: distCameraId,
                      },
                    }))
                  }
                  className="h-6 rounded-[2px] text-xs"
                />
              </PropertyRow>
              <PropertyRow label="远距 (m)">
                <ValidatedNumberInput
                  id={`${node.id}-dist-far`}
                  ariaLabel="远距距离"
                  disabled={disabled}
                  min={0}
                  max={100_000}
                  step={1}
                  value={node.distanceCheck?.farM ?? 500}
                  onCommit={(farM) =>
                    onPatchNode((prev) => ({
                      ...prev,
                      distanceCheck: {
                        enabled: true,
                        nearM: prev.distanceCheck?.nearM ?? 0,
                        farM: Math.max(prev.distanceCheck?.nearM ?? 0, farM),
                        cameraId: distCameraId,
                      },
                    }))
                  }
                  className="h-6 rounded-[2px] text-xs"
                />
              </PropertyRow>
            </>
          )}
        </div>

        {scope === "full-3-group" && (
          <>
            <div className="flex flex-col gap-1.5 rounded-[2px] border border-border/60 bg-background/35 p-2">
              <span className="text-[11px] font-medium text-muted-foreground">
                相机视锥关系
              </span>
              <PropertyRow label="画面外也渲染">
                <Switch
                  checked={alwaysRender}
                  disabled={disabled}
                  aria-label="画面外也渲染"
                  onCheckedChange={(checked) => patchProps({ "always-render": checked })}
                />
              </PropertyRow>
              <PropertyRow label="视锥内外检测">
                <Switch
                  checked={frustumCheck}
                  disabled={disabled}
                  aria-label="视锥内外检测"
                  onCheckedChange={(checked) =>
                    onPatchNode((prev) => ({
                      ...prev,
                      frustumCheck: checked,
                      props: { ...prev.props, "camera-frustum-check": checked },
                    }))
                  }
                />
              </PropertyRow>
              {frustumCheck && (
                <PropertyRow label="检测相机">
                  <Select
                    value={frustumCameraId}
                    disabled={disabled}
                    onValueChange={(camId) => patchProps({ "check-frustum-camera": camId })}
                  >
                    <SelectTrigger
                      size="sm"
                      aria-label="检测相机"
                      className="h-6 rounded-[2px] text-xs"
                    >
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value="activeCamera" className="text-xs">
                        当前激活相机
                      </SelectItem>
                      {cameras.map((cam) => (
                        <SelectItem key={cam.id} value={cam.id} className="text-xs">
                          {cam.name}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </PropertyRow>
              )}
            </div>

            <div className="flex flex-col gap-1.5 rounded-[2px] border border-border/60 bg-background/35 p-2">
              <span className="text-[11px] font-medium text-muted-foreground">
                相机位置关系
              </span>
              <PropertyRow label="相机进入检测">
                <Switch
                  checked={roomEnabled}
                  disabled={disabled}
                  aria-label="相机进入检测"
                  onCheckedChange={(checked) => patchProps({ room: checked, isRoom: checked })}
                />
              </PropertyRow>
              {roomEnabled && (
                <>
                  <PropertyRow label="在外隐藏内部">
                    <Switch
                      checked={asBool(props["room-inside-culling"], true)}
                      disabled={disabled}
                      aria-label="在外隐藏内部"
                      onCheckedChange={(checked) => patchProps({ "room-inside-culling": checked })}
                    />
                  </PropertyRow>
                  <PropertyRow label="在内隐藏外部">
                    <Switch
                      checked={asBool(props["room-outside-culling"], true)}
                      disabled={disabled}
                      aria-label="在内隐藏外部"
                      onCheckedChange={(checked) =>
                        patchProps({ "room-outside-culling": checked })
                      }
                    />
                  </PropertyRow>
                  <PropertyRow label="在内隐藏天空">
                    <Switch
                      checked={asBool(props["room-sky-culling"], true)}
                      disabled={disabled}
                      aria-label="在内隐藏天空"
                      onCheckedChange={(checked) => patchProps({ "room-sky-culling": checked })}
                    />
                  </PropertyRow>
                  <PropertyRow label="在内隐藏植被">
                    <Switch
                      checked={asBool(props["room-foliage-culling"], true)}
                      disabled={disabled}
                      aria-label="在内隐藏植被"
                      onCheckedChange={(checked) =>
                        patchProps({ "room-foliage-culling": checked })
                      }
                    />
                  </PropertyRow>
                </>
              )}
            </div>
          </>
        )}
      </FieldGroup>
    </InspectorSection>
  )
}
