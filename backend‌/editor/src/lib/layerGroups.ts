import { remapPipeConnections } from "@/kits/pipeConnect"
import type { DataSourceDef } from "@/lib/api"
import type { EditableLayer, InteractionRule } from "@/lib/editorTypes"
import { isBoardGroupPanel } from "@/lib/layerHierarchy"
import type { CuboidGroupEntry } from "@/lib/projects"

export const CLIPBOARD_STORAGE_KEY = "dt:editor-clipboard:v1"

export type EditorClipboardPayload = {
  mode: "2d" | "3d"
  layers: EditableLayer[]
  sourceProjectId?: string
  copiedAt?: number
  referencedDataSources?: DataSourceDef[]
  hasDataFieldOrConditionRefs?: boolean
}

function collectUsedGroupNames(layers: EditableLayer[]): Set<string> {
  const names = new Set<string>()
  for (const layer of layers) {
    if (layer.groupName) names.add(layer.groupName)
    if (layer.groupStack) {
      for (const entry of layer.groupStack) {
        if (entry.name) names.add(entry.name)
      }
    }
  }
  return names
}

function nextUniqueGroupName(usedNames: Set<string>, preferred?: string): string {
  const trimmed = preferred?.trim()
  if (trimmed && !usedNames.has(trimmed)) {
    usedNames.add(trimmed)
    return trimmed
  }
  let index = 1
  while (usedNames.has(`分组 ${index}`)) {
    index += 1
  }
  const generated = `分组 ${index}`
  usedNames.add(generated)
  return generated
}

/**
 * 创建分组（支持嵌套分组并自动过滤锁定图层）：
 * - 仅对未锁定图层生效；若选中的某个图层已属于子分组，自动将该子分组全部未锁定成员一并纳入外层分组，避免拆散子分组。
 * - 已有外层 `groupId` 的图层会将原分组压入 `groupStack`，支持多层嵌套与逐层解组。
 */
export function groupSelectedLayers(
  layers: EditableLayer[],
  selectedIds: string[],
  generateId: () => string,
): {
  layers: EditableLayer[]
  groupId: string
  groupName: string
  memberIds: string[]
} | null {
  const selectedSet = new Set(selectedIds)
  const directUnlocked = layers.filter((layer) => selectedSet.has(layer.id) && !layer.locked)
  if (directUnlocked.length < 2) return null

  const touchedGroupIds = new Set(
    directUnlocked
      .map((layer) => layer.groupId)
      .filter((gid): gid is string => Boolean(gid)),
  )

  const targetIds = new Set<string>()
  for (const layer of layers) {
    if (layer.locked) continue
    if (selectedSet.has(layer.id) || (layer.groupId && touchedGroupIds.has(layer.groupId))) {
      targetIds.add(layer.id)
    }
  }
  if (targetIds.size < 2) return null

  // 若选中的全部成员原本就属于同一个顶层分组且没有其他未分组项，不重复套壳同名空层
  const distinctOuterGroups = new Set(
    layers.filter((l) => targetIds.has(l.id)).map((l) => l.groupId ?? null),
  )
  if (distinctOuterGroups.size === 1 && !distinctOuterGroups.has(null)) {
    const onlyGroupId = [...distinctOuterGroups][0] as string
    const allMembersOfGroup = layers.filter((l) => l.groupId === onlyGroupId && !l.locked)
    if (allMembersOfGroup.length === targetIds.size) {
      // 允许用户显式为单个已有分组再套一层外层分组？不，同一组全员重复按 Ctrl+G 保持幂等更安全
      return null
    }
  }

  const usedNames = collectUsedGroupNames(layers)
  const groupId = generateId()
  const groupName = nextUniqueGroupName(usedNames)

  const nextLayers = layers.map((layer) => {
    if (!targetIds.has(layer.id)) return layer
    const nextStack: CuboidGroupEntry[] = layer.groupStack ? [...layer.groupStack] : []
    if (layer.groupId) {
      nextStack.push({
        id: layer.groupId,
        name: layer.groupName ?? "分组",
      })
    }
    return {
      ...layer,
      groupId,
      groupName,
      ...(nextStack.length > 0 ? { groupStack: nextStack } : {}),
    }
  })

  return {
    layers: nextLayers,
    groupId,
    groupName,
    memberIds: [...targetIds],
  }
}

/**
 * 山海鲸「成组」：允许单个或多个未锁定组件直接成组（单组件外包一层新分组）。
 */
