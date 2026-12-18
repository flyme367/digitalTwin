import {
  AXIS_KEY_MAPS,
  ANIMATION_GROUPS,
  BAR_TEXT_TAB_GROUPS,
  LINE_TEXT_LINE_GROUPS,
  LINE_TEXT_RIGHT_GROUPS,
  ZOOM_BOX_SLIDER_GROUPS,
  ZOOM_BOX_STYLE_GROUPS,
  BAR_TEXTURE_GROUPS,
  BAR_TOP_GROUPS,
  LABEL_FORMAT_GROUPS,
  LABEL_TEXT_GROUPS,
  RANKING_GROUPS,
  SHAPE_GROUPS,
  TOOLTIP_BASIC_GROUPS,
  TOOLTIP_FORMAT_GROUPS,
  TOOLTIP_GUIDE_GROUPS,
  TOOLTIP_SHADOW_GROUPS,
  TOOLTIP_TEXT_GROUPS,
  TOOLTIP_UNIT_GROUPS,
  ZOOM_BASIC_GROUPS,
  ZOOM_DATA_GROUPS,
  LEGEND_GROUPS,
  axisGroups,
  polarAxisGroups,
  type ChartField,
  type ChartFieldGroup,
} from "./chartConfigSchema"
import {
  chartSettingKeys,
  chartSupportsRanking,
  chartHasLegend,
  chartHasAxes,
} from "@/vendor/data-wind/data/chartCatalog"
import type { WidgetKind } from "@/vendor/data-wind/data/editor"

export type ResolvedSection = {
  id: string
  title: string
  tooltip?: string
  toggleKey?: string
  tabs?: { title: string; groups: readonly ChartFieldGroup[] }[]
  groups?: readonly ChartFieldGroup[]
  custom?: "seriesColors" | "dataColors" | "referenceLines" | "padding"
}

type KeySet = Set<string>

/** 字段键（含组合键）是否存在于 settingKeys，且图表族匹配。 */
function fieldVisible(field: ChartField, keys: KeySet, kind: WidgetKind): boolean {
  if (field.family && !field.family(kind)) return false
  return keys.has(field.key) && (field.extraKeys ?? []).every((key) => keys.has(key))
}

function groupVisible(group: { fields: readonly ChartField[] }, keys: KeySet): boolean {
  return group.fields.some((field) => keys.has(field.key))
}

function filterGroups<G extends { fields: readonly ChartField[]; family?: (kind: WidgetKind) => boolean }>(
  groups: readonly G[],
  keys: KeySet,
  kind: WidgetKind
): G[] {
  return groups
    .filter((group) => !group.family || group.family(kind))
    .filter((group) => groupVisible(group, keys))
    .map((group) => ({ ...group, fields: group.fields.filter((field) => fieldVisible(field, keys, kind)) }))
    .filter((group) => group.fields.length > 0)
}

/** 图形文本的子标签页标题随图表族变化（柱形文本/条形文本/折线文本…）。 */
function labelTabTitle(kind: WidgetKind): string {
  if (kind.startsWith("barHorizontal")) return "条形文本"
  if (kind.startsWith("bar") || kind === "dualAxis") return "柱形文本"
  if (kind.startsWith("line") || kind.startsWith("area")) return "折线文本"
  if (kind.startsWith("pie") || kind === "funnel" || kind === "waterball" || kind === "gauge" || kind === "radar" || kind === "heatmap") return "图形文本"
  return "图形文本"
}


/**
 * chartSettingKeys 之外、渲染端（wire.ts）确实消费的键：按图表族补充，
 * 保证柱/条形族能显示 山海鲸 的 显示样式/图形数量/顶部图形 等设置。
 */
