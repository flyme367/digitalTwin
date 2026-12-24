import type { DataSourceDef, ProjectParamItem } from "@/lib/api"
import type { EditableLayer } from "@/lib/editorTypes"
import type { Vector } from "@/lib/projects"
import type { ChartState } from "@/charts/wire"
import { filterConditionRows, type KitConditionContext } from "@/vendor/data-wind/data/dataConditions"
import { aggregateNumericValues, withGradientBarDefaultAggregation } from "@/vendor/data-wind/data/columnChart"
import { buildSunburstTreeFromFlat, normalizeSunburstNode } from "@/vendor/data-wind/data/chartDataTransforms"

import { evaluateUniversalLinkage } from "@/lib/linkageSelectionRuntime"
import type { ColumnDataType } from "@/lib/data/connectors"
import {
  buildConditionContext,
  sanitizeOutOfBoundsIndexForVendor,
  type ExtendedDataConditionDef,
} from "@/lib/data/operations"
import {
  findResolvedTableByIdOrName,
  inferColumnsMeta,
  resolveStaticSourceTables,
  type ResolvedTable,
  type Row,
} from "@/lib/data/tableParser"

export {
  CONNECTOR_CATALOG,
  CONNECTOR_CATEGORIES,
  DATA_COLUMN_TYPES,
  RED_BOXED_CONNECTOR_TYPES,
  REFRESH_FREQUENCY_OPTIONS,
  computeDataSourceConfigFingerprint,
  getConnectorByOfficialId,
  getConnectorMeta,
  getConnectorThumbnailUrl,
  getRedBoxedConnectors,
  getSourceDataCategory,
  resolveRefreshIntervalSec,
  resolveTableRefreshIntervalSec,
  type ColumnDataType,
  type ConnectorCategoryId,
  type ConnectorDataCategory,
  type ConnectorFieldSpec,
  type ConnectorMeta,
  type ConnectorPlanTier,
} from "@/lib/data/connectors"

export {
  AUTO_REFRESH_NOTICE,
  AsyncSemaphore,
  CSV_UTF8_ERROR_MESSAGE,
  FILE_COPY_TO_ROOT_NOTE,
  MAX_UPLOAD_DATA_FILE_BYTES,
  READ_ONLY_DATA_NOTICE,
  REPLACE_EMPTY_NOTICE,
  applyStreamRowsMode,
  checkConnectorPlanAccess,
  decodeCsvBytesWithEncoding,
  defaultAccumulativeMaxRows,
  detectExcelFormat,
  enforceFileCopyPolicy,
  extractProjectParamPlaceholders,
  getConnectorPlanRequirement,
  hydrateParamsFromSearch,
  inspectReplacePrecondition,
  isSourceDataReadOnly,
  normalizeRequestConcurrency,
  resolveFileCopyPolicy,
  resolveStreamMaxRows,
  shouldAutoRefreshRun,
  validateCsvUtf8Bytes,
  validateWebSocketConfig,
  type FileCopyPolicy,
  type RuntimeEnvironmentMode,
} from "@/lib/data/usageConditions"

export {
  applyApiSigning,
  applyAuthHeaders,
  buildRequestUrl,
  buildVariablesMap,
  createPmContext,
  encodeRfc5849,
  executeHttpTransport,
  interpolateDoubleBracesOnly,
  interpolateVariables,
  md5,
  prepareApiRequestBody,
  resolveAuthForRequest,
  runPmScript,
  signJwtBearerToken,
  signOAuth1Request,
  tryParseJson,
  type PmScriptContext,
} from "@/lib/data/authCrypto"

export {
  CryptoJSShim,
  createPostmanHeadersProxy,
  findNonAsciiHeaderWarnings,
  type PostmanHeaderMap,
} from "@/lib/data/pmCryptoShim"

export {
  applyColumnSchemasToTable,
  applyFieldMappingsToRows,
  applyTableTransforms,
  coerceCellByType,
  evaluateJsonPath,
  extractJsonTreeNodes,
  findResolvedTableByIdOrName,
  inferColumnType,
  inferColumnsMeta,
  isUnmentionedSiblingTable,
  normalizeColumnTypeLabel,
  normalizePayloadRows,
  parseCsvTextLocal,
  parsePayloadToTables,
  resolveStaticSourceTables,
  selectNextLayerNodes,
  type ExtraJsonFieldDef,
  type JsonTreeNode,
  type ResolvedTable,
  type Row,
  type TableTransformStep,
} from "@/lib/data/tableParser"

export {
  CONDITION_OPERATORS,
  CONDITION_SELECTORS,
  CONDITION_SPECIAL_FIELDS,
  REPLACE_NO_OP_FIELD,
  REPLACE_NO_OP_LABEL,
  applyDataSourceReplacement,
  buildConditionContext,
  checkReplaceStructureCompatibility,
  collectUsedBindingsAcrossLayers,
  evaluateDataCondition,
  evaluateStateConditions,
  filterDataConditions,
  groupDataConditionsByFolder,
  mapConditionOperator,
  mapConditionSelector,
  normalizeConditionFieldToken,
  normalizeConditionToBoard,
  sanitizeConditionContextForVendor,
  sanitizeOutOfBoundsIndexForVendor,
  suggestReplaceFieldMappings,
  validateDataConditionDef,
  type ExtendedDataConditionDef,
  type ExtendedDataConditionGroup,
  type ExtendedDataConditionRule,
  type ReplaceCompatibilityReport,
  type ReplaceFieldMapping,
  type ReplaceTableMappingPlan,
  type StateAutoSwitchConfig,
} from "@/lib/data/operations"

export {
  DataRefreshManager,
  assertReadOnlyHttpSql,
  buildSocketIoUrl,
  createStreamSubscription,
  decodeWsBinaryBytes,
  executeDataSource,
  formatConnectionHistoryLabel,
  isEmptyWebhookPollPayload,
  isPassiveStreamSource,
  matchPostMessageEvent,
  mergeStreamLiveTables,
  parseEventParamsString,
  parseSocketIoFrame,
  removeConnectionHistory,
  renameConnectionHistory,
  testDbConnection,
  upsertConnectionHistory,
  validateInfluxFluxQuery,
  type DataRefreshManagerOptions,
  type DataSourceExecutionResult,
  type PostMessageFilterConfig,
  type SocketIoFrame,
} from "@/lib/data/execution"

export {
  applyTwinDataBindings,
  boardHasTwinBindings,
  evaluateMicroScript,
  filterRowsByLinkage,
  lonLatAltToEnu,
  normalizeChineseCommaString,
  parseCoordTuple,
  resolveSceneWithTwinDataBindings,
  resolveTwinSelectionPassParams,
  stepTwinBindingTweens,
  validateTwinPlottingE8,
  type Twin3dEventLike,
  type TwinBindingTweenEntry,
  type TwinBindingTweenState,
  type TwinDataBindingApplyResult,
  type TwinDataBindingEvalContext,
  type TwinE8Diagnostic,
  type TwinE8DiagnosticCode,
  type TwinSelectionPassParam,
} from "@/lib/twinDataBinding"

/* -------------------------------------------------------------------------- */
/* Pure TypeScript Data Engine (ZERO React/DOM imports — shared with M5)       */
/* -------------------------------------------------------------------------- */

export function hasBrowserWindow(): boolean {
  return typeof window !== "undefined"
}

function isPlainRecord(value: unknown): value is Row {
  return value !== null && typeof value === "object" && !Array.isArray(value)
}

function asRecord(value: unknown): Row {
  return isPlainRecord(value) ? value : {}
}

/* -------------------------------------------------------------------------- */
/* 16-Category Chart Field-Slot Schema                                        */
/* -------------------------------------------------------------------------- */

export type FieldSlotSpec = {
  key: string
  label: string
  required?: boolean
  numeric?: boolean
  multi?: boolean
  defaultColumn?: string
}

export type ChartFieldSchemaResult = {
  slots: FieldSlotSpec[]
  supportsSeries: boolean
  supportsRightAxis: boolean
  isBehaviorRaw: boolean
  storageMode: "tBarFields" | "chartFields" | "chartInput"
  supportsSort?: boolean
  sectionTitle?: "字段设置" | "基本设置" | "数据字段"
  supportsValueFieldSelect?: boolean
}

const NO_SORT_KIT_TYPES = new Set([
  "widget.echarts.area-interval",
  "widget.echarts.box-diagram",
  "widget.echarts.bullet",
  "widget.echarts.color-lump",
  "widget.echarts.funnel",
  "widget.echarts.funnel-contrast",
  "widget.echarts.funnel-symmetric",
  "widget.echarts.gantt",
  "widget.echarts.gauge",
  "widget.echarts.heatmap",
  "widget.echarts.interval-graph",
  "widget.echarts.interval-histogram",
  "widget.echarts.liquid",
  "widget.echarts.pizza",
  "widget.echarts.progress",
  "widget.echarts.progress-v2",
  "widget.echarts.punch",
  "widget.echarts.radar",
  "widget.echarts.river",
  "widget.echarts.roadmap",
  "widget.echarts.sankey-v2",
  "widget.echarts.treemap",
  "widget.echarts.waffle",
  "widget.echarts.waterfall",
])

const SORT_KIT_TYPES = new Set([
  "widget.echarts.area",
  "widget.echarts.area-stack",
  "widget.echarts.bar",
  "widget.echarts.bar-percent",
  "widget.echarts.bar-stack",
  "widget.echarts.biaxial",
  "widget.echarts.biaxial-reverse",
  "widget.echarts.biaxial-stack",
  "widget.echarts.bubble",
  "widget.echarts.column",
  "widget.echarts.column-percent",
  "widget.echarts.column-stack",
  "widget.echarts.column-stack3",
  "widget.echarts.column3",
  "widget.echarts.donut",
  "widget.echarts.donut3",
  "widget.echarts.histogram",
  "widget.echarts.line",
  "widget.echarts.pie",
  "widget.echarts.pie3",
  "widget.echarts.radial",
  "widget.echarts.rose",
  "widget.echarts.rose-donut",
  "widget.echarts.rose3",
  "widget.echarts.rose3-donut",
  "widget.echarts.scatter",
])

const BASIC_SECTION_TITLE_KIT_TYPES = new Set([
  "widget.echarts.progress",
  "widget.echarts.progress-v2",
  "widget.echarts.liquid",
  "widget.echarts.sankey-v2",
])

const DATA_FIELD_TITLE_KIT_TYPES = new Set([
  "widget.echarts.interval-graph",
  "widget.echarts.interval-histogram",
  "widget.echarts.punch",
  "widget.echarts.radial",
  "widget.echarts.scatter",
])

const VALUE_FIELD_SELECT_KIT_TYPES = new Set([
  "widget.echarts.progress-v2",
  "widget.echarts.gauge",
])

const NO_SORT_VARIANTS = new Set([
  "rangeArea",
  "boxplot",
  "bullet",
  "colorBlocks",
  "colorRing",
  "polarHeatmap",
  "gantt",
  "progress",
  "horizontalRange",
  "rangeBar",
  "pizza",
  "timeBubble",
  "stream",
  "path",
  "sankey",
  "treemap",
  "waffle",
  "waterfall",
  "calendarHeatmap",
  "pathAnimation",
])

const NO_SORT_KINDS = new Set([
  "funnel",
  "gauge",
  "heatmap",
  "waterball",
  "radar",
  "radarFilled",
])

function resolveChartSchemaMeta(
  kitType: string,
  kind: string,
  variant: string,
): Pick<ChartFieldSchemaResult, "supportsSort" | "sectionTitle" | "supportsValueFieldSelect"> {
  const supportsSort = kitType
    ? SORT_KIT_TYPES.has(kitType)
      ? true
      : NO_SORT_KIT_TYPES.has(kitType)
        ? false
        : !NO_SORT_VARIANTS.has(variant) && !NO_SORT_KINDS.has(kind)
    : !NO_SORT_VARIANTS.has(variant) && !NO_SORT_KINDS.has(kind)

  const sectionTitle: "字段设置" | "基本设置" | "数据字段" =
    BASIC_SECTION_TITLE_KIT_TYPES.has(kitType) ||
    (!kitType && (variant === "progress" || variant === "sankey" || kind === "waterball"))
      ? "基本设置"
      : DATA_FIELD_TITLE_KIT_TYPES.has(kitType)
        ? "数据字段"
        : "字段设置"

  const supportsValueFieldSelect =
    VALUE_FIELD_SELECT_KIT_TYPES.has(kitType) || (!kitType && kind === "gauge" && variant !== "progress")

  return { supportsSort, sectionTitle, supportsValueFieldSelect }
}

export function getChartFieldSchema(layer: Pick<EditableLayer, "chart" | "name">): ChartFieldSchemaResult {
  const kind = layer.chart?.kind ?? ""
  const data = asRecord(layer.chart?.data)
  const chart = asRecord(data.chart)
  const variant = String(chart.variant ?? data.variant ?? "")
  const kitType = String(data.kitType ?? chart.kitType ?? "")
  const meta = resolveChartSchemaMeta(kitType, kind, variant)
  const base = getChartFieldSchemaBase(layer, kind, chart, variant, kitType)
  return { ...base, ...meta }
}

