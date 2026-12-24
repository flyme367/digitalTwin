import type { DataSourceDef } from "@/lib/api"
import {
  evaluateStateConditions,
  findResolvedTableByIdOrName,
  resolveStateLayer,
  resolveStaticSourceTables,
  type ResolvedTable,
  type Row,
  type StateAutoSwitchConfig,
} from "@/lib/dataEngine"
import { DEFAULT_EDITOR_STATES } from "@/lib/boardRuntimeDefaults"
import type {
  BoardSettings,
  EditableLayer,
  EditorStateItem,
} from "@/lib/editorTypes"
import type { KitConditionContext } from "@/vendor/data-wind/data/dataConditions"

/**
 * 山海鲸 1:1 状态高级配置（同时服务于「看板状态」与「组件状态」弹窗以及运行时自动切换）。
 */
export type StateConfigEntry = {
  locked?: boolean
  showAdvanced?: boolean
  /** 仅「组件状态」使用：跟随的看板状态 ID */
  followBoardStateId?: string
  /** 满足数据条件时切换 -> 是否使用当前看板/组件/模型上设置的数据条件字段 */
  useCurrentConditionField?: boolean
  autoSwitchMode?: "follow-board" | "data-condition" | "data-field"
  /** 使用全局数据条件时的条件 ID（单条件兼容） */
  conditionId?: string
  /** 使用全局数据条件时的多条件 ID 列表（全部满足时触发自动切换） */
  conditionIds?: string[]
  /** 使用当前数据条件字段时的字段名 */
  fieldName?: string
  /** 使用当前数据条件字段时的比较运算符（默认 eq / 等于） */
  conditionOperator?:
    | "eq"
    | "neq"
    | "gt"
    | "gte"
    | "lt"
    | "lte"
    | "contains"
    | "notContains"
    | "empty"
    | "notEmpty"
  /** 使用当前数据条件字段时的条件值 */
  fieldValue?: string
  dataSourceId?: string
}

export type BoardStateOverridePatch = Partial<BoardSettings> & {
  background?: string | null
}

export type BoardStateOverridesMap = Record<string, BoardStateOverridePatch>

export const SHANHAIBI_CONDITION_FIELD_OPERATORS = [
  { value: "eq", label: "等于" },
  { value: "neq", label: "不等于" },
  { value: "gt", label: "大于" },
  { value: "gte", label: "大于等于" },
  { value: "lt", label: "小于" },
  { value: "lte", label: "小于等于" },
  { value: "contains", label: "包含" },
  { value: "notContains", label: "不包含" },
  { value: "empty", label: "为空" },
  { value: "notEmpty", label: "不为空" },
] as const

export const SHANHAIBI_CURRENT_CONDITION_FIELD_TOOLTIP =
  "当前看板/组件/模型上设置的数据条件字段"

function asRecord(value: unknown): Record<string, unknown> | undefined {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined
}

function normalizeStateList(raw: unknown): EditorStateItem[] {
  if (!Array.isArray(raw) || raw.length === 0) {
    return DEFAULT_EDITOR_STATES.map((s) => ({ ...s }))
  }
  const seen = new Set<string>()
  const result: EditorStateItem[] = []
  for (const item of raw) {
    const rec = asRecord(item)
    if (!rec) continue
    const id = typeof rec.id === "string" && rec.id.trim() ? rec.id.trim() : ""
    if (!id || seen.has(id)) continue
    seen.add(id)
    const name =
      typeof rec.name === "string" && rec.name.trim()
        ? rec.name.trim()
        : id === "default"
          ? "默认状态"
          : id
    result.push({
      id,
      name,
      builtin: Boolean(rec.builtin || id === "default"),
    })
  }
  if (!seen.has("default")) {
    result.unshift({ id: "default", name: "默认状态", builtin: true })
  }
  return result
}

function getLayerMetaBag(layer: EditableLayer): Record<string, unknown> | undefined {
  if (layer.chart) {
    return asRecord(layer.chart.data)
  }
  return asRecord(layer.widgetConfig)
}

/**
 * 读取指定组件的独立状态列表（包含默认状态 + 组件自有状态）。
 * 兼容 kit.source.states、chart.data.componentStates 与 widgetConfig.componentStates。
 */
export function getLayerComponentStates(layer: EditableLayer | null | undefined): EditorStateItem[] {
  if (!layer) return DEFAULT_EDITOR_STATES.map((s) => ({ ...s }))
  if (layer.kit && Array.isArray(layer.kit.source?.states) && layer.kit.source.states.length > 0) {
    const seen = new Set<string>()
    const list: EditorStateItem[] = []
    for (let idx = 0; idx < layer.kit.source.states.length; idx += 1) {
      const st = layer.kit.source.states[idx]!
      const uid = typeof st.uid === "string" ? st.uid.trim() : ""
      const id = uid || (idx === 0 ? "default" : `kit-state-${idx}`)
      if (seen.has(id)) continue
      seen.add(id)
      const name =
        typeof st.name === "string" && st.name.trim()
          ? st.name.trim()
          : uid || "默认状态"
      list.push({ id, name, builtin: !uid || id === "default" })
    }
    if (!seen.has("default")) {
      list.unshift({ id: "default", name: "默认状态", builtin: true })
    }
    return list
  }
  const bag = getLayerMetaBag(layer)
  return normalizeStateList(bag?.componentStates)
}

export function hasExplicitComponentStates(layer: EditableLayer | null | undefined): boolean {
  if (!layer) return false
  if (layer.kit && Array.isArray(layer.kit.source?.states) && layer.kit.source.states.length > 1) {
    return true
  }
  const bag = getLayerMetaBag(layer)
  return Array.isArray(bag?.componentStates) && bag.componentStates.length > 0
}