export function extendedKeys(
  kind: WidgetKind,
  keys: Set<string>,
  chart: Record<string, unknown> = {},
): Set<string> {
  const variant = String(chart.variant ?? "")
  const kitType = String(chart.kitType ?? "")
  const isHistogram = variant === "histogram" || kitType === "widget.echarts.histogram"
  const isPolarColumn = variant === "polarBar"
  const isDynamicBar = variant === "dynamicBar"
  const isPercentBar =
    kind === "barPercent" ||
    variant === "horizontalPercent" ||
    kitType === "widget.echarts.column-percent" ||
    kitType === "widget.echarts.bar-percent"
  const isIntervalBar =
    variant === "rangeBar" ||
    variant === "horizontalRange" ||
    kitType === "widget.echarts.interval-histogram" ||
    kitType === "widget.echarts.interval-graph"
  const isWaterfall = variant === "waterfall" || kitType === "widget.echarts.waterfall"
  const barFamily = kind.startsWith("bar") || kind === "dualAxis"
  const isStackedBar =
    kind === "barStacked" ||
    kind === "barPercent" ||
    kind === "barHorizontalStacked" ||
    variant === "dualStacked"
  if (barFamily) {
    for (const key of [
      "categoryVisibilityMode", "visibleCategoryCount", "barWidthMode",
      isStackedBar ? "barStackGap" : "barGroupGap",
      "barShape", "barSegmentCount",
      "barBackgroundColor", "barBackgroundFromZero", "barBackgroundRadius", "barBackgroundBorderColor",
      "barBackgroundBorderWidth", "barBorderColor", "barBorderWidth", "barBorderColorFollowShape",
      // 边框与条件样式（wire.ts / bindColumnChart 消费）
      "colorConditionsEnabled",
    ]) keys.add(key)
    if (
      kind.startsWith("barHorizontal") &&
      !isIntervalBar &&
      !isPercentBar &&
      !isDynamicBar &&
      variant !== "gantt" &&
      variant !== "bullet"
    ) {
      for (const key of ["barDivider", "barDividerColor", "barDividerWidth", "barDividerPosition"]) {
        keys.add(key)
      }
    }
    if (isWaterfall) {
      for (const key of [
        "showDataZoom", "zoomStart", "zoomEnd", "zoomHeight", "zoomBottom",
        "labelFontFamily", "labelBold", "labelItalic", "labelUnderline", "labelStrike",
        "labelUnitFontFamily", "labelUnitBold", "labelUnitItalic", "labelUnitUnderline", "labelUnitStrike",
      ]) {
        keys.add(key)
      }
    }
    if (!isHistogram && !isIntervalBar && !isPercentBar && !isPolarColumn && !isDynamicBar) {
      for (const key of [
        "barTopShape", "barTopShapeType", "barTopShapePosition", "barTopShapeHeight", "barTopShapeTopWidth",
        "barTopShapeBottomWidth", "barTopShapeRadius", "barTopShapeDistance", "barTopShapeColorMode", "barTopShapeColor",
        "barTopShapeImageCommon", "barTopShapeImageUrl", "barTopShapeHighlightImageUrl", "barTopShapeImageWidth",
        "barTopShapeImageHeight", "barTopShapeImageOpacity",
      ]) keys.add(key)
      if (kitType !== "widget.echarts.bar") {
        for (const key of [
          "barTextureImageUrl", "barTextureImageAnimation", "barTextureImageAnimationDuration",
        ]) keys.add(key)
      }
    }
    if (!isHistogram && !isPolarColumn && !isDynamicBar) {
      for (const key of [
        "tooltipShadowColor", "tooltipPointerShadowBlur", "tooltipPointerShadowColor", "tooltipPointerShadowOffset",
      ]) keys.add(key)
    }
    if (!kind.startsWith("barHorizontal")) keys.add("axisRoundY")
  }
  if (isPolarColumn) {
    for (const key of [
      "labelFontFamily", "labelSize", "labelBold", "labelItalic", "labelUnderline", "labelStrike",
      "labelFormat", "labelColorMode",
      "axisBoldX", "axisItalicX", "axisUnderlineX", "axisStrikeX",
      "axisBoldY", "axisItalicY", "axisUnderlineY", "axisStrikeY",
      "axisLabelShadowColorX", "axisLabelShadowBlurX", "axisLabelShadowColorY", "axisLabelShadowBlurY",
    ]) keys.add(key)
  }
  if (["line", "lineSmooth", "lineMulti", "area", "areaGradient", "areaStacked"].includes(kind)) {
    keys.add("flowColor")
    keys.add("flowSpeed")
    keys.add("seriesStyles")
  }
  return keys
}

