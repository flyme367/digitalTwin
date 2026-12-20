import { useState } from "react"
import { Layers, Link2, Network } from "lucide-react"
import { Badge } from "@/components/ui/badge"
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
import { Slider } from "@/components/ui/slider"
import { Switch } from "@/components/ui/switch"
import {
  ColorPickerRow,
  InspectorSection,
  PropertyRow,
  SHANHAIBI_TOOLTIPS,
  ValidatedNumberInput,
} from "@/components/inspector/primitives"
import {
  ModelInspectorHeaderCard,
  ModelMaterialHeaderBar,
  ModelOriginSettingsAccordion,
  ModelPathBasicControls,
  ModelPhysicsSection,
  ModelPickableControls,
  ModelPopupPanelSection,
  ModelSceneFileSection,
  ModelSchemaExtraSections,
  ModelSpatialCheckSection,
  ModelTransformSection,
  ModelVegetationBasicControls,
  ModelVegetationDiffSection,
  type ModelActionHandlers,
  type PopupBoardOptionRef,
} from "@/components/model"
import type { EditableLayer, TwinSelectedTarget } from "@/lib/editorTypes"
import type { Vector } from "@/lib/projects"
import { canDeleteTwinNode, isPhysicsEnabledOnNode } from "@/lib/twinFxSceneAuthoring"
import {
  countModelNodeInstances,
  createLinkedMeshInstance,
  readModelPathConfig,
  resolveModelInspectorRole,
  syncEnclosureWallNode,
  syncSharedInstanceMaterial,
  type ModelInspectorRole,
} from "@/lib/twinModelAuthoring"
import {
  getModelRoleDefinition,
  resetModelNodeAllDefaults,
  resetModelNodeSectionDefaults,
  type ModelRoleDefinition,
} from "@/lib/twinModelRoleRegistry"
import {
  cloneIndependentMaterialForNode,
  isInternalHiddenMaterial,
  isMaterialUnableToReplace,
} from "@/lib/twinSurfaceAuthoring"
import type {
  TwinCameraDef,
  TwinMaterialDef,
  TwinSceneDocument,
  TwinSceneNode,
  TwinVector3,
} from "@/lib/twinSceneTypes"

export interface ModelNodeInspectorProps {
  scene: TwinSceneDocument
  node: TwinSceneNode
  selectedLayer?: EditableLayer | null
  boards?: readonly PopupBoardOptionRef[]
  liveTransform?: {
    id: string
    center: Vector
    size: Vector
    rotation?: number
    rotationEuler?: Vector
  } | null
  disabled?: boolean
  onSelectTarget: (target: TwinSelectedTarget) => void
  onTwinSubTabChange?: (tab: "scene" | "material" | "helper") => void
  onUpdateScene: (updater: (prev: TwinSceneDocument) => TwinSceneDocument) => void
  onUpdateLayer?: (layerId: string, patch: Partial<EditableLayer>) => void
  onDeleteTarget?: (target: TwinSelectedTarget) => void
  onReplaceSceneModel?: (nodeId: string) => void
  onExpandSceneSubmeshes?: (nodeId: string) => void
  onCreateModelPath?: (parentId: string) => void
  onSyncModelPath?: (pathNodeId: string) => void
  onEditEnclosure?: (enclosureId: string) => void
  onSprayVegetationCluster?: (brushNodeId: string) => void
}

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

function asVec3(val: unknown, fallback: TwinVector3): TwinVector3 {
  if (Array.isArray(val) && val.length >= 3) {
    const x = Number(val[0])
    const y = Number(val[1])
    const z = Number(val[2])
    if (Number.isFinite(x) && Number.isFinite(y) && Number.isFinite(z)) return [x, y, z]
  }
  return fallback
}

function normalizeBillboardChoice(raw: unknown): "0" | "7" | "2" {
  if (raw === "7" || raw === "all" || raw === "always") return "7"
  if (raw === "2" || raw === "y" || raw === "vertical" || raw === "verticalOnly") return "2"
  return "0"
}

/**
 * Dedicated 1:1 Shanhaibi v4.7.14 property inspector covering all 6 Model (`模型`) node types
 * (`场景模型`, `网格模型`, `网格模型实例`, `模型组`, `库模型`, `植被笔刷`) plus 5 derived sub-nodes
 * (`源网格组`, `库模型实例`, `内联库高性能模型`, `模型路径`, `植被` 容器), composed from shared
 * `shadcn/ui` building blocks in `@/components/model`.
 */