export function getLayerActiveComponentStateId(layer: EditableLayer | null | undefined): string {
  if (!layer) return "default"
  if (layer.kit) {
    const raw =
      layer.kit.activeStateId ??
      (typeof layer.kit.source?.state === "string" ? layer.kit.source.state : "")
    return raw || "default"
  }
  const bag = getLayerMetaBag(layer)
  const raw = typeof bag?.activeComponentStateId === "string" ? bag.activeComponentStateId.trim() : ""
  if (!raw) return "default"
  const list = getLayerComponentStates(layer)
  return list.some((s) => s.id === raw) ? raw : "default"
}

export function getLayerStateConfigs(
  layer: EditableLayer | null | undefined,
): Record<string, StateConfigEntry> {
  if (!layer) return {}
  if (layer.kit) {
    const kitMeta = asRecord((layer.kit.source as Record<string, unknown> | undefined)?.statesConfigs)
    const wcMeta = asRecord((layer.widgetConfig as Record<string, unknown> | undefined)?.stateConfigs)
    return {
      ...(wcMeta as Record<string, StateConfigEntry> | undefined),
      ...(kitMeta as Record<string, StateConfigEntry> | undefined),
    }
  }
  const bag = getLayerMetaBag(layer)
  const raw = asRecord(bag?.stateConfigs)
  return (raw as Record<string, StateConfigEntry> | undefined) ?? {}
}

export function getLayerLockedSections(layer: EditableLayer | null | undefined): Record<string, boolean> {
  if (!layer) return {}
  const bag = getLayerMetaBag(layer)
  const raw = asRecord(bag?.lockedSections)
  if (!raw) return {}
  const out: Record<string, boolean> = {}
  for (const [k, v] of Object.entries(raw)) {
    if (typeof v === "boolean") out[k] = v
  }
  return out
}

/**
 * 山海鲸默认：组件「大小&位置」在多状态间默认锁定（跨状态同步），除非显式解锁（`DEF-STATE-01`）。
 */
export function isLayerGeometryStateSynced(layer: EditableLayer | null | undefined): boolean {
  if (!layer) return false
  const locks = getLayerLockedSections(layer)
  if (Object.hasOwn(locks, "size-position")) {
    return locks["size-position"] === true
  }
  return true
}

export function buildLayerSectionLockPatch(
  layer: EditableLayer,
  sectionKey: string,
  locked: boolean,
): Partial<Omit<EditableLayer, "id">> {
  const prevLocks = getLayerLockedSections(layer)
  const nextLocks = { ...prevLocks, [sectionKey]: locked }
  if (layer.chart) {
    return {
      chart: {
        ...layer.chart,
        data: {
          ...layer.chart.data,
          lockedSections: nextLocks,
        } as EditableLayer["chart"] extends { data: infer D } ? D : never,
      },
    }
  }
  return {
    widgetConfig: {
      ...layer.widgetConfig,
      lockedSections: nextLocks,
    } as EditableLayer["widgetConfig"],
  }
}

export function nextUniqueStateName(
  existingStates: readonly EditorStateItem[],
  baseName = "新建状态",
): string {
  const existingNames = new Set(existingStates.map((s) => s.name.trim()))
  if (!existingNames.has(baseName)) return baseName
  let idx = 1
  while (existingNames.has(`${baseName}${idx}`)) {
    idx += 1
  }
  return `${baseName}${idx}`
}

export function nextCopiedStateName(
  existingStates: readonly EditorStateItem[],
  sourceName: string,
): string {
  const base = `${sourceName}副本`
  const existingNames = new Set(existingStates.map((s) => s.name.trim()))
  if (!existingNames.has(base)) return base
  let idx = 1
  while (existingNames.has(`${base}${idx}`)) {
    idx += 1
  }
  return `${base}${idx}`
}

/**
 * 构建提交组件状态变更（新建/编辑/复制/删除/切换/高级设置）所需的图层补丁，
 * 自动深拷贝被复制状态的 stateOverrides 并清理已删除状态的残留覆盖。
 */
export function buildLayerComponentStatesCommitPatch(
  layer: EditableLayer,
  params: {
    states: EditorStateItem[]
    activeStateId: string
    stateConfigs: Record<string, StateConfigEntry>
    copiedFromByNewId?: ReadonlyMap<string, string>
  },
): Partial<Omit<EditableLayer, "id">> {
  const normalizedStates = normalizeStateList(params.states)
  const validIds = new Set(normalizedStates.map((s) => s.id))
  const nextActive = validIds.has(params.activeStateId) ? params.activeStateId : "default"

  const nextConfigs: Record<string, StateConfigEntry> = {}
  for (const [sid, cfg] of Object.entries(params.stateConfigs)) {
    if (validIds.has(sid) && cfg) {
      nextConfigs[sid] = { ...cfg }
    }
  }

  if (layer.kit) {
    const prevOptsMap = { ...layer.kit.source.statesOptions }
    const nextOptsMap: Record<string, Record<string, unknown>> = {}
    for (const st of normalizedStates) {
      if (st.id === "default") continue
      const copySrc = params.copiedFromByNewId?.get(st.id)
      if (copySrc && copySrc !== "default" && prevOptsMap[copySrc]) {
        nextOptsMap[st.id] = structuredClone(prevOptsMap[copySrc])
      } else if (prevOptsMap[st.id]) {
        nextOptsMap[st.id] = prevOptsMap[st.id]!
      } else {
        nextOptsMap[st.id] = {}
      }
    }
    const nextKitStates = normalizedStates.map((st) => ({
      uid: st.id === "default" ? "" : st.id,
      name: st.name,
    }))
    const targetUid = nextActive === "default" ? "" : nextActive
    return {
      kit: {
        ...layer.kit,
        activeStateId: nextActive,
        source: {
          ...layer.kit.source,
          state: targetUid,
          states: nextKitStates,
          statesOptions: nextOptsMap,
          statesConfigs: nextConfigs,
        } as typeof layer.kit.source,
      },
      widgetConfig: {
        ...layer.widgetConfig,
        stateConfigs: nextConfigs,
      } as EditableLayer["widgetConfig"],
    }
  }

  const pruneAndCloneOverrides = (
    rawMap: Record<string, Record<string, unknown>> | undefined,
  ): Record<string, Record<string, unknown>> => {
    const out: Record<string, Record<string, unknown>> = {}
    for (const st of normalizedStates) {
      if (st.id === "default") continue
      const copySrc = params.copiedFromByNewId?.get(st.id)
      if (copySrc) {
        if (copySrc !== "default" && rawMap?.[copySrc]) {
          out[st.id] = structuredClone(rawMap[copySrc])
        } else {
          out[st.id] = {}
        }
      } else if (rawMap?.[st.id]) {
        out[st.id] = rawMap[st.id]!
      }
    }
    return out
  }

  if (layer.chart) {
    const baseData = layer.chart.data as Record<string, unknown>
    const rawOverrides = asRecord(baseData.stateOverrides) as
      | Record<string, Record<string, unknown>>
      | undefined
    const nextOverrides = pruneAndCloneOverrides(rawOverrides)
    return {
      chart: {
        ...layer.chart,
        data: {
          ...layer.chart.data,
          componentStates: normalizedStates,
          activeComponentStateId: nextActive,
          stateConfigs: nextConfigs,
          stateOverrides: nextOverrides,
        } as EditableLayer["chart"] extends { data: infer D } ? D : never,
      },
    }
  }

  const baseWc = (layer.widgetConfig ?? {}) as Record<string, unknown>
  const rawOverrides = asRecord(baseWc.stateOverrides) as
    | Record<string, Record<string, unknown>>
    | undefined
  const nextOverrides = pruneAndCloneOverrides(rawOverrides)
  return {
    widgetConfig: {
      ...layer.widgetConfig,
      componentStates: normalizedStates,
      activeComponentStateId: nextActive,
      stateConfigs: nextConfigs,
      stateOverrides: nextOverrides,
    } as EditableLayer["widgetConfig"],
  }
}