function getChartFieldSchemaBase(
  layer: Pick<EditableLayer, "chart" | "name">,
  kind: string,
  chart: Row,
  variant: string,
  kitType: string,
): ChartFieldSchemaResult {

  // Echarts 二开基础示例
  if (variant === "stream" && chart.streamMode === "stacked") {
    return {
      slots: [],
      supportsSeries: false,
      supportsRightAxis: false,
      isBehaviorRaw: true,
      storageMode: "chartInput",
    }
  }

  // 路径动画
  if (variant === "pathAnimation") {
    return {
      slots: typeof chart.pathShape === "string" ? [] : [
        { key: "x", label: "X 坐标字段", required: true, numeric: true, defaultColumn: "x" },
        { key: "y", label: "Y 坐标字段", required: true, numeric: true, defaultColumn: "y" },
        { key: "name", label: "路径点名称字段", required: false, defaultColumn: "name" },
      ],
      supportsSeries: false,
      supportsRightAxis: false,
      isBehaviorRaw: false,
      storageMode: "chartInput",
    }
  }

  // T型分组柱状图
  if (kind === "barGrouped" && variant === "tBar") {
    return {
      slots: [
        { key: "name", label: "X轴字段", required: true, defaultColumn: "name" },
        { key: "value", label: "Y轴字段", required: true, numeric: true, multi: true, defaultColumn: "value" },
        { key: "series", label: "系列字段", required: false },
      ],
      supportsSeries: true,
      supportsRightAxis: false,
      isBehaviorRaw: false,
      storageMode: "tBarFields",
    }
  }

  // Column & Horizontal Bar variants
  if (variant === "rangeBar" || variant === "horizontalRange") {
    return {
      slots: [
        { key: "name", label: "X轴字段", required: true, defaultColumn: "name" },
        { key: "value", label: "开始字段", required: true, numeric: true, defaultColumn: "value" },
        { key: "value2", label: "结束字段", required: true, numeric: true, defaultColumn: "value2" },
      ],
      supportsSeries: false,
      supportsRightAxis: false,
      isBehaviorRaw: false,
      storageMode: "chartFields",
    }
  }
  if (variant === "waterfall") {
    return {
      slots: [
        { key: "name", label: "分类字段", required: true, defaultColumn: "name" },
        { key: "value", label: "数值字段", required: true, numeric: true, defaultColumn: "value" },
      ],
      supportsSeries: false,
      supportsRightAxis: false,
      isBehaviorRaw: false,
      storageMode: "chartFields",
    }
  }
  if (variant === "histogram" || (kind === "barGradient" && layer.name?.startsWith("基础渐变直方图"))) {
    return {
      slots: [{ key: "value", label: "数据字段", required: true, numeric: true, defaultColumn: "value" }],
      supportsSeries: false,
      supportsRightAxis: false,
      isBehaviorRaw: false,
      storageMode: "chartFields",
    }
  }
  if (variant === "polarBar") {
    return {
      slots: [
        { key: "name", label: "分类字段", required: true, defaultColumn: "name" },
        { key: "value", label: "取值字段", required: true, numeric: true, defaultColumn: "value" },
      ],
      supportsSeries: false,
      supportsRightAxis: false,
      isBehaviorRaw: false,
      storageMode: "chartFields",
    }
  }
  if (variant === "dynamicBar") {
    return {
      slots: [
        { key: "name", label: "X轴字段", required: true, defaultColumn: "name" },
        { key: "value", label: "Y轴字段", required: true, numeric: true, defaultColumn: "value" },
        { key: "period", label: "动态值字段", required: true, defaultColumn: "period" },
      ],
      supportsSeries: false,
      supportsRightAxis: false,
      isBehaviorRaw: false,
      storageMode: "chartInput",
    }
  }
  if (variant === "rangeArea") {
    return {
      slots: [
        { key: "name", label: "X轴字段", required: true, defaultColumn: "name" },
        { key: "value", label: "Y轴字段", required: true, numeric: true, defaultColumn: "value" },
        { key: "interval", label: "区间字段", required: true, defaultColumn: "interval" },
      ],
      supportsSeries: false,
      supportsRightAxis: false,
      isBehaviorRaw: false,
      storageMode: "chartInput",
    }
  }
  if (variant === "rainRelation") {
    return {
      slots: [
        { key: "name", label: "时间字段", required: true, defaultColumn: "name" },
        { key: "value", label: "流量字段", required: true, numeric: true, defaultColumn: "value" },
        { key: "value2", label: "降水量字段", required: true, numeric: true, defaultColumn: "value2" },
      ],
      supportsSeries: false,
      supportsRightAxis: false,
      isBehaviorRaw: false,
      storageMode: "chartInput",
    }
  }
  if (variant === "rainBars") {
    const slots: FieldSlotSpec[] = [
      { key: "name", label: "分类字段", required: true, defaultColumn: "name" },
      { key: "value", label: "第一柱形系列", required: true, numeric: true, defaultColumn: "value" },
      { key: "value2", label: Number(chart.seriesCount) === 3 ? "第二柱形系列" : "折线系列", required: true, numeric: true, defaultColumn: "value2" },
    ]
    if (Number(chart.seriesCount) === 3) {
      slots.push({ key: "value3", label: "折线系列", required: true, numeric: true, defaultColumn: "value3" })
    }
    return { slots, supportsSeries: false, supportsRightAxis: false, isBehaviorRaw: false, storageMode: "chartInput" }
  }
  // Variant-specific schemas take precedence over generic kind checks
  if (variant === "progress") {
    return {
      slots:
        kitType === "widget.echarts.progress"
          ? [
              { key: "name", label: "分类字段", required: false, defaultColumn: "name" },
              { key: "value", label: "取值字段", required: true, numeric: true, defaultColumn: "value" },
            ]
          : [{ key: "value", label: "取值字段", required: true, numeric: true, defaultColumn: "value" }],
      supportsSeries: false,
      supportsRightAxis: false,
      isBehaviorRaw: false,
      storageMode: "chartInput",
    }
  }
  if (variant === "pizza") {
    return {
      slots:
        kitType === "widget.echarts.pizza" || chart.pizzaCategoryOnly === true
          ? [{ key: "name", label: "数据字段", required: true, defaultColumn: "name" }]
          : [
              { key: "name", label: "数据字段", required: true, defaultColumn: "name" },
              { key: "value", label: "取值字段", required: false, numeric: true, defaultColumn: "value" },
            ],
      supportsSeries: false,
      supportsRightAxis: false,
      isBehaviorRaw: false,
      storageMode: "chartInput",
    }
  }
  if (variant === "timeBubble") {
    return {
      slots: [
        { key: "name", label: "日期字段", required: true, defaultColumn: "name" },
        { key: "value", label: "取值字段", required: true, numeric: true, defaultColumn: "value" },
      ],
      supportsSeries: false,
      supportsRightAxis: false,
      isBehaviorRaw: false,
      storageMode: "chartInput",
    }
  }
  if (variant === "lineBubble") {
    return {
      slots: [
        { key: "name", label: "X轴字段", required: true, defaultColumn: "name" },
        { key: "value", label: "Y轴字段", required: true, numeric: true, defaultColumn: "value" },
        { key: "value2", label: "气泡大小字段", required: true, numeric: true, defaultColumn: "value2" },
        { key: "imgUrl", label: "图片地址字段", required: false, defaultColumn: "imgUrl" },
      ],
      supportsSeries: false,
      supportsRightAxis: false,
      isBehaviorRaw: false,
      storageMode: "chartInput",
    }
  }
  if (variant === "dualReverse") {
    return {
      slots: [
        { key: "name", label: "X轴字段", required: true, defaultColumn: "name" },
        { key: "value", label: "右侧Y轴字段", required: true, numeric: true, multi: true, defaultColumn: "value" },
        { key: "value3", label: "左侧Y轴字段", required: false, numeric: true, defaultColumn: "value3" },
      ],
      supportsSeries: false,
      supportsRightAxis: true,
      isBehaviorRaw: false,
      storageMode: "chartInput",
    }
  }
  if (variant === "compareFunnel" || variant === "symmetricFunnel") {
    return {
      slots: [
        { key: "name", label: "分类字段", required: true, defaultColumn: "name" },
        { key: "value", label: "取值字段1", required: true, numeric: true, defaultColumn: "value" },
        { key: "value2", label: "取值字段2", required: true, numeric: true, defaultColumn: "value2" },
      ],
      supportsSeries: false,
      supportsRightAxis: false,
      isBehaviorRaw: false,
      storageMode: "chartInput",
    }
  }
  if (variant === "sankey") {
    if (kitType === "widget.echarts.sankey-v2") {
      return {
        slots: [
          { key: "nodes", label: "节点字段", required: true, multi: true, defaultColumn: "source" },
          { key: "value", label: "取值字段", required: true, numeric: true, defaultColumn: "value" },
          { key: "tooltipExtra", label: "提示信息字段", required: false },
        ],
        supportsSeries: false,
        supportsRightAxis: false,
        isBehaviorRaw: false,
        storageMode: "chartInput",
      }
    }
    return {
      slots: [
        { key: "source", label: "起点字段", required: true, defaultColumn: "source" },
        { key: "target", label: "终点字段", required: true, defaultColumn: "target" },
        { key: "value", label: "取值字段", required: true, numeric: true, defaultColumn: "value" },
      ],
      supportsSeries: false,
      supportsRightAxis: false,
      isBehaviorRaw: false,
      storageMode: "chartInput",
    }
  }
  if (variant === "calendarHeatmap") {
    return {
      slots: [
        { key: "name", label: "日期字段", required: true, defaultColumn: "name" },
        { key: "value", label: "取值字段", required: true, numeric: true, defaultColumn: "value" },
      ],
      supportsSeries: false,
      supportsRightAxis: false,
      isBehaviorRaw: false,
      storageMode: "chartInput",
    }
  }
  if (variant === "colorRing" || variant === "polarHeatmap") {
    return {
      slots: [
        { key: "x", label: "角度字段", required: true, defaultColumn: "x" },
        { key: "name", label: "半径字段", required: true, defaultColumn: "name" },
        { key: "value", label: "取值字段", required: true, numeric: true, defaultColumn: "value" },
      ],
      supportsSeries: false,
      supportsRightAxis: false,
      isBehaviorRaw: false,
      storageMode: "chartInput",
    }
  }
  if (variant === "waffle" || variant === "treemap") {
    return {
      slots: [
        { key: "name", label: "分类字段", required: true, defaultColumn: "name" },
        { key: "value", label: "取值字段", required: true, numeric: true, defaultColumn: "value" },
      ],
      supportsSeries: false,
      supportsRightAxis: false,
      isBehaviorRaw: false,
      storageMode: "chartInput",
    }
  }
  if (variant === "colorBlocks") {
    return {
      slots: [
        { key: "x", label: "X轴字段", required: true, defaultColumn: "x" },
        { key: "name", label: "Y轴字段", required: true, defaultColumn: "name" },
        { key: "value", label: "取值字段", required: true, numeric: true, defaultColumn: "value" },
      ],
      supportsSeries: false,
      supportsRightAxis: false,
      isBehaviorRaw: false,
      storageMode: "chartInput",
    }
  }
  if (variant === "stream") {
    return {
      slots: [
        { key: "name", label: "日期字段", required: true, defaultColumn: "name" },
        { key: "series", label: "分类字段", required: false },
        { key: "value", label: "取值字段", required: true, numeric: true, multi: true, defaultColumn: "value" },
      ],
      supportsSeries: true,
      supportsRightAxis: false,
      isBehaviorRaw: false,
      storageMode: "chartInput",
    }
  }
  if (variant === "jade") {
    return {
      slots: [
        { key: "name", label: "X轴字段", required: true, defaultColumn: "name" },
        { key: "value", label: "Y轴字段", required: true, numeric: true, defaultColumn: "value" },
      ],
      supportsSeries: false,
      supportsRightAxis: false,
      isBehaviorRaw: false,
      storageMode: "chartInput",
    }
  }
  if (variant === "gantt") {
    return {
      slots: [
        { key: "name", label: "任务字段", required: true, defaultColumn: "name" },
        { key: "start", label: "开始字段", required: true, defaultColumn: "start" },
        { key: "end", label: "结束字段", required: true, defaultColumn: "end" },
        { key: "value", label: "进度字段", required: true, numeric: true, defaultColumn: "value" },
      ],
      supportsSeries: false,
      supportsRightAxis: false,
      isBehaviorRaw: false,
      storageMode: "chartInput",
    }
  }
  if (variant === "path") {
    return {
      slots: [
        { key: "x", label: "X轴字段", required: true, numeric: true, defaultColumn: "x" },
        { key: "value", label: "Y轴字段", required: true, numeric: true, defaultColumn: "value" },
        { key: "name", label: "分类字段", required: true, defaultColumn: "name" },
      ],
      supportsSeries: false,
      supportsRightAxis: false,
      isBehaviorRaw: false,
      storageMode: "chartInput",
    }
  }
  if (variant === "boxplot") {
    if (kitType === "widget.echarts.box-diagram" || asRecord(layer.chart?.data).chartBoxMode === "samples") {
      return {
        slots: [
          { key: "value", label: "取值字段", required: true, numeric: true, multi: true, defaultColumn: "value" },
        ],
        supportsSeries: false,
        supportsRightAxis: false,
        isBehaviorRaw: false,
        storageMode: "chartInput",
      }
    }
    return {
      slots: [
        { key: "name", label: "分类字段", required: true, defaultColumn: "name" },
        { key: "min", label: "最小值字段", required: true, numeric: true, defaultColumn: "min" },
        { key: "q1", label: "下四分位字段", required: true, numeric: true, defaultColumn: "q1" },
        { key: "median", label: "中位数字段", required: true, numeric: true, defaultColumn: "median" },
        { key: "q3", label: "上四分位字段", required: true, numeric: true, defaultColumn: "q3" },
        { key: "max", label: "最大值字段", required: true, numeric: true, defaultColumn: "max" },
      ],
      supportsSeries: false,
      supportsRightAxis: false,
      isBehaviorRaw: false,
      storageMode: "chartInput",
    }
  }
  if (variant === "bullet") {
    return {
      slots: [
        { key: "name", label: "标题字段", required: true, defaultColumn: "name" },
        { key: "ranges", label: "分组范围字段", required: true, defaultColumn: "ranges" },
        { key: "value", label: "实际值字段", required: true, numeric: true, defaultColumn: "value" },
        { key: "value2", label: "目标值字段", required: true, numeric: true, defaultColumn: "value2" },
      ],
      supportsSeries: false,
      supportsRightAxis: false,
      isBehaviorRaw: false,
      storageMode: "chartInput",
    }
  }
  if (variant === "sunburst") {
    return {
      slots: [
        { key: "name", label: "名称字段", required: true, defaultColumn: "name" },
        { key: "value", label: "值字段", required: true, numeric: true, defaultColumn: "value" },
        { key: "children", label: "子项字段", required: false, defaultColumn: "children" },
        { key: "id", label: "ID 字段", required: false },
        { key: "parent", label: "父级字段", required: false },
      ],
      supportsSeries: false,
      supportsRightAxis: false,
      isBehaviorRaw: false,
      storageMode: "chartInput",
    }
  }
  if (variant === "pictorial") {
    return {
      slots: [
        { key: "name", label: "X轴字段", required: true, defaultColumn: "name" },
        { key: "value", label: "Y轴字段", required: true, numeric: true, multi: true, defaultColumn: "value" },
      ],
      supportsSeries: false,
      supportsRightAxis: false,
      isBehaviorRaw: false,
      storageMode: "chartInput",
    }
  }

  // Generic kind schemas
  if (kind === "dualAxis") {
    const reversed = chart.dualBarsOnRight === true
    return {
      slots: [
        { key: "name", label: "X轴字段", required: true, defaultColumn: "name" },
        { key: "value", label: reversed ? "右侧Y轴字段" : "左侧Y轴字段", required: true, numeric: true, multi: true, defaultColumn: "value" },
        { key: "value3", label: reversed ? "左侧Y轴字段" : "右侧Y轴字段", required: false, numeric: true, defaultColumn: "value3" },
      ],
      supportsSeries: false,
      supportsRightAxis: true,
      isBehaviorRaw: false,
      storageMode: "chartInput",
    }
  }
  if (kind === "gauge") {
    return {
      slots: [{ key: "value", label: "取值字段", required: true, numeric: true, defaultColumn: "value" }],
      supportsSeries: false,
      supportsRightAxis: false,
      isBehaviorRaw: false,
      storageMode: "chartInput",
    }
  }
  if (kind === "waterball") {
    return {
      slots: [
        { key: "name", label: "分类字段", required: false, defaultColumn: "name" },
        { key: "value", label: "取值字段", required: true, numeric: true, defaultColumn: "value" },
      ],
      supportsSeries: false,
      supportsRightAxis: false,
      isBehaviorRaw: false,
      storageMode: "chartInput",
    }
  }
  if (kind === "radar" || kind === "radarFilled") {
    return {
      slots: [
        { key: "name", label: "角度轴字段", required: true, defaultColumn: "name" },
        { key: "value", label: "径向轴字段", required: true, numeric: true, multi: true, defaultColumn: "value" },
      ],
      supportsSeries: false,
      supportsRightAxis: false,
      isBehaviorRaw: false,
      storageMode: "chartInput",
    }
  }
  if (kind === "bubble") {
    return {
      slots: [
        { key: "name", label: "X轴字段", required: true, defaultColumn: "name" },
        { key: "value", label: "Y轴字段", required: true, numeric: true, defaultColumn: "value" },
        { key: "value2", label: "气泡大小字段", required: true, numeric: true, defaultColumn: "value2" },
      ],
      supportsSeries: false,
      supportsRightAxis: false,
      isBehaviorRaw: false,
      storageMode: "chartInput",
    }
  }
  if (kind === "scatter") {
    return {
      slots: [
        { key: "name", label: "X轴字段", required: true, defaultColumn: "name" },
        { key: "value", label: "Y轴字段", required: true, numeric: true, defaultColumn: "value" },
      ],
      supportsSeries: false,
      supportsRightAxis: false,
      isBehaviorRaw: false,
      storageMode: "chartInput",
    }
  }
  if (kind === "funnel") {
    return {
      slots: [
        { key: "name", label: "分类字段", required: true, defaultColumn: "name" },
        { key: "value", label: "取值字段", required: true, numeric: true, defaultColumn: "value" },
      ],
      supportsSeries: false,
      supportsRightAxis: false,
      isBehaviorRaw: false,
      storageMode: "chartInput",
    }
  }
  if (kind === "heatmap") {
    return {
      slots: [
        { key: "x", label: "X轴字段", required: true, defaultColumn: "x" },
        { key: "name", label: "Y轴字段", required: true, defaultColumn: "name" },
        { key: "value", label: "取值字段", required: true, numeric: true, defaultColumn: "value" },
      ],
      supportsSeries: false,
      supportsRightAxis: false,
      isBehaviorRaw: false,
      storageMode: "chartInput",
    }
  }

  // Pie 2D & 3D
  if (["pie", "pieBasic", "pieRose", "pie3d", "donut3d", "rose3d", "roseRing3d"].includes(kind)) {
    return {
      slots: [
        { key: "name", label: "分类字段", required: true, defaultColumn: "name" },
        { key: "value", label: "取值字段", required: true, numeric: true, defaultColumn: "value" },
      ],
      supportsSeries: false,
      supportsRightAxis: false,
      isBehaviorRaw: false,
      storageMode: "chartInput",
    }
  }

  // 3D Bar
  if (kind === "bar3dGrouped" || kind === "bar3dStacked") {
    return {
      slots: [
        { key: "name", label: "X轴字段", required: true, defaultColumn: "name" },
        { key: "value", label: "Y轴字段", required: true, numeric: true, multi: true, defaultColumn: "value" },
      ],
      supportsSeries: false,
      supportsRightAxis: false,
      isBehaviorRaw: false,
      storageMode: "chartInput",
    }
  }

  // Line / Area / DualAxis
  const isLineOrArea = ["line", "lineSmooth", "lineMulti", "area", "areaGradient", "areaStacked", "dualAxis"].includes(kind)
  if (isLineOrArea) {
    return {
      slots: [
        { key: "name", label: "X轴字段", required: true, defaultColumn: "name" },
        { key: "value", label: "左侧Y轴字段", required: true, numeric: true, multi: true, defaultColumn: "value" },
        { key: "rightValue", label: "右侧Y轴字段", required: false, numeric: true },
        { key: "series", label: "系列字段", required: false },
      ],
      supportsSeries: true,
      supportsRightAxis: true,
      isBehaviorRaw: false,
      storageMode: "chartInput",
    }
  }

  // Percent bar (Shanhaibi hides axis-group / 系列字段 on both column-percent & bar-percent)
  if (
    kind === "barPercent" ||
    kitType === "widget.echarts.column-percent" ||
    kitType === "widget.echarts.bar-percent" ||
    variant === "horizontalPercent"
  ) {
    return {
      slots: [
        { key: "name", label: "X轴字段", required: true, defaultColumn: "name" },
        { key: "value", label: "Y轴字段", required: true, numeric: true, multi: true, defaultColumn: "value" },
      ],
      supportsSeries: false,
      supportsRightAxis: false,
      isBehaviorRaw: false,
      storageMode: "chartFields",
    }
  }

  // Bar / Column default (uses chartFields for columnChart types)
  const isBarKind = kind.startsWith("bar")
  return {
    slots: [
      { key: "name", label: "X轴字段", required: true, defaultColumn: "name" },
      { key: "value", label: "Y轴字段", required: true, numeric: true, multi: true, defaultColumn: "value" },
      ...(isBarKind ? [{ key: "series", label: "系列字段", required: false }] : []),
    ],
    supportsSeries: isBarKind && variant !== "pictorial",
    supportsRightAxis: false,
    isBehaviorRaw: false,
    storageMode: isBarKind && variant !== "pictorial" ? "chartFields" : "chartInput",
  }
}

