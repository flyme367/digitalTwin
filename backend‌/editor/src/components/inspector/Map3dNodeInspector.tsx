import { useEffect, useRef, useState } from "react"
import {
  ArrowLeft,
  ChevronDown,
  ChevronRight,
  Compass,
  Copy,
  Layers,
  Lock,
  MapPin,
  Palette,
  RotateCcw,
  Sparkles,
  Trash2,
  Unlock,
  Upload,
} from "lucide-react"
import { cn } from "@/lib/utils"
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
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group"
import {
  InspectorSection,
  MAX_COORDINATE,
  PropertyRow,
  SHANHAIBI_TOOLTIPS,
  ValidatedNumberInput,
} from "@/components/inspector/primitives"
import type { EditableLayer, TwinSelectedTarget } from "@/lib/editorTypes"
import type { Vector } from "@/lib/projects"
import {
  applyNodePhysicsPatch,
  hasAncestorEnablePhysics,
  hasUnboundConstraintChild,
  isPhysicsEnabledOnNode,
} from "@/lib/twinFxSceneAuthoring"
import {
  applyMap3dChangeToCurrentOrigin,
  applyMap3dLookAtCamera,
  buildSampleMap3dPoiRows,
  buildSampleMap3dTimelineRows,
  findMap3dRootForNode,
  getMap3dDrillStack,
  isMap3dMeshNode,
  isMap3dRootNode,
  isMap3dSubGroupNode,
  isMap3dVisibleUnderCityOrigin,
  resolveAdminRegionAdcode,
  resolveMap3dRegionDefaultPosition,
} from "@/lib/twinMap3dAuthoring"
import {
  cloneIndependentMaterialForNode,
  isInternalHiddenMaterial,
  isMaterialUnableToReplace,
} from "@/lib/twinSurfaceAuthoring"
import {
  createDefaultTwinSceneSettings,
  type TwinCameraDef,
  type TwinMaterialDef,
  type TwinNodePopup,
  type TwinSceneDocument,
  type TwinSceneNode,
  type TwinVector2,
  type TwinVector3,
} from "@/lib/twinSceneTypes"

export interface Map3dNodeInspectorProps {
  scene: TwinSceneDocument
  node: TwinSceneNode
  selectedLayer?: EditableLayer | null
  boards?: readonly { id: string; name: string }[]
  activeStateId?: string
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
  onImportMap3dGeoJson?: (replaceNodeId?: string) => void
  onDrillDownMap3dRegion?: (regionNode: TwinSceneNode) => void
  onDrillUpMap3d?: (rootNode: TwinSceneNode, targetIndex: number) => void
  onGenerateMap3dShowcase?: (mapRoot: TwinSceneNode) => void
}

function asNum(val: unknown, fallback: number): number {
  const n = Number(val)
  return Number.isFinite(n) ? n : fallback
}

function resolveMap3dDraftNumber(
  raw: string,
  cur: { value: number; fallback?: number; min?: number; max?: number; integer?: boolean },
): number | null {
  const trimmed = raw.trim()
  if (!trimmed) {
    return cur.fallback !== undefined && !Object.is(cur.fallback, cur.value) ? cur.fallback : null
  }
  const parsed = Number(trimmed)
  if (!Number.isFinite(parsed)) return null
  let next = cur.integer ? Math.trunc(parsed) : parsed
  if (cur.min !== undefined) next = Math.max(cur.min, next)
  if (cur.max !== undefined) next = Math.min(cur.max, next)
  const normalized = next === 0 ? 0 : next
  return Object.is(normalized, cur.value) ? null : normalized
}

function resolveMap3dOptionalDraftNumber(
  raw: string,
  cur: { value: number | undefined; min?: number; max?: number },
): { commit: boolean; value: number | undefined } {
  const trimmed = raw.trim()
  if (!trimmed) {
    return cur.value !== undefined ? { commit: true, value: undefined } : { commit: false, value: undefined }
  }
  const parsed = Number(trimmed)
  if (!Number.isFinite(parsed)) return { commit: false, value: undefined }
  let next = parsed
  if (cur.min !== undefined) next = Math.max(cur.min, next)
  if (cur.max !== undefined) next = Math.min(cur.max, next)
  const normalized = next === 0 ? 0 : next
  return Object.is(normalized, cur.value)
    ? { commit: false, value: undefined }
    : { commit: true, value: normalized }
}

function Map3dDraftNumberInput({
  value,
  fallback,
  min,
  max,
  step = "any",
  integer = false,
  disabled,
  ariaLabel,
  placeholder,
  className = "h-6 min-w-0 flex-1 rounded-[2px] px-1.5 font-mono text-xs",
  onCommit,
}: {
  value: number
  fallback?: number
  min?: number
  max?: number
  step?: string | number
  integer?: boolean
  disabled?: boolean
  ariaLabel?: string
  placeholder?: string
  className?: string
  onCommit: (next: number) => void
}) {
  const safeValue = Number.isFinite(value) ? value : (fallback ?? 0)
  const [draft, setDraft] = useState<string | null>(null)
  const draftRef = useRef<string | null>(null)
  const latestRef = useRef({ value: safeValue, fallback, min, max, integer, onCommit })
  const committedRef = useRef(false)

  useEffect(() => {
    latestRef.current = { value: safeValue, fallback, min, max, integer, onCommit }
  })

  const commit = () => {
    if (committedRef.current) return
    const pending = draftRef.current
    if (pending === null) return
    committedRef.current = true
    draftRef.current = null
    setDraft(null)
    const next = resolveMap3dDraftNumber(pending, latestRef.current)
    if (next !== null) latestRef.current.onCommit(next)
  }

  useEffect(() => {
    return () => {
      if (!committedRef.current && draftRef.current !== null) {
        const pending = draftRef.current
        draftRef.current = null
        const next = resolveMap3dDraftNumber(pending, latestRef.current)
        if (next !== null) latestRef.current.onCommit(next)
      }
    }
  }, [])

  return (
    <Input
      type="number"
      step={step}
      min={min}
      max={max}
      value={draft ?? String(safeValue)}
      disabled={disabled}
      aria-label={ariaLabel}
      placeholder={placeholder}
      className={className}
      onChange={(e) => {
        const text = e.target.value
        committedRef.current = false
        draftRef.current = text
        setDraft(text)
        const trimmed = text.trim()
        if (!trimmed) return
        const parsed = Number(trimmed)
        if (!Number.isFinite(parsed)) return
        if (integer && !Number.isInteger(parsed)) return
        if (min !== undefined && parsed < min) return
        if (max !== undefined && parsed > max) return
        const normalized = parsed === 0 ? 0 : parsed
        if (!Object.is(normalized, safeValue)) {
          onCommit(normalized)
        }
      }}
      onKeyDown={(e) => {
        if (e.key === "Enter") {
          e.preventDefault()
          commit()
        } else if (e.key === "Escape") {
          committedRef.current = false
          draftRef.current = null
          setDraft(null)
        }
      }}
      onBlur={commit}
    />
  )
}

function Map3dOptionalDraftNumberInput({
  value,
  min,
  max,
  step = "any",
  disabled,
  ariaLabel,
  placeholder,
  className = "h-6 min-w-0 flex-1 rounded-[2px] px-1.5 font-mono text-xs",
  onCommit,
}: {
  value: number | undefined
  min?: number
  max?: number
  step?: string | number
  disabled?: boolean
  ariaLabel?: string
  placeholder?: string
  className?: string
  onCommit: (next: number | undefined) => void
}) {
  const [draft, setDraft] = useState<string | null>(null)
  const draftRef = useRef<string | null>(null)
  const latestRef = useRef({ value, min, max, onCommit })
  const committedRef = useRef(false)

  useEffect(() => {
    latestRef.current = { value, min, max, onCommit }
  })

  const commit = () => {
    if (committedRef.current) return
    const pending = draftRef.current
    if (pending === null) return
    committedRef.current = true
    draftRef.current = null
    setDraft(null)
    const res = resolveMap3dOptionalDraftNumber(pending, latestRef.current)
    if (res.commit) latestRef.current.onCommit(res.value)
  }

  useEffect(() => {
    return () => {
      if (!committedRef.current && draftRef.current !== null) {
        const pending = draftRef.current
        draftRef.current = null
        const res = resolveMap3dOptionalDraftNumber(pending, latestRef.current)
        if (res.commit) latestRef.current.onCommit(res.value)
      }
    }
  }, [])

  return (
    <Input
      type="number"
      step={step}
      min={min}
      max={max}
      value={draft ?? (typeof value === "number" && Number.isFinite(value) ? String(value) : "")}
      disabled={disabled}
      aria-label={ariaLabel}
      placeholder={placeholder}
      className={className}
      onChange={(e) => {
        const text = e.target.value
        committedRef.current = false
        draftRef.current = text
        setDraft(text)
        const trimmed = text.trim()
        if (!trimmed) {
          if (value !== undefined) onCommit(undefined)
          return
        }
        const parsed = Number(trimmed)
        if (!Number.isFinite(parsed)) return
        if (min !== undefined && parsed < min) return
        if (max !== undefined && parsed > max) return
        const normalized = parsed === 0 ? 0 : parsed
        if (!Object.is(normalized, value)) {
          onCommit(normalized)
        }
      }}
      onKeyDown={(e) => {
        if (e.key === "Enter") {
          e.preventDefault()
          commit()
        } else if (e.key === "Escape") {
          committedRef.current = false
          draftRef.current = null
          setDraft(null)
        }
      }}
      onBlur={commit}
    />
  )
}