export function wrapLayersInGroup(
  layers: EditableLayer[],
  targetIdsInput: string[],
  generateId: () => string,
): {
  layers: EditableLayer[]
  groupId: string
  groupName: string
  memberIds: string[]
} | null {
  const selectedSet = new Set(targetIdsInput)
  const directUnlocked = layers.filter((layer) => selectedSet.has(layer.id) && !layer.locked)
  if (directUnlocked.length === 0) return null

  const targetIds = new Set<string>(directUnlocked.map((layer) => layer.id))
  const usedNames = collectUsedGroupNames(layers)
  const groupId = generateId()
  const groupName = nextUniqueGroupName(usedNames)

  const nextLayers = layers.map((layer) => {
    if (!targetIds.has(layer.id)) return layer
    const nextStack: CuboidGroupEntry[] = layer.groupStack ? [...layer.groupStack] : []
    if (layer.groupId) {
      nextStack.push({
        id: layer.groupId,
        name: layer.groupName ?? "分组",
      })
    }
    return {
      ...layer,
      groupId,
      groupName,
      ...(nextStack.length > 0 ? { groupStack: nextStack } : {}),
    }
  })

  return {
    layers: nextLayers,
    groupId,
    groupName,
    memberIds: [...targetIds],
  }
}

/** 列出当前看板中所有顶层分组（用于右键菜单「移入到分组」子菜单）。 */
export function listBoardLayerGroups(
  layers: readonly EditableLayer[],
): Array<{ id: string; name: string }> {
  const seen = new Map<string, string>()
  for (const layer of layers) {
    if (isBoardGroupPanel(layer)) seen.set(layer.id, layer.name?.trim() || "分组面板")
    if (layer.groupId && !seen.has(layer.groupId)) {
      seen.set(layer.groupId, layer.groupName?.trim() || "分组")
    }
  }
  return Array.from(seen.entries()).map(([id, name]) => ({ id, name }))
}

/** 山海鲸「移入到分组」：将选中未锁定组件移入指定已有分组。 */
export function moveLayersIntoGroup(
  layers: EditableLayer[],
  targetIdsInput: string[],
  targetGroupId: string,
  targetGroupName: string,
): EditableLayer[] {
  const targetSet = new Set(targetIdsInput)
  return layers.map((layer) => {
    if (!targetSet.has(layer.id) || layer.locked || layer.groupId === targetGroupId) {
      return layer
    }
    return {
      ...layer,
      groupId: targetGroupId,
      groupName: targetGroupName,
    }
  })
}

/** 重命名图层分组名称。 */
export function renameLayerGroup(
  layers: EditableLayer[],
  groupId: string,
  nextName: string,
): EditableLayer[] {
  const trimmed = nextName.trim()
  if (!trimmed) return layers
  return layers.map((layer) => {
    const matchesOuter = layer.groupId === groupId
    const matchesStack = layer.groupStack?.some((entry) => entry.id === groupId) ?? false
    if (!matchesOuter && !matchesStack) return layer
    return {
      ...layer,
      ...(matchesOuter ? { groupName: trimmed } : {}),
      ...(matchesStack
        ? {
            groupStack: layer.groupStack?.map((entry) =>
              entry.id === groupId ? { ...entry, name: trimmed } : entry,
            ),
          }
        : {}),
    }
  })
}

/**
 * 取消分组（支持嵌套分组逐层解组）：
 * - 弹出最外层 `groupId`，若 `groupStack` 中存在内层分组则恢复内层分组，不丢失子分组结构。
 */
export function ungroupSelectedLayers(
  layers: EditableLayer[],
  selectedIds: string[],
): {
  layers: EditableLayer[]
  ungroupedGroupIds: string[]
} | null {
  const selectedSet = new Set(selectedIds)
  const groupIds = new Set(
    layers
      .filter((layer) => selectedSet.has(layer.id) && !layer.locked && layer.groupId)
      .map((layer) => layer.groupId as string),
  )
  if (groupIds.size === 0) return null

  const nextLayers = layers.map((layer) => {
    if (!layer.groupId || !groupIds.has(layer.groupId)) return layer
    const stack = layer.groupStack ? [...layer.groupStack] : []
    const restored = stack.pop()
    if (restored) {
      return {
        ...layer,
        groupId: restored.id,
        groupName: restored.name,
        groupStack: stack.length > 0 ? stack : undefined,
      }
    }
    return {
      ...layer,
      groupId: undefined,
      groupName: undefined,
      groupStack: undefined,
    }
  })

  return {
    layers: nextLayers,
    ungroupedGroupIds: [...groupIds],
  }
}