/* -------------------------------------------------------------------------- */
/* Linkage, Selection Pass & Layer Data Resolution                            */
/* -------------------------------------------------------------------------- */

export type LinkageConfig = {
  broadcastEnabled?: boolean
  broadcastMode?: "all" | "include" | "exclude"
  broadcastTargetIds?: string[]
  receiveEnabled?: boolean
  receiveMode?: "all" | "include" | "exclude"
  receiveSourceIds?: string[]
  advancedEnabled?: boolean
  matchMode?: "auto" | "sameSource" | "crossSource"
  bindingMap?: Record<string, string>
}

export type SelectionPassConfig = {
  enabled?: boolean
  mode?: "all" | "include" | "exclude"
  elements?: string[]
  targetLayerId?: string
  fields?: { sourceField: string; targetKey: string }[]
  selectionFields?: string[]
  field?: string
  paramName?: string
  selectionOut?: boolean
  selectionIn?: boolean
}

export type DataFilterConfig = {
  enabled?: boolean
  mode?: "none" | "rowIndex" | "condition" | "limit" | "direct"
  rowIndex?: number
  conditionId?: string
  startRow?: number
  limitCount?: number
  directSourceId?: string
  directTableId?: string
  directField?: string
  directOperator?: string
  directValue?: string
}

/**
 * Resolves table rows for cross-source `direct` filtering (`DEF-CHART-05`).
 * Supports composite `${sourceId}:${tableId}` keys as well as standalone `directTableId`.
 * Never falls back to `tables[0]` when an explicit `tableId` misses on a multi-table source.
 */
export function resolveFilterSourceRows(
  directSourceId: string | undefined,
  directTableId: string | undefined,
  dataSources?: readonly DataSourceDef[],
  resolvedTablesBySourceId?: ReadonlyMap<string, readonly ResolvedTable[]>,
): Row[] | null {
  const rawSrc = (directSourceId ?? "").trim()
  if (!rawSrc || rawSrc === "__current__" || rawSrc === "__self__") return null
  const colonIdx = rawSrc.indexOf(":")
  const srcId = colonIdx > 0 && !directTableId ? rawSrc.slice(0, colonIdx).trim() : rawSrc
  const tblId =
    (directTableId ?? "").trim() || (colonIdx > 0 ? rawSrc.slice(colonIdx + 1).trim() : "")
  const ds = dataSources?.find((d) => d.id === srcId || d.name === srcId)
  const resolved = resolvedTablesBySourceId?.get(ds?.id ?? srcId)
  if (resolved && resolved.length > 0) {
    const tbl = tblId
      ? findResolvedTableByIdOrName(resolved, tblId, ds)
      : resolved[0]
    return tbl ? tbl.rows : []
  }
  if (ds) {
    const staticTables = resolveStaticSourceTables(ds)
    if (staticTables.length > 0) {
      const tbl = tblId
        ? findResolvedTableByIdOrName(staticTables, tblId, ds)
        : staticTables[0]
      return tbl ? tbl.rows : []
    }
  }
  return []
}

/**
 * 山海鲸「数据筛选 -> 直接判断」单字段比较评估（支持 10 种比较运算符）。
 */
export function evaluateDirectJudgeRowFilter<T extends Record<string, unknown>>(
  rows: readonly T[],
  params: {
    field?: string
    operator?: string
    value?: string
  },
): T[] {
  const field = (params.field ?? "").trim()
  if (!field) return [...rows]
  const op = (params.operator ?? "eq").trim()
  const expectedStr = params.value ?? ""
  const expectedNum = Number(expectedStr)
  const expectedIsNum = expectedStr.trim() !== "" && Number.isFinite(expectedNum)

  return rows.filter((row) => {
    const raw = row[field]
    const isEmpty = raw === null || raw === undefined || String(raw).trim() === ""
    if (op === "empty" || op === "∅") return isEmpty
    if (op === "notEmpty" || op === "!∅") return !isEmpty

    const actualStr = raw === null || raw === undefined ? "" : String(raw)
    const actualNum = typeof raw === "number" ? raw : Number(actualStr)
    const bothNumeric = expectedIsNum && actualStr.trim() !== "" && Number.isFinite(actualNum)

    switch (op) {
      case "eq":
      case "=":
        return bothNumeric ? actualNum === expectedNum : actualStr === expectedStr
      case "neq":
      case "!=":
        return bothNumeric ? actualNum !== expectedNum : actualStr !== expectedStr
      case "gt":
      case ">":
        return bothNumeric ? actualNum > expectedNum : actualStr > expectedStr
      case "gte":
      case ">=":
        return bothNumeric ? actualNum >= expectedNum : actualStr >= expectedStr
      case "lt":
      case "<":
        return bothNumeric ? actualNum < expectedNum : actualStr < expectedStr
      case "lte":
      case "<=":
        return bothNumeric ? actualNum <= expectedNum : actualStr <= expectedStr
      case "contains":
      case "⊃":
        return actualStr.includes(expectedStr)
      case "notContains":
      case "!⊃":
        return !actualStr.includes(expectedStr)
      default:
        return true
    }
  })
}

export type ActiveLinkageSelection = {
  sourceLayerId: string
  sourceMode: "public" | "local"
  publicSourceId?: string
  publicTableId?: string
  categoryField?: string
  categoryValue: string
  seriesIndex?: number
  dataIndex?: number
  row?: Row
}

export type LayerChartResolution = {
  chartState: ChartState
  conditionContext: KitConditionContext
  linked?: number[]
  missingRequiredSlots: boolean
  resolvedRows: Row[]
}

export function evaluateLinkage(
  sourceRows: Row[],
  targetLayer: EditableLayer,
  selections: readonly ActiveLinkageSelection[],
  allLayers: readonly EditableLayer[],
): { rows: Row[]; linkedIndices: number[] } {
  const data = asRecord(targetLayer.chart?.data)
  const linkage = asRecord(data.linkage) as LinkageConfig
  if (linkage.receiveEnabled !== true || selections.length === 0) {
    return { rows: sourceRows, linkedIndices: sourceRows.map((_, i) => i) }
  }

  const targetSourceMode = data.sourceMode === "public" ? "public" : "local"
  const targetPublicSourceId = typeof data.publicSourceId === "string" ? data.publicSourceId : undefined
  const targetSchema = getChartFieldSchema(targetLayer)
  const targetChartInput = asRecord(data.chartInput)
  const targetColumns = asRecord(targetChartInput.columns)
  const targetFields = asRecord(data.tBarFields ?? data.chartFields)
  const targetCategoryCol = String(
    targetFields.category
    ?? targetColumns.name
    ?? targetSchema.slots[0]?.defaultColumn
    ?? "name",
  )

  return evaluateUniversalLinkage(
    targetLayer,
    sourceRows,
    selections,
    allLayers,
    {
      sourceMode: targetSourceMode,
      publicSourceId: targetPublicSourceId,
      targetCategoryCol,
    },
  )
}

type IndexedChartRow = { row: Row; sourceIndex: number }

