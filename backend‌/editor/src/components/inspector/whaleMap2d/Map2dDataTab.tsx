import { useEffect, useId, useMemo, useRef, useState } from "react"
import { Database, RefreshCw, SlidersHorizontal } from "lucide-react"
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
import { Switch } from "@/components/ui/switch"
import { InspectorSection, PropertyRow } from "@/components/inspector/primitives"
import type { DataConditionDef, DataSourceDef } from "@/lib/api"
import type { EditableLayer, WidgetConfig } from "@/lib/editorTypes"
import {
  isOutlineMapPreset,
  readWhaleMap2dConfig,
  resolveWhaleMap2dTargetMeta,
  writeWhaleMap2dConfigPatch,
  type Map2dSelectedTarget,
  type WhaleMap2dConfig,
  type WhaleMap2dDataBindings,
} from "@/lib/whaleMap2dRuntime"

export type Map2dDataTabProps = {
  layer: EditableLayer
  isEditing: boolean
  selectedTarget: Map2dSelectedTarget
  dataSources: readonly DataSourceDef[]
  projectDataConditions: readonly DataConditionDef[]
  disabled?: boolean
  onUpdateLayer: (layerId: string, patch: Partial<EditableLayer>) => void
  onOpenDataSourceModal?: (mode: "add" | "edit", sourceId?: string) => void
  onOpenDataConditionsModal?: () => void
  onRefreshData?: () => void
}

function extractAvailableFields(dataSources: readonly DataSourceDef[]): string[] {
  const fields: string[] = []
  const seen = new Set<string>()
  for (const ds of dataSources) {
    const firstTable = ds.tables?.[0]
    const cols =
      firstTable?.columns && firstTable.columns.length > 0
        ? firstTable.columns
        : firstTable?.rows?.[0] && typeof firstTable.rows[0] === "object"
          ? Object.keys(firstTable.rows[0])
          : (() => {
              if (!ds.sampleJson) return []
              try {
                const parsed: unknown = JSON.parse(ds.sampleJson)
                return Array.isArray(parsed) && parsed[0] && typeof parsed[0] === "object"
                  ? Object.keys(parsed[0] as Record<string, unknown>)
                  : []
              } catch {
                return []
              }
            })()
    for (const c of cols) {
      const token = `${ds.name}.${c}`
      if (!seen.has(token)) {
        seen.add(token)
        fields.push(token)
      }
    }
  }
  return fields
}

function DataFieldSlot({
  label,
  value,
  placeholder = "拖入或输入字段",
  disabled,
  ariaLabel,
  suggestionsId,
  onChange,
}: {
  label: string
  value?: string
  placeholder?: string
  disabled?: boolean
  ariaLabel?: string
  suggestionsId?: string
  onChange: (next: string) => void
}) {
  return (
    <PropertyRow label={label} disabled={disabled}>
      <Input
        value={value ?? ""}
        list={suggestionsId}
        disabled={disabled}
        aria-label={ariaLabel ?? label}
        placeholder={placeholder}
        className="h-6 min-w-0 flex-1 rounded-[2px] border-dashed px-1.5 text-[11px]"
        onChange={(e) => onChange(e.target.value)}
      />
    </PropertyRow>
  )
}