/**
 * 清空指定状态下的特定覆盖键（在非默认状态下点击「重置」时恢复继承默认状态）。
 */
export function clearLayerStateOverrideKeys(
  layer: EditableLayer,
  stateId: string,
  keys: {
    topLevel?: readonly string[]
    widgetConfig?: readonly string[]
    chart?: readonly string[]
    control?: readonly string[]
    media?: readonly string[]
  },
): Partial<Omit<EditableLayer, "id">> | null {
  if (!stateId || stateId === "default") return null
  const container = layer.chart
    ? (layer.chart.data as Record<string, unknown>)
    : ((layer.widgetConfig ?? {}) as Record<string, unknown>)
  const rawOverrides = asRecord(container.stateOverrides) as
    | Record<string, Record<string, unknown>>
    | undefined
  const curOv = rawOverrides?.[stateId]
  if (!curOv) return null

  const nextOv: Record<string, unknown> = structuredClone(curOv)
  for (const k of keys.topLevel ?? []) delete nextOv[k]
  if (keys.widgetConfig && asRecord(nextOv.widgetConfig)) {
    const wcOv = { ...(nextOv.widgetConfig as Record<string, unknown>) }
    for (const k of keys.widgetConfig) delete wcOv[k]
    if (Object.keys(wcOv).length > 0) nextOv.widgetConfig = wcOv
    else delete nextOv.widgetConfig
  }
  if (keys.chart && asRecord(nextOv.chart)) {
    const chartOv = { ...(nextOv.chart as Record<string, unknown>) }
    for (const k of keys.chart) delete chartOv[k]
    nextOv.chart = chartOv
  }
  if (keys.control && asRecord(nextOv.control)) {
    const ctrlOv = { ...(nextOv.control as Record<string, unknown>) }
    for (const k of keys.control) delete ctrlOv[k]
    if (Object.keys(ctrlOv).length > 0) nextOv.control = ctrlOv
    else delete nextOv.control
  }
  if (keys.media && asRecord(nextOv.media)) {
    const mediaOv = { ...(nextOv.media as Record<string, unknown>) }
    for (const k of keys.media) delete mediaOv[k]
    if (Object.keys(mediaOv).length > 0) nextOv.media = mediaOv
    else delete nextOv.media
  }

  const nextOverrides = { ...rawOverrides, [stateId]: nextOv }
  if (layer.chart) {
    return {
      chart: {
        ...layer.chart,
        data: {
          ...layer.chart.data,
          stateOverrides: nextOverrides,
        } as EditableLayer["chart"] extends { data: infer D } ? D : never,
      },
    }
  }
  return {
    widgetConfig: {
      ...layer.widgetConfig,
      stateOverrides: nextOverrides,
    } as EditableLayer["widgetConfig"],
  }
}

/**
 * 看板状态样式解析与局部覆盖（使子看板的多状态在编辑/预览/发布时可独立配置背景、填充颜色、尺寸等）。
 */
export function resolveBoardStateView(
  baseSettings: BoardSettings,
  baseBackground: string | null | undefined,
  boardStateId: string,
  boardStateOverrides: BoardStateOverridesMap | undefined,
): { settings: BoardSettings; background: string | null | undefined } {
  if (!boardStateId || boardStateId === "default") {
    return { settings: baseSettings, background: baseBackground }
  }
  const ov = boardStateOverrides?.[boardStateId]
  if (!ov) return { settings: baseSettings, background: baseBackground }
  const { background: bgOv, ...settingsOv } = ov
  return {
    settings: { ...baseSettings, ...settingsOv },
    background: bgOv !== undefined ? bgOv : baseBackground,
  }
}

/**
 * 收集当前组件或看板上可用的「当前数据条件字段」候选列表，供状态弹窗「使用当前数据条件字段 -> 条件字段」下拉选择。
 */
