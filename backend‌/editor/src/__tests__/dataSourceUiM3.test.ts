import assert from "node:assert/strict"
import fs from "node:fs"
import path from "node:path"
import { describe, it } from "node:test"
import React from "react"
import { renderToStaticMarkup } from "react-dom/server"

import { EditorToolbar } from "@/components/EditorToolbar"
import { InspectorPanel } from "@/components/InspectorPanel"
import {
  DataConditionsBody,
  DataConditionsModal,
  resolveDataSourceFieldsMap,
} from "@/components/modals/DataConditionsModal"
import {
  DataSourceModal,
  DataSourceModalBody,
  buildMergedLiveTable,
  collectUsedSourceTableKeys,
  mergeExecutedSourceResult,
  mergeLiveCacheIntoDataSource,
  reconcileColumnSchemas,
} from "@/components/modals/DataSourceModal"
import { ProjectSettingsBody } from "@/components/modals/ProjectSettingsModal"
import {
  buildApiRequestConfigSignature,
  stripApiJsonPathForAutoMode,
} from "@/components/modals/dataSource/ApiConnectorForm"
import {
  ApiJsonPathEditor,
  JsonNodePickerBody,
  addJsonPathTable,
} from "@/components/modals/dataSource/ApiJsonPathModal"
import { ConnectionDetailPanel } from "@/components/modals/dataSource/ConnectionDetailPanel"
import { ConnectorCatalogGrid } from "@/components/modals/dataSource/ConnectorCatalogGrid"
import { ConnectorFormBody } from "@/components/modals/dataSource/ConnectorFormModal"
import {
  DatabaseConnectorForm,
  buildCommittedDbTables,
  buildCommittedSqlTables,
  buildDbQueryConfigSignature,
  handleConnectionHistoryEscape,
} from "@/components/modals/dataSource/DatabaseConnectorForm"
import { FileConnectorForm } from "@/components/modals/dataSource/FileConnectorForm"
import { DataSourceSidebar } from "@/components/modals/dataSource/DataSourceSidebar"
import {
  ReplaceDataSourceView,
  ReplaceFieldMappingBody,
  buildTableEntries,
  executeReplacementPlan,
} from "@/components/modals/dataSource/ReplaceDataSourceView"
import {
  StreamConnectorForm,
  applyPostMessageTestPayload,
  syncStreamDraftTablesFromResolved,
} from "@/components/modals/dataSource/StreamConnectorForm"
import { TableDetailPanel } from "@/components/modals/dataSource/TableDetailPanel"
import {
  createDefaultSourceForConnector,
  handleInlineRenameEscape,
  normalizeDataSourceForCommit,
  resolveSourcePreviewTables,
} from "@/components/modals/dataSource/types"
import type {
  ConnectionHistoryEntry,
  DataConditionDef,
  DataSourceDef,
  ProjectParamItem,
} from "@/lib/api"
import { dataWebhookApi } from "@/lib/api"
import {
  AUTO_REFRESH_NOTICE,
  CONNECTOR_CATALOG,
  CONDITION_OPERATORS,
  CONDITION_SELECTORS,
  FILE_COPY_TO_ROOT_NOTE,
  READ_ONLY_DATA_NOTICE,
  RED_BOXED_CONNECTOR_TYPES,
  REPLACE_EMPTY_NOTICE,
  REPLACE_NO_OP_FIELD,
  applyDataSourceReplacement,
  checkConnectorPlanAccess,
  computeDataSourceConfigFingerprint,
  executeDataSource,
  getConnectorMeta,
  getConnectorThumbnailUrl,
  isUnmentionedSiblingTable,
  parsePayloadToTables,
} from "@/lib/dataEngine"
import { DEFAULT_BOARD_SETTINGS, type EditableLayer } from "@/lib/editorTypes"

const REPO_ROOT = process.cwd()
const EDITOR_SRC_DIR = path.join(REPO_ROOT, "backend\u200c", "editor", "src")
const noop = () => {}

function makeChartLayer(id: string, sourceId: string, tableId?: string): EditableLayer {
  return {
    id,
    name: `Chart-${id}`,
    center: [0, 0, 0],
    size: [4, 1, 2.5],
    color: [0.1, 0.5, 0.9],
    category: "chart",
    chart: {
      kind: "bar",
      data: {
        rows: [{ name: "A", value: 10 }],
        chart: {},
        sourceMode: "public",
        publicSourceId: sourceId,
        ...(tableId ? { publicTableId: tableId } : {}),
      },
    },
  }
}

function makeKitLayerWithSourceOptions(id: string, sourceId: string, tableId?: string): EditableLayer {
  return {
    id,
    name: `KitSource-${id}`,
    center: [0, 0, 0],
    size: [3, 1, 1.5],
    color: [0.2, 0.5, 0.8],
    category: "suite",
    kit: {
      templateId: "free-000",
      widgetType: "widget.basic.card-v2",
      source: {
        widgetType: "widget.basic.card-v2",
        options: {
          __dt_source_mode: "public",
          __dt_public_source_id: sourceId,
          ...(tableId ? { __dt_public_table_id: tableId } : {}),
        },
      },
    },
  }
}

function makeKitLayerWithDirectOptions(id: string, sourceId: string, tableId?: string): EditableLayer {
  return {
    id,
    name: `KitDirect-${id}`,
    center: [0, 0, 0],
    size: [3, 1, 1.5],
    color: [0.2, 0.5, 0.8],
    category: "suite",
    kit: {
      templateId: "free-000",
      widgetType: "widget.basic.card-v2",
      options: {
        __dt_source_mode: "public",
        __dt_public_source_id: sourceId,
        ...(tableId ? { __dt_public_table_id: tableId } : {}),
      },
    } as unknown as EditableLayer["kit"],
  }
}

function extractButtonHtmlByConnectorType(html: string, connectorType: string): string {
  const marker = `data-connector-type="${connectorType}"`
  const idx = html.indexOf(marker)
  assert.ok(idx !== -1, `Expected connector card for ${connectorType}`)
  const start = html.lastIndexOf("<button", idx)
  const end = html.indexOf("</button>", idx)
  assert.ok(start !== -1 && end !== -1, `Expected complete <button> for ${connectorType}`)
  return html.slice(start, end + "</button>".length)
}