/**
 * 画布点击整组联动选中与二次点击钻取：
 * - 首次在画布单击组内任一组件：自动选中该分组全部可见且未锁定的成员（支持整组拖拽移动）。
 * - 当前已处于该分组选中态时再次单击某成员：钻取单选该成员以便单独编辑属性。
 */
export function resolveCanvasGroupSelection(
  layers: EditableLayer[],
  currentSelectedIds: string[],
  engineSelectedIds: string[],
): string[] {
  if (engineSelectedIds.length !== 1) return engineSelectedIds
  const clickedId = engineSelectedIds[0]
  const clicked = layers.find((layer) => layer.id === clickedId)
  if (!clicked?.groupId || clicked.locked || clicked.hidden) {
    return engineSelectedIds
  }

  const groupMembers = layers.filter(
    (layer) => layer.groupId === clicked.groupId && !layer.hidden && !layer.locked,
  )
  if (groupMembers.length <= 1) return engineSelectedIds
  if (
    Boolean(clicked.kit?.sourceUid) &&
    groupMembers.some((member) => Boolean(member.kit?.parentUid))
  ) {
    return engineSelectedIds
  }

  const currentInSameGroup =
    currentSelectedIds.length > 0 &&
    currentSelectedIds.every((id) => layers.find((l) => l.id === id)?.groupId === clicked.groupId)

  if (currentInSameGroup) {
    return [clickedId]
  }
  return groupMembers.map((member) => member.id)
}

/**
 * 全选（`Ctrl + A`）两级范围：
 * 1. 若当前选中项全部位于同一分组且该分组尚未全选，优先全选该分组内所有可见且未锁定的组件；
 * 2. 否则全选当前画布所有可见且未锁定的组件（排除锁定与隐藏图层）。
 */
export function computeSelectAllIds(
  layers: EditableLayer[],
  currentSelectedIds: string[],
): { ids: string[]; scope: "empty" | "group" | "board" } {
  const selectable = layers.filter((layer) => !layer.hidden && !layer.locked)
  if (selectable.length === 0) {
    return { ids: [], scope: "empty" }
  }

  if (currentSelectedIds.length > 0) {
    const selectedLayers = currentSelectedIds
      .map((id) => layers.find((layer) => layer.id === id))
      .filter((layer): layer is EditableLayer => Boolean(layer))
    const firstGroupId = selectedLayers[0]?.groupId
    if (
      firstGroupId &&
      selectedLayers.length === currentSelectedIds.length &&
      selectedLayers.every((layer) => layer.groupId === firstGroupId)
    ) {
      const groupSelectable = selectable
        .filter((layer) => layer.groupId === firstGroupId)
        .map((layer) => layer.id)
      const currentSet = new Set(currentSelectedIds)
      const allGroupSelected =
        groupSelectable.length > 0 && groupSelectable.every((id) => currentSet.has(id))
      if (!allGroupSelected && groupSelectable.length > 0) {
        return { ids: groupSelectable, scope: "group" }
      }
    }
  }

  return {
    ids: selectable.map((layer) => layer.id),
    scope: "board",
  }
}

function clampVal(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value))
}

/**
 * 克隆剪贴板图层用于粘贴，自动为原分组（含嵌套 `groupStack`）重建全新的独立分组 ID 与不冲突名称。
 */
