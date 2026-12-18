import {
  AlertTriangle,
  ChevronRight,
  Copy,
  Database,
  Lock,
  Trash2,
  Unlock,
} from "lucide-react"
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Field, FieldGroup } from "@/components/ui/field"
import {
  InputGroup,
  InputGroupAddon,
  InputGroupInput,
} from "@/components/ui/input-group"
import {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select"
import {
  InspectorSection,
  MAX_COORDINATE,
  PropertyRow,
  ValidatedNumberInput,
} from "@/components/inspector/primitives"
import {
  ModelQuickActionsDropdown,
  ModelRoleIcon,
  type ModelActionHandlers,
} from "@/components/model/ModelActionMenuItems"
import type { ModelRoleDefinition } from "@/lib/twinModelRoleRegistry"
import type {
  TwinMaterialDef,
  TwinSceneNode,
  TwinVector3,
} from "@/lib/twinSceneTypes"
import { cn } from "@/lib/utils"

/**
 * Shared top identity & quick-actions card for all 6 official Model inspector panels.
 */
export function ModelInspectorHeaderCard({
  node,
  definition,
  instanceCount,
  actionHandlers,
  canExpandSubmeshes = false,
  onDelete,
  disabled = false,
  className,
}: {
  node: TwinSceneNode
  definition: ModelRoleDefinition
  instanceCount: number | null
  actionHandlers: ModelActionHandlers
  canExpandSubmeshes?: boolean
  onDelete?: () => void
  disabled?: boolean
  className?: string
}) {
  return (
    <div
      className={cn(
        "flex items-center justify-between gap-2 border-b border-border/60 bg-card/40 px-3 py-2",
        className,
      )}
    >
      <div className="flex min-w-0 items-center gap-1.5">
        <ModelRoleIcon kind={definition.iconKind} />
        <span className="truncate text-xs font-medium text-foreground">
          {node.name}
        </span>
        {instanceCount !== null && (
          <span className="shrink-0 font-mono text-[11px] text-muted-foreground">
            [{instanceCount}]
          </span>
        )}
      </div>
      <div className="flex shrink-0 items-center gap-1">
        <Badge
          variant="secondary"
          className="h-5 rounded-[2px] px-1.5 text-[10px] font-normal"
        >
          {definition.inspectorSubtitle}
        </Badge>
        {definition.badgeTag && (
          <Badge
            variant="outline"
            className="h-5 rounded-[2px] px-1 font-mono text-[9px] text-muted-foreground"
          >
            {definition.badgeTag}
          </Badge>
        )}
        <span className="font-mono text-[10px] text-muted-foreground">v4.7.14</span>
        <ModelQuickActionsDropdown
          node={node}
          handlers={actionHandlers}
          canExpandSubmeshes={canExpandSubmeshes}
          disabled={disabled}
        />
        {onDelete && (
          <Button
            type="button"
            variant="ghost"
            size="icon-xs"
            disabled={disabled}
            aria-label="删除节点"
            onClick={onDelete}
            className="text-muted-foreground hover:text-destructive"
          >
            <Trash2 className="size-3.5" aria-hidden="true" />
          </Button>
        )}
      </div>
    </div>
  )
}

/**
 * Shared top `材质：` bar for `网格模型` (`mesh`, allowing independent material cloning)
 * and `网格模型实例` (`thin-instance`, enforcing shared material propagation across peers).
 */
export function ModelMaterialHeaderBar({
  definition,
  currentMaterial,
  selectableMaterials,
  disabledMaterialIds,
  lockedReadOnly = false,
  emptyPlaceholder = "默认材质",
  onAssignMaterial,
  onCloneIndependentMaterial,
  onJumpToMaterial,
  disabled = false,
  className,
}: {
  definition: Pick<
    ModelRoleDefinition,
    "supportsIndependentMaterialClone" | "supportsSharedMaterialSync"
  >
  currentMaterial: TwinMaterialDef | undefined
  selectableMaterials: readonly TwinMaterialDef[]
  disabledMaterialIds?: ReadonlySet<string>
  lockedReadOnly?: boolean
  emptyPlaceholder?: string
  onAssignMaterial: (materialId: string) => void
  onCloneIndependentMaterial?: () => void
  onJumpToMaterial?: (materialId: string) => void
  disabled?: boolean
  className?: string
}) {
  return (
    <div
      className={cn(
        "flex items-center gap-1.5 border-b border-border/60 bg-muted/20 px-3 py-1.5 text-xs",
        className,
      )}
    >
      <span className="shrink-0 text-muted-foreground">材质：</span>
      {lockedReadOnly ? (
        <span className="min-w-0 flex-1 truncate font-medium text-foreground">
          {currentMaterial?.name ?? emptyPlaceholder}
        </span>
      ) : (
        <Select
          value={currentMaterial?.id ?? "__none__"}
          disabled={disabled}
          onValueChange={onAssignMaterial}
        >
          <SelectTrigger
            size="sm"
            aria-label="选择材质"
            className="h-6 min-w-0 flex-1 rounded-[2px] px-1.5 text-xs data-[size=sm]:h-6"
          >
            <SelectValue placeholder={emptyPlaceholder}>
              {currentMaterial?.name ?? emptyPlaceholder}
            </SelectValue>
          </SelectTrigger>
          <SelectContent>
            <SelectGroup>
              <SelectItem value="__none__" className="text-xs">
                {emptyPlaceholder}
              </SelectItem>
              {selectableMaterials.map((m) => (
                <SelectItem
                  key={m.id}
                  value={m.id}
                  disabled={
                    Boolean(disabledMaterialIds?.has(m.id)) &&
                    m.id !== currentMaterial?.id
                  }
                  className="text-xs"
                >
                  {m.name}
                </SelectItem>
              ))}
            </SelectGroup>
          </SelectContent>
        </Select>
      )}
      {definition.supportsSharedMaterialSync ? (
        <Badge
          variant="outline"
          title="网格模型实例共享同一源材质，修改将同步应用到全部实例"
          className="h-5 shrink-0 px-1 text-[9px] text-primary"
        >
          共享
        </Badge>
      ) : (
        !lockedReadOnly &&
        definition.supportsIndependentMaterialClone &&
        onCloneIndependentMaterial && (
          <Button
            type="button"
            variant="ghost"
            size="icon-xs"
            disabled={disabled}
            title="基于当前材质创建独立材质"
            aria-label="基于当前材质创建独立材质"
            onClick={onCloneIndependentMaterial}
          >
            <Copy className="size-3" aria-hidden="true" />
          </Button>
        )
      )}
      <Button
        type="button"
        variant="ghost"
        size="icon-xs"
        disabled={disabled || !currentMaterial}
        title="跳转编辑该材质"
        aria-label="编辑材质"
        onClick={() => {
          if (currentMaterial) onJumpToMaterial?.(currentMaterial.id)
        }}
      >
        <ChevronRight className="size-3.5" aria-hidden="true" />
      </Button>
    </div>
  )
}

/**
 * Shared 1:1 `变换` (`位置` / `旋转` / `缩放` + proportional scale lock + section & row `恢复默认`)
 * section reused across `场景模型`, `网格模型`, `网格模型实例`, `模型组`, `库模型实例`, and `模型路径`.
 */
export function ModelTransformSection({
  idPrefix = "model-tf",
  open,
  onOpenChange,
  showPosRot = true,
  effPos,
  effRot,
  effScale,
  scaleLocked,
  onToggleScaleLocked,
  onCommitPositionAxis,
  onCommitRotationAxis,
  onCommitScaleAxis,
  onResetPosition,
  onResetRotation,
  onResetScale,
  onResetAllTransform,
  disabled = false,
  originOffsetWarning = false,
}: {
  idPrefix?: string
  open: boolean
  onOpenChange: (open: boolean) => void
  showPosRot?: boolean
  effPos: TwinVector3
  effRot: TwinVector3
  effScale: TwinVector3
  scaleLocked: boolean
  onToggleScaleLocked: () => void
  onCommitPositionAxis: (axis: 0 | 1 | 2, value: number) => void
  onCommitRotationAxis: (axis: 0 | 1 | 2, value: number) => void
  onCommitScaleAxis: (axis: 0 | 1 | 2, value: number) => void
  onResetPosition: () => void
  onResetRotation: () => void
  onResetScale: () => void
  onResetAllTransform: () => void
  disabled?: boolean
  originOffsetWarning?: boolean
}) {
  return (
    <InspectorSection
      title="变换"
      open={open}
      onOpenChange={onOpenChange}
      onReset={onResetAllTransform}
      menuDisabled={disabled}
    >
      <FieldGroup className="gap-1.5 px-2.5 py-2">
        {showPosRot && (
          <>
            <PropertyRow
              label="位置"
              onReset={onResetPosition}
              roleDescriptor={{ defaultValue: [0, 0, 0], currentValue: effPos }}
            >
              <div className="grid w-full grid-cols-3 gap-1">
                {(["X", "Y", "Z"] as const).map((ax, idx) => (
                  <ValidatedNumberInput
                    key={`pos-${ax}`}
                    id={`${idPrefix}-pos-${ax}`}
                    ariaLabel={`位置 ${ax}`}
                    prefix={ax}
                    value={Number(effPos[idx]!.toFixed(3))}
                    min={-MAX_COORDINATE}
                    max={MAX_COORDINATE}
                    step={0.5}
                    disabled={disabled}
                    onCommit={(val) => onCommitPositionAxis(idx as 0 | 1 | 2, val)}
                  />
                ))}
              </div>
            </PropertyRow>
            <PropertyRow
              label="旋转"
              onReset={onResetRotation}
              roleDescriptor={{ defaultValue: [0, 0, 0], currentValue: effRot }}
            >
              <div className="grid w-full grid-cols-3 gap-1">
                {(["X", "Y", "Z"] as const).map((ax, idx) => (
                  <ValidatedNumberInput
                    key={`rot-${ax}`}
                    id={`${idPrefix}-rot-${ax}`}
                    ariaLabel={`旋转 ${ax}`}
                    prefix={ax}
                    value={Number(effRot[idx]!.toFixed(2))}
                    min={-360}
                    max={360}
                    step={5}
                    disabled={disabled}
                    onCommit={(val) => onCommitRotationAxis(idx as 0 | 1 | 2, val)}
                  />
                ))}
              </div>
            </PropertyRow>
          </>
        )}
        <PropertyRow
          label="缩放"
          onReset={onResetScale}
          roleDescriptor={{ defaultValue: [1, 1, 1], currentValue: effScale }}
        >
          <div className="flex w-full items-center gap-1">
            <div className="grid min-w-0 flex-1 grid-cols-3 gap-1">
              {(["X", "Y", "Z"] as const).map((ax, idx) => (
                <ValidatedNumberInput
                  key={`scl-${ax}`}
                  id={`${idPrefix}-scale-${ax}`}
                  ariaLabel={`缩放 ${ax}`}
                  prefix={ax}
                  value={Number(effScale[idx]!.toFixed(3))}
                  min={-1000}
                  max={1000}
                  step={0.1}
                  disabled={disabled}
                  onCommit={(val) => onCommitScaleAxis(idx as 0 | 1 | 2, val)}
                />
              ))}
            </div>
            <Button
              type="button"
              variant="ghost"
              size="icon-xs"
              disabled={disabled}
              aria-label="等比缩放锁定"
              title={scaleLocked ? "等比缩放已锁定" : "自由分轴缩放"}
              onClick={onToggleScaleLocked}
              className={
                scaleLocked
                  ? "text-primary"
                  : "text-muted-foreground"
              }
            >
              {scaleLocked ? (
                <Lock className="size-3" aria-hidden="true" />
              ) : (
                <Unlock className="size-3" aria-hidden="true" />
              )}
            </Button>
          </div>
        </PropertyRow>
        {originOffsetWarning && (
          <Alert variant="destructive" className="px-2.5 py-2 text-xs">
            <AlertTriangle className="size-3.5" aria-hidden="true" />
            <AlertTitle className="text-xs">世界坐标偏移较大</AlertTitle>
            <AlertDescription className="text-[11px]">
              世界坐标偏移超过 1km，建议启用独立原点或校准世界原点
            </AlertDescription>
          </Alert>
        )}
      </FieldGroup>
    </InspectorSection>
  )
}

/**
 * Shared 1:1 `由名称控制` (`控制显示`: `物体名称`/`是否显示`; `控制颜色`: `物体名称`/`物体颜色`)
 * configuration card built with `shadcn/ui` `FieldGroup` + `InputGroup` + semantic tokens.
 * Used in `InspectorPanel.tsx` (`数据` tab) for `场景模型` (`gltf`) roots.
 */
export function ModelByNameDataControlCard({
  open = true,
  onOpenChange,
  locked,
  onToggleLock,
  controlVisibleNameField,
  controlVisibleValueField,
  controlColorNameField,
  controlColorValueField,
  onPatchFields,
  onResetFields,
  disabled = false,
}: {
  open?: boolean
  onOpenChange?: (open: boolean) => void
  locked?: boolean
  onToggleLock?: () => void
  controlVisibleNameField: string
  controlVisibleValueField: string
  controlColorNameField: string
  controlColorValueField: string
  onPatchFields: (patch: Record<string, string>) => void
  onResetFields?: () => void
  disabled?: boolean
}) {
  return (
    <InspectorSection
      title="由名称控制"
      open={open}
      onOpenChange={onOpenChange ?? (() => {})}
      locked={locked}
      onToggleLock={onToggleLock}
      onReset={onResetFields}
      menuDisabled={disabled}
    >
      <FieldGroup className="gap-2 px-2.5 py-2">
        <div className="flex flex-col gap-1.5 rounded-[3px] border border-border/60 bg-card/40 p-2">
          <span className="text-[11px] font-medium text-muted-foreground">
            控制显示
          </span>
          <Field orientation="horizontal" className="items-center gap-2">
            <span className="w-16 shrink-0 text-xs text-muted-foreground">
              物体名称
            </span>
            <InputGroup className="h-6 rounded-[2px]">
              <InputGroupAddon align="inline-start" className="pl-1.5 pr-0.5">
                <Database className="size-3 text-muted-foreground" aria-hidden="true" />
              </InputGroupAddon>
              <InputGroupInput
                aria-label="控制显示-物体名称"
                placeholder="拖入或输入字段 (如 name)"
                disabled={disabled}
                value={controlVisibleNameField}
                onChange={(e) =>
                  onPatchFields({
                    controlVisibleNameField: e.target.value,
                    "visible-mesh-name": e.target.value,
                  })
                }
                className="h-6 px-1.5 text-xs"
              />
            </InputGroup>
          </Field>
          <Field orientation="horizontal" className="items-center gap-2">
            <span className="w-16 shrink-0 text-xs text-muted-foreground">
              是否显示
            </span>
            <InputGroup className="h-6 rounded-[2px]">
              <InputGroupAddon align="inline-start" className="pl-1.5 pr-0.5">
                <Database className="size-3 text-muted-foreground" aria-hidden="true" />
              </InputGroupAddon>
              <InputGroupInput
                aria-label="控制显示-是否显示"
                placeholder="拖入或输入字段 (如 visible)"
                disabled={disabled}
                value={controlVisibleValueField}
                onChange={(e) =>
                  onPatchFields({
                    controlVisibleValueField: e.target.value,
                    "visible-mesh-value": e.target.value,
                  })
                }
                className="h-6 px-1.5 text-xs"
              />
            </InputGroup>
          </Field>
        </div>

        <div className="flex flex-col gap-1.5 rounded-[3px] border border-border/60 bg-card/40 p-2">
          <span className="text-[11px] font-medium text-muted-foreground">
            控制颜色
          </span>
          <Field orientation="horizontal" className="items-center gap-2">
            <span className="w-16 shrink-0 text-xs text-muted-foreground">
              物体名称
            </span>
            <InputGroup className="h-6 rounded-[2px]">
              <InputGroupAddon align="inline-start" className="pl-1.5 pr-0.5">
                <Database className="size-3 text-muted-foreground" aria-hidden="true" />
              </InputGroupAddon>
              <InputGroupInput
                aria-label="控制颜色-物体名称"
                placeholder="拖入或输入字段 (如 name)"
                disabled={disabled}
                value={controlColorNameField}
                onChange={(e) =>
                  onPatchFields({
                    controlColorNameField: e.target.value,
                    "color-mesh-name": e.target.value,
                  })
                }
                className="h-6 px-1.5 text-xs"
              />
            </InputGroup>
          </Field>
          <Field orientation="horizontal" className="items-center gap-2">
            <span className="w-16 shrink-0 text-xs text-muted-foreground">
              物体颜色
            </span>
            <InputGroup className="h-6 rounded-[2px]">
              <InputGroupAddon align="inline-start" className="pl-1.5 pr-0.5">
                <Database className="size-3 text-muted-foreground" aria-hidden="true" />
              </InputGroupAddon>
              <InputGroupInput
                aria-label="控制颜色-物体颜色"
                placeholder="拖入或输入字段 (如 color)"
                disabled={disabled}
                value={controlColorValueField}
                onChange={(e) =>
                  onPatchFields({
                    controlColorValueField: e.target.value,
                    "color-mesh-value": e.target.value,
                  })
                }
                className="h-6 px-1.5 text-xs"
              />
            </InputGroup>
          </Field>
        </div>
      </FieldGroup>
    </InspectorSection>
  )
}