function applyFilterConfig(
  rows: IndexedChartRow[],
  filterCfg: DataFilterConfig,
  context: KitConditionContext | undefined,
  fallbackCondId?: string,
  primarySourceId?: string,
  primaryTableId?: string,
  dataSources?: readonly DataSourceDef[],
  resolvedTablesBySourceId?: ReadonlyMap<string, readonly ResolvedTable[]>,
): IndexedChartRow[] {
  if (filterCfg.enabled === false) return rows
  const mode = filterCfg.mode ?? (fallbackCondId ? "condition" : "none")
  if (mode === "none") return rows
  if (mode === "rowIndex") {
    const idx = Math.max(1, Math.trunc(Number(filterCfg.rowIndex) || 1)) - 1
    return idx < rows.length ? [rows[idx]!] : []
  }
  if (mode === "limit") {
    const start = Math.max(1, Math.trunc(Number(filterCfg.startRow) || 1)) - 1
    const rawLimit = filterCfg.limitCount
    const parsedLimit = rawLimit === undefined || rawLimit === null ? Number.NaN : Number(rawLimit)
    const count = Number.isFinite(parsedLimit) ? Math.max(0, Math.trunc(parsedLimit)) : rows.length
    return rows.slice(start, start + count)
  }
  if (mode === "condition" && context) {
    const condId = filterCfg.conditionId ?? fallbackCondId ?? ""
    const cond = context.conditions.find((c) => c.id === condId)
    if (cond) {
      // A condition can depend on row position; unique copies also distinguish repeated references.
      const values = rows.map(({ row }) => ({ ...row }))
      const selected = new Set(filterConditionRows(values, sanitizeOutOfBoundsIndexForVendor(cond), context))
      return rows.filter((_, index) => selected.has(values[index]!))
    }
  }
  if (mode === "direct") {
    const rawDirectSrc = (filterCfg.directSourceId ?? "").trim()
    const colonIdx = rawDirectSrc.indexOf(":")
    const effDirectSrc = colonIdx > 0 && !filterCfg.directTableId ? rawDirectSrc.slice(0, colonIdx).trim() : rawDirectSrc
    const effDirectTbl = (filterCfg.directTableId ?? "").trim() || (colonIdx > 0 ? rawDirectSrc.slice(colonIdx + 1).trim() : "")
    const isCrossSource =
      Boolean(effDirectSrc) &&
      effDirectSrc !== "__current__" &&
      effDirectSrc !== "__self__" &&
      (effDirectSrc !== (primarySourceId ?? "") || (Boolean(effDirectTbl) && effDirectTbl !== (primaryTableId ?? "")))
    if (isCrossSource) {
      const extRows = resolveFilterSourceRows(
        effDirectSrc,
        effDirectTbl || undefined,
        dataSources,
        resolvedTablesBySourceId,
      )
      if (!extRows || extRows.length === 0) return []
      const matched = evaluateDirectJudgeRowFilter(extRows, {
        field: filterCfg.directField,
        operator: filterCfg.directOperator,
        value: filterCfg.directValue,
      })
      return matched.length > 0 ? rows : []
    }
    const values = rows.map(({ row }) => ({ ...row }))
    const selected = new Set(evaluateDirectJudgeRowFilter(values, {
      field: filterCfg.directField,
      operator: filterCfg.directOperator,
      value: filterCfg.directValue,
    }))
    return rows.filter((_, index) => selected.has(values[index]!))
  }
  return rows
}

/**
 * 通用数据筛选入口（Charts / Kits / Native Widgets / Map2D / Twin3D 四端共用）。
 * 支持 none / rowIndex / condition / limit (startRow + limitCount) / direct 五种模式。
 */
export function applyUniversalRowFilter(
  rows: readonly Row[],
  filterCfg: DataFilterConfig | undefined,
  context?: KitConditionContext,
  fallbackCondId?: string,
  sourceCtx?: {
    primarySourceId?: string
    primaryTableId?: string
    dataSources?: readonly DataSourceDef[]
    resolvedTablesBySourceId?: ReadonlyMap<string, readonly ResolvedTable[]>
  },
): Row[] {
  if (!filterCfg || rows.length === 0) return [...rows]
  const indexed = rows.map((row, sourceIndex) => ({ row, sourceIndex }))
  return applyFilterConfig(
    indexed,
    filterCfg,
    context,
    fallbackCondId,
    sourceCtx?.primarySourceId,
    sourceCtx?.primaryTableId,
    sourceCtx?.dataSources,
    sourceCtx?.resolvedTablesBySourceId,
  ).map((item) => item.row)
}

function applyAllFilterModes(
  rows: IndexedChartRow[],
  data: Row,
  context: KitConditionContext,
  sourceCtx?: {
    primarySourceId?: string
    primaryTableId?: string
    dataSources?: readonly DataSourceDef[]
    resolvedTablesBySourceId?: ReadonlyMap<string, readonly ResolvedTable[]>
  },
): IndexedChartRow[] {
  const filterCfg = asRecord(data.dataFilter) as DataFilterConfig
  const fallbackCondId = String(data.tBarFilter ?? data.chartInputFilter ?? "") || undefined
  return applyFilterConfig(
    rows,
    filterCfg,
    context,
    fallbackCondId,
    sourceCtx?.primarySourceId,
    sourceCtx?.primaryTableId,
    sourceCtx?.dataSources,
    sourceCtx?.resolvedTablesBySourceId,
  )
}

function detectMissingRequiredSlots(layer: EditableLayer, data: Row): boolean {
  const schema = getChartFieldSchema(layer)
  if (schema.isBehaviorRaw || schema.slots.length === 0) return false

  if (schema.storageMode === "tBarFields" && data.tBarFields) {
    const fields = asRecord(data.tBarFields)
    if (schema.slots.some((s) => s.key === "name" && s.required) && fields.category === "") return true
    if (schema.slots.some((s) => s.key === "value" && s.required) && Array.isArray(fields.values) && fields.values.length === 0) return true
    return false
  }
  if (schema.storageMode === "chartFields" && data.chartFields) {
    const fields = asRecord(data.chartFields)
    if (schema.slots.some((s) => s.key === "name" && s.required) && fields.category === "") return true
    const valuesArr = Array.isArray(fields.values) ? fields.values : undefined
    const separateValueSlots = schema.slots.filter((s) => s.key === "value" || s.key === "value2" || s.key === "value3")
    const hasSeparateValueSlots = schema.slots.some((s) => s.key === "value2" || s.key === "value3")
    if (hasSeparateValueSlots) {
      for (let i = 0; i < separateValueSlots.length; i++) {
        const slot = separateValueSlots[i]!
        if (!slot.required) continue
        if (valuesArr && (!valuesArr[i] || valuesArr[i] === "")) return true
      }
    } else if (schema.slots.some((s) => s.key === "value" && s.required) && valuesArr && valuesArr.length === 0) {
      return true
    }
    if (data.chartInput) {
      const cols = asRecord(asRecord(data.chartInput).columns)
      for (const slot of schema.slots) {
        if (!slot.required) continue
        if (slot.multi && slot.key === "value") {
          const hasAny = ["value", "value2", "value3", "value4"].some((k) => typeof cols[k] === "string" && cols[k] !== "")
          if (!hasAny && Object.hasOwn(cols, "value")) return true
        } else if (Object.hasOwn(cols, slot.key) && cols[slot.key] === "") {
          return true
        }
      }
    }
    return false
  }
  if (data.chartInput) {
    const cols = asRecord(asRecord(data.chartInput).columns)
    for (const slot of schema.slots) {
      if (!slot.required) continue
      if (slot.multi && slot.key === "value") {
        const hasAny = ["value", "value2", "value3", "value4"].some((k) => typeof cols[k] === "string" && cols[k] !== "")
        if (!hasAny && Object.hasOwn(cols, "value")) return true
      } else if (Object.hasOwn(cols, slot.key) && cols[slot.key] === "") {
        return true
      }
    }
  }
  return false
}

