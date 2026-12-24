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

  const kitSourceUidMap = new Map<string, string>()
  for (const src of toPaste) {
    const oldUid = src.kit?.sourceUid
    if (oldUid && !kitSourceUidMap.has(oldUid)) {
      kitSourceUidMap.set(oldUid, options.generateId())
    }
    const oldInnerUid = src.kit?.source?.uid
    if (oldInnerUid && !kitSourceUidMap.has(oldInnerUid)) {
      kitSourceUidMap.set(oldInnerUid, options.generateId())
    }
  }

  const existingIds = new Set(existingLayers.map((l) => l.id))
  const existingKitUids = new Set<string>()
  for (const l of existingLayers) {
    if (l.kit?.sourceUid) existingKitUids.add(l.kit.sourceUid)
    if (l.kit?.source?.uid) existingKitUids.add(l.kit.source.uid)
  }

  for (const src of toPaste) {
    const cloned = structuredClone(src)
    const pastedId = idMap.get(src.id) ?? options.generateId()
    const nextName = options.uniqueName(runningLayers, src.name?.trim() || options.defaultLabel)
    const remappedOuter = cloned.groupId ? groupRemap.get(cloned.groupId) : undefined
    const remappedStack = cloned.groupStack?.map((entry) => {
      const mapped = ensureRemappedGroup(entry.id, entry.name)
      return { id: mapped.id, name: mapped.name }
    })
    const remappedParentId = cloned.parentId
      ? idMap.get(cloned.parentId) ?? (existingIds.has(cloned.parentId) ? cloned.parentId : undefined)
      : undefined
    const remappedKit = cloned.kit
      ? (() => {
          const nextKit = { ...cloned.kit }
          if (nextKit.sourceUid) {
            nextKit.sourceUid = kitSourceUidMap.get(nextKit.sourceUid) ?? options.generateId()
          }
          if (nextKit.parentUid) {
            nextKit.parentUid =
              kitSourceUidMap.get(nextKit.parentUid) ??
              idMap.get(nextKit.parentUid) ??
              (existingKitUids.has(nextKit.parentUid) || existingIds.has(nextKit.parentUid)
                ? nextKit.parentUid
                : undefined)
          }
          if (nextKit.source?.uid) {
            nextKit.source = {
              ...nextKit.source,
              uid: kitSourceUidMap.get(nextKit.source.uid) ?? options.generateId(),
            }
          }
          return nextKit
        })()
      : undefined

    const pasted: EditableLayer = {
      ...cloned,
      id: pastedId,
      parentId: remappedParentId,
      ...(remappedKit ? { kit: remappedKit } : {}),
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
    const colonIdx = trimmed.indexOf(":")
    if (colonIdx > 0) {
      const prefix = trimmed.slice(0, colonIdx).trim()
      const suffix = trimmed.slice(colonIdx + 1).replace(/^:/, "").trim()
      if (prefix) sourceIds.add(prefix)
      if (suffix) sourceTokens.add(suffix)
    }
    sourceIds.add(trimmed)
    sourceTokens.add(trimmed)
    hasDataFieldOrConditionRefs = true
  }

  const recordFieldBindingRef = (raw: unknown) => {
    if (typeof raw !== "string") return
    const trimmed = raw.trim()
    if (!trimmed) return
    hasDataFieldOrConditionRefs = true
    const sep = trimmed.indexOf("::")
    if (sep > 0) {
      const head = trimmed.slice(0, sep).trim()
      sourceTokens.add(head)
      const colonIdx = head.indexOf(":")
      if (colonIdx > 0) {
        sourceTokens.add(head.slice(0, colonIdx).trim())
        sourceTokens.add(head.slice(colonIdx + 1).trim())
      }
    }
    const pipe = trimmed.indexOf("|")
    if (pipe > 0) {
      sourceTokens.add(trimmed.slice(0, pipe).trim())
    }
  }

  const scanBindingObjectForSources = (val: unknown) => {
    if (!val) return
    if (typeof val === "string") {
      if (val.includes("::") || val.includes("|")) recordFieldBindingRef(val)
      return
    }
    if (Array.isArray(val)) {
      for (const item of val) scanBindingObjectForSources(item)
      return
    }
    if (typeof val === "object") {
      const rec = val as Record<string, unknown>
      recordSource(rec.sourceId)
      recordSource(rec.boundSourceId)
      recordSource(rec.dataSourceId)
      recordSource(rec.publicSourceId)
      if (typeof rec.tableId === "string" && rec.tableId.trim()) sourceTokens.add(rec.tableId.trim())
      if (typeof rec.field === "string" && (rec.field.includes("::") || rec.field.includes("|"))) {
        recordFieldBindingRef(rec.field)
      }
      for (const child of Object.values(rec)) {
        if (typeof child === "string" || (child && typeof child === "object")) {
          scanBindingObjectForSources(child)
        }
      }
    }
  }

  for (const layer of layers) {
    const chartData = (layer.chart?.data ?? undefined) as Record<string, unknown> | undefined
    recordSource(chartData?.publicSourceId)
    recordSource(chartData?.dataSourceId)
    if (chartData?.tBarFields || chartData?.chartFields || chartData?.slotBindings || chartData?.fieldBindings) {
      hasDataFieldOrConditionRefs = true
      scanBindingObjectForSources(chartData.tBarFields)
      scanBindingObjectForSources(chartData.chartFields)
      scanBindingObjectForSources(chartData.slotBindings)
      scanBindingObjectForSources(chartData.fieldBindings)
    }
    const chartFilter = (chartData?.dataFilter ?? undefined) as Record<string, unknown> | undefined
    if (chartFilter?.conditionId || chartFilter?.directSourceId) {
      hasDataFieldOrConditionRefs = true
      recordSource(chartFilter.directSourceId)
      if (typeof chartFilter.directTableId === "string" && chartFilter.directTableId.trim()) {
        sourceTokens.add(chartFilter.directTableId.trim())
      }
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
    if (typeof kitSourceOpts?.["filter-table"] === "string" && kitSourceOpts["filter-table"].trim()) {
      recordSource(kitSourceOpts["filter-table"])
    }
    if (
      (typeof kitSourceOpts?.["filter-condition-select"] === "string"
        && kitSourceOpts["filter-condition-select"].trim())
      || (Array.isArray(kitSourceOpts?.["related-fields"])
        && (kitSourceOpts["related-fields"] as unknown[]).length > 0)
    ) {
      hasDataFieldOrConditionRefs = true
      scanBindingObjectForSources(kitSourceOpts?.["related-fields"])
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

    // 2D Map / Native widget bindings (including JSON-encoded `widgetConfig.content.__whaleMap2d.dataBindings`)
    const wcRec = layer.widgetConfig as Record<string, unknown> | undefined
    const whaleMapCfg = wcRec?.whaleMap2d as Record<string, unknown> | undefined
    const mapBindings = whaleMapCfg?.dataBindings as Record<string, unknown> | undefined
    if (mapBindings && typeof mapBindings === "object") {
      scanBindingObjectForSources(mapBindings)
    }
    if (typeof wcRec?.content === "string" && wcRec.content.includes("__whaleMap2d")) {
      try {
        const parsedContent = JSON.parse(wcRec.content) as Record<string, unknown>
        const embeddedMap = parsedContent?.__whaleMap2d as Record<string, unknown> | undefined
        const embeddedBindings = embeddedMap?.dataBindings as Record<string, unknown> | undefined
        if (embeddedBindings && typeof embeddedBindings === "object") {
          scanBindingObjectForSources(embeddedBindings)
        }
      } catch {
        // ignore non-JSON content
      }
    }
    const legacyMapBinding = wcRec?.map2dDataBinding as Record<string, unknown> | undefined
    recordSource(legacyMapBinding?.sourceId)
    const legacyPointsBinding = wcRec?.map2dPointsBinding as Record<string, unknown> | undefined
    recordSource(legacyPointsBinding?.sourceId)

    // Multi-state configs & overrides (`DEF-BOARD-38`)
    const stateConfigs = wcRec?.stateConfigs as Record<string, Record<string, unknown>> | undefined
    if (stateConfigs && typeof stateConfigs === "object") {
      for (const cfg of Object.values(stateConfigs)) {
        if (!cfg || typeof cfg !== "object") continue
        if (cfg.conditionId || (Array.isArray(cfg.conditionIds) && cfg.conditionIds.length > 0)) {
          hasDataFieldOrConditionRefs = true
        }
        scanBindingObjectForSources(cfg)
      }
    }
    const stateOverrides = wcRec?.stateOverrides as Record<string, Record<string, unknown>> | undefined
    if (stateOverrides && typeof stateOverrides === "object") {
      scanBindingObjectForSources(stateOverrides)
    }

    const roles = layer.widgetConfig?.optionRoleMeta
    if (roles?.relatedFields && Object.keys(roles.relatedFields).length > 0) {
      hasDataFieldOrConditionRefs = true
      for (const entry of Object.values(roles.relatedFields)) {
        recordSource(entry?.boundSourceId)
        if (typeof entry?.boundTableId === "string" && entry.boundTableId.trim()) {
          sourceTokens.add(entry.boundTableId.trim())
        }
        const fieldToken =
          typeof entry?.boundField === "string"
            ? entry.boundField
            : typeof (entry as Record<string, unknown> | undefined)?.field === "string"
              ? ((entry as Record<string, unknown>).field as string)
              : ""
        if (fieldToken && (fieldToken.includes("::") || fieldToken.includes("|"))) {
          recordFieldBindingRef(fieldToken)
        }
      }
    }
    if (roles?.conditionStyles && Object.keys(roles.conditionStyles).length > 0) {
      hasDataFieldOrConditionRefs = true
    }
    if (Array.isArray(layer.widgetConfig?.fieldMappings) && layer.widgetConfig.fieldMappings.length > 0) {
      hasDataFieldOrConditionRefs = true
      for (const fm of layer.widgetConfig.fieldMappings) {
        recordSource(fm?.sourceId)
      }
    }
    if (layer.widgetConfig?.dataBinding?.sourceId) {
      hasDataFieldOrConditionRefs = true
      recordSource(layer.widgetConfig.dataBinding.sourceId)
    }
    if (layer.widgetConfig?.reportCellBindings && Object.keys(layer.widgetConfig.reportCellBindings).length > 0) {
      hasDataFieldOrConditionRefs = true
      for (const cb of Object.values(layer.widgetConfig.reportCellBindings)) {
        recordSource(cb?.sourceId)
      }
    }
    if (
      layer.widgetConfig?.dataFilterConditionId
      || layer.widgetConfig?.dataFilterSourceId
      || layer.widgetConfig?.dataFilterTableId
    ) {
      hasDataFieldOrConditionRefs = true
      recordSource(layer.widgetConfig.dataFilterSourceId)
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
      return ds.tables?.some((t) => sourceIds.has(t.id) || sourceTokens.has(t.id) || sourceTokens.has(t.name)) ?? false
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

function stripLayerLocalConditionReferences(
  layer: EditableLayer,
  pastedLayerIds: ReadonlySet<string>,
): { layer: EditableLayer; strippedConditions: number; strippedInteractions: number } {
  const next = structuredClone(layer)
  let strippedConditions = 0
  let strippedInteractions = 0

  if (next.chart?.data) {
    const chartData = next.chart.data as Record<string, unknown>
    const filterRec = (chartData.dataFilter ?? undefined) as Record<string, unknown> | undefined
    if (filterRec?.conditionId) {
      strippedConditions += 1
      chartData.dataFilter = {
        ...filterRec,
        mode: filterRec.mode === "condition" ? "none" : filterRec.mode,
        conditionId: undefined,
      }
    }
    if (Array.isArray(chartData.colorConditions)) {
      const before = chartData.colorConditions.length
      chartData.colorConditions = chartData.colorConditions.filter((item) => {
        if (!item || typeof item !== "object") return false
        const rec = item as Record<string, unknown>
        return rec.judgeMode === "direct" || rec.conditionId === "__direct__" || !rec.conditionId
      })
      strippedConditions += before - (chartData.colorConditions as unknown[]).length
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
          strippedConditions += val.length - surviving.length
          if (surviving.length > 0) cleanedPcs[key] = surviving
        } else if (val && typeof val === "object") {
          const entry = val as Record<string, unknown>
          if (Array.isArray(entry.branches)) {
            const surviving = entry.branches.filter((b) => {
              if (!b || typeof b !== "object") return false
              const rec = b as Record<string, unknown>
              return rec.judgeMode === "direct" || rec.conditionId === "__direct__" || !rec.conditionId
            })
            strippedConditions += entry.branches.length - surviving.length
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
      strippedConditions += 1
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
      if ("dataFilterConditionId" in bRec && bRec.dataFilterConditionId) {
        strippedConditions += 1
        delete bRec.dataFilterConditionId
      }
      if (Array.isArray(bRec.fieldMappings)) {
        bRec.fieldMappings = bRec.fieldMappings.map((fm) => {
          if (!fm || typeof fm !== "object") return fm
          const nextFm = { ...(fm as Record<string, unknown>) }
          if (nextFm.styleConditionId) {
            strippedConditions += 1
            delete nextFm.styleConditionId
          }
          return nextFm
        })
      }
      return bRec as typeof binding
    })
  }
  if (next.widgetConfig?.dataFilterConditionId) {
    strippedConditions += 1
    const wcRec = next.widgetConfig as Record<string, unknown>
    next.widgetConfig = {
      ...next.widgetConfig,
      dataFilterMode:
        next.widgetConfig.dataFilterMode === "data-condition"
          ? "no-condition"
          : next.widgetConfig.dataFilterMode,
      ...(wcRec.dataFilterType === "data-condition" ? { dataFilterType: "no-condition" } : {}),
      dataFilterConditionId: undefined,
    } as EditableLayer["widgetConfig"]
  }
  // DEF-BOARD-37: strip local `conditionId`/`conditionIds` inside `widgetConfig.stateConfigs` and `stateOverrides`.
  const wcAny = next.widgetConfig as Record<string, unknown> | undefined
  if (wcAny?.stateConfigs && typeof wcAny.stateConfigs === "object") {
    const nextStateConfigs: Record<string, unknown> = {}
    for (const [stId, rawCfg] of Object.entries(wcAny.stateConfigs as Record<string, unknown>)) {
      if (!rawCfg || typeof rawCfg !== "object") {
        nextStateConfigs[stId] = rawCfg
        continue
      }
      const cfg = { ...(rawCfg as Record<string, unknown>) }
      let touched = false
      if (cfg.conditionId) {
        strippedConditions += 1
        delete cfg.conditionId
        touched = true
      }
      if (Array.isArray(cfg.conditionIds) && cfg.conditionIds.length > 0) {
        strippedConditions += cfg.conditionIds.length
        delete cfg.conditionIds
        touched = true
      }
      if (touched && cfg.autoSwitchMode === "data-condition") {
        cfg.autoSwitchMode = "none"
      }
      nextStateConfigs[stId] = cfg
    }
    wcAny.stateConfigs = nextStateConfigs
  }
  if (wcAny?.stateOverrides && typeof wcAny.stateOverrides === "object") {
    for (const rawOv of Object.values(wcAny.stateOverrides as Record<string, unknown>)) {
      if (!rawOv || typeof rawOv !== "object") continue
      const ov = rawOv as Record<string, unknown>
      if (ov.dataFilterConditionId) {
        strippedConditions += 1
        delete ov.dataFilterConditionId
      }
      const ovWc = ov.widgetConfig as Record<string, unknown> | undefined
      if (ovWc?.dataFilterConditionId) {
        strippedConditions += 1
        delete ovWc.dataFilterConditionId
        if (ovWc.dataFilterMode === "data-condition") ovWc.dataFilterMode = "no-condition"
      }
    }
  }
  if (next.widgetConfig?.optionRoleMeta?.conditionStyles) {
    const prevStyles = next.widgetConfig.optionRoleMeta.conditionStyles
    const cleanedStyles: NonNullable<typeof prevStyles> = {}
    for (const [key, entry] of Object.entries(prevStyles)) {
      const surviving = entry.branches.filter((b) => {
        const rec = b as unknown as Record<string, unknown>
        return b.conditionId === "__direct__" || rec.judgeMode === "direct" || !b.conditionId
      })
      strippedConditions += entry.branches.length - surviving.length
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
    const before = next.interactions.length
    next.interactions = next.interactions
      .filter((r) => {
        if (r.trigger === "dataCondition" || r.trigger === "data-condition") return false
        if (r.action === "navigate-board") return false
        const target = typeof r.target === "string" ? r.target.trim() : ""
        if (
          target
          && target !== "__self__"
          && target !== "__board__"
          && target !== "__scene__"
          && !pastedLayerIds.has(target)
        ) {
          return false
        }
        return true
      })
      .map((r) => ({ ...r, dataConditionId: undefined }))
    strippedInteractions += before - next.interactions.length
  }
  return { layer: next, strippedConditions, strippedInteractions }
}

/**
 * Strips dangling external data-source bindings when user chooses "否" on cross-project paste (`DEF-BOARD-38`).
 */
function stripLayerExternalDataSourceReferences(layer: EditableLayer): EditableLayer {
  const next = structuredClone(layer)
  if (next.chart?.data) {
    const chartData = next.chart.data as Record<string, unknown>
    delete chartData.publicSourceId
    delete chartData.publicTableId
    delete chartData.dataSourceId
    if (chartData.sourceMode === "public") chartData.sourceMode = "local"
    if (chartData.dataSourceMode === "public") chartData.dataSourceMode = "local"
    const filterRec = chartData.dataFilter as Record<string, unknown> | undefined
    if (filterRec && (filterRec.directSourceId || filterRec.directTableId)) {
      chartData.dataFilter = { ...filterRec, directSourceId: undefined, directTableId: undefined }
    }
  }
  if (next.kit) {
    const kitRec = next.kit as unknown as Record<string, unknown>
    delete kitRec.publicSourceId
    const kitDirectOpts = kitRec.options as Record<string, unknown> | undefined
    if (kitDirectOpts) {
      delete kitDirectOpts.__dt_public_source_id
      delete kitDirectOpts.__dt_public_table_id
    }
    const kitSourceOpts = next.kit.source?.options as Record<string, unknown> | undefined
    if (kitSourceOpts) {
      delete kitSourceOpts.__dt_public_source_id
      delete kitSourceOpts.__dt_public_table_id
      delete kitSourceOpts["filter-table"]
    }
    const kitData = next.kit.source?.data as Record<string, unknown> | undefined
    if (kitData?.tableSourceMap) {
      delete kitData.tableSourceMap
    }
  }
  if (next.widgetConfig) {
    const wc = next.widgetConfig as Record<string, unknown>
    delete wc.dataBinding
    delete wc.fieldMappings
    delete wc.reportCellBindings
    delete wc.dataFilterSourceId
    delete wc.dataFilterTableId
    if (next.widgetConfig.optionRoleMeta?.relatedFields) {
      for (const entry of Object.values(next.widgetConfig.optionRoleMeta.relatedFields)) {
        if (!entry) continue
        delete entry.boundSourceId
        delete entry.boundTableId
      }
    }
  }
  if (next.twinScene?.dataBindings) {
    next.twinScene = { ...next.twinScene, dataBindings: [] }
  }
  return next
}

/**
 * Rewrites colliding source IDs across a pasted layer so copied data sources never cross-contaminate (`DEF-BOARD-38`).
 */
function remapLayerDataSourceIds(
  layer: EditableLayer,
  idMap: ReadonlyMap<string, string>,
): EditableLayer {
  if (idMap.size === 0) return layer
  const remapString = (val: string): string => {
    if (idMap.has(val)) return idMap.get(val)!
    for (const [oldId, newId] of idMap) {
      if (val.startsWith(`${oldId}::`)) return `${newId}${val.slice(oldId.length)}`
      if (val.startsWith(`${oldId}:`)) return `${newId}${val.slice(oldId.length)}`
      if (val.startsWith(`${oldId}|`)) return `${newId}${val.slice(oldId.length)}`
    }
    return val
  }
  const walk = (node: unknown): unknown => {
    if (typeof node === "string") return remapString(node)
    if (Array.isArray(node)) return node.map(walk)
    if (node && typeof node === "object") {
      const out: Record<string, unknown> = {}
      for (const [k, v] of Object.entries(node as Record<string, unknown>)) {
        if (k === "content" && typeof v === "string" && v.includes("__whaleMap2d")) {
          try {
            const parsed = JSON.parse(v) as unknown
            out[k] = JSON.stringify(walk(parsed))
            continue
          } catch {
            // fall through
          }
        }
        out[k] = walk(v)
      }
      return out
    }
    return node
  }
  return walk(structuredClone(layer)) as EditableLayer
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
  renamedSources: Array<{ oldId: string; newId: string; name: string }>
  strippedConditionCount: number
  strippedInteractionCount: number
} {
  const pastedIdSet = new Set(params.pastedLayers.map((l) => l.id))
  let strippedConditionCount = 0
  let strippedInteractionCount = 0
  const cleanedLayers = params.pastedLayers.map((layer) => {
    const res = stripLayerLocalConditionReferences(layer, pastedIdSet)
    strippedConditionCount += res.strippedConditions
    strippedInteractionCount += res.strippedInteractions
    return res.layer
  })

  if (!params.includeDataSources) {
    return {
      layers: cleanedLayers.map(stripLayerExternalDataSourceReferences),
      nextDataSources: params.existingDataSources,
      renamedSources: [],
      strippedConditionCount,
      strippedInteractionCount,
    }
  }

  if (!params.payload.referencedDataSources?.length) {
    return {
      layers: cleanedLayers,
      nextDataSources: params.existingDataSources,
      renamedSources: [],
      strippedConditionCount,
      strippedInteractionCount,
    }
  }

  const usedIds = new Set(params.existingDataSources.map((ds) => ds.id))
  const sourceIdMap = new Map<string, string>()
  const renamedSources: Array<{ oldId: string; newId: string; name: string }> = []
  const additions: DataSourceDef[] = []

  for (const rawDs of params.payload.referencedDataSources) {
    const cloned = structuredClone(rawDs)
    if (usedIds.has(cloned.id)) {
      let suffix = 2
      let candidate = `${cloned.id}_copy_${suffix}`
      while (usedIds.has(candidate)) {
        suffix += 1
        candidate = `${cloned.id}_copy_${suffix}`
      }
      sourceIdMap.set(cloned.id, candidate)
      renamedSources.push({ oldId: cloned.id, newId: candidate, name: cloned.name })
      cloned.id = candidate
    }
    usedIds.add(cloned.id)
    additions.push(cloned)
  }

  const finalLayers =
    sourceIdMap.size > 0
      ? cleanedLayers.map((layer) => remapLayerDataSourceIds(layer, sourceIdMap))
      : cleanedLayers

  return {
    layers: finalLayers,
    nextDataSources: additions.length > 0 ? [...params.existingDataSources, ...additions] : params.existingDataSources,
    renamedSources,
    strippedConditionCount,
    strippedInteractionCount,
  }
}

const CLIPBOARD_IDB_NAME = "dt-editor-clipboard-db"
const CLIPBOARD_IDB_STORE = "payloads"
const CLIPBOARD_IDB_KEY = "latest"

function writeClipboardToIndexedDb(payload: EditorClipboardPayload): void {
  if (typeof indexedDB === "undefined") return
  try {
    const req = indexedDB.open(CLIPBOARD_IDB_NAME, 1)
    req.onupgradeneeded = () => {
      if (!req.result.objectStoreNames.contains(CLIPBOARD_IDB_STORE)) {
        req.result.createObjectStore(CLIPBOARD_IDB_STORE)
      }
    }
    req.onsuccess = () => {
      try {
        const tx = req.result.transaction(CLIPBOARD_IDB_STORE, "readwrite")
        tx.objectStore(CLIPBOARD_IDB_STORE).put(payload, CLIPBOARD_IDB_KEY)
      } catch {
        // ignore IDB write error
      }
    }
  } catch {
    // ignore IDB unavailable
  }
}

export async function readClipboardFromIndexedDb(): Promise<EditorClipboardPayload | null> {
  if (typeof indexedDB === "undefined") return null
  return new Promise((resolve) => {
    try {
      const req = indexedDB.open(CLIPBOARD_IDB_NAME, 1)
      req.onupgradeneeded = () => {
        if (!req.result.objectStoreNames.contains(CLIPBOARD_IDB_STORE)) {
          req.result.createObjectStore(CLIPBOARD_IDB_STORE)
        }
      }
      req.onerror = () => resolve(null)
      req.onsuccess = () => {
        try {
          const tx = req.result.transaction(CLIPBOARD_IDB_STORE, "readonly")
          const getReq = tx.objectStore(CLIPBOARD_IDB_STORE).get(CLIPBOARD_IDB_KEY)
          getReq.onsuccess = () => {
            const val = getReq.result as EditorClipboardPayload | undefined
            resolve(val && Array.isArray(val.layers) && val.layers.length > 0 ? val : null)
          }
          getReq.onerror = () => resolve(null)
        } catch {
          resolve(null)
        }
      }
    } catch {
      resolve(null)
    }
  })
}

export function writePersistedClipboard(
  payload: EditorClipboardPayload,
  storage: Pick<Storage, "setItem"> | null | undefined = typeof window !== "undefined"
    ? window.localStorage
    : null,
): { ok: boolean; quotaExceeded?: boolean } {
  if (!storage) return { ok: false }
  try {
    storage.setItem(CLIPBOARD_STORAGE_KEY, JSON.stringify(payload))
    return { ok: true }
  } catch (err) {
    const isQuota =
      err instanceof Error &&
      (err.name === "QuotaExceededError" || /quota/i.test(err.message))
    if (isQuota) {
      // Fall back to IndexedDB for large >5 MiB payloads and write lightweight cross-tab marker.
      writeClipboardToIndexedDb(payload)
      try {
        storage.setItem(
          CLIPBOARD_STORAGE_KEY,
          JSON.stringify({
            mode: payload.mode,
            layers: payload.layers,
            sourceProjectId: payload.sourceProjectId,
            copiedAt: payload.copiedAt,
            hasDataFieldOrConditionRefs: payload.hasDataFieldOrConditionRefs,
            referencedDataSources: [],
          }),
        )
      } catch {
        // ignore if even stripped payload exceeds storage quota
      }
    }
    return { ok: false, quotaExceeded: isQuota }
  }
}
