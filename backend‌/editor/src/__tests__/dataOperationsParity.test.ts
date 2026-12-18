import assert from "node:assert/strict"
import fs from "node:fs"
import path from "node:path"
import { describe, it } from "node:test"
import React from "react"
import { renderToStaticMarkup } from "react-dom/server"

import { ChartDataEditor } from "@/components/ChartDataEditor"
import { KitDataEditor } from "@/components/KitDataEditor"
import { DataSourceModalBody } from "@/components/modals/DataSourceModal"
import { ConnectionDetailPanel } from "@/components/modals/dataSource/ConnectionDetailPanel"
import { DataSourceSidebar } from "@/components/modals/dataSource/DataSourceSidebar"
import {
  ReplaceDataSourceView,
  ReplaceFieldMappingBody,
  USED_FIELDS_REPLACE_TOOLTIP,
  collectUsedFieldsBySourceTable,
  executeReplacementPlan,
} from "@/components/modals/dataSource/ReplaceDataSourceView"
import { TableDetailPanel } from "@/components/modals/dataSource/TableDetailPanel"
import {
  TEXT_SOURCE_MIN_REFRESH_NOTICE,
  TEXT_SOURCE_MIN_REFRESH_SEC,
  clampRefreshSecondsForSource,
  columnTypeToShortBadge,
  isStaticTextRefreshSource,
  normalizeDataSourceForCommit,
} from "@/components/modals/dataSource/types"
import type { DataConditionDef, DataSourceDef } from "@/lib/api"
import { REPLACE_NO_OP_FIELD } from "@/lib/dataEngine"
import type { EditableLayer } from "@/lib/editorTypes"

const REPO_ROOT = process.cwd()
const EDITOR_SRC_DIR = path.join(REPO_ROOT, "backend\u200c", "editor", "src")
const noop = () => {}