export function collectConditionFieldOptions(params: {
  layer?: EditableLayer | null
  dataSources?: readonly DataSourceDef[]
  resolvedTablesBySourceId?: ReadonlyMap<string, ResolvedTable[]>
  boardConditionFields?: readonly string[]
}): { configuredFields: string[]; tableFields: string[] } {
  const configured = new Set<string>()
  const tableCols = new Set<string>()
  const { layer, dataSources = [], resolvedTablesBySourceId, boardConditionFields = [] } = params

  for (const f of boardConditionFields) {
    if (typeof f === "string" && f.trim()) configured.add(f.trim())
  }

  const pushBindingList = (raw: unknown) => {
    if (typeof raw === "string") {
      for (const part of raw.split(/[,，\n]/)) {
        const trimmed = part.trim()
        if (trimmed) configured.add(trimmed)
      }
      return
    }
    if (!Array.isArray(raw)) return
    for (const item of raw) {
      if (typeof item === "string" && item.trim()) {
        configured.add(item.trim())
      } else {
        const rec = asRecord(item)
        const name =
          (typeof rec?.alias === "string" && rec.alias.trim()) ||
          (typeof rec?.field === "string" && rec.field.trim()) ||
          (typeof rec?.name === "string" && rec.name.trim()) ||
          (typeof rec?.column === "string" && rec.column.trim()) ||
          ""
        if (name) configured.add(name)
      }
    }
  }

  if (layer) {
    pushBindingList(layer.widgetConfig?.dataConditionField)
    pushBindingList((layer.widgetConfig as Record<string, unknown> | undefined)?.dataConditionFields)
    if (layer.chart) {
      const cd = asRecord(layer.chart.data)
      pushBindingList(cd?.dataConditionFields)
      pushBindingList(cd?.conditionFields)
      if (Array.isArray(cd?.columns)) {
        for (const c of cd.columns) {
          if (typeof c === "string" && c.trim()) tableCols.add(c.trim())
        }
      }
      if (Array.isArray(cd?.rows) && cd.rows.length > 0) {
        const first = asRecord(cd.rows[0])
        if (first) {
          for (const k of Object.keys(first)) {
            if (k && !k.startsWith("__")) tableCols.add(k)
          }
        }
      }
      const pubSrcId = typeof cd?.publicSourceId === "string" ? cd.publicSourceId : ""
      if (pubSrcId && resolvedTablesBySourceId?.has(pubSrcId)) {
        const tables = resolvedTablesBySourceId.get(pubSrcId) ?? []
        const tbl =
          (typeof cd?.publicTableId === "string"
            ? tables.find((t) => t.id === cd.publicTableId)
            : undefined) ?? tables[0]
        for (const c of tbl?.columns ?? []) {
          if (c) tableCols.add(c)
        }
      }
    }
    if (layer.kit) {
      const opts = asRecord(layer.kit.source?.options)
      pushBindingList(opts?.["data-condition-fields"])
    }
  }

  // Fallback: collect primary columns from project dataSources so user always has rich completion
  for (const ds of dataSources) {
    const resolved = resolvedTablesBySourceId?.get(ds.id)
    if (resolved && resolved.length > 0) {
      for (const tbl of resolved) {
        for (const c of tbl.columns) {
          if (c) tableCols.add(c)
        }
      }
    } else if (Array.isArray(ds.tables)) {
      for (const tbl of ds.tables) {
        for (const c of tbl.columns ?? []) {
          if (c) tableCols.add(c)
        }
      }
    }
  }

  for (const f of configured) tableCols.delete(f)
  return {
    configuredFields: Array.from(configured),
    tableFields: Array.from(tableCols),
  }
}

/**
 * 提取单个组件用于数据条件求值的数据行（优先使用组件自身绑定数据，其次兜底使用看板默认行）。
 */