const BASIC_MOVED_SHAPE_KEYS = new Set([
  "percentDenominatorMode",
  "percentDenominatorCustom",
  "histogramBinMethod",
  "waterfallCustomWidth",
  "waterfallWidth",
  "waterfallTotalColor",
])

const INTERVAL_BAR_SHAPE_GROUPS: readonly ChartFieldGroup[] = [
  {
    fields: [
      { key: "categoryVisibilityMode", label: "显示样式", control: { kind: "radio", options: [["all", "显示全部"], ["custom", "自定义"]] as const }, fallback: "all" },
      { key: "visibleCategoryCount", label: "图形数量", control: { kind: "number", min: 0, max: 9999, step: 1, unit: "个", integer: true }, fallback: 6, when: (c) => c.categoryVisibilityMode === "custom" },
      { key: "barWidth", label: "柱子宽度", control: { kind: "number", min: 0, max: 400, step: 1, unit: "px" }, fallback: 10 },
      { key: "barBackgroundColor", label: "背景颜色", control: { kind: "color", fallback: "transparent" } },
      { key: "intervalEmphasisColor", label: "高亮颜色", control: { kind: "color", fallback: "#d87e55" } },
      { key: "intervalShowCaps", label: "显示顶部和底部", control: { kind: "toggle" } },
      { key: "intervalCapSize", label: "顶部和底部大小", control: { kind: "xy", xKey: "intervalCapSize.0", yKey: "intervalCapSize.1", unit: "px" }, when: (c) => c.intervalShowCaps === true },
      { key: "intervalCapRadius", label: "顶部和底部圆角", control: { kind: "number", min: 0, max: 100, step: 1, unit: "px" }, fallback: 5, when: (c) => c.intervalShowCaps === true },
      { key: "intervalTopColor", label: "顶部颜色", control: { kind: "color", fallback: "#ffffff" }, when: (c) => c.intervalShowCaps === true },
      { key: "intervalBottomColor", label: "底部颜色", control: { kind: "color", fallback: "#676b70" }, when: (c) => c.intervalShowCaps === true },
    ],
  },
]

const POLAR_LABEL_KEYS = new Set([
  "showLabels", "labelFontFamily", "labelFormat", "decimals", "labelPadZeros", "labelColorMode", "labelColor",
])