export function resolveLayerChartState(
  layer: EditableLayer,
  runtimeContext: {
    dataSources?: readonly DataSourceDef[]
    resolvedTablesBySourceId?: ReadonlyMap<string, ResolvedTable[]>
    dataConditions?: readonly ExtendedDataConditionDef[]
    projectParams?: readonly ProjectParamItem[]
    linkageSelections?: readonly ActiveLinkageSelection[]
    allLayers?: readonly EditableLayer[]
    rowCarouselTick?: number
  } = {},
): LayerChartResolution {
  const chartState = layer.chart!
  const data = withGradientBarDefaultAggregation(asRecord(chartState.data))
  const sourceMode = data.sourceMode === "public" || data.dataSourceMode === "public" ? "public" : "local"
  const rawPublicSourceId = typeof data.publicSourceId === "string" && data.publicSourceId ? data.publicSourceId : undefined
  const publicSourceId =
    sourceMode === "public"
      ? (rawPublicSourceId && (!runtimeContext.dataSources?.length || runtimeContext.dataSources.some((s) => s.id === rawPublicSourceId))
          ? rawPublicSourceId
          : (runtimeContext.dataSources?.[0]?.id ?? rawPublicSourceId))
      : undefined
  const publicTableId = typeof data.publicTableId === "string" ? data.publicTableId : undefined

  let baseRows: Row[] = Array.isArray(data.rows)
    ? data.rows.filter(isPlainRecord)
    : []

  if (sourceMode === "public" && publicSourceId) {
    const ds = runtimeContext.dataSources?.find((s) => s.id === publicSourceId)
    const tables = runtimeContext.resolvedTablesBySourceId?.get(publicSourceId)
    if (tables && tables.length > 0) {
      const table = findResolvedTableByIdOrName(tables, publicTableId, ds)
      if (table) {
        baseRows = table.rows
      } else if (publicTableId && ds) {
        // Explicit table missed in live cache (e.g. another sibling table arrived first):
        // fall back ONLY to that same table's own static definition, NEVER tables[0].
        const staticTables = resolveStaticSourceTables(ds)
        const staticMatch = findResolvedTableByIdOrName(staticTables, publicTableId, ds)
        baseRows = staticMatch ? staticMatch.rows : []
      } else {
        baseRows = []
      }
    } else if (ds) {
      const staticTables = resolveStaticSourceTables(ds)
      const table = findResolvedTableByIdOrName(staticTables, publicTableId, ds)
      baseRows = table ? table.rows : []
    }
  }

  const conditionContext = buildConditionContext({
    dataSources: runtimeContext.dataSources,
    resolvedTablesBySourceId: runtimeContext.resolvedTablesBySourceId,
    dataConditions: runtimeContext.dataConditions,
    projectParams: runtimeContext.projectParams,
    currentSourceId: sourceMode === "public" && publicSourceId
      ? (publicTableId ? `${publicSourceId}:${publicTableId}` : publicSourceId)
      : undefined,
  })

  const missingRequiredSlots = detectMissingRequiredSlots(layer, data)
  if (missingRequiredSlots) {
    return {
      chartState: {
        ...chartState,
        data: { ...data, rows: [] },
      },
      conditionContext,
      missingRequiredSlots: true,
      resolvedRows: [],
    }
  }

  // Linkage filtering
  const { rows: linkedRows, linkedIndices } = evaluateLinkage(
    baseRows,
    layer,
    runtimeContext.linkageSelections ?? [],
    runtimeContext.allLayers ?? [],
  )

  // All 4 filter modes (rowIndex & limit handled here; condition handled here if dataFilter.mode === "condition")
  const filteredRows = applyAllFilterModes(
    linkedRows.map((row, index) => ({
      row,
      sourceIndex: linkedIndices[index]!,
    })),
    data,
    conditionContext,
    {
      primarySourceId: publicSourceId,
      primaryTableId: typeof data.publicTableId === "string" ? data.publicTableId : undefined,
      dataSources: runtimeContext.dataSources,
      resolvedTablesBySourceId: runtimeContext.resolvedTablesBySourceId,
    },
  )
  let resolvedRows = filteredRows.map(({ row }) => row)
  let resolvedIndices = filteredRows.map(({ sourceIndex }) => sourceIndex)

  const schema = getChartFieldSchema(layer)
  const ci = asRecord(data.chartInput)
  const ciCols = asRecord(ci.columns)
  const ciSummaries = asRecord(ci.summaries)
  const fieldsObj = asRecord(
    schema.storageMode === "tBarFields"
      ? data.tBarFields
      : schema.storageMode === "chartFields"
      ? data.chartFields
      : undefined,
  )
  const fieldBindings = asRecord(data.fieldBindings)

  let dataOverrides: Row = {}

  // When bound to a public data source whose column names differ from the chart's default "name"/"value",
  // auto-map unmatched slots (unless the user explicitly cleared a slot to "") so live public data renders immediately.
  if (sourceMode === "public" && publicSourceId && resolvedRows.length > 0 && !schema.isBehaviorRaw) {
    const sampleKeys = Object.keys(resolvedRows[0]!).filter((k) => !k.startsWith("__"))
    if (sampleKeys.length > 0) {
      const hasExplicitCat =
        typeof fieldsObj.category === "string"
        || typeof ciCols.name === "string"
        || Array.isArray(fieldBindings.name)
      const currentCat =
        (typeof ciCols.name === "string" ? ciCols.name : undefined)
        ?? (typeof fieldsObj.category === "string" ? fieldsObj.category : undefined)
        ?? (Array.isArray(fieldBindings.name) ? String(asRecord(fieldBindings.name[0]).field ?? "") : undefined)
        ?? schema.slots.find((s) => s.key === "name")?.defaultColumn
        ?? "name"
      const catMatches = Boolean(currentCat && sampleKeys.includes(currentCat))
      const currentVal =
        (typeof ciCols.value === "string" ? ciCols.value : undefined)
        ?? (Array.isArray(fieldsObj.values) && typeof fieldsObj.values[0] === "string" ? String(fieldsObj.values[0]) : undefined)
        ?? (Array.isArray(fieldBindings.value) ? String(asRecord(fieldBindings.value[0]).field ?? "") : undefined)
        ?? schema.slots.find((s) => s.key === "value")?.defaultColumn
        ?? "value"
      const valMatches = Boolean(currentVal && sampleKeys.includes(currentVal))

      if ((!hasExplicitCat || (!catMatches && currentCat !== "")) || (!valMatches && currentVal !== "")) {
        const meta = inferColumnsMeta(resolvedRows)
        const nonNumCols = meta.columns.filter((c) => meta.columnTypes[c] !== "number")
        const rawNumCols = meta.columns.filter((c) => meta.columnTypes[c] === "number")
        const nonPkNumCols = rawNumCols.filter((c) => !/^_?id$/i.test(c))
        const numCols = nonPkNumCols.length > 0 ? nonPkNumCols : rawNumCols
        const inferredCat = catMatches
          ? currentCat
          : (["name", "category", "分类", "label", "title"].find((k) => sampleKeys.includes(k)) ?? nonNumCols[0] ?? sampleKeys[0]!)
        const inferredVals = valMatches
          ? [currentVal, ...numCols.filter((c) => c !== currentVal)].slice(0, 2)
          : (numCols.length > 0 ? numCols.slice(0, 2) : sampleKeys.filter((k) => k !== inferredCat).slice(0, 2))
        if (inferredVals.length === 0 && sampleKeys.length > 0) inferredVals.push(sampleKeys[0]!)

        // DEF-CHART-07: auto-map extended multi-dimension slots (source/target/start/end/min/max/x/ranges).
        const extendedCols: Record<string, string> = {}
        let nonNumCursor = 0
        let numCursor = 0
        for (const slot of schema.slots) {
          if (slot.key === "name" || slot.key === "value" || slot.key === "value2") continue
          const curBindingList = fieldBindings[slot.key]
          const curCol =
            (typeof ciCols[slot.key] === "string" ? String(ciCols[slot.key]) : undefined)
            ?? (Array.isArray(curBindingList) ? String(asRecord(curBindingList[0]).field ?? "") : undefined)
          if (curCol && sampleKeys.includes(curCol)) continue
          if (slot.defaultColumn && sampleKeys.includes(slot.defaultColumn)) {
            extendedCols[slot.key] = slot.defaultColumn
            continue
          }
          if (!slot.numeric) {
            const pool = nonNumCols.length > 0 ? nonNumCols : sampleKeys
            const pick = pool[nonNumCursor] ?? pool[nonNumCursor % pool.length]
            nonNumCursor += 1
            if (pick) extendedCols[slot.key] = pick
          } else {
            const pool = numCols.length > 0 ? numCols : sampleKeys.filter((k) => k !== inferredCat)
            const pick = pool[numCursor] ?? pool[0]
            numCursor += 1
            if (pick) extendedCols[slot.key] = pick
          }
        }

        const nextChartFields = { ...fieldsObj, category: inferredCat, values: inferredVals }
        const nextCiCols = {
          ...ciCols,
          ...extendedCols,
          ...(schema.slots.some((s) => s.key === "name") ? { name: inferredCat } : {}),
          ...(inferredVals[0] ? { value: inferredVals[0] } : {}),
          ...(inferredVals[1] ? { value2: inferredVals[1] } : {}),
        }
        dataOverrides = {
          ...dataOverrides,
          chartInput: { ...ci, columns: nextCiCols },
          ...(schema.storageMode === "tBarFields" ? { tBarFields: nextChartFields } : {}),
          ...(schema.storageMode === "chartFields" ? { chartFields: nextChartFields } : {}),
        }
      }
    }
  }

  const effectiveCi = dataOverrides.chartInput ? asRecord(dataOverrides.chartInput) : ci
  const effectiveCiCols = asRecord(effectiveCi.columns)
  const effectiveFieldsObj = asRecord(
    schema.storageMode === "tBarFields"
      ? (dataOverrides.tBarFields ?? data.tBarFields)
      : schema.storageMode === "chartFields"
      ? (dataOverrides.chartFields ?? data.chartFields)
      : undefined,
  )
  const boundCat = Array.isArray(fieldBindings.name) ? asRecord(fieldBindings.name[0]).field : undefined
  const boundSeries = Array.isArray(fieldBindings.series) ? asRecord(fieldBindings.series[0]).field : undefined
  const defaultCatSlot = schema.slots.find((s) => s.key === "name")?.defaultColumn

  const catCol =
    (typeof effectiveCiCols.name === "string" && effectiveCiCols.name) ||
    (typeof effectiveFieldsObj.category === "string" && effectiveFieldsObj.category) ||
    (typeof boundCat === "string" && boundCat) ||
    (defaultCatSlot ?? (resolvedRows.some((r) => Object.hasOwn(r, "name")) ? "name" : ""))

  const seriesCol =
    (typeof effectiveCi.series === "string" && effectiveCi.series) ||
    (typeof effectiveFieldsObj.series === "string" && effectiveFieldsObj.series) ||
    (typeof boundSeries === "string" && boundSeries) ||
    ""

  const resolveColForSlot = (slotKey: string): string => {
    if (typeof effectiveCiCols[slotKey] === "string" && effectiveCiCols[slotKey]) return String(effectiveCiCols[slotKey])
    if (slotKey === "value" && Array.isArray(effectiveFieldsObj.values) && typeof effectiveFieldsObj.values[0] === "string") {
      return String(effectiveFieldsObj.values[0])
    }
    if (slotKey.startsWith("value") && Array.isArray(effectiveFieldsObj.values)) {
      const idx = Number(slotKey.slice(5)) - 1
      if (Number.isInteger(idx) && idx >= 0 && typeof effectiveFieldsObj.values[idx] === "string") {
        return String(effectiveFieldsObj.values[idx])
      }
    }
    const slotArr = Array.isArray(fieldBindings[slotKey]) ? fieldBindings[slotKey] : undefined
    if (slotArr?.[0] && typeof asRecord(slotArr[0]).field === "string") {
      return String(asRecord(slotArr[0]).field)
    }
    if (resolvedRows.some((r) => Object.hasOwn(r, slotKey))) return slotKey
    return ""
  }

  // Sunburst flat id+parent -> children tree conversion, or nested children normalization
  const chartOpts = asRecord(data.chart)
  if (chartOpts.variant === "sunburst") {
    const idCol = typeof ciCols.id === "string" ? ciCols.id : ""
    const parentCol = typeof ciCols.parent === "string" ? ciCols.parent : ""
    const rawChildrenCol = typeof ciCols.children === "string" ? ciCols.children : ""
    const childrenCol = rawChildrenCol || resolveColForSlot("children") || "children"
    const valueCol = resolveColForSlot("value")
    const indexedRows: Row[] = resolvedRows.map((row, index) => ({ ...row, __chartSourceIndices: [resolvedIndices[index]!] }))
    if (idCol && parentCol && !indexedRows.some((r) => Array.isArray(r.children) || Array.isArray(r[childrenCol]))) {
      resolvedRows = buildSunburstTreeFromFlat(indexedRows, idCol, parentCol, catCol, valueCol)
    } else {
      resolvedRows = indexedRows.map((row) => normalizeSunburstNode(row, childrenCol, catCol, valueCol))
    }
    resolvedIndices = resolvedRows.map((row) => (row.__chartSourceIndices as number[])[0]!)
    if (!rawChildrenCol || rawChildrenCol !== "children") {
      const baseCi = dataOverrides.chartInput ? asRecord(dataOverrides.chartInput) : ci
      const baseCols = asRecord(baseCi.columns)
      dataOverrides = {
        ...dataOverrides,
        chartInput: {
          ...baseCi,
          columns: {
            ...baseCols,
            children: "children",
          },
        },
      }
    }
  }

  // Row carousel aggregation when enabled and explicitly stepped in runtime
  if (
    data.tBarRowCarousel === true &&
    typeof runtimeContext.rowCarouselTick === "number" &&
    Number.isFinite(runtimeContext.rowCarouselTick) &&
    resolvedRows.length > 1
  ) {
    const len = resolvedRows.length
    const idx = ((Math.trunc(runtimeContext.rowCarouselTick) % len) + len) % len
    resolvedRows = [resolvedRows[idx]!]
    resolvedIndices = [resolvedIndices[idx]!]
  }

  // Apply numeric aggregation across all storage modes when summaries are configured
  const activeSummaryByCol = new Map<string, string>()
  for (const [slotKey, mode] of Object.entries(ciSummaries)) {
    if (typeof mode === "string" && mode && mode !== "none") {
      const colName = resolveColForSlot(slotKey)
      if (colName) activeSummaryByCol.set(colName, mode)
    }
  }
  const fieldValues = Array.isArray(fieldsObj.values) ? (fieldsObj.values as unknown[]) : []
  if (Array.isArray(fieldsObj.summaries) && fieldValues.length > 0) {
    fieldsObj.summaries.forEach((mode, idx) => {
      const colRaw = fieldValues[idx]
      if (typeof mode === "string" && mode && mode !== "none" && typeof colRaw === "string" && colRaw) {
        if (!activeSummaryByCol.has(colRaw)) {
          activeSummaryByCol.set(colRaw, mode)
        }
      }
    })
  }

  if (catCol && activeSummaryByCol.size > 0 && resolvedRows.length > 0) {
    const grouped = new Map<string, { first: Row; sourceIndex: number; buckets: Record<string, number[]> }>()
    for (const [index, row] of resolvedRows.entries()) {
      const cat = String(row[catCol] ?? "")
      const ser = seriesCol ? String(row[seriesCol] ?? "") : ""
      const groupKey = seriesCol ? `${cat}\u0000${ser}` : cat
      let group = grouped.get(groupKey)
      if (!group) {
        group = { first: row, sourceIndex: resolvedIndices[index]!, buckets: {} }
        grouped.set(groupKey, group)
      }
      for (const [colName, mode] of activeSummaryByCol.entries()) {
        const val = row[colName]
        const bucket = group.buckets[colName] ?? []
        if (mode === "count") {
          if (val !== null && val !== undefined && val !== "") bucket.push(1)
        } else {
          const n = Number(val)
          if (val !== null && val !== undefined && val !== "" && Number.isFinite(n)) bucket.push(n)
        }
        group.buckets[colName] = bucket
      }
    }
    const groups = [...grouped.values()]
    resolvedRows = groups.map(({ first, buckets }) => {
      const out: Row = { ...first }
      for (const [colName, mode] of activeSummaryByCol.entries()) {
        const list = buckets[colName] ?? []
        out[colName] = list.length ? aggregateNumericValues(list, mode) : mode === "count" ? 0 : first[colName]
      }
      return out
    })
    resolvedIndices = groups.map(({ sourceIndex }) => sourceIndex)

    // Prevent non-idempotent "count" from being re-counted to 1 by bindColumnChart/bindTGroupedBar/bindChartInput
    if ([...activeSummaryByCol.values()].includes("count")) {
      if (data.chartInput) {
        const nextSummaries: Record<string, string> = {}
        for (const [k, v] of Object.entries(ciSummaries)) {
          nextSummaries[k] = v === "count" ? "none" : String(v)
        }
        const baseCi = dataOverrides.chartInput ? asRecord(dataOverrides.chartInput) : ci
        dataOverrides = { ...dataOverrides, chartInput: { ...baseCi, summaries: nextSummaries } }
      }
      if (schema.storageMode === "tBarFields" && data.tBarFields) {
        const rawArr = Array.isArray(fieldsObj.summaries) ? fieldsObj.summaries : []
        dataOverrides = {
          ...dataOverrides,
          tBarFields: { ...fieldsObj, summaries: rawArr.map((m) => (m === "count" ? "none" : m)) },
        }
      }
      if (schema.storageMode === "chartFields" && data.chartFields) {
        const rawArr = Array.isArray(fieldsObj.summaries) ? fieldsObj.summaries : []
        dataOverrides = {
          ...dataOverrides,
          chartFields: { ...fieldsObj, summaries: rawArr.map((m) => (m === "count" ? "none" : m)) },
        }
      }
    }
  }

  // Apply data.sort (or tBarSort/chartInputSort fallback) across all 16 chart categories
  const sortObj = asRecord(data.sort)
  const sortOrder =
    sortObj.order === "asc" || sortObj.order === "desc"
      ? sortObj.order
      : data.tBarSort === "asc" || data.tBarSort === "desc"
      ? String(data.tBarSort)
      : data.chartInputSort === "asc" || data.chartInputSort === "desc"
      ? String(data.chartInputSort)
      : "none"

  if (sortOrder === "asc" || sortOrder === "desc") {
    const rawSortField =
      (typeof sortObj.field === "string" && sortObj.field) ||
      (typeof data.tBarSortBy === "string" && data.tBarSortBy) ||
      (typeof data.chartInputSortBy === "string" && data.chartInputSortBy) ||
      "value"
    if (resolvedRows.length > 1) {
      const direction = sortOrder === "asc" ? 1 : -1
      const isSumSort = rawSortField === "sum" && !resolvedRows.some((r) => Object.hasOwn(r, "sum"))
      const sumCols = (() => {
        const cols = new Set<string>()
        for (const k of ["value", "value2", "value3", "value4", "rightValue"]) {
          const mapped = resolveColForSlot(k)
          if (mapped) cols.add(mapped)
        }
        if (cols.size === 0) {
          for (const k of ["value", "value2", "value3"]) cols.add(k)
        }
        return [...cols]
      })()
      const sortKey = resolvedRows.some((r) => Object.hasOwn(r, rawSortField))
        ? rawSortField
        : rawSortField === "name"
        ? catCol || "name"
        : resolveColForSlot(rawSortField) || rawSortField

      const rowNum = (val: unknown): number | null => {
        if (val === null || val === undefined || val === "") return null
        const n = Number(val)
        return Number.isFinite(n) ? n : null
      }

      const sortedRows = resolvedRows.map((row, index) => ({ row, sourceIndex: resolvedIndices[index]! }))
      sortedRows.sort(({ row: a }, { row: b }) => {
        if (isSumSort) {
          const sa = sumCols.reduce((acc, k) => acc + (rowNum(a[k]) ?? 0), 0)
          const sb = sumCols.reduce((acc, k) => acc + (rowNum(b[k]) ?? 0), 0)
          return direction * (sa - sb)
        }
        const va = a[sortKey]
        const vb = b[sortKey]
        const na = rowNum(va)
        const nb = rowNum(vb)
        if (na !== null && nb !== null) {
          return direction * (na - nb)
        }
        return direction * String(va ?? "").localeCompare(String(vb ?? ""), "zh-CN", { numeric: true })
      })
      resolvedRows = sortedRows.map(({ row }) => row)
      resolvedIndices = sortedRows.map(({ sourceIndex }) => sourceIndex)
    }

    // 排序后数据筛选（山海鲸 v4.7.14：排序 -> 排序后数据筛选，单行数据同样生效）
    const postFilterCfg = asRecord(sortObj.postFilter) as DataFilterConfig
    if (sortObj.postFilterEnabled === true && postFilterCfg.mode && postFilterCfg.mode !== "none") {
      const postFiltered = applyFilterConfig(
        resolvedRows.map((row, index) => ({ row, sourceIndex: resolvedIndices[index]! })),
        { ...postFilterCfg, enabled: true },
        conditionContext,
      )
      resolvedRows = postFiltered.map(({ row }) => row)
      resolvedIndices = postFiltered.map(({ sourceIndex }) => sourceIndex)
    }

    // If sort was on a raw column not directly addressable by bind* slot keys, prevent bind* from re-sorting by "value"
    const standardSortKeys = new Set(["name", "sum", "value", "value2", "value3", "rightValue"])
    if (!standardSortKeys.has(rawSortField)) {
      dataOverrides = {
        ...dataOverrides,
        tBarSort: "none",
        chartInputSort: "none",
      }
    }
  }

  // DEF-BOARD-17: highlight matching bars/slices on target chart when receiving `activeSelectionTransfer`
  // (never removes rows — selection transfer highlights only, unlike data linkage).
  const activeSelTransfer = layer.widgetConfig?.activeSelectionTransfer
  if (activeSelTransfer && typeof activeSelTransfer === "object" && resolvedRows.length > 0) {
    const selEntries = Object.entries(activeSelTransfer as Record<string, unknown>).filter(
      ([k, v]) => !k.startsWith("__") && v !== undefined && v !== null && String(v).trim() !== "",
    )
    if (selEntries.length > 0) {
      const selPassRec = asRecord(data.selectionPass)
      const selFields = [
        ...(Array.isArray(layer.widgetConfig?.selectionFields) ? layer.widgetConfig.selectionFields : []),
        ...(typeof selPassRec.field === "string" && selPassRec.field.trim() ? [selPassRec.field.trim()] : []),
      ]
      const matchedRows: number[] = []
      resolvedRows.forEach((row, idx) => {
        const hit = selEntries.some(([k, v]) => {
          const valStr = String(v)
          if (Object.prototype.hasOwnProperty.call(row, k)) {
            return String(row[k] ?? "") === valStr
          }
          if (selFields.length > 0) {
            return selFields.some(
              (sf) => Object.prototype.hasOwnProperty.call(row, sf) && String(row[sf] ?? "") === valStr,
            )
          }
          return String(row.name ?? row.label ?? "") === valStr
        })
        if (hit) matchedRows.push(idx)
      })
      if (matchedRows.length > 0) {
        const existingChartOpts = asRecord(dataOverrides.chart ?? data.chart)
        const existingColorConds = Array.isArray(existingChartOpts.colorConditions)
          ? existingChartOpts.colorConditions
          : Array.isArray(data.colorConditions)
            ? data.colorConditions
            : []
        const rawHighlight =
          (typeof layer.widgetConfig?.selectionHighlightColor === "string" &&
            layer.widgetConfig.selectionHighlightColor.trim()) ||
          (typeof selPassRec.highlightColor === "string" && selPassRec.highlightColor.trim()) ||
          "#38bdf8ff"
        const highlightColor =
          /^#[\da-f]{6}$/i.test(rawHighlight) ? `${rawHighlight}ff` : rawHighlight
        dataOverrides = {
          ...dataOverrides,
          chart: {
            ...existingChartOpts,
            colorConditionsEnabled: true,
            colorConditions: [
              ...existingColorConds,
              {
                series: -1,
                color: highlightColor,
                borderColor: "#ffffffff",
                matchedRows,
              },
            ],
          },
        }
      }
    }
  }

  return {
    chartState: {
      ...chartState,
      data: {
        ...data,
        ...dataOverrides,
        rows: resolvedRows,
      },
    },
    conditionContext,
    linked: resolvedIndices,
    missingRequiredSlots: false,
    resolvedRows,
  }
}