export function extractLayerRowsForStateEval(
  layer: EditableLayer,
  fallbackRows: Row[],
  dataSources: readonly DataSourceDef[],
  resolvedTablesBySourceId?: ReadonlyMap<string, ResolvedTable[]>,
): Row[] {
  const readSourceRows = (srcId: string | undefined, tableId?: string): Row[] => {
    if (!srcId) return []
    const ds = dataSources.find((d) => d.id === srcId || d.name === srcId)
    const effectiveId = ds?.id ?? srcId
    const tables = resolvedTablesBySourceId?.get(effectiveId)
    if (tables && tables.length > 0) {
      const table = findResolvedTableByIdOrName(tables, tableId, ds)
      if (table && table.rows.length > 0) return table.rows
      if (tableId) {
        if (ds) {
          const staticTables = resolveStaticSourceTables(ds)
          const staticMatch = findResolvedTableByIdOrName(staticTables, tableId, ds)
          if (staticMatch && staticMatch.rows.length > 0) return staticMatch.rows
        }
        return []
      }
    }
    if (ds) {
      const staticTables = resolveStaticSourceTables(ds)
      const staticTable = findResolvedTableByIdOrName(staticTables, tableId, ds)
      if (staticTable && staticTable.rows.length > 0) return staticTable.rows
    }
    return []
  }

  if (layer.chart) {
    const cd = asRecord(layer.chart.data)
    if (cd?.sourceMode === "public" || cd?.dataSourceMode === "public") {
      const rawPubId = typeof cd.publicSourceId === "string" && cd.publicSourceId ? cd.publicSourceId : undefined
      const effSrcId =
        rawPubId &&
        (resolvedTablesBySourceId?.has(rawPubId) || dataSources.some((d) => d.id === rawPubId))
          ? rawPubId
          : dataSources[0]?.id
      const rows = readSourceRows(effSrcId, typeof cd.publicTableId === "string" ? cd.publicTableId : undefined)
      if (rows.length > 0) return rows
    } else if (Array.isArray(cd?.rows) && cd.rows.length > 0) {
      const rows = cd.rows.filter(
        (r): r is Row => r !== null && typeof r === "object" && !Array.isArray(r),
      )
      if (rows.length > 0) return rows
    }
  }

  if (layer.kit) {
    const kitRec = asRecord(layer.kit)
    const kSrcOpts = asRecord(layer.kit.source?.options)
    const kOpts = asRecord(kitRec?.options)
    const pubId =
      (typeof kitRec?.publicSourceId === "string" ? kitRec.publicSourceId : "")
      || (typeof kOpts?.__dt_public_source_id === "string" ? kOpts.__dt_public_source_id : "")
      || (typeof kSrcOpts?.__dt_public_source_id === "string" ? kSrcOpts.__dt_public_source_id : "")
    if (pubId) {
      const tblId =
        (typeof kitRec?.publicTableId === "string" ? kitRec.publicTableId : "")
        || (typeof kOpts?.__dt_public_table_id === "string" ? kOpts.__dt_public_table_id : "")
        || (typeof kSrcOpts?.__dt_public_table_id === "string" ? kSrcOpts.__dt_public_table_id : "")
        || undefined
      const rows = readSourceRows(pubId, tblId)
      if (rows.length > 0) return rows
    }
    const pd = asRecord(layer.kit.source?.privateData)
    const pdRows = Array.isArray(pd?.rows) ? pd.rows : Array.isArray(pd?.data) ? pd.data : undefined
    if (pdRows && pdRows.length > 0) {
      const rows = pdRows.filter(
        (r): r is Row => r !== null && typeof r === "object" && !Array.isArray(r),
      )
      if (rows.length > 0) return rows
    }
    const kData = asRecord(layer.kit.source?.data)
    if (Array.isArray(kData?.rows) && kData.rows.length > 0) {
      const rows = kData.rows.filter(
        (r): r is Row => r !== null && typeof r === "object" && !Array.isArray(r),
      )
      if (rows.length > 0) return rows
    }
  }

  // Native Text / Table / Media / Control bound table, fieldMappings, relatedFields, filter source or textRows
  if (layer.widgetConfig?.dataBinding?.sourceId) {
    const rows = readSourceRows(
      layer.widgetConfig.dataBinding.sourceId,
      layer.widgetConfig.dataBinding.tableId,
    )
    if (rows.length > 0) return rows
  }
  const firstFieldMapping = layer.widgetConfig?.fieldMappings?.find(
    (fm) => typeof fm.sourceId === "string" && fm.sourceId.trim().length > 0,
  )
  if (firstFieldMapping?.sourceId) {
    const rows = readSourceRows(firstFieldMapping.sourceId, firstFieldMapping.tableId)
    if (rows.length > 0) return rows
  }
  const relatedFields = layer.widgetConfig?.optionRoleMeta?.relatedFields
  if (relatedFields) {
    for (const rel of Object.values(relatedFields)) {
      if (typeof rel?.boundSourceId === "string" && rel.boundSourceId.trim().length > 0) {
        const rows = readSourceRows(rel.boundSourceId, rel.boundTableId || rel.boundTableName)
        if (rows.length > 0) return rows
      }
    }
  }
  if (layer.widgetConfig?.dataFilterSourceId) {
    const rows = readSourceRows(
      layer.widgetConfig.dataFilterSourceId,
      layer.widgetConfig.dataFilterTableId,
    )
    if (rows.length > 0) return rows
  }
  if (layer.widgetConfig?.dataFilterTableId) {
    const rows = readSourceRows(layer.widgetConfig.dataFilterTableId)
    if (rows.length > 0) return rows
  }
  if (Array.isArray(layer.widgetConfig?.textRows) && Array.isArray(layer.widgetConfig?.textColumns) && layer.widgetConfig.textRows.length > 0) {
    const cols = layer.widgetConfig.textColumns
    return layer.widgetConfig.textRows.map((cells) => {
      const obj: Row = {}
      cols.forEach((col, i) => {
        obj[col] = cells[i] ?? ""
      })
      return obj
    })
  }
  // 2D Map / 3D Twin bindings (supports `source::table::field`, `source::field`, `source.table.field`, `source.field`)
  let mapBindings = asRecord(asRecord(asRecord(layer.widgetConfig)?.whaleMap2d)?.dataBindings)
  if (!mapBindings && typeof layer.widgetConfig?.content === "string" && layer.widgetConfig.content.trim().startsWith("{")) {
    try {
      const parsed = JSON.parse(layer.widgetConfig.content) as Record<string, unknown>
      mapBindings = asRecord(asRecord(parsed?.__whaleMap2d)?.dataBindings)
    } catch {
      // ignore non-JSON content
    }
  }
  if (mapBindings) {
    for (const rawVal of Object.values(mapBindings)) {
      if (typeof rawVal !== "string") continue
      const trimmed = rawVal.trim()
      if (!trimmed) continue
      let srcToken: string | undefined
      let tblToken: string | undefined
      if (trimmed.includes("::")) {
        const parts = trimmed.split("::").map((p) => p.trim()).filter(Boolean)
        if (parts.length >= 3) {
          srcToken = parts[0]
          tblToken = parts[1]
        } else if (parts.length === 2) {
          srcToken = parts[0]
        }
      } else if (trimmed.includes(".")) {
        const parts = trimmed.split(".").map((p) => p.trim()).filter(Boolean)
        if (parts.length >= 3) {
          srcToken = parts[0]
          tblToken = parts[1]
        } else if (parts.length === 2) {
          srcToken = parts[0]
        }
      }
      if (!srcToken) continue
      const rows = readSourceRows(srcToken, tblToken)
      if (rows.length > 0) return rows
      // If `srcToken` directly names a sub-table inside any datasource
      for (const ds of dataSources) {
        const subRows = readSourceRows(ds.id, srcToken)
        if (subRows.length > 0) return subRows
      }
    }
  }
  if (Array.isArray(layer.twinScene?.dataBindings)) {
    for (const b of layer.twinScene.dataBindings) {
      const rows = readSourceRows(b.sourceId, b.fieldMap?.tableId)
      if (rows.length > 0) return rows
    }
  }
  return fallbackRows
}