export function cloneLayersForPaste(
  clipboardLayers: EditableLayer[],
  existingLayers: EditableLayer[],
  options: {
    isBoard: boolean
    boardWidth: number
    boardHeight: number
    maxLayers: number
    offset?: number
    clampToBoard?: boolean
    defaultLabel: string
    generateId: () => string
    uniqueName: (existing: EditableLayer[], base: string) => string
    cloneInteractions: (
      rules: InteractionRule[] | undefined,
      idMap: Map<string, string>,
    ) => InteractionRule[] | undefined
  },
): EditableLayer[] {
  const available = Math.max(0, options.maxLayers - existingLayers.length)
  const toPaste = clipboardLayers.slice(0, available)
  if (toPaste.length === 0) return []

  const idMap = new Map<string, string>()
  for (const src of toPaste) {
    idMap.set(src.id, options.generateId())
  }

  const usedGroupNames = collectUsedGroupNames(existingLayers)
  const groupRemap = new Map<string, { id: string; name: string }>()
  const ensureRemappedGroup = (oldId: string, oldName?: string) => {
    const existing = groupRemap.get(oldId)
    if (existing) return existing
    const created = {
      id: options.generateId(),
      name: nextUniqueGroupName(usedGroupNames, oldName),
    }
    groupRemap.set(oldId, created)
    return created
  }

  for (const src of toPaste) {
    if (src.groupStack) {
      for (const entry of src.groupStack) {
        ensureRemappedGroup(entry.id, entry.name)
      }
    }
    if (src.groupId) {
      ensureRemappedGroup(src.groupId, src.groupName)
    }
  }

  const offset = options.offset ?? (options.isBoard ? 0.35 : 0.75)
  const shouldClamp = options.isBoard && (options.clampToBoard ?? offset !== 0)
  const runningLayers = existingLayers.slice()
  const pastedLayers: EditableLayer[] = []

  for (const src of toPaste) {
    const cloned = structuredClone(src)
    const pastedId = idMap.get(src.id) ?? options.generateId()
    const nextName = options.uniqueName(runningLayers, src.name?.trim() || options.defaultLabel)
    const remappedOuter = cloned.groupId ? groupRemap.get(cloned.groupId) : undefined
    const remappedStack = cloned.groupStack?.map((entry) => {
      const mapped = ensureRemappedGroup(entry.id, entry.name)
      return { id: mapped.id, name: mapped.name }
    })

    const pasted: EditableLayer = {
      ...cloned,
      id: pastedId,
      ...(cloned.parentId ? { parentId: idMap.get(cloned.parentId) ?? cloned.parentId } : {}),
      interactions: options.cloneInteractions(cloned.interactions, idMap),
      name: nextName,
      groupId: remappedOuter ? remappedOuter.id : undefined,
      groupName: remappedOuter ? remappedOuter.name : undefined,
      ...(remappedStack && remappedStack.length > 0 ? { groupStack: remappedStack } : { groupStack: undefined }),
      center: shouldClamp
        ? [
            clampVal(src.center[0] + offset, -options.boardWidth / 2, options.boardWidth / 2),
            src.center[1],
            clampVal(src.center[2] + offset, -options.boardHeight / 2, options.boardHeight / 2),
          ]
        : offset === 0
          ? [src.center[0], src.center[1], src.center[2]]
          : [src.center[0] + offset, src.center[1], src.center[2] + offset],
      size: [...src.size],
      color: [...src.color],
      locked: false,
    }
    runningLayers.push(pasted)
    pastedLayers.push(pasted)
  }

  return remapPipeConnections(pastedLayers, idMap)
}

export function readPersistedClipboard(
  storage: Pick<Storage, "getItem"> | null | undefined = typeof window !== "undefined"
    ? window.localStorage
    : null,
): EditorClipboardPayload | null {
  if (!storage) return null
  try {
    const raw = storage.getItem(CLIPBOARD_STORAGE_KEY)
    if (!raw) return null
    const parsed = JSON.parse(raw) as Partial<EditorClipboardPayload>
    if (
      (parsed.mode !== "2d" && parsed.mode !== "3d") ||
      !Array.isArray(parsed.layers) ||
      parsed.layers.length === 0
    ) {
      return null
    }
    return {
      mode: parsed.mode,
      layers: parsed.layers.filter(
        (layer): layer is EditableLayer =>
          Boolean(
            layer &&
              typeof layer === "object" &&
              typeof layer.id === "string" &&
              Array.isArray(layer.center) &&
              Array.isArray(layer.size) &&
              Array.isArray(layer.color),
          ),
      ),
      ...(typeof parsed.sourceProjectId === "string" ? { sourceProjectId: parsed.sourceProjectId } : {}),
      ...(typeof parsed.copiedAt === "number" && Number.isFinite(parsed.copiedAt) ? { copiedAt: parsed.copiedAt } : {}),
      ...(Array.isArray(parsed.referencedDataSources)
        ? { referencedDataSources: parsed.referencedDataSources }
        : {}),
      ...(typeof parsed.hasDataFieldOrConditionRefs === "boolean"
        ? { hasDataFieldOrConditionRefs: parsed.hasDataFieldOrConditionRefs }
        : {}),
    }
  } catch {
    return null
  }
}