export type ChartSlotBindingItem = {
  field: string
  alias?: string
  aggregation?: "sum" | "none" | "avg" | "max" | "min" | "count"
}

export function buildChartBindingsPatch(
  chartData: Record<string, unknown>,
  schema: ChartFieldSchemaResult,
  nextBindings: Record<string, ChartSlotBindingItem[]>,
  reorderedValueIndices?: number[],
): Record<string, unknown> {
  const nextColNames: Record<string, string> = { ...(asRecord(chartData.chartColumnNames) as Record<string, string>) }
  const nextInputCols: Record<string, string> = { ...(asRecord(asRecord(chartData.chartInput).columns) as Record<string, string>) }
  const nextSummaries: Record<string, string> = { ...(asRecord(asRecord(chartData.chartInput).summaries) as Record<string, string>) }

  const valueKeys = new Set([...Object.keys(nextColNames), ...Object.keys(nextInputCols), ...Object.keys(nextSummaries)]
    .filter((key) => /^value(?:[2-9]|[1-9]\d+)?$/.test(key)))
  for (const k of valueKeys) {
    delete nextColNames[k]
    delete nextInputCols[k]
    delete nextSummaries[k]
  }

  for (const slot of schema.slots) {
    const list = nextBindings[slot.key] ?? []
    if (slot.key === "value") {
      if (list.length === 0) {
        nextInputCols.value = ""
      } else {
        list.forEach((b, idx) => {
          const key = idx === 0 ? "value" : `value${idx + 1}`
          nextColNames[key] = b.alias || b.field
          nextInputCols[key] = b.field
          if (b.aggregation && b.aggregation !== "none") {
            nextSummaries[key] = b.aggregation
          } else {
            delete nextSummaries[key]
          }
        })
      }
    } else if (slot.key === "nodes") {
      nextInputCols.nodes = list.map((b) => b.field).join(",")
      if (list[0]) {
        nextColNames.source = list[0].alias || list[0].field
        nextInputCols.source = list[0].field
      } else {
        delete nextColNames.source
        nextInputCols.source = ""
      }
      if (list[1]) {
        nextColNames.target = list[1].alias || list[1].field
        nextInputCols.target = list[1].field
      } else {
        delete nextColNames.target
        nextInputCols.target = ""
      }
    } else if (list[0]) {
      nextColNames[slot.key] = list[0].alias || list[0].field
      nextInputCols[slot.key] = list[0].field
      if (list[0].aggregation && list[0].aggregation !== "none") {
        nextSummaries[slot.key] = list[0].aggregation
      } else {
        delete nextSummaries[slot.key]
      }
    } else if (
      !(
        (slot.key === "value2" || slot.key === "value3" || slot.key === "value4") &&
        Object.hasOwn(nextInputCols, slot.key)
      )
    ) {
      delete nextColNames[slot.key]
      nextInputCols[slot.key] = ""
      delete nextSummaries[slot.key]
    }
  }

  if (
    schema.storageMode === "chartInput" &&
    schema.slots.some((s) => s.key === "value3") &&
    (nextBindings.value?.length ?? 0) <= 1 &&
    !Object.hasOwn(nextInputCols, "value2")
  ) {
    nextInputCols.value2 = ""
  }

  for (const [k, v] of Object.entries(nextSummaries)) {
    if (!v || v === "none") delete nextSummaries[k]
  }

  const categoryField = nextBindings.name?.[0]?.field ?? ""
  const separateValueSlots = schema.slots.filter((s) => s.key === "value" || s.key === "value2" || s.key === "value3")
  const hasSeparateValueSlots = schema.slots.some((s) => s.key === "value2" || s.key === "value3")
  let valueFields: string[]
  let valueSummaries: string[]
  if (hasSeparateValueSlots) {
    const entries = separateValueSlots.map((slot) => {
      const b = (nextBindings[slot.key] ?? [])[0]
      return {
        required: slot.required,
        field: b?.field ?? "",
        summary: b?.aggregation ?? "none",
      }
    })
    while (
      entries.length > 0 &&
      !entries[entries.length - 1]!.field &&
      (!entries[entries.length - 1]!.required || entries.every((e) => !e.field))
    ) {
      entries.pop()
    }
    valueFields = entries.map((e) => e.field)
    valueSummaries = entries.map((e) => e.summary)
  } else {
    const valueBindings = nextBindings.value ?? []
    valueFields = valueBindings.map((b) => b.field)
    valueSummaries = valueBindings.map((b) => b.aggregation ?? "none")
  }
  const seriesField = nextBindings.series?.[0]?.field ?? ""

  const tBarFieldsPatch = schema.storageMode === "tBarFields"
    ? {
        tBarFields: { category: categoryField, values: valueFields, series: seriesField, summaries: valueSummaries },
        tBarColumnNames: nextColNames,
      }
    : schema.storageMode === "chartFields"
    ? {
        chartFields: { category: categoryField, values: valueFields, series: seriesField, summaries: valueSummaries },
      }
    : {}

  const nextChartOpts = { ...asRecord(chartData.chart) }
  if (reorderedValueIndices && reorderedValueIndices.length > 0) {
    const oldColors = Array.isArray(nextChartOpts.colors) ? [...(nextChartOpts.colors as unknown[])] : []
    if (oldColors.length > 0) {
      nextChartOpts.colors = reorderedValueIndices.map((oldIdx, newIdx) => oldColors[oldIdx] ?? oldColors[newIdx] ?? "#1087e4")
    }
    const oldStyles = Array.isArray(nextChartOpts.seriesStyles) ? [...(nextChartOpts.seriesStyles as unknown[])] : []
    if (oldStyles.length > 0) {
      nextChartOpts.seriesStyles = reorderedValueIndices.map((oldIdx) => oldStyles[oldIdx] ?? {})
    }
  }

  const nextChartInput: Record<string, unknown> = {
    ...asRecord(chartData.chartInput),
    columns: nextInputCols,
    summaries: nextSummaries,
  }
  if (seriesField) nextChartInput.series = seriesField
  else delete nextChartInput.series

  return {
    fieldBindings: nextBindings,
    chartColumnNames: nextColNames,
    chartInput: nextChartInput,
    ...tBarFieldsPatch,
    chart: nextChartOpts,
  }
}

export type ChartSortExtra = {
  postFilterEnabled?: boolean
  postFilter?: DataFilterConfig
}

export function buildChartSortPatch(
  slotBindings: Record<string, ChartSlotBindingItem[]>,
  field: string | undefined,
  order: "none" | "asc" | "desc",
  extra?: ChartSortExtra,
): Record<string, unknown> {
  const sortField = field ?? "value"
  let mappedSortBy = sortField
  if (slotBindings.name?.some((b) => b.field === sortField)) mappedSortBy = "name"
  else if (slotBindings.value?.[0]?.field === sortField) mappedSortBy = "value"
  else if (slotBindings.value2?.[0]?.field === sortField || slotBindings.value?.[1]?.field === sortField) mappedSortBy = "value2"
  else if (slotBindings.value3?.[0]?.field === sortField || slotBindings.value?.[2]?.field === sortField) mappedSortBy = "value3"
  else if (slotBindings.rightValue?.[0]?.field === sortField) mappedSortBy = "rightValue"
  return {
    sort: {
      field: sortField,
      order,
      ...(extra?.postFilterEnabled !== undefined ? { postFilterEnabled: extra.postFilterEnabled } : {}),
      ...(extra?.postFilter !== undefined ? { postFilter: extra.postFilter } : {}),
    },
    chartInputSort: order,
    chartInputSortBy: mappedSortBy,
    tBarSort: order,
    tBarSortBy: mappedSortBy,
  }
}

export function renameChartColumnData(
  chartData: Record<string, unknown>,
  schema: ChartFieldSchemaResult,
  slotBindings: Record<string, ChartSlotBindingItem[]>,
  oldName: string,
  nextName: string,
): Record<string, unknown> {
  const rows = Array.isArray(chartData.rows) ? chartData.rows.filter(isPlainRecord) : []
  const nextRows = rows.map((r) => {
    const copy: Record<string, unknown> = {}
    for (const [k, v] of Object.entries(r)) {
      copy[k === oldName ? nextName : k] = v
    }
    return copy
  })
  const nextTypes = { ...(asRecord(chartData.columnTypes) as Record<string, ColumnDataType>) }
  if (nextTypes[oldName]) {
    nextTypes[nextName] = nextTypes[oldName]!
    delete nextTypes[oldName]
  }
  const nextBindings: Record<string, ChartSlotBindingItem[]> = {}
  for (const [sid, list] of Object.entries(slotBindings)) {
    nextBindings[sid] = list.map((b) => (b.field === oldName ? { ...b, field: nextName } : b))
  }
  const sortObj = asRecord(chartData.sort)
  const rawPostFilter = sortObj.postFilter ? (asRecord(sortObj.postFilter) as DataFilterConfig) : undefined
  const renamedPostFilter =
    rawPostFilter && rawPostFilter.directField === oldName
      ? { ...rawPostFilter, directField: nextName }
      : rawPostFilter
  const sortExtra: ChartSortExtra | undefined =
    sortObj.postFilterEnabled !== undefined || renamedPostFilter !== undefined
      ? {
          ...(sortObj.postFilterEnabled !== undefined ? { postFilterEnabled: Boolean(sortObj.postFilterEnabled) } : {}),
          ...(renamedPostFilter !== undefined ? { postFilter: renamedPostFilter } : {}),
        }
      : undefined
  const sortPatch =
    sortObj.field === oldName || (rawPostFilter && rawPostFilter.directField === oldName)
      ? buildChartSortPatch(
          nextBindings,
          sortObj.field === oldName ? nextName : (sortObj.field as string | undefined),
          (sortObj.order as "none" | "asc" | "desc") ?? "none",
          sortExtra,
        )
      : {}
  const rawDataFilter = chartData.dataFilter ? (asRecord(chartData.dataFilter) as DataFilterConfig) : undefined
  const dataFilterPatch =
    rawDataFilter && rawDataFilter.directField === oldName
      ? { dataFilter: { ...rawDataFilter, directField: nextName } }
      : {}
  return {
    rows: nextRows,
    columnTypes: nextTypes,
    ...buildChartBindingsPatch(chartData, schema, nextBindings),
    ...sortPatch,
    ...dataFilterPatch,
  }
}