export function buildAutoSwitchConfigList(
  states: readonly EditorStateItem[],
  stateConfigs: Readonly<Record<string, StateConfigEntry>>,
): StateAutoSwitchConfig[] {
  return states.map((s) => {
    const c = stateConfigs[s.id]
    const useField = Boolean(c?.useCurrentConditionField || c?.autoSwitchMode === "data-field")
    const condIds =
      Array.isArray(c?.conditionIds) && c.conditionIds.length > 0
        ? c.conditionIds.filter(Boolean)
        : c?.conditionId
          ? [c.conditionId]
          : []
    const hasCondition = condIds.length > 0
    const mode: StateAutoSwitchConfig["autoSwitchMode"] = useField
      ? "dataField"
      : hasCondition || c?.autoSwitchMode === "data-condition"
        ? "condition"
        : "board"
    return {
      stateId: s.id,
      locked: c?.locked,
      followBoardStateId: c?.followBoardStateId,
      autoSwitchMode: mode,
      conditionId: condIds[0],
      conditionIds: condIds,
      dataSourceId: c?.dataSourceId && c.dataSourceId !== "$current" ? c.dataSourceId : undefined,
      dataField: c?.fieldName,
      conditionOperator: c?.conditionOperator,
      expectedValue: c?.fieldValue,
    }
  })
}

/**
 * 解析组件在运行期/编辑期最终生效的状态 ID，遵循山海鲸 1:1 优先级：
 * 1. 交互显式切换状态 (manualLayerStateId)
 * 2. 组件自身「满足数据条件时切换」（数据条件 / 当前数据条件字段）
 * 3. 组件自身「跟随看板状态」（followBoardStateId === boardStateId）
 * 4. 组件自身编辑器选中的当前状态 (activeComponentStateId)
 * 5. 兼容旧版看板级 stateOverrides[boardStateId]
 */
export function resolveLayerEffectiveStateId(params: {
  layer: EditableLayer
  boardStateId: string
  manualLayerStateId?: string
  conditionContext?: KitConditionContext
  rows?: Row[]
  /** 编辑期选中当前图层时，允许用户手动查看该图层的 activeComponentStateId 而不被数据条件抢走 */
  preferEditorActiveState?: boolean
}): string {
  const {
    layer,
    boardStateId,
    manualLayerStateId,
    conditionContext,
    rows = [],
    preferEditorActiveState = false,
  } = params

  if (manualLayerStateId) return manualLayerStateId

  const compStates = getLayerComponentStates(layer)
  const compConfigs = getLayerStateConfigs(layer)
  const editorActive = getLayerActiveComponentStateId(layer)
  const hasCompStates = hasExplicitComponentStates(layer)

  if (preferEditorActiveState && hasCompStates && editorActive !== "default") {
    return editorActive
  }

  // 2. Component's own data condition / data condition field auto-switch
  if (conditionContext && hasCompStates) {
    const list = buildAutoSwitchConfigList(compStates, compConfigs)
    const matched = evaluateStateConditions(list, rows, conditionContext)
    if (matched) return matched
  }

  // 3. Component's followBoardStateId linkage
  if (hasCompStates && boardStateId) {
    for (const st of compStates) {
      const cfg = compConfigs[st.id]
      if (cfg?.followBoardStateId && cfg.followBoardStateId === boardStateId) {
        return st.id
      }
    }
  }

  // 4. Component's own active initial state
  if (hasCompStates && editorActive !== "default") {
    return editorActive
  }

  // 5. Legacy fallback: board-keyed stateOverrides on the layer
  if (boardStateId && boardStateId !== "default") {
    const bag = getLayerMetaBag(layer)
    const ovMap = asRecord(bag?.stateOverrides)
    if (ovMap && Object.hasOwn(ovMap, boardStateId)) {
      return boardStateId
    }
  }

  return hasCompStates ? editorActive : boardStateId || "default"
}

/**
 * 阶段 ① 基础状态解析（不含依赖筛选后有效行的数据条件自动切态）：
 * 用于先将显式状态（手动切态 / 编辑态选中状态 / 跟随看板状态 / 旧版看板 stateOverrides）应用到图层，
 * 再执行数据水合与筛选，修复 `DEF-STATE-02`（状态隔离数据源顺序倒置）。
 */
export function resolveLayerBaseStateId(params: {
  layer: EditableLayer
  boardStateId: string
  manualLayerStateId?: string
  preferEditorActiveState?: boolean
}): string {
  const {
    layer,
    boardStateId,
    manualLayerStateId,
    preferEditorActiveState = false,
  } = params

  if (manualLayerStateId) return manualLayerStateId

  const compStates = getLayerComponentStates(layer)
  const compConfigs = getLayerStateConfigs(layer)
  const editorActive = getLayerActiveComponentStateId(layer)
  const hasCompStates = hasExplicitComponentStates(layer)

  if (preferEditorActiveState && hasCompStates && editorActive !== "default") {
    return editorActive
  }

  if (hasCompStates && boardStateId) {
    for (const st of compStates) {
      const cfg = compConfigs[st.id]
      if (cfg?.followBoardStateId && cfg.followBoardStateId === boardStateId) {
        return st.id
      }
    }
  }

  if (hasCompStates && editorActive !== "default") {
    return editorActive
  }

  if (boardStateId && boardStateId !== "default") {
    const bag = getLayerMetaBag(layer)
    const ovMap = asRecord(bag?.stateOverrides)
    if (ovMap && Object.hasOwn(ovMap, boardStateId)) {
      return boardStateId
    }
  }

  return hasCompStates ? editorActive : boardStateId || "default"
}

export type LayerHydrationStageResult = {
  layer: EditableLayer
  effectiveRows?: Row[]
  alreadyFiltered?: boolean
  missingRequiredSlots?: boolean
  linked?: number[]
}