/**
 * 收集被复制图层引用的公共数据源与数据字段/数据条件标记（供跨大屏复制组件弹窗提示）。
 */
export function collectClipboardDataDependencies(
  layers: readonly EditableLayer[],
  dataSources: readonly DataSourceDef[],
): {
  referencedDataSources: DataSourceDef[]
  hasDataFieldOrConditionRefs: boolean
} {
  const sourceIds = new Set<string>()
  const sourceTokens = new Set<string>()
  let hasDataFieldOrConditionRefs = false

  const recordSource = (raw: unknown) => {
    if (typeof raw !== "string") return
    const trimmed = raw.trim()
    if (!trimmed) return
    sourceIds.add(trimmed)
    hasDataFieldOrConditionRefs = true
  }

  const recordFieldBindingRef = (raw: unknown) => {
    if (typeof raw !== "string") return
    const trimmed = raw.trim()
    if (!trimmed) return
    hasDataFieldOrConditionRefs = true
    const sep = trimmed.indexOf("::")
    if (sep > 0) {
      sourceTokens.add(trimmed.slice(0, sep).trim())
    }
    const pipe = trimmed.indexOf("|")
    if (pipe > 0) {
      sourceTokens.add(trimmed.slice(0, pipe).trim())
    }
  }

  for (const layer of layers) {
    const chartData = (layer.chart?.data ?? undefined) as Record<string, unknown> | undefined
    recordSource(chartData?.publicSourceId)
    recordSource(chartData?.dataSourceId)
    if (chartData?.tBarFields || chartData?.chartFields || chartData?.slotBindings || chartData?.fieldBindings) {
      hasDataFieldOrConditionRefs = true
    }
    const chartFilter = (chartData?.dataFilter ?? undefined) as Record<string, unknown> | undefined
    if (chartFilter?.conditionId || chartFilter?.directSourceId) {
      hasDataFieldOrConditionRefs = true
      recordSource(chartFilter.directSourceId)
    }
    if (Array.isArray(chartData?.colorConditions)) {
      for (const item of chartData.colorConditions) {
        if (item && typeof item === "object") {
          const condId = (item as Record<string, unknown>).conditionId
          if (typeof condId === "string" && condId.trim()) {
            hasDataFieldOrConditionRefs = true
          }
        }
      }
    }
    if (chartData?.propertyConditionStyles && typeof chartData.propertyConditionStyles === "object") {
      const pcs = chartData.propertyConditionStyles as Record<string, unknown>
      if (Object.keys(pcs).length > 0) {
        hasDataFieldOrConditionRefs = true
      }
    }

    // Kits: publicSourceId & __dt_public_source_id (both kit.options and kit.source.options)
    const kitRec = layer.kit as Record<string, unknown> | undefined
    recordSource(kitRec?.publicSourceId)
    const kitDirectOpts = kitRec?.options as Record<string, unknown> | undefined
    recordSource(kitDirectOpts?.__dt_public_source_id)
    const kitSourceOpts = layer.kit?.source?.options as Record<string, unknown> | undefined
    recordSource(kitSourceOpts?.__dt_public_source_id)
    if (
      (typeof kitSourceOpts?.["filter-condition-select"] === "string"
        && kitSourceOpts["filter-condition-select"].trim())
      || (Array.isArray(kitSourceOpts?.["related-fields"])
        && (kitSourceOpts["related-fields"] as unknown[]).length > 0)
    ) {
      hasDataFieldOrConditionRefs = true
    }
    const kitData = layer.kit?.source?.data as Record<string, unknown> | undefined
    const tableSourceMap = kitData?.tableSourceMap as Record<string, string> | undefined
    if (tableSourceMap) {
      for (const sid of Object.values(tableSourceMap)) {
        recordSource(sid)
      }
    }

    // 3D WhaleTwin data bindings
    const twinBindings = layer.twinScene?.dataBindings
    if (Array.isArray(twinBindings)) {
      for (const binding of twinBindings) {
        if (!binding || typeof binding !== "object") continue
        const bRec = binding as unknown as Record<string, unknown>
        recordSource(bRec.sourceId)
        if (
          typeof bRec.dataFilterConditionId === "string"
          && bRec.dataFilterConditionId.trim()
        ) {
          hasDataFieldOrConditionRefs = true
        }
        if (Array.isArray(bRec.fieldMappings)) {
          for (const fm of bRec.fieldMappings) {
            if (fm && typeof fm === "object" && (fm as Record<string, unknown>).styleConditionId) {
              hasDataFieldOrConditionRefs = true
            }
          }
        }
      }
    }

    // 2D Map / Native widget bindings
    const wcRec = layer.widgetConfig as Record<string, unknown> | undefined
    const whaleMapCfg = wcRec?.whaleMap2d as Record<string, unknown> | undefined
    const mapBindings = whaleMapCfg?.dataBindings as Record<string, unknown> | undefined
    if (mapBindings && typeof mapBindings === "object") {
      for (const val of Object.values(mapBindings)) {
        recordFieldBindingRef(val)
      }
    }
    const legacyMapBinding = wcRec?.map2dDataBinding as Record<string, unknown> | undefined
    recordSource(legacyMapBinding?.sourceId)
    const legacyPointsBinding = wcRec?.map2dPointsBinding as Record<string, unknown> | undefined
    recordSource(legacyPointsBinding?.sourceId)

    const roles = layer.widgetConfig?.optionRoleMeta
    if (roles?.relatedFields && Object.keys(roles.relatedFields).length > 0) {
      hasDataFieldOrConditionRefs = true
      for (const entry of Object.values(roles.relatedFields)) {
        recordSource(entry?.boundSourceId)
      }
    }
    if (roles?.conditionStyles && Object.keys(roles.conditionStyles).length > 0) {
      hasDataFieldOrConditionRefs = true
    }
    if (layer.widgetConfig?.dataFilterConditionId || layer.widgetConfig?.dataFilterTableId) {
      hasDataFieldOrConditionRefs = true
      recordSource(layer.widgetConfig.dataFilterTableId)
    }
    if (layer.interactions?.some((rule) => Boolean(rule.dataConditionId))) {
      hasDataFieldOrConditionRefs = true
    }
  }

  const referencedDataSources = dataSources
    .filter((ds) => {
      if (sourceIds.has(ds.id)) return true
      if (sourceTokens.has(ds.id) || sourceTokens.has(ds.name)) return true
      return ds.tables?.some((t) => sourceTokens.has(t.id) || sourceTokens.has(t.name)) ?? false
    })
    .map((ds) => structuredClone(ds))

  return {
    referencedDataSources,
    hasDataFieldOrConditionRefs,
  }
}