describe("ShanHaiBi 6 Chapters of 数据操作 1:1 Parity", () => {
  it("Ch1-Ch2: sidebar right-click menu, amber dot, B/S 下载文件 vs C/S 打开文件夹, 4-point help card, and 10s static minimum clamp", () => {
    const jsonSource: DataSourceDef = {
      id: "ds-json-1",
      name: "JSON监测数据",
      type: "json",
      connectorType: "json",
      dataCategory: "static",
      endpoint: "",
      refreshSec: 1,
      sampleJson: JSON.stringify([
        { city: "Shanghai", status: "正常", tags: ["a", "b"], count: 42 },
      ]),
      updatedAt: "2026-12-12T00:00:00Z",
      filePath: "metrics.json",
      copyToProjectRoot: true,
      unsaved: true,
      refreshPolicy: { enabled: true, intervalSec: 1, mode: "preset", presetId: "1s" },
      config: { filename: "metrics.json", copyToProjectRoot: true, refreshPreset: "1s" },
      tables: [
        {
          id: "tbl-1",
          name: "metrics",
          columns: ["city", "status", "tags", "count"],
          rows: [{ city: "Shanghai", status: "正常", tags: ["a", "b"], count: 42 }],
        },
      ],
    }

    assert.equal(isStaticTextRefreshSource(jsonSource), true)
    assert.deepEqual(clampRefreshSecondsForSource(jsonSource, 3), {
      seconds: TEXT_SOURCE_MIN_REFRESH_SEC,
      clamped: true,
    })
    assert.equal(TEXT_SOURCE_MIN_REFRESH_NOTICE, "文本类数据源最低刷新时间为10秒")

    const apiSource: DataSourceDef = {
      ...jsonSource,
      id: "ds-api-1",
      name: "API实时源",
      type: "api",
      connectorType: "api",
      dataCategory: "dynamic",
    }
    assert.equal(isStaticTextRefreshSource(apiSource), false)
    assert.deepEqual(clampRefreshSecondsForSource(apiSource, 1), {
      seconds: 1,
      clamped: false,
    })

    const committedStatic = normalizeDataSourceForCommit(jsonSource)
    assert.equal(committedStatic.refreshSec, 10)
    assert.equal(committedStatic.refreshPolicy?.presetId, "10s")

    const sidebarHtml = renderToStaticMarkup(
      React.createElement(DataSourceSidebar, {
        dataSources: [jsonSource],
        activeView: "connection",
        selectedSourceId: "ds-json-1",
        collapsed: false,
        onToggleCollapse: noop,
        onSelectAdd: noop,
        onSelectReplace: noop,
        onSelectSource: noop,
        onSelectTable: noop,
        onRenameSource: noop,
        onRefreshSource: noop,
        onResetSource: noop,
      }),
    )
    assert.ok(sidebarHtml.includes("bg-amber-400"))

    const sidebarSrc = fs.readFileSync(
      path.join(EDITOR_SRC_DIR, "components/modals/dataSource/DataSourceSidebar.tsx"),
      "utf8",
    )
    assert.ok(sidebarSrc.includes("初始化数据源"))
    assert.ok(sidebarSrc.includes("刷新数据"))

    const modalSrc = fs.readFileSync(
      path.join(EDITOR_SRC_DIR, "components/modals/DataSourceModal.tsx"),
      "utf8",
    )
    assert.ok(modalSrc.includes("是否保存数据源的修改？"))

    const bsConnHtml = renderToStaticMarkup(
      React.createElement(ConnectionDetailPanel, {
        source: jsonSource,
        runtimeMode: "bs",
        onRenameSource: noop,
        onUpdateRefreshPolicy: noop,
        onEditSource: noop,
        onDeleteSource: noop,
        onSelectTable: noop,
      }),
    )
    assert.ok(bsConnHtml.includes("下载文件"))
    assert.equal(bsConnHtml.includes("打开文件夹"), false)
    assert.ok(bsConnHtml.includes("点击左侧“添加新数据”按钮可以添加新的数据源"))
    assert.ok(bsConnHtml.includes("点击左侧的表格名称可以切换到对应的表格，查看或编辑数据"))

    const csConnHtml = renderToStaticMarkup(
      React.createElement(ConnectionDetailPanel, {
        source: jsonSource,
        runtimeMode: "cs",
        onRenameSource: noop,
        onUpdateRefreshPolicy: noop,
        onEditSource: noop,
        onDeleteSource: noop,
        onSelectTable: noop,
      }),
    )
    assert.equal(csConnHtml.includes("下载文件"), false)
    assert.ok(csConnHtml.includes("打开文件夹"))
  })

  it("Ch3 & Ch6: TableDetailPanel shows Str./123/[] badges, rowCarousel checkbox, disabled static table refresh, and non-destructive numeric preview fallback", () => {
    const staticTextCastSource: DataSourceDef = {
      id: "ds-cast",
      name: "类型转换测试",
      type: "json",
      connectorType: "json",
      endpoint: "",
      refreshSec: 0,
      sampleJson: JSON.stringify([{ label: "正常", tags: ["A"], qty: 7 }]),
      updatedAt: "",
      tables: [
        {
          id: "tbl-cast",
          name: "status_tbl",
          rowCarousel: true,
          columns: ["label", "tags", "qty"],
          rows: [{ label: "正常", tags: ["A"], qty: 7 }],
          columnSchemas: [
            { name: "label", originalName: "label", type: "number" },
            { name: "tags", originalName: "tags", type: "array" },
            { name: "qty", originalName: "qty", type: "number" },
          ],
        },
      ],
    }

    assert.equal(columnTypeToShortBadge("string"), "Str.")
    assert.equal(columnTypeToShortBadge("number"), "123")
    assert.equal(columnTypeToShortBadge("array"), "[]")

    const html = renderToStaticMarkup(
      React.createElement(TableDetailPanel, {
        source: staticTextCastSource,
        table: staticTextCastSource.tables![0]!,
        initialSubTab: "data",
        onBack: noop,
        onRenameTable: noop,
        onUpdateTableRefreshPolicy: noop,
        onUpdateTableSchema: noop,
        onToggleTableRowCarousel: noop,
      }),
    )

    assert.ok(html.includes("开启数据逐条轮播"))
    assert.ok(html.includes('aria-label="数据刷新频率" disabled'))
    assert.ok(html.includes(">123<"))
    assert.ok(html.includes(">[]<"))
    assert.ok(html.includes("正常"), "Non-numeric string cast to number must keep raw text in preview")

    const dynamicSource: DataSourceDef = {
      ...staticTextCastSource,
      type: "api",
      connectorType: "api",
      dataCategory: "dynamic",
    }
    const dynHtml = renderToStaticMarkup(
      React.createElement(TableDetailPanel, {
        source: dynamicSource,
        table: dynamicSource.tables![0]!,
        initialSubTab: "data",
        onBack: noop,
        onRenameTable: noop,
        onUpdateTableRefreshPolicy: noop,
        onUpdateTableSchema: noop,
      }),
    )
    assert.equal(dynHtml.includes('aria-label="数据刷新频率" disabled'), false)
  })

  it("Ch5: ReplaceDataSourceView groups by source card, marks used fields with *, defaults to 不替换, and remaps Chart/Kit/DataCondition", () => {
    const src1: DataSourceDef = {
      id: "ds-old",
      name: "旧监测JSON",
      type: "json",
      connectorType: "json",
      endpoint: "",
      filePath: "/data/old.json",
      refreshSec: 0,
      sampleJson: JSON.stringify([{ city: "Shanghai", value: 99, unused_col: "x" }]),
      updatedAt: "",
      tables: [
        {
          id: "t-old",
          name: "devices",
          columns: ["city", "value", "unused_col"],
          rows: [{ city: "Shanghai", value: 99, unused_col: "x" }],
        },
      ],
    }
    const src2: DataSourceDef = {
      id: "ds-new",
      name: "新监测JSON",
      type: "json",
      connectorType: "json",
      endpoint: "",
      filePath: "/data/new.json",
      refreshSec: 0,
      sampleJson: JSON.stringify([{ region: "Beijing", total: 120 }]),
      updatedAt: "",
      tables: [
        {
          id: "t-new",
          name: "devices_v2",
          columns: ["region", "total"],
          rows: [{ region: "Beijing", total: 120 }],
        },
      ],
    }

    const chartLayer: EditableLayer = {
      id: "chart-1",
      name: "柱状图",
      center: [0, 0, 0],
      size: [4, 1, 2],
      color: [0.1, 0.5, 0.8],
      category: "chart",
      chart: {
        kind: "bar",
        data: {
          rows: [],
          chart: {},
          sourceMode: "public",
          publicSourceId: "ds-old",
          publicTableId: "t-old",
          fieldBindings: {
            name: [{ field: "city" }],
            value: [{ field: "value", aggregation: "sum" }],
          },
        },
      },
    }

    const kitLayer: EditableLayer = {
      id: "kit-1",
      name: "文本卡片",
      center: [0, 0, 0],
      size: [3, 1, 1],
      color: [0.2, 0.4, 0.6],
      category: "suite",
      kit: {
        templateId: "free-000",
        widgetType: "widget.basic.text",
        source: {
          widgetType: "widget.basic.text",
          options: {
            __dt_source_mode: "public",
            __dt_public_source_id: "ds-old",
            __dt_public_table_id: "t-old",
            "related-fields": {
              '["text"]': [{ uid: ["c_private", "t_private", "city"] }],
            },
          },
        },
      },
    }

    const conds: DataConditionDef[] = [
      {
        id: "cond-1",
        name: "阈值条件",
        field: "value",
        operator: "gt",
        value: "50",
        groups: [
          {
            id: "g-1",
            rules: [
              { id: "r-1", sourceId: "ds-old:t-old", selector: "any", field: "value", operator: "gt", value: "50" },
            ],
          },
        ],
      },
    ]

    const usedByTbl = collectUsedFieldsBySourceTable([chartLayer, kitLayer], [src1, src2], conds)
    const usedSet = usedByTbl.get("ds-old:t-old")
    assert.ok(usedSet?.has("city"))
    assert.ok(usedSet?.has("value"))
    assert.equal(usedSet?.has("unused_col"), false)

    const usedKeys = new Set(["ds-old:t-old"])
    const replaceHtml = renderToStaticMarkup(
      React.createElement(ReplaceDataSourceView, {
        dataSources: [src1, src2],
        layers: [chartLayer, kitLayer],
        dataConditions: conds,
        usedSourceTableKeys: usedKeys,
        onApplyReplacement: noop,
      }),
    )
    assert.ok(replaceHtml.includes('data-testid="replace-source-card-ds-old"'))
    assert.ok(replaceHtml.includes('data-testid="replace-source-card-ds-new"'))
    assert.ok(replaceHtml.includes('aria-label="全选 旧监测JSON"'))

    const oldEntry = {
      key: "ds-old:t-old",
      source: src1,
      table: src1.tables![0]!,
      resolvedTable: src1.tables![0]!,
      used: true,
      columns: ["city", "value", "unused_col"],
    }
    const newEntry = {
      key: "ds-new:t-new",
      source: src2,
      table: src2.tables![0]!,
      resolvedTable: src2.tables![0]!,
      used: false,
      columns: ["region", "total"],
    }

    const defaultNoOpHtml = renderToStaticMarkup(
      React.createElement(ReplaceFieldMappingBody, {
        selectedEntries: [oldEntry],
        allEntries: [oldEntry, newEntry],
        targetByOldKey: {},
        mappingsByOldKey: {},
        usedFieldsByTable: usedByTbl,
        onChangeTarget: noop,
        onChangeFieldMapping: noop,
        onCancel: noop,
        onConfirm: noop,
      }),
    )
    assert.ok(defaultNoOpHtml.includes("devices(旧监测JSON)"))
    assert.ok(defaultNoOpHtml.includes(USED_FIELDS_REPLACE_TOOLTIP))
    assert.equal(defaultNoOpHtml.includes("原始字段"), false, "No mapping rows until a target table != 不替换 is selected")

    const mappedHtml = renderToStaticMarkup(
      React.createElement(ReplaceFieldMappingBody, {
        selectedEntries: [oldEntry],
        allEntries: [oldEntry, newEntry],
        targetByOldKey: { "ds-old:t-old": "ds-new:t-new" },
        mappingsByOldKey: {
          "ds-old:t-old": [
            { oldField: "city", newField: "region" },
            { oldField: "value", newField: "total" },
            { oldField: "unused_col", newField: REPLACE_NO_OP_FIELD },
          ],
        },
        usedFieldsByTable: usedByTbl,
        onChangeTarget: noop,
        onChangeFieldMapping: noop,
        onCancel: noop,
        onConfirm: noop,
      }),
    )
    assert.ok(mappedHtml.includes("原始字段"))
    assert.ok(mappedHtml.includes("替换后字段"))
    assert.ok(mappedHtml.includes('aria-label="已使用字段"'))

    const replaced = executeReplacementPlan({
      dataSources: [src1, src2],
      layers: [chartLayer, kitLayer],
      dataConditions: conds,
      plan: [
        {
          oldSourceId: "ds-old",
          oldTableId: "t-old",
          oldTableName: "devices",
          newSourceId: "ds-new",
          newTableId: "t-new",
          newTableName: "devices_v2",
          fieldMappings: [
            { oldField: "city", newField: "region" },
            { oldField: "value", newField: "total" },
          ],
        },
      ],
    })
    assert.equal(replaced.replacedLayerCount, 2)
    assert.equal(replaced.replacedConditionCount, 1)
    assert.equal(
      (
        replaced.layers[1]?.kit?.source?.options?.["related-fields"] as Record<
          string,
          Array<{ uid: string[] }>
        >
      )?.['["text"]']?.[0]?.uid[2],
      "region",
    )
    assert.equal(replaced.dataConditions[0]?.groups?.[0]?.rules?.[0]?.field, "total")
  })

  it("Ch3 & Ch6: ChartDataEditor and KitDataEditor expose 看板公共数据 search/add/table and public+private 重命名/修改类型 menus", () => {
    const ds: DataSourceDef = {
      id: "ds-pub",
      name: "公共表",
      type: "json",
      connectorType: "json",
      endpoint: "",
      refreshSec: 0,
      sampleJson: JSON.stringify([{ name: "A", val: 10, items: [1, 2] }]),
      updatedAt: "",
      tables: [
        {
          id: "t-pub",
          name: "pub_tbl",
          columns: ["name", "val", "items"],
          rows: [{ name: "A", val: 10, items: [1, 2] }],
          columnTypes: { name: "string", val: "number", items: "array" },
        },
      ],
    }

    const chartLayer: EditableLayer = {
      id: "chart-pub",
      name: "Bar",
      center: [0, 0, 0],
      size: [4, 1, 2],
      color: [0.1, 0.2, 0.3],
      category: "chart",
      chart: {
        kind: "bar",
        data: {
          rows: [{ name: "A", val: 10 }],
          chart: {},
          sourceMode: "public",
          publicSourceId: "ds-pub",
          publicTableId: "t-pub",
        },
      },
    }

    const kitLayer: EditableLayer = {
      id: "kit-pub",
      name: "Text",
      center: [0, 0, 0],
      size: [3, 1, 1],
      color: [0.2, 0.3, 0.4],
      category: "suite",
      kit: {
        templateId: "free-000",
        widgetType: "widget.basic.text",
        source: {
          widgetType: "widget.basic.text",
          options: {
            __dt_source_mode: "public",
            __dt_public_source_id: "ds-pub",
            __dt_public_table_id: "t-pub",
          },
          privateData: {
            fields: [{ uid: "f_1", alias: "文本", type: "string" }],
            rows: [{ f_1: "Hello" }],
          },
        },
      },
    }

    const chartHtml = renderToStaticMarkup(
      React.createElement(ChartDataEditor, {
        layer: chartLayer,
        disabled: false,
        onUpdateLayer: noop,
        dataSources: [ds],
        onUpdatePublicTableSchema: noop,
      }),
    )
    assert.ok(chartHtml.includes('placeholder="搜索... (区分大小写)"'))
    assert.ok(chartHtml.includes('aria-label="添加公共数据源"'))
    assert.ok(chartHtml.includes("Str."))
    assert.ok(chartHtml.includes("123"))
    assert.ok(chartHtml.includes("[]"))

    const kitHtml = renderToStaticMarkup(
      React.createElement(KitDataEditor, {
        layer: kitLayer,
        disabled: false,
        onUpdateLayer: noop,
        dataSources: [ds],
        onUpdatePublicTableSchema: noop,
      }),
    )
    assert.ok(kitHtml.includes('placeholder="搜索... (区分大小写)"'))
    assert.ok(kitHtml.includes("开启数据逐条轮播"))
    assert.ok(kitHtml.includes("Str."))
    assert.ok(kitHtml.includes("123"))
    assert.ok(kitHtml.includes("[]"))

    const modalBodySrc = fs.readFileSync(
      path.join(EDITOR_SRC_DIR, "components/modals/DataSourceModal.tsx"),
      "utf8",
    )
    assert.ok(modalBodySrc.includes("handleToggleTableRowCarousel"))

    const sceneEditorSrc = fs.readFileSync(
      path.join(EDITOR_SRC_DIR, "components/SceneEditor.tsx"),
      "utf8",
    )
    assert.ok(sceneEditorSrc.includes('showToast("数据刷新成功")'))
    assert.ok(sceneEditorSrc.includes("projectDataSourcesApi.replaceAll"))
    assert.ok(sceneEditorSrc.includes("projectDataSourcesApi.updateTableSchema"))
  })
})

describe("Exported DataSourceModalBody smoke guard", () => {
  it("keeps DataSourceModalBody renderable with unsaved guard", () => {
    const html = renderToStaticMarkup(
      React.createElement(DataSourceModalBody, {
        onOpenChange: noop,
        mode: "add",
        dataSources: [],
        projectParams: [],
        onSave: noop,
      }),
    )
    assert.ok(html.includes('data-testid="ds-modal-body"'))
  })
})