export function deleteChartColumnData(
  chartData: Record<string, unknown>,
  schema: ChartFieldSchemaResult,
  slotBindings: Record<string, ChartSlotBindingItem[]>,
  colName: string,
): Record<string, unknown> {
  const rows = Array.isArray(chartData.rows) ? chartData.rows.filter(isPlainRecord) : []
  const nextRows = rows.map((r) => {
    const copy = { ...r }
    delete copy[colName]
    return copy
  })
  const nextTypes = { ...(asRecord(chartData.columnTypes) as Record<string, ColumnDataType>) }
  delete nextTypes[colName]
  const nextBindings: Record<string, ChartSlotBindingItem[]> = {}
  for (const [sid, list] of Object.entries(slotBindings)) {
    nextBindings[sid] = list.filter((b) => b.field !== colName)
  }
  const sortObj = asRecord(chartData.sort)
  const deletedBoundSlot = Object.entries(slotBindings).find(([, list]) => list.some((b) => b.field === colName))?.[0]
  const deletedMappedKey =
    deletedBoundSlot === "name"
      ? "name"
      : deletedBoundSlot === "value" && slotBindings.value?.[0]?.field === colName
      ? "value"
      : deletedBoundSlot === "value" && slotBindings.value?.[1]?.field === colName
      ? "value2"
      : deletedBoundSlot === "value" && slotBindings.value?.[2]?.field === colName
      ? "value3"
      : deletedBoundSlot
  const matchesSort =
    sortObj.field === colName ||
    chartData.chartInputSortBy === colName ||
    chartData.tBarSortBy === colName ||
    (Boolean(deletedMappedKey) &&
      !sortObj.field &&
      (chartData.chartInputSortBy === deletedMappedKey || chartData.tBarSortBy === deletedMappedKey))
  const rawPostFilter = sortObj.postFilter ? (asRecord(sortObj.postFilter) as DataFilterConfig) : undefined
  const clearSortPatch = matchesSort
    ? {
        sort: undefined,
        chartInputSort: "none",
        chartInputSortBy: undefined,
        tBarSort: "none",
        tBarSortBy: undefined,
      }
    : rawPostFilter && rawPostFilter.directField === colName
      ? {
          sort: {
            ...sortObj,
            postFilter: { ...rawPostFilter, directField: undefined },
          },
        }
      : {}
  const rawDataFilter = chartData.dataFilter ? (asRecord(chartData.dataFilter) as DataFilterConfig) : undefined
  const clearDataFilterPatch =
    rawDataFilter && rawDataFilter.directField === colName
      ? { dataFilter: { ...rawDataFilter, directField: undefined } }
      : {}
  return {
    rows: nextRows,
    columnTypes: nextTypes,
    ...buildChartBindingsPatch(chartData, schema, nextBindings),
    ...clearSortPatch,
    ...clearDataFilterPatch,
  }
}

const STATE_LAYER_STYLE_KEYS = [
  "hidden",
  "opacity",
  "center",
  "size",
  "rotation",
  "rotateX",
  "rotateY",
  "color",
  "fontSize",
  "borderColor",
  "borderWidth",
  "borderRadius",
  "borderStyle",
  "panelBackground",
  "panelBackgroundImage",
  "panelBackgroundFillMode",
  "panelBackgroundBlur",
] as const

const STATE_WIDGET_META_KEYS = new Set([
  "componentStates",
  "activeComponentStateId",
  "stateConfigs",
  "stateOverrides",
  "lockedSections",
  "tBarScripts",
])

function stripStateWidgetMeta(
  wc: Record<string, unknown> | undefined,
): Record<string, unknown> {
  if (!wc) return {}
  const out: Record<string, unknown> = {}
  for (const [k, v] of Object.entries(wc)) {
    if (!STATE_WIDGET_META_KEYS.has(k)) out[k] = v
  }
  return out
}

function shallowValueEqual(a: unknown, b: unknown): boolean {
  if (a === b) return true
  if (a === null || b === null || typeof a !== "object" || typeof b !== "object") return false
  try {
    return JSON.stringify(a) === JSON.stringify(b)
  } catch {
    return false
  }
}

export function resolveStateLayer(layer: EditableLayer, stateMode: string): EditableLayer {
  if (!stateMode || stateMode === "default") return layer
  const overridesMap = layer.chart
    ? ((layer.chart.data as Record<string, unknown>).stateOverrides as Record<string, Record<string, unknown>> | undefined)
    : ((layer.widgetConfig as Record<string, unknown> | undefined)?.stateOverrides as Record<string, Record<string, unknown>> | undefined)
  const ov = overridesMap?.[stateMode]
  const kitNativeStateOpts =
    layer.kit?.source?.statesOptions &&
    typeof layer.kit.source.statesOptions[stateMode] === "object" &&
    layer.kit.source.statesOptions[stateMode] !== null
      ? (layer.kit.source.statesOptions[stateMode] as Record<string, unknown>)
      : undefined
  if (!ov && !kitNativeStateOpts) return layer
  const safeOv = ov ?? {}
  const chartOv = safeOv.chart && typeof safeOv.chart === "object" ? (safeOv.chart as Record<string, unknown>) : undefined
  const chartDataOv =
    safeOv.chartData && typeof safeOv.chartData === "object" ? (safeOv.chartData as Record<string, unknown>) : undefined
  const kitOv =
    safeOv.kit && typeof safeOv.kit === "object" ? (safeOv.kit as Record<string, unknown>) : undefined
  const wcOv =
    safeOv.widgetConfig && typeof safeOv.widgetConfig === "object"
      ? (safeOv.widgetConfig as Record<string, unknown>)
      : undefined
  const controlOv =
    safeOv.control && typeof safeOv.control === "object" ? (safeOv.control as Record<string, unknown>) : undefined
  const mediaOv =
    safeOv.media && typeof safeOv.media === "object" ? (safeOv.media as Record<string, unknown>) : undefined
  const twinSceneOv =
    Object.hasOwn(safeOv, "twinScene") && safeOv.twinScene && typeof safeOv.twinScene === "object"
      ? (safeOv.twinScene as EditableLayer["twinScene"])
      : undefined
  return {
    ...layer,
    ...(Object.hasOwn(safeOv, "hidden") && typeof safeOv.hidden === "boolean" ? { hidden: safeOv.hidden } : {}),
    ...(Object.hasOwn(safeOv, "opacity") && typeof safeOv.opacity === "number" ? { opacity: safeOv.opacity } : {}),
    ...(Object.hasOwn(safeOv, "center") && Array.isArray(safeOv.center) ? { center: safeOv.center as Vector } : {}),
    ...(Object.hasOwn(safeOv, "size") && Array.isArray(safeOv.size) ? { size: safeOv.size as Vector } : {}),
    ...(Object.hasOwn(safeOv, "rotation") && typeof safeOv.rotation === "number" ? { rotation: safeOv.rotation } : {}),
    ...(Object.hasOwn(safeOv, "rotateX") && typeof safeOv.rotateX === "number" ? { rotateX: safeOv.rotateX } : {}),
    ...(Object.hasOwn(safeOv, "rotateY") && typeof safeOv.rotateY === "number" ? { rotateY: safeOv.rotateY } : {}),
    ...(Object.hasOwn(safeOv, "color") && Array.isArray(safeOv.color) ? { color: safeOv.color as Vector } : {}),
    ...(Object.hasOwn(safeOv, "fontSize") && typeof safeOv.fontSize === "number" ? { fontSize: safeOv.fontSize } : {}),
    ...(Object.hasOwn(safeOv, "borderColor") ? { borderColor: safeOv.borderColor as string | null } : {}),
    ...(Object.hasOwn(safeOv, "borderWidth") && typeof safeOv.borderWidth === "number" ? { borderWidth: safeOv.borderWidth } : {}),
    ...(Object.hasOwn(safeOv, "borderRadius") && typeof safeOv.borderRadius === "number" ? { borderRadius: safeOv.borderRadius } : {}),
    ...(Object.hasOwn(safeOv, "borderStyle") ? { borderStyle: safeOv.borderStyle as EditableLayer["borderStyle"] } : {}),
    ...(Object.hasOwn(safeOv, "panelBackground") ? { panelBackground: safeOv.panelBackground as string | null } : {}),
    ...(Object.hasOwn(safeOv, "panelBackgroundImage") ? { panelBackgroundImage: safeOv.panelBackgroundImage as string } : {}),
    ...(Object.hasOwn(safeOv, "panelBackgroundFillMode")
      ? { panelBackgroundFillMode: safeOv.panelBackgroundFillMode as EditableLayer["panelBackgroundFillMode"] }
      : {}),
    ...(Object.hasOwn(safeOv, "panelBackgroundBlur") && typeof safeOv.panelBackgroundBlur === "number"
      ? { panelBackgroundBlur: safeOv.panelBackgroundBlur }
      : {}),
    ...(twinSceneOv ? { twinScene: twinSceneOv } : {}),
    ...(wcOv
      ? {
          widgetConfig: {
            ...(layer.widgetConfig as Record<string, unknown> | undefined),
            ...stripStateWidgetMeta(wcOv),
          } as EditableLayer["widgetConfig"],
        }
      : {}),
    ...(layer.control && controlOv
      ? {
          control: {
            ...layer.control,
            ...controlOv,
          } as EditableLayer["control"],
        }
      : {}),
    ...(layer.media && mediaOv
      ? {
          media: {
            ...layer.media,
            ...mediaOv,
          } as EditableLayer["media"],
        }
      : {}),
    ...(layer.kit && (kitOv || kitNativeStateOpts)
      ? {
          kit: {
            ...layer.kit,
            activeStateId: stateMode,
            ...(kitOv?.publicSourceId !== undefined ? { publicSourceId: kitOv.publicSourceId } : {}),
            ...(kitOv?.options && typeof kitOv.options === "object"
              ? {
                  options: {
                    ...((layer.kit as unknown as Record<string, unknown>).options as Record<string, unknown> | undefined),
                    ...(kitOv.options as Record<string, unknown>),
                  },
                }
              : {}),
            source: {
              ...layer.kit.source,
              ...(kitOv?.sourceData && typeof kitOv.sourceData === "object"
                ? {
                    data: {
                      ...(layer.kit.source.data as Record<string, unknown> | undefined),
                      ...(kitOv.sourceData as Record<string, unknown>),
                    },
                  }
                : {}),
              ...(kitNativeStateOpts || (kitOv?.sourceOptions && typeof kitOv.sourceOptions === "object")
                ? {
                    options: {
                      ...(layer.kit.source.options as Record<string, unknown> | undefined),
                      ...kitNativeStateOpts,
                      ...(kitOv?.sourceOptions && typeof kitOv.sourceOptions === "object"
                        ? (kitOv.sourceOptions as Record<string, unknown>)
                        : {}),
                    },
                  }
                : {}),
            },
          } as EditableLayer["kit"],
        }
      : {}),
    ...(layer.chart && (chartOv || chartDataOv)
      ? {
          chart: {
            ...layer.chart,
            data: {
              ...layer.chart.data,
              ...chartDataOv,
              ...(chartOv
                ? { chart: { ...(layer.chart.data.chart as Record<string, unknown> | undefined), ...chartOv } }
                : {}),
            },
          },
        }
      : {}),
  }
}