describe("M3 UI Component & SSR Parity Verification", () => {
  it("a) DataSourceModalBody & DataSourceSidebar render sidebar controls, badges, and States A–D", () => {
    const closedHtml = renderToStaticMarkup(
      React.createElement(DataSourceModal, {
        open: false,
        onOpenChange: noop,
        mode: "add",
        dataSources: [],
        projectParams: [],
        onSave: noop,
      }),
    )
    assert.equal(closedHtml, "")

    const dsUnsaved: DataSourceDef = {
      id: "ds-1",
      name: "订单API",
      type: "api",
      connectorType: "api",
      endpoint: "https://api.example.com/orders",
      method: "GET",
      refreshSec: 60,
      sampleJson: JSON.stringify([{ id: 1, amount: 99 }]),
      updatedAt: "2026-11-30T10:00:00Z",
      lastImportedAt: "2026-11-30T10:00:00Z",
      unsaved: true,
      tables: [
        { id: "tbl-used", name: "used_orders", columns: ["id", "amount"], rows: [{ id: 1, amount: 99 }] },
        { id: "tbl-unused", name: "unused_logs", columns: ["msg"], rows: [{ msg: "ok" }] },
      ],
    }

    const usedKeys = new Set<string>(["ds-1:tbl-used"])

    // Sidebar expanded + State A (ConnectorCatalogGrid)
    const stateAHtml = renderToStaticMarkup(
      React.createElement(DataSourceModalBody, {
        onOpenChange: noop,
        mode: "add",
        initialTab: "add",
        dataSources: [dsUnsaved],
        projectParams: [],
        usedSourceTableKeys: usedKeys,
        onSave: noop,
      }),
    )
    assert.ok(stateAHtml.includes("添加新数据"))
    assert.ok(stateAHtml.includes("替换数据源"))
    assert.ok(stateAHtml.includes("点击收起"))
    assert.ok(stateAHtml.includes('aria-label="搜索"'))
    assert.ok(stateAHtml.includes("unsaved"))
    assert.ok(stateAHtml.includes("(未使用)"))

    // Sidebar collapsed state
    const collapsedSidebarHtml = renderToStaticMarkup(
      React.createElement(DataSourceSidebar, {
        dataSources: [dsUnsaved],
        activeView: "add",
        collapsed: true,
        usedSourceTableKeys: usedKeys,
        onToggleCollapse: noop,
        onSelectAdd: noop,
        onSelectReplace: noop,
        onSelectSource: noop,
        onSelectTable: noop,
        onRenameSource: noop,
      }),
    )
    assert.ok(collapsedSidebarHtml.includes('data-collapsed="true"'))
    assert.ok(collapsedSidebarHtml.includes("展开"))

    // State A: 4 categories + all 13 red-boxed card labels without corner badges
    for (const cat of ["接口", "文件", "数据库", "其他"]) {
      assert.ok(stateAHtml.includes(cat), `Missing category ${cat}`)
    }
    for (const connType of RED_BOXED_CONNECTOR_TYPES) {
      const meta = getConnectorMeta(connType)
      assert.ok(stateAHtml.includes(meta.label), `Missing red-boxed connector label ${meta.label}`)
      const cardHtml = extractButtonHtmlByConnectorType(stateAHtml, connType)
      assert.equal(cardHtml.includes("minPlan"), false, `Connector ${connType} must not show corner badge`)
      assert.equal(cardHtml.includes(">基<"), false, `Connector ${connType} must not show 基 badge`)
    }

    // Free plan tier gating check (catalog + dataEngine contract)
    const freeCatalogHtml = renderToStaticMarkup(
      React.createElement(ConnectorCatalogGrid, {
        planTier: "free",
        onSelectConnector: noop,
        onOpenPlanSettings: noop,
      }),
    )
    assert.ok(freeCatalogHtml.includes("当前套餐：免费版"))
    const wsAccess = checkConnectorPlanAccess("websocket", "free")
    assert.equal(wsAccess.allowed, false)
    assert.equal(wsAccess.badgeText, "基")
    const catalogSource = fs.readFileSync(
      path.join(EDITOR_SRC_DIR, "components/modals/dataSource/ConnectorCatalogGrid.tsx"),
      "utf8",
    )
    assert.ok(catalogSource.includes("基础套餐功能提示"))

    // State B: ConnectionDetailPanel
    const stateBHtml = renderToStaticMarkup(
      React.createElement(DataSourceModalBody, {
        onOpenChange: noop,
        mode: "edit",
        initialSourceId: "ds-1",
        dataSources: [dsUnsaved],
        projectParams: [],
        usedSourceTableKeys: usedKeys,
        onSave: noop,
      }),
    )
    for (const label of ["不刷新", "每天", "每3小时", "每小时", "每分钟", "每10秒", "每秒", "自定义"]) {
      assert.ok(stateBHtml.includes(label), `Missing refresh option ${label}`)
    }
    assert.ok(stateBHtml.includes(AUTO_REFRESH_NOTICE))
    assert.ok(stateBHtml.includes("修改数据源"))
    assert.ok(stateBHtml.includes("删除数据源"))
    assert.equal(stateBHtml.includes("打开文件夹"), false, "B/S mode must hide 打开文件夹")

    const csFileSource: DataSourceDef = {
      ...createDefaultSourceForConnector("excel"),
      id: "ds-excel-cs",
      filePath: "/data/report.xlsx",
      copyToProjectRoot: true,
    }
    const csDetailHtml = renderToStaticMarkup(
      React.createElement(ConnectionDetailPanel, {
        source: csFileSource,
        runtimeMode: "cs",
        onRenameSource: noop,
        onUpdateRefreshPolicy: noop,
        onEditSource: noop,
        onDeleteSource: noop,
        onSelectTable: noop,
      }),
    )
    assert.ok(csDetailHtml.includes("打开文件夹"), "C/S mode with copyToProjectRoot should show 打开文件夹")

    const customRefreshSource: DataSourceDef = {
      ...dsUnsaved,
      refreshSec: 15,
      refreshPolicy: {
        enabled: true,
        intervalSec: 15,
        mode: "custom",
        presetId: "custom",
        customSec: 15,
      },
    }
    const customRefreshHtml = renderToStaticMarkup(
      React.createElement(ConnectionDetailPanel, {
        source: customRefreshSource,
        runtimeMode: "bs",
        onRenameSource: noop,
        onUpdateRefreshPolicy: noop,
        onEditSource: noop,
        onDeleteSource: noop,
        onSelectTable: noop,
      }),
    )
    assert.ok(customRefreshHtml.includes('aria-label="自定义刷新频率（秒）"'))
    assert.ok(customRefreshHtml.includes('value="15"'))

    // State C: TableDetailPanel (1500 rows bounded at 100 preview rows + schema tab)
    const manyRows = Array.from({ length: 1500 }, (_, i) => ({
      code: `Row-${String(i + 1).padStart(4, "0")}`,
      score: (i % 7) + 10,
      created: "2026-11-30",
    }))
    const largeSource: DataSourceDef = {
      id: "ds-large",
      name: "LargeTableSrc",
      type: "json",
      connectorType: "json",
      endpoint: "",
      refreshSec: 0,
      sampleJson: "",
      updatedAt: "",
      config: {
        cachedData: manyRows,
      },
      tables: [
        {
          id: "tbl-large",
          name: "metrics_1500",
          columns: ["code", "score", "created"],
          rows: manyRows,
          columnSchemas: [
            { name: "编号", originalName: "code", alias: "编号", type: "string" },
            { name: "分值", originalName: "score", alias: "分值", type: "number" },
            { name: "日期", originalName: "created", alias: "日期", type: "date" },
          ],
        },
      ],
    }

    const tableDataHtml = renderToStaticMarkup(
      React.createElement(TableDetailPanel, {
        source: largeSource,
        table: largeSource.tables![0]!,
        initialSubTab: "data",
        onBack: noop,
        onRenameTable: noop,
        onUpdateTableRefreshPolicy: noop,
        onUpdateTableSchema: noop,
      }),
    )
    assert.ok(tableDataHtml.includes("根据数据源统一设置"))
    assert.ok(tableDataHtml.includes("全部1500条，预览100条"))
    assert.ok(tableDataHtml.includes(READ_ONLY_DATA_NOTICE))
    assert.ok(tableDataHtml.includes(">1<"))
    assert.ok(tableDataHtml.includes(">100<"))
    assert.equal(tableDataHtml.includes(">101<"), false, "Preview rows must cap at 100")

    const tableSchemaHtml = renderToStaticMarkup(
      React.createElement(TableDetailPanel, {
        source: largeSource,
        table: largeSource.tables![0]!,
        initialSubTab: "schema",
        onBack: noop,
        onRenameTable: noop,
        onUpdateTableRefreshPolicy: noop,
        onUpdateTableSchema: noop,
      }),
    )
    for (const hdr of ["字段名", "原始字段名", "字段类型"]) {
      assert.ok(tableSchemaHtml.includes(hdr), `Missing schema header ${hdr}`)
    }
    for (const colType of ["字符串", "数字", "日期/时间", "数组", "布尔"]) {
      assert.ok(tableSchemaHtml.includes(colType), `Missing column type option ${colType}`)
    }

    // State D: ReplaceDataSourceView empty vs replaceable + ReplaceFieldMappingBody
    const replaceEmptyHtml = renderToStaticMarkup(
      React.createElement(ReplaceDataSourceView, {
        dataSources: [dsUnsaved],
        layers: [],
        dataConditions: [],
        usedSourceTableKeys: new Set<string>(),
        onApplyReplacement: noop,
      }),
    )
    assert.ok(replaceEmptyHtml.includes(REPLACE_EMPTY_NOTICE))

    const dsTarget: DataSourceDef = {
      id: "ds-2",
      name: "新订单MySQL",
      type: "mysql",
      connectorType: "mysql",
      endpoint: "",
      refreshSec: 0,
      sampleJson: "[]",
      updatedAt: "",
      tables: [
        {
          id: "tbl-new",
          name: "orders_v2",
          columns: ["id", "total_price"],
          rows: [{ id: 1, total_price: 200 }],
        },
      ],
    }
    const replaceListHtml = renderToStaticMarkup(
      React.createElement(ReplaceDataSourceView, {
        dataSources: [dsUnsaved, dsTarget],
        layers: [makeChartLayer("c1", "ds-1", "tbl-used")],
        dataConditions: [],
        usedSourceTableKeys: usedKeys,
        onApplyReplacement: noop,
      }),
    )
    assert.ok(replaceListHtml.includes("选择数据表"))
    assert.ok(replaceListHtml.includes("全选"))
    assert.ok(replaceListHtml.includes("(未使用)"))
    assert.ok(replaceListHtml.includes("已绑定"))

    const mappingBodyHtml = renderToStaticMarkup(
      React.createElement(ReplaceFieldMappingBody, {
        selectedEntries: [
          {
            key: "ds-1:tbl-used",
            source: dsUnsaved,
            table: dsUnsaved.tables![0]!,
            resolvedTable: dsUnsaved.tables![0]!,
            used: true,
            columns: ["id", "amount"],
          },
        ],
        allEntries: [
          {
            key: "ds-1:tbl-used",
            source: dsUnsaved,
            table: dsUnsaved.tables![0]!,
            resolvedTable: dsUnsaved.tables![0]!,
            used: true,
            columns: ["id", "amount"],
          },
          {
            key: "ds-2:tbl-new",
            source: dsTarget,
            table: dsTarget.tables![0]!,
            resolvedTable: dsTarget.tables![0]!,
            used: false,
            columns: ["id", "total_price"],
          },
        ],
        targetByOldKey: { "ds-1:tbl-used": "ds-2:tbl-new" },
        mappingsByOldKey: {
          "ds-1:tbl-used": [
            { oldField: "id", newField: "id" },
            { oldField: "amount", newField: REPLACE_NO_OP_FIELD },
          ],
        },
        onChangeTarget: noop,
        onChangeFieldMapping: noop,
        onCancel: noop,
        onConfirm: noop,
      }),
    )
    assert.ok(mappingBodyHtml.includes("不替换"))
    assert.ok(mappingBodyHtml.includes(`value="${REPLACE_NO_OP_FIELD}"`))
    assert.ok(mappingBodyHtml.includes("新订单MySQL / orders_v2"))
    assert.ok(mappingBodyHtml.includes("total_price"))
    assert.ok(mappingBodyHtml.includes("数据结构存在差异"))
  })

  it("a.6) collectUsedSourceTableKeys detects ChartDataEditor, KitDataEditor (both option paths), and dataConditions", () => {
    const ds1: DataSourceDef = {
      id: "ds-chart",
      name: "ChartSrc",
      type: "api",
      endpoint: "",
      refreshSec: 0,
      sampleJson: "[]",
      updatedAt: "",
      tables: [
        { id: "t-first", name: "first_tbl" },
        { id: "t-second", name: "second_tbl" },
      ],
    }
    const ds2: DataSourceDef = {
      id: "ds-kit-src",
      name: "KitSourceOpts",
      type: "json",
      endpoint: "",
      refreshSec: 0,
      sampleJson: "[]",
      updatedAt: "",
      tables: [{ id: "t-kit1", name: "kit_tbl1" }],
    }
    const ds3: DataSourceDef = {
      id: "ds-kit-direct",
      name: "KitDirectOpts",
      type: "csv",
      endpoint: "",
      refreshSec: 0,
      sampleJson: "[]",
      updatedAt: "",
      tables: [{ id: "t-kit2", name: "kit_tbl2" }],
    }
    const ds4: DataSourceDef = {
      id: "ds-cond",
      name: "CondSrc",
      type: "mysql",
      endpoint: "",
      refreshSec: 0,
      sampleJson: "[]",
      updatedAt: "",
      tables: [{ id: "t-cond", name: "cond_tbl" }],
    }

    const layers: EditableLayer[] = [
      makeChartLayer("l-chart", "ds-chart"), // publicTableId omitted -> falls back to t-first
      makeKitLayerWithSourceOptions("l-kit1", "ds-kit-src", "t-kit1"),
      makeKitLayerWithDirectOptions("l-kit2", "ds-kit-direct"), // falls back to t-kit2
    ]
    const conditions: DataConditionDef[] = [
      {
        id: "c1",
        name: "Cond1",
        field: "v",
        operator: "gt",
        value: "1",
        groups: [
          {
            id: "g1",
            rules: [
              { id: "r1", sourceId: "$current", field: "v", operator: "gt", value: "1" },
              { id: "r2", sourceId: "builtin:project-params", field: "env", operator: "eq", value: "prod" },
              { id: "r3", sourceId: "ds-cond:t-cond", field: "status", operator: "eq", value: "ok" },
            ],
          },
        ],
      },
    ]

    const keys = collectUsedSourceTableKeys(layers, [ds1, ds2, ds3, ds4], conditions)
    assert.ok(keys.has("ds-chart:t-first"))
    assert.equal(keys.has("ds-chart:t-second"), false)
    assert.ok(keys.has("ds-kit-src:t-kit1"))
    assert.ok(keys.has("ds-kit-direct:t-kit2"))
    assert.ok(keys.has("ds-cond:t-cond"))
    assert.equal(keys.has("$current:default"), false)
    assert.equal(keys.has("builtin:project-params:default"), false)
  })

  it("b) All 13 red-boxed connector forms, ApiJsonPathEditor, and JsonNodePickerBody render exact fields and defaults", () => {
    const baseProps = {
      projectId: "11111111-1111-4111-8111-111111111111",
      projectParams: [{ key: "env", value: "prod" }] satisfies ProjectParamItem[],
      connectionHistory: [],
      onUpdateConnectionHistory: noop,
      onConfirm: noop,
      onCancel: noop,
    }

    // 1. API
    const apiHtml = renderToStaticMarkup(
      React.createElement(ConnectorFormBody, {
        ...baseProps,
        connectorType: "api",
      }),
    )
    for (const token of [
      "apiv2",
      "1 步骤一：发送请求",
      "发送",
      "请求参数",
      "认证",
      "请求头",
      "请求体",
      "脚本",
      "变量",
      "签名密钥",
      "响应",
    ]) {
      assert.ok(apiHtml.includes(token), `API form missing ${token}`)
    }

    const apiJsonPathSource: DataSourceDef = {
      ...createDefaultSourceForConnector("api"),
      parseMode: "jsonPath",
      tables: [{ id: "tbl-a", name: "seriesA", jsonPath: "$.items" }],
    }
    const jsonPathHtml = renderToStaticMarkup(
      React.createElement(ApiJsonPathEditor, {
        source: apiJsonPathSource,
        rawPayload: { items: [{ city: "Shanghai", count: 42 }] },
        onChange: noop,
      }),
    )
    assert.ok(jsonPathHtml.includes("添加数据表"))
    assert.ok(jsonPathHtml.includes("+ 添加空字段"))
    assert.ok(jsonPathHtml.includes("选择JSON节点"))

    const pickerHtml = renderToStaticMarkup(
      React.createElement(JsonNodePickerBody, {
        rawPayload: { items: [{ city: "Shanghai", count: 42 }] },
        onRefetchData: noop,
        onCancel: noop,
        onConfirm: noop,
      }),
    )
    for (const btn of ["全选下一层", "重置", "编辑节点", "重新获取数据"]) {
      assert.ok(pickerHtml.includes(btn), `JsonNodePickerBody missing ${btn}`)
    }

    // 2. WebSocket (pull mode + push cumulative mode)
    const wsPullHtml = renderToStaticMarkup(
      React.createElement(ConnectorFormBody, {
        ...baseProps,
        connectorType: "websocket",
      }),
    )
    for (const tok of ["新的Websocket数据", "Socket.io", "Ws", "主动拉取数据", "等待推送数据", "事件名", "事件参数", "字段名", "字段类型", "数据字段名"]) {
      assert.ok(wsPullHtml.includes(tok), `WebSocket pull form missing ${tok}`)
    }

    const wsPushAppendSource = createDefaultSourceForConnector("websocket")
    wsPushAppendSource.config = {
      ...wsPushAppendSource.config,
      wsMode: "push",
      streamMode: "append",
      maxRows: 100,
    }
    const wsPushHtml = renderToStaticMarkup(
      React.createElement(ConnectorFormBody, {
        ...baseProps,
        connectorType: "websocket",
        initialSource: wsPushAppendSource,
      }),
    )
    assert.ok(wsPushHtml.includes("数据响应"))
    assert.ok(wsPushHtml.includes("最大数据量"))
    assert.ok(wsPushHtml.includes('value="100"'))

    // 3. Webhook
    const webhookAppendSource = createDefaultSourceForConnector("webhook", baseProps.projectId)
    webhookAppendSource.config = {
      ...webhookAppendSource.config,
      streamMode: "append",
      maxRows: 100,
    }
    const webhookHtml = renderToStaticMarkup(
      React.createElement(ConnectorFormBody, {
        ...baseProps,
        connectorType: "webhook",
        initialSource: webhookAppendSource,
      }),
    )
    assert.ok(webhookHtml.includes("新的Webhook数据"))
    assert.ok(webhookHtml.includes(">POST<"))
    assert.ok(webhookHtml.includes(">确认<"))
    assert.ok(webhookHtml.includes("最大数据量"))
    assert.ok(webhookHtml.includes('value="100"'))

    // 4. PostMessage
    const pmAppendSource = createDefaultSourceForConnector("postmessage")
    pmAppendSource.config = {
      ...pmAppendSource.config,
      streamMode: "append",
      maxRows: 50,
    }
    const pmHtml = renderToStaticMarkup(
      React.createElement(ConnectorFormBody, {
        ...baseProps,
        connectorType: "postmessage",
        initialSource: pmAppendSource,
      }),
    )
    assert.ok(pmHtml.includes("PostMessage消息"))
    assert.ok(pmHtml.includes("linkId"))
    assert.ok(pmHtml.includes("最大数据量"))
    assert.ok(pmHtml.includes('value="50"'))

    // 5–7. File connectors (Excel, CSV, JSON)
    const excelHtml = renderToStaticMarkup(
      React.createElement(ConnectorFormBody, { ...baseProps, connectorType: "excel" }),
    )
    assert.ok(excelHtml.includes("新的Excel数据"))
    assert.ok(excelHtml.includes('accept=".xlsx,.xls"'))
    assert.ok(excelHtml.includes("是否拷贝数据文件到项目根目录"))
    assert.ok(excelHtml.includes(FILE_COPY_TO_ROOT_NOTE))
    assert.ok(excelHtml.includes('id="file-copy-to-root"') && excelHtml.includes("disabled"))

    const csvHtml = renderToStaticMarkup(
      React.createElement(ConnectorFormBody, { ...baseProps, connectorType: "csv" }),
    )
    assert.ok(csvHtml.includes("新的CSV数据"))
    assert.ok(csvHtml.includes('accept=".csv"'))
    assert.ok(csvHtml.includes("UTF-8"))

    const jsonHtml = renderToStaticMarkup(
      React.createElement(ConnectorFormBody, { ...baseProps, connectorType: "json" }),
    )
    assert.ok(jsonHtml.includes("新的JSON数据"))
    assert.ok(jsonHtml.includes('accept=".json"'))

    // 8. MySQL
    const mysqlHtml = renderToStaticMarkup(
      React.createElement(ConnectorFormBody, { ...baseProps, connectorType: "mysql" }),
    )
    for (const tok of ["新的Mysql", "3306", "root", "字符集", "SSL", "连接历史", "表/视图", "SQL"]) {
      assert.ok(mysqlHtml.includes(tok), `MySQL form missing ${tok}`)
    }

    // 9. SQL Server
    const mssqlHtml = renderToStaticMarkup(
      React.createElement(ConnectorFormBody, { ...baseProps, connectorType: "sqlserver" }),
    )
    for (const tok of ["新的SQL Server", "1433", "sa", "版本", "SSL/TLS", "信任服务器证书"]) {
      assert.ok(mssqlHtml.includes(tok), `SQL Server form missing ${tok}`)
    }

    // 10. PostgreSQL
    const pgHtml = renderToStaticMarkup(
      React.createElement(ConnectorFormBody, { ...baseProps, connectorType: "postgresql" }),
    )
    for (const tok of ["新的Pgsql", "5432", "postgres", "默认数据库", "数据库模式"]) {
      assert.ok(pgHtml.includes(tok), `PostgreSQL form missing ${tok}`)
    }

    // 11. MongoDB (collection mode ONLY, no SQL radio)
    const mongoHtml = renderToStaticMarkup(
      React.createElement(ConnectorFormBody, { ...baseProps, connectorType: "mongodb" }),
    )
    assert.ok(mongoHtml.includes("新的MongoDB"))
    assert.ok(mongoHtml.includes("27017"))
    assert.ok(mongoHtml.includes("搜索集合..."))
    assert.equal(mongoHtml.includes('name="db-query-mode"'), false, "MongoDB must not render SQL mode radio")

    // 12. InfluxDB (Cloud hides 组织名; OSS reveals 组织名)
    const influxCloudHtml = renderToStaticMarkup(
      React.createElement(ConnectorFormBody, { ...baseProps, connectorType: "influxdb" }),
    )
    assert.ok(influxCloudHtml.includes("新的InfluxDB"))
    assert.ok(influxCloudHtml.includes("部署"))
    assert.ok(influxCloudHtml.includes("Cloud"))
    assert.ok(influxCloudHtml.includes("OSS"))
    assert.ok(influxCloudHtml.includes("InfluxDB 3"))
    assert.ok(influxCloudHtml.includes("InfluxDB 2"))
    assert.equal(influxCloudHtml.includes("组织名"), false, "InfluxDB Cloud must hide 组织名")

    const influxOssSource = createDefaultSourceForConnector("influxdb")
    influxOssSource.config = {
      ...influxOssSource.config,
      deployment: "OSS",
      influxVersion: "InfluxDB 2",
      mode: "sql",
    }
    const influxOssHtml = renderToStaticMarkup(
      React.createElement(ConnectorFormBody, {
        ...baseProps,
        connectorType: "influxdb",
        initialSource: influxOssSource,
      }),
    )
    assert.ok(influxOssHtml.includes("组织名"), "InfluxDB OSS must show 组织名")
    assert.ok(influxOssHtml.includes("Flux"))

    // 13. SQLite (.db upload only, no host/port/password)
    const sqliteHtml = renderToStaticMarkup(
      React.createElement(ConnectorFormBody, { ...baseProps, connectorType: "sqlite" }),
    )
    assert.ok(sqliteHtml.includes("新的sqlite数据"))
    assert.ok(sqliteHtml.includes('accept=".db"'))
    assert.ok(sqliteHtml.includes("点击 或拖拽添加db文件"))
    assert.equal(sqliteHtml.includes("主机号"), false, "SQLite must not render host field")
    assert.equal(sqliteHtml.includes("端口号"), false, "SQLite must not render port field")
    assert.equal(sqliteHtml.includes(">密码<"), false, "SQLite must not render password field")
  })

  it("c) DataConditionsModal & DataConditionsBody render closed='', resolveDataSourceFieldsMap, OR/AND, special tokens, 6 selectors, and 10 operators", () => {
    const closedHtml = renderToStaticMarkup(
      React.createElement(DataConditionsModal, {
        open: false,
        onOpenChange: noop,
        dataConditions: [],
        dataSources: [],
        onSave: noop,
      }),
    )
    assert.equal(closedHtml, "")

    const ds: DataSourceDef = {
      id: "ds-cond-ui",
      name: "告警源",
      type: "json",
      endpoint: "",
      refreshSec: 0,
      sampleJson: JSON.stringify([{ temp: 90, city: "Beijing" }]),
      updatedAt: "",
      tables: [
        {
          id: "tbl-sensor",
          name: "传感器表",
          columns: ["temp", "city"],
          rows: [{ temp: 90, city: "Beijing" }],
        },
      ],
    }
    const params: ProjectParamItem[] = [{ key: "threshold", value: "80" }]

    const fieldsMap = resolveDataSourceFieldsMap([ds], params)
    assert.deepEqual(fieldsMap.get("ds-cond-ui"), ["temp", "city"])
    assert.deepEqual(fieldsMap.get("ds-cond-ui:tbl-sensor"), ["temp", "city"])
    assert.deepEqual(fieldsMap.get("builtin:project-params"), ["threshold"])

    // Build condition exercising all 6 CONDITION_SELECTORS, all 10 CONDITION_OPERATORS,
    // all special sources (<行号>, <倒数行号>, <数据条数>, 项目参数), and OR/AND groups
    const richConditions: DataConditionDef[] = [
      {
        id: "cond-1",
        name: "复合告警条件",
        folder: "监控组",
        field: "temp",
        operator: "gt",
        value: "80",
        groups: [
          {
            id: "g1",
            rules: [
              { id: "r1", sourceId: "$current", selector: "first", field: "$row", operator: "eq", value: "1" },
              { id: "r2", sourceId: "$current", selector: "last", field: "$reverse-row", operator: "gt", value: "0" },
              { id: "r3", sourceId: "$current", selector: "any", field: "$count", operator: "lt", value: "100" },
              { id: "r4", sourceId: "builtin:project-params", selector: "all", field: "threshold", operator: "neq", value: "0" },
              { id: "r5", sourceId: "ds-cond-ui:tbl-sensor", selector: "index", index: 2, field: "temp", operator: "gte", value: "50" },
            ],
          },
          {
            id: "g2",
            rules: [
              { id: "r6", sourceId: "ds-cond-ui", selector: "each", field: "temp", operator: "lte", value: "200" },
              { id: "r7", sourceId: "ds-cond-ui", selector: "each", field: "city", operator: "contains", value: "Bei" },
              { id: "r8", sourceId: "ds-cond-ui", selector: "each", field: "city", operator: "notContains", value: "X" },
              { id: "r9", sourceId: "ds-cond-ui", selector: "each", field: "city", operator: "empty", value: "" },
              { id: "r10", sourceId: "ds-cond-ui", selector: "each", field: "city", operator: "notEmpty", value: "" },
            ],
          },
        ],
      },
    ]

    const bodyHtml = renderToStaticMarkup(
      React.createElement(DataConditionsBody, {
        onOpenChange: noop,
        dataConditions: richConditions,
        dataSources: [ds],
        projectParams: params,
        onSave: noop,
      }),
    )

    assert.ok(bodyHtml.includes("搜索条件关键词"))
    assert.ok(bodyHtml.includes("监控组"))
    assert.ok(bodyHtml.includes("或者"))
    assert.ok(bodyHtml.includes("并且"))
    assert.ok(bodyHtml.includes("&lt;行号&gt;"))
    assert.ok(bodyHtml.includes("&lt;倒数行号&gt;"))
    assert.ok(bodyHtml.includes("&lt;数据条数&gt;"))
    assert.ok(bodyHtml.includes("项目参数"))
    assert.ok(bodyHtml.includes('aria-label="指定行号"'))

    for (const sel of CONDITION_SELECTORS) {
      assert.ok(bodyHtml.includes(sel.label), `Missing selector label ${sel.label}`)
    }
    for (const op of CONDITION_OPERATORS) {
      assert.ok(bodyHtml.includes(op.label), `Missing operator label ${op.label}`)
    }
  })

  it("d) ProjectSettingsBody, InspectorPanel, and EditorToolbar expose concurrency, planTier, params, 13+ connectors, and 数据 menu", () => {
    const otherHtml = renderToStaticMarkup(
      React.createElement(ProjectSettingsBody, {
        onOpenChange: noop,
        projectName: "测试项目",
        boardCount: 1,
        boards: [{ id: "b1", name: "主看板" }],
        settings: {
          planTier: "basic",
          otherSettings: { requestConcurrency: 4 },
        },
        onSaveSettings: noop,
        defaultTab: "other",
      }),
    )
    assert.ok(otherHtml.includes("请求数据并发数量"))
    assert.ok(otherHtml.includes("套餐版本"))
    assert.ok(otherHtml.includes("基础版（含全部13类数据源）"))
    assert.equal(otherHtml.includes("全局界面主题"), false)

    const paramsHtml = renderToStaticMarkup(
      React.createElement(ProjectSettingsBody, {
        onOpenChange: noop,
        projectName: "测试项目",
        boardCount: 1,
        boards: [{ id: "b1", name: "主看板" }],
        settings: {},
        onSaveSettings: noop,
        defaultTab: "params",
      }),
    )
    assert.ok(paramsHtml.includes("{:参数名}"))
    assert.ok(paramsHtml.includes("{参数名:默认值}"))

    const all13Sources: DataSourceDef[] = RED_BOXED_CONNECTOR_TYPES.map((ct, idx) => ({
      ...createDefaultSourceForConnector(ct),
      id: `ds-all-${idx}`,
    }))

    const inspectorHtml = renderToStaticMarkup(
      React.createElement(InspectorPanel, {
        boardId: "b1",
        boards: [{ id: "b1", name: "主看板" }],
        boardName: "主看板",
        scene: { view: "board", background: "#11161f", cuboids: [] },
        settings: DEFAULT_BOARD_SETTINGS,
        selectedLayer: null,
        activeTab: "data",
        onTabChange: noop,
        stateMode: "default",
        onStateModeChange: noop,
        grid: true,
        onGridChange: noop,
        rulers: true,
        onRulersChange: noop,
        onSelectBoard: noop,
        onUpdateSettings: noop,
        onBackgroundChange: noop,
        onUpdateLayer: noop,
        dataSources: all13Sources,
        onDataSourcesChange: noop,
        onOpenDataSourceModal: noop,
      }),
    )
    assert.ok(inspectorHtml.includes("看板公共数据"))
    for (const ct of RED_BOXED_CONNECTOR_TYPES) {
      const label = getConnectorMeta(ct).label
      assert.ok(inspectorHtml.includes(label), `InspectorPanel missing connector label ${label}`)
    }

    const toolbarHtml = renderToStaticMarkup(
      React.createElement(EditorToolbar, {
        name: "数字孪生看板",
        dirty: false,
        invalidName: false,
        pending: null,
        onName: noop,
        onBack: noop,
        onSave: noop,
        onAddBoard: noop,
        onPreview: noop,
        onPublish: noop,
        onAddData: noop,
        onEditData: noop,
        onReplaceData: noop,
        onRefreshData: noop,
        onOpenDataConditions: noop,
      }),
    )
    assert.ok(toolbarHtml.includes(">数据<"))
    assert.equal(toolbarHtml.includes("切换到浅色主题"), false)
    assert.equal(toolbarHtml.includes("切换到深色主题"), false)

    // Radix MenubarContent is unmounted when closed in SSR; verify exact menu items in source
    const toolbarSrc = fs.readFileSync(path.join(EDITOR_SRC_DIR, "components/EditorToolbar.tsx"), "utf8")
    for (const item of ["添加数据...", "编辑数据(D)...", "替换数据源...", "刷新数据", "数据条件..."]) {
      assert.ok(toolbarSrc.includes(item), `EditorToolbar.tsx missing menu item ${item}`)
    }
  })

  it("e) Pure-TS isolation: dataEngine.ts and src/lib/data/*.ts contain zero React/DOM imports and zero unguarded document. accesses", () => {
    const pureFiles = [
      path.join(EDITOR_SRC_DIR, "lib/dataEngine.ts"),
      path.join(EDITOR_SRC_DIR, "lib/data/connectors.ts"),
      path.join(EDITOR_SRC_DIR, "lib/data/usageConditions.ts"),
      path.join(EDITOR_SRC_DIR, "lib/data/authCrypto.ts"),
      path.join(EDITOR_SRC_DIR, "lib/data/tableParser.ts"),
      path.join(EDITOR_SRC_DIR, "lib/data/operations.ts"),
      path.join(EDITOR_SRC_DIR, "lib/data/execution.ts"),
    ]
    for (const filePath of pureFiles) {
      const src = fs.readFileSync(filePath, "utf8")
      const rel = path.relative(REPO_ROOT, filePath)
      assert.equal(/from\s+["']react(-dom)?["']/.test(src), false, `${rel} must not import react/react-dom`)
      assert.equal(/\bdocument\./.test(src), false, `${rel} must not access document.`)
    }
  })

  it("f) docs/SHANHAIBI_DATA_CONNECTION_PARITY.md verifies on-disk paths, 13 red-boxed sources, and verified M4 E2E status", () => {
    const parityPath = path.join(REPO_ROOT, "docs/SHANHAIBI_DATA_CONNECTION_PARITY.md")
    const doc = fs.readFileSync(parityPath, "utf8")
    const lines = doc.split("\n")

    assert.equal(/\bPENDING\b/i.test(doc), false, "Parity doc must not retain stale PENDING entries")

    for (const ct of RED_BOXED_CONNECTOR_TYPES) {
      const meta = getConnectorMeta(ct)
      assert.ok(doc.includes(meta.officialId), `Parity doc missing officialId ${meta.officialId}`)
      assert.ok(doc.includes(meta.label), `Parity doc missing label ${meta.label}`)
    }

    const e2eStatusPattern = /^`VERIFIED \(M4 \/ E2E\)`\s+\(.*\bT[1-4][.-]/

    for (const line of lines) {
      if (!line.startsWith("| `")) continue
      const cols = line.split("|").slice(1, -1).map((c) => c.trim())
      if (cols.length >= 8) {
        const unitCol = cols[cols.length - 2] ?? ""
        if (line.startsWith("| `UC-")) {
          assert.match(cols[6] ?? "", e2eStatusPattern, `Usage condition ${cols[0]} E2E must be VERIFIED (M4 / E2E) with test refs`)
        } else if (line.startsWith("| `B")) {
          assert.match(cols[8] ?? "", e2eStatusPattern, `Chapter item ${cols[0]} E2E must be VERIFIED (M4 / E2E) with test refs`)
        } else if (line.startsWith("| `C")) {
          assert.match(cols[10] ?? "", e2eStatusPattern, `Connector ${cols[0]} E2E must be VERIFIED (M4 / E2E) with test refs`)
          assert.equal(unitCol.includes("VERIFIED"), true)
          if (/^`C(09|10|11|12)`$/.test(cols[0] ?? "")) {
            assert.ok((cols[10] ?? "").includes("BOUNDARY_LOCAL_EQUIV"), `${cols[0]} must preserve BOUNDARY_LOCAL_EQUIV`)
          }
        }
      }
      for (const match of line.matchAll(/`([^`]+)`/g)) {
        const tok = match[1] ?? ""
        if (!tok.includes("/") || tok.startsWith("http") || tok.startsWith("/api/")) continue
        const clean = tok.split(" ")[0].replace(/\/$/, "")
        if (
          clean.startsWith("backend\u200c/") ||
          clean.startsWith("engine-rs/") ||
          clean.startsWith("docs/")
        ) {
          assert.ok(
            !clean.includes("{") && !clean.includes("*"),
            `Avoid unexpanded brace/glob path in parity table: ${clean}`,
          )
          assert.ok(fs.existsSync(path.join(REPO_ROOT, clean)), `Missing path on disk: ${clean}`)
        }
      }
    }
  })

  it("g) r2 regressions: resolveSourcePreviewTables & TableDetailPanel/connector forms preserve populated table rows under sampleJson='[]' and flat cachedData", () => {
    // 1A: sampleJson: "[]" without config.cachedData must not shadow populated source.tables rows
    const seededSource: DataSourceDef = {
      id: "ds-seeded",
      name: "SeededDB",
      type: "mysql",
      connectorType: "mysql",
      endpoint: "",
      refreshSec: 0,
      sampleJson: "[]",
      updatedAt: "",
      tables: [
        {
          id: "tbl-cpu",
          name: "metrics",
          columns: ["k", "v"],
          rows: [{ k: "cpu", v: 88 }],
          columnSchemas: [
            { name: "指标", originalName: "k", alias: "指标", type: "string" },
            { name: "数值", originalName: "v", alias: "数值", type: "number" },
          ],
        },
      ],
    }

    const resolvedSeeded = resolveSourcePreviewTables(seededSource)
    assert.equal(resolvedSeeded.length, 1)
    assert.equal(resolvedSeeded[0]?.rows.length, 1)
    assert.equal(resolvedSeeded[0]?.rows[0]?.["指标"], "cpu")
    assert.equal(resolvedSeeded[0]?.rows[0]?.["数值"], 88)

    const modalTableHtml = renderToStaticMarkup(
      React.createElement(DataSourceModalBody, {
        onOpenChange: noop,
        mode: "edit",
        initialSourceId: "ds-seeded",
        initialView: "table",
        initialTableId: "tbl-cpu",
        dataSources: [seededSource],
        projectParams: [],
        onSave: noop,
      }),
    )
    assert.ok(modalTableHtml.includes("全部1条，预览1条"), "DataSourceModalBody table view must show 全部1条，预览1条")
    assert.equal(modalTableHtml.includes("全部0条"), false)
    assert.ok(modalTableHtml.includes("cpu"))
    assert.ok(modalTableHtml.includes("88"))

    // 1B: Multi-table source with distinct table rows + flat-array config.cachedData preserves per-table rows
    const multiFlatSource: DataSourceDef = {
      id: "ds-multi-flat",
      name: "MultiFlat",
      type: "mysql",
      connectorType: "mysql",
      endpoint: "",
      refreshSec: 0,
      sampleJson: "[]",
      updatedAt: "",
      config: {
        cachedData: [{ order_id: "O1" }],
      },
      tables: [
        { id: "t-orders", name: "orders", columns: ["order_id"], rows: [{ order_id: "O1" }] },
        { id: "t-users", name: "users", columns: ["user_id"], rows: [{ user_id: "U1" }] },
      ],
    }
    const resolvedMulti = resolveSourcePreviewTables(multiFlatSource)
    assert.equal(resolvedMulti.length, 2)
    assert.deepEqual(resolvedMulti[0]?.rows, [{ order_id: "O1" }])
    assert.deepEqual(resolvedMulti[1]?.rows, [{ user_id: "U1" }])

    // 1C: TableDetailPanel preserves table.rows fallback even if matched ResolvedTable has 0 rows
    const emptyCachedWithFallbackRows: DataSourceDef = {
      id: "ds-empty-cache",
      name: "FallbackRowsSrc",
      type: "json",
      connectorType: "json",
      endpoint: "",
      refreshSec: 0,
      sampleJson: "[]",
      updatedAt: "",
      config: { cachedData: [] },
      tables: [
        {
          id: "tbl-fb",
          name: "fb_tbl",
          columns: ["host", "load"],
          rows: [{ host: "node-1", load: 42 }],
        },
      ],
    }
    const fallbackHtml = renderToStaticMarkup(
      React.createElement(TableDetailPanel, {
        source: emptyCachedWithFallbackRows,
        table: emptyCachedWithFallbackRows.tables![0]!,
        initialSubTab: "data",
        onBack: noop,
        onRenameTable: noop,
        onUpdateTableRefreshPolicy: noop,
        onUpdateTableSchema: noop,
      }),
    )
    assert.ok(fallbackHtml.includes("全部1条，预览1条"))
    assert.ok(fallbackHtml.includes("node-1"))
    assert.ok(fallbackHtml.includes("42"))

    // Connector form initial preview resolution preserves populated initialSource.tables when sampleJson === "[]"
    const formProps = {
      projectId: "p1",
      projectParams: [],
      connectionHistory: [],
      onUpdateConnectionHistory: noop,
      onConfirm: noop,
      onCancel: noop,
      onToast: noop,
    }
    const fileInitHtml = renderToStaticMarkup(
      React.createElement(FileConnectorForm, {
        ...formProps,
        connectorType: "json",
        initialSource: { ...seededSource, type: "json", connectorType: "json" },
      }),
    )
    assert.ok(fileInitHtml.includes("cpu"))
    assert.ok(fileInitHtml.includes("88"))

    const streamInitHtml = renderToStaticMarkup(
      React.createElement(StreamConnectorForm, {
        ...formProps,
        connectorType: "websocket",
        initialSource: { ...seededSource, type: "websocket", connectorType: "websocket" },
      }),
    )
    assert.ok(streamInitHtml.includes("cpu"))
    assert.ok(streamInitHtml.includes("88"))

    const dbInitHtml = renderToStaticMarkup(
      React.createElement(DatabaseConnectorForm, {
        ...formProps,
        connectorType: "mysql",
        initialSource: seededSource,
      }),
    )
    assert.ok(dbInitHtml.includes("cpu"))
    assert.ok(dbInitHtml.includes("88"))
  })

  it("h) r2 regressions: partial-table replacement never hijacks charts/kits bound to table[0] via omitted tableId", () => {
    const ds1: DataSourceDef = {
      id: "ds-1",
      name: "Src1",
      type: "mysql",
      connectorType: "mysql",
      endpoint: "",
      refreshSec: 0,
      sampleJson: "[]",
      updatedAt: "",
      tables: [
        { id: "tbl-1", name: "first_table", columns: ["name", "value"] },
        { id: "tbl-2", name: "second_table", columns: ["status"] },
      ],
    }
    const ds2: DataSourceDef = {
      id: "ds-2",
      name: "Src2",
      type: "mysql",
      connectorType: "mysql",
      endpoint: "",
      refreshSec: 0,
      sampleJson: "[]",
      updatedAt: "",
      tables: [{ id: "tbl-new", name: "new_table", columns: ["status", "name", "value"] }],
    }

    const chartImplicitTbl1 = makeChartLayer("chart-implicit", "ds-1") // publicTableId omitted -> tbl-1
    const kitSourceImplicitTbl1 = makeKitLayerWithSourceOptions("kit-src-implicit", "ds-1") // __dt_public_table_id omitted -> tbl-1
    const kitDirectImplicitTbl1 = makeKitLayerWithDirectOptions("kit-dir-implicit", "ds-1") // __dt_public_table_id omitted -> tbl-1
    const condTbl2: DataConditionDef = {
      id: "cond-tbl2",
      name: "CondTbl2",
      field: "status",
      operator: "eq",
      value: "ok",
      groups: [{ id: "g1", rules: [{ id: "r1", sourceId: "ds-1:tbl-2", field: "status", operator: "eq", value: "ok" }] }],
    }

    const replaceTbl2OnlyPlan = [
      {
        oldSourceId: "ds-1",
        oldTableId: "tbl-2",
        oldTableName: "second_table",
        newSourceId: "ds-2",
        newTableId: "tbl-new",
        newTableName: "new_table",
        fieldMappings: [{ oldField: "status", newField: "status" }],
      },
    ]

    // Direct engine call with sources
    const engineRes = applyDataSourceReplacement({
      layers: [chartImplicitTbl1],
      dataConditions: [condTbl2],
      plan: replaceTbl2OnlyPlan,
      sources: [ds1, ds2],
    })
    assert.equal(engineRes.replacedLayerCount, 0, "Chart bound to tbl-1 via omitted publicTableId must NOT be replaced")
    assert.equal((engineRes.layers[0]?.chart?.data as Record<string, unknown> | undefined)?.publicSourceId, "ds-1")
    assert.equal((engineRes.layers[0]?.chart?.data as Record<string, unknown> | undefined)?.publicTableId, undefined)
    assert.equal(engineRes.replacedConditionCount, 1)
    assert.equal(engineRes.dataConditions[0]?.groups?.[0]?.rules[0]?.sourceId, "ds-2:tbl-new")

    // Full ReplaceDataSourceView execution (covers chart + both kit option paths + condition)
    const viewRes = executeReplacementPlan({
      dataSources: [ds1, ds2],
      layers: [chartImplicitTbl1, kitSourceImplicitTbl1, kitDirectImplicitTbl1],
      dataConditions: [condTbl2],
      plan: replaceTbl2OnlyPlan,
    })
    assert.equal(viewRes.replacedLayerCount, 0)
    assert.equal((viewRes.layers[0]?.chart?.data as Record<string, unknown> | undefined)?.publicSourceId, "ds-1")
    assert.equal(viewRes.layers[1]?.kit?.source?.options?.__dt_public_source_id, "ds-1")
    assert.equal(
      ((viewRes.layers[2]?.kit as unknown as { options?: Record<string, unknown> })?.options)?.__dt_public_source_id,
      "ds-1",
    )
    assert.equal(viewRes.dataConditions[0]?.groups?.[0]?.rules[0]?.sourceId, "ds-2:tbl-new")

    // Replacing tbl-1 MUST update implicit tbl-1 chart and kits
    const replaceTbl1Plan = [
      {
        oldSourceId: "ds-1",
        oldTableId: "tbl-1",
        oldTableName: "first_table",
        newSourceId: "ds-2",
        newTableId: "tbl-new",
        newTableName: "new_table",
        fieldMappings: [],
      },
    ]
    const replacedTbl1 = executeReplacementPlan({
      dataSources: [ds1, ds2],
      layers: [chartImplicitTbl1, kitSourceImplicitTbl1, kitDirectImplicitTbl1],
      dataConditions: [condTbl2],
      plan: replaceTbl1Plan,
    })
    assert.equal(replacedTbl1.replacedLayerCount, 3)
    assert.equal((replacedTbl1.layers[0]?.chart?.data as Record<string, unknown> | undefined)?.publicSourceId, "ds-2")
    assert.equal((replacedTbl1.layers[0]?.chart?.data as Record<string, unknown> | undefined)?.publicTableId, "tbl-new")
    assert.equal(replacedTbl1.layers[1]?.kit?.source?.options?.__dt_public_source_id, "ds-2")
    assert.equal(replacedTbl1.layers[1]?.kit?.source?.options?.__dt_public_table_id, "tbl-new")
    assert.equal(
      ((replacedTbl1.layers[2]?.kit as unknown as { options?: Record<string, unknown> })?.options)?.__dt_public_source_id,
      "ds-2",
    )
    assert.equal(
      ((replacedTbl1.layers[2]?.kit as unknown as { options?: Record<string, unknown> })?.options)?.__dt_public_table_id,
      "tbl-new",
    )
    assert.equal(replacedTbl1.dataConditions[0]?.groups?.[0]?.rules[0]?.sourceId, "ds-1:tbl-2")
  })

  it("i) r2 regressions: DatabaseConnectorForm 连接历史 ARIA roles, table ID preservation, Webhook silent guard, api default table & legacy extraFields migration", () => {
    // 1. DatabaseConnectorForm 连接历史 ARIA roles (combobox / listbox / option)
    const histEntries: ConnectionHistoryEntry[] = [
      {
        id: "hist-mysql-1",
        connectorType: "mysql",
        host: "127.0.0.1",
        port: 3307,
        username: "digitaltwin",
        database: "analytics",
        updatedAt: "2026-11-30T10:00:00Z",
      },
    ]
    const mysqlSource = createDefaultSourceForConnector("mysql")
    mysqlSource.connectionHistoryId = "hist-mysql-1"

    const closedDbHtml = renderToStaticMarkup(
      React.createElement(DatabaseConnectorForm, {
        connectorType: "mysql",
        initialSource: mysqlSource,
        projectId: "p1",
        projectParams: [],
        connectionHistory: histEntries,
        onUpdateConnectionHistory: noop,
        onConfirm: noop,
        onCancel: noop,
        onToast: noop,
      }),
    )
    assert.ok(closedDbHtml.includes('id="db-history-trigger"'))
    assert.ok(closedDbHtml.includes('role="combobox"'))
    assert.ok(closedDbHtml.includes('aria-haspopup="listbox"'))
    assert.ok(closedDbHtml.includes('aria-expanded="false"'))
    assert.ok(closedDbHtml.includes("aria-controls="))

    const openDbHtml = renderToStaticMarkup(
      React.createElement(DatabaseConnectorForm, {
        connectorType: "mysql",
        initialSource: mysqlSource,
        projectId: "p1",
        projectParams: [],
        connectionHistory: histEntries,
        onUpdateConnectionHistory: noop,
        onConfirm: noop,
        onCancel: noop,
        onToast: noop,
        defaultHistoryOpen: true,
      }),
    )
    assert.ok(openDbHtml.includes('aria-expanded="true"'))
    assert.ok(openDbHtml.includes('role="listbox"'))
    assert.ok(openDbHtml.includes('role="option"'))
    assert.ok(openDbHtml.includes('aria-selected="true"'))
    assert.ok(openDbHtml.includes("127.0.0.1----3307----digitaltwin"))
    assert.ok(openDbHtml.includes('aria-label="重命名历史 127.0.0.1----3307----digitaltwin"'))
    assert.ok(openDbHtml.includes('aria-label="删除历史 127.0.0.1----3307----digitaltwin"'))

    // 2. DatabaseConnectorForm tables-mode re-commit preserves existing table IDs by name
    const existingTables = [
      { id: "tbl-keep-orders", name: "orders", columns: ["id"] },
    ]
    const fetchedTables = [
      { id: "orders", name: "orders", columns: ["id", "total"], columnTypes: {}, rows: [{ id: 1, total: 99 }] },
      { id: "users", name: "users", columns: ["id"], columnTypes: {}, rows: [{ id: 2 }] },
    ]
    const recommittedFetched = buildCommittedDbTables(existingTables, fetchedTables, ["orders", "users"], [], true)
    assert.equal(recommittedFetched[0]?.id, "tbl-keep-orders")
    assert.ok(recommittedFetched[1]?.id && recommittedFetched[1].id !== "tbl-keep-orders")
    const recommittedOffline = buildCommittedDbTables(existingTables, [], ["orders"], fetchedTables, false)
    assert.equal(recommittedOffline[0]?.id, "tbl-keep-orders")

    // 3. DataSourceModal silent Webhook poll guard preserves non-empty cached rows/tables on empty poll
    const populatedWebhook: DataSourceDef = {
      ...createDefaultSourceForConnector("webhook", "p1"),
      id: "ds-wh",
      sampleJson: JSON.stringify([{ device: "dev-1", temp: 25 }]),
      tables: [
        {
          id: "tbl-wh",
          name: "table",
          columns: ["device", "temp"],
          rows: [{ device: "dev-1", temp: 25 }],
        },
      ],
      config: {
        streamMode: "realtime",
        cachedData: [{ device: "dev-1", temp: 25 }],
      },
    }
    const emptyPollResult = {
      tables: [],
      rawPayload: [],
      rawText: "[]",
      updatedAt: "2026-11-30T12:00:00Z",
    }
    const afterSilentEmpty = mergeExecutedSourceResult(populatedWebhook, emptyPollResult, true)
    assert.equal(afterSilentEmpty.tables?.[0]?.rows?.length, 1)
    assert.deepEqual(afterSilentEmpty.config?.cachedData, [{ device: "dev-1", temp: 25 }])

    const afterManualEmpty = mergeExecutedSourceResult(populatedWebhook, emptyPollResult, false)
    assert.deepEqual(afterManualEmpty.config?.cachedData, [])
    assert.deepEqual(afterManualEmpty.tables?.[0]?.rows, [])

    // 4. ApiJsonPathEditor + addJsonPathTable migrates legacy config.extraFields to tableExtraFields[tables[0].id]
    const legacyApiSource: DataSourceDef = {
      ...createDefaultSourceForConnector("api"),
      parseMode: "jsonPath",
      tables: [{ id: "tbl_1", name: "table", jsonPath: "$" }],
      config: {
        extraFields: [{ name: "legacy_field", type: "string", jsonPath: "$.items[0].label" }],
      },
    }
    const { nextSource: migratedTwoTableSource, newTableId } = addJsonPathTable(legacyApiSource, "tbl_2")
    const migratedMap = migratedTwoTableSource.config?.tableExtraFields as Record<string, unknown>
    assert.ok(Array.isArray(migratedMap["tbl_1"]))
    assert.equal((migratedMap["tbl_1"] as Array<{ name: string }>)[0]?.name, "legacy_field")
    assert.deepEqual(migratedMap[newTableId], [])
    assert.equal(migratedTwoTableSource.config?.extraFields, undefined)

    const editorHtml = renderToStaticMarkup(
      React.createElement(ApiJsonPathEditor, {
        source: migratedTwoTableSource,
        rawPayload: { items: [{ label: "hello" }] },
        onChange: noop,
      }),
    )
    assert.ok(editorHtml.includes("legacy_field"), "Table 1 must still show migrated legacy_field in UI")

    // Also verify direct 2-table legacy source without tableExtraFields shows legacy_field on table 1
    const unmigratedTwoTableHtml = renderToStaticMarkup(
      React.createElement(ApiJsonPathEditor, {
        source: {
          ...legacyApiSource,
          tables: [
            { id: "tbl_1", name: "table", jsonPath: "$" },
            { id: "tbl_2", name: "table2", jsonPath: "$" },
          ],
        },
        rawPayload: { items: [{ label: "hello" }] },
        onChange: noop,
      }),
    )
    assert.ok(unmigratedTwoTableHtml.includes("legacy_field"))
    const parsedMigrated = parsePayloadToTables({ items: [{ label: "hello" }] }, migratedTwoTableSource)
    assert.equal(parsedMigrated[0]?.rows[0]?.legacy_field, "hello")
    assert.equal(parsedMigrated[1]?.rows[0]?.legacy_field, undefined)

    // 5. createDefaultSourceForConnector("api") default table name is "table" & ApiConnectorForm Step 3 tab empty URL calls onToast
    const defaultApi = createDefaultSourceForConnector("api")
    assert.equal(defaultApi.tables?.[0]?.name, "table")
    const normalizedEmptyApi = normalizeDataSourceForCommit({ ...defaultApi, tables: [] })
    assert.equal(normalizedEmptyApi.tables?.[0]?.name, "table")
    const apiFormSrc = fs.readFileSync(
      path.join(EDITOR_SRC_DIR, "components/modals/dataSource/ApiConnectorForm.tsx"),
      "utf8",
    )
    assert.ok(
      /setUrlError\("请输入API地址"\)\s*\n\s*onToast\("请输入API地址",\s*"error"\)/.test(apiFormSrc),
      "ApiConnectorForm Step 3 tab empty URL click must call onToast alongside setUrlError",
    )
  })

  it("j) r3 regressions: A1a multi-table with empty sibling + flat cachedData, A4b non-silent empty tables clearing, and SQL-mode refreshPolicy preservation", () => {
    // 1. A1a: multi-table source with [emptyTable, populatedTable] + flat-array cachedData preserves both tables accurately
    const multiMixedSource: DataSourceDef = {
      id: "ds-multi-mixed",
      name: "MultiMixedDB",
      type: "mysql",
      connectorType: "mysql",
      endpoint: "",
      refreshSec: 0,
      sampleJson: "[]",
      updatedAt: "",
      config: {
        cachedData: [{ stale: "flat_cached" }],
      },
      tables: [
        { id: "t-empty", name: "empty_orders", columns: ["order_id"], rows: [] },
        { id: "t-users", name: "users", columns: ["user_id"], rows: [{ user_id: "U1" }] },
      ],
    }
    const resolvedMixed = resolveSourcePreviewTables(multiMixedSource)
    assert.equal(resolvedMixed.length, 2)
    assert.equal(resolvedMixed[0]?.name, "empty_orders")
    assert.deepEqual(resolvedMixed[0]?.rows, [])
    assert.equal(resolvedMixed[1]?.name, "users")
    assert.deepEqual(resolvedMixed[1]?.rows, [{ user_id: "U1" }])

    // 2. A4b: mergeExecutedSourceResult with silent=false and result.tables=[] clears rows on item.tables consistently
    const apiSourceWithRows: DataSourceDef = {
      ...createDefaultSourceForConnector("api"),
      id: "ds-a4b",
      sampleJson: JSON.stringify([{ k: "old", v: 1 }]),
      config: {
        cachedData: [{ k: "old", v: 1 }],
      },
      tables: [
        {
          id: "tbl-a4b-1",
          name: "events",
          columns: ["k", "v"],
          rows: [{ k: "old", v: 1 }],
          refreshPolicy: { enabled: true, mode: "preset", intervalSec: 60 },
        },
        {
          id: "tbl-a4b-2",
          name: "alerts",
          columns: ["msg"],
          rows: [{ msg: "stale" }],
        },
      ],
    }
    const emptyApiExec = {
      tables: [],
      rawPayload: { events: [], tables: [] },
      rawText: JSON.stringify({ events: [], tables: [] }),
      updatedAt: "2026-11-30T13:00:00Z",
    }
    const afterExplicitEmpty = mergeExecutedSourceResult(apiSourceWithRows, emptyApiExec, false)
    assert.equal(afterExplicitEmpty.tables?.length, 2)
    assert.deepEqual(afterExplicitEmpty.tables?.[0]?.rows, [])
    assert.deepEqual(afterExplicitEmpty.tables?.[1]?.rows, [])
    assert.equal(afterExplicitEmpty.tables?.[0]?.id, "tbl-a4b-1")
    assert.deepEqual(afterExplicitEmpty.tables?.[0]?.refreshPolicy, {
      enabled: true,
      mode: "preset",
      intervalSec: 60,
    })
    assert.deepEqual(afterExplicitEmpty.config?.cachedData, { events: [], tables: [] })

    // 3. SQL-mode re-commit preserves per-table refreshPolicy and existing schema fields
    const existingSqlTables = [
      {
        id: "tbl-sql-keep",
        name: "sql_result",
        sql: "SELECT id, amount FROM orders",
        columns: ["id", "amount"],
        columnTypes: { id: "number" as const, amount: "number" as const },
        columnSchemas: [
          { name: "编号", originalName: "id", alias: "编号", type: "number" as const },
          { name: "金额", originalName: "amount", alias: "金额", type: "number" as const },
        ],
        refreshPolicy: { enabled: true, mode: "custom" as const, customSec: 15, intervalSec: 15 },
      },
    ]
    const sqlPreviewTables = [
      {
        id: "sql_result",
        name: "sql_result",
        columns: ["id", "amount"],
        columnTypes: { id: "string" as const, amount: "string" as const },
        rows: [{ id: 1, amount: 99 }],
      },
    ]
    const recommittedSql = buildCommittedSqlTables(
      existingSqlTables,
      sqlPreviewTables,
      "SELECT id, amount FROM orders LIMIT 10",
    )
    assert.equal(recommittedSql.length, 1)
    assert.equal(recommittedSql[0]?.id, "tbl-sql-keep")
    assert.equal(recommittedSql[0]?.sql, "SELECT id, amount FROM orders LIMIT 10")
    assert.deepEqual(recommittedSql[0]?.refreshPolicy, {
      enabled: true,
      mode: "custom",
      customSec: 15,
      intervalSec: 15,
    })
    assert.equal(recommittedSql[0]?.columnSchemas?.[1]?.alias, "金额")
    assert.deepEqual(recommittedSql[0]?.columnTypes, { id: "number", amount: "number" })
    assert.deepEqual(recommittedSql[0]?.rows, [{ id: 1, amount: 99 }])

    const recommittedSqlNoPreview = buildCommittedSqlTables(
      existingSqlTables,
      [],
      "SELECT id FROM orders",
    )
    assert.equal(recommittedSqlNoPreview[0]?.id, "tbl-sql-keep")
    assert.equal(recommittedSqlNoPreview[0]?.sql, "SELECT id FROM orders")
    assert.deepEqual(recommittedSqlNoPreview[0]?.refreshPolicy, {
      enabled: true,
      mode: "custom",
      customSec: 15,
      intervalSec: 15,
    })

    // 4. A1a-adv: live rawPayload array passed explicitly to resolveSourcePreviewTables must NOT be shadowed by cached source.tables
    const multiStreamWithStaleCache: DataSourceDef = {
      id: "ds-a1a-adv",
      name: "LiveMultiStream",
      type: "postmessage",
      connectorType: "postmessage",
      endpoint: "",
      refreshSec: 0,
      sampleJson: "[]",
      updatedAt: "",
      tables: [
        {
          id: "tbl-1",
          name: "orders",
          columns: ["order_id"],
          rows: [{ order_id: "STALE-1" }],
        },
        {
          id: "tbl-2",
          name: "alerts",
          columns: ["msg"],
          rows: [{ msg: "STALE-ALERT" }],
        },
      ],
    }
    const liveArrayPayload = [{ order_id: "LIVE-99" }, { order_id: "LIVE-100" }]
    const resolvedLive = resolveSourcePreviewTables(multiStreamWithStaleCache, liveArrayPayload)
    assert.equal(resolvedLive.length, 2)
    assert.deepEqual(resolvedLive[0]?.rows, liveArrayPayload)
    assert.deepEqual(resolvedLive[1]?.rows, liveArrayPayload)
  })

  it("k) m4t3 regressions: connection history Escape traps propagation & mergeLiveCacheIntoDataSource merges live.tables safely", () => {
    // 1. handleConnectionHistoryEscape intercepts Escape only when historyOpen && !isRenaming
    let prevented = false
    let stopped = false
    let stoppedImmediate = false
    let closed = false
    let focused = false

    const closedNotHandled = handleConnectionHistoryEscape({
      key: "Escape",
      historyOpen: false,
      isRenaming: false,
      preventDefault: () => { prevented = true },
      stopPropagation: () => { stopped = true },
      stopImmediatePropagation: () => { stoppedImmediate = true },
      closeHistory: () => { closed = true },
      focusTrigger: () => { focused = true },
    })
    assert.equal(closedNotHandled, false)
    assert.equal(closed, false)

    const renamingNotHandled = handleConnectionHistoryEscape({
      key: "Escape",
      historyOpen: true,
      isRenaming: true,
      preventDefault: () => { prevented = true },
      stopPropagation: () => { stopped = true },
      stopImmediatePropagation: () => { stoppedImmediate = true },
      closeHistory: () => { closed = true },
      focusTrigger: () => { focused = true },
    })
    assert.equal(renamingNotHandled, false)
    assert.equal(closed, false)

    const openHandled = handleConnectionHistoryEscape({
      key: "Escape",
      historyOpen: true,
      isRenaming: false,
      preventDefault: () => { prevented = true },
      stopPropagation: () => { stopped = true },
      stopImmediatePropagation: () => { stoppedImmediate = true },
      closeHistory: () => { closed = true },
      focusTrigger: () => { focused = true },
    })
    assert.equal(openHandled, true)
    assert.equal(prevented, true)
    assert.equal(stopped, true)
    assert.equal(stoppedImmediate, true)
    assert.equal(closed, true)
    assert.equal(focused, true)

    // 2. mergeLiveCacheIntoDataSource updates ds.tables rows while preserving table id, renamed name, columnSchemas & refreshPolicy
    const sqliteWithRename: DataSourceDef = {
      ...createDefaultSourceForConnector("sqlite", "p1"),
      id: "ds-sqlite-live",
      name: "仓库SQLite",
      tables: [
        {
          id: "tbl-renamed",
          name: "传感器台账",
          columns: ["device_code", "zone"],
          columnTypes: { device_code: "string", zone: "string" },
          columnSchemas: [
            { name: "device_code", originalName: "device_code", type: "string" },
            { name: "所在区域", originalName: "zone", alias: "所在区域", type: "string" },
          ],
          refreshPolicy: { enabled: true, mode: "custom", customSec: 5, intervalSec: 5 },
          rows: [{ device_code: "OLD-1", zone: "A" }],
        },
      ],
      config: {
        cachedData: [{ device_code: "OLD-1", zone: "A" }],
      },
    }
    const mergedLive = mergeLiveCacheIntoDataSource(sqliteWithRename, {
      rawPayload: [{ device_code: "NEW-2", zone: "B" }],
      tables: [
        {
          id: "devices",
          name: "devices",
          columns: ["device_code", "zone"],
          columnTypes: { device_code: "string", zone: "string" },
          rows: [{ device_code: "NEW-2", zone: "B" }],
        },
      ],
      updatedAt: "2026-12-01T04:00:00Z",
      error: null,
    })
    assert.equal(mergedLive.tables?.[0]?.id, "tbl-renamed")
    assert.equal(mergedLive.tables?.[0]?.name, "传感器台账")
    assert.equal(mergedLive.tables?.[0]?.columnSchemas?.[1]?.alias, "所在区域")
    assert.deepEqual(mergedLive.tables?.[0]?.refreshPolicy, {
      enabled: true,
      mode: "custom",
      customSec: 5,
      intervalSec: 5,
    })
    assert.deepEqual(mergedLive.tables?.[0]?.rows, [{ device_code: "NEW-2", zone: "B" }])
    assert.deepEqual(mergedLive.config?.cachedData, [{ device_code: "NEW-2", zone: "B" }])

    // 3. Error & empty stream poll guards preserve existing rows and cachedData
    const afterError = mergeLiveCacheIntoDataSource(mergedLive, {
      rawPayload: null,
      tables: [],
      updatedAt: "2026-12-01T04:01:00Z",
      error: "network timeout",
    })
    assert.deepEqual(afterError.tables?.[0]?.rows, [{ device_code: "NEW-2", zone: "B" }])
    assert.deepEqual(afterError.config?.cachedData, [{ device_code: "NEW-2", zone: "B" }])
    assert.equal(afterError.config?.lastError, "network timeout")

    const streamWithRows: DataSourceDef = {
      ...createDefaultSourceForConnector("postmessage", "p1"),
      id: "ds-pm-live",
      tables: [{ id: "tbl-pm", name: "events", columns: ["code"], rows: [{ code: "E1" }] }],
      config: { cachedData: [{ code: "E1" }] },
    }
    const afterEmptyStream = mergeLiveCacheIntoDataSource(streamWithRows, {
      rawPayload: [],
      tables: [{ id: "tbl-pm", name: "events", columns: ["code"], columnTypes: { code: "string" }, rows: [] }],
      updatedAt: "2026-12-01T04:02:00Z",
      error: null,
    })
    assert.deepEqual(afterEmptyStream.tables?.[0]?.rows, [{ code: "E1" }])
    assert.deepEqual(afterEmptyStream.config?.cachedData, [{ code: "E1" }])
  })

  it("l) m4t5 regressions: Escape during history rename traps Radix document capture, partial stream merge preserves sibling tables, and non-stream empty clear resets rows", () => {
    // 1. GAP-04: handleConnectionHistoryEscape with cancelRename intercepts Escape in window capture BEFORE document capture (Radix DismissableLayer)
    let prevented = false
    let stopped = false
    let stoppedImmediate = false
    let closedHistory = false
    let canceledRename = false

    const handledRename = handleConnectionHistoryEscape({
      key: "Escape",
      historyOpen: true,
      isRenaming: true,
      preventDefault: () => { prevented = true },
      stopPropagation: () => { stopped = true },
      stopImmediatePropagation: () => { stoppedImmediate = true },
      closeHistory: () => { closedHistory = true },
      cancelRename: () => { canceledRename = true },
    })
    assert.equal(handledRename, true)
    assert.equal(prevented, true)
    assert.equal(stopped, true)
    assert.equal(stoppedImmediate, true)
    assert.equal(canceledRename, true)
    assert.equal(closedHistory, false)

    // Simulate real browser capture order: window capture -> document capture (Radix) -> input bubble
    const winTarget = new EventTarget()
    const docTarget = new EventTarget()
    const inputTarget = new EventTarget()
    let radixModalDismissed = false
    let renameActive = true
    let historyOpen = true

    const dispatchKeyEscape = () => {
      const ev = new CustomEvent("keydown", { cancelable: true })
      Object.defineProperty(ev, "key", { value: "Escape" })
      let propagationStopped = false
      const origStop = ev.stopPropagation.bind(ev)
      const origStopImm = ev.stopImmediatePropagation.bind(ev)
      ev.stopPropagation = () => {
        propagationStopped = true
        origStop()
      }
      ev.stopImmediatePropagation = () => {
        propagationStopped = true
        origStopImm()
      }
      winTarget.dispatchEvent(ev)
      if (!propagationStopped) docTarget.dispatchEvent(ev)
      if (!propagationStopped) inputTarget.dispatchEvent(ev)
    }

    winTarget.addEventListener("keydown", (e) => {
      const ke = e as unknown as KeyboardEvent
      handleConnectionHistoryEscape({
        key: ke.key,
        historyOpen,
        isRenaming: renameActive,
        preventDefault: () => e.preventDefault(),
        stopPropagation: () => e.stopPropagation(),
        stopImmediatePropagation: () => e.stopImmediatePropagation(),
        closeHistory: () => { historyOpen = false },
        cancelRename: () => { renameActive = false },
      })
    })
    docTarget.addEventListener("keydown", () => {
      radixModalDismissed = true
    })

    dispatchKeyEscape()
    assert.equal(renameActive, false, "Escape during rename cancels inline rename")
    assert.equal(historyOpen, true, "History dropdown stays open on first Escape")
    assert.equal(radixModalDismissed, false, "Radix DismissableLayer must NOT receive Escape during rename")

    // 2. GAP-01: mergeLiveCacheIntoDataSource preserves untouched sibling tables on partial multi-table stream updates
    const multiStream: DataSourceDef = {
      ...createDefaultSourceForConnector("webhook", "p1"),
      id: "ds-wh-multi",
      tables: [
        {
          id: "t1",
          name: "orders",
          columns: ["id"],
          columnTypes: { id: "number" },
          columnSchemas: [{ name: "订单号", originalName: "id", alias: "订单号", type: "number" }],
          refreshPolicy: { enabled: true, mode: "custom", customSec: 5, intervalSec: 5 },
          rows: [{ id: 1 }],
        },
        {
          id: "t2",
          name: "alerts",
          columns: ["msg"],
          columnTypes: { msg: "string" },
          columnSchemas: [{ name: "告警信息", originalName: "msg", alias: "告警信息", type: "string" }],
          refreshPolicy: { enabled: true, mode: "custom", customSec: 10, intervalSec: 10 },
          rows: [{ msg: "disk full" }],
        },
      ],
    }
    const partialMerged = mergeLiveCacheIntoDataSource(multiStream, {
      rawPayload: { orders: [{ id: 2 }] },
      tables: [
        {
          id: "t1",
          name: "orders",
          columns: ["id"],
          columnTypes: { id: "number" },
          rows: [{ id: 2 }],
        },
        {
          id: "t3",
          name: "metrics",
          columns: ["cpu"],
          columnTypes: { cpu: "number" },
          rows: [{ cpu: 42 }],
        },
      ],
      updatedAt: "2026-12-01T05:00:00Z",
      error: null,
    })
    assert.equal(partialMerged.tables?.length, 3)
    assert.deepEqual(partialMerged.tables?.[0]?.rows, [{ id: 2 }])
    assert.equal(partialMerged.tables?.[0]?.columnSchemas?.[0]?.alias, "订单号")
    assert.equal(partialMerged.tables?.[1]?.id, "t2")
    assert.equal(partialMerged.tables?.[1]?.name, "alerts")
    assert.deepEqual(partialMerged.tables?.[1]?.rows, [{ msg: "disk full" }])
    assert.equal(partialMerged.tables?.[1]?.columnSchemas?.[0]?.alias, "告警信息")
    assert.equal(partialMerged.tables?.[1]?.refreshPolicy?.customSec, 10)
    assert.equal(partialMerged.tables?.[2]?.id, "t3")
    assert.deepEqual(partialMerged.tables?.[2]?.rows, [{ cpu: 42 }])

    // 3. GAP-02: Non-stream source clears stale ds.tables rows when live.tables is empty & !live.error
    const apiWithRows: DataSourceDef = {
      ...createDefaultSourceForConnector("api", "p1"),
      id: "ds-api-clear",
      tables: [
        {
          id: "default",
          name: "default",
          columns: ["id"],
          columnTypes: { id: "number" },
          columnSchemas: [{ name: "编号", originalName: "id", alias: "编号", type: "number" }],
          rows: [{ id: 1 }],
        },
      ],
      config: { cachedData: [{ id: 1 }] },
    }
    const clearedApi = mergeLiveCacheIntoDataSource(apiWithRows, {
      rawPayload: [],
      tables: [],
      updatedAt: "2026-12-01T05:01:00Z",
      error: null,
    })
    assert.equal(clearedApi.tables?.length, 1)
    assert.deepEqual(clearedApi.tables?.[0]?.rows, [])
    assert.equal(clearedApi.tables?.[0]?.columnSchemas?.[0]?.alias, "编号")
    assert.deepEqual(clearedApi.config?.cachedData, [])

    // 4. NEW-GAP-01 consistency: mergeExecutedSourceResult preserves untouched sibling tables on partial stream execution
    const partialExecutedStream = mergeExecutedSourceResult(
      multiStream,
      {
        rawPayload: { orders: [{ id: 3 }] },
        rawText: JSON.stringify({ orders: [{ id: 3 }] }),
        tables: [
          {
            id: "t1",
            name: "orders",
            columns: ["id"],
            columnTypes: { id: "number" },
            rows: [{ id: 3 }],
          },
        ],
        updatedAt: "2026-12-01T06:50:00Z",
      },
      false,
    )
    assert.equal(partialExecutedStream.tables?.length, 2)
    assert.deepEqual(partialExecutedStream.tables?.[0]?.rows, [{ id: 3 }])
    assert.deepEqual(partialExecutedStream.tables?.[1]?.rows, [{ msg: "disk full" }])
    assert.equal(partialExecutedStream.tables?.[1]?.refreshPolicy?.customSec, 10)
  })

  it("m) m4t5-r4 regressions: manual and live empty Webhook poll envelope preserves populated rows and never renders bogus 1-row table", () => {
    const emptyRedisEnvelope = {
      events: [],
      tables: [],
      totalReceived: 0,
    }
    const populatedWebhookForManual: DataSourceDef = {
      ...createDefaultSourceForConnector("webhook", "p1"),
      id: "ds-wh-manual",
      sampleJson: JSON.stringify([{ device: "dev-1", temp: 25 }]),
      tables: [
        {
          id: "tbl-wh-manual",
          name: "table",
          columns: ["device", "temp"],
          rows: [{ device: "dev-1", temp: 25 }],
        },
      ],
      config: {
        streamMode: "realtime",
        pollIntervalMs: 1000,
        cachedData: [{ device: "dev-1", temp: 25 }],
      },
    }

    // 1. Populated manual (silent=false) empty Webhook poll preserves cachedData, sampleJson, and tables
    const preservedAfterManualPoll = mergeExecutedSourceResult(
      populatedWebhookForManual,
      {
        tables: [
          {
            id: "tbl-wh-manual",
            name: "table",
            columns: ["device", "temp"],
            columnTypes: { device: "string", temp: "number" },
            rows: [{ device: "dev-1", temp: 25 }],
          },
        ],
        rawPayload: emptyRedisEnvelope,
        rawText: JSON.stringify(emptyRedisEnvelope),
        updatedAt: "2026-12-01T07:45:00Z",
      },
      false,
    )
    assert.deepEqual(preservedAfterManualPoll.config?.cachedData, [{ device: "dev-1", temp: 25 }])
    assert.equal(
      preservedAfterManualPoll.sampleJson,
      JSON.stringify([{ device: "dev-1", temp: 25 }]),
    )
    assert.deepEqual(preservedAfterManualPoll.tables?.[0]?.rows, [{ device: "dev-1", temp: 25 }])

    const previewAfterManualPoll = resolveSourcePreviewTables(preservedAfterManualPoll)
    assert.equal(previewAfterManualPoll.length, 1)
    assert.deepEqual(previewAfterManualPoll[0]?.columns, ["device", "temp"])
    assert.deepEqual(previewAfterManualPoll[0]?.rows, [{ device: "dev-1", temp: 25 }])

    // 2. Unpopulated Webhook manual empty poll stores [] / "[]" instead of { events, tables, totalReceived }
    const unpopulatedWebhook: DataSourceDef = {
      ...createDefaultSourceForConnector("webhook", "p1"),
      id: "ds-wh-empty",
    }
    const afterUnpopulatedManualPoll = mergeExecutedSourceResult(
      unpopulatedWebhook,
      {
        tables: [
          {
            id: unpopulatedWebhook.tables![0]!.id,
            name: "table",
            columns: [],
            columnTypes: {},
            rows: [],
          },
        ],
        rawPayload: emptyRedisEnvelope,
        rawText: JSON.stringify(emptyRedisEnvelope),
        updatedAt: "2026-12-01T07:46:00Z",
      },
      false,
    )
    assert.deepEqual(afterUnpopulatedManualPoll.config?.cachedData, [])
    assert.equal(afterUnpopulatedManualPoll.sampleJson, "[]")
    assert.deepEqual(resolveSourcePreviewTables(afterUnpopulatedManualPoll)[0]?.rows, [])

    // 3. mergeLiveCacheIntoDataSource with empty poll envelope preserves populated cachedData
    const afterLiveEmptyPoll = mergeLiveCacheIntoDataSource(populatedWebhookForManual, {
      rawPayload: emptyRedisEnvelope,
      tables: [
        {
          id: "tbl-wh-manual",
          name: "table",
          columns: ["device", "temp"],
          columnTypes: { device: "string", temp: "number" },
          rows: [{ device: "dev-1", temp: 25 }],
        },
      ],
      updatedAt: "2026-12-01T07:47:00Z",
      error: null,
    })
    assert.deepEqual(afterLiveEmptyPoll.config?.cachedData, [{ device: "dev-1", temp: 25 }])
    assert.deepEqual(afterLiveEmptyPoll.tables?.[0]?.rows, [{ device: "dev-1", temp: 25 }])

    // 4. Defense-in-depth: resolveSourcePreviewTables ignores legacy cached empty-poll envelope on webhook
    const legacyPollCachedWebhook: DataSourceDef = {
      ...populatedWebhookForManual,
      sampleJson: JSON.stringify(emptyRedisEnvelope),
      config: { ...populatedWebhookForManual.config, cachedData: emptyRedisEnvelope },
    }
    const resolvedLegacy = resolveSourcePreviewTables(legacyPollCachedWebhook)
    assert.deepEqual(resolvedLegacy[0]?.rows, [{ device: "dev-1", temp: 25 }])
    assert.ok(!resolvedLegacy[0]?.columns.includes("totalReceived"))
  })

  it("n) m4t5-r5 regressions (NEW-GAP-04): partial multi-table Webhook manual poll (立即轮询) & live merge preserve untouched sibling tables and TableDetailPanel preview", async () => {
    const multiWh: DataSourceDef = {
      ...createDefaultSourceForConnector("webhook", "11111111-1111-4111-8111-111111111111"),
      id: "ds-wh-r5-partial",
      name: "多表Webhook",
      endpoint: "/api/webhooks/11111111-1111-4111-8111-111111111111/wh_r5",
      tables: [
        {
          id: "t_orders",
          name: "orders",
          columns: ["order_id"],
          columnTypes: { order_id: "string" },
          fieldMappings: [{ name: "order_id", type: "string", dataField: "order_id" }],
          rows: [{ order_id: "ORD-100" }],
        },
        {
          id: "t_alerts",
          name: "alerts",
          columns: ["alert_msg"],
          columnTypes: { alert_msg: "string" },
          fieldMappings: [{ name: "alert_msg", type: "string", dataField: "alert_msg" }],
          rows: [{ alert_msg: "DISK_OK" }],
          refreshPolicy: { enabled: true, mode: "custom", customSec: 15, intervalSec: 15 },
        },
      ],
      config: {
        streamMode: "realtime",
        pollIntervalMs: 1000,
        projectId: "11111111-1111-4111-8111-111111111111",
        channel: "wh_r5",
        cachedData: {
          orders: [{ order_id: "ORD-100" }],
          alerts: [{ alert_msg: "DISK_OK" }],
        },
      },
    }

    const prevPoll = dataWebhookApi.poll
    dataWebhookApi.poll = (async () => ({
      events: [{ orders: [{ order_id: "ORD-200" }] }],
      tables: [
        {
          tableName: "orders",
          activeSheet: "orders",
          columns: ["order_id"],
          rows: [{ order_id: "ORD-200" }],
          sheets: ["orders"],
        },
      ],
      totalReceived: 1,
    })) as typeof dataWebhookApi.poll

    try {
      // 1. Simulate 立即轮询: executeDataSource + mergeExecutedSourceResult(..., false)
      const execResult = await executeDataSource(multiWh)
      assert.equal(isUnmentionedSiblingTable(execResult.tables[1]!), true)

      const mergedManual = mergeExecutedSourceResult(multiWh, execResult, false)
      assert.deepEqual(mergedManual.tables?.[0]?.rows, [{ order_id: "ORD-200" }])
      assert.deepEqual(mergedManual.tables?.[1]?.rows, [{ alert_msg: "DISK_OK" }])
      assert.equal(mergedManual.tables?.[1]?.refreshPolicy?.customSec, 15)

      // 2. resolveSourcePreviewTables & TableDetailPanel SSR must show BOTH ORD-200 and DISK_OK
      const preview = resolveSourcePreviewTables(mergedManual)
      assert.deepEqual(preview.find((t) => t.id === "t_orders")?.rows, [{ order_id: "ORD-200" }])
      assert.deepEqual(preview.find((t) => t.id === "t_alerts")?.rows, [{ alert_msg: "DISK_OK" }])

      const alertsHtml = renderToStaticMarkup(
        React.createElement(TableDetailPanel, {
          source: mergedManual,
          table: mergedManual.tables![1]!,
          initialSubTab: "data",
          onBack: noop,
          onRenameTable: noop,
          onUpdateTableRefreshPolicy: noop,
          onUpdateTableSchema: noop,
        }),
      )
      assert.ok(alertsHtml.includes("DISK_OK"), "TableDetailPanel must retain DISK_OK after partial Webhook poll")
      assert.ok(alertsHtml.includes("全部1条，预览1条"))

      // 3. mergeLiveCacheIntoDataSource with unmentioned empty sibling table (unhydrated source) preserves ds.tables sibling
      const unhydratedExecTables = parsePayloadToTables(
        { orders: [{ order_id: "ORD-300" }] },
        { ...multiWh, tables: multiWh.tables!.map((t) => ({ ...t, rows: undefined })) },
      )
      assert.equal(isUnmentionedSiblingTable(unhydratedExecTables[1]!), true)
      assert.deepEqual(unhydratedExecTables[1]?.rows, [])

      const mergedLive = mergeLiveCacheIntoDataSource(mergedManual, {
        rawPayload: {
          events: [{ orders: [{ order_id: "ORD-300" }] }],
          tables: [],
          totalReceived: 1,
        },
        tables: unhydratedExecTables,
        updatedAt: "2026-12-01T08:30:00Z",
        error: null,
      })
      assert.deepEqual(mergedLive.tables?.[0]?.rows, [{ order_id: "ORD-300" }])
      assert.deepEqual(mergedLive.tables?.[1]?.rows, [{ alert_msg: "DISK_OK" }])
      const previewLive = resolveSourcePreviewTables(mergedLive)
      assert.deepEqual(previewLive.find((t) => t.id === "t_orders")?.rows, [{ order_id: "ORD-300" }])
      assert.deepEqual(previewLive.find((t) => t.id === "t_alerts")?.rows, [{ alert_msg: "DISK_OK" }])
    } finally {
      dataWebhookApi.poll = prevPoll
    }
  })

  it("o) m4t5-r7 regressions (CHAL6-GAP-01..03): capture-phase inline-rename Escape, API request signature + columnSchemas reconciliation, and liveSourceCache fingerprint invalidation", async () => {
    // 1. CHAL6-GAP-01: handleInlineRenameEscape intercepts Escape in capture phase and cancels rename only
    let prevented = false
    let stopped = false
    let immediateStopped = false
    let cancelled = false
    assert.equal(
      handleInlineRenameEscape({
        key: "Enter",
        isRenaming: true,
        preventDefault: () => {
          prevented = true
        },
        stopPropagation: () => {
          stopped = true
        },
        stopImmediatePropagation: () => {
          immediateStopped = true
        },
        cancelRename: () => {
          cancelled = true
        },
      }),
      false,
    )
    assert.equal(prevented || stopped || immediateStopped || cancelled, false)

    assert.equal(
      handleInlineRenameEscape({
        key: "Escape",
        isRenaming: false,
        preventDefault: () => {
          prevented = true
        },
        stopPropagation: () => {
          stopped = true
        },
        cancelRename: () => {
          cancelled = true
        },
      }),
      false,
    )
    assert.equal(
      handleInlineRenameEscape({
        key: "Escape",
        isRenaming: true,
        preventDefault: () => {
          prevented = true
        },
        stopPropagation: () => {
          stopped = true
        },
        stopImmediatePropagation: () => {
          immediateStopped = true
        },
        cancelRename: () => {
          cancelled = true
        },
      }),
      true,
    )
    assert.equal(prevented, true)
    assert.equal(stopped, true)
    assert.equal(immediateStopped, true)
    assert.equal(cancelled, true)

    for (const relPath of [
      "components/modals/dataSource/DataSourceSidebar.tsx",
      "components/modals/dataSource/ConnectionDetailPanel.tsx",
      "components/modals/dataSource/TableDetailPanel.tsx",
      "components/modals/dataSource/ApiJsonPathModal.tsx",
    ]) {
      const src = fs.readFileSync(path.join(EDITOR_SRC_DIR, relPath), "utf8")
      assert.ok(src.includes('window.addEventListener("keydown", onWindowKeyDown, true)'), `${relPath} must use capture-phase window keydown`)
      assert.ok(src.includes("handleInlineRenameEscape"), `${relPath} must invoke handleInlineRenameEscape`)
      assert.ok(src.includes("skipRenameBlurCommitRef"), `${relPath} must guard blur commit on Escape cancel`)
      assert.ok(src.includes('data-inline-rename-input="true"'), `${relPath} must mark inline rename input`)
    }
    const dsModalSrc = fs.readFileSync(path.join(EDITOR_SRC_DIR, "components/modals/DataSourceModal.tsx"), "utf8")
    const connModalSrc = fs.readFileSync(path.join(EDITOR_SRC_DIR, "components/modals/dataSource/ConnectorFormModal.tsx"), "utf8")
    assert.ok(dsModalSrc.includes("onEscapeKeyDown"))
    assert.ok(connModalSrc.includes("onEscapeKeyDown"))

    // 2. CHAL6-GAP-02: buildApiRequestConfigSignature detects request changes & ignores key order/parseMode
    const baseApi: DataSourceDef = {
      ...createDefaultSourceForConnector("api", "p1"),
      endpoint: "http://127.0.0.1:9999/api1",
      method: "GET",
      query: { a: "1", b: "2" },
      headers: { "X-A": "1", "X-B": "2" },
      variables: { env: "dev" },
      auth: { type: "bearer", token: "tok1" },
      bodyMode: "raw",
      rawBodyFormat: "JSON",
      body: { x: 1, y: 2 },
      signingKey: "k1",
      preScript: "// pre1",
      postScript: "// post1",
      parseMode: "auto",
      jsonPath: "$",
    }
    const baseSig = buildApiRequestConfigSignature(baseApi)
    const reorderedSame: DataSourceDef = {
      ...baseApi,
      query: { b: "2", a: "1" },
      headers: { "X-B": "2", "X-A": "1" },
      body: { y: 2, x: 1 },
      parseMode: "jsonPath",
      jsonPath: "$.items",
    }
    const reorderedSameSig = buildApiRequestConfigSignature(reorderedSame)
    assert.equal(baseSig, reorderedSameSig)
    assert.notEqual(baseSig, buildApiRequestConfigSignature({ ...baseApi, endpoint: "http://127.0.0.1:9999/api2" }))
    assert.notEqual(baseSig, buildApiRequestConfigSignature({ ...baseApi, method: "POST" }))
    assert.notEqual(baseSig, buildApiRequestConfigSignature({ ...baseApi, query: { a: "9", b: "2" } }))
    assert.notEqual(baseSig, buildApiRequestConfigSignature({ ...baseApi, headers: { "X-A": "9" } }))
    assert.notEqual(baseSig, buildApiRequestConfigSignature({ ...baseApi, variables: { env: "prod" } }))
    assert.notEqual(baseSig, buildApiRequestConfigSignature({ ...baseApi, auth: { type: "bearer", token: "tok2" } }))
    assert.notEqual(baseSig, buildApiRequestConfigSignature({ ...baseApi, body: { x: 2, y: 2 } }))
    assert.notEqual(baseSig, buildApiRequestConfigSignature({ ...baseApi, signingKey: "k2" }))
    assert.notEqual(baseSig, buildApiRequestConfigSignature({ ...baseApi, preScript: "// pre2" }))
    assert.notEqual(baseSig, buildApiRequestConfigSignature({ ...baseApi, postScript: "// post2" }))

    // CHAL6-GAP-02: reconcileColumnSchemas, buildMergedLiveTable, parsePayloadToTables & TableDetailPanel drop stale oldApi & surface newApi
    const api1Source: DataSourceDef = {
      ...createDefaultSourceForConnector("api", "p1"),
      id: "ds-api-switch",
      endpoint: "http://127.0.0.1:9999/api2",
      sampleJson: JSON.stringify([{ id: 2, newApi: "v2" }]),
      tables: [
        {
          id: "tbl-api",
          name: "table",
          columns: ["id", "oldApi"],
          columnTypes: { id: "number", oldApi: "string" },
          columnSchemas: [
            { name: "编号", originalName: "id", alias: "编号", type: "number" },
            { name: "oldApi", originalName: "oldApi", type: "string" },
          ],
          rows: [{ id: 1, oldApi: "v1" }],
        },
      ],
      config: { cachedData: [{ id: 2, newApi: "v2" }] },
    }
    const parsedApi2 = parsePayloadToTables([{ id: 2, newApi: "v2" }], api1Source)
    assert.deepEqual(parsedApi2[0]?.columns, ["编号", "newApi"])
    assert.equal(parsedApi2[0]?.rows[0]?.["编号"], 2)
    assert.equal(parsedApi2[0]?.rows[0]?.newApi, "v2")
    assert.equal(parsedApi2[0]?.columnSchemas?.some((s) => s.originalName === "oldApi"), false)

    const mergedApi2Tbl = buildMergedLiveTable(
      {
        id: "tbl-api",
        name: "table",
        columns: ["id", "newApi"],
        columnTypes: { id: "number", newApi: "string" },
        rows: [{ id: 2, newApi: "v2" }],
      },
      api1Source.tables![0],
    )
    assert.deepEqual(mergedApi2Tbl.columns, ["id", "newApi"])
    assert.deepEqual(mergedApi2Tbl.columnSchemas, [
      { name: "编号", originalName: "id", alias: "编号", type: "number" },
      { name: "newApi", originalName: "newApi", type: "string" },
    ])
    assert.equal(mergedApi2Tbl.columnTypes?.oldApi, undefined)

    const emptyLivePreserve = reconcileColumnSchemas(
      [],
      {},
      api1Source.tables![0]!.columnSchemas,
    )
    assert.equal(emptyLivePreserve?.length, 2)

    const api2MergedSource: DataSourceDef = {
      ...api1Source,
      tables: [mergedApi2Tbl],
    }
    const api2TableHtml = renderToStaticMarkup(
      React.createElement(TableDetailPanel, {
        source: api2MergedSource,
        table: mergedApi2Tbl,
        initialSubTab: "data",
        onBack: noop,
        onRenameTable: noop,
        onUpdateTableRefreshPolicy: noop,
        onUpdateTableSchema: noop,
      }),
    )
    assert.ok(api2TableHtml.includes("newApi"))
    assert.ok(api2TableHtml.includes("v2"))
    assert.equal(api2TableHtml.includes("oldApi"), false)

    const api2SchemaHtml = renderToStaticMarkup(
      React.createElement(TableDetailPanel, {
        source: api2MergedSource,
        table: mergedApi2Tbl,
        initialSubTab: "schema",
        onBack: noop,
        onRenameTable: noop,
        onUpdateTableRefreshPolicy: noop,
        onUpdateTableSchema: noop,
      }),
    )
    assert.ok(api2SchemaHtml.includes("newApi"))
    assert.equal(api2SchemaHtml.includes("oldApi"), false)

    // 3. CHAL6-GAP-03: computeDataSourceConfigFingerprint detects webhook/postmessage/wsMode='push' edits and ignores volatile runtime cache
    const whBase: DataSourceDef = {
      ...createDefaultSourceForConnector("webhook", "11111111-1111-4111-8111-111111111111"),
      id: "ds-wh-fp",
      endpoint: "/api/webhooks/11111111-1111-4111-8111-111111111111/ch_one",
      config: {
        streamMode: "realtime",
        maxRows: 100,
        projectId: "11111111-1111-4111-8111-111111111111",
        channel: "ch_one",
      },
    }
    const whFp1 = computeDataSourceConfigFingerprint(whBase)
    const whFpWithRows = computeDataSourceConfigFingerprint({
      ...whBase,
      updatedAt: "2026-12-01T10:00:00Z",
      unsaved: true,
      tables: whBase.tables!.map((t) => ({ ...t, rows: [{ oldChCol: "old_ch_val" }] })),
      config: { ...whBase.config, cachedData: [{ oldChCol: "old_ch_val" }], lastFetchedAt: "2026-12-01T10:00:00Z" },
    })
    assert.equal(whFp1, whFpWithRows, "volatile rows/cachedData/lastFetchedAt must not change fingerprint")

    const whSwitchedEndpoint: DataSourceDef = {
      ...whBase,
      endpoint: "/api/webhooks/11111111-1111-4111-8111-111111111111/ch_empty_new",
    }
    assert.notEqual(whFp1, computeDataSourceConfigFingerprint(whSwitchedEndpoint))

    // executeDataSource must poll the edited endpoint channel even if stale config.channel remains
    let polledChannel = ""
    const prevWebhookPoll = dataWebhookApi.poll
    dataWebhookApi.poll = (async (req: { projectId: string; channel: string }) => {
      polledChannel = req.channel
      return { events: [], tables: [], totalReceived: 0 }
    }) as typeof dataWebhookApi.poll
    try {
      await executeDataSource(whSwitchedEndpoint)
      assert.equal(polledChannel, "ch_empty_new")
    } finally {
      dataWebhookApi.poll = prevWebhookPoll
    }

    const pmBase: DataSourceDef = {
      ...createDefaultSourceForConnector("postmessage", "p1"),
      id: "ds-pm-fp",
      tables: [
        {
          id: "t-pm",
          name: "table",
          columns: ["initKey"],
          fieldMappings: [{ name: "initKey", type: "string", dataField: "initKey" }],
        },
      ],
    }
    const pmEdited: DataSourceDef = {
      ...pmBase,
      tables: [
        {
          id: "t-pm",
          name: "table",
          columns: ["renamedField"],
          fieldMappings: [{ name: "renamedField", type: "string", dataField: "renamedField" }],
        },
      ],
    }
    assert.notEqual(
      computeDataSourceConfigFingerprint(pmBase),
      computeDataSourceConfigFingerprint(pmEdited),
    )

    const wsPushBase: DataSourceDef = {
      ...createDefaultSourceForConnector("websocket", "p1"),
      id: "ds-ws-push-fp",
      endpoint: "ws://127.0.0.1:9999/ws/json-push",
      config: { protocol: "Ws", wsMode: "push", streamMode: "realtime" },
      tables: [
        {
          id: "t-ws",
          name: "table",
          columns: ["metric"],
          fieldMappings: [{ name: "metric", type: "string", dataField: "metric" }],
        },
      ],
    }
    assert.notEqual(
      computeDataSourceConfigFingerprint(wsPushBase),
      computeDataSourceConfigFingerprint({
        ...wsPushBase,
        tables: [
          {
            id: "t-ws",
            name: "table",
            columns: ["cpuUsage"],
            fieldMappings: [{ name: "cpuUsage", type: "number", dataField: "cpuUsage" }],
          },
        ],
      }),
    )
    const sceneSrc = fs.readFileSync(path.join(EDITOR_SRC_DIR, "components/SceneEditor.tsx"), "utf8")
    assert.ok(sceneSrc.includes("evictStaleLiveCacheForSources"))
    assert.ok(sceneSrc.includes("configFingerprint"))
  })

  it("p) m4t5-r8 regressions (CHAL7-GAP-01, CHAL7-GAP-03): DB/SQL config signature & columnSchemas reconciliation, ReplaceDataSourceView schema reconciliation, and API jsonPath->auto cleanup", () => {
    // 1. CHAL7-GAP-01: buildDbQueryConfigSignature detects SQL/DB config changes & ignores volatile fields
    const baseDbSource: DataSourceDef = {
      ...createDefaultSourceForConnector("mysql", "p1"),
      id: "ds-db-sig",
      config: {
        host: "127.0.0.1",
        port: "3307",
        username: "digitaltwin",
        password: "secret",
        database: "db1",
        mode: "sql",
        sql: "SELECT id, region FROM sales_records",
        selectedTables: ["sales_records"],
        charset: "utf8",
        ssl: false,
      },
    }
    const baseDbSig = buildDbQueryConfigSignature(baseDbSource)
    assert.equal(
      baseDbSig,
      buildDbQueryConfigSignature({
        ...baseDbSource,
        config: {
          ...baseDbSource.config,
          cachedData: [{ id: 1 }],
          sql: "  SELECT id, region FROM sales_records  ",
        },
      }),
    )
    assert.notEqual(
      baseDbSig,
      buildDbQueryConfigSignature({
        ...baseDbSource,
        config: { ...baseDbSource.config, sql: "SELECT category, amount FROM sales_records" },
      }),
    )
    assert.notEqual(
      baseDbSig,
      buildDbQueryConfigSignature({
        ...baseDbSource,
        config: { ...baseDbSource.config, mode: "tables" },
      }),
    )
    assert.notEqual(
      baseDbSig,
      buildDbQueryConfigSignature({
        ...baseDbSource,
        config: { ...baseDbSource.config, database: "db2" },
      }),
    )
    assert.notEqual(
      baseDbSig,
      buildDbQueryConfigSignature({
        ...baseDbSource,
        config: { ...baseDbSource.config, ssl: true },
      }),
    )

    // 2. CHAL7-GAP-01: buildCommittedSqlTables & buildCommittedDbTables prune dropped columns & preserve retained aliases/types
    const staleExistingTables = [
      {
        id: "tbl-sql-1",
        name: "sql_result",
        sql: "SELECT id, old_col, amount FROM sales_records",
        columns: ["id", "old_col", "amount"],
        columnTypes: { id: "number" as const, old_col: "string" as const, amount: "number" as const },
        columnSchemas: [
          { name: "id", originalName: "id", type: "number" as const },
          { name: "old_col", originalName: "old_col", type: "string" as const },
          { name: "金额", originalName: "amount", alias: "金额", type: "number" as const },
        ],
        rows: [{ id: 1, old_col: "x", amount: 10 }],
      },
    ]
    const nextSqlPreview = [
      {
        id: "sql_result",
        name: "sql_result",
        columns: ["category", "amount"],
        columnTypes: { category: "string" as const, amount: "string" as const },
        rows: [{ category: "Hardware", amount: 250 }],
      },
    ]
    const committedSql = buildCommittedSqlTables(
      staleExistingTables,
      nextSqlPreview,
      "SELECT category, amount FROM sales_records",
    )
    assert.deepEqual(committedSql[0]?.columns, ["category", "amount"])
    assert.deepEqual(committedSql[0]?.columnSchemas, [
      { name: "category", originalName: "category", type: "string" },
      { name: "金额", originalName: "amount", alias: "金额", type: "number" },
    ])
    assert.deepEqual(committedSql[0]?.columnTypes, { category: "string", amount: "number" })
    assert.equal(committedSql[0]?.columnTypes?.old_col, undefined)
    assert.equal(committedSql[0]?.columnTypes?.id, undefined)

    const staleDbExisting = [
      {
        ...staleExistingTables[0]!,
        id: "tbl-db-1",
        name: "sales_records",
      },
    ]
    const fetchedDbPreview = [
      {
        id: "sales_records",
        name: "sales_records",
        columns: ["category", "amount"],
        columnTypes: { category: "string" as const, amount: "string" as const },
        rows: [{ category: "Hardware", amount: 250 }],
      },
    ]
    const committedDbFetched = buildCommittedDbTables(
      staleDbExisting,
      fetchedDbPreview,
      ["sales_records"],
      [],
      true,
    )
    assert.deepEqual(committedDbFetched[0]?.columnSchemas, [
      { name: "category", originalName: "category", type: "string" },
      { name: "金额", originalName: "amount", alias: "金额", type: "number" },
    ])
    assert.equal(committedDbFetched[0]?.columnTypes?.id, undefined)

    const committedDbCached = buildCommittedDbTables(
      staleDbExisting,
      [],
      ["sales_records"],
      fetchedDbPreview,
      false,
    )
    assert.deepEqual(committedDbCached[0]?.columnSchemas, [
      { name: "category", originalName: "category", type: "string" },
      { name: "金额", originalName: "amount", alias: "金额", type: "number" },
    ])
    assert.equal(committedDbCached[0]?.columnTypes?.old_col, undefined)

    // 3. CHAL7-GAP-01: ReplaceDataSourceView buildTableEntries reconciles stale columnSchemas against live columns
    const sourceWithStaleSchemas: DataSourceDef = {
      ...baseDbSource,
      id: "ds-stale-replace",
      name: "MySQL_SQL_Probe",
      tables: [
        {
          id: "tbl-replace-1",
          name: "sql_result",
          columns: ["category", "amount"],
          columnTypes: { category: "string", amount: "number" },
          columnSchemas: [
            { name: "id", originalName: "id", type: "number" },
            { name: "old_col", originalName: "old_col", type: "string" },
          ],
          rows: [{ category: "Hardware", amount: 250 }],
        },
      ],
      config: {
        ...baseDbSource.config,
        cachedData: [{ category: "Hardware", amount: 250 }],
      },
    }
    const replaceEntries = buildTableEntries([sourceWithStaleSchemas])
    assert.deepEqual(replaceEntries[0]?.columns, ["category", "amount"])
    assert.deepEqual(replaceEntries[0]?.resolvedTable.columns, ["category", "amount"])
    assert.deepEqual(replaceEntries[0]?.resolvedTable.columnSchemas, [
      { name: "category", originalName: "category", type: "string" },
      { name: "amount", originalName: "amount", type: "number" },
    ])

    // 4. CHAL7-GAP-03: stripApiJsonPathForAutoMode clears jsonPath, tables[].jsonPath, extraFields, tableExtraFields and reverts to auto-parse
    const nestedApiPayload = {
      meta: "top_val",
      payload: {
        items: [{ id: 1, itemCol: "item_val" }],
      },
    }
    const jsonPathApiSource: DataSourceDef = {
      ...createDefaultSourceForConnector("api", "p1"),
      id: "ds-api-jp-revert",
      parseMode: "jsonPath",
      jsonPath: "$.payload.items[*]",
      tables: [
        {
          id: "tbl-jp-1",
          name: "table",
          jsonPath: "$.payload.items[*]",
          columns: ["id", "itemCol"],
          columnTypes: { id: "number", itemCol: "string" },
          columnSchemas: [
            { name: "id", originalName: "id", type: "number" },
            { name: "itemCol", originalName: "itemCol", type: "string" },
          ],
          rows: [{ id: 1, itemCol: "item_val" }],
        },
        {
          id: "tbl-jp-2",
          name: "table2",
          jsonPath: "$.meta",
        },
      ],
      config: {
        extraFields: [{ name: "extra1", type: "string", jsonPath: "$.meta" }],
        tableExtraFields: {
          "tbl-jp-1": [{ name: "extra1", type: "string", jsonPath: "$.meta" }],
        },
        cachedData: nestedApiPayload,
      },
    }
    const revertedAuto = stripApiJsonPathForAutoMode(jsonPathApiSource, nestedApiPayload)
    assert.equal(revertedAuto.parseMode, "auto")
    assert.equal(revertedAuto.jsonPath, undefined)
    assert.equal(revertedAuto.config?.extraFields, undefined)
    assert.equal(revertedAuto.config?.tableExtraFields, undefined)
    assert.equal(revertedAuto.tables?.length, 1)
    assert.equal(revertedAuto.tables?.[0]?.id, "tbl-jp-1")
    assert.equal(revertedAuto.tables?.[0]?.jsonPath, undefined)
    assert.deepEqual(revertedAuto.tables?.[0]?.columns, ["meta", "payload"])
    assert.equal(revertedAuto.tables?.[0]?.rows?.[0]?.meta, "top_val")
    assert.equal(revertedAuto.tables?.[0]?.rows?.[0]?.itemCol, undefined)

    const parsedAfterRevert = parsePayloadToTables(nestedApiPayload, revertedAuto)
    assert.deepEqual(parsedAfterRevert[0]?.columns, ["meta", "payload"])
    assert.equal(parsedAfterRevert[0]?.rows[0]?.meta, "top_val")
    assert.equal(parsedAfterRevert[0]?.rows[0]?.payload, "[object Object]")
  })

  it("q) m4t5-r9 regressions (CHAL8-GAP-01): PostMessage test listener & syncStreamDraftTablesFromResolved sync tables[].rows, sampleJson, and cachedData on [] and non-empty payloads", () => {
    const pmPopulated: DataSourceDef = {
      ...createDefaultSourceForConnector("postmessage", "p1"),
      id: "ds-pm-r9",
      sampleJson: JSON.stringify([{ msg: "pm_v1" }], null, 2),
      tables: [
        {
          id: "tbl-pm-1",
          name: "table",
          columns: ["msg"],
          columnTypes: { msg: "string" },
          columnSchemas: [{ name: "msg", originalName: "msg", type: "string" }],
          fieldMappings: [{ name: "msg", type: "string", dataField: "msg" }],
          rows: [{ msg: "pm_v1" }],
        },
      ],
      config: {
        streamMode: "realtime",
        maxRows: 50,
        linkId: "pmLink123456",
        cachedData: [{ msg: "pm_v1" }],
      },
    }
    const initFp = computeDataSourceConfigFingerprint(pmPopulated)

    // 1. Receiving updated message [{ msg: "pm_v2" }] updates tables[].rows, sampleJson, and cachedData
    const updatedRes = applyPostMessageTestPayload(
      pmPopulated,
      pmPopulated.tables!,
      [{ msg: "pm_v2" }],
      {
        streamMode: "realtime",
        pollIntervalMs: 1000,
        linkId: "pmLink123456",
        hasInitialSource: true,
        initialFingerprint: initFp,
        nowIso: "2026-12-01T15:10:00.000Z",
      },
    )
    assert.deepEqual(updatedRes.nextDraft.tables?.[0]?.rows, [{ msg: "pm_v2" }])
    assert.deepEqual(updatedRes.nextDraft.config?.cachedData, [{ msg: "pm_v2" }])
    assert.ok(updatedRes.nextDraft.sampleJson.includes("pm_v2"))
    assert.equal(updatedRes.nextDraft.config?.lastFetchedAt, "2026-12-01T15:10:00.000Z")

    // 2. Receiving empty [] clears tables[].rows, sampleJson, and cachedData so TableDetailPanel shows 全部0条，预览0条
    const emptyRes = applyPostMessageTestPayload(
      updatedRes.nextDraft,
      updatedRes.nextDraft.tables!,
      [],
      {
        streamMode: "realtime",
        pollIntervalMs: 1000,
        linkId: "pmLink123456",
        hasInitialSource: true,
        initialFingerprint: initFp,
        nowIso: "2026-12-01T15:11:00.000Z",
      },
    )
    assert.deepEqual(emptyRes.resolved[0]?.rows, [])
    assert.deepEqual(emptyRes.nextDraft.tables?.[0]?.rows, [])
    assert.deepEqual(emptyRes.nextDraft.tables?.[0]?.columns, ["msg"])
    assert.equal(emptyRes.nextDraft.sampleJson, "[]")
    assert.deepEqual(emptyRes.nextDraft.config?.cachedData, [])
    assert.equal(emptyRes.testedFingerprint, initFp)

    const pmEmptyHtml = renderToStaticMarkup(
      React.createElement(TableDetailPanel, {
        source: emptyRes.nextDraft,
        table: emptyRes.nextDraft.tables![0]!,
        initialSubTab: "data",
        onBack: noop,
        onRenameTable: noop,
        onUpdateTableRefreshPolicy: noop,
        onUpdateTableSchema: noop,
      }),
    )
    assert.ok(pmEmptyHtml.includes("全部0条，预览0条"))
    assert.equal(pmEmptyHtml.includes("pm_v1"), false)
    assert.equal(pmEmptyHtml.includes("pm_v2"), false)

    // 3. syncStreamDraftTablesFromResolved clears rows when resolvedTables is []
    const clearedUnmatched = syncStreamDraftTablesFromResolved(pmPopulated.tables!, [])
    assert.deepEqual(clearedUnmatched[0]?.rows, [])
    assert.deepEqual(clearedUnmatched[0]?.columns, ["msg"])
  })

  it("r) All 29 connectors ship compressed WebP preview thumbnails and render in catalog & detail views", () => {
    const thumbsDir = path.resolve(EDITOR_SRC_DIR, "..", "public", "data-source-thumbs")
    const catalogHtml = renderToStaticMarkup(
      React.createElement(ConnectorCatalogGrid, {
        planTier: "basic",
        onSelectConnector: noop,
      }),
    )

    let totalBytes = 0
    for (const meta of CONNECTOR_CATALOG) {
      const thumbUrl = getConnectorThumbnailUrl(meta.type)
      assert.equal(thumbUrl, `/data-source-thumbs/${meta.type}.webp`, `Expected thumb URL for ${meta.type}`)
      const diskPath = path.join(thumbsDir, `${meta.type}.webp`)
      assert.ok(fs.existsSync(diskPath), `Missing WebP thumbnail on disk: ${diskPath}`)
      const bytes = fs.readFileSync(diskPath)
      assert.ok(
        bytes.length > 12 &&
          bytes.subarray(0, 4).toString("ascii") === "RIFF" &&
          bytes.subarray(8, 12).toString("ascii") === "WEBP",
        `Expected valid RIFF/WEBP header for ${meta.type}.webp`,
      )
      assert.ok(
        bytes.length <= 2048,
        `Expected ${meta.type}.webp to be tightly compressed (<=2KB), got ${bytes.length} bytes`,
      )
      totalBytes += bytes.length

      const cardHtml = extractButtonHtmlByConnectorType(catalogHtml, meta.type)
      assert.ok(
        cardHtml.includes(`src="/data-source-thumbs/${meta.type}.webp"`),
        `ConnectorCatalogGrid card ${meta.type} must render its WebP preview image`,
      )
    }

    assert.equal(CONNECTOR_CATALOG.length, 29)
    assert.ok(!CONNECTOR_CATALOG.some((c) => c.type === "washi-iot" || c.type === "banban-lowcode"))
    assert.ok(totalBytes <= 32 * 1024, `Expected combined 28 WebP thumbnails <= 32KB, got ${totalBytes}B`)

    // Alias resolution & unknown / removed fallback
    assert.equal(getConnectorThumbnailUrl("mssql"), "/data-source-thumbs/sqlserver.webp")
    assert.equal(getConnectorThumbnailUrl("pgsql"), "/data-source-thumbs/postgresql.webp")
    assert.equal(getConnectorThumbnailUrl("dm8"), "/data-source-thumbs/dm.webp")
    assert.equal(getConnectorThumbnailUrl("washi-iot"), null)
    assert.equal(getConnectorThumbnailUrl("banban-lowcode"), null)
    assert.equal(getConnectorThumbnailUrl("unknown-custom-db"), null)

    // ConnectionDetailPanel header renders WebP thumbnail
    const mysqlSource: DataSourceDef = {
      id: "ds-mysql-thumb",
      name: "生产MySQL",
      type: "mysql",
      connectorType: "mysql",
      endpoint: "",
      refreshSec: 0,
      sampleJson: "[]",
      updatedAt: "2026-12-01T00:00:00Z",
    }
    const detailHtml = renderToStaticMarkup(
      React.createElement(ConnectionDetailPanel, {
        source: mysqlSource,
        onRenameSource: noop,
        onUpdateRefreshPolicy: noop,
        onEditSource: noop,
        onDeleteSource: noop,
        onSelectTable: noop,
      }),
    )
    assert.ok(detailHtml.includes('src="/data-source-thumbs/mysql.webp"'))
  })
})