/**
 * 四端统一的 4 阶段图层解析管线（编辑态 / 编辑预览 / 独立预览 / 发布页）：
 * ① 基础状态解析（确保手动/跟随/编辑态切换隔离的数据源在拉数前生效，`DEF-STATE-02`）
 * ② 数据水合、筛选与联动（产出最终有效行）
 * ③ 基于最终有效行评估数据驱动多状态（防止滤除行误触发 `stateConfigs`，`DEF-STATE-03`）；
 *    若切入新状态，基于新状态执行一次有界再水合，保证目标状态隔离数据源同步生效
 * ④ 基于最终有效行评估 `optionRoleMeta.conditionStyles` 与字段映射
 */
function extractPrimaryBoundSourceKey(
  layer: EditableLayer,
  dataSources: readonly DataSourceDef[],
): { sourceId: string; tableId?: string } | null {
  if (layer.chart) {
    const cd = asRecord(layer.chart.data)
    if (cd?.sourceMode === "public" || cd?.dataSourceMode === "public") {
      const rawPubId =
        typeof cd.publicSourceId === "string" && cd.publicSourceId.trim()
          ? cd.publicSourceId.trim()
          : dataSources[0]?.id
      if (rawPubId) {
        const tblId =
          typeof cd.publicTableId === "string" && cd.publicTableId.trim()
            ? cd.publicTableId.trim()
            : undefined
        return { sourceId: rawPubId, tableId: tblId }
      }
    }
  }
  if (layer.kit) {
    const kitRec = asRecord(layer.kit)
    const kSrcOpts = asRecord(layer.kit.source?.options)
    const kOpts = asRecord(kitRec?.options)
    const pubId =
      (typeof kitRec?.publicSourceId === "string" ? kitRec.publicSourceId.trim() : "") ||
      (typeof kOpts?.__dt_public_source_id === "string" ? kOpts.__dt_public_source_id.trim() : "") ||
      (typeof kSrcOpts?.__dt_public_source_id === "string"
        ? kSrcOpts.__dt_public_source_id.trim()
        : "")
    if (pubId) {
      const tblId =
        (typeof kitRec?.publicTableId === "string" ? kitRec.publicTableId.trim() : "") ||
        (typeof kOpts?.__dt_public_table_id === "string" ? kOpts.__dt_public_table_id.trim() : "") ||
        (typeof kSrcOpts?.__dt_public_table_id === "string"
          ? kSrcOpts.__dt_public_table_id.trim()
          : "") ||
        undefined
      return { sourceId: pubId, tableId: tblId }
    }
  }
  if (layer.widgetConfig?.dataBinding?.sourceId) {
    return {
      sourceId: layer.widgetConfig.dataBinding.sourceId.trim(),
      tableId: layer.widgetConfig.dataBinding.tableId?.trim() || undefined,
    }
  }
  const firstFieldMapping = layer.widgetConfig?.fieldMappings?.find(
    (fm) => typeof fm.sourceId === "string" && fm.sourceId.trim().length > 0,
  )
  if (firstFieldMapping?.sourceId) {
    return {
      sourceId: firstFieldMapping.sourceId.trim(),
      tableId: firstFieldMapping.tableId?.trim() || undefined,
    }
  }
  const relatedFields = layer.widgetConfig?.optionRoleMeta?.relatedFields
  if (relatedFields) {
    for (const rel of Object.values(relatedFields)) {
      if (typeof rel?.boundSourceId === "string" && rel.boundSourceId.trim().length > 0) {
        return {
          sourceId: rel.boundSourceId.trim(),
          tableId: (rel.boundTableId || rel.boundTableName)?.trim() || undefined,
        }
      }
    }
  }
  if (layer.widgetConfig?.dataFilterSourceId) {
    return {
      sourceId: layer.widgetConfig.dataFilterSourceId.trim(),
      tableId: layer.widgetConfig.dataFilterTableId?.trim() || undefined,
    }
  }
  if (layer.widgetConfig?.dataFilterTableId) {
    const raw = layer.widgetConfig.dataFilterTableId.trim()
    const matchedDs = dataSources.find((d) => d.id === raw || d.name === raw)
    if (matchedDs) return { sourceId: matchedDs.id }
    return { sourceId: raw }
  }
  let mapBindings = asRecord(asRecord(asRecord(layer.widgetConfig)?.whaleMap2d)?.dataBindings)
  if (
    !mapBindings &&
    typeof layer.widgetConfig?.content === "string" &&
    layer.widgetConfig.content.trim().startsWith("{")
  ) {
    try {
      const parsed = JSON.parse(layer.widgetConfig.content) as Record<string, unknown>
      mapBindings = asRecord(asRecord(parsed?.__whaleMap2d)?.dataBindings)
    } catch {
      // ignore non-JSON content
    }
  }
  if (mapBindings) {
    for (const rawVal of Object.values(mapBindings)) {
      if (typeof rawVal !== "string") continue
      const trimmed = rawVal.trim()
      if (!trimmed) continue
      const parts = trimmed.includes("::")
        ? trimmed.split("::").map((p) => p.trim()).filter(Boolean)
        : trimmed.includes(".")
          ? trimmed.split(".").map((p) => p.trim()).filter(Boolean)
          : []
      if (parts.length >= 2) {
        const srcToken = parts[0]!
        const tblToken = parts.length >= 3 ? parts[1] : undefined
        const ds = dataSources.find((d) => d.id === srcToken || d.name === srcToken)
        if (ds) return { sourceId: ds.id, tableId: tblToken }
      }
    }
  }
  return null
}

/**
 * Scopes `conditionContext` to a layer's post-filter `effectiveRows` for the layer's OWN bound
 * source/table so conditions referencing `sourceId: ds.id` or `ds.id:tableId` evaluate against
 * surviving filtered rows rather than unfiltered raw source rows (`DEF-STATE-03`), while leaving
 * unrelated cross-source or sibling-table entries untouched.
 */