export function applyStateAwareLayerPatch(
  layer: EditableLayer,
  stateMode: string,
  patch: Partial<Omit<EditableLayer, "id">>,
  options?: { syncGeometryAcrossStates?: boolean },
): Partial<Omit<EditableLayer, "id">> {
  if (!stateMode || stateMode === "default") return patch
  if (patch.interactions !== undefined) {
    return { interactions: patch.interactions }
  }

  // When a component's 大小&位置 section is state-locked (ShanHaiBi default),
  // geometry edits sync to the base layer across all states rather than isolating per-state.
  const syncGeom = options?.syncGeometryAcrossStates === true
  const GEOM_KEYS = new Set(["center", "size", "rotation"])
  const syncedGeomPatch: Partial<Omit<EditableLayer, "id">> = {}
  const effectivePatch: Partial<Omit<EditableLayer, "id">> = { ...patch }
  if (syncGeom) {
    for (const key of ["center", "size", "rotation"] as const) {
      if (Object.hasOwn(effectivePatch, key)) {
        ;(syncedGeomPatch as Record<string, unknown>)[key] = (effectivePatch as Record<string, unknown>)[key]
        delete (effectivePatch as Record<string, unknown>)[key]
      }
    }
  }

  const hasStateStyleProp = STATE_LAYER_STYLE_KEYS.some((k) => Object.hasOwn(effectivePatch, k))
  if (layer.chart && (effectivePatch.chart || hasStateStyleProp || Object.keys(syncedGeomPatch).length > 0)) {
    const baseData = layer.chart.data
    const baseChartOpts = (baseData.chart ?? {}) as Record<string, unknown>
    const overridesMap: Record<string, Record<string, unknown>> = {}
    const rawOverrides = (baseData as Record<string, unknown>).stateOverrides as
      | Record<string, Record<string, unknown>>
      | undefined
    if (rawOverrides) {
      for (const [sid, entry] of Object.entries(rawOverrides)) {
        const cloned = { ...entry }
        if (syncGeom) {
          for (const gk of GEOM_KEYS) {
            if (Object.hasOwn(syncedGeomPatch, gk)) delete cloned[gk]
          }
        }
        overridesMap[sid] = cloned
      }
    }
    const currentOv = { ...overridesMap[stateMode] }
    const nextChartOv: Record<string, unknown> = {
      ...(currentOv.chart as Record<string, unknown> | undefined),
    }
    if (effectivePatch.chart) {
      const nextChartOpts = (effectivePatch.chart.data.chart ?? {}) as Record<string, unknown>
      for (const k of Object.keys(nextChartOv)) {
        if (!Object.hasOwn(nextChartOpts, k)) {
          delete nextChartOv[k]
        }
      }
      for (const [k, v] of Object.entries(nextChartOpts)) {
        if (v === undefined || shallowValueEqual(baseChartOpts[k], v)) {
          delete nextChartOv[k]
        } else {
          nextChartOv[k] = v
        }
      }
    }
    const nextChartDataOv: Record<string, unknown> = {
      ...(currentOv.chartData as Record<string, unknown> | undefined),
    }
    const CHART_DATA_ISOLATED_KEYS = [
      "rows",
      "publicSourceId",
      "publicTableId",
      "fieldBindings",
      "chartFields",
      "tBarFields",
      "dataFilter",
      "sourceMode",
      "dataSourceMode",
      "chartInput",
      "sort",
      "linkage",
      "selectionPass",
      "chartColumnNames",
      "propertyConditionStyles",
      "conditionStyles",
      "dynamicFields",
    ] as const
    if (effectivePatch.chart) {
      const nextChartDataRec = effectivePatch.chart.data as Record<string, unknown>
      const baseDataRec = baseData as Record<string, unknown>
      for (const dk of CHART_DATA_ISOLATED_KEYS) {
        if (!Object.hasOwn(nextChartDataRec, dk)) continue
        const v = nextChartDataRec[dk]
        if (v === undefined || shallowValueEqual(baseDataRec[dk], v)) {
          delete nextChartDataOv[dk]
        } else {
          nextChartDataOv[dk] = v
        }
      }
    }
    const nextOv: Record<string, unknown> = {
      ...currentOv,
      chart: nextChartOv,
      ...(Object.keys(nextChartDataOv).length > 0 ? { chartData: nextChartDataOv } : {}),
    }
    if (Object.keys(nextChartDataOv).length === 0) {
      delete nextOv.chartData
    }
    for (const k of STATE_LAYER_STYLE_KEYS) {
      if (Object.hasOwn(effectivePatch, k)) {
        nextOv[k] = (effectivePatch as Record<string, unknown>)[k]
      }
    }
    overridesMap[stateMode] = nextOv
    return {
      ...syncedGeomPatch,
      chart: {
        ...layer.chart,
        data: { ...baseData, stateOverrides: overridesMap },
      },
    }
  }

  const hasWidgetConfigPatch = effectivePatch.widgetConfig !== undefined
  const hasControlPatch = effectivePatch.control !== undefined
  const hasMediaPatch = effectivePatch.media !== undefined
  const hasKitPatch = effectivePatch.kit !== undefined
  const hasTwinScenePatch = effectivePatch.twinScene !== undefined

  if (
    !layer.chart &&
    (hasStateStyleProp || hasWidgetConfigPatch || hasControlPatch || hasMediaPatch || hasKitPatch || hasTwinScenePatch || Object.keys(syncedGeomPatch).length > 0)
  ) {
    const baseWc = (layer.widgetConfig ?? {}) as Record<string, unknown>
    const rawOverrides = baseWc.stateOverrides as Record<string, Record<string, unknown>> | undefined
    const overridesMap: Record<string, Record<string, unknown>> = {}
    if (rawOverrides) {
      for (const [sid, entry] of Object.entries(rawOverrides)) {
        const cloned = { ...entry }
        if (syncGeom) {
          for (const gk of GEOM_KEYS) {
            if (Object.hasOwn(syncedGeomPatch, gk)) delete cloned[gk]
          }
        }
        overridesMap[sid] = cloned
      }
    }
    const nextOv: Record<string, unknown> = { ...overridesMap[stateMode] }
    for (const k of STATE_LAYER_STYLE_KEYS) {
      if (Object.hasOwn(effectivePatch, k)) {
        nextOv[k] = (effectivePatch as Record<string, unknown>)[k]
      }
    }

    // Preserve any state-meta fields written into widgetConfig directly on base layer,
    // while isolating all visual/content widgetConfig keys per state.
    const nextBaseWc: Record<string, unknown> = { ...baseWc }
    if (hasWidgetConfigPatch && effectivePatch.widgetConfig) {
      const incomingWc = effectivePatch.widgetConfig as Record<string, unknown>
      const prevWcOv =
        nextOv.widgetConfig && typeof nextOv.widgetConfig === "object"
          ? { ...(nextOv.widgetConfig as Record<string, unknown>) }
          : {}
      for (const [k, v] of Object.entries(incomingWc)) {
        if (STATE_WIDGET_META_KEYS.has(k)) {
          nextBaseWc[k] = v
          continue
        }
        if (v === undefined || shallowValueEqual(baseWc[k], v)) {
          delete prevWcOv[k]
        } else {
          prevWcOv[k] = v
        }
      }
      if (Object.keys(prevWcOv).length > 0) {
        nextOv.widgetConfig = prevWcOv
      } else {
        delete nextOv.widgetConfig
      }
    }

    if (hasControlPatch && effectivePatch.control) {
      const baseCtrl = (layer.control ?? {}) as Record<string, unknown>
      const incomingCtrl = effectivePatch.control as Record<string, unknown>
      const ctrlOv: Record<string, unknown> = {
        ...(nextOv.control && typeof nextOv.control === "object"
          ? (nextOv.control as Record<string, unknown>)
          : {}),
      }
      for (const [k, v] of Object.entries(incomingCtrl)) {
        if (v === undefined || shallowValueEqual(baseCtrl[k], v)) {
          delete ctrlOv[k]
        } else {
          ctrlOv[k] = v
        }
      }
      if (Object.keys(ctrlOv).length > 0) nextOv.control = ctrlOv
      else delete nextOv.control
    }

    if (hasMediaPatch && effectivePatch.media) {
      const baseMedia = (layer.media ?? {}) as Record<string, unknown>
      const incomingMedia = effectivePatch.media as Record<string, unknown>
      const mediaOv: Record<string, unknown> = {
        ...(nextOv.media && typeof nextOv.media === "object"
          ? (nextOv.media as Record<string, unknown>)
          : {}),
      }
      for (const [k, v] of Object.entries(incomingMedia)) {
        if (v === undefined || shallowValueEqual(baseMedia[k], v)) {
          delete mediaOv[k]
        } else {
          mediaOv[k] = v
        }
      }
      if (Object.keys(mediaOv).length > 0) nextOv.media = mediaOv
      else delete nextOv.media
    }

    if (hasKitPatch && effectivePatch.kit && layer.kit) {
      const kitOv: Record<string, unknown> = {
        ...(nextOv.kit && typeof nextOv.kit === "object" ? (nextOv.kit as Record<string, unknown>) : {}),
      }
      const baseKitRec = layer.kit as unknown as Record<string, unknown>
      const incKitRec = effectivePatch.kit as unknown as Record<string, unknown>
      if (Object.hasOwn(incKitRec, "publicSourceId")) {
        if (shallowValueEqual(baseKitRec.publicSourceId, incKitRec.publicSourceId)) {
          delete kitOv.publicSourceId
        } else {
          kitOv.publicSourceId = incKitRec.publicSourceId
        }
      }
      if (incKitRec.options && typeof incKitRec.options === "object") {
        const baseOpts = (baseKitRec.options ?? {}) as Record<string, unknown>
        const nextOptsOv: Record<string, unknown> = {
          ...(kitOv.options && typeof kitOv.options === "object" ? (kitOv.options as Record<string, unknown>) : {}),
        }
        for (const [k, v] of Object.entries(incKitRec.options as Record<string, unknown>)) {
          if (v === undefined || shallowValueEqual(baseOpts[k], v)) delete nextOptsOv[k]
          else nextOptsOv[k] = v
        }
        if (Object.keys(nextOptsOv).length > 0) kitOv.options = nextOptsOv
        else delete kitOv.options
      }
      if (effectivePatch.kit.source) {
        const baseSrcData = (layer.kit.source.data ?? {}) as Record<string, unknown>
        const incSrcData = (effectivePatch.kit.source.data ?? {}) as Record<string, unknown>
        const dataOv: Record<string, unknown> = {
          ...(kitOv.sourceData && typeof kitOv.sourceData === "object"
            ? (kitOv.sourceData as Record<string, unknown>)
            : {}),
        }
        for (const [k, v] of Object.entries(incSrcData)) {
          if (v === undefined || shallowValueEqual(baseSrcData[k], v)) delete dataOv[k]
          else dataOv[k] = v
        }
        if (Object.keys(dataOv).length > 0) kitOv.sourceData = dataOv
        else delete kitOv.sourceData

        const baseSrcOpts = (layer.kit.source.options ?? {}) as Record<string, unknown>
        const incSrcOpts = (effectivePatch.kit.source.options ?? {}) as Record<string, unknown>
        const optsOv: Record<string, unknown> = {
          ...(kitOv.sourceOptions && typeof kitOv.sourceOptions === "object"
            ? (kitOv.sourceOptions as Record<string, unknown>)
            : {}),
        }
        for (const [k, v] of Object.entries(incSrcOpts)) {
          if (v === undefined || shallowValueEqual(baseSrcOpts[k], v)) delete optsOv[k]
          else optsOv[k] = v
        }
        if (Object.keys(optsOv).length > 0) kitOv.sourceOptions = optsOv
        else delete kitOv.sourceOptions
      }
      if (Object.keys(kitOv).length > 0) nextOv.kit = kitOv
      else delete nextOv.kit
    }

    if (hasTwinScenePatch) {
      if (effectivePatch.twinScene === undefined || shallowValueEqual(layer.twinScene, effectivePatch.twinScene)) {
        delete nextOv.twinScene
      } else {
        nextOv.twinScene = effectivePatch.twinScene
      }
    }

    overridesMap[stateMode] = nextOv
    return {
      ...syncedGeomPatch,
      widgetConfig: { ...nextBaseWc, stateOverrides: overridesMap } as EditableLayer["widgetConfig"],
    }
  }
  return patch
}

export function boardHasRowCarousel(
  scene?: { cuboids?: readonly { hidden?: boolean; chart?: { data?: unknown } }[] } | null,
): boolean {
  if (!scene?.cuboids) return false
  return scene.cuboids.some(
    (layer) => !layer.hidden && asRecord(layer.chart?.data).tBarRowCarousel === true,
  )
}

export interface LinkageBroadcastInfo {
  layerId: string
  sourceMode: "public" | "local"
  publicSourceId?: string
  publicTableId?: string
  categoryField: string
  categories: string[]
  intervalMs: number
  loop: boolean
  selectionPass?: { enabled?: boolean; paramName?: string; field?: string }
}

export function extractLinkageBroadcastInfo(
  layer: EditableLayer,
  resolvedRows?: readonly Row[],
): LinkageBroadcastInfo | null {
  if (layer.hidden || !layer.chart) return null
  const chartData = asRecord(layer.chart.data)
  const chartOpts = asRecord(chartData.chart)
  const linkageCfg = asRecord(chartData.linkage) as LinkageConfig
  if (
    linkageCfg.broadcastEnabled !== true ||
    chartOpts.triggerDataLinkage !== true ||
    chartOpts.playAnimation === false
  ) {
    return null
  }

  const rows = resolvedRows && resolvedRows.length > 0
    ? resolvedRows
    : (Array.isArray(chartData.rows) ? chartData.rows.filter(isPlainRecord) : [])
  if (rows.length === 0) return null

  const sourceMode = chartData.sourceMode === "public" || chartData.dataSourceMode === "public"
    ? "public"
    : "local"
  const publicSourceId = typeof chartData.publicSourceId === "string" ? chartData.publicSourceId : undefined
  const publicTableId = typeof chartData.publicTableId === "string" ? chartData.publicTableId : undefined
  const fieldBindings = asRecord(chartData.fieldBindings) as Record<string, Array<{ field?: string }>>
  const chartFieldsObj = asRecord(chartData.chartFields ?? chartData.tBarFields)
  const chartInputCols = asRecord(asRecord(chartData.chartInput).columns)
  const colNames = asRecord(chartData.chartColumnNames)
  const firstRow = rows[0]!
  const categoryField =
    (typeof fieldBindings.name?.[0]?.field === "string" && fieldBindings.name[0].field) ||
    (typeof chartFieldsObj.category === "string" && chartFieldsObj.category) ||
    (typeof chartInputCols.name === "string" && chartInputCols.name) ||
    (Object.hasOwn(firstRow, "name") ? "name" : undefined) ||
    (typeof colNames.name === "string" && colNames.name) ||
    Object.keys(firstRow).find((k) => !k.startsWith("__") && typeof firstRow[k] !== "number") ||
    Object.keys(firstRow).find((k) => !k.startsWith("__")) ||
    "name"

  const categories: string[] = []
  const seen = new Set<string>()
  for (const row of rows) {
    const raw = row[categoryField] ?? row.name ?? row.category
    if (raw === undefined || raw === null) continue
    const val = String(raw)
    if (!seen.has(val)) {
      seen.add(val)
      categories.push(val)
    }
  }
  if (categories.length === 0) return null

  const holdSec = Number(chartOpts.animationRowHold ?? chartOpts.animationScrollHold ?? chartOpts.animationDelay ?? 1.2)
  const intervalMs = Math.max(500, Math.min(3000, Math.round((Number.isFinite(holdSec) && holdSec > 0 ? holdSec : 1.2) * 1000)))
  const selPassRaw = asRecord(chartData.selectionPass)
  const selectionPass = selPassRaw.enabled === true && typeof selPassRaw.paramName === "string" && selPassRaw.paramName
    ? {
        enabled: true,
        paramName: selPassRaw.paramName,
        field: typeof selPassRaw.field === "string" ? selPassRaw.field : undefined,
      }
    : undefined

  return {
    layerId: layer.id,
    sourceMode,
    publicSourceId,
    publicTableId,
    categoryField,
    categories,
    intervalMs,
    loop: chartOpts.animationLoop !== false,
    selectionPass,
  }
}
