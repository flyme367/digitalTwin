import {
  Box,
  FolderTree,
  Layers,
  MoreHorizontal,
  Network,
  RotateCcw,
  Sparkles,
  Trees,
  Upload,
} from "lucide-react"
import { Button } from "@/components/ui/button"
import {
  ContextMenuItem,
  ContextMenuSeparator,
} from "@/components/ui/context-menu"
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu"
import {
  resolveModelContextMenuSpec,
  type ModelContextActionId,
  type ModelRoleIconKind,
} from "@/lib/twinModelRoleRegistry"
import type { TwinSceneNode } from "@/lib/twinSceneTypes"
import { cn } from "@/lib/utils"

export interface ModelActionHandlers {
  onReplaceSceneModel?: (nodeId: string) => void
  onExpandSceneSubmeshes?: (nodeId: string) => void
  onCreateLinkedInstance?: (nodeId: string) => void
  onCreateModelPath?: (parentId: string) => void
  onSprayVegetationCluster?: (brushNodeId: string) => void
  onResetModelDefaults?: (nodeId: string) => void
}

export function ModelRoleIcon({
  kind,
  className,
}: {
  kind: ModelRoleIconKind
  className?: string
}) {
  switch (kind) {
    case "trees":
      return <Trees className={cn("size-3.5 shrink-0 text-primary", className)} aria-hidden="true" />
    case "network":
      return <Network className={cn("size-3.5 shrink-0 text-primary", className)} aria-hidden="true" />
    case "layers":
      return <Layers className={cn("size-3.5 shrink-0 text-primary", className)} aria-hidden="true" />
    case "box":
      return <Box className={cn("size-3.5 shrink-0 text-primary", className)} aria-hidden="true" />
  }
}

function actionIcon(id: ModelContextActionId) {
  switch (id) {
    case "replace-model":
      return <Upload className="size-3.5" aria-hidden="true" />
    case "expand-submeshes":
      return <FolderTree className="size-3.5" aria-hidden="true" />
    case "create-linked-instance":
      return <Layers className="size-3.5" aria-hidden="true" />
    case "create-model-path":
      return <Network className="size-3.5" aria-hidden="true" />
    case "spray-vegetation":
      return <Sparkles className="size-3.5" aria-hidden="true" />
    case "reset-defaults":
      return <RotateCcw className="size-3.5" aria-hidden="true" />
  }
}

function isActionSupported(id: ModelContextActionId, handlers: ModelActionHandlers): boolean {
  switch (id) {
    case "replace-model":
      return Boolean(handlers.onReplaceSceneModel)
    case "expand-submeshes":
      return Boolean(handlers.onExpandSceneSubmeshes)
    case "create-linked-instance":
      return Boolean(handlers.onCreateLinkedInstance)
    case "create-model-path":
      return Boolean(handlers.onCreateModelPath)
    case "spray-vegetation":
      return Boolean(handlers.onSprayVegetationCluster)
    case "reset-defaults":
      return Boolean(handlers.onResetModelDefaults)
  }
}

function invokeModelAction(
  id: ModelContextActionId,
  nodeId: string,
  handlers: ModelActionHandlers,
) {
  switch (id) {
    case "replace-model":
      handlers.onReplaceSceneModel?.(nodeId)
      break
    case "expand-submeshes":
      handlers.onExpandSceneSubmeshes?.(nodeId)
      break
    case "create-linked-instance":
      handlers.onCreateLinkedInstance?.(nodeId)
      break
    case "create-model-path":
      handlers.onCreateModelPath?.(nodeId)
      break
    case "spray-vegetation":
      handlers.onSprayVegetationCluster?.(nodeId)
      break
    case "reset-defaults":
      handlers.onResetModelDefaults?.(nodeId)
      break
  }
}

/**
 * Shared compound `ContextMenuItem` fragment rendered inside `LayerList.tsx` for any
 * of the 6 official Model types (+ derived sub-nodes), driven by `twinModelRoleRegistry`.
 */
export function ModelContextMenuItems({
  node,
  handlers,
  canExpandSubmeshes = false,
  disabled = false,
}: {
  node: TwinSceneNode | undefined
  handlers: ModelActionHandlers
  canExpandSubmeshes?: boolean
  disabled?: boolean
}) {
  if (!node) return null
  const actions = resolveModelContextMenuSpec(node, { canExpandSubmeshes }).filter((a) =>
    isActionSupported(a.id, handlers),
  )
  if (actions.length === 0) return null

  return (
    <>
      {actions.map((act) => (
        <ContextMenuItem
          key={act.id}
          disabled={disabled}
          onSelect={() => invokeModelAction(act.id, node.id, handlers)}
        >
          {actionIcon(act.id)}
          <span>{act.label}</span>
        </ContextMenuItem>
      ))}
      <ContextMenuSeparator />
    </>
  )
}

/**
 * Shared compound `DropdownMenu` quick-actions button rendered inside `ModelNodeInspector`'s
 * header card so users get the exact same role-specific actions & 1-click reset-to-defaults
 * directly in the right configuration panel.
 */
export function ModelQuickActionsDropdown({
  node,
  handlers,
  canExpandSubmeshes = false,
  disabled = false,
  className,
}: {
  node: TwinSceneNode
  handlers: ModelActionHandlers
  canExpandSubmeshes?: boolean
  disabled?: boolean
  className?: string
}) {
  const actions = resolveModelContextMenuSpec(node, { canExpandSubmeshes }).filter((a) =>
    isActionSupported(a.id, handlers),
  )
  if (actions.length === 0) return null

  const primaryActions = actions.filter((a) => a.id !== "reset-defaults")
  const resetAction = actions.find((a) => a.id === "reset-defaults")

  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button
          type="button"
          variant="ghost"
          size="icon-xs"
          disabled={disabled}
          aria-label="模型默认配置菜单"
          title="模型默认配置与快捷操作"
          className={cn("text-muted-foreground hover:text-foreground", className)}
        >
          <MoreHorizontal className="size-3.5" aria-hidden="true" />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-44 text-xs">
        {primaryActions.map((act) => (
          <DropdownMenuItem
            key={act.id}
            disabled={disabled}
            onSelect={() => invokeModelAction(act.id, node.id, handlers)}
            className="gap-2 text-xs"
          >
            {actionIcon(act.id)}
            <span>{act.label}</span>
          </DropdownMenuItem>
        ))}
        {primaryActions.length > 0 && resetAction && <DropdownMenuSeparator />}
        {resetAction && (
          <DropdownMenuItem
            disabled={disabled}
            onSelect={() => invokeModelAction("reset-defaults", node.id, handlers)}
            className="gap-2 text-xs"
          >
            {actionIcon("reset-defaults")}
            <span>{resetAction.label}</span>
          </DropdownMenuItem>
        )}
      </DropdownMenuContent>
    </DropdownMenu>
  )
}