/** 顶层分区列表：与山海鲸「样式」页一致（顺序与命名 1:1）。 */
export function chartSections(
  kind: WidgetKind,
  chart: Record<string, unknown>,
  kitTypeArg?: string,
): ResolvedSection[] {
  const variant = String(chart.variant ?? "")
  const isPolarColumn = variant === "polarBar"
  const kitType = kitTypeArg || (typeof chart.kitType === "string" ? chart.kitType : "")
  const isHistogram = variant === "histogram" || kitType === "widget.echarts.histogram"
  const isPercentBar =
    kind === "barPercent" ||
    variant === "horizontalPercent" ||
    kitType === "widget.echarts.column-percent" ||
    kitType === "widget.echarts.bar-percent"
  const isIntervalBar =
    variant === "rangeBar" ||
    variant === "horizontalRange" ||
    kitType === "widget.echarts.interval-histogram" ||
    kitType === "widget.echarts.interval-graph"
  const isWaterfall = variant === "waterfall" || kitType === "widget.echarts.waterfall"
  const isAreaInterval = variant === "rangeArea" || kitType === "widget.echarts.area-interval"
  const isDualReverse = variant === "dualReverse" || kitType === "widget.echarts.dual-axis-reverse"
  const isHorizontalBar = kind.startsWith("barHorizontal")
  const keys = extendedKeys(kind, new Set(chartSettingKeys(kind, chart)), chart)
  const ranking = chartSupportsRanking(kind, chart, kitType)
  const cartesian = chartHasAxes(kind, variant)
  const legend = chartHasLegend(kind, variant) && !isHistogram && !isIntervalBar && !isPolarColumn
  const sections: ResolvedSection[] = []

  /* 颜色 / 数据颜色：区间柱/条形、直方图、极坐标柱状图使用单色盘「数据颜色」 */
  if (isIntervalBar || isHistogram || isPolarColumn) {
    sections.push({ id: "dataColors", title: "数据颜色", custom: "dataColors" })
  } else {
    sections.push({ id: "colors", title: "颜色", custom: "seriesColors" })
  }

  /* 图形文本：区间柱/条形图在山海鲸中隐藏；折线/面积/双轴族按山海鲸拆页签 */
  const isLineFamily = ["line", "lineSmooth", "lineMulti", "area", "areaGradient", "areaStacked"].includes(kind)
  const isDual = kind === "dualAxis"
  if (!isIntervalBar) {
    if (isLineFamily || isDual) {
      const tabs: { title: string; groups: readonly ChartFieldGroup[] }[] = []
      if (isDual) {
        const barGroups = filterGroups(BAR_TEXT_TAB_GROUPS, keys, kind)
        if (barGroups.length > 0) tabs.push({ title: "柱形文本", groups: barGroups })
      }
      const lineGroups = filterGroups(LINE_TEXT_LINE_GROUPS, keys, kind)
      const areaIntervalToggle: ChartFieldGroup[] =
        isAreaInterval && keys.has("showLabels")
          ? [{ fields: [{ key: "showLabels", label: "图形文本", control: { kind: "toggle" } }] }]
          : []
      const resolvedLineGroups =
        lineGroups.length > 0
          ? lineGroups
          : isAreaInterval
            ? [...areaIntervalToggle, ...filterGroups([...LABEL_FORMAT_GROUPS, ...LABEL_TEXT_GROUPS], keys, kind)]
            : []
      if (resolvedLineGroups.length > 0) tabs.push({ title: "折线文本", groups: resolvedLineGroups })
      // 山海鲸实测：折线/面积族（非区间面积图）有 右轴折线文本 页签（双轴图没有）
      if (isLineFamily && !isAreaInterval) {
        tabs.push({ title: "右轴折线文本", groups: LINE_TEXT_RIGHT_GROUPS })
      }
      if (ranking && ["showRanking", "rankingFontSize", "rankingColor"].some((key) => keys.has(key))) {
        const rankingGroups = filterGroups(RANKING_GROUPS, keys, kind)
        if (rankingGroups.length > 0) tabs.push({ title: "排名文本", groups: rankingGroups })
      }
      if (tabs.length > 0) sections.push({ id: "labels", title: "图形文本", tabs })
    } else {
      let labelGroups = filterGroups([...LABEL_FORMAT_GROUPS, ...LABEL_TEXT_GROUPS], keys, kind)
      if (isPolarColumn) {
        labelGroups = labelGroups
          .map((group) => ({ ...group, fields: group.fields.filter((field) => POLAR_LABEL_KEYS.has(field.key)) }))
          .filter((group) => group.fields.length > 0)
      } else if (isHorizontalBar) {
        labelGroups = labelGroups.map((group) => ({
          ...group,
          fields: group.fields.map((field) =>
            field.key === "labelShowCategory"
              ? { ...field, label: "显示Y轴名称" }
              : field.key === "labelVerticalOffset"
                ? { ...field, label: "图形文本垂直偏移" }
                : field,
          ),
        }))
      }
      if (labelGroups.length > 0) {
        const toggleGroup: ChartFieldGroup[] = keys.has("showLabels")
          ? [{ fields: [{ key: "showLabels", label: "图形文本", control: { kind: "toggle" } }] }]
          : []
        const tabs = [{ title: labelTabTitle(kind), groups: [...toggleGroup, ...labelGroups] }]
        if (ranking && !isPolarColumn && ["showRanking", "rankingFontSize", "rankingColor"].some((key) => keys.has(key))) {
          const rankingGroups = filterGroups(RANKING_GROUPS, keys, kind)
          if (rankingGroups.length > 0) tabs.push({ title: "排名文本", groups: rankingGroups })
        }
        sections.push({ id: "labels", title: "图形文本", tabs })
      }
    }
  }

  /* 图形形状：直方图与极坐标柱状图隐藏；区间柱/条形为平铺面板；瀑布图仅顶部图形+图形纹理；百分比堆叠仅基本形状 */
  if (!isHistogram && !isPolarColumn) {
    if (isIntervalBar) {
      sections.push({ id: "shape", title: "图形形状", groups: INTERVAL_BAR_SHAPE_GROUPS })
    } else if (isWaterfall) {
      const tabs: { title: string; groups: readonly ChartFieldGroup[] }[] = []
      const topGroups = filterGroups(BAR_TOP_GROUPS, keys, kind)
      if (topGroups.length > 0) tabs.push({ title: "顶部图形", groups: topGroups })
      const textureGroups = filterGroups(BAR_TEXTURE_GROUPS, keys, kind)
      if (textureGroups.length > 0) tabs.push({ title: "图形纹理", groups: textureGroups })
      if (tabs.length > 0) sections.push({ id: "shape", title: "图形形状", tabs })
    } else {
      const shapeGroups = filterGroups(SHAPE_GROUPS, keys, kind)
        .map((group) => ({
          ...group,
          fields: group.fields
            .filter((field) => !BASIC_MOVED_SHAPE_KEYS.has(field.key))
            .map((field) => {
              if (field.key === "linePointDiameter" && typeof chart.pointRadius === "number") {
                return { ...field, fallback: chart.pointRadius * 2 }
              }
              if (isPercentBar && field.key === "barShape" && field.control.kind === "select") {
                return {
                  ...field,
                  control: { kind: "select" as const, options: [["bar", "普通"], ["burst", "分片"]] as const },
                }
              }
              return field
            }),
        }))
        .filter((group) => group.fields.length > 0)
      if (shapeGroups.length > 0) {
        const tabs: { title: string; groups: readonly ChartFieldGroup[] }[] = [{ title: "基本形状", groups: shapeGroups }]
        if (!isPercentBar && !isDualReverse) {
          const topGroups = filterGroups(BAR_TOP_GROUPS, keys, kind)
          if (topGroups.length > 0) tabs.push({ title: "顶部图形", groups: topGroups })
          const textureGroups = filterGroups(BAR_TEXTURE_GROUPS, keys, kind)
          if (textureGroups.length > 0) tabs.push({ title: "图形纹理", groups: textureGroups })
        }
        sections.push({ id: "shape", title: "图形形状", tabs })
      }
    }
  }

  /* 辅助线：直角坐标图表通用（区间柱/条形、极坐标柱状图隐藏辅助线） */
  if (!isIntervalBar && !isPolarColumn && (keys.has("referenceLinesEnabled") || keys.has("referenceLines") || cartesian)) {
    sections.push({ id: "referenceLines", title: "辅助线", toggleKey: "referenceLinesEnabled", custom: "referenceLines" })
  }

  /* 缩略轴：极坐标柱状图隐藏；箱型图为 缩略轴样式|缩略轴滑块 两页签 */
  if (variant === "boxplot") {
    sections.push({
      id: "zoom", title: "缩略轴", toggleKey: "showDataZoom",
      tabs: [
        { title: "缩略轴样式", groups: ZOOM_BOX_STYLE_GROUPS },
        { title: "缩略轴滑块", groups: ZOOM_BOX_SLIDER_GROUPS },
      ],
    })
  } else if (!isPolarColumn && keys.has("showDataZoom")) {
    const basic = filterGroups(ZOOM_BASIC_GROUPS, keys, kind)
    const data = filterGroups(ZOOM_DATA_GROUPS, keys, kind)
    sections.push({
      id: "zoom",
      title: "缩略轴",
      toggleKey: "showDataZoom",
      tabs: basic.length
        ? [{ title: "基本设置", groups: basic }, ...(data.length ? [{ title: "数据区域", groups: data }] : [])]
        : undefined,
      groups: basic.length ? undefined : data.length ? data : undefined,
    })
  }

  /* 轴：X轴 / Y轴（+右侧Y轴）；极坐标柱状图仅角度轴 / 径向轴 */
  if (cartesian || isPolarColumn) {
    const axisTabs: { title: string; groups: readonly ChartFieldGroup[] }[] = []
    if (isPolarColumn) {
      const angleGroups = filterGroups(polarAxisGroups("angle"), keys, kind)
      if (angleGroups.length > 0) axisTabs.push({ title: "角度轴", groups: angleGroups })
      const radiusGroups = filterGroups(polarAxisGroups("radius"), keys, kind)
      if (radiusGroups.length > 0) axisTabs.push({ title: "径向轴", groups: radiusGroups })
    } else {
      const axisOrder =
        isDualReverse || variant === "rainBars"
          ? (["X", "Right", "Y"] as const)
          : (["X", "Y", "Right"] as const)
      for (const axis of axisOrder) {
        const map = AXIS_KEY_MAPS[axis]
        const axisKeyList = Object.values(map).filter((key): key is string => typeof key === "string")
        const hasAxis = axisKeyList.some((key) => keys.has(key)) || (axis === "Y" && keys.has("axisRoundY"))
        if (!hasAxis) continue
        const groups = filterGroups(axisGroups(map), keys, kind)
        if (groups.length > 0) {
          const title = axis === "X" ? "X轴" : axis === "Y" ? "Y轴" : "右侧Y轴"
          axisTabs.push({ title, groups })
        }
      }
    }
    if (axisTabs.length > 0) sections.push({ id: "axes", title: "轴", tabs: axisTabs })
  }

  /* 图例（山海鲸无冗余单页签，直接展开字段） */
  if (legend && keys.has("showLegend")) {
    const legendGroups = filterGroups(LEGEND_GROUPS, keys, kind)
    if (legendGroups.length > 0) sections.push({ id: "legend", title: "图例", toggleKey: "showLegend", groups: legendGroups })
  }

  /* 提示信息：直方图/极坐标3页签；区间柱/条形4页签（无单位名称，含阴影指示器样式）；折线/面积用辅助线设置；柱/条/双轴用阴影指示器样式 */
  if (keys.has("showTooltip")) {
    const basic = filterGroups(TOOLTIP_BASIC_GROUPS, keys, kind)
    const format = filterGroups(TOOLTIP_FORMAT_GROUPS, keys, kind)
    const text = filterGroups(TOOLTIP_TEXT_GROUPS, keys, kind)
    const hideUnitTab = isHistogram || isPolarColumn || isIntervalBar
    const unit = hideUnitTab ? [] : filterGroups(TOOLTIP_UNIT_GROUPS, keys, kind)
    const useGuideTab = keys.has("tooltipShowVerticalPointer")
    const fifthTab =
      isHistogram || isPolarColumn || isDual
        ? null
        : useGuideTab
          ? (() => {
              const guide = filterGroups(TOOLTIP_GUIDE_GROUPS, keys, kind)
              return guide.length ? { title: "辅助线设置", groups: guide } : null
            })()
          : (() => {
              const shadow = filterGroups(TOOLTIP_SHADOW_GROUPS, keys, kind)
              return shadow.length ? { title: "阴影指示器样式", groups: shadow } : null
            })()
    const tabs = [
      basic.length ? { title: "基本样式", groups: basic } : null,
      format.length ? { title: "数据格式", groups: format } : null,
      text.length ? { title: "文字样式", groups: text } : null,
      unit.length ? { title: "单位名称", groups: unit } : null,
      fifthTab,
    ].filter((tab): tab is NonNullable<typeof tab> => tab !== null)
    if (tabs.length > 0) {
      sections.push({ id: "tooltip", title: "提示信息", toggleKey: "showTooltip", tabs })
    }
  }

  /* 展示设置（直方图与极坐标柱状图在山海鲸中隐藏展示设置） */
  if (!isHistogram && !isPolarColumn) {
    let animationGroups = filterGroups(ANIMATION_GROUPS, keys, kind)
    if (chart.variant === "pathAnimation") {
      animationGroups = animationGroups.map(group => ({
        ...group,
        fields: group.fields.map(field => {
          if (field.key === "playAnimation") return { ...field, fallback: true }
          if (field.key === "animationDelay") return { ...field, fallback: 0 }
          return field
        }),
      }))
    }
    if (animationGroups.length > 0) {
      sections.push({ id: "animation", title: "展示设置", groups: animationGroups })
    }
  }

  /* 内边距（极坐标柱状图在山海鲸中隐藏内边距） */
  if (!isPolarColumn && (keys.has("kitPadding") || keys.has("tBarPaddingModes") || isHistogram || isIntervalBar)) {
    sections.push({ id: "padding", title: "内边距", custom: "padding" })
  }

  return sections
}