export function ModelNodeInspector({
  scene,
  node,
  selectedLayer,
  boards = [],
  liveTransform,
  disabled = false,
  onSelectTarget,
  onTwinSubTabChange,
  onUpdateScene,
  onUpdateLayer,
  onDeleteTarget,
  onReplaceSceneModel,
  onExpandSceneSubmeshes,
  onCreateModelPath,
  onSyncModelPath,
  onEditEnclosure,
  onSprayVegetationCluster,
}: ModelNodeInspectorProps) {
  const role: ModelInspectorRole = resolveModelInspectorRole(node) ?? "mesh"
  const baseRoleDef = getModelRoleDefinition(role)
  const props = node.props ?? {}
  const rawKpt = asStr(props.kitPieceType, "")
  const isInlineContainer = rawKpt === "piece-group"
  const isInlinePrimitiveLeaf = rawKpt === "inline-primitive-leaf"
  const isInlineLibraryModelVariant =
    role === "library-inline-mesh" && props.inlineMeshKind === "inline-library-model"
  const roleDef: ModelRoleDefinition = isInlineContainer
    ? { ...baseRoleDef, title: "内联节点", inspectorSubtitle: "内联节点", sections: ["basic"] }
    : isInlinePrimitiveLeaf
      ? { ...baseRoleDef, title: "图元节点", inspectorSubtitle: "图元节点", sections: ["basic"] }
      : isInlineLibraryModelVariant
        ? { ...baseRoleDef, title: "内联库模型节点", inspectorSubtitle: "内联库模型节点" }
        : baseRoleDef
  const isStandardModelGroup = role === "model-group" && !isInlineContainer && !isInlinePrimitiveLeaf
  const allNodes = scene.nodes ?? []
  const cameras: TwinCameraDef[] = scene.cameras ?? []
  const selectableMaterials = (scene.materials ?? []).filter(
    (m) => !isInternalHiddenMaterial(m, allNodes) && !isMaterialUnableToReplace(m),
  )

  const [basicOpen, setBasicOpen] = useState(true)
  const [modelSettingsOpen, setModelSettingsOpen] = useState(true)
  const [transformOpen, setTransformOpen] = useState(true)
  const [scaleLocked, setScaleLocked] = useState(true)
  const [panelOpen, setPanelOpen] = useState(Boolean(node.popup?.enabled ?? props.panel))
  const [physicsOpen, setPhysicsOpen] = useState(isPhysicsEnabledOnNode(node))
  const [spatialOpen, setSpatialOpen] = useState(
    Boolean(
      node.distanceCheck?.enabled ??
        props["camera-distance-check"] ??
        node.frustumCheck ??
        props["camera-frustum-check"] ??
        props.room ??
        props.isRoom,
    ),
  )
  const [diffOpen, setDiffOpen] = useState(asBool(props["tree-differentiation"], true))

  const pairedLayerId =
    selectedLayer?.id ??
    (typeof props.sourceLayerId === "string" && props.sourceLayerId ? props.sourceLayerId : undefined)

  const patchNode = (updater: (prev: TwinSceneNode) => TwinSceneNode) => {
    onUpdateScene((prev) => ({
      ...prev,
      nodes: (prev.nodes ?? []).map((n) => (n.id === node.id ? updater(n) : n)),
    }))
  }

  const patchProps = (patch: Record<string, unknown>, syncPath = false) => {
    const inheritedKeys = ["receive-ao-area", "ssr-enabled", "ssr-depth"].filter((k) => k in patch)
    onUpdateScene((prev) => {
      const updated: TwinSceneDocument = {
        ...prev,
        nodes: (prev.nodes ?? []).map((n) => {
          if (n.id === node.id) {
            return { ...n, props: { ...n.props, ...patch } }
          }
          if (
            role === "library-manager" &&
            inheritedKeys.length > 0 &&
            n.parentId === node.id &&
            n.props?.kitPieceType === "model-piece-v2" &&
            n.props
          ) {
            let changed = false
            const nextChildProps = { ...n.props }
            for (const k of inheritedKeys) {
              if (k in nextChildProps) {
                delete nextChildProps[k]
                changed = true
              }
            }
            return changed ? { ...n, props: nextChildProps } : n
          }
          return n
        }),
      }
      return syncPath && role === "enclosure"
        ? syncEnclosureWallNode(updated, node.id)
        : updated
    })
    if (syncPath && role === "model-path") {
      onSyncModelPath?.(node.id)
    }
  }

  const commitName = (nextName: string) => {
    patchNode((prev) => ({ ...prev, name: nextName }))
    if (pairedLayerId && onUpdateLayer) {
      onUpdateLayer(pairedLayerId, { name: nextName })
    }
  }

  const pos: TwinVector3 =
    liveTransform && liveTransform.id === pairedLayerId
      ? [liveTransform.center[0], liveTransform.center[1], liveTransform.center[2]]
      : asVec3(node.position, [0, 0, 0])
  const rot: TwinVector3 =
    liveTransform?.rotationEuler && liveTransform.id === pairedLayerId
      ? [
          liveTransform.rotationEuler[0],
          liveTransform.rotationEuler[1],
          liveTransform.rotationEuler[2],
        ]
      : asVec3(node.rotationDeg, [0, 0, 0])
  const scale: TwinVector3 = asVec3(node.scale, [1, 1, 1])

  const commitPositionAxis = (axis: 0 | 1 | 2, val: number) => {
    const nextPos: TwinVector3 = [...pos] as TwinVector3
    nextPos[axis] = val
    patchNode((prev) => ({ ...prev, position: nextPos }))
    if (pairedLayerId && onUpdateLayer) {
      onUpdateLayer(pairedLayerId, { center: nextPos })
    }
  }

  const commitRotationAxis = (axis: 0 | 1 | 2, val: number) => {
    const nextRot: TwinVector3 = [...rot] as TwinVector3
    nextRot[axis] = val
    patchNode((prev) => ({ ...prev, rotationDeg: nextRot }))
    if (pairedLayerId && onUpdateLayer && axis === 1) {
      onUpdateLayer(pairedLayerId, { rotation: val })
    }
  }

  const commitScaleAxis = (axis: 0 | 1 | 2, val: number) => {
    const safeVal = Math.abs(val) < 1e-4 ? (val < 0 ? -0.001 : 0.001) : val
    const nextScale: TwinVector3 = [...scale] as TwinVector3
    if (scaleLocked) {
      const prevAxis = Math.abs(scale[axis]) > 1e-4 ? scale[axis] : 1
      const ratio = safeVal / prevAxis
      nextScale[0] = Number((scale[0] * ratio).toFixed(4))
      nextScale[1] = Number((scale[1] * ratio).toFixed(4))
      nextScale[2] = Number((scale[2] * ratio).toFixed(4))
      nextScale[axis] = safeVal
    } else {
      nextScale[axis] = safeVal
    }
    patchNode((prev) => ({ ...prev, scale: nextScale }))
    if (role === "model-path") {
      onSyncModelPath?.(node.id)
    }
  }

  const showOriginSettings =
    role === "scene-model" ||
    role === "source-mesh-group" ||
    role === "library-manager" ||
    role === "vegetation-brush"
  const showTransformPosRot =
    roleDef.sections.includes("transform") && role !== "model-path"

  const hasExpandedSubmeshes =
    role === "scene-model" &&
    allNodes.some(
      (n) => n.parentId === node.id || n.props?.gltfRootId === node.id,
    )
  const canExpandSubmeshes =
    role === "scene-model" &&
    !hasExpandedSubmeshes &&
    props.encryptedGlb !== true &&
    Boolean(asStr(props.modelUrl ?? props.gltfUrl))

  const createLinkedInstanceForSelf = (sourceNodeId: string) => {
    let createdId: string | null = null
    onUpdateScene((prev) => {
      const res = createLinkedMeshInstance({
        scene: prev,
        sourceNodeId,
        makeId: () => `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`,
      })
      createdId = res.createdInstanceId
      return res.nextScene
    })
    if (createdId) {
      onSelectTarget({ kind: "node", id: createdId })
    }
  }

  const actionHandlers: ModelActionHandlers = {
    onReplaceSceneModel,
    onExpandSceneSubmeshes,
    onCreateLinkedInstance: createLinkedInstanceForSelf,
    onCreateModelPath,
    onSprayVegetationCluster,
    onResetModelDefaults: () => {
      patchNode((prev) => resetModelNodeAllDefaults(prev))
      if (pairedLayerId && onUpdateLayer && roleDef.sections.includes("transform")) {
        onUpdateLayer(pairedLayerId, {
          center: [...roleDef.defaults.position],
          rotation: roleDef.defaults.rotationDeg[1],
        })
      }
      if (role === "model-path") {
        onSyncModelPath?.(node.id)
      }
    },
  }

  const isVisible = node.visible !== false
  const isNightOnly = Boolean(node.nightOnly ?? props["show-at-night"])
  const syncRotation = asBool(props["sync-rotation"] ?? props.followPathRotation, true)
  const opacityPct = Math.round(Math.max(0, Math.min(100, (node.opacity ?? 1) * 100)))
  const billboardChoice = normalizeBillboardChoice(props.billboard ?? props.faceCamera)
  const useVertexColor = asBool(props["use-vertex-color"] ?? props.useVertexColors, false)
  const vertexColor = asStr(props["vertex-color"], "#FFFFFF")
  const customSsrDepth = asBool(props["custom-SSR-depth"], false)
  const ssrDepthVal = asNum(props["SSR-depth"] ?? props.reflectionThickness, 10)

  const currentMaterial = node.materialId
    ? (scene.materials ?? []).find((m) => m.id === node.materialId)
    : undefined

  const handleAssignMaterial = (nextMatId: string) => {
    const resolvedId = nextMatId === "__none__" ? undefined : nextMatId
    if (role === "mesh-instance") {
      onUpdateScene((prev) => syncSharedInstanceMaterial(prev, node.id, resolvedId))
    } else {
      patchNode((prev) => {
        if (resolvedId) return { ...prev, materialId: resolvedId }
        const { materialId: _omit, ...rest } = prev
        return rest
      })
    }
    if (pairedLayerId && onUpdateLayer) {
      onUpdateLayer(pairedLayerId, { materialId: resolvedId })
    }
  }

  const handleCloneIndependentMaterial = () => {
    const sourceMat = currentMaterial ?? {
      id: "mat-default",
      name: `${node.name}_材质`,
      kind: "pbr" as const,
      pbr: { albedoColor: "#cbd5e1", metallic: 0, roughness: 0.7 },
    }
    const nextId = `mat-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`
    onUpdateScene((prev) => {
      const cloned = cloneIndependentMaterialForNode(prev.materials ?? [], sourceMat, nextId)
      return {
        ...prev,
        materials: [...(prev.materials ?? []), cloned],
        nodes: (prev.nodes ?? []).map((n) =>
          n.id === node.id ? { ...n, materialId: cloned.id } : n,
        ),
      }
    })
    if (pairedLayerId && onUpdateLayer) {
      onUpdateLayer(pairedLayerId, { materialId: nextId })
    }
  }

  const instanceCount = countModelNodeInstances(node, allNodes)
  const attachedFxChildren = allNodes.filter(
    (n) =>
      (n.parentId === node.id &&
        (n.kind === "pathAnimation" ||
          n.kind === "layerAnimation" ||
          n.kind === "explodeAnimation" ||
          n.props?.kitPieceType === "physics-constraint" ||
          n.props?.kitPieceType === "animation")) ||
      (n.kind === "pathAnimation" &&
        (n.props?.targetNodeId === node.id || n.props?.["target-id"] === node.id)),
  )

  return (
    <div
      data-testid={`model-inspector-${role}`}
      className="flex w-full min-w-0 flex-col gap-px bg-background"
    >
      {/* Shared Identity & Default-Config Quick Actions Header */}
      <ModelInspectorHeaderCard
        node={node}
        definition={roleDef}
        instanceCount={instanceCount}
        actionHandlers={actionHandlers}
        canExpandSubmeshes={canExpandSubmeshes}
        disabled={disabled}
        onDelete={
          onDeleteTarget &&
          !props.locked &&
          !selectedLayer?.locked &&
          canDeleteTwinNode(node, null, allNodes)
            ? () => onDeleteTarget({ kind: "node", id: node.id })
            : undefined
        }
      />

      {attachedFxChildren.length > 0 && (
        <div
          data-testid="model-attached-fx-relations"
          className="flex flex-wrap items-center gap-1.5 border-b border-border bg-muted/15 px-2.5 py-1.5 text-[11px]"
        >
          <span className="flex items-center gap-1 text-muted-foreground">
            <Link2 className="size-3 text-amber-400" aria-hidden="true" />
            关联动效：
          </span>
          {attachedFxChildren.map((fx) => (
            <Button
              key={fx.id}
              type="button"
              size="xs"
              variant="outline"
              className="h-5 px-1.5 text-[10px]"
              onClick={() => onSelectTarget({ kind: "node", id: fx.id })}
            >
              {fx.name}
            </Button>
          ))}
        </div>
      )}

      {/* Shared Top Material Selector Row (`网格模型(Mesh)` & `网格模型实例`) */}
      {roleDef.sections.includes("material-bar") && (
        <ModelMaterialHeaderBar
          definition={roleDef}
          currentMaterial={currentMaterial}
          selectableMaterials={selectableMaterials}
          onAssignMaterial={handleAssignMaterial}
          onCloneIndependentMaterial={handleCloneIndependentMaterial}
          onJumpToMaterial={(matId) => {
            onTwinSubTabChange?.("material")
            onSelectTarget({ kind: "material", id: matId })
          }}
          disabled={disabled}
        />
      )}

      {/* Read-only registered PBR material link on library leaf sub-meshes / primitive leaves */}
      {!roleDef.sections.includes("material-bar") &&
        currentMaterial &&
        (isInlinePrimitiveLeaf ||
          (role === "library-inline-mesh" && (node.children?.length ?? 0) === 0)) && (
          <>
            <ModelMaterialHeaderBar
              definition={roleDef}
              currentMaterial={currentMaterial}
              selectableMaterials={selectableMaterials}
              lockedReadOnly
              onAssignMaterial={handleAssignMaterial}
              onJumpToMaterial={(matId) => {
                onTwinSubTabChange?.("material")
                onSelectTarget({ kind: "material", id: matId })
              }}
              disabled={disabled}
            />
            {Array.isArray(props.boundMaterialIds) &&
              props.boundMaterialIds.length > 1 && (() => {
                const extraMats = (props.boundMaterialIds as unknown[])
                  .filter((id): id is string => typeof id === "string" && id !== currentMaterial.id)
                  .map((id) => (scene.materials ?? []).find((m) => m.id === id))
                  .filter((m): m is TwinMaterialDef => Boolean(m))
                if (extraMats.length === 0) return null
                return (
                  <div className="flex flex-wrap items-center gap-1 border-b border-border bg-card/40 px-2.5 py-1 text-[11px]">
                    <span className="text-muted-foreground">关联材质：</span>
                    {extraMats.map((em) => (
                      <Button
                        key={em.id}
                        type="button"
                        size="xs"
                        variant="outline"
                        disabled={disabled}
                        className="h-5 gap-1 rounded-[2px] px-1.5 text-[10px]"
                        onClick={() => {
                          onTwinSubTabChange?.("material")
                          onSelectTarget({ kind: "material", id: em.id })
                        }}
                      >
                        <span
                          className="size-2 shrink-0 rounded-[1px] border border-border"
                          style={{ backgroundColor: em.pbr?.albedoColor ?? "#94a3b8" }}
                        />
                        {em.name}
                      </Button>
                    ))}
                  </div>
                )
              })()}
          </>
        )}

      {/* 1. 基础设置 */}
      {!isInlineContainer && (
      <InspectorSection
        title="基础设置"
        open={basicOpen}
        onOpenChange={setBasicOpen}
        menuDisabled={disabled}
        onReset={() => {
          patchNode((prev) => resetModelNodeSectionDefaults(prev, "basic"))
          if (role === "model-path") {
            onSyncModelPath?.(node.id)
          }
        }}
      >
        <FieldGroup className="gap-1.5 px-2.5 py-2">
          <PropertyRow label="组件名称">
            <Input
              id="twin-node-name"
              aria-label="组件名称"
              value={node.name}
              disabled={disabled}
              onChange={(e) => commitName(e.target.value)}
              className="h-6 rounded-[2px] px-1.5 text-xs"
            />
          </PropertyRow>

          {showOriginSettings && (
            <ModelOriginSettingsAccordion
              scene={scene}
              node={node}
              onPatchNode={patchNode}
              disabled={disabled}
            />
          )}

          {/* 子元素选中互斥 */}
          {(role === "scene-model" ||
            role === "source-mesh-group" ||
            isStandardModelGroup ||
            role === "library-piece") && (
            <PropertyRow label="子元素选中互斥">
              <Switch
                checked={asBool(props["child-selection-exclusive"], role === "scene-model")}
                disabled={disabled}
                aria-label="子元素选中互斥"
                onCheckedChange={(checked) =>
                  patchProps({ "child-selection-exclusive": checked })
                }
              />
            </PropertyRow>
          )}

          {/* 是否显示 */}
          {role !== "source-mesh-group" &&
            role !== "library-inline-mesh" &&
            role !== "enclosure-wall" &&
            !isInlineContainer && (
            <PropertyRow label="是否显示">
              <Switch
                checked={isVisible}
                disabled={disabled}
                aria-label="是否显示"
                onCheckedChange={(checked) => {
                  onUpdateScene((prev) => {
                    const updated: TwinSceneDocument = {
                      ...prev,
                      nodes: (prev.nodes ?? []).map((n) =>
                        n.id === node.id
                          ? { ...n, visible: checked, props: { ...n.props, enable: checked } }
                          : n,
                      ),
                    }
                    return role === "enclosure"
                      ? syncEnclosureWallNode(updated, node.id)
                      : updated
                  })
                  if (pairedLayerId && onUpdateLayer) {
                    onUpdateLayer(pairedLayerId, { hidden: !checked })
                  }
                  if (role === "model-path") {
                    onSyncModelPath?.(node.id)
                  }
                }}
              />
            </PropertyRow>
          )}

          {/* 仅在夜晚显示 */}
          {(role === "scene-model" ||
            role === "mesh" ||
            role === "mesh-instance" ||
            isStandardModelGroup ||
            role === "library-piece" ||
            role === "model-path") && (
            <PropertyRow label="仅在夜晚显示">
              <Switch
                checked={isNightOnly}
                disabled={disabled}
                aria-label="仅在夜晚显示"
                onCheckedChange={(checked) => {
                  patchNode((prev) => ({
                    ...prev,
                    nightOnly: checked,
                    props: { ...prev.props, "show-at-night": checked },
                  }))
                  if (role === "model-path") {
                    onSyncModelPath?.(node.id)
                  }
                }}
              />
            </PropertyRow>
          )}

          {/* 跟随路径旋转 */}
          {(role === "scene-model" ||
            role === "mesh" ||
            role === "mesh-instance" ||
            isStandardModelGroup ||
            role === "library-piece") && (
            <PropertyRow label="跟随路径旋转">
              <Switch
                checked={syncRotation}
                disabled={disabled}
                aria-label="跟随路径旋转"
                onCheckedChange={(checked) =>
                  patchProps({ "sync-rotation": checked, followPathRotation: checked })
                }
              />
            </PropertyRow>
          )}

          {/* 是否可选中 + 高亮 */}
          {(role === "scene-model" ||
            role === "mesh" ||
            role === "mesh-instance" ||
            isStandardModelGroup ||
            role === "library-piece") && (
            <ModelPickableControls node={node} onPatchNode={patchNode} disabled={disabled} />
          )}

          {/* 模型组特有: 整体垂直面向相机 */}
          {isStandardModelGroup && (
            <PropertyRow
              label="整体垂直面向相机"
              tooltip={SHANHAIBI_TOOLTIPS.transformFaceCameraY}
              switchRow
            >
              <Switch
                checked={asBool(props["face-camera-y"], false)}
                disabled={disabled}
                aria-label="整体垂直面向相机"
                onCheckedChange={(checked) => patchProps({ "face-camera-y": checked })}
              />
            </PropertyRow>
          )}

          {/* 接受贴花 */}
          {(role === "mesh" || role === "mesh-instance" || role === "library-piece") && (
            <PropertyRow label="接受贴花">
              <Switch
                checked={asBool(props["receive-decal"] ?? props.receiveDecals, true)}
                disabled={disabled}
                aria-label="接受贴花"
                onCheckedChange={(checked) =>
                  patchProps({ "receive-decal": checked, receiveDecals: checked })
                }
              />
            </PropertyRow>
          )}

          {/* 库模型实例特有: 跟随物体 */}
          {role === "library-piece" && (
            <PropertyRow label="跟随物体">
              <Select
                value={asStr(props["follow-mesh"], "__none__") || "__none__"}
                disabled={disabled}
                onValueChange={(val) =>
                  patchProps({ "follow-mesh": val === "__none__" ? "" : val })
                }
              >
                <SelectTrigger size="sm" aria-label="跟随物体" className="h-6 rounded-[2px] text-xs">
                  <SelectValue placeholder="不跟随" />
                </SelectTrigger>
                <SelectContent>
                  <SelectGroup>
                    <SelectItem value="__none__" className="text-xs">不跟随</SelectItem>
                    <SelectItem value="sky" className="text-xs">天空</SelectItem>
                    <SelectItem value="camera" className="text-xs">相机</SelectItem>
                    <SelectItem value="models" className="text-xs">模型层</SelectItem>
                    <SelectItem value="shapes" className="text-xs">形状</SelectItem>
                    <SelectItem value="plotting" className="text-xs">标绘层</SelectItem>
                    {allNodes
                      .filter((n) => n.id !== node.id && !n.props?.isBuiltinGroup)
                      .map((n) => (
                        <SelectItem key={n.id} value={n.id} className="text-xs">
                          {n.name}
                        </SelectItem>
                      ))}
                  </SelectGroup>
                </SelectContent>
              </Select>
            </PropertyRow>
          )}

          {/* 碰撞检测 */}
          {(role === "mesh" || role === "mesh-instance") && (
            <PropertyRow label="碰撞检测">
              <Switch
                checked={Boolean(node.collision ?? props.collision)}
                disabled={disabled}
                aria-label="碰撞检测"
                onCheckedChange={(checked) =>
                  patchNode((prev) => ({
                    ...prev,
                    collision: checked,
                    props: { ...prev.props, collision: checked },
                  }))
                }
              />
            </PropertyRow>
          )}

          {/* 转向相机 */}
          {(role === "mesh" || role === "mesh-instance") && (
            <PropertyRow label="转向相机">
              <Select
                value={billboardChoice}
                disabled={disabled}
                onValueChange={(val) => {
                  const faceCamera =
                    val === "7" ? "always" : val === "2" ? "verticalOnly" : "none"
                  patchProps({ billboard: val, faceCamera })
                }}
              >
                <SelectTrigger size="sm" aria-label="转向相机" className="h-6 rounded-[2px] text-xs">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="0" className="text-xs">不转向相机</SelectItem>
                  <SelectItem value="7" className="text-xs">永远面向相机</SelectItem>
                  <SelectItem value="2" className="text-xs">垂直转向相机</SelectItem>
                </SelectContent>
              </Select>
            </PropertyRow>
          )}

          {/* 产生阴影 & 接受阴影 */}
          {(role === "mesh" || role === "mesh-instance" || role === "library-piece") && (
            <>
              <PropertyRow label="产生阴影">
                <Switch
                  checked={node.castShadows !== false}
                  disabled={disabled}
                  aria-label="产生阴影"
                  onCheckedChange={(checked) =>
                    patchNode((prev) => ({
                      ...prev,
                      castShadows: checked,
                      props: { ...prev.props, castShadows: checked },
                    }))
                  }
                />
              </PropertyRow>
              <PropertyRow label="接受阴影">
                <Switch
                  checked={node.receiveShadows !== false}
                  disabled={disabled}
                  aria-label="接受阴影"
                  onCheckedChange={(checked) =>
                    patchNode((prev) => ({
                      ...prev,
                      receiveShadows: checked,
                      props: { ...prev.props, receiveShadows: checked },
                    }))
                  }
                />
              </PropertyRow>
            </>
          )}

          {/* 不透明度(%) */}
          {(role === "mesh" || role === "mesh-instance") && (
            <PropertyRow label="不透明度(%)">
              <div className="flex items-center gap-1.5">
                <Slider
                  value={[opacityPct]}
                  min={0}
                  max={100}
                  step={1}
                  disabled={disabled}
                  aria-label="不透明度滑块"
                  className="flex-1"
                  onValueChange={(vals) => {
                    const pct = Math.max(0, Math.min(100, vals[0] ?? 100))
                    patchNode((prev) => ({
                      ...prev,
                      opacity: Number((pct / 100).toFixed(3)),
                      props: { ...prev.props, opacity: pct },
                    }))
                  }}
                />
                <ValidatedNumberInput
                  id={`${node.id}-opacity`}
                  ariaLabel="不透明度(%)"
                  value={opacityPct}
                  min={0}
                  max={100}
                  step={1}
                  integer
                  disabled={disabled}
                  className="w-14 shrink-0"
                  onCommit={(pct) =>
                    patchNode((prev) => ({
                      ...prev,
                      opacity: Number((pct / 100).toFixed(3)),
                      props: { ...prev.props, opacity: pct },
                    }))
                  }
                />
              </div>
            </PropertyRow>
          )}

          {/* 不参与浅水模拟 */}
          {role === "mesh" && (
            <PropertyRow label="不参与浅水模拟">
              <Switch
                checked={asBool(
                  props["exclude-from-shallow-water"] ?? props.skipShallowWater,
                  false,
                )}
                disabled={disabled}
                aria-label="不参与浅水模拟"
                onCheckedChange={(checked) =>
                  patchProps({
                    "exclude-from-shallow-water": checked,
                    skipShallowWater: checked,
                  })
                }
              />
            </PropertyRow>
          )}

          {/* 使用顶点颜色 + 顶点颜色 */}
          {(role === "mesh" ||
            role === "mesh-instance" ||
            isInlinePrimitiveLeaf ||
            (role === "library-inline-mesh" && !isInlineLibraryModelVariant)) && (
            <>
              <PropertyRow label="使用顶点颜色">
                <Switch
                  checked={useVertexColor}
                  disabled={disabled}
                  aria-label="使用顶点颜色"
                  onCheckedChange={(checked) =>
                    patchProps({ "use-vertex-color": checked, useVertexColors: checked })
                  }
                />
              </PropertyRow>
              {useVertexColor && (
                <ColorPickerRow
                  id={`${node.id}-vertex-color`}
                  label="顶点颜色"
                  value={vertexColor}
                  fallbackHex="#FFFFFF"
                  disabled={disabled}
                  onChange={(hex) => patchProps({ "vertex-color": hex })}
                />
              )}
            </>
          )}

          {role === "library-inline-mesh" && !isInlineLibraryModelVariant && (
            <p className="rounded-[2px] border border-border/60 bg-background/40 px-2 py-1.5 text-[11px] text-muted-foreground">
              内联库高性能模型仅支持开启/调整顶点颜色，不支持直接替换或编辑材质贴图。
            </p>
          )}

          {/* alphaIndex */}
          {role === "mesh" && (
            <PropertyRow label="alphaIndex">
              <ValidatedNumberInput
                id={`${node.id}-alpha-index`}
                ariaLabel="alphaIndex"
                value={asNum(props.alphaIndex, 0)}
                min={0}
                max={100000}
                step={1}
                integer
                disabled={disabled}
                onCommit={(alphaIndex) => patchProps({ alphaIndex })}
              />
            </PropertyRow>
          )}

          {/* 设置反射厚度 */}
          {(role === "mesh" || role === "mesh-instance") && (
            <>
              <PropertyRow label="设置反射厚度">
                <Switch
                  checked={customSsrDepth}
                  disabled={disabled}
                  aria-label="设置反射厚度"
                  onCheckedChange={(checked) => patchProps({ "custom-SSR-depth": checked })}
                />
              </PropertyRow>
              {customSsrDepth && (
                <PropertyRow label="反射厚度值">
                  <ValidatedNumberInput
                    id={`${node.id}-ssr-depth`}
                    ariaLabel="反射厚度值"
                    value={ssrDepthVal}
                    min={0}
                    max={1000}
                    step={0.5}
                    disabled={disabled}
                    onCommit={(val) => patchProps({ "SSR-depth": val, reflectionThickness: val })}
                  />
                </PropertyRow>
              )}
            </>
          )}

          {/* VR地面 & 热扭曲 */}
          {role === "mesh" && (
            <>
              <PropertyRow label="VR地面">
                <Switch
                  checked={asBool(props["is-floor"] ?? props.vrGround, false)}
                  disabled={disabled}
                  aria-label="VR地面"
                  onCheckedChange={(checked) =>
                    patchProps({ "is-floor": checked, vrGround: checked })
                  }
                />
              </PropertyRow>
              <PropertyRow label="热扭曲">
                <Switch
                  checked={asBool(props["heat-distortion"] ?? props.heatDistortion, false)}
                  disabled={disabled}
                  aria-label="热扭曲"
                  onCheckedChange={(checked) =>
                    patchProps({ "heat-distortion": checked, heatDistortion: checked })
                  }
                />
              </PropertyRow>
            </>
          )}

          {/* 快速创建关联实例 */}
          {(role === "mesh" || role === "mesh-instance") && (
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={disabled}
              className="mt-1 h-6 w-full rounded-[2px] text-[11px]"
              onClick={() => createLinkedInstanceForSelf(node.id)}
            >
              <Layers className="mr-1 size-3" aria-hidden="true" />
              创建关联实例 (ThinInstance)
            </Button>
          )}

          {/* 源网格组 summary */}
          {role === "source-mesh-group" && (
            <div className="flex flex-col gap-1.5 rounded-[2px] border border-border/60 bg-background/40 p-2 text-[11px] text-muted-foreground">
              <div className="flex items-center justify-between">
                <span>关联实例数</span>
                <Badge variant="outline" className="h-4 px-1 font-mono text-[10px]">
                  {allNodes.filter((n) => n.parentId === node.id).length}
                </Badge>
              </div>
              <span>同一源网格组下的实例共享几何与材质，GPU 自动合批渲染。</span>
            </div>
          )}

          {/* 库模型容器 (`model-manager-v2`) 特有设置 */}
          {role === "library-manager" && (
            <>
              <PropertyRow label="产生SSR反射">
                <Switch
                  checked={asBool(props["ssr-enabled"], true)}
                  disabled={disabled}
                  aria-label="产生SSR反射"
                  onCheckedChange={(checked) => patchProps({ "ssr-enabled": checked })}
                />
              </PropertyRow>
              {asBool(props["ssr-enabled"], true) && (
                <PropertyRow label="反射厚度值">
                  <ValidatedNumberInput
                    id={`${node.id}-lib-ssr-depth`}
                    ariaLabel="反射厚度值"
                    value={asNum(props["ssr-depth"], 10)}
                    min={0}
                    max={1000}
                    step={0.1}
                    disabled={disabled}
                    onCommit={(val) => patchProps({ "ssr-depth": val })}
                  />
                </PropertyRow>
              )}
              <PropertyRow label="是否接收AO区域">
                <Switch
                  checked={asBool(props["receive-ao-area"], true)}
                  disabled={disabled}
                  aria-label="是否接收AO区域"
                  onCheckedChange={(checked) => patchProps({ "receive-ao-area": checked })}
                />
              </PropertyRow>
              {onCreateModelPath && (
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  disabled={disabled}
                  className="mt-1 h-6 w-full rounded-[2px] text-[11px]"
                  onClick={() => onCreateModelPath(node.id)}
                >
                  <Network className="mr-1 size-3" aria-hidden="true" />
                  添加模型路径
                </Button>
              )}
            </>
          )}

          {/* 模型路径 (`model-path`) 共享配置 */}
          {role === "model-path" && (
            <ModelPathBasicControls
              node={node}
              onPatchProps={patchProps}
              disabled={disabled}
            />
          )}

          {/* 圈地 (`enclosure`, 如 `铁轨`) 共享配置 */}
          {role === "enclosure" && (() => {
            const pathCfg = readModelPathConfig(node)
            return (
              <>
                <PropertyRow label="选择设置">
                  <Select
                    value={asStr(props["enclosure-selection-setting"], "default")}
                    disabled={disabled}
                    onValueChange={(val) => patchProps({ "enclosure-selection-setting": val })}
                  >
                    <SelectTrigger size="sm" aria-label="选择设置" className="h-6 rounded-[2px] text-xs">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value="default" className="text-xs">
                        默认
                      </SelectItem>
                    </SelectContent>
                  </Select>
                </PropertyRow>
                <PropertyRow label="偏移">
                  <div className="grid grid-cols-3 gap-1">
                    {(["X", "Y", "Z"] as const).map((axis, idx) => (
                      <ValidatedNumberInput
                        key={axis}
                        id={`${node.id}-enc-off-${axis}`}
                        ariaLabel={`圈地偏移 ${axis}`}
                        prefix={axis}
                        value={pathCfg.offset[idx]!}
                        min={-1000}
                        max={1000}
                        step={0.5}
                        disabled={disabled}
                        onCommit={(v) => {
                          const nextOff: TwinVector3 = [...pathCfg.offset] as TwinVector3
                          nextOff[idx] = v
                          patchProps({ pathOffset: nextOff, offset: nextOff }, true)
                        }}
                      />
                    ))}
                  </div>
                </PropertyRow>
                <PropertyRow label="路径操作">
                  <div className="flex items-center gap-1.5">
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      disabled={disabled}
                      className="h-6 flex-1 rounded-[2px] text-xs"
                      onClick={() => onEditEnclosure?.(node.id)}
                    >
                      编辑
                    </Button>
                    <Badge variant="outline" className="h-6 shrink-0 px-1.5 font-mono text-[10px]">
                      {pathCfg.waypoints.length} 点
                    </Badge>
                  </div>
                </PropertyRow>
              </>
            )
          })()}

          {/* 围墙 (`enclosure-wall`) 截面尺寸设置 */}
          {role === "enclosure-wall" && (() => {
            const rawWallSize = Array.isArray(props["wall-size"]) ? props["wall-size"] : []
            const wallW = Number.isFinite(Number(rawWallSize[0])) ? Number(rawWallSize[0]) : 4.59
            const wallH = Number.isFinite(Number(rawWallSize[1])) ? Number(rawWallSize[1]) : 0.693
            return (
              <PropertyRow label="尺寸">
                <div className="grid grid-cols-2 gap-1">
                  <ValidatedNumberInput
                    id={`${node.id}-wall-w`}
                    ariaLabel="围墙宽度"
                    prefix="宽"
                    suffix="米"
                    value={wallW}
                    min={0.05}
                    max={500}
                    step={0.01}
                    disabled={disabled}
                    onCommit={(val) => patchProps({ "wall-size": [val, wallH] })}
                  />
                  <ValidatedNumberInput
                    id={`${node.id}-wall-h`}
                    ariaLabel="围墙高度"
                    prefix="高"
                    suffix="米"
                    value={wallH}
                    min={0.05}
                    max={500}
                    step={0.01}
                    disabled={disabled}
                    onCommit={(val) => patchProps({ "wall-size": [wallW, val] })}
                  />
                </div>
              </PropertyRow>
            )
          })()}

          {/* 植被容器 summary */}
          {role === "vegetation-container" && (
            <div className="flex items-center justify-between rounded-[2px] border border-border/60 bg-background/40 px-2 py-1.5 text-[11px] text-muted-foreground">
              <span>植被种类数</span>
              <Badge variant="outline" className="h-4 px-1 font-mono text-[10px]">
                {allNodes.filter((n) => n.parentId === node.id && n.kind === "vegetationBrush").length}
              </Badge>
            </div>
          )}

          {/* 植被笔刷 (`tree-manager`) 共享配置 */}
          {role === "vegetation-brush" && (
            <ModelVegetationBasicControls
              node={node}
              onPatchProps={(patch) => patchProps(patch)}
              onCreateModelPath={onCreateModelPath}
              onSprayVegetationCluster={onSprayVegetationCluster}
              disabled={disabled}
            />
          )}
        </FieldGroup>
      </InspectorSection>
      )}

      {/* 2. 模型设置 (仅 `场景模型`) */}
      {roleDef.sections.includes("model-file") && (
        <ModelSceneFileSection
          node={node}
          open={modelSettingsOpen}
          onOpenChange={setModelSettingsOpen}
          hasExpandedSubmeshes={hasExpandedSubmeshes}
          onPatchNode={patchNode}
          onReplaceSceneModel={onReplaceSceneModel}
          onExpandSceneSubmeshes={onExpandSceneSubmeshes}
          disabled={disabled}
        />
      )}

      {/* 3. 变换 (`位置` / `旋转` / `缩放` + lock) */}
      {roleDef.sections.includes("transform") && (
        <ModelTransformSection
          idPrefix={node.id}
          open={transformOpen}
          onOpenChange={setTransformOpen}
          showPosRot={showTransformPosRot}
          effPos={pos}
          effRot={rot}
          effScale={scale}
          scaleLocked={scaleLocked}
          onToggleScaleLocked={() => setScaleLocked((v) => !v)}
          onCommitPositionAxis={commitPositionAxis}
          onCommitRotationAxis={commitRotationAxis}
          onCommitScaleAxis={commitScaleAxis}
          onResetPosition={() => {
            patchNode((prev) => ({ ...prev, position: [0, 0, 0] }))
            if (pairedLayerId && onUpdateLayer) {
              onUpdateLayer(pairedLayerId, { center: [0, 0, 0] })
            }
          }}
          onResetRotation={() => {
            patchNode((prev) => ({ ...prev, rotationDeg: [0, 0, 0] }))
            if (pairedLayerId && onUpdateLayer) {
              onUpdateLayer(pairedLayerId, { rotation: 0 })
            }
          }}
          onResetScale={() => {
            patchNode((prev) => ({ ...prev, scale: [1, 1, 1] }))
            if (role === "model-path") {
              onSyncModelPath?.(node.id)
            }
          }}
          onResetAllTransform={() => {
            patchNode((prev) => resetModelNodeSectionDefaults(prev, "transform"))
            if (pairedLayerId && onUpdateLayer && showTransformPosRot) {
              onUpdateLayer(pairedLayerId, { center: [0, 0, 0], rotation: 0 })
            }
            if (role === "model-path") {
              onSyncModelPath?.(node.id)
            }
          }}
          originOffsetWarning={
            showTransformPosRot &&
            Math.hypot(pos[0], pos[1], pos[2]) > 1000 &&
            !node.independentOrigin?.enabled &&
            !scene.sceneSettings?.worldOrigin?.adaptive
          }
          disabled={disabled}
        />
      )}

      {/* 4. 面板 */}
      {roleDef.sections.includes("panel") && (
        <ModelPopupPanelSection
          node={node}
          boards={boards}
          open={panelOpen}
          onOpenChange={setPanelOpen}
          onPatchNode={patchNode}
          disabled={disabled}
        />
      )}

      {/* 5. 物理仿真 */}
      {roleDef.sections.includes("physics") && (
        <ModelPhysicsSection
          node={node}
          allNodes={allNodes}
          open={physicsOpen}
          onOpenChange={setPhysicsOpen}
          onUpdateScene={onUpdateScene}
          onPatchNode={patchNode}
          disabled={disabled}
        />
      )}

      {/* 6. 空间位置检测 */}
      {roleDef.sections.includes("spatial") && (
        <ModelSpatialCheckSection
          node={node}
          cameras={cameras}
          scope={roleDef.spatialCheckScope}
          open={spatialOpen}
          onOpenChange={setSpatialOpen}
          onPatchNode={patchNode}
          disabled={disabled}
        />
      )}

      {/* 7. 差异化 (仅 `植被笔刷`) */}
      {roleDef.sections.includes("differentiation") && (
        <ModelVegetationDiffSection
          node={node}
          open={diffOpen}
          onOpenChange={setDiffOpen}
          onPatchNode={patchNode}
          disabled={disabled}
        />
      )}

      {/* 8. 模型库扩展配置与视觉效果 (driven by config/<schemaId>.json) */}
      <ModelSchemaExtraSections
        node={node}
        props={props}
        disabled={disabled}
        onPatchProps={(patch) => patchProps(patch)}
      />
    </div>
  )
}