export function shouldPromptCrossProjectDataSourcePaste(
  payload: EditorClipboardPayload | null | undefined,
  currentProjectId: string,
): boolean {
  if (!payload || !payload.sourceProjectId || !currentProjectId) return false
  if (payload.sourceProjectId === currentProjectId) return false
  return Boolean(payload.hasDataFieldOrConditionRefs)
}

function stripLayerLocalConditionReferences(layer: EditableLayer): EditableLayer {
  const next = structuredClone(layer)
  if (next.chart?.data) {
    const chartData = next.chart.data as Record<string, unknown>
    const filterRec = (chartData.dataFilter ?? undefined) as Record<string, unknown> | undefined
    if (filterRec?.conditionId) {
      chartData.dataFilter = {
        ...filterRec,
        mode: filterRec.mode === "condition" ? "none" : filterRec.mode,
        conditionId: undefined,
      }
    }
    if (Array.isArray(chartData.colorConditions)) {
      chartData.colorConditions = chartData.colorConditions.filter((item) => {
        if (!item || typeof item !== "object") return false
        const rec = item as Record<string, unknown>
        return rec.judgeMode === "direct" || rec.conditionId === "__direct__" || !rec.conditionId
      })
    }
    if (chartData.propertyConditionStyles && typeof chartData.propertyConditionStyles === "object") {
      const pcs = chartData.propertyConditionStyles as Record<string, unknown>
      const cleanedPcs: Record<string, unknown> = {}
      for (const [key, val] of Object.entries(pcs)) {
        if (Array.isArray(val)) {
          const surviving = val.filter((b) => {
            if (!b || typeof b !== "object") return false
            const rec = b as Record<string, unknown>
            return rec.judgeMode === "direct" || rec.conditionId === "__direct__" || !rec.conditionId
          })
          if (surviving.length > 0) cleanedPcs[key] = surviving
        } else if (val && typeof val === "object") {
          const entry = val as Record<string, unknown>
          if (Array.isArray(entry.branches)) {
            const surviving = entry.branches.filter((b) => {
              if (!b || typeof b !== "object") return false
              const rec = b as Record<string, unknown>
              return rec.judgeMode === "direct" || rec.conditionId === "__direct__" || !rec.conditionId
            })
            if (surviving.length > 0) cleanedPcs[key] = { ...entry, branches: surviving }
          } else {
            cleanedPcs[key] = val
          }
        }
      }
      chartData.propertyConditionStyles = cleanedPcs
    }
  }
  if (next.kit?.source?.options && typeof next.kit.source.options === "object") {
    const kOpts = next.kit.source.options as Record<string, unknown>
    if (kOpts["filter-condition-select"]) {
      delete kOpts["filter-condition-select"]
      if (kOpts["filter-condition"] === "data-condition") {
        kOpts["filter-condition"] = "no-condition"
      }
    }
  }
  if (Array.isArray(next.twinScene?.dataBindings)) {
    next.twinScene.dataBindings = next.twinScene.dataBindings.map((binding) => {
      if (!binding || typeof binding !== "object") return binding
      const bRec = { ...(binding as unknown as Record<string, unknown>) }
      if ("dataFilterConditionId" in bRec) {
        delete bRec.dataFilterConditionId
      }
      if (Array.isArray(bRec.fieldMappings)) {
        bRec.fieldMappings = bRec.fieldMappings.map((fm) => {
          if (!fm || typeof fm !== "object") return fm
          const nextFm = { ...(fm as Record<string, unknown>) }
          delete nextFm.styleConditionId
          return nextFm
        })
      }
      return bRec as typeof binding
    })
  }
  if (next.widgetConfig?.dataFilterConditionId) {
    next.widgetConfig = {
      ...next.widgetConfig,
      dataFilterMode:
        next.widgetConfig.dataFilterMode === "data-condition"
          ? "no-condition"
          : next.widgetConfig.dataFilterMode,
      dataFilterConditionId: undefined,
    }
  }
  if (next.widgetConfig?.optionRoleMeta?.conditionStyles) {
    const prevStyles = next.widgetConfig.optionRoleMeta.conditionStyles
    const cleanedStyles: NonNullable<typeof prevStyles> = {}
    for (const [key, entry] of Object.entries(prevStyles)) {
      const surviving = entry.branches.filter((b) => b.conditionId === "__direct__")
      if (surviving.length > 0) {
        cleanedStyles[key] = { ...entry, branches: surviving }
      }
    }
    next.widgetConfig.optionRoleMeta = {
      ...next.widgetConfig.optionRoleMeta,
      conditionStyles: cleanedStyles,
    }
  }
  if (next.interactions) {
    next.interactions = next.interactions
      .filter((r) => r.trigger !== "dataCondition" && r.trigger !== "data-condition")
      .map((r) => ({ ...r, dataConditionId: undefined }))
  }
  return next
}