export function Map2dDataTab({
  layer,
  isEditing,
  selectedTarget,
  dataSources,
  projectDataConditions,
  disabled = false,
  onUpdateLayer,
  onOpenDataSourceModal,
  onOpenDataConditionsModal,
  onRefreshData,
}: Map2dDataTabProps) {
  const cfg = readWhaleMap2dConfig(layer)
  const isOutline = isOutlineMapPreset(layer.presetId)
  const bindings: WhaleMap2dDataBindings = cfg.dataBindings ?? {}
  const widgetConfig: WidgetConfig = layer.widgetConfig ?? {}
  const targetKind = isEditing ? (selectedTarget?.kind ?? "scene") : null
  const targetMeta = resolveWhaleMap2dTargetMeta(selectedTarget, cfg.markers, {
    theme: cfg.theme,
    imageryProtocol: cfg.imageryProtocol,
    elements: cfg.elements,
  })

  const [baseFieldsOpen, setBaseFieldsOpen] = useState(true)
  const [breathingFieldsOpen, setBreathingFieldsOpen] = useState(false)
  const [heatFieldsOpen, setHeatFieldsOpen] = useState(false)
  const [barFieldsOpen, setBarFieldsOpen] = useState(false)
  const [routeFieldsOpen, setRouteFieldsOpen] = useState(false)
  const [flylineFieldsOpen, setFlylineFieldsOpen] = useState(false)
  const [markerFieldsOpen, setMarkerFieldsOpen] = useState(false)
  const [gisFieldsOpen, setGisFieldsOpen] = useState(true)
  const [linkageOpen, setLinkageOpen] = useState(false)
  const [selectionOpen, setSelectionOpen] = useState(false)
  const [filterOpen, setFilterOpen] = useState(false)
  const [condOpen, setCondOpen] = useState(false)
  const [sourceOpen, setSourceOpen] = useState(true)

  const availableFields = useMemo(() => extractAvailableFields(dataSources), [dataSources])
  const fieldListId = useId()

  const latestCfgRef = useRef(cfg)
  const latestWidgetRef = useRef(layer.widgetConfig)
  useEffect(() => {
    latestCfgRef.current = cfg
    latestWidgetRef.current = layer.widgetConfig
  }, [cfg, layer.widgetConfig])

  const commitCfg = (updater: (prev: WhaleMap2dConfig) => WhaleMap2dConfig) => {
    const next = updater(latestCfgRef.current)
    const patched = writeWhaleMap2dConfigPatch(latestWidgetRef.current, next)
    latestCfgRef.current = next
    latestWidgetRef.current = patched
    onUpdateLayer(layer.id, { widgetConfig: patched })
  }

  const patchBinding = (p: Partial<WhaleMap2dDataBindings>) =>
    commitCfg((prev) => ({
      ...prev,
      dataBindings: { ...prev.dataBindings, ...p },
    }))

  const patchWidget = (p: Partial<WidgetConfig>) => {
    const nextWidget = { ...latestWidgetRef.current, ...p }
    latestWidgetRef.current = nextWidget
    onUpdateLayer(layer.id, { widgetConfig: nextWidget })
  }

  const filterEnabled =
    widgetConfig.dataFilterEnabled !== undefined
      ? Boolean(widgetConfig.dataFilterEnabled)
      : (widgetConfig.dataFilterMode ?? "no-condition") !== "no-condition"

  return (
    <div data-testid="map2d-data-tab" className="flex w-full min-w-0 flex-col gap-px bg-background">
      {availableFields.length > 0 && (
        <datalist id={fieldListId}>
          {availableFields.map((f) => (
            <option key={f} value={f} label={f}>
              {f}
            </option>
          ))}
        </datalist>
      )}
      {isEditing && !isOutline && (
        <div className="flex flex-col gap-0.5 border-b border-border bg-card/70 px-3 py-2">
          <span className="truncate text-xs font-medium text-foreground">
            {targetMeta.label} · 数据配置
          </span>
          <span className="text-[10px] text-muted-foreground">{targetMeta.kindTag}</span>
        </div>
      )}

      {/* Outline Map 7-Layer Data Fields (山海鲸 1:1) */}
      {isOutline ? (
        <>
          <InspectorSection
            title="底图层字段"
            open={baseFieldsOpen}
            onOpenChange={setBaseFieldsOpen}
            onReset={() =>
              patchBinding({
                baseProvinceField: "",
                baseCityField: "",
                baseDistrictField: "",
                baseValueField: "",
                baseTooltipField: "",
              })
            }
          >
            <FieldGroup className="gap-1.5 px-2.5 py-2">
              <DataFieldSlot
                suggestionsId={availableFields.length > 0 ? fieldListId : undefined}
                label="省 / 国家"
                value={bindings.baseProvinceField}
                placeholder="如 province / name"
                disabled={disabled}
                onChange={(baseProvinceField) => patchBinding({ baseProvinceField })}
              />
              <DataFieldSlot
                suggestionsId={availableFields.length > 0 ? fieldListId : undefined}
                label="市 / 州"
                value={bindings.baseCityField}
                placeholder="如 city"
                disabled={disabled}
                onChange={(baseCityField) => patchBinding({ baseCityField })}
              />
              <DataFieldSlot
                suggestionsId={availableFields.length > 0 ? fieldListId : undefined}
                label="区县"
                value={bindings.baseDistrictField}
                placeholder="如 district"
                disabled={disabled}
                onChange={(baseDistrictField) => patchBinding({ baseDistrictField })}
              />
              <DataFieldSlot
                suggestionsId={availableFields.length > 0 ? fieldListId : undefined}
                label="数据值"
                value={bindings.baseValueField}
                placeholder="如 value"
                disabled={disabled}
                onChange={(baseValueField) => patchBinding({ baseValueField })}
              />
              <DataFieldSlot
                suggestionsId={availableFields.length > 0 ? fieldListId : undefined}
                label="提示信息"
                value={bindings.baseTooltipField}
                placeholder="附加提示字段"
                disabled={disabled}
                onChange={(baseTooltipField) => patchBinding({ baseTooltipField })}
              />
            </FieldGroup>
          </InspectorSection>

          <InspectorSection
            title="呼吸点层字段"
            open={breathingFieldsOpen}
            onOpenChange={setBreathingFieldsOpen}
          >
            <FieldGroup className="gap-1.5 px-2.5 py-2">
              <PropertyRow label="经纬度定位" disabled={disabled}>
                <Switch
                  size="sm"
                  checked={Boolean(bindings.breathingUseLonLat)}
                  disabled={disabled}
                  onCheckedChange={(breathingUseLonLat) => patchBinding({ breathingUseLonLat })}
                />
              </PropertyRow>
              <DataFieldSlot
                suggestionsId={availableFields.length > 0 ? fieldListId : undefined}
                label={bindings.breathingUseLonLat ? "经纬度" : "地点"}
                value={bindings.breathingLocationField}
                placeholder={bindings.breathingUseLonLat ? "lon,lat" : "地区名称"}
                disabled={disabled}
                onChange={(breathingLocationField) => patchBinding({ breathingLocationField })}
              />
              <DataFieldSlot
                suggestionsId={availableFields.length > 0 ? fieldListId : undefined}
                label="数据值"
                value={bindings.breathingValueField}
                disabled={disabled}
                onChange={(breathingValueField) => patchBinding({ breathingValueField })}
              />
              <DataFieldSlot
                suggestionsId={availableFields.length > 0 ? fieldListId : undefined}
                label="名称"
                value={bindings.breathingNameField}
                disabled={disabled}
                onChange={(breathingNameField) => patchBinding({ breathingNameField })}
              />
              <DataFieldSlot
                suggestionsId={availableFields.length > 0 ? fieldListId : undefined}
                label="提示信息"
                value={bindings.breathingTooltipField}
                disabled={disabled}
                onChange={(breathingTooltipField) => patchBinding({ breathingTooltipField })}
              />
            </FieldGroup>
          </InspectorSection>

          <InspectorSection
            title="热力层字段"
            open={heatFieldsOpen}
            onOpenChange={setHeatFieldsOpen}
          >
            <FieldGroup className="gap-1.5 px-2.5 py-2">
              <DataFieldSlot
                suggestionsId={availableFields.length > 0 ? fieldListId : undefined}
                label="地点"
                value={bindings.heatLocationField}
                disabled={disabled}
                onChange={(heatLocationField) => patchBinding({ heatLocationField })}
              />
              <DataFieldSlot
                suggestionsId={availableFields.length > 0 ? fieldListId : undefined}
                label="数据值"
                value={bindings.heatValueField}
                disabled={disabled}
                onChange={(heatValueField) => patchBinding({ heatValueField })}
              />
            </FieldGroup>
          </InspectorSection>

          <InspectorSection
            title="柱状层字段"
            open={barFieldsOpen}
            onOpenChange={setBarFieldsOpen}
          >
            <FieldGroup className="gap-1.5 px-2.5 py-2">
              <DataFieldSlot
                suggestionsId={availableFields.length > 0 ? fieldListId : undefined}
                label="地点"
                value={bindings.barLocationField}
                disabled={disabled}
                onChange={(barLocationField) => patchBinding({ barLocationField })}
              />
              <DataFieldSlot
                suggestionsId={availableFields.length > 0 ? fieldListId : undefined}
                label="数据值"
                value={bindings.barValueField}
                disabled={disabled}
                onChange={(barValueField) => patchBinding({ barValueField })}
              />
            </FieldGroup>
          </InspectorSection>

          <InspectorSection
            title="路线层字段"
            open={routeFieldsOpen}
            onOpenChange={setRouteFieldsOpen}
          >
            <FieldGroup className="gap-1.5 px-2.5 py-2">
              <DataFieldSlot
                suggestionsId={availableFields.length > 0 ? fieldListId : undefined}
                label="路线点位"
                value={bindings.routeLocationField}
                placeholder="有序经纬度/地点列"
                disabled={disabled}
                onChange={(routeLocationField) => patchBinding({ routeLocationField })}
              />
            </FieldGroup>
          </InspectorSection>

          <InspectorSection
            title="飞线层字段"
            open={flylineFieldsOpen}
            onOpenChange={setFlylineFieldsOpen}
          >
            <FieldGroup className="gap-1.5 px-2.5 py-2">
              <DataFieldSlot
                suggestionsId={availableFields.length > 0 ? fieldListId : undefined}
                label="起点"
                value={bindings.flylineFromField}
                disabled={disabled}
                onChange={(flylineFromField) => patchBinding({ flylineFromField })}
              />
              <DataFieldSlot
                suggestionsId={availableFields.length > 0 ? fieldListId : undefined}
                label="终点"
                value={bindings.flylineToField}
                disabled={disabled}
                onChange={(flylineToField) => patchBinding({ flylineToField })}
              />
              <DataFieldSlot
                suggestionsId={availableFields.length > 0 ? fieldListId : undefined}
                label="名称"
                value={bindings.flylineNameField}
                disabled={disabled}
                onChange={(flylineNameField) => patchBinding({ flylineNameField })}
              />
              <DataFieldSlot
                suggestionsId={availableFields.length > 0 ? fieldListId : undefined}
                label="提示信息"
                value={bindings.flylineTooltipField}
                disabled={disabled}
                onChange={(flylineTooltipField) => patchBinding({ flylineTooltipField })}
              />
            </FieldGroup>
          </InspectorSection>

          <InspectorSection
            title="标记层字段"
            open={markerFieldsOpen}
            onOpenChange={setMarkerFieldsOpen}
          >
            <FieldGroup className="gap-1.5 px-2.5 py-2">
              <DataFieldSlot
                suggestionsId={availableFields.length > 0 ? fieldListId : undefined}
                label="地点"
                value={bindings.markerLocationField}
                disabled={disabled}
                onChange={(markerLocationField) => patchBinding({ markerLocationField })}
              />
              <DataFieldSlot
                suggestionsId={availableFields.length > 0 ? fieldListId : undefined}
                label="经纬度"
                value={bindings.markerLonLatField}
                disabled={disabled}
                onChange={(markerLonLatField) => patchBinding({ markerLonLatField })}
              />
              <DataFieldSlot
                suggestionsId={availableFields.length > 0 ? fieldListId : undefined}
                label="名称"
                value={bindings.markerNameField}
                disabled={disabled}
                onChange={(markerNameField) => patchBinding({ markerNameField })}
              />
              <DataFieldSlot
                suggestionsId={availableFields.length > 0 ? fieldListId : undefined}
                label="弹窗字段"
                value={bindings.markerPopupField}
                disabled={disabled}
                onChange={(markerPopupField) => patchBinding({ markerPopupField })}
              />
            </FieldGroup>
          </InspectorSection>
        </>
      ) : (
        /* GIS 2D Tile Map Target-Aware Data Fields (二维孪生 v4.7.14) */
        <InspectorSection
          title={
            targetKind === "markers" || targetKind === "marker"
              ? "标记点数据字段"
              : targetKind === "flylines" || targetKind === "flyline"
                ? "飞线数据字段"
                : targetKind === "polylines" || targetKind === "polyline"
                  ? "线段数据字段"
                  : targetKind === "circles" ||
                      targetKind === "circle" ||
                      targetKind === "polygons" ||
                      targetKind === "polygon"
                    ? "图形数据字段"
                    : targetKind === "heatmap" ||
                        targetKind === "weather-heatmap" ||
                        targetKind === "wind-field" ||
                        targetKind === "weather-wave" ||
                        targetKind === "weather-isoline"
                      ? "热力与气象数据字段"
                      : "区域与要素数据字段"
          }
          open={gisFieldsOpen}
          onOpenChange={setGisFieldsOpen}
        >
          <FieldGroup className="gap-1.5 px-2.5 py-2">
            {targetKind === "markers" || targetKind === "marker" ? (
              <>
                <DataFieldSlot
                suggestionsId={availableFields.length > 0 ? fieldListId : undefined}
                  label="地点"
                  value={bindings.markerLocationField}
                  placeholder="地区/地址列"
                  disabled={disabled}
                  onChange={(markerLocationField) => patchBinding({ markerLocationField })}
                />
                <DataFieldSlot
                suggestionsId={availableFields.length > 0 ? fieldListId : undefined}
                  label="经纬度"
                  value={bindings.markerLonLatField}
                  placeholder="lon,lat"
                  disabled={disabled}
                  onChange={(markerLonLatField) => patchBinding({ markerLonLatField })}
                />
                <DataFieldSlot
                suggestionsId={availableFields.length > 0 ? fieldListId : undefined}
                  label="名称"
                  value={bindings.markerNameField}
                  placeholder="标记点名称"
                  disabled={disabled}
                  onChange={(markerNameField) => patchBinding({ markerNameField })}
                />
                <DataFieldSlot
                suggestionsId={availableFields.length > 0 ? fieldListId : undefined}
                  label="弹窗字段"
                  value={bindings.markerPopupField}
                  placeholder="传递给弹窗的数据列"
                  disabled={disabled}
                  onChange={(markerPopupField) => patchBinding({ markerPopupField })}
                />
              </>
            ) : targetKind === "flylines" || targetKind === "flyline" ? (
              <>
                <DataFieldSlot
                suggestionsId={availableFields.length > 0 ? fieldListId : undefined}
                  label="起点"
                  value={bindings.flylineFromField}
                  placeholder="起点经纬度或地名"
                  disabled={disabled}
                  onChange={(flylineFromField) => patchBinding({ flylineFromField })}
                />
                <DataFieldSlot
                suggestionsId={availableFields.length > 0 ? fieldListId : undefined}
                  label="终点"
                  value={bindings.flylineToField}
                  placeholder="终点经纬度或地名"
                  disabled={disabled}
                  onChange={(flylineToField) => patchBinding({ flylineToField })}
                />
                <DataFieldSlot
                suggestionsId={availableFields.length > 0 ? fieldListId : undefined}
                  label="名称"
                  value={bindings.flylineNameField}
                  disabled={disabled}
                  onChange={(flylineNameField) => patchBinding({ flylineNameField })}
                />
                <DataFieldSlot
                suggestionsId={availableFields.length > 0 ? fieldListId : undefined}
                  label="提示信息"
                  value={bindings.flylineTooltipField}
                  disabled={disabled}
                  onChange={(flylineTooltipField) => patchBinding({ flylineTooltipField })}
                />
              </>
            ) : targetKind === "polylines" || targetKind === "polyline" ? (
              <>
                <DataFieldSlot
                suggestionsId={availableFields.length > 0 ? fieldListId : undefined}
                  label="名称"
                  value={bindings.polylineNameField}
                  disabled={disabled}
                  onChange={(polylineNameField) => patchBinding({ polylineNameField })}
                />
                <DataFieldSlot
                suggestionsId={availableFields.length > 0 ? fieldListId : undefined}
                  label="点位"
                  value={bindings.polylinePointsField}
                  placeholder="坐标串 JSON"
                  disabled={disabled}
                  onChange={(polylinePointsField) => patchBinding({ polylinePointsField })}
                />
              </>
            ) : targetKind === "circles" ||
              targetKind === "circle" ||
              targetKind === "polygons" ||
              targetKind === "polygon" ? (
              <>
                <DataFieldSlot
                suggestionsId={availableFields.length > 0 ? fieldListId : undefined}
                  label="名称"
                  value={bindings.shapeNameField}
                  disabled={disabled}
                  onChange={(shapeNameField) => patchBinding({ shapeNameField })}
                />
                <DataFieldSlot
                suggestionsId={availableFields.length > 0 ? fieldListId : undefined}
                  label="点位"
                  value={bindings.shapePointsField}
                  placeholder="圆心或顶点序列"
                  disabled={disabled}
                  onChange={(shapePointsField) => patchBinding({ shapePointsField })}
                />
                {(targetKind === "circles" || targetKind === "circle") && (
                  <DataFieldSlot
                suggestionsId={availableFields.length > 0 ? fieldListId : undefined}
                    label="半径 (km)"
                    value={bindings.shapeRadiusField}
                    disabled={disabled}
                    onChange={(shapeRadiusField) => patchBinding({ shapeRadiusField })}
                  />
                )}
              </>
            ) : targetKind === "heatmap" ||
              targetKind === "weather-heatmap" ||
              targetKind === "wind-field" ||
              targetKind === "weather-wave" ||
              targetKind === "weather-isoline" ? (
              <>
                <DataFieldSlot
                suggestionsId={availableFields.length > 0 ? fieldListId : undefined}
                  label="地点 / 坐标"
                  value={bindings.heatLocationField}
                  placeholder="lon,lat"
                  disabled={disabled}
                  onChange={(heatLocationField) => patchBinding({ heatLocationField })}
                />
                <DataFieldSlot
                suggestionsId={availableFields.length > 0 ? fieldListId : undefined}
                  label="气象数据字段"
                  value={bindings.weatherDataField}
                  placeholder="值 / U,V 分量 / 气压"
                  disabled={disabled}
                  onChange={(weatherDataField) => patchBinding({ weatherDataField })}
                />
              </>
            ) : (
              <>
                <DataFieldSlot
                suggestionsId={availableFields.length > 0 ? fieldListId : undefined}
                  label="地点字段"
                  value={bindings.geoLocationField}
                  placeholder="地区名称或 adcode"
                  disabled={disabled}
                  onChange={(geoLocationField) => patchBinding({ geoLocationField })}
                />
                <DataFieldSlot
                suggestionsId={availableFields.length > 0 ? fieldListId : undefined}
                  label="数据字段"
                  value={bindings.geoValueField}
                  placeholder="指标数值列"
                  disabled={disabled}
                  onChange={(geoValueField) => patchBinding({ geoValueField })}
                />
                <DataFieldSlot
                suggestionsId={availableFields.length > 0 ? fieldListId : undefined}
                  label="联动字段名称"
                  value={bindings.geoLinkageField ?? cfg.searchField}
                  placeholder="name / adcode"
                  disabled={disabled}
                  onChange={(val) => {
                    commitCfg((prev) => ({
                      ...prev,
                      searchField: val,
                      dataBindings: { ...prev.dataBindings, geoLinkageField: val },
                    }))
                  }}
                />
              </>
            )}
          </FieldGroup>
        </InspectorSection>
      )}

      {/* 数据联动 */}
      <InspectorSection
        title="数据联动"
        open={linkageOpen}
        onOpenChange={setLinkageOpen}
        onReset={() =>
          patchWidget({
            linkageOut: false,
            linkageIn: false,
            linkageMode: "whitelist",
            linkageField: "",
          })
        }
      >
        <FieldGroup className="gap-1.5 px-2.5 py-2">
          <PropertyRow label="联动其他组件" disabled={disabled}>
            <Switch
              size="sm"
              checked={Boolean(widgetConfig.linkageOut)}
              disabled={disabled}
              aria-label="地图联动其他组件"
              onCheckedChange={(linkageOut) => patchWidget({ linkageOut })}
            />
          </PropertyRow>
          <PropertyRow label="受其他组件联动" disabled={disabled}>
            <Switch
              size="sm"
              checked={Boolean(widgetConfig.linkageIn)}
              disabled={disabled}
              aria-label="地图受其他组件联动"
              onCheckedChange={(linkageIn) => patchWidget({ linkageIn })}
            />
          </PropertyRow>
          {(widgetConfig.linkageOut || widgetConfig.linkageIn) && (
            <div className="grid grid-cols-2 gap-1.5 pt-0.5">
              <Select
                value={widgetConfig.linkageMode ?? "whitelist"}
                disabled={disabled}
                onValueChange={(v) =>
                  patchWidget({ linkageMode: v as "whitelist" | "blacklist" })
                }
              >
                <SelectTrigger size="sm" aria-label="地图联动模式" className="h-6 rounded-[2px] text-xs">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectGroup>
                    <SelectItem value="whitelist" className="text-xs">白名单</SelectItem>
                    <SelectItem value="blacklist" className="text-xs">黑名单</SelectItem>
                  </SelectGroup>
                </SelectContent>
              </Select>
              <Input
                value={widgetConfig.linkageField ?? ""}
                disabled={disabled}
                aria-label="地图联动字段"
                placeholder="关联字段 (如 adcode)"
                className="h-6 rounded-[2px] px-1.5 text-xs"
                onChange={(e) => patchWidget({ linkageField: e.target.value })}
              />
            </div>
          )}
        </FieldGroup>
      </InspectorSection>

      {/* 选中传递 */}
      <InspectorSection
        title="选中传递"
        open={selectionOpen}
        onOpenChange={setSelectionOpen}
        onReset={() => {
          patchWidget({ selectionOut: false, selectionIn: false, selectionMode: "blacklist" })
          commitCfg((prev) => ({ ...prev, receiveSelection: false }))
        }}
      >
        <FieldGroup className="gap-1.5 px-2.5 py-2">
          <PropertyRow label="传递给其他组件" disabled={disabled}>
            <Switch
              size="sm"
              checked={Boolean(widgetConfig.selectionOut)}
              disabled={disabled}
              aria-label="地图选中传递给其他组件"
              onCheckedChange={(selectionOut) => patchWidget({ selectionOut })}
            />
          </PropertyRow>
          <PropertyRow label="接收其他组件传递" disabled={disabled}>
            <Switch
              size="sm"
              checked={Boolean(widgetConfig.selectionIn ?? cfg.receiveSelection)}
              disabled={disabled}
              aria-label="地图接收其他组件传递"
              onCheckedChange={(selectionIn) => {
                const next = writeWhaleMap2dConfigPatch(
                  { ...widgetConfig, selectionIn },
                  { ...cfg, receiveSelection: selectionIn },
                )
                onUpdateLayer(layer.id, { widgetConfig: next })
              }}
            />
          </PropertyRow>
        </FieldGroup>
      </InspectorSection>

      {/* 数据筛选 */}
      <InspectorSection
        title="数据筛选"
        open={filterOpen}
        onOpenChange={setFilterOpen}
        dimmed={!filterEnabled}
        switchControl={{
          checked: filterEnabled,
          disabled,
          ariaLabel: "地图数据筛选开关",
          onCheckedChange: (checked) =>
            patchWidget({
              dataFilterEnabled: checked,
              dataFilterMode: checked
                ? widgetConfig.dataFilterMode && widgetConfig.dataFilterMode !== "no-condition"
                  ? widgetConfig.dataFilterMode
                  : "data-row"
                : "no-condition",
            }),
        }}
      >
        <FieldGroup className="gap-1.5 px-2.5 py-2">
          <PropertyRow label="筛选方式" disabled={disabled}>
            <Select
              value={widgetConfig.dataFilterMode ?? "no-condition"}
              disabled={disabled}
              onValueChange={(v) =>
                patchWidget({
                  dataFilterEnabled: v !== "no-condition",
                  dataFilterMode: v as NonNullable<WidgetConfig["dataFilterMode"]>,
                })
              }
            >
              <SelectTrigger size="sm" aria-label="地图数据筛选方式" className="h-6 flex-1 rounded-[2px] text-xs">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectGroup>
                  <SelectItem value="no-condition" className="text-xs">不筛选</SelectItem>
                  <SelectItem value="data-row" className="text-xs">筛选数据源指定行</SelectItem>
                  <SelectItem value="data-rows" className="text-xs">筛选数据源指定条数</SelectItem>
                  <SelectItem value="data-condition" className="text-xs">选择数据条件</SelectItem>
                  <SelectItem value="direct-judge" className="text-xs">直接判断</SelectItem>
                </SelectGroup>
              </SelectContent>
            </Select>
          </PropertyRow>
          {(widgetConfig.dataFilterMode === "data-row" ||
            widgetConfig.dataFilterMode === "data-rows") && (
            <Input
              value={widgetConfig.dataFilterValue ?? "1"}
              disabled={disabled}
              placeholder="行号或条数"
              className="h-6 rounded-[2px] px-1.5 text-xs"
              onChange={(e) => patchWidget({ dataFilterValue: e.target.value })}
            />
          )}
        </FieldGroup>
      </InspectorSection>

      {/* 数据条件字段 */}
      <InspectorSection
        title="数据条件字段"
        open={condOpen}
        onOpenChange={setCondOpen}
        onReset={() => patchWidget({ dataConditionField: "" })}
      >
        <div className="flex flex-col gap-1.5 px-2.5 py-2">
          <Input
            value={widgetConfig.dataConditionField ?? ""}
            disabled={disabled}
            aria-label="组件数据条件字段"
            placeholder="拖入或输入数据条件字段（逗号分隔）"
            className="h-6 rounded-[2px] px-1.5 text-xs"
            onChange={(e) => patchWidget({ dataConditionField: e.target.value })}
          />
          {availableFields.length > 0 && (
            <div className="flex flex-wrap gap-1">
              {availableFields.slice(0, 8).map((field) => (
                <button
                  key={field}
                  type="button"
                  disabled={disabled}
                  onClick={() => {
                    const prev = (widgetConfig.dataConditionField ?? "")
                      .split(/[,，\n]/)
                      .map((s) => s.trim())
                      .filter(Boolean)
                    if (!prev.includes(field)) {
                      patchWidget({ dataConditionField: [...prev, field].join(", ") })
                    }
                  }}
                  className="rounded-[2px] border border-border bg-secondary/40 px-1.5 py-0.5 text-[10px] text-muted-foreground hover:border-primary hover:text-primary"
                >
                  + {field}
                </button>
              ))}
            </div>
          )}
          {projectDataConditions.length === 0 ? (
            <div className="rounded-[2px] border border-dashed border-border py-2 text-center text-[11px] text-muted-foreground">
              暂无数据条件
            </div>
          ) : (
            projectDataConditions.map((cond) => (
              <div
                key={cond.id}
                className="flex items-center justify-between rounded-[2px] border border-border bg-card px-2 py-1 text-[11px]"
              >
                <span className="truncate font-medium text-foreground">{cond.name}</span>
                <span className="font-mono text-[10px] text-muted-foreground">
                  {cond.field} {cond.operator} {cond.value}
                </span>
              </div>
            ))
          )}
          {onOpenDataConditionsModal && (
            <Button
              type="button"
              variant="outline"
              size="xs"
              disabled={disabled}
              className="h-6 w-full rounded-[2px]"
              onClick={onOpenDataConditionsModal}
            >
              <SlidersHorizontal data-icon="inline-start" aria-hidden="true" />
              管理数据条件
            </Button>
          )}
        </div>
      </InspectorSection>

      {/* 看板公共数据 / 组件自有数据 */}
      <InspectorSection title="看板公共数据" open={sourceOpen} onOpenChange={setSourceOpen}>
        <div className="flex flex-col gap-2 px-2.5 py-2">
          {dataSources.length === 0 ? (
            <div className="rounded-[2px] border border-dashed border-border py-2.5 text-center text-[11px] text-muted-foreground">
              暂无公共数据，点击下方添加数据
            </div>
          ) : (
            dataSources.map((ds) => (
              <div
                key={ds.id}
                className="flex items-center justify-between gap-1.5 rounded-[2px] border border-border bg-card px-2 py-1.5 text-xs"
              >
                <span className="truncate font-medium text-foreground">{ds.name}</span>
                <Badge variant="outline" className="h-4 px-1 text-[10px]">
                  {ds.connectorType ?? ds.type}
                </Badge>
              </div>
            ))
          )}
          <div className="flex items-center gap-1.5">
            <Button
              type="button"
              variant="outline"
              size="xs"
              disabled={disabled}
              className="h-6 flex-1 rounded-[2px] border-dashed"
              onClick={() => onOpenDataSourceModal?.("add")}
            >
              <Database data-icon="inline-start" aria-hidden="true" />
              添加数据
            </Button>
            <Button
              type="button"
              variant="secondary"
              size="xs"
              disabled={disabled}
              className="h-6 rounded-[2px]"
              onClick={() => onRefreshData?.()}
            >
              <RefreshCw data-icon="inline-start" aria-hidden="true" />
              刷新数据
            </Button>
          </div>
        </div>
      </InspectorSection>
    </div>
  )
}