export function scopeConditionContextForLayer(
  conditionContext: KitConditionContext,
  layer: EditableLayer,
  effectiveRows: Row[],
  dataSources: readonly DataSourceDef[],
): KitConditionContext {
  const bound = extractPrimaryBoundSourceKey(layer, dataSources)
  if (!bound) return conditionContext
  const ds = dataSources.find((d) => d.id === bound.sourceId || d.name === bound.sourceId)
  const canonicalSourceId = ds?.id ?? bound.sourceId
  const nextSources: Record<string, Record<string, unknown>> = { ...conditionContext.sources }
  const overrideEntry = (key: string) => {
    const prev = nextSources[key]
    const prevCols = Array.isArray(prev?.columns) ? prev.columns : undefined
    const cols =
      prevCols && prevCols.length > 0
        ? prevCols
        : effectiveRows[0]
          ? Object.keys(effectiveRows[0])
          : []
    nextSources[key] = { ...prev, columns: cols, rows: effectiveRows }
  }

  const matchedTableDef =
    bound.tableId && ds?.tables?.length
      ? ds.tables.find((t) => t.id === bound.tableId || t.name === bound.tableId)
      : ds?.tables?.[0]
  const isPrimaryOrSingleTable =
    !bound.tableId ||
    !ds?.tables?.length ||
    ds.tables.length <= 1 ||
    ds.tables[0]?.id === matchedTableDef?.id

  if (bound.tableId) {
    overrideEntry(`${canonicalSourceId}:${bound.tableId}`)
    if (matchedTableDef?.id && matchedTableDef.id !== bound.tableId) {
      overrideEntry(`${canonicalSourceId}:${matchedTableDef.id}`)
    }
    if (matchedTableDef?.name && matchedTableDef.name !== bound.tableId) {
      overrideEntry(`${canonicalSourceId}:${matchedTableDef.name}`)
    }
  } else if (matchedTableDef) {
    if (matchedTableDef.id) overrideEntry(`${canonicalSourceId}:${matchedTableDef.id}`)
    if (matchedTableDef.name) overrideEntry(`${canonicalSourceId}:${matchedTableDef.name}`)
  }

  if (isPrimaryOrSingleTable) {
    overrideEntry(canonicalSourceId)
  }

  return {
    ...conditionContext,
    sources: nextSources,
    currentSourceId: bound.tableId ? `${canonicalSourceId}:${bound.tableId}` : canonicalSourceId,
  }
}

export function resolveLayerWithStateAndHydration(input: {
  layer: EditableLayer
  boardStateId: string
  manualLayerStateId?: string
  preferEditorActiveState?: boolean
  defaultStateRows: Row[]
  dataSources: readonly DataSourceDef[]
  resolvedTablesBySourceId?: ReadonlyMap<string, ResolvedTable[]>
  conditionContext: KitConditionContext
  hydrateLayer: (stateLayer: EditableLayer) => LayerHydrationStageResult
  evaluateOptionRoles: (
    layer: EditableLayer,
    effectiveRows: Row[],
    alreadyFiltered: boolean,
    layerConditionContext: KitConditionContext,
  ) => EditableLayer
}): {
  layer: EditableLayer
  effectiveStateId: string
  effectiveRows: Row[]
  missingRequiredSlots: boolean
  linked?: number[]
} {
  const {
    layer,
    boardStateId,
    manualLayerStateId,
    preferEditorActiveState = false,
    defaultStateRows,
    dataSources,
    resolvedTablesBySourceId,
    conditionContext,
    hydrateLayer,
    evaluateOptionRoles,
  } = input

  // Stage 1: Resolve non-row-dependent base state BEFORE hydrating data
  const baseStateId = resolveLayerBaseStateId({
    layer,
    boardStateId,
    manualLayerStateId,
    preferEditorActiveState,
  })
  const baseStateLayer =
    baseStateId && baseStateId !== "default" ? resolveStateLayer(layer, baseStateId) : layer

  // Stage 2: Hydrate data, filters & linkage on the base-state layer
  let hydrated = hydrateLayer(baseStateLayer)
  let effectiveRows =
    hydrated.effectiveRows !== undefined
      ? hydrated.effectiveRows
      : extractLayerRowsForStateEval(
          hydrated.layer,
          defaultStateRows,
          dataSources,
          resolvedTablesBySourceId,
        )
  let alreadyFiltered = Boolean(hydrated.alreadyFiltered)
  let layerConditionContext = scopeConditionContextForLayer(
    conditionContext,
    hydrated.layer,
    effectiveRows,
    dataSources,
  )

  // Stage 3: Evaluate data-driven component multi-state strictly on post-filter effective rows
  const finalStateId = resolveLayerEffectiveStateId({
    layer,
    boardStateId,
    manualLayerStateId,
    conditionContext: layerConditionContext,
    rows: effectiveRows,
    preferEditorActiveState,
  })
  if (finalStateId !== baseStateId) {
    const switchedLayer =
      finalStateId && finalStateId !== "default" ? resolveStateLayer(layer, finalStateId) : layer
    hydrated = hydrateLayer(switchedLayer)
    effectiveRows =
      hydrated.effectiveRows !== undefined
        ? hydrated.effectiveRows
        : extractLayerRowsForStateEval(
            hydrated.layer,
            defaultStateRows,
            dataSources,
            resolvedTablesBySourceId,
          )
    alreadyFiltered = Boolean(hydrated.alreadyFiltered)
    layerConditionContext = scopeConditionContextForLayer(
      conditionContext,
      hydrated.layer,
      effectiveRows,
      dataSources,
    )
  }

  // Stage 4: Evaluate optionRole overrides & conditionStyles strictly on post-filter effective rows
  const finalLayer = evaluateOptionRoles(
    hydrated.layer,
    effectiveRows,
    alreadyFiltered,
    layerConditionContext,
  )
  return {
    layer: finalLayer,
    effectiveStateId: finalStateId,
    effectiveRows,
    missingRequiredSlots: Boolean(hydrated.missingRequiredSlots),
    linked: hydrated.linked,
  }
}