/**
 * 跨大屏粘贴结果合成（山海鲸规范：无论选择“确认”还是“否”，数据条件都不会跟随复制粘贴，只有数据源会在选择“确认”时一并粘贴）。
 */
export function prepareCrossProjectPasteResult(params: {
  pastedLayers: EditableLayer[]
  payload: EditorClipboardPayload
  existingDataSources: DataSourceDef[]
  includeDataSources: boolean
}): {
  layers: EditableLayer[]
  nextDataSources: DataSourceDef[]
} {
  const cleanedLayers = params.pastedLayers.map(stripLayerLocalConditionReferences)
  if (!params.includeDataSources || !params.payload.referencedDataSources?.length) {
    return {
      layers: cleanedLayers,
      nextDataSources: params.existingDataSources,
    }
  }
  const existingIds = new Set(params.existingDataSources.map((ds) => ds.id))
  const additions = params.payload.referencedDataSources
    .filter((ds) => !existingIds.has(ds.id))
    .map((ds) => structuredClone(ds))
  return {
    layers: cleanedLayers,
    nextDataSources: additions.length > 0 ? [...params.existingDataSources, ...additions] : params.existingDataSources,
  }
}

export function writePersistedClipboard(
  payload: EditorClipboardPayload,
  storage: Pick<Storage, "setItem"> | null | undefined = typeof window !== "undefined"
    ? window.localStorage
    : null,
): void {
  if (!storage) return
  try {
    storage.setItem(CLIPBOARD_STORAGE_KEY, JSON.stringify(payload))
  } catch {
    // 忽略隐私模式或配额超限错误，回退到内存剪贴板
  }
}