function asBool(val: unknown, fallback: boolean): boolean {
  return typeof val === "boolean" ? val : fallback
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

function normalizeBillboardChoice(raw: unknown): "0" | "7" | "2" {
  if (raw === "7" || raw === "all" || raw === "always") return "7"
  if (raw === "2" || raw === "y" || raw === "vertical" || raw === "verticalOnly") return "2"
  return "0"
}

function normalizePanelFaceMode(raw: unknown): "normal" | "face-sky" | "y" | "all" {
  if (raw === "normal" || raw === "fixed") return "normal"
  if (raw === "face-sky") return "face-sky"
  if (raw === "all" || raw === "always") return "all"
  return "y"
}

export function Map3dNodeInspector({
  scene,
  node,
  selectedLayer: _selectedLayer,
  boards = [],
  activeStateId,
  liveTransform,
  disabled = false,
  onSelectTarget,
  onTwinSubTabChange,
  onUpdateScene,
  onUpdateLayer: _onUpdateLayer,
  onDeleteTarget,
  onImportMap3dGeoJson,
  onDrillDownMap3dRegion,
  onDrillUpMap3d,
  onGenerateMap3dShowcase,
}: Map3dNodeInspectorProps) {
  const isRoot = isMap3dRootNode(node)
  const isGroup = isMap3dSubGroupNode(node)
  const isMesh = isMap3dMeshNode(node)

  const allNodes = scene.nodes ?? []
  const cameras: TwinCameraDef[] = scene.cameras ?? []
  const props = node.props ?? {}

  const isEditingCustomState = Boolean(activeStateId && activeStateId !== "default")
  const stateKey = (field: string) => `state:${activeStateId}:${field}`
  const activeStateLabel = isEditingCustomState
    ? (typeof props[stateKey("label")] === "string" && String(props[stateKey("label")]).trim()
        ? String(props[stateKey("label")]).trim()
        : activeStateId!)
    : "默认状态"

  const nodeStateEntries: { id: string; name: string }[] = (() => {
    const out: { id: string; name: string }[] = []
    const seen = new Set<string>(["default"])
    for (const [k, v] of Object.entries(props)) {
      const m = /^state:([^:]+):label$/.exec(k)
      if (m && typeof v === "string" && v.trim() && !seen.has(m[1]!)) {
        seen.add(m[1]!)
        out.push({ id: m[1]!, name: v.trim() })
      }
    }
    return out
  })()

  const [basicOpen, setBasicOpen] = useState(true)
  const [originBoxOpen, setOriginBoxOpen] = useState(true)
  const [modelOpen, setModelOpen] = useState(true)
  const [regionLabelsOpen, setRegionLabelsOpen] = useState(() =>
    Boolean(props.showRegionLabels ?? props["show-region-labels"]),
  )
  const [regionVizOpen, setRegionVizOpen] = useState(() =>
    Boolean(
      props.regionVizBarsEnabled ||
        props.regionVizFlylinesEnabled ||
        props.regionVizRipplesEnabled ||
        props.map3dPoiEnabled ||
        props.map3dHeatmapEnabled ||
        props.regionVizHoloBaseEnabled ||
        props.regionVizBorderFlowEnabled,
    ),
  )
  const [regionTourOpen, setRegionTourOpen] = useState(() =>
    Boolean(props.regionTourEnabled),
  )
  const [panelOpen, setPanelOpen] = useState(() =>
    Boolean(node.popup?.enabled ?? props.panelEnabled),
  )
  const [physicsOpen, setPhysicsOpen] = useState(() =>
    Boolean(node.physics?.enabled ?? props.physicsEnable),
  )
  const [spatialOpen, setSpatialOpen] = useState(() =>
    Boolean(
      node.distanceCheck?.enabled ||
        node.frustumCheck ||
        props["camera-distance-check"] ||
        props["camera-frustum-check"] ||
        props.room ||
        props["always-render"] ||
        props.alwaysRender,
    ),
  )
  const rawSourceLayerId =
    typeof props.sourceLayerId === "string" && props.sourceLayerId
      ? props.sourceLayerId
      : undefined
  const pairedLayerId =
    rawSourceLayerId && (scene.cuboids ?? []).some((c) => c.id === rawSourceLayerId)
      ? rawSourceLayerId
      : undefined

  const patchNode = (
    updater: (prev: TwinSceneNode) => TwinSceneNode,
    pairedLayerPatch?: Partial<EditableLayer>,
  ) => {
    onUpdateScene((prev) => {
      const nextNodes = (prev.nodes ?? []).map((item) =>
        item.id === node.id ? updater(item) : item,
      )
      const nextCuboids =
        isRoot && pairedLayerId && pairedLayerPatch && Array.isArray(prev.cuboids)
          ? prev.cuboids.map((c) =>
              c.id === pairedLayerId ? { ...c, ...pairedLayerPatch } : c,
            )
          : prev.cuboids
      return {
        ...prev,
        nodes: nextNodes,
        ...(nextCuboids !== prev.cuboids ? { cuboids: nextCuboids } : {}),
      }
    })
  }

  const patchRootAndRegionSubGroups = (
    rootUpdater: (prev: TwinSceneNode) => TwinSceneNode,
    subGroupUpdater: (prev: TwinSceneNode) => TwinSceneNode,
  ) => {
    onUpdateScene((prev) => {
      const prevNodes = prev.nodes ?? []
      if (!isRoot) {
        return {
          ...prev,
          nodes: prevNodes.map((item) => (item.id === node.id ? rootUpdater(item) : item)),
        }
      }
      const byId = new Map<string, TwinSceneNode>()
      for (const n of prevNodes) byId.set(n.id, n)
      const isDescendantRegionGroup = (candidate: TwinSceneNode): boolean => {
        if (!isMap3dSubGroupNode(candidate) || typeof candidate.props?.mapSubRegionName !== "string") {
          return false
        }
        const parent = candidate.parentId ? byId.get(candidate.parentId) : undefined
        if (!parent || typeof parent.props?.mapSubRegionName !== "string") return false
        let cur: TwinSceneNode | undefined = parent
        for (let i = 0; i < 12 && cur; i += 1) {
          if (cur.id === node.id) return true
          cur = cur.parentId && cur.parentId !== cur.id ? byId.get(cur.parentId) : undefined
        }
        return false
      }
      return {
        ...prev,
        nodes: prevNodes.map((item) => {
          if (item.id === node.id) return rootUpdater(item)
          if (isDescendantRegionGroup(item)) return subGroupUpdater(item)
          return item
        }),
      }
    })
  }

  const patchNodeProps = (propPatch: Record<string, unknown>) => {
    const existingPairedExt = pairedLayerId
      ? ((scene.cuboids ?? []).find((c) => c.id === pairedLayerId) as EditableLayer | undefined)
          ?.nodeExt
      : undefined
    patchNode(
      (prev) => ({
        ...prev,
        props: {
          ...prev.props,
          ...propPatch,
        },
      }),
      isRoot && pairedLayerId
        ? {
            nodeExt: {
              ...(existingPairedExt ?? props),
              ...propPatch,
            },
          }
        : undefined,
    )
  }

  const worldOrigin =
    scene.sceneSettings?.worldOrigin ?? createDefaultTwinSceneSettings().worldOrigin!
  const originPresets =
    worldOrigin.presets && worldOrigin.presets.length > 0
      ? worldOrigin.presets
      : [{ name: "位置1", lon: 120.1551, lat: 30.2741, alt: 0 }]
  const useIndependentOrigin = Boolean(
    node.independentOrigin?.enabled ?? props["independent-origin-enable"],
  )
  const selectedOriginIdx = Math.max(
    0,
    Math.min(
      originPresets.length - 1,
      Math.trunc(
        asNum(
          props.originPresetIndex ?? props["origin-current"],
          worldOrigin.activePresetIndex ?? 0,
        ),
      ),
    ),
  )
  const indepLon = asNum(node.independentOrigin?.lon ?? props.map3dLon, 116.4074)
  const indepLat = asNum(node.independentOrigin?.lat ?? props.map3dLat, 39.9042)
  const indepAlt = asNum(node.independentOrigin?.alt ?? 0, 0)
  const visibleUnderOrigin = isMap3dVisibleUnderCityOrigin(node, worldOrigin)

  const childSelectionExclusive = asBool(props["child-selection-exclusive"], true)
  const baseVisible = node.visible !== false && asBool(props.enable, true)
  const isVisible = isEditingCustomState
    ? asBool(props[stateKey("visible")], baseVisible)
    : baseVisible
  const baseNightOnly = Boolean(node.nightOnly ?? props["show-at-night"])
  const nightOnly = isEditingCustomState
    ? asBool(props[stateKey("nightOnly")], baseNightOnly)
    : baseNightOnly
  const syncRotation = asBool(props["sync-rotation"], true)
  const isSelectable = Boolean(node.selectable ?? props.pickable ?? false)
  const highlightOnPick = asBool(
    node.highlightOnPick ?? props["highlight-on-pick"],
    true,
  )
  const allowUnhighlightOnPick = asBool(props["allow-unhighlight-on-pick"], true)
  const rawHighlightColor = isEditingCustomState && typeof props[stateKey("highlightColor")] === "string"
    ? props[stateKey("highlightColor")]
    : (node.highlightColor ?? props["highlight-color"])
  const highlightColor =
    typeof rawHighlightColor === "string" && rawHighlightColor.startsWith("#")
      ? rawHighlightColor
      : "#FFFF00"
  const stateTintColor =
    isEditingCustomState && typeof props[stateKey("color")] === "string" && String(props[stateKey("color")]).startsWith("#")
      ? String(props[stateKey("color")])
      : ""

  const showChildren = asBool(props["show-children"] ?? props.showSubElements, true)
  const warmupEnabled = asBool(props["warmup-enabled"], false)
  const verticalBillboard = asBool(
    props["face-camera-y"] ?? props["vertical-billboard"],
    false,
  )

  const matchesLive = Boolean(
    !isEditingCustomState &&
      liveTransform &&
      (liveTransform.id === node.id || (pairedLayerId && liveTransform.id === pairedLayerId)),
  )
  const basePos: TwinVector3 = node.position ?? [0, 0, 0]
  const baseRot: TwinVector3 = node.rotationDeg ?? [0, 0, 0]
  const baseScl: TwinVector3 = node.scale ?? [1, 1, 1]
  const pos: TwinVector3 = matchesLive && liveTransform
    ? [
        Number(liveTransform.center[0].toFixed(3)),
        Number(liveTransform.center[1].toFixed(3)),
        Number(liveTransform.center[2].toFixed(3)),
      ]
    : isEditingCustomState
      ? asVec3(props[stateKey("position")], basePos)
      : basePos
  const rot: TwinVector3 = matchesLive && liveTransform?.rotationEuler
    ? [
        Number(liveTransform.rotationEuler[0].toFixed(1)),
        Number(liveTransform.rotationEuler[1].toFixed(1)),
        Number(liveTransform.rotationEuler[2].toFixed(1)),
      ]
    : isEditingCustomState
      ? asVec3(props[stateKey("rotationDeg")], baseRot)
      : baseRot
  const scl: TwinVector3 = isEditingCustomState
    ? asVec3(props[stateKey("scale")], baseScl)
    : baseScl
  const scaleLocked = asBool(props.scaleLocked, true)

  const commitPosition = (nextPos: TwinVector3) => {
    if (isEditingCustomState) {
      patchNodeProps({ [stateKey("position")]: nextPos })
      return
    }
    patchNode(
      (prev) => ({ ...prev, position: nextPos }),
      { center: [...nextPos] as Vector },
    )
  }

  const commitRotation = (nextRot: TwinVector3) => {
    if (isEditingCustomState) {
      patchNodeProps({ [stateKey("rotationDeg")]: nextRot })
      return
    }
    patchNode(
      (prev) => ({ ...prev, rotationDeg: nextRot }),
      {
        rotateX: nextRot[0],
        rotation: nextRot[1],
        rotateY: nextRot[2],
      },
    )
  }

  const commitScaleAxis = (axis: 0 | 1 | 2, nextVal: number) => {
    if (!Number.isFinite(nextVal)) return
    let nextScale: TwinVector3 = [...scl]
    if (scaleLocked) {
      const prevAxisVal = scl[axis]
      const ratio = Math.abs(prevAxisVal) > 1e-6 ? nextVal / prevAxisVal : 1
      nextScale = [
        axis === 0 ? nextVal : Number((scl[0] * ratio).toFixed(4)),
        axis === 1 ? nextVal : Number((scl[1] * ratio).toFixed(4)),
        axis === 2 ? nextVal : Number((scl[2] * ratio).toFixed(4)),
      ]
    } else {
      nextScale[axis] = nextVal
    }
    if (isEditingCustomState) {
      patchNodeProps({ [stateKey("scale")]: nextScale })
      return
    }
    patchNode((prev) => ({ ...prev, scale: nextScale }))
  }

  const resetNodeTransform = () => {
    const defaultPos: TwinVector3 = isRoot ? [0, 0, 0] : resolveMap3dRegionDefaultPosition(node)
    const defaultRot: TwinVector3 = isRoot ? [0, 180, 0] : [0, 0, 0]
    const defaultScl: TwinVector3 = isRoot
      ? (props.map3dStyle === "tech" ? [1, 1, -1] : [1, 8, -1])
      : [1, 1, 1]
    if (isEditingCustomState) {
      patchNode((prev) => {
        const nextProps = { ...prev.props }
        delete nextProps[stateKey("position")]
        delete nextProps[stateKey("rotationDeg")]
        delete nextProps[stateKey("scale")]
        return { ...prev, props: nextProps }
      })
      return
    }
    patchNode(
      (prev) => ({
        ...prev,
        position: defaultPos,
        rotationDeg: defaultRot,
        scale: defaultScl,
      }),
      {
        center: [...defaultPos] as Vector,
        rotateX: defaultRot[0],
        rotation: defaultRot[1],
        rotateY: defaultRot[2],
      },
    )
  }

  // Direct child meshes of a region group (`模型组`) for quick jump & 1-click independent material cloning
  const directRegionMeshes = isGroup
    ? allNodes.filter((n) => n.parentId === node.id && isMap3dMeshNode(n))
    : []
  const primaryRegionSurfaceMesh =
    directRegionMeshes.find((m) => m.props?.mapMeshPart === "surface") ?? directRegionMeshes[0]
  const primaryRegionMaterial: TwinMaterialDef | undefined = primaryRegionSurfaceMesh?.materialId
    ? (scene.materials ?? []).find((m) => m.id === primaryRegionSurfaceMesh.materialId)
    : undefined

  // Mesh-specific properties
  const effectiveMaterialId =
    isEditingCustomState && typeof props[stateKey("materialId")] === "string" && String(props[stateKey("materialId")])
      ? String(props[stateKey("materialId")])
      : node.materialId
  const linkedMaterial: TwinMaterialDef | undefined = effectiveMaterialId
    ? (scene.materials ?? []).find((m) => m.id === effectiveMaterialId)
    : undefined
  const selectableMaterials = (scene.materials ?? []).filter(
    (m) => !isInternalHiddenMaterial(m, scene.nodes),
  )
  const currentMatLocked =
    linkedMaterial !== undefined && isMaterialUnableToReplace(linkedMaterial, scene.nodes)

  const receiveDecal = asBool(props["receive-decal"] ?? props.receiveDecals, true)
  const checkCollisions = asBool(
    node.collision ?? props.collision ?? props["check-collisions"],
    false,
  )
  const billboardChoice = normalizeBillboardChoice(
    props.billboard ?? props["billboard-mode"] ?? props.faceCamera,
  )
  const castShadows = asBool(node.castShadows ?? props.castShadows ?? props["cast-shadows"], true)
  const receiveShadows = asBool(
    node.receiveShadows ?? props.receiveShadows ?? props["receive-shadows"],
    true,
  )
  const baseOpacityPct = Math.max(
    0,
    Math.min(
      100,
      Math.round(
        asNum(
          props.visibility ?? props.opacityPct,
          typeof node.opacity === "number" ? node.opacity * 100 : 100,
        ),
      ),
    ),
  )
  const opacityPct =
    isEditingCustomState && typeof props[stateKey("opacity")] === "number"
      ? Math.max(0, Math.min(100, Math.round(Number(props[stateKey("opacity")]) * 100)))
      : baseOpacityPct
  const excludeShallowWater = asBool(
    props["exclude-from-shallow-water"] ??
      props["exclude-shallow-water"] ??
      props.skipShallowWater,
    false,
  )
  const useVertexColors = asBool(
    props["use-vertex-color"] ?? props["use-vertex-colors"] ?? props.useVertexColors,
    false,
  )
  const vertexColor =
    typeof (props["vertex-color"] ?? props.vertexColor) === "string" &&
    String(props["vertex-color"] ?? props.vertexColor).startsWith("#")
      ? String(props["vertex-color"] ?? props.vertexColor)
      : "#ffffff"
  const alphaIndex = Math.trunc(asNum(props.alphaIndex, 0))
  const reflectionThicknessEnabled = asBool(
    props["custom-SSR-depth"] ?? props["enable-reflection-thickness"],
    false,
  )
  const reflectionThickness = asNum(
    props["SSR-depth"] ?? props["reflection-thickness"] ?? props.reflectionThickness,
    10,
  )
  const vrGround = asBool(props["is-floor"] ?? props["vr-ground"] ?? props.vrGround, false)
  const heatDistortion = asBool(props["heat-distortion"] ?? props.heatDistortion, false)

  // Panel (面板) settings
  const panelEnabled = asBool(node.popup?.enabled ?? props.panelEnabled, false)
  const popupTargetId =
    typeof (node.popup?.panelUid ?? props.popupTargetId) === "string" &&
    String(node.popup?.panelUid ?? props.popupTargetId)
      ? String(node.popup?.panelUid ?? props.popupTargetId)
      : "__none__"
  const panelDetailView = asBool(props["panel-detail-view"] ?? props.panelDetailView, false)
  const panelDisplayWay: "follow3d" | "follow2d" | "fixed2d" =
    props.panelDisplayWay === "follow2d" || node.popup?.mode === "twoDFollow"
      ? "follow2d"
      : props.panelDisplayWay === "fixed2d" || node.popup?.mode === "twoDFixed"
        ? "fixed2d"
        : "follow3d"
  const panelSize3d = asVec2(props.panelSize3d ?? node.popup?.size, [4, 2.5])
  const panelOffset3d = asVec3(props.panelOffset3d ?? node.popup?.offset, [0, 20, 0])
  const panelFaceMode = normalizePanelFaceMode(
    props["panel-face-mode"] ?? props.panelOrientation ?? node.popup?.faceMode,
  )
  const panelRotation3d = asVec3(props["panel-rotation-3D"] ?? props.panelRotation3d, [0, 0, 0])
  const panelUseAncestorRotation = asBool(
    props["panel-use-ancestor-rotation"] ?? props.panelUseAncestorRotation,
    false,
  )
  const panelSize2d = asVec2(props.panelSize2d, [320, 200])
  const panelOffset2d = asVec2(props.panelOffset2d, [0, 20])
  const panelShowMode =
    typeof props.panelShowMode === "string"
      ? props.panelShowMode
      : node.popup?.showMode === "hover"
        ? "hover"
        : node.popup?.showMode === "click"
          ? "selected"
          : "always"
  const panelSelectState =
    typeof props["panel-select-state"] === "string" ? props["panel-select-state"] : "__default__"
  const panelHoverState =
    typeof props["panel-hover-state"] === "string" ? props["panel-hover-state"] : "__default__"
  const panelSyncClickHover = asBool(
    node.popup?.syncHoverClick ?? props.panelSyncClickHover,
    false,
  )

  const commitPopupPatch = (propPatch: Record<string, unknown>) => {
    const mergedProps = { ...props, ...propPatch }
    const nextEnabled = asBool(mergedProps.panelEnabled, panelEnabled)
    const nextUidRaw =
      typeof mergedProps.popupTargetId === "string" ? mergedProps.popupTargetId : popupTargetId
    const nextWay =
      mergedProps.panelDisplayWay === "follow2d"
        ? "twoDFollow"
        : mergedProps.panelDisplayWay === "fixed2d"
          ? "twoDFixed"
          : "threeDFollow"
    const nextFaceRaw = normalizePanelFaceMode(
      mergedProps["panel-face-mode"] ?? mergedProps.panelOrientation ?? panelFaceMode,
    )
    const nextShowRaw =
      typeof mergedProps.panelShowMode === "string" ? mergedProps.panelShowMode : panelShowMode
    const nextPopup: TwinNodePopup = {
      enabled: nextEnabled,
      ...(nextUidRaw !== "__none__" ? { panelUid: nextUidRaw } : {}),
      mode: nextWay,
      size:
        nextWay === "threeDFollow"
          ? asVec2(mergedProps.panelSize3d, panelSize3d)
          : asVec2(mergedProps.panelSize2d, panelSize2d),
      offset:
        nextWay === "threeDFollow"
          ? asVec3(mergedProps.panelOffset3d, panelOffset3d)
          : [
              asVec2(mergedProps.panelOffset2d, panelOffset2d)[0],
              asVec2(mergedProps.panelOffset2d, panelOffset2d)[1],
              0,
            ],
      faceMode:
        nextFaceRaw === "all"
          ? "always"
          : nextFaceRaw === "y"
            ? "verticalOnly"
            : "none",
      showMode:
        nextShowRaw === "hover"
          ? "hover"
          : nextShowRaw === "selected"
            ? "click"
            : "all",
      syncHoverClick: asBool(mergedProps.panelSyncClickHover, panelSyncClickHover),
    }
    patchNode((prev) => ({
      ...prev,
      popup: nextPopup,
      props: {
        ...prev.props,
        ...propPatch,
      },
    }))
  }

  // Physics (物理仿真) settings
  const physicsEnabled = isPhysicsEnabledOnNode(node)
  const physicsAncestorLocked = hasAncestorEnablePhysics(node, allNodes)
  const physicsUnboundConstraint = hasUnboundConstraintChild(node, allNodes)
  const physicsDynamic = Boolean(node.physics?.dynamic ?? props.dynamic)
  const physicsDisableSync = Boolean(
    node.physics?.disableSync ?? props.disableSync ?? props["disable-sync"],
  )
  const physicsMass = asNum(node.physics?.mass ?? props.mass, 0)
  const physicsShape =
    typeof (node.physics?.shape ?? props.physicsShape) === "string"
      ? String(node.physics?.shape ?? props.physicsShape)
      : "box"

  const updatePhysics = (patch: {
    enabled?: boolean
    dynamic?: boolean
    disableSync?: boolean
    mass?: number
    shape?: string
  }) => {
    onUpdateScene((prev) => ({
      ...prev,
      nodes: applyNodePhysicsPatch(prev.nodes ?? [], node.id, patch),
    }))
  }

  // Spatial Relation Detection (空间位置检测)
  const distanceDetectEnabled = asBool(
    node.distanceCheck?.enabled ??
      props["camera-distance-check"] ??
      props.distanceDetectEnabled,
    false,
  )
  const distanceDetectTargetId =
    typeof (props["check-camera"] ?? props.distanceDetectTargetId ?? node.distanceCheck?.cameraId) ===
      "string" &&
    String(props["check-camera"] ?? props.distanceDetectTargetId ?? node.distanceCheck?.cameraId)
      ? String(props["check-camera"] ?? props.distanceDetectTargetId ?? node.distanceCheck?.cameraId)
      : "__main_camera__"
  const distanceDetectThreshold = Math.max(
    0,
    asNum(node.distanceCheck?.nearM ?? props.distanceDetectThreshold, 50),
  )

  const alwaysRender = asBool(props["always-render"] ?? props.alwaysRender, false)
  const cameraFrustumCheck = asBool(
    node.frustumCheck ?? props["camera-frustum-check"],
    false,
  )
  const checkFrustumCamera =
    typeof props["check-frustum-camera"] === "string" && props["check-frustum-camera"]
      ? props["check-frustum-camera"]
      : "activeCamera"

  const roomCheckEnabled = asBool(props.room ?? props.isRoom, false)
  const roomInsideCulling = asBool(props["room-inside-culling"], true)
  const roomOutsideCulling = asBool(props["room-outside-culling"], true)
  const roomSkyCulling = asBool(props["room-sky-culling"], false)
  const roomFoliageCulling = asBool(props["room-foliage-culling"], false)

  const sceneMeshTargets = allNodes.filter(
    (n) =>
      n.id !== node.id &&
      (n.kind === "primitive" || n.kind === "gltfModel") &&
      !n.props?.folderRole,
  )

  const attachedFxChildren = allNodes.filter(
    (n) =>
      n.parentId === node.id &&
      (n.kind === "pathAnimation" ||
        n.kind === "explodeAnimation" ||
        n.kind === "layerAnimation"),
  )

  const kindLabel = isRoot ? "场景模型" : isGroup ? "模型组" : "网格模型(Mesh)"
  const modelFileLabel =
    typeof props.fileName === "string" && props.fileName
      ? props.fileName
      : typeof props.modelUrl === "string" && props.modelUrl
        ? props.modelUrl
        : typeof props.model === "string" && props.model
          ? props.model
          : `${node.name}.glbx`

  return (
    <div className="flex w-full min-w-0 flex-col gap-px bg-background text-xs">
      {/* Unified Shanhaibi Stacked Header */}
      <div className="element-info flex flex-col gap-0.5 border-b border-border bg-background px-3 py-2.5">
        <div className="flex items-center justify-between gap-1.5">
          <span className="truncate text-[13px] font-medium text-foreground">{node.name}</span>
          <div className="flex shrink-0 items-center gap-0.5">
            <Button
              type="button"
              variant="ghost"
              size="icon-xs"
              disabled={disabled}
              title="定位到物体"
              aria-label="定位到物体"
              onClick={() => {
                const check = applyMap3dLookAtCamera(scene, node.id)
                if (!check.ok) {
                  window.dispatchEvent(
                    new CustomEvent("dt:editor-toast", { detail: { message: check.warning } }),
                  )
                  return
                }
                onUpdateScene((prev) => {
                  const res = applyMap3dLookAtCamera(prev, node.id)
                  return res.ok ? res.nextScene : prev
                })
                window.dispatchEvent(
                  new CustomEvent("dt:focus-object-view", {
                    detail: { slotId: "", nodeId: node.id, durationSec: 0.45 },
                  }),
                )
              }}
            >
              <Compass className="size-3.5 text-muted-foreground" aria-hidden="true" />
            </Button>
            {isRoot && onDeleteTarget && (
              <Button
                type="button"
                variant="ghost"
                size="icon-xs"
                disabled={disabled}
                aria-label="删除节点"
                onClick={() => onDeleteTarget({ kind: "node", id: node.id })}
              >
                <Trash2 className="size-3.5 text-muted-foreground" aria-hidden="true" />
              </Button>
            )}
          </div>
        </div>
        <span className="text-[11px] leading-4 text-muted-foreground">
          {kindLabel} | v4.7.14
        </span>
      </div>

      {/* Active Custom State Banner (`状态编辑`) */}
      {isEditingCustomState && (
        <div className="flex flex-col gap-1.5 border-b border-primary/30 bg-primary/10 px-2.5 py-2">
          <div className="flex items-center justify-between gap-1.5">
            <span className="truncate text-[11px] font-medium text-primary">
              正在编辑状态：{activeStateLabel}
            </span>
            <Button
              type="button"
              variant="ghost"
              size="xs"
              disabled={disabled}
              className="h-5 rounded-[2px] px-1.5 text-[10px] text-primary hover:bg-primary/15"
              onClick={() => {
                const prefix = `state:${activeStateId}:`
                const labelKey = `${prefix}label`
                patchNode((prev) => {
                  const nextProps: Record<string, unknown> = {}
                  for (const [k, v] of Object.entries(prev.props ?? {})) {
                    if (!k.startsWith(prefix) || k === labelKey) nextProps[k] = v
                  }
                  return { ...prev, props: nextProps }
                })
              }}
            >
              清空覆盖
            </Button>
          </div>
          <PropertyRow label="状态染色" disabled={disabled}>
            <div className="flex min-w-0 flex-1 items-center gap-1.5">
              <input
                type="color"
                value={stateTintColor || "#38bdf8"}
                disabled={disabled}
                aria-label="状态染色选择器"
                className="size-5 shrink-0 cursor-pointer rounded-[2px] border border-border bg-transparent p-0"
                onChange={(e) => patchNodeProps({ [stateKey("color")]: e.target.value })}
              />
              <Input
                value={stateTintColor}
                placeholder="默认不覆盖"
                disabled={disabled}
                aria-label="状态染色十六进制"
                className="h-6 min-w-0 flex-1 rounded-[2px] px-1.5 font-mono text-[11px]"
                onChange={(e) => patchNodeProps({ [stateKey("color")]: e.target.value })}
              />
            </div>
          </PropertyRow>
        </div>
      )}

      {/* Administrative Drill-Down Breadcrumb Bar when drilled in */}
      {(() => {
        const rootForDrill = isRoot ? node : findMap3dRootForNode(node, scene.nodes ?? [])
        const drillStack = getMap3dDrillStack(rootForDrill)
        if (!rootForDrill || drillStack.length <= 1 || !onDrillUpMap3d) return null
        return (
          <div className="flex flex-wrap items-center justify-between gap-1.5 border-b border-border bg-primary/10 px-2.5 py-1.5">
            <div className="flex min-w-0 flex-wrap items-center gap-0.5 text-[11px]">
              {drillStack.map((entry, idx) => (
                <span key={`${entry.adcode}-${idx}`} className="inline-flex items-center gap-0.5">
                  {idx > 0 && (
                    <ChevronRight className="size-3 shrink-0 text-muted-foreground" aria-hidden="true" />
                  )}
                  <button
                    type="button"
                    disabled={disabled || idx === drillStack.length - 1}
                    onClick={() => onDrillUpMap3d(rootForDrill, idx)}
                    className={
                      idx === drillStack.length - 1
                        ? "font-medium text-foreground"
                        : "text-primary hover:underline"
                    }
                  >
                    {entry.name}
                  </button>
                </span>
              ))}
            </div>
            <Button
              type="button"
              variant="outline"
              size="xs"
              disabled={disabled}
              className="h-5 shrink-0 rounded-[2px] px-1.5 text-[10px]"
              onClick={() => onDrillUpMap3d(rootForDrill, drillStack.length - 2)}
            >
              <ArrowLeft data-icon="inline-start" aria-hidden="true" />
              返回上级
            </Button>
          </div>
        )
      })()}

      {/* Region Group Quick Mesh, Drill-Down & Independent Material Bar (`模型组` 子网格与区域材质) */}
      {isGroup && directRegionMeshes.length > 0 && (
        <div className="flex flex-col gap-1.5 border-b border-border bg-muted/20 px-2.5 py-2">
          <div className="flex items-center justify-between gap-1.5">
            <span className="truncate text-[11px] font-medium text-muted-foreground">
              区域网格 ({directRegionMeshes.length})
            </span>
            <div className="flex shrink-0 items-center gap-1">
              {onDrillDownMap3dRegion && (
                <Button
                  type="button"
                  variant="secondary"
                  size="xs"
                  disabled={disabled}
                  title={(() => {
                    const subName =
                      typeof props.mapSubRegionName === "string" ? props.mapSubRegionName : node.name
                    const code = resolveAdminRegionAdcode(subName)
                    return code
                      ? `下钻至「${subName}」(${code}) 下级行政区`
                      : `下钻聚焦至「${subName}」`
                  })()}
                  className="h-5 shrink-0 rounded-[2px] px-1.5 text-[10px]"
                  onClick={() => onDrillDownMap3dRegion(node)}
                >
                  <MapPin data-icon="inline-start" aria-hidden="true" />
                  下钻行政区
                </Button>
              )}
              {primaryRegionSurfaceMesh && primaryRegionMaterial && (
                <Button
                  type="button"
                  variant="outline"
                  size="xs"
                  disabled={disabled}
                  title="为当前区域的表面网格克隆独立材质，仅修改此区域颜色或贴图"
                  className="h-5 shrink-0 rounded-[2px] px-1.5 text-[10px]"
                  onClick={() => {
                    const nextId = `mat-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`
                    const cloned = cloneIndependentMaterialForNode(
                      scene.materials ?? [],
                      primaryRegionMaterial,
                      nextId,
                    )
                    const renamedMat: TwinMaterialDef = {
                      ...cloned,
                      name: `${node.name}_表面材质`,
                    }
                    onUpdateScene((prev) => ({
                      ...prev,
                      materials: [...(prev.materials ?? []), renamedMat],
                      nodes: (prev.nodes ?? []).map((n) =>
                        n.id === primaryRegionSurfaceMesh.id
                          ? { ...n, materialId: renamedMat.id }
                          : n,
                      ),
                    }))
                    onTwinSubTabChange?.("material")
                    onSelectTarget({ kind: "material", id: renamedMat.id })
                  }}
                >
                  <Copy data-icon="inline-start" aria-hidden="true" />
                  区域独立材质
                </Button>
              )}
            </div>
          </div>
          <div className="flex flex-wrap items-center gap-1">
            {directRegionMeshes.map((childMesh) => {
              const part = childMesh.props?.mapMeshPart
              const partLabel =
                part === "surface"
                  ? "顶面"
                  : part === "side"
                    ? "侧面"
                    : part === "border"
                      ? "边界线"
                      : childMesh.name
              return (
                <Button
                  key={childMesh.id}
                  type="button"
                  variant="outline"
                  size="xs"
                  className="h-5 rounded-[2px] px-1.5 text-[10px]"
                  onClick={() => onSelectTarget({ kind: "node", id: childMesh.id })}
                >
                  <Layers data-icon="inline-start" aria-hidden="true" />
                  {partLabel}
                </Button>
              )
            })}
          </div>
        </div>
      )}

      {/* Mesh Material Bar (`材质：<matName>`) */}
      {isMesh && (
        <div className="flex flex-col gap-1.5 border-b border-border bg-muted/20 px-2.5 py-2">
          <div className="flex items-center justify-between gap-1.5">
            <button
              type="button"
              disabled={disabled || !linkedMaterial}
              onClick={() => {
                if (!linkedMaterial) return
                onTwinSubTabChange?.("material")
                onSelectTarget({ kind: "material", id: linkedMaterial.id })
              }}
              className="flex min-w-0 items-center gap-1 text-left text-xs text-foreground hover:text-primary disabled:opacity-60"
            >
              <Palette className="size-3.5 shrink-0 text-emerald-400" aria-hidden="true" />
              <span className="truncate font-medium">
                材质：{linkedMaterial?.name ?? "未绑定"}
              </span>
            </button>
            {linkedMaterial && (
              <Button
                type="button"
                variant="outline"
                size="xs"
                disabled={disabled}
                title="基于当前材质创建独立材质"
                className="h-5 shrink-0 rounded-[2px] px-1.5 text-[10px]"
                onClick={() => {
                  const nextId = `mat-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`
                  const cloned = cloneIndependentMaterialForNode(
                    scene.materials ?? [],
                    linkedMaterial,
                    nextId,
                  )
                  onUpdateScene((prev) => ({
                    ...prev,
                    materials: [...(prev.materials ?? []), cloned],
                    nodes: (prev.nodes ?? []).map((n) =>
                      n.id === node.id ? { ...n, materialId: cloned.id } : n,
                    ),
                  }))
                }}
              >
                <Copy data-icon="inline-start" aria-hidden="true" />
                独立材质
              </Button>
            )}
          </div>
          {!currentMatLocked && (
            <Select
              value={linkedMaterial?.id ?? "__none__"}
              disabled={disabled}
              onValueChange={(val) => {
                const resolved = val === "__none__" ? undefined : val
                if (isEditingCustomState) {
                  patchNodeProps({ [stateKey("materialId")]: resolved ?? "" })
                  return
                }
                patchNode((prev) => ({ ...prev, materialId: resolved }))
              }}
            >
              <SelectTrigger
                size="sm"
                aria-label="更换网格材质"
                className="h-6 w-full rounded-[2px] px-1.5 text-xs data-[size=sm]:h-6"
              >
                <SelectValue placeholder="请选择材质" />
              </SelectTrigger>
              <SelectContent>
                <SelectGroup>
                  <SelectItem value="__none__" className="text-xs">
                    未绑定材质
                  </SelectItem>
                  {selectableMaterials.map((m) => (
                    <SelectItem key={m.id} value={m.id} className="text-xs">
                      {m.name}
                    </SelectItem>
                  ))}
                </SelectGroup>
              </SelectContent>
            </Select>
          )}
        </div>
      )}

      {/* Attached FX Children (`关联动画：`) */}
      {attachedFxChildren.length > 0 && (
        <div className="flex flex-wrap items-center gap-1 border-b border-border bg-card/60 px-2.5 py-1.5">
          <span className="text-[11px] text-muted-foreground">关联动画：</span>
          {attachedFxChildren.map((fx) => (
            <Button
              key={fx.id}
              type="button"
              variant="outline"
              size="xs"
              className="h-5 rounded-[2px] px-1.5 text-[10px]"
              onClick={() => onSelectTarget({ kind: "node", id: fx.id })}
            >
              <Sparkles data-icon="inline-start" aria-hidden="true" />
              {fx.name}
            </Button>
          ))}
        </div>
      )}

      {/* 1. 基础设置 */}
      <InspectorSection
        title="基础设置"
        open={basicOpen}
        onOpenChange={setBasicOpen}
        onReset={() => {
          patchNode((prev) => ({
            ...prev,
            visible: true,
            selectable: true,
            opacity: 1,
            props: {
              ...prev.props,
              "independent-origin-enable": false,
              "origin-current": 0,
              originPresetIndex: 0,
            },
          }))
        }}
      >
        <FieldGroup className="gap-2 px-2.5 py-2">
          {isRoot && (
            <div className="rounded-[2px] border border-border/80 bg-background/40">
              <div
                className={cn(
                  "flex items-center justify-between gap-1.5 px-2.5 py-1.5",
                  originBoxOpen && "border-b border-border/60",
                )}
              >
                <button
                  type="button"
                  onClick={() => setOriginBoxOpen((v) => !v)}
                  className="flex min-w-0 flex-1 items-center gap-1.5 text-left text-xs text-foreground"
                >
                  <ChevronDown
                    className={cn(
                      "size-3.5 shrink-0 text-muted-foreground transition-transform duration-150",
                      !originBoxOpen && "-rotate-90",
                    )}
                    aria-hidden="true"
                  />
                  <span>选择设置</span>
                </button>
                {!visibleUnderOrigin && (
                  <Button
                    type="button"
                    variant="outline"
                    size="xs"
                    disabled={disabled}
                    className="h-5 rounded-[2px] px-1.5 text-[10px]"
                    onClick={() =>
                      onUpdateScene((prev) => applyMap3dChangeToCurrentOrigin(prev, node.id))
                    }
                  >
                    <MapPin data-icon="inline-start" aria-hidden="true" />
                    原点应用
                  </Button>
                )}
              </div>
              {originBoxOpen && (
                <div className="flex flex-col gap-2 px-2.5 py-2">
              <PropertyRow label="使用独立原点" disabled={disabled}>
                <Switch
                  size="sm"
                  checked={useIndependentOrigin}
                  disabled={disabled}
                  aria-label="使用独立原点"
                  onCheckedChange={(checked) => {
                    patchNode((prev) => ({
                      ...prev,
                      independentOrigin: {
                        enabled: checked,
                        lon: indepLon,
                        lat: indepLat,
                        alt: indepAlt,
                      },
                      props: {
                        ...prev.props,
                        "independent-origin-enable": checked,
                      },
                    }))
                  }}
                />
              </PropertyRow>

              {!useIndependentOrigin ? (
                <PropertyRow label="选择原点" disabled={disabled}>
                  <Select
                    value={String(selectedOriginIdx)}
                    disabled={disabled}
                    onValueChange={(val) => {
                      const idx = Math.max(0, Math.trunc(Number(val)))
                      patchNodeProps({
                        originPresetIndex: idx,
                        "origin-current": idx,
                      })
                    }}
                  >
                    <SelectTrigger
                      size="sm"
                      aria-label="选择原点"
                      className="h-6 min-w-0 flex-1 rounded-[2px] px-1.5 text-xs data-[size=sm]:h-6"
                    >
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectGroup>
                        {originPresets.map((preset, idx) => (
                          <SelectItem
                            key={`${preset.name}-${idx}`}
                            value={String(idx)}
                            className="text-xs"
                          >
                            {preset.name}
                          </SelectItem>
                        ))}
                      </SelectGroup>
                    </SelectContent>
                  </Select>
                </PropertyRow>
              ) : (
                <div className="flex flex-col gap-1.5">
                  <span className="text-[11px] text-muted-foreground">
                    独立原点 (经度 / 纬度 / 海拔)
                  </span>
                  <div className="grid grid-cols-3 gap-1">
                    <ValidatedNumberInput
                      id={`map3d-indep-lon-${node.id}`}
                      ariaLabel="独立原点经度"
                      value={indepLon}
                      min={-180}
                      max={180}
                      step={0.0001}
                      disabled={disabled}
                      onCommit={(lon) =>
                        patchNode((prev) => ({
                          ...prev,
                          independentOrigin: {
                            enabled: true,
                            lon,
                            lat: indepLat,
                            alt: indepAlt,
                          },
                        }))
                      }
                    />
                    <ValidatedNumberInput
                      id={`map3d-indep-lat-${node.id}`}
                      ariaLabel="独立原点纬度"
                      value={indepLat}
                      min={-90}
                      max={90}
                      step={0.0001}
                      disabled={disabled}
                      onCommit={(lat) =>
                        patchNode((prev) => ({
                          ...prev,
                          independentOrigin: {
                            enabled: true,
                            lon: indepLon,
                            lat,
                            alt: indepAlt,
                          },
                        }))
                      }
                    />
                    <ValidatedNumberInput
                      id={`map3d-indep-alt-${node.id}`}
                      ariaLabel="独立原点海拔"
                      value={indepAlt}
                      min={-10000}
                      max={100000}
                      step={1}
                      disabled={disabled}
                      onCommit={(alt) =>
                        patchNode((prev) => ({
                          ...prev,
                          independentOrigin: {
                            enabled: true,
                            lon: indepLon,
                            lat: indepLat,
                            alt,
                          },
                        }))
                      }
                    />
                  </div>
                </div>
              )}

              {!visibleUnderOrigin && (
                <p className="rounded-[2px] bg-destructive/10 px-2 py-1 text-[11px] text-destructive">
                  当前未开启自适应原点且模型原点与场景当前原点不一致，画布已按山海鲸规则隐藏该模型（可点击「原点应用」或开启场景自适应原点）。
                </p>
              )}
                </div>
              )}
            </div>
          )}

          {(isRoot || isGroup) && (
            <PropertyRow label="子元素选中互斥" disabled={disabled}>
              <Switch
                size="sm"
                checked={childSelectionExclusive}
                disabled={disabled}
                aria-label="子元素选中互斥"
                onCheckedChange={(checked) =>
                  patchNodeProps({ "child-selection-exclusive": checked })
                }
              />
            </PropertyRow>
          )}

          {isGroup && (
            <PropertyRow label="区域标注显隐" disabled={disabled}>
              <Select
                value={
                  props.regionLabelVisible === "show" || props.regionLabelVisible === "hide"
                    ? props.regionLabelVisible
                    : "inherit"
                }
                disabled={disabled}
                onValueChange={(val) =>
                  patchNodeProps({
                    regionLabelVisible: val === "inherit" ? undefined : val,
                  })
                }
              >
                <SelectTrigger
                  aria-label="区域标注显隐"
                  className="h-6 min-w-0 flex-1 rounded-[2px] px-1.5 text-xs data-[size=sm]:h-6"
                >
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectGroup>
                    <SelectItem value="inherit" className="text-xs">
                      跟随地图设置
                    </SelectItem>
                    <SelectItem value="show" className="text-xs">
                      强制显示标注
                    </SelectItem>
                    <SelectItem value="hide" className="text-xs">
                      隐藏此区标注
                    </SelectItem>
                  </SelectGroup>
                </SelectContent>
              </Select>
            </PropertyRow>
          )}

          {isRoot && (
            <PropertyRow label="允许双击下钻" disabled={disabled}>
              <Switch
                size="sm"
                checked={props.drillDownEnabled !== false}
                disabled={disabled}
                aria-label="允许双击下钻"
                onCheckedChange={(checked) => patchNodeProps({ drillDownEnabled: checked })}
              />
            </PropertyRow>
          )}

          <PropertyRow label="是否显示" disabled={disabled}>
            <Switch
              size="sm"
              checked={isVisible}
              disabled={disabled}
              aria-label="是否显示"
              onCheckedChange={(checked) => {
                if (isEditingCustomState) {
                  patchNodeProps({ [stateKey("visible")]: checked })
                  return
                }
                patchNode(
                  (prev) => ({
                    ...prev,
                    visible: checked,
                    props: { ...prev.props, enable: checked },
                  }),
                  { hidden: !checked },
                )
              }}
            />
          </PropertyRow>

          <PropertyRow label="仅在夜晚显示" disabled={disabled}>
            <Switch
              size="sm"
              checked={nightOnly}
              disabled={disabled}
              aria-label="仅在夜晚显示"
              onCheckedChange={(checked) => {
                if (isEditingCustomState) {
                  patchNodeProps({ [stateKey("nightOnly")]: checked })
                  return
                }
                patchNode((prev) => ({
                  ...prev,
                  nightOnly: checked,
                  props: { ...prev.props, "show-at-night": checked },
                }))
              }}
            />
          </PropertyRow>

          <PropertyRow label="跟随路径旋转" disabled={disabled}>
            <Switch
              size="sm"
              checked={syncRotation}
              disabled={disabled}
              aria-label="跟随路径旋转"
              onCheckedChange={(checked) =>
                patchNodeProps({ "sync-rotation": checked, followPathRotation: checked })
              }
            />
          </PropertyRow>

          <PropertyRow label="是否可选中" disabled={disabled}>
            <Switch
              size="sm"
              checked={isSelectable}
              disabled={disabled}
              aria-label="是否可选中"
              onCheckedChange={(checked) => {
                const applySel = (prev: TwinSceneNode): TwinSceneNode => ({
                  ...prev,
                  selectable: checked,
                  highlightOnPick: checked ? highlightOnPick : false,
                  props: {
                    ...prev.props,
                    pickable: checked,
                    "highlight-on-pick": checked ? highlightOnPick : false,
                  },
                })
                patchRootAndRegionSubGroups(applySel, applySel)
              }}
            />
          </PropertyRow>

          {isSelectable && (
            <div className="flex flex-col gap-2 rounded-[2px] border border-border/60 bg-card/30 p-2">
              <PropertyRow label="选中高亮" disabled={disabled}>
                <Switch
                  size="sm"
                  checked={highlightOnPick}
                  disabled={disabled}
                  aria-label="选中高亮"
                  onCheckedChange={(checked) => {
                    const applyHl = (prev: TwinSceneNode): TwinSceneNode => ({
                      ...prev,
                      highlightOnPick: checked,
                      props: { ...prev.props, "highlight-on-pick": checked },
                    })
                    patchRootAndRegionSubGroups(applyHl, applyHl)
                  }}
                />
              </PropertyRow>

              {highlightOnPick && (
                <>
                  <PropertyRow label="允许取消高亮" disabled={disabled}>
                    <Switch
                      size="sm"
                      checked={allowUnhighlightOnPick}
                      disabled={disabled}
                      aria-label="允许取消高亮"
                      onCheckedChange={(checked) =>
                        patchNodeProps({ "allow-unhighlight-on-pick": checked })
                      }
                    />
                  </PropertyRow>

                  <PropertyRow label="高亮颜色" disabled={disabled}>
                    <div className="flex min-w-0 flex-1 items-center gap-1.5">
                      <input
                        type="color"
                        value={highlightColor}
                        disabled={disabled}
                        aria-label="高亮颜色选择器"
                        className="size-6 shrink-0 cursor-pointer rounded-[2px] border border-border bg-transparent p-0"
                        onChange={(e) => {
                          const col = e.target.value
                          if (isEditingCustomState) {
                            patchNodeProps({ [stateKey("highlightColor")]: col })
                            return
                          }
                          patchNode((prev) => ({
                            ...prev,
                            highlightColor: col,
                            props: { ...prev.props, "highlight-color": col },
                          }))
                        }}
                      />
                      <Input
                        value={highlightColor}
                        disabled={disabled}
                        aria-label="高亮颜色十六进制"
                        className="h-6 min-w-0 flex-1 rounded-[2px] px-1.5 font-mono text-xs"
                        onChange={(e) => {
                          const col = e.target.value
                          if (isEditingCustomState) {
                            patchNodeProps({ [stateKey("highlightColor")]: col })
                            return
                          }
                          patchNode((prev) => ({
                            ...prev,
                            highlightColor: col,
                            props: { ...prev.props, "highlight-color": col },
                          }))
                        }}
                      />
                    </div>
                  </PropertyRow>

                  {(isRoot || isGroup) && (
                    <>
                      <PropertyRow label="悬停抬升" disabled={disabled}>
                        <Map3dOptionalDraftNumberInput
                          step="any"
                          min={0}
                          max={1.5}
                          disabled={disabled}
                          ariaLabel="悬停抬升高度"
                          placeholder="0.035"
                          value={
                            typeof props.hoverLift === "number" && Number.isFinite(props.hoverLift)
                              ? props.hoverLift
                              : undefined
                          }
                          onCommit={(next) => patchNodeProps({ hoverLift: next })}
                        />
                      </PropertyRow>
                      <PropertyRow label="选中抬升" disabled={disabled}>
                        <Map3dOptionalDraftNumberInput
                          step="any"
                          min={0}
                          max={1.5}
                          disabled={disabled}
                          ariaLabel="选中抬升高度"
                          placeholder="0.075"
                          value={
                            typeof props.selectLift === "number" && Number.isFinite(props.selectLift)
                              ? props.selectLift
                              : undefined
                          }
                          onCommit={(next) => patchNodeProps({ selectLift: next })}
                        />
                      </PropertyRow>
                    </>
                  )}
                </>
              )}
            </div>
          )}

          {(isRoot || isGroup) && (
            <PropertyRow label="接受贴花" disabled={disabled}>
              <Switch
                size="sm"
                checked={receiveDecal}
                disabled={disabled}
                aria-label="接受贴花"
                onCheckedChange={(checked) =>
                  patchNodeProps({ "receive-decal": checked, receiveDecals: checked })
                }
              />
            </PropertyRow>
          )}

          {isGroup && (
            <PropertyRow
              label="整体垂直面向相机"
              tooltip={SHANHAIBI_TOOLTIPS.transformFaceCameraY}
              switchRow
              disabled={disabled}
            >
              <Switch
                size="sm"
                checked={verticalBillboard}
                disabled={disabled}
                aria-label="整体垂直面向相机"
                onCheckedChange={(checked) =>
                  patchNodeProps({
                    "face-camera-y": checked,
                    "vertical-billboard": checked,
                  })
                }
              />
            </PropertyRow>
          )}

          {isMesh && (
            <>
              <PropertyRow label="接受贴花" disabled={disabled}>
                <Switch
                  size="sm"
                  checked={receiveDecal}
                  disabled={disabled}
                  aria-label="接受贴花"
                  onCheckedChange={(checked) =>
                    patchNodeProps({ "receive-decal": checked, receiveDecals: checked })
                  }
                />
              </PropertyRow>

              <PropertyRow label="碰撞检测" disabled={disabled}>
                <Switch
                  size="sm"
                  checked={checkCollisions}
                  disabled={disabled}
                  aria-label="碰撞检测"
                  onCheckedChange={(checked) =>
                    patchNode((prev) => ({
                      ...prev,
                      collision: checked,
                      props: {
                        ...prev.props,
                        collision: checked,
                        "check-collisions": checked,
                      },
                    }))
                  }
                />
              </PropertyRow>

              <PropertyRow label="转向相机" disabled={disabled}>
                <Select
                  value={billboardChoice}
                  disabled={disabled}
                  onValueChange={(val) =>
                    patchNodeProps({
                      billboard: val,
                      "billboard-mode": val === "7" ? "all" : val === "2" ? "vertical" : "none",
                      faceCamera:
                        val === "7" ? "always" : val === "2" ? "verticalOnly" : "none",
                    })
                  }
                >
                  <SelectTrigger
                    size="sm"
                    aria-label="转向相机"
                    className="h-6 min-w-0 flex-1 rounded-[2px] px-1.5 text-xs data-[size=sm]:h-6"
                  >
                    <SelectValue>
                      {billboardChoice === "7"
                        ? "永远面向相机"
                        : billboardChoice === "2"
                          ? "垂直转向相机"
                          : "不转向相机"}
                    </SelectValue>
                  </SelectTrigger>
                  <SelectContent>
                    <SelectGroup>
                      <SelectItem value="0" className="text-xs">
                        不转向相机
                      </SelectItem>
                      <SelectItem value="7" className="text-xs">
                        永远面向相机
                      </SelectItem>
                      <SelectItem value="2" className="text-xs">
                        垂直转向相机
                      </SelectItem>
                    </SelectGroup>
                  </SelectContent>
                </Select>
              </PropertyRow>

              <PropertyRow label="产生阴影" disabled={disabled}>
                <Switch
                  size="sm"
                  checked={castShadows}
                  disabled={disabled}
                  aria-label="产生阴影"
                  onCheckedChange={(checked) =>
                    patchNode((prev) => ({
                      ...prev,
                      castShadows: checked,
                      props: {
                        ...prev.props,
                        castShadows: checked,
                        "cast-shadows": checked,
                      },
                    }))
                  }
                />
              </PropertyRow>

              <PropertyRow label="接受阴影" disabled={disabled}>
                <Switch
                  size="sm"
                  checked={receiveShadows}
                  disabled={disabled}
                  aria-label="接受阴影"
                  onCheckedChange={(checked) =>
                    patchNode((prev) => ({
                      ...prev,
                      receiveShadows: checked,
                      props: {
                        ...prev.props,
                        receiveShadows: checked,
                        "receive-shadows": checked,
                      },
                    }))
                  }
                />
              </PropertyRow>

              <PropertyRow
                label="不透明度(%)"
                htmlFor={`map3d-opacity-${node.id}`}
                disabled={disabled}
              >
                <Slider
                  min={0}
                  max={100}
                  step={1}
                  disabled={disabled}
                  value={[opacityPct]}
                  aria-label="不透明度百分比滑块"
                  onValueChange={([v]) => {
                    if (v === undefined) return
                    const clamped = Math.max(0, Math.min(100, v))
                    const op = Number((clamped / 100).toFixed(4))
                    if (isEditingCustomState) {
                      patchNodeProps({ [stateKey("opacity")]: op })
                      return
                    }
                    patchNode((prev) => ({
                      ...prev,
                      opacity: op,
                      props: { ...prev.props, visibility: clamped, opacity: clamped },
                    }))
                  }}
                  className="min-w-0 flex-1"
                />
                <div className="w-14 shrink-0">
                  <ValidatedNumberInput
                    id={`map3d-opacity-${node.id}`}
                    ariaLabel="不透明度(%)"
                    value={opacityPct}
                    min={0}
                    max={100}
                    step={1}
                    disabled={disabled}
                    onCommit={(v) => {
                      const clamped = Math.max(0, Math.min(100, v))
                      const op = Number((clamped / 100).toFixed(4))
                      if (isEditingCustomState) {
                        patchNodeProps({ [stateKey("opacity")]: op })
                        return
                      }
                      patchNode((prev) => ({
                        ...prev,
                        opacity: op,
                        props: { ...prev.props, visibility: clamped, opacity: clamped },
                      }))
                    }}
                  />
                </div>
              </PropertyRow>

              <PropertyRow label="不参与浅水模拟" disabled={disabled}>
                <Switch
                  size="sm"
                  checked={excludeShallowWater}
                  disabled={disabled}
                  aria-label="不参与浅水模拟"
                  onCheckedChange={(checked) =>
                    patchNodeProps({
                      "exclude-from-shallow-water": checked,
                      "exclude-shallow-water": checked,
                      skipShallowWater: checked,
                    })
                  }
                />
              </PropertyRow>

              <PropertyRow label="使用顶点颜色" disabled={disabled}>
                <Switch
                  size="sm"
                  checked={useVertexColors}
                  disabled={disabled}
                  aria-label="使用顶点颜色"
                  onCheckedChange={(checked) =>
                    patchNodeProps({
                      "use-vertex-color": checked,
                      "use-vertex-colors": checked,
                      useVertexColors: checked,
                    })
                  }
                />
              </PropertyRow>

              {useVertexColors && (
                <PropertyRow label="顶点颜色" disabled={disabled}>
                  <div className="flex min-w-0 flex-1 items-center gap-1.5">
                    <input
                      type="color"
                      value={vertexColor}
                      disabled={disabled}
                      aria-label="顶点颜色选择器"
                      className="size-6 shrink-0 cursor-pointer rounded-[2px] border border-border bg-transparent p-0"
                      onChange={(e) =>
                        patchNodeProps({
                          "vertex-color": e.target.value,
                          vertexColor: e.target.value,
                        })
                      }
                    />
                    <Input
                      value={vertexColor}
                      disabled={disabled}
                      aria-label="顶点颜色十六进制"
                      className="h-6 min-w-0 flex-1 rounded-[2px] px-1.5 font-mono text-xs"
                      onChange={(e) =>
                        patchNodeProps({
                          "vertex-color": e.target.value,
                          vertexColor: e.target.value,
                        })
                      }
                    />
                  </div>
                </PropertyRow>
              )}

              <PropertyRow
                label="alphaIndex"
                htmlFor={`map3d-alpha-index-${node.id}`}
                disabled={disabled}
              >
                <ValidatedNumberInput
                  id={`map3d-alpha-index-${node.id}`}
                  ariaLabel="alphaIndex"
                  value={alphaIndex}
                  min={0}
                  max={100000}
                  step={1}
                  disabled={disabled}
                  onCommit={(v) => patchNodeProps({ alphaIndex: Math.max(0, Math.trunc(v)) })}
                />
              </PropertyRow>

              <PropertyRow label="设置反射厚度" disabled={disabled}>
                <Switch
                  size="sm"
                  checked={reflectionThicknessEnabled}
                  disabled={disabled}
                  aria-label="设置反射厚度"
                  onCheckedChange={(checked) =>
                    patchNodeProps({
                      "custom-SSR-depth": checked,
                      "enable-reflection-thickness": checked,
                    })
                  }
                />
              </PropertyRow>

              {reflectionThicknessEnabled && (
                <PropertyRow
                  label="反射厚度值"
                  htmlFor={`map3d-refl-thick-${node.id}`}
                  disabled={disabled}
                >
                  <ValidatedNumberInput
                    id={`map3d-refl-thick-${node.id}`}
                    ariaLabel="反射厚度值"
                    value={reflectionThickness}
                    min={0}
                    max={1000}
                    step={0.1}
                    disabled={disabled}
                    onCommit={(v) =>
                      patchNodeProps({
                        "SSR-depth": v,
                        "reflection-thickness": v,
                        reflectionThickness: v,
                      })
                    }
                  />
                </PropertyRow>
              )}

              <PropertyRow label="VR地面" disabled={disabled}>
                <Switch
                  size="sm"
                  checked={vrGround}
                  disabled={disabled}
                  aria-label="VR地面"
                  onCheckedChange={(checked) =>
                    patchNodeProps({
                      "is-floor": checked,
                      "vr-ground": checked,
                      vrGround: checked,
                    })
                  }
                />
              </PropertyRow>

              <PropertyRow label="热扭曲" disabled={disabled}>
                <Switch
                  size="sm"
                  checked={heatDistortion}
                  disabled={disabled}
                  aria-label="热扭曲"
                  onCheckedChange={(checked) =>
                    patchNodeProps({
                      "heat-distortion": checked,
                      heatDistortion: checked,
                    })
                  }
                />
              </PropertyRow>
            </>
          )}
        </FieldGroup>
      </InspectorSection>

      {/* 2. 模型设置 (Root `场景模型` only) */}
      {isRoot && (
        <InspectorSection
          title="模型设置"
          open={modelOpen}
          onOpenChange={setModelOpen}
          onReset={() =>
            patchNodeProps({
              "show-children": true,
              showSubElements: true,
              "warmup-enabled": false,
            })
          }
        >
          <FieldGroup className="gap-2 px-2.5 py-2">
            <PropertyRow label="模型文件" disabled={disabled}>
              <div className="flex min-w-0 flex-1 items-center gap-1">
                <Input
                  value={modelFileLabel}
                  readOnly
                  aria-label="模型文件路径"
                  title={modelFileLabel}
                  className="h-6 min-w-0 flex-1 rounded-[2px] px-1.5 font-mono text-[11px]"
                />
                {onImportMap3dGeoJson && (
                  <Button
                    type="button"
                    variant="outline"
                    size="xs"
                    disabled={disabled}
                    title="导入或替换 GeoJSON"
                    className="h-6 shrink-0 rounded-[2px] px-1.5 text-[11px]"
                    onClick={() => onImportMap3dGeoJson(node.id)}
                  >
                    <Upload data-icon="inline-start" aria-hidden="true" />
                    替换
                  </Button>
                )}
              </div>
            </PropertyRow>

            <PropertyRow label="显示子元素" disabled={disabled}>
              <Switch
                size="sm"
                checked={showChildren}
                disabled={disabled}
                aria-label="显示子元素"
                onCheckedChange={(checked) =>
                  patchNodeProps({
                    "show-children": checked,
                    showSubElements: checked,
                  })
                }
              />
            </PropertyRow>

            <PropertyRow label="启用预热" disabled={disabled}>
              <Switch
                size="sm"
                checked={warmupEnabled}
                disabled={disabled}
                aria-label="启用预热"
                onCheckedChange={(checked) => patchNodeProps({ "warmup-enabled": checked })}
              />
            </PropertyRow>
          </FieldGroup>
        </InspectorSection>
      )}

      {isRoot && (
        <InspectorSection
          title="区域标注（常驻名称 / 数值）"
          open={regionLabelsOpen}
          onOpenChange={setRegionLabelsOpen}
          onReset={() =>
            patchNodeProps({
              showRegionLabels: false,
              "show-region-labels": false,
              showRegionLabelValue: true,
              regionLabelDeclutter: true,
              regionLabelFontSize: 12,
              regionLabelOffsetY: 0.18,
              regionLabelColor: "#f8fafc",
              regionLabelMetricColor: "#38bdf8",
              regionLabelMaxDistance: 0,
              showRegionLegend: false,
              "show-region-legend": false,
            })
          }
        >
          <FieldGroup className="gap-2 px-2.5 py-2">
            <PropertyRow label="显示区域名称标注" disabled={disabled}>
              <Switch
                size="sm"
                checked={Boolean(props.showRegionLabels ?? props["show-region-labels"])}
                disabled={disabled}
                aria-label="显示区域名称标注"
                onCheckedChange={(checked) =>
                  patchNodeProps({
                    showRegionLabels: checked,
                    "show-region-labels": checked,
                  })
                }
              />
            </PropertyRow>

            {Boolean(props.showRegionLabels ?? props["show-region-labels"]) && (
              <>
                <PropertyRow label="附带显示数据指标" disabled={disabled}>
                  <Switch
                    size="sm"
                    checked={props.showRegionLabelValue !== false}
                    disabled={disabled}
                    aria-label="附带显示数据指标"
                    onCheckedChange={(checked) =>
                      patchNodeProps({ showRegionLabelValue: checked })
                    }
                  />
                </PropertyRow>
                <PropertyRow label="重叠自动避让" disabled={disabled}>
                  <Switch
                    size="sm"
                    checked={props.regionLabelDeclutter !== false}
                    disabled={disabled}
                    aria-label="重叠自动避让"
                    onCheckedChange={(checked) =>
                      patchNodeProps({ regionLabelDeclutter: checked })
                    }
                  />
                </PropertyRow>
                <PropertyRow label="字号 (px)" disabled={disabled}>
                  <Map3dDraftNumberInput
                    min={9}
                    max={26}
                    step={1}
                    integer
                    disabled={disabled}
                    ariaLabel="区域标注字号"
                    value={asNum(props.regionLabelFontSize, 12)}
                    fallback={12}
                    onCommit={(next) => patchNodeProps({ regionLabelFontSize: next })}
                  />
                </PropertyRow>
                <PropertyRow label="高度偏移" disabled={disabled}>
                  <Map3dDraftNumberInput
                    min={-2}
                    max={10}
                    step="any"
                    disabled={disabled}
                    ariaLabel="区域标注高度偏移"
                    value={asNum(props.regionLabelOffsetY, 0.18)}
                    fallback={0}
                    onCommit={(next) => patchNodeProps({ regionLabelOffsetY: next })}
                  />
                </PropertyRow>
                <div className="grid grid-cols-2 gap-1.5">
                  <label className="flex items-center gap-1.5 rounded-[2px] border border-border bg-card px-1.5 py-1 text-[11px]">
                    <input
                      type="color"
                      disabled={disabled}
                      aria-label="区域标注文字颜色"
                      value={
                        typeof props.regionLabelColor === "string" &&
                        props.regionLabelColor.startsWith("#")
                          ? props.regionLabelColor
                          : "#f8fafc"
                      }
                      className="size-4 cursor-pointer border-0 bg-transparent p-0"
                      onChange={(e) => patchNodeProps({ regionLabelColor: e.target.value })}
                    />
                    <span className="truncate text-muted-foreground">名称色</span>
                  </label>
                  <label className="flex items-center gap-1.5 rounded-[2px] border border-border bg-card px-1.5 py-1 text-[11px]">
                    <input
                      type="color"
                      disabled={disabled}
                      aria-label="区域标注指标颜色"
                      value={
                        typeof props.regionLabelMetricColor === "string" &&
                        props.regionLabelMetricColor.startsWith("#")
                          ? props.regionLabelMetricColor
                          : "#38bdf8"
                      }
                      className="size-4 cursor-pointer border-0 bg-transparent p-0"
                      onChange={(e) => patchNodeProps({ regionLabelMetricColor: e.target.value })}
                    />
                    <span className="truncate text-muted-foreground">指标色</span>
                  </label>
                </div>
                <PropertyRow label="最大可见视距" disabled={disabled}>
                  <Map3dDraftNumberInput
                    min={0}
                    max={500}
                    step="any"
                    disabled={disabled}
                    ariaLabel="区域标注最大可见视距"
                    placeholder="0 = 不限"
                    value={asNum(props.regionLabelMaxDistance, 0)}
                    fallback={0}
                    onCommit={(next) => patchNodeProps({ regionLabelMaxDistance: next })}
                  />
                </PropertyRow>
              </>
            )}
            <PropertyRow label="显示图例色带 HUD" disabled={disabled}>
              <Switch
                size="sm"
                checked={
                  props.showRegionLegend !== undefined
                    ? Boolean(props.showRegionLegend)
                    : Boolean(props.controlValueChoroplethEnabled)
                }
                disabled={disabled}
                aria-label="显示图例色带 HUD"
                onCheckedChange={(checked) =>
                  patchNodeProps({
                    showRegionLegend: checked,
                    "show-region-legend": checked,
                  })
                }
              />
            </PropertyRow>
          </FieldGroup>
        </InspectorSection>
      )}

      {isRoot && (
        <InspectorSection
          title="区域联动可视化（3D柱图 / 飞线 / 涟漪）"
          open={regionVizOpen}
          onOpenChange={setRegionVizOpen}
          onReset={() =>
            patchNodeProps({
              regionVizBarsEnabled: false,
              regionVizFlylinesEnabled: false,
              regionVizRipplesEnabled: false,
              regionVizHoloBaseEnabled: false,
              regionVizBorderFlowEnabled: false,
              map3dPoiEnabled: false,
              map3dHeatmapEnabled: false,
            })
          }
        >
          <FieldGroup className="gap-2 px-2.5 py-2">
            <div className="flex items-center justify-between gap-1.5">
              <span className="text-[11px] text-muted-foreground">自动随数据与下钻刷新</span>
              <Button
                type="button"
                variant="outline"
                size="xs"
                disabled={disabled}
                className="h-6 rounded-[2px] px-2 text-[11px]"
                onClick={() =>
                  patchRootAndRegionSubGroups(
                    (prev) => ({
                      ...prev,
                      selectable: true,
                      highlightOnPick: true,
                      props: {
                        ...prev.props,
                        pickable: true,
                        "highlight-on-pick": true,
                        showRegionLabels: true,
                        "show-region-labels": true,
                        showRegionLegend: true,
                        "show-region-legend": true,
                        regionVizBarsEnabled: true,
                        regionVizFlylinesEnabled: true,
                        regionVizRipplesEnabled: true,
                        regionVizHoloBaseEnabled: true,
                        regionVizBorderFlowEnabled: true,
                      },
                    }),
                    (prev) => ({
                      ...prev,
                      selectable: true,
                      highlightOnPick: true,
                      props: {
                        ...prev.props,
                        pickable: true,
                        "highlight-on-pick": true,
                      },
                    }),
                  )
                }
              >
                <Sparkles className="mr-1 size-3 text-primary" aria-hidden="true" />
                一键开启大屏联动
              </Button>
            </div>

            <PropertyRow label="3D 指标柱图" disabled={disabled}>
              <Switch
                size="sm"
                checked={props.regionVizBarsEnabled === true}
                disabled={disabled}
                aria-label="3D 指标柱图"
                onCheckedChange={(checked) => patchNodeProps({ regionVizBarsEnabled: checked })}
              />
            </PropertyRow>
            {props.regionVizBarsEnabled === true && (
              <div className="flex flex-col gap-1.5 rounded-[2px] border border-border/60 bg-card/30 p-1.5">
                <PropertyRow label="最大柱高" disabled={disabled}>
                  <Map3dDraftNumberInput
                    min={0.3}
                    max={10}
                    step="any"
                    disabled={disabled}
                    ariaLabel="3D柱图最大高度"
                    value={asNum(props.regionVizBarMaxHeight, 2.2)}
                    fallback={2.2}
                    onCommit={(next) => patchNodeProps({ regionVizBarMaxHeight: next })}
                  />
                </PropertyRow>
                <PropertyRow label="柱体半径" disabled={disabled}>
                  <Map3dDraftNumberInput
                    min={0.04}
                    max={1}
                    step="any"
                    disabled={disabled}
                    ariaLabel="3D柱图半径"
                    value={asNum(props.regionVizBarRadius, 0.16)}
                    fallback={0.16}
                    onCommit={(next) => patchNodeProps({ regionVizBarRadius: next })}
                  />
                </PropertyRow>
              </div>
            )}

            <PropertyRow label="跨区动态飞线" disabled={disabled}>
              <Switch
                size="sm"
                checked={props.regionVizFlylinesEnabled === true}
                disabled={disabled}
                aria-label="跨区动态飞线"
                onCheckedChange={(checked) => patchNodeProps({ regionVizFlylinesEnabled: checked })}
              />
            </PropertyRow>
            {props.regionVizFlylinesEnabled === true && (
              <div className="flex flex-col gap-1.5 rounded-[2px] border border-border/60 bg-card/30 p-1.5">
                <PropertyRow label="枢纽起点" disabled={disabled}>
                  <Input
                    value={typeof props.regionVizFlylineHub === "string" ? props.regionVizFlylineHub : ""}
                    placeholder="自动选最高指标区"
                    disabled={disabled}
                    aria-label="飞线枢纽起点区域"
                    className="h-6 min-w-0 flex-1 rounded-[2px] px-1.5 text-xs"
                    onChange={(e) => patchNodeProps({ regionVizFlylineHub: e.target.value })}
                  />
                </PropertyRow>
                <label className="flex items-center justify-between gap-2 text-[11px] text-muted-foreground">
                  <span>飞线主色</span>
                  <input
                    type="color"
                    disabled={disabled}
                    aria-label="区域飞线颜色"
                    value={
                      typeof props.regionVizFlylineColor === "string" &&
                      props.regionVizFlylineColor.startsWith("#")
                        ? props.regionVizFlylineColor
                        : "#38bdf8"
                    }
                    className="size-5 cursor-pointer rounded-[2px] border border-border bg-transparent p-0"
                    onChange={(e) => patchNodeProps({ regionVizFlylineColor: e.target.value })}
                  />
                </label>
              </div>
            )}

            <PropertyRow label="重点区域扩散涟漪" disabled={disabled}>
              <Switch
                size="sm"
                checked={props.regionVizRipplesEnabled === true}
                disabled={disabled}
                aria-label="重点区域扩散涟漪"
                onCheckedChange={(checked) => patchNodeProps({ regionVizRipplesEnabled: checked })}
              />
            </PropertyRow>
            {props.regionVizRipplesEnabled === true && (
              <div className="flex flex-col gap-1.5 rounded-[2px] border border-border/60 bg-card/30 p-1.5">
                <PropertyRow label="重点 Top N" disabled={disabled}>
                  <Map3dDraftNumberInput
                    min={1}
                    max={10}
                    step={1}
                    integer
                    disabled={disabled}
                    ariaLabel="重点涟漪区域数量"
                    value={asNum(props.regionVizRippleTopN, 3)}
                    fallback={3}
                    onCommit={(next) => patchNodeProps({ regionVizRippleTopN: next })}
                  />
                </PropertyRow>
                <PropertyRow label="涟漪发光色" disabled={disabled}>
                  <div className="flex h-6 min-w-0 flex-1 items-center gap-1.5 rounded-[2px] border border-border bg-card px-1.5">
                    <input
                      type="color"
                      disabled={disabled}
                      aria-label="扩散涟漪颜色"
                      value={
                        typeof props.regionVizRippleColor === "string" &&
                        props.regionVizRippleColor.startsWith("#")
                          ? props.regionVizRippleColor
                          : "#fbbf24"
                      }
                      className="size-4 shrink-0 cursor-pointer border-0 bg-transparent p-0"
                      onChange={(e) => patchNodeProps({ regionVizRippleColor: e.target.value })}
                    />
                    <span className="truncate font-mono text-[10px]">
                      {typeof props.regionVizRippleColor === "string" &&
                      props.regionVizRippleColor.startsWith("#")
                        ? props.regionVizRippleColor
                        : "#fbbf24"}
                    </span>
                  </div>
                </PropertyRow>
              </div>
            )}

            <PropertyRow label="全息坐标底座" disabled={disabled}>
              <Switch
                size="sm"
                checked={props.regionVizHoloBaseEnabled === true}
                disabled={disabled}
                aria-label="全息坐标底座"
                onCheckedChange={(checked) => patchNodeProps({ regionVizHoloBaseEnabled: checked })}
              />
            </PropertyRow>
            {props.regionVizHoloBaseEnabled === true && (
              <div className="flex flex-col gap-1.5 rounded-[2px] border border-border/60 bg-card/30 p-1.5">
                <PropertyRow label="旋转速度" disabled={disabled}>
                  <Map3dDraftNumberInput
                    min={0}
                    max={2}
                    step="any"
                    disabled={disabled}
                    ariaLabel="全息底座旋转速度"
                    value={asNum(props.regionVizHoloBaseSpeed, 0.22)}
                    fallback={0}
                    onCommit={(next) => patchNodeProps({ regionVizHoloBaseSpeed: next })}
                  />
                </PropertyRow>
                <PropertyRow label="底座光色" disabled={disabled}>
                  <div className="flex h-6 min-w-0 flex-1 items-center gap-1.5 rounded-[2px] border border-border bg-card px-1.5">
                    <input
                      type="color"
                      disabled={disabled}
                      aria-label="全息底座颜色"
                      value={
                        typeof props.regionVizHoloBaseColor === "string" &&
                        props.regionVizHoloBaseColor.startsWith("#")
                          ? props.regionVizHoloBaseColor
                          : "#38bdf8"
                      }
                      className="size-4 shrink-0 cursor-pointer border-0 bg-transparent p-0"
                      onChange={(e) => patchNodeProps({ regionVizHoloBaseColor: e.target.value })}
                    />
                    <span className="truncate font-mono text-[10px]">
                      {typeof props.regionVizHoloBaseColor === "string" &&
                      props.regionVizHoloBaseColor.startsWith("#")
                        ? props.regionVizHoloBaseColor
                        : "#38bdf8"}
                    </span>
                  </div>
                </PropertyRow>
              </div>
            )}

            <PropertyRow label="行政边界流光" disabled={disabled}>
              <Switch
                size="sm"
                checked={props.regionVizBorderFlowEnabled === true}
                disabled={disabled}
                aria-label="行政边界流光"
                onCheckedChange={(checked) =>
                  patchNodeProps({ regionVizBorderFlowEnabled: checked })
                }
              />
            </PropertyRow>
            {props.regionVizBorderFlowEnabled === true && (
              <div className="flex flex-col gap-1.5 rounded-[2px] border border-border/60 bg-card/30 p-1.5">
                <PropertyRow label="流光速率" disabled={disabled}>
                  <Map3dDraftNumberInput
                    min={0.1}
                    max={5}
                    step="any"
                    disabled={disabled}
                    ariaLabel="边界流光速率"
                    value={asNum(props.regionVizBorderFlowSpeed, 1.1)}
                    fallback={1.1}
                    onCommit={(next) => patchNodeProps({ regionVizBorderFlowSpeed: next })}
                  />
                </PropertyRow>
              </div>
            )}

            <PropertyRow label="经纬度点位直投 (POI)" disabled={disabled}>
              <Switch
                size="sm"
                checked={props.map3dPoiEnabled === true}
                disabled={disabled}
                aria-label="经纬度点位直投"
                onCheckedChange={(checked) => patchNodeProps({ map3dPoiEnabled: checked })}
              />
            </PropertyRow>
            {props.map3dPoiEnabled === true && (
              <div className="flex flex-col gap-1.5 rounded-[2px] border border-border/60 bg-card/30 p-1.5">
                <div className="flex items-center justify-between gap-1.5">
                  <span className="text-[11px] text-muted-foreground">单 Draw Call 批量投射</span>
                  <Button
                    type="button"
                    variant="outline"
                    size="xs"
                    disabled={disabled}
                    className="h-6 rounded-[2px] px-2 text-[11px]"
                    onClick={() =>
                      patchNodeProps({
                        map3dPoiJson: JSON.stringify(
                          buildSampleMap3dPoiRows(node, scene.nodes),
                          null,
                          2,
                        ),
                      })
                    }
                  >
                    填充示例点位
                  </Button>
                </div>
                <PropertyRow label="点位缩放" disabled={disabled}>
                  <Map3dDraftNumberInput
                    min={0.3}
                    max={3}
                    step="any"
                    disabled={disabled}
                    ariaLabel="经纬度点位缩放"
                    value={asNum(props.map3dPoiScale, 1.0)}
                    fallback={1.0}
                    onCommit={(next) => patchNodeProps({ map3dPoiScale: next })}
                  />
                </PropertyRow>
                <PropertyRow label="显示点位标牌" disabled={disabled}>
                  <Switch
                    size="sm"
                    checked={props.map3dPoiShowLabels !== false}
                    disabled={disabled}
                    aria-label="显示点位标牌"
                    onCheckedChange={(checked) => patchNodeProps({ map3dPoiShowLabels: checked })}
                  />
                </PropertyRow>
                <textarea
                  rows={3}
                  disabled={disabled}
                  aria-label="经纬度点位 JSON 数据"
                  placeholder='[{"name":"监测站","lon":87.6,"lat":43.8,"value":92,"status":"alarm"}]'
                  value={typeof props.map3dPoiJson === "string" ? props.map3dPoiJson : ""}
                  className="w-full rounded-[2px] border border-border bg-background p-1.5 font-mono text-[10px] leading-snug text-foreground"
                  onChange={(e) => patchNodeProps({ map3dPoiJson: e.target.value })}
                />
              </div>
            )}

            <PropertyRow label="3D 表面热力图 (DEM贴合)" disabled={disabled}>
              <Switch
                size="sm"
                checked={props.map3dHeatmapEnabled === true}
                disabled={disabled}
                aria-label="3D 表面热力图"
                onCheckedChange={(checked) => patchNodeProps({ map3dHeatmapEnabled: checked })}
              />
            </PropertyRow>
            {props.map3dHeatmapEnabled === true && (
              <div className="flex flex-col gap-1.5 rounded-[2px] border border-border/60 bg-card/30 p-1.5">
                <PropertyRow label="热力扩散半径" disabled={disabled}>
                  <Map3dDraftNumberInput
                    min={0.4}
                    max={6}
                    step="any"
                    disabled={disabled}
                    ariaLabel="表面热力扩散半径"
                    value={asNum(props.map3dHeatmapRadius, 1.8)}
                    fallback={1.8}
                    onCommit={(next) => patchNodeProps({ map3dHeatmapRadius: next })}
                  />
                </PropertyRow>
                <PropertyRow label="热力不透明度" disabled={disabled}>
                  <Map3dDraftNumberInput
                    min={0.15}
                    max={1}
                    step="any"
                    disabled={disabled}
                    ariaLabel="表面热力不透明度"
                    value={asNum(props.map3dHeatmapOpacity, 0.82)}
                    fallback={0.82}
                    onCommit={(next) => patchNodeProps({ map3dHeatmapOpacity: next })}
                  />
                </PropertyRow>
              </div>
            )}
          </FieldGroup>
        </InspectorSection>
      )}

      {isRoot && (
        <InspectorSection
          title="大屏轮播巡检与跨图表联动"
          open={regionTourOpen}
          onOpenChange={setRegionTourOpen}
          onReset={() =>
            patchNodeProps({
              timelineEnabled: false,
              timelineField: "year",
              timelineAutoPlay: true,
              timelineLoop: true,
              timelineIntervalSec: 2.2,
              regionTourEnabled: false,
              regionTourIntervalSec: 4,
              regionTourFocusCamera: false,
              map3dLinkageBroadcastEnabled: false,
              map3dLinkageParamName: "",
              map3dReverseLinkageEnabled: false,
              map3dReverseLinkageFocus: false,
            })
          }
        >
          <FieldGroup className="gap-2 px-2.5 py-2">
            {onGenerateMap3dShowcase && (
              <div className="flex items-center justify-between gap-2 rounded-[2px] border border-sky-500/35 bg-sky-500/10 px-2 py-1.5">
                <span className="text-[11px] text-sky-200/95">
                  一键装配前景 2D 联动图表 + 5年演进大屏
                </span>
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  disabled={disabled}
                  onClick={() => onGenerateMap3dShowcase(node)}
                  className="h-6 shrink-0 rounded-[2px] border-sky-400/50 bg-sky-500/20 px-2 text-[11px] font-medium text-sky-100 hover:bg-sky-500/35"
                >
                  生成联动态势大屏
                </Button>
              </div>
            )}

            <PropertyRow label="时间轴动态演进" disabled={disabled}>
              <div className="flex flex-1 items-center justify-between gap-1.5">
                <Switch
                  size="sm"
                  checked={props.timelineEnabled === true}
                  disabled={disabled}
                  aria-label="时间轴动态演进"
                  onCheckedChange={(checked) => patchNodeProps({ timelineEnabled: checked })}
                />
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  disabled={disabled}
                  onClick={() => {
                    const timelineRows = buildSampleMap3dTimelineRows(node, allNodes)
                    patchRootAndRegionSubGroups(
                      (prev) => ({
                        ...prev,
                        selectable: true,
                        highlightOnPick: true,
                        props: {
                          ...prev.props,
                          timelineEnabled: true,
                          timelineField: "year",
                          timelineAutoPlay: true,
                          timelineLoop: true,
                          timelineIntervalSec: 2.2,
                          dataSourceScope: "own",
                          ownDataJson: JSON.stringify(timelineRows, null, 2),
                          controlValueNameField: "name",
                          controlValueField: "value",
                          controlValueLabel: "综合指数",
                          controlValueChoroplethEnabled: true,
                          controlValueLiftMax: 0.16,
                          controlPopupInjectEnabled: true,
                          regionVizBarsEnabled: true,
                          showRegionLegend: true,
                          regionLabelsVisible: true,
                          regionLabelShowValue: true,
                        },
                      }),
                      (sub) => ({ ...sub, selectable: true, highlightOnPick: true }),
                    )
                  }}
                  className="h-6 rounded-[2px] px-2 text-[11px]"
                >
                  填充5年演进数据
                </Button>
              </div>
            </PropertyRow>
            {props.timelineEnabled === true && (
              <div className="flex flex-col gap-1.5 rounded-[2px] border border-border/60 bg-card/30 p-1.5">
                <PropertyRow label="时间维度字段" disabled={disabled}>
                  <Input
                    value={
                      typeof props.timelineField === "string" && props.timelineField
                        ? props.timelineField
                        : "year"
                    }
                    disabled={disabled}
                    aria-label="时间维度字段"
                    className="h-6 min-w-0 flex-1 rounded-[2px] px-1.5 font-mono text-xs"
                    onChange={(e) => patchNodeProps({ timelineField: e.target.value })}
                  />
                </PropertyRow>
                <PropertyRow label="演进步长 (秒)" disabled={disabled}>
                  <Map3dDraftNumberInput
                    min={1}
                    max={20}
                    step="any"
                    disabled={disabled}
                    ariaLabel="时间轴演进间隔秒数"
                    value={asNum(props.timelineIntervalSec, 2.2)}
                    fallback={2.2}
                    onCommit={(next) => patchNodeProps({ timelineIntervalSec: next })}
                  />
                </PropertyRow>
                <PropertyRow label="自动循环播放" disabled={disabled}>
                  <Switch
                    size="sm"
                    checked={props.timelineAutoPlay !== false}
                    disabled={disabled}
                    aria-label="时间轴自动循环播放"
                    onCheckedChange={(checked) =>
                      patchNodeProps({ timelineAutoPlay: checked, timelineLoop: checked })
                    }
                  />
                </PropertyRow>
              </div>
            )}

            <PropertyRow label="无人值守自动轮播" disabled={disabled}>
              <Switch
                size="sm"
                checked={props.regionTourEnabled === true}
                disabled={disabled}
                aria-label="无人值守自动轮播"
                onCheckedChange={(checked) => patchNodeProps({ regionTourEnabled: checked })}
              />
            </PropertyRow>
            {props.regionTourEnabled === true && (
              <div className="flex flex-col gap-1.5 rounded-[2px] border border-border/60 bg-card/30 p-1.5">
                <PropertyRow label="轮播间隔 (秒)" disabled={disabled}>
                  <Map3dDraftNumberInput
                    min={1.5}
                    max={30}
                    step="any"
                    disabled={disabled}
                    ariaLabel="轮播间隔秒数"
                    value={asNum(props.regionTourIntervalSec, 4)}
                    fallback={4}
                    onCommit={(next) => patchNodeProps({ regionTourIntervalSec: next })}
                  />
                </PropertyRow>
                <PropertyRow label="闲置恢复 (秒)" disabled={disabled}>
                  <Map3dDraftNumberInput
                    min={3}
                    max={60}
                    step={1}
                    integer
                    disabled={disabled}
                    ariaLabel="交互后闲置恢复秒数"
                    value={asNum(props.regionTourIdleResumeSec, 8)}
                    fallback={8}
                    onCommit={(next) => patchNodeProps({ regionTourIdleResumeSec: next })}
                  />
                </PropertyRow>
                <PropertyRow label="轮播镜头跟拍" disabled={disabled}>
                  <Switch
                    size="sm"
                    checked={props.regionTourFocusCamera === true}
                    disabled={disabled}
                    aria-label="轮播镜头跟拍"
                    onCheckedChange={(checked) => patchNodeProps({ regionTourFocusCamera: checked })}
                  />
                </PropertyRow>
              </div>
            )}

            <PropertyRow label="向 2D 图表广播选中" disabled={disabled}>
              <Switch
                size="sm"
                checked={props.map3dLinkageBroadcastEnabled !== false}
                disabled={disabled}
                aria-label="向 2D 图表广播选中"
                onCheckedChange={(checked) =>
                  patchNodeProps({ map3dLinkageBroadcastEnabled: checked })
                }
              />
            </PropertyRow>
            {props.map3dLinkageBroadcastEnabled !== false && (
              <PropertyRow label="传递区域参数名" disabled={disabled}>
                <Input
                  value={
                    typeof props.map3dLinkageParamName === "string"
                      ? props.map3dLinkageParamName
                      : "map3dRegion"
                  }
                  disabled={disabled}
                  aria-label="广播区域参数名"
                  className="h-6 min-w-0 flex-1 rounded-[2px] px-1.5 font-mono text-xs"
                  onChange={(e) => patchNodeProps({ map3dLinkageParamName: e.target.value })}
                />
              </PropertyRow>
            )}

            <PropertyRow label="响应 2D 图表高亮" disabled={disabled}>
              <Switch
                size="sm"
                checked={props.map3dReverseLinkageEnabled !== false}
                disabled={disabled}
                aria-label="响应 2D 图表高亮"
                onCheckedChange={(checked) =>
                  patchNodeProps({ map3dReverseLinkageEnabled: checked })
                }
              />
            </PropertyRow>
            {props.map3dReverseLinkageEnabled !== false && (
              <PropertyRow label="反向联动聚焦镜头" disabled={disabled}>
                <Switch
                  size="sm"
                  checked={props.map3dReverseLinkageFocus === true}
                  disabled={disabled}
                  aria-label="反向联动聚焦镜头"
                  onCheckedChange={(checked) =>
                    patchNodeProps({ map3dReverseLinkageFocus: checked })
                  }
                />
              </PropertyRow>
            )}
          </FieldGroup>
        </InspectorSection>
      )}

      {/* 3. 变换 (Non-collapsible, matching ShanHaiBi `变换`) */}
      <div className="flex flex-col border-b border-border bg-card/30">
        <div className="flex h-7 items-center justify-between border-b border-border/60 bg-card px-2.5">
          <span className="text-xs font-medium text-foreground">变换</span>
          <div className="flex items-center gap-0.5">
            <Button
              type="button"
              variant="ghost"
              size="icon-xs"
              disabled={disabled}
              aria-label="重置变换"
              title="重置位置、旋转与缩放"
              onClick={resetNodeTransform}
            >
              <RotateCcw className="size-3 text-muted-foreground" aria-hidden="true" />
            </Button>
            <Button
              type="button"
              variant="ghost"
              size="icon-xs"
              disabled={disabled}
              aria-label={scaleLocked ? "已锁定比例" : "锁定比例"}
              title={scaleLocked ? "已锁定缩放比例" : "点击锁定缩放比例"}
              onClick={() => patchNodeProps({ scaleLocked: !scaleLocked })}
            >
              {scaleLocked ? (
                <Lock className="size-3 text-primary" aria-hidden="true" />
              ) : (
                <Unlock className="size-3 text-muted-foreground" aria-hidden="true" />
              )}
            </Button>
          </div>
        </div>
        <div className="flex flex-col gap-2 px-2.5 py-2">
          <PropertyRow label="位置" disabled={disabled}>
            <div className="grid min-w-0 flex-1 grid-cols-3 gap-1">
              {(["X", "Y", "Z"] as const).map((axisLabel, idx) => (
                <ValidatedNumberInput
                  key={`pos-${axisLabel}`}
                  id={`map3d-pos-${axisLabel}-${node.id}`}
                  ariaLabel={`位置 ${axisLabel}`}
                  value={pos[idx as 0 | 1 | 2]}
                  min={-MAX_COORDINATE}
                  max={MAX_COORDINATE}
                  step={0.5}
                  disabled={disabled}
                  onCommit={(v) => {
                    const next: TwinVector3 = [...pos]
                    next[idx as 0 | 1 | 2] = v
                    commitPosition(next)
                  }}
                />
              ))}
            </div>
          </PropertyRow>

          <PropertyRow label="旋转" disabled={disabled}>
            <div className="grid min-w-0 flex-1 grid-cols-3 gap-1">
              {(["X", "Y", "Z"] as const).map((axisLabel, idx) => (
                <ValidatedNumberInput
                  key={`rot-${axisLabel}`}
                  id={`map3d-rot-${axisLabel}-${node.id}`}
                  ariaLabel={`旋转 ${axisLabel}`}
                  value={rot[idx as 0 | 1 | 2]}
                  min={-3600}
                  max={3600}
                  step={1}
                  disabled={disabled}
                  onCommit={(v) => {
                    const next: TwinVector3 = [...rot]
                    next[idx as 0 | 1 | 2] = v
                    commitRotation(next)
                  }}
                />
              ))}
            </div>
          </PropertyRow>

          <PropertyRow label="缩放" disabled={disabled}>
            <div className="grid min-w-0 flex-1 grid-cols-3 gap-1">
              {(["X", "Y", "Z"] as const).map((axisLabel, idx) => (
                <ValidatedNumberInput
                  key={`scl-${axisLabel}`}
                  id={`map3d-scl-${axisLabel}-${node.id}`}
                  ariaLabel={`缩放 ${axisLabel}`}
                  value={scl[idx as 0 | 1 | 2]}
                  min={-MAX_COORDINATE}
                  max={MAX_COORDINATE}
                  step={0.1}
                  disabled={disabled}
                  onCommit={(v) => commitScaleAxis(idx as 0 | 1 | 2, v)}
                />
              ))}
            </div>
          </PropertyRow>
        </div>
      </div>

      {/* 4. 面板 */}
      <InspectorSection
        title="面板"
        open={panelOpen}
        onOpenChange={setPanelOpen}
        dimmed={!panelEnabled}
        switchControl={{
          checked: panelEnabled,
          disabled,
          ariaLabel: "启用面板",
          onCheckedChange: (checked) => {
            commitPopupPatch({ panelEnabled: checked })
            if (checked) setPanelOpen(true)
          },
        }}
        onReset={() =>
          commitPopupPatch({
            panelEnabled: false,
            popupTargetId: "__none__",
            panelDisplayWay: "follow3d",
            "panel-face-mode": "face",
            panelOrientation: "face",
            panelShowMode: "always",
            panelSyncClickHover: false,
            "panel-detail-view": false,
            panelDetailView: false,
            "panel-select-state": "",
            "panel-hover-state": "",
          })
        }
      >
        <FieldGroup className="gap-2 px-2.5 py-2">
          <PropertyRow label="选择弹窗" disabled={disabled || !panelEnabled}>
            <Select
              value={popupTargetId}
              disabled={disabled || !panelEnabled}
              onValueChange={(val) => commitPopupPatch({ popupTargetId: val })}
            >
              <SelectTrigger
                size="sm"
                aria-label="选择弹窗"
                className="h-6 min-w-0 flex-1 rounded-[2px] px-1.5 text-xs data-[size=sm]:h-6"
              >
                <SelectValue placeholder="请选择弹窗" />
              </SelectTrigger>
              <SelectContent>
                <SelectGroup>
                  <SelectItem value="__none__" className="text-xs">
                    无弹窗
                  </SelectItem>
                  {boards.map((b) => (
                    <SelectItem key={b.id} value={b.id} className="text-xs">
                      {b.name}
                    </SelectItem>
                  ))}
                </SelectGroup>
              </SelectContent>
            </Select>
          </PropertyRow>

          <PropertyRow label="查看面板详情" disabled={disabled || !panelEnabled}>
            <Switch
              size="sm"
              checked={panelDetailView}
              disabled={disabled || !panelEnabled}
              aria-label="查看面板详情"
              onCheckedChange={(checked) =>
                patchNodeProps({ "panel-detail-view": checked, panelDetailView: checked })
              }
            />
          </PropertyRow>

          {!panelDetailView && (
            <>
              <PropertyRow label="显示方式" disabled={disabled || !panelEnabled}>
                <ToggleGroup
                  type="single"
                  variant="outline"
                  size="sm"
                  value={panelDisplayWay}
                  aria-label="面板显示方式"
                  onValueChange={(val) => {
                    if (val) commitPopupPatch({ panelDisplayWay: val })
                  }}
                  className="min-w-0 flex-1"
                >
                  <ToggleGroupItem
                    value="follow3d"
                    disabled={disabled || !panelEnabled}
                    className="h-6 flex-1 px-1 text-[11px]"
                  >
                    三维跟随
                  </ToggleGroupItem>
                  <ToggleGroupItem
                    value="follow2d"
                    disabled={disabled || !panelEnabled}
                    className="h-6 flex-1 px-1 text-[11px]"
                  >
                    二维跟随
                  </ToggleGroupItem>
                  <ToggleGroupItem
                    value="fixed2d"
                    disabled={disabled || !panelEnabled}
                    className="h-6 flex-1 px-1 text-[11px]"
                  >
                    二维固定
                  </ToggleGroupItem>
                </ToggleGroup>
              </PropertyRow>

              {panelDisplayWay === "follow3d" ? (
                <>
                  <PropertyRow label="三维尺寸" disabled={disabled || !panelEnabled}>
                    <div className="grid min-w-0 flex-1 grid-cols-2 gap-1">
                      <ValidatedNumberInput
                        id={`map3d-p3dw-${node.id}`}
                        ariaLabel="三维尺寸宽"
                        value={panelSize3d[0]}
                        min={0.1}
                        max={10000}
                        step={0.5}
                        disabled={disabled || !panelEnabled}
                        onCommit={(w) => commitPopupPatch({ panelSize3d: [w, panelSize3d[1]] })}
                      />
                      <ValidatedNumberInput
                        id={`map3d-p3dh-${node.id}`}
                        ariaLabel="三维尺寸高"
                        value={panelSize3d[1]}
                        min={0.1}
                        max={10000}
                        step={0.5}
                        disabled={disabled || !panelEnabled}
                        onCommit={(h) => commitPopupPatch({ panelSize3d: [panelSize3d[0], h] })}
                      />
                    </div>
                  </PropertyRow>
                  <PropertyRow label="三维偏移" disabled={disabled || !panelEnabled}>
                    <div className="grid min-w-0 flex-1 grid-cols-3 gap-1">
                      {([0, 1, 2] as const).map((idx) => (
                        <ValidatedNumberInput
                          key={`p3d-${idx}`}
                          id={`map3d-p3doff-${idx}-${node.id}`}
                          ariaLabel={`三维偏移 ${idx}`}
                          value={panelOffset3d[idx]}
                          min={-10000}
                          max={10000}
                          step={0.5}
                          disabled={disabled || !panelEnabled}
                          onCommit={(v) => {
                            const next: TwinVector3 = [...panelOffset3d]
                            next[idx] = v
                            commitPopupPatch({ panelOffset3d: next })
                          }}
                        />
                      ))}
                    </div>
                  </PropertyRow>
                  <PropertyRow label="弹窗朝向" disabled={disabled || !panelEnabled}>
                    <Select
                      value={panelFaceMode}
                      disabled={disabled || !panelEnabled}
                      onValueChange={(val) =>
                        commitPopupPatch({
                          "panel-face-mode": val,
                          panelOrientation: val,
                        })
                      }
                    >
                      <SelectTrigger
                        size="sm"
                        aria-label="弹窗朝向"
                        className="h-6 min-w-0 flex-1 rounded-[2px] px-1.5 text-xs data-[size=sm]:h-6"
                      >
                        <SelectValue>
                          {panelFaceMode === "face-sky"
                            ? "面朝上"
                            : panelFaceMode === "y"
                              ? "垂直转向摄像机"
                              : panelFaceMode === "all"
                                ? "一直面向摄像机"
                                : "普通"}
                        </SelectValue>
                      </SelectTrigger>
                      <SelectContent>
                        <SelectGroup>
                          <SelectItem value="normal" className="text-xs">
                            普通
                          </SelectItem>
                          <SelectItem value="face-sky" className="text-xs">
                            面朝上
                          </SelectItem>
                          <SelectItem value="y" className="text-xs">
                            垂直转向摄像机
                          </SelectItem>
                          <SelectItem value="all" className="text-xs">
                            一直面向摄像机
                          </SelectItem>
                        </SelectGroup>
                      </SelectContent>
                    </Select>
                  </PropertyRow>

                  {panelFaceMode === "normal" && (
                    <>
                      <PropertyRow label="旋转" disabled={disabled || !panelEnabled}>
                        <div className="grid min-w-0 flex-1 grid-cols-3 gap-1">
                          {([0, 1, 2] as const).map((idx) => (
                            <ValidatedNumberInput
                              key={`prot-${idx}`}
                              id={`map3d-prot-${idx}-${node.id}`}
                              ariaLabel={`面板旋转 ${idx}`}
                              value={panelRotation3d[idx]}
                              min={-3600}
                              max={3600}
                              step={1}
                              disabled={disabled || !panelEnabled}
                              onCommit={(v) => {
                                const next: TwinVector3 = [...panelRotation3d]
                                next[idx] = v
                                patchNodeProps({ "panel-rotation-3D": next, panelRotation3d: next })
                              }}
                            />
                          ))}
                        </div>
                      </PropertyRow>
                      <PropertyRow label="应用父级旋转" disabled={disabled || !panelEnabled}>
                        <Switch
                          size="sm"
                          checked={panelUseAncestorRotation}
                          disabled={disabled || !panelEnabled}
                          aria-label="应用父级旋转"
                          onCheckedChange={(checked) =>
                            patchNodeProps({
                              "panel-use-ancestor-rotation": checked,
                              panelUseAncestorRotation: checked,
                            })
                          }
                        />
                      </PropertyRow>
                    </>
                  )}
                </>
              ) : (
                <>
                  <PropertyRow label="二维尺寸" disabled={disabled || !panelEnabled}>
                    <div className="grid min-w-0 flex-1 grid-cols-2 gap-1">
                      <ValidatedNumberInput
                        id={`map3d-p2dw-${node.id}`}
                        ariaLabel="二维尺寸宽"
                        value={panelSize2d[0]}
                        min={1}
                        max={8192}
                        step={10}
                        disabled={disabled || !panelEnabled}
                        onCommit={(w) => commitPopupPatch({ panelSize2d: [w, panelSize2d[1]] })}
                      />
                      <ValidatedNumberInput
                        id={`map3d-p2dh-${node.id}`}
                        ariaLabel="二维尺寸高"
                        value={panelSize2d[1]}
                        min={1}
                        max={8192}
                        step={10}
                        disabled={disabled || !panelEnabled}
                        onCommit={(h) => commitPopupPatch({ panelSize2d: [panelSize2d[0], h] })}
                      />
                    </div>
                  </PropertyRow>
                  <PropertyRow label="二维偏移" disabled={disabled || !panelEnabled}>
                    <div className="grid min-w-0 flex-1 grid-cols-2 gap-1">
                      <ValidatedNumberInput
                        id={`map3d-p2dx-${node.id}`}
                        ariaLabel="二维偏移 X"
                        value={panelOffset2d[0]}
                        min={-8192}
                        max={8192}
                        step={1}
                        disabled={disabled || !panelEnabled}
                        onCommit={(x) => commitPopupPatch({ panelOffset2d: [x, panelOffset2d[1]] })}
                      />
                      <ValidatedNumberInput
                        id={`map3d-p2dy-${node.id}`}
                        ariaLabel="二维偏移 Y"
                        value={panelOffset2d[1]}
                        min={-8192}
                        max={8192}
                        step={1}
                        disabled={disabled || !panelEnabled}
                        onCommit={(y) => commitPopupPatch({ panelOffset2d: [panelOffset2d[0], y] })}
                      />
                    </div>
                  </PropertyRow>
                </>
              )}

              <PropertyRow label="显示模式" disabled={disabled || !panelEnabled}>
                <Select
                  value={panelShowMode}
                  disabled={disabled || !panelEnabled}
                  onValueChange={(val) => commitPopupPatch({ panelShowMode: val })}
                >
                  <SelectTrigger
                    size="sm"
                    aria-label="面板显示模式"
                    className="h-6 min-w-0 flex-1 rounded-[2px] px-1.5 text-xs data-[size=sm]:h-6"
                  >
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectGroup>
                      <SelectItem value="always" className="text-xs">
                        默认显示
                      </SelectItem>
                      <SelectItem value="hover" className="text-xs">
                        悬停显示
                      </SelectItem>
                      <SelectItem value="selected" className="text-xs">
                        选中显示
                      </SelectItem>
                    </SelectGroup>
                  </SelectContent>
                </Select>
              </PropertyRow>

              {popupTargetId !== "__none__" && (
                <>
                  <PropertyRow label="面板选中状态" disabled={disabled || !panelEnabled}>
                    <Select
                      value={panelSelectState}
                      disabled={disabled || !panelEnabled}
                      onValueChange={(val) =>
                        patchNodeProps({
                          "panel-select-state": val === "__default__" ? "" : val,
                        })
                      }
                    >
                      <SelectTrigger
                        size="sm"
                        aria-label="面板选中状态"
                        className="h-6 min-w-0 flex-1 rounded-[2px] px-1.5 text-xs data-[size=sm]:h-6"
                      >
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent>
                        <SelectGroup>
                          <SelectItem value="__default__" className="text-xs">
                            默认状态
                          </SelectItem>
                          {nodeStateEntries.map((st) => (
                            <SelectItem key={`ps-${st.id}`} value={st.id} className="text-xs">
                              {st.name}
                            </SelectItem>
                          ))}
                        </SelectGroup>
                      </SelectContent>
                    </Select>
                  </PropertyRow>

                  <PropertyRow label="面板悬停状态" disabled={disabled || !panelEnabled}>
                    <Select
                      value={panelHoverState}
                      disabled={disabled || !panelEnabled}
                      onValueChange={(val) =>
                        patchNodeProps({
                          "panel-hover-state": val === "__default__" ? "" : val,
                        })
                      }
                    >
                      <SelectTrigger
                        size="sm"
                        aria-label="面板悬停状态"
                        className="h-6 min-w-0 flex-1 rounded-[2px] px-1.5 text-xs data-[size=sm]:h-6"
                      >
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent>
                        <SelectGroup>
                          <SelectItem value="__default__" className="text-xs">
                            默认状态
                          </SelectItem>
                          {nodeStateEntries.map((st) => (
                            <SelectItem key={`ph-${st.id}`} value={st.id} className="text-xs">
                              {st.name}
                            </SelectItem>
                          ))}
                        </SelectGroup>
                      </SelectContent>
                    </Select>
                  </PropertyRow>
                </>
              )}

              <PropertyRow label="同步点击悬停" disabled={disabled || !panelEnabled}>
                <Switch
                  size="sm"
                  checked={panelSyncClickHover}
                  disabled={disabled || !panelEnabled}
                  aria-label="同步点击悬停"
                  onCheckedChange={(checked) => commitPopupPatch({ panelSyncClickHover: checked })}
                />
              </PropertyRow>
            </>
          )}
        </FieldGroup>
      </InspectorSection>

      {/* 5. 物理仿真 */}
      <InspectorSection
        title="物理仿真"
        open={physicsOpen}
        onOpenChange={setPhysicsOpen}
        onReset={() =>
          updatePhysics({
            enabled: false,
            dynamic: false,
            disableSync: false,
            mass: 1,
            shape: "box",
          })
        }
      >
        <FieldGroup className="gap-2 px-2.5 py-2">
          <PropertyRow label="启用物理仿真" disabled={disabled || physicsAncestorLocked}>
            <Switch
              size="sm"
              checked={physicsEnabled}
              disabled={disabled || physicsAncestorLocked}
              aria-label="启用物理仿真"
              onCheckedChange={(checked) => updatePhysics({ enabled: checked })}
            />
          </PropertyRow>

          {physicsEnabled && (
            <>
              <PropertyRow
                label="是否动态"
                tooltip={SHANHAIBI_TOOLTIPS.physicsDynamic}
                switchRow
                disabled={disabled || physicsUnboundConstraint}
              >
                <Switch
                  size="sm"
                  checked={physicsDynamic}
                  disabled={disabled || physicsUnboundConstraint}
                  aria-label="是否动态"
                  onCheckedChange={(checked) => updatePhysics({ dynamic: checked })}
                />
              </PropertyRow>

              {!physicsDynamic && (
                <PropertyRow
                  label="禁用同步"
                  tooltip={SHANHAIBI_TOOLTIPS.physicsDisableSync}
                  switchRow
                  disabled={disabled}
                >
                  <Switch
                    size="sm"
                    checked={physicsDisableSync}
                    disabled={disabled}
                    aria-label="禁用同步"
                    onCheckedChange={(checked) => updatePhysics({ disableSync: checked })}
                  />
                </PropertyRow>
              )}

              <PropertyRow
                label="质量"
                htmlFor={`map3d-phys-mass-${node.id}`}
                disabled={disabled}
              >
                <ValidatedNumberInput
                  id={`map3d-phys-mass-${node.id}`}
                  ariaLabel="物理质量"
                  value={physicsMass}
                  min={0}
                  max={1_000_000}
                  step={1}
                  disabled={disabled}
                  onCommit={(mass) => updatePhysics({ mass })}
                />
              </PropertyRow>

              <PropertyRow label="形状" disabled={disabled}>
                <Select
                  value={physicsShape}
                  disabled={disabled}
                  onValueChange={(shape) => updatePhysics({ shape })}
                >
                  <SelectTrigger
                    size="sm"
                    aria-label="物理碰撞形状"
                    className="h-6 min-w-0 flex-1 rounded-[2px] px-1.5 text-xs data-[size=sm]:h-6"
                  >
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectGroup>
                      <SelectItem value="box" className="text-xs">
                        盒子
                      </SelectItem>
                      {isMesh && (
                        <>
                          <SelectItem value="convexHull" className="text-xs">
                            凸包
                          </SelectItem>
                          <SelectItem value="trimesh" className="text-xs">
                            网格
                          </SelectItem>
                        </>
                      )}
                    </SelectGroup>
                  </SelectContent>
                </Select>
              </PropertyRow>
            </>
          )}
        </FieldGroup>
      </InspectorSection>

      {/* 6. 空间位置检测 */}
      <InspectorSection
        title="空间位置检测"
        open={spatialOpen}
        onOpenChange={setSpatialOpen}
        onReset={() =>
          patchNode((prev) => ({
            ...prev,
            distanceCheck: { enabled: false, nearM: 10, farM: 120 },
            frustumCheck: false,
            props: {
              ...prev.props,
              "camera-distance-check": false,
              distanceDetectEnabled: false,
              "check-camera": "__main_camera__",
              distanceDetectTargetId: "__main_camera__",
              distanceDetectThreshold: 10,
              "always-render": false,
              alwaysRender: false,
              "camera-frustum-check": false,
              "check-frustum-camera": "activeCamera",
              room: false,
              isRoom: false,
              "room-inside-culling": false,
              "room-outside-culling": false,
              "room-sky-culling": false,
              "room-foliage-culling": false,
            },
          }))
        }
      >
        <FieldGroup className="gap-2 px-2.5 py-2">
          <div className="flex flex-col gap-2 rounded-[2px] border border-border/70 bg-card/40 p-2">
            <span className="text-[11px] font-medium text-muted-foreground">距离检测</span>
            <PropertyRow label="开启距离检测" disabled={disabled}>
              <Switch
                size="sm"
                checked={distanceDetectEnabled}
                disabled={disabled}
                aria-label="开启距离检测"
                onCheckedChange={(checked) =>
                  patchNode((prev) => ({
                    ...prev,
                    distanceCheck: {
                      enabled: checked,
                      nearM: distanceDetectThreshold,
                      farM: Math.max(distanceDetectThreshold * 2.5, 120),
                      ...(distanceDetectTargetId !== "__main_camera__"
                        ? { cameraId: distanceDetectTargetId }
                        : {}),
                    },
                    props: {
                      ...prev.props,
                      "camera-distance-check": checked,
                      distanceDetectEnabled: checked,
                    },
                  }))
                }
              />
            </PropertyRow>

            {distanceDetectEnabled && (
              <>
                <PropertyRow label="检测对象" disabled={disabled}>
                  <Select
                    value={distanceDetectTargetId}
                    disabled={disabled}
                    onValueChange={(val) =>
                      patchNode((prev) => ({
                        ...prev,
                        distanceCheck: {
                          enabled: true,
                          nearM: distanceDetectThreshold,
                          farM: Math.max(distanceDetectThreshold * 2.5, 120),
                          ...(val !== "__main_camera__" ? { cameraId: val } : {}),
                        },
                        props: {
                          ...prev.props,
                          "check-camera": val,
                          distanceDetectTargetId: val,
                        },
                      }))
                    }
                  >
                    <SelectTrigger
                      size="sm"
                      aria-label="检测对象"
                      className="h-6 min-w-0 flex-1 rounded-[2px] px-1.5 text-xs data-[size=sm]:h-6"
                    >
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectGroup>
                        <SelectItem value="__main_camera__" className="text-xs">
                          主相机
                        </SelectItem>
                        {cameras.map((cam) => (
                          <SelectItem key={cam.id} value={`cam:${cam.id}`} className="text-xs">
                            {cam.name || "相机"}
                          </SelectItem>
                        ))}
                        {sceneMeshTargets.slice(0, 60).map((m) => (
                          <SelectItem key={m.id} value={`node:${m.id}`} className="text-xs">
                            {m.name}
                          </SelectItem>
                        ))}
                      </SelectGroup>
                    </SelectContent>
                  </Select>
                </PropertyRow>

                <PropertyRow
                  label="检测距离(m)"
                  htmlFor={`map3d-dist-thresh-${node.id}`}
                  disabled={disabled}
                >
                  <ValidatedNumberInput
                    id={`map3d-dist-thresh-${node.id}`}
                    ariaLabel="检测距离(m)"
                    value={distanceDetectThreshold}
                    min={0}
                    max={100000}
                    step={1}
                    disabled={disabled}
                    onCommit={(v) => {
                      const nearM = Math.max(0, v)
                      patchNode((prev) => ({
                        ...prev,
                        distanceCheck: {
                          enabled: true,
                          nearM,
                          farM: Math.max(nearM * 2.5, 120),
                          ...(distanceDetectTargetId !== "__main_camera__"
                            ? { cameraId: distanceDetectTargetId }
                            : {}),
                        },
                        props: {
                          ...prev.props,
                          distanceDetectThreshold: nearM,
                        },
                      }))
                    }}
                  />
                </PropertyRow>
              </>
            )}
          </div>

          {isMesh && (
            <>
              <div className="flex flex-col gap-2 rounded-[2px] border border-border/70 bg-card/40 p-2">
                <span className="text-[11px] font-medium text-muted-foreground">相机视锥关系</span>
                <PropertyRow label="画面外也渲染" disabled={disabled}>
                  <Switch
                    size="sm"
                    checked={alwaysRender}
                    disabled={disabled}
                    aria-label="画面外也渲染"
                    onCheckedChange={(checked) =>
                      patchNodeProps({
                        "always-render": checked,
                        alwaysRender: checked,
                      })
                    }
                  />
                </PropertyRow>

                <PropertyRow label="视锥内外检测" disabled={disabled}>
                  <Switch
                    size="sm"
                    checked={cameraFrustumCheck}
                    disabled={disabled}
                    aria-label="视锥内外检测"
                    onCheckedChange={(checked) =>
                      patchNode((prev) => ({
                        ...prev,
                        frustumCheck: checked,
                        props: {
                          ...prev.props,
                          "camera-frustum-check": checked,
                        },
                      }))
                    }
                  />
                </PropertyRow>

                {cameraFrustumCheck && (
                  <PropertyRow label="检测相机" disabled={disabled}>
                    <Select
                      value={checkFrustumCamera}
                      disabled={disabled}
                      onValueChange={(val) => patchNodeProps({ "check-frustum-camera": val })}
                    >
                      <SelectTrigger
                        size="sm"
                        aria-label="检测相机"
                        className="h-6 min-w-0 flex-1 rounded-[2px] px-1.5 text-xs data-[size=sm]:h-6"
                      >
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent>
                        <SelectGroup>
                          <SelectItem value="activeCamera" className="text-xs">
                            主相机
                          </SelectItem>
                          {cameras.map((cam) => (
                            <SelectItem key={cam.id} value={cam.id} className="text-xs">
                              {cam.name || "相机"}
                            </SelectItem>
                          ))}
                        </SelectGroup>
                      </SelectContent>
                    </Select>
                  </PropertyRow>
                )}
              </div>

              <div className="flex flex-col gap-2 rounded-[2px] border border-border/70 bg-card/40 p-2">
                <span className="text-[11px] font-medium text-muted-foreground">相机位置关系</span>
                <PropertyRow label="相机进入检测" disabled={disabled}>
                  <Switch
                    size="sm"
                    checked={roomCheckEnabled}
                    disabled={disabled}
                    aria-label="相机进入检测"
                    onCheckedChange={(checked) =>
                      patchNodeProps({
                        room: checked,
                        isRoom: checked,
                      })
                    }
                  />
                </PropertyRow>

                {roomCheckEnabled && (
                  <>
                    <PropertyRow label="在外隐藏内部" disabled={disabled}>
                      <Switch
                        size="sm"
                        checked={roomInsideCulling}
                        disabled={disabled}
                        aria-label="在外隐藏内部"
                        onCheckedChange={(checked) =>
                          patchNodeProps({ "room-inside-culling": checked })
                        }
                      />
                    </PropertyRow>

                    <PropertyRow label="在内隐藏外部" disabled={disabled}>
                      <Switch
                        size="sm"
                        checked={roomOutsideCulling}
                        disabled={disabled}
                        aria-label="在内隐藏外部"
                        onCheckedChange={(checked) =>
                          patchNodeProps({ "room-outside-culling": checked })
                        }
                      />
                    </PropertyRow>

                    <PropertyRow label="在内隐藏天空" disabled={disabled}>
                      <Switch
                        size="sm"
                        checked={roomSkyCulling}
                        disabled={disabled}
                        aria-label="在内隐藏天空"
                        onCheckedChange={(checked) =>
                          patchNodeProps({ "room-sky-culling": checked })
                        }
                      />
                    </PropertyRow>

                    <PropertyRow label="在内隐藏植被" disabled={disabled}>
                      <Switch
                        size="sm"
                        checked={roomFoliageCulling}
                        disabled={disabled}
                        aria-label="在内隐藏植被"
                        onCheckedChange={(checked) =>
                          patchNodeProps({ "room-foliage-culling": checked })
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
    </div>
  )
}
