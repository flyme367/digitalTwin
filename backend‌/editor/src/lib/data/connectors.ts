import type {
  DataConnectorType,
  DataRefreshPolicy,
  DataSourceDef,
  DataTableDef,
} from "@/lib/api"

export type ColumnDataType = "string" | "number" | "date" | "array" | "boolean"

export type ConnectorCategoryId = "api" | "file" | "database" | "other"

export type ConnectorDataCategory = "static" | "dynamic"

export type ConnectorPlanTier = "free" | "basic"

export type ConnectorFieldSpec = {
  key: string
  label: string
  type: "text" | "number" | "password" | "textarea" | "select" | "toggle"
  placeholder?: string
  defaultValue?: string | number | boolean
  options?: readonly (readonly [string, string])[]
  required?: boolean
  readOnly?: boolean
  accept?: string
  conditional?: {
    field: string
    equals: string | boolean | readonly string[]
  }
}

export type ConnectorMeta = {
  type: DataConnectorType
  officialId: string
  label: string
  category: ConnectorCategoryId
  categoryLabel: string
  description: string
  planTier: ConnectorPlanTier
  dataCategory: ConnectorDataCategory
  defaultName: string
  dialogTitle: string
  redBoxed: boolean
  readOnly: boolean
  defaultPort?: number
  fields: readonly ConnectorFieldSpec[]
}

export const RED_BOXED_CONNECTOR_TYPES: readonly DataConnectorType[] = [
  "api",
  "websocket",
  "webhook",
  "postmessage",
  "excel",
  "csv",
  "json",
  "mysql",
  "sqlserver",
  "postgresql",
  "mongodb",
  "influxdb",
  "sqlite",
]

export const CONNECTOR_CATEGORIES: readonly { id: ConnectorCategoryId; label: string }[] = [
  { id: "api", label: "接口" },
  { id: "file", label: "文件" },
  { id: "database", label: "数据库" },
  { id: "other", label: "其他" },
]

function dbModeAndSqlFields(): ConnectorFieldSpec[] {
  return [
    {
      key: "mode",
      label: "模式",
      type: "select",
      defaultValue: "tables",
      options: [
        ["tables", "表/视图"],
        ["sql", "SQL"],
      ],
    },
    {
      key: "sql",
      label: "SQL 语句",
      type: "textarea",
      placeholder: "SELECT * FROM metrics LIMIT 100",
      conditional: { field: "mode", equals: "sql" },
    },
    {
      key: "bridgeUrl",
      label: "代理网关地址 (可选)",
      type: "text",
      placeholder: "https://bridge.example.com/query",
    },
  ]
}

function genericDbFields(defaultPort: number, extra: ConnectorFieldSpec[] = []): ConnectorFieldSpec[] {
  return [
    { key: "host", label: "主机号", type: "text", placeholder: "localhost", defaultValue: "localhost", required: true },
    { key: "port", label: "端口号", type: "number", defaultValue: defaultPort, required: true },
    { key: "username", label: "用户名", type: "text", placeholder: "root" },
    { key: "password", label: "密码", type: "password", placeholder: "请输入密码" },
    { key: "ssl", label: "SSL", type: "toggle", defaultValue: false },
    { key: "database", label: "数据库", type: "text", placeholder: "digital_twin", required: true },
    ...extra,
    ...dbModeAndSqlFields(),
  ]
}

function httpSqlDbFields(defaultPort: number, extra: ConnectorFieldSpec[] = []): ConnectorFieldSpec[] {
  return [
    { key: "host", label: "主机号", type: "text", placeholder: "localhost", defaultValue: "localhost", required: true },
    { key: "port", label: "端口号", type: "number", defaultValue: defaultPort, required: true },
    {
      key: "endpoint",
      label: "HTTP 接口地址 (可选)",
      type: "text",
      placeholder: defaultPort === 6041 ? "http://localhost:6041/rest/sql" : "http://localhost:8123/",
    },
    { key: "username", label: "用户名", type: "text", placeholder: defaultPort === 6041 ? "root" : "default" },
    { key: "password", label: "密码", type: "password", placeholder: "可选" },
    { key: "ssl", label: "SSL", type: "toggle", defaultValue: false },
    { key: "database", label: "数据库", type: "text", placeholder: "default" },
    ...extra,
    ...dbModeAndSqlFields(),
  ]
}

function proprietaryDbFields(defaultPort: number, extra: ConnectorFieldSpec[] = []): ConnectorFieldSpec[] {
  return [
    { key: "host", label: "主机号", type: "text", placeholder: "localhost", defaultValue: "localhost", required: true },
    { key: "port", label: "端口号", type: "number", defaultValue: defaultPort, required: true },
    { key: "username", label: "用户名", type: "text", placeholder: "用户名" },
    { key: "password", label: "密码", type: "password", placeholder: "请输入密码" },
    { key: "ssl", label: "SSL", type: "toggle", defaultValue: false },
    { key: "database", label: "数据库", type: "text", placeholder: "ORCL / default" },
    ...extra,
    {
      key: "mode",
      label: "模式",
      type: "select",
      defaultValue: "tables",
      options: [
        ["tables", "表/视图"],
        ["sql", "SQL"],
      ],
    },
    {
      key: "sql",
      label: "SQL 语句",
      type: "textarea",
      placeholder: "SELECT * FROM metrics LIMIT 100",
      conditional: { field: "mode", equals: "sql" },
    },
    {
      key: "bridgeUrl",
      label: "HTTP SQL 代理网关地址",
      type: "text",
      placeholder: "https://bridge.example.com/query",
      required: true,
    },
  ]
}

export const CONNECTOR_CATALOG: readonly ConnectorMeta[] = [
  // 接口 (4 — all red-boxed)
  {
    type: "api",
    officialId: "connectors_apiV2",
    label: "API",
    category: "api",
    categoryLabel: "接口",
    description: "HTTP/HTTPS REST API，支持请求参数、5种认证、Pre/Post脚本与 JSONPath 多表解析",
    planTier: "free",
    dataCategory: "dynamic",
    defaultName: "apiv2",
    dialogTitle: "连接API",
    redBoxed: true,
    readOnly: true,
    fields: [],
  },
  {
    type: "websocket",
    officialId: "connectors_websocket",
    label: "WebSocket",
    category: "api",
    categoryLabel: "接口",
    description: "支持 Socket.io 与 Ws 协议，支持主动拉取与等待推送（实时/累积更新）",
    planTier: "basic",
    dataCategory: "dynamic",
    defaultName: "新的Websocket数据",
    dialogTitle: "添加Websocket连接",
    redBoxed: true,
    readOnly: true,
    fields: [
      {
        key: "protocol",
        label: "协议",
        type: "select",
        defaultValue: "Socket.io",
        options: [
          ["Socket.io", "Socket.io"],
          ["Ws", "Ws"],
        ],
      },
      {
        key: "wsMode",
        label: "模式",
        type: "select",
        defaultValue: "pull",
        options: [
          ["pull", "主动拉取数据"],
          ["push", "等待推送数据"],
        ],
      },
      {
        key: "streamMode",
        label: "数据响应",
        type: "select",
        defaultValue: "replace",
        options: [
          ["replace", "实时更新"],
          ["append", "累积更新"],
        ],
        conditional: { field: "wsMode", equals: "push" },
      },
      {
        key: "maxRows",
        label: "最大数据量",
        type: "number",
        defaultValue: 100,
        placeholder: "请输入最大数据量",
        conditional: { field: "streamMode", equals: "append" },
      },
      {
        key: "endpoint",
        label: "url",
        type: "text",
        placeholder: "https:// 或 ws://",
        required: true,
      },
      { key: "protocols", label: "子协议 (可选)", type: "text", placeholder: "json" },
    ],
  },
  {
    type: "webhook",
    officialId: "connectors_webhook",
    label: "Webhook",
    category: "api",
    categoryLabel: "接口",
    description: "通过唯一 POST 地址接收外部系统推送的实时或累积事件数据",
    planTier: "basic",
    dataCategory: "dynamic",
    defaultName: "新的Webhook数据",
    dialogTitle: "添加Webhook连接",
    redBoxed: true,
    readOnly: true,
    fields: [
      {
        key: "streamMode",
        label: "数据响应",
        type: "select",
        defaultValue: "replace",
        options: [
          ["replace", "实时更新"],
          ["append", "累积更新"],
        ],
      },
      {
        key: "maxRows",
        label: "最大数据量",
        type: "number",
        defaultValue: 100,
        placeholder: "请输入最大数据量",
        conditional: { field: "streamMode", equals: "append" },
      },
      {
        key: "endpoint",
        label: "url",
        type: "text",
        placeholder: "/api/webhooks/{projectId}/{channel}",
        readOnly: true,
      },
      { key: "channel", label: "通道标识", type: "text", placeholder: "webhook_channel" },
      { key: "secret", label: "签名密钥 (可选)", type: "password", placeholder: "secret" },
    ],
  },
  {
    type: "postmessage",
    officialId: "connectors_post-message",
    label: "PostMessage",
    category: "api",
    categoryLabel: "接口",
    description: "通过 window.postMessage 与 linkId 接收父页面/嵌入式窗口跨文档消息",
    planTier: "basic",
    dataCategory: "dynamic",
    defaultName: "postMessageTips2",
    dialogTitle: "postMessageTips",
    redBoxed: true,
    readOnly: true,
    fields: [
      {
        key: "streamMode",
        label: "数据响应",
        type: "select",
        defaultValue: "replace",
        options: [
          ["replace", "实时更新"],
          ["append", "累积更新"],
        ],
      },
      {
        key: "maxRows",
        label: "最大数据量",
        type: "number",
        defaultValue: 50,
        placeholder: "请输入最大数据量",
        conditional: { field: "streamMode", equals: "append" },
      },
      { key: "linkId", label: "linkId", type: "text", readOnly: true },
      { key: "origin", label: "允许来源 Origin", type: "text", placeholder: "* 或 https://parent.example.com", defaultValue: "*" },
      { key: "messageType", label: "消息 type 过滤", type: "text", placeholder: "dt-data" },
    ],
  },

  // 文件 (3 — all red-boxed, static)
  {
    type: "excel",
    officialId: "connectors_excel",
    label: "Excel",
    category: "file",
    categoryLabel: "文件",
    description: "导入 .xlsx / .xls 表格文件，每个工作表自动解析为独立数据表",
    planTier: "free",
    dataCategory: "static",
    defaultName: "新的Excel数据",
    dialogTitle: "连接Excel",
    redBoxed: true,
    readOnly: true,
    fields: [
      { key: "filename", label: "Excel 文件", type: "text", placeholder: "点击 或拖拽添加Excel", accept: ".xlsx,.xls", required: true },
      { key: "sheetName", label: "工作表名 (可选)", type: "text", placeholder: "Sheet1" },
      { key: "headerRow", label: "首行作为列名", type: "toggle", defaultValue: true },
      { key: "copyToProjectRoot", label: "是否拷贝数据文件到项目根目录", type: "toggle", defaultValue: true },
    ],
  },
  {
    type: "csv",
    officialId: "connectors_csv",
    label: "CSV",
    category: "file",
    categoryLabel: "文件",
    description: "导入 UTF-8 编码的 .csv 文本数据文件",
    planTier: "free",
    dataCategory: "static",
    defaultName: "新的CSV数据",
    dialogTitle: "连接CSV",
    redBoxed: true,
    readOnly: true,
    fields: [
      { key: "filename", label: "CSV 文件", type: "text", placeholder: "点击 或拖拽添加CSV", accept: ".csv", required: true },
      { key: "delimiter", label: "分隔符", type: "text", defaultValue: "," },
      { key: "headerRow", label: "首行作为列名", type: "toggle", defaultValue: true },
      { key: "copyToProjectRoot", label: "是否拷贝数据文件到项目根目录", type: "toggle", defaultValue: true },
    ],
  },
  {
    type: "json",
    officialId: "connectors_json",
    label: "JSON",
    category: "file",
    categoryLabel: "文件",
    description: "导入静态 .json 文件并自动解析为单表或多表结构",
    planTier: "free",
    dataCategory: "static",
    defaultName: "新的JSON数据",
    dialogTitle: "连接JSON",
    redBoxed: true,
    readOnly: true,
    fields: [
      { key: "filename", label: "JSON 文件", type: "text", placeholder: "点击 或拖拽添加JSON", accept: ".json", required: true },
      { key: "copyToProjectRoot", label: "是否拷贝数据文件到项目根目录", type: "toggle", defaultValue: true },
    ],
  },

  // 数据库 (20 — 6 red-boxed: mysql, sqlserver, postgresql, mongodb, influxdb, sqlite)
  {
    type: "mysql",
    officialId: "connectors_mysql",
    label: "Mysql数据库",
    category: "database",
    categoryLabel: "数据库",
    description: "MySQL 关系型数据库",
    planTier: "free",
    dataCategory: "dynamic",
    defaultName: "新的Mysql",
    dialogTitle: "连接Mysql",
    redBoxed: true,
    readOnly: true,
    defaultPort: 3306,
    fields: [
      { key: "host", label: "主机号", type: "text", placeholder: "localhost", defaultValue: "localhost", required: true },
      { key: "port", label: "端口号", type: "number", defaultValue: 3306, required: true },
      { key: "username", label: "用户名", type: "text", defaultValue: "root", placeholder: "root", required: true },
      { key: "password", label: "密码", type: "password", defaultValue: "", placeholder: "请输入密码", required: true },
      {
        key: "charset",
        label: "字符集",
        type: "select",
        defaultValue: "utf8",
        options: [
          ["utf8", "utf8"],
          ["gbk", "gbk"],
          ["utf8mb4", "utf8mb4"],
        ],
      },
      { key: "ssl", label: "SSL", type: "toggle", defaultValue: false },
      { key: "database", label: "数据库", type: "text", placeholder: "请选择数据库" },
      ...dbModeAndSqlFields(),
    ],
  },
  {
    type: "sqlserver",
    officialId: "connectors_mssql",
    label: "SqlSever数据库",
    category: "database",
    categoryLabel: "数据库",
    description: "Microsoft SQL Server",
    planTier: "free",
    dataCategory: "dynamic",
    defaultName: "新的SqlSever",
    dialogTitle: "连接SqlSever",
    redBoxed: true,
    readOnly: true,
    defaultPort: 1433,
    fields: [
      { key: "host", label: "主机号", type: "text", placeholder: "localhost", defaultValue: "localhost", required: true },
      { key: "port", label: "端口号", type: "number", defaultValue: 1433, required: true },
      { key: "username", label: "用户名", type: "text", defaultValue: "sa", placeholder: "sa", required: true },
      { key: "password", label: "密码", type: "password", defaultValue: "", placeholder: "请输入密码" },
      {
        key: "serverVersion",
        label: "版本",
        type: "select",
        defaultValue: "SQL Server 2012/2014/2016/2017",
        options: [
          ["SQL Server 2012/2014/2016/2017", "SQL Server 2012/2014/2016/2017"],
          ["SQL Server 2008 R2", "SQL Server 2008 R2"],
          ["SQL Server 2008", "SQL Server 2008"],
          ["SQL Server 2005", "SQL Server 2005"],
          ["SQL Server 2000", "SQL Server 2000"],
        ],
      },
      { key: "ssl", label: "SSL/TLS", type: "toggle", defaultValue: false },
      { key: "trustServerCertificate", label: "信任服务器证书", type: "toggle", defaultValue: false },
      { key: "database", label: "数据库", type: "text", placeholder: "请选择数据库" },
      ...dbModeAndSqlFields(),
    ],
  },
  {
    type: "postgresql",
    officialId: "connectors_pgsql",
    label: "Pgsql数据库",
    category: "database",
    categoryLabel: "数据库",
    description: "PostgreSQL 数据库",
    planTier: "free",
    dataCategory: "dynamic",
    defaultName: "新的Pgsql",
    dialogTitle: "连接Pgsql",
    redBoxed: true,
    readOnly: true,
    defaultPort: 5432,
    fields: [
      { key: "host", label: "主机号", type: "text", placeholder: "localhost", defaultValue: "localhost", required: true },
      { key: "port", label: "端口号", type: "number", defaultValue: 5432, required: true },
      { key: "username", label: "用户名", type: "text", defaultValue: "postgres", placeholder: "postgres", required: true },
      { key: "password", label: "密码", type: "password", defaultValue: "", placeholder: "请输入密码" },
      {
        key: "charset",
        label: "字符集",
        type: "select",
        defaultValue: "utf8",
        options: [
          ["utf8", "utf8"],
          ["gbk", "gbk"],
          ["utf8mb4", "utf8mb4"],
        ],
      },
      { key: "ssl", label: "SSL", type: "toggle", defaultValue: false },
      { key: "defaultDatabase", label: "默认数据库", type: "text", placeholder: "请输入默认数据库" },
      { key: "database", label: "数据库", type: "text", placeholder: "请选择数据库" },
      { key: "schema", label: "数据库模式", type: "text", defaultValue: "public", placeholder: "public" },
      ...dbModeAndSqlFields(),
    ],
  },
  {
    type: "mongodb",
    officialId: "connectors_mongodb",
    label: "MongoDB数据库",
    category: "database",
    categoryLabel: "数据库",
    description: "MongoDB 文档数据库",
    planTier: "free",
    dataCategory: "dynamic",
    defaultName: "新的MongoDB",
    dialogTitle: "连接MongoDB",
    redBoxed: true,
    readOnly: true,
    defaultPort: 27017,
    fields: [
      { key: "host", label: "主机号", type: "text", defaultValue: "localhost", placeholder: "localhost", required: true },
      { key: "port", label: "端口号", type: "number", defaultValue: 27017, required: true },
      { key: "username", label: "用户名", type: "text", defaultValue: "", placeholder: "可选" },
      { key: "password", label: "密码", type: "password", defaultValue: "", placeholder: "可选" },
      { key: "database", label: "数据库", type: "text", placeholder: "请选择数据库", required: true },
      { key: "collection", label: "集合名", type: "text", placeholder: "metrics" },
      { key: "sql", label: "查询条件 JSON (可选)", type: "textarea", placeholder: "{}" },
      { key: "bridgeUrl", label: "代理网关地址 (可选)", type: "text" },
    ],
  },
  {
    type: "oracle",
    officialId: "connectors_oracle",
    label: "Oracle数据库",
    category: "database",
    categoryLabel: "数据库",
    description: "Oracle Database",
    planTier: "free",
    dataCategory: "dynamic",
    defaultName: "新的Oracle",
    dialogTitle: "连接Oracle",
    redBoxed: false,
    readOnly: true,
    defaultPort: 1521,
    fields: proprietaryDbFields(1521),
  },
  {
    type: "dm",
    officialId: "connectors_dm",
    label: "DM8数据库",
    category: "database",
    categoryLabel: "数据库",
    description: "达梦 DM8 数据库",
    planTier: "basic",
    dataCategory: "dynamic",
    defaultName: "新的DM8",
    dialogTitle: "连接DM8",
    redBoxed: false,
    readOnly: true,
    defaultPort: 5236,
    fields: proprietaryDbFields(5236),
  },
  {
    type: "kingbase",
    officialId: "connectors_kingbase",
    label: "Kingbase数据库",
    category: "database",
    categoryLabel: "数据库",
    description: "人大金仓 KingbaseES",
    planTier: "basic",
    dataCategory: "dynamic",
    defaultName: "新的Kingbase",
    dialogTitle: "连接Kingbase",
    redBoxed: false,
    readOnly: true,
    defaultPort: 54321,
    fields: genericDbFields(54321),
  },
  {
    type: "hana",
    officialId: "connectors_hana",
    label: "HANA数据库",
    category: "database",
    categoryLabel: "数据库",
    description: "SAP HANA 数据库",
    planTier: "basic",
    dataCategory: "dynamic",
    defaultName: "新的HANA",
    dialogTitle: "连接HANA",
    redBoxed: false,
    readOnly: true,
    defaultPort: 30015,
    fields: proprietaryDbFields(30015),
  },
  {
    type: "hive",
    officialId: "connectors_hive",
    label: "Hive数据库",
    category: "database",
    categoryLabel: "数据库",
    description: "Apache Hive 数据仓库",
    planTier: "basic",
    dataCategory: "dynamic",
    defaultName: "新的Hive",
    dialogTitle: "连接Hive",
    redBoxed: false,
    readOnly: true,
    defaultPort: 10000,
    fields: proprietaryDbFields(10000),
  },
  {
    type: "mariadb",
    officialId: "connectors_mariadb",
    label: "MariaDB数据库",
    category: "database",
    categoryLabel: "数据库",
    description: "MariaDB 数据库",
    planTier: "basic",
    dataCategory: "dynamic",
    defaultName: "新的MariaDB",
    dialogTitle: "连接MariaDB",
    redBoxed: false,
    readOnly: true,
    defaultPort: 3306,
    fields: genericDbFields(3306),
  },
  {
    type: "oceanbase",
    officialId: "connectors_oceanbase",
    label: "OceanBase数据库",
    category: "database",
    categoryLabel: "数据库",
    description: "OceanBase 分布式数据库",
    planTier: "basic",
    dataCategory: "dynamic",
    defaultName: "新的OceanBase",
    dialogTitle: "连接OceanBase",
    redBoxed: false,
    readOnly: true,
    defaultPort: 2881,
    fields: genericDbFields(2881),
  },
  {
    type: "influxdb",
    officialId: "connectors_influxdb",
    label: "InfluxDB数据库",
    category: "database",
    categoryLabel: "数据库",
    description: "InfluxDB 时序数据库（支持 InfluxDB 3 SQL 与 InfluxDB 2 Flux）",
    planTier: "basic",
    dataCategory: "dynamic",
    defaultName: "新的InfluxDB",
    dialogTitle: "连接InfluxDB",
    redBoxed: true,
    readOnly: true,
    defaultPort: 8086,
    fields: [
      { key: "host", label: "主机号", type: "text", defaultValue: "localhost", placeholder: "http://localhost:8086", required: true },
      { key: "port", label: "端口号", type: "number", defaultValue: 8086 },
      {
        key: "deployment",
        label: "部署",
        type: "select",
        defaultValue: "Cloud",
        options: [
          ["Cloud", "Cloud"],
          ["OSS", "OSS"],
        ],
      },
      {
        key: "influxVersion",
        label: "版本",
        type: "select",
        defaultValue: "InfluxDB 3",
        options: [
          ["InfluxDB 3", "InfluxDB 3"],
          ["InfluxDB 2", "InfluxDB 2"],
        ],
      },
      { key: "token", label: "token", type: "password", defaultValue: "", placeholder: "请输入 API Token", required: true },
      {
        key: "org",
        label: "组织名",
        type: "text",
        defaultValue: "",
        placeholder: "请输入组织名 (Org)",
        conditional: { field: "deployment", equals: "OSS" },
      },
      { key: "database", label: "数据库", type: "text", placeholder: "Database / Bucket" },
      ...dbModeAndSqlFields(),
    ],
  },
  {
    type: "gaussdb",
    officialId: "connectors_gaussdb",
    label: "GaussDB数据库",
    category: "database",
    categoryLabel: "数据库",
    description: "华为 GaussDB 数据库",
    planTier: "basic",
    dataCategory: "dynamic",
    defaultName: "新的GaussDB",
    dialogTitle: "连接GaussDB",
    redBoxed: false,
    readOnly: true,
    defaultPort: 8000,
    fields: genericDbFields(8000),
  },
  {
    type: "shentong",
    officialId: "connectors_oscar",
    label: "神通数据库",
    category: "database",
    categoryLabel: "数据库",
    description: "神舟通用数据库",
    planTier: "basic",
    dataCategory: "dynamic",
    defaultName: "新的神通",
    dialogTitle: "连接神通",
    redBoxed: false,
    readOnly: true,
    defaultPort: 2003,
    fields: proprietaryDbFields(2003),
  },
  {
    type: "starrocks",
    officialId: "connectors_starrocks",
    label: "StarRocks数据库",
    category: "database",
    categoryLabel: "数据库",
    description: "StarRocks 分析型数据库",
    planTier: "basic",
    dataCategory: "dynamic",
    defaultName: "新的StarRocks",
    dialogTitle: "连接StarRocks",
    redBoxed: false,
    readOnly: true,
    defaultPort: 9030,
    fields: genericDbFields(9030),
  },
  {
    type: "presto",
    officialId: "connectors_presto",
    label: "Presto数据库",
    category: "database",
    categoryLabel: "数据库",
    description: "Presto 分布式 SQL 引擎",
    planTier: "basic",
    dataCategory: "dynamic",
    defaultName: "新的Presto",
    dialogTitle: "连接Presto",
    redBoxed: false,
    readOnly: true,
    defaultPort: 8080,
    fields: proprietaryDbFields(8080),
  },
  {
    type: "clickhouse",
    officialId: "connectors_clickhouse",
    label: "ClickHouse数据库",
    category: "database",
    categoryLabel: "数据库",
    description: "ClickHouse 列式数据库（HTTP SQL 接口 :8123）",
    planTier: "basic",
    dataCategory: "dynamic",
    defaultName: "新的ClickHouse",
    dialogTitle: "连接ClickHouse",
    redBoxed: false,
    readOnly: true,
    defaultPort: 8123,
    fields: httpSqlDbFields(8123),
  },
  {
    type: "tidb",
    officialId: "connectors_tidb",
    label: "TiDB数据库",
    category: "database",
    categoryLabel: "数据库",
    description: "TiDB 分布式数据库",
    planTier: "basic",
    dataCategory: "dynamic",
    defaultName: "新的TiDB",
    dialogTitle: "连接TiDB",
    redBoxed: false,
    readOnly: true,
    defaultPort: 4000,
    fields: genericDbFields(4000),
  },
  {
    type: "tdengine",
    officialId: "connectors_tdengine",
    label: "TDengine数据库",
    category: "database",
    categoryLabel: "数据库",
    description: "TDengine 时序数据库（REST /rest/sql 接口 :6041）",
    planTier: "basic",
    dataCategory: "dynamic",
    defaultName: "新的TDengine",
    dialogTitle: "连接TDengine",
    redBoxed: false,
    readOnly: true,
    defaultPort: 6041,
    fields: httpSqlDbFields(6041, [
      { key: "token", label: "Token (可选)", type: "password", placeholder: "Taosd Token (可选)" },
    ]),
  },
  {
    type: "sqlite",
    officialId: "connectors_sqlite",
    label: "SQLite数据库",
    category: "database",
    categoryLabel: "数据库",
    description: "上传 .db 文件并自动解析内部全部数据表",
    planTier: "basic",
    dataCategory: "dynamic",
    defaultName: "新的sqlite数据",
    dialogTitle: "连接sqlite",
    redBoxed: true,
    readOnly: true,
    fields: [
      { key: "filename", label: "SQLite 文件", type: "text", placeholder: "点击 或拖拽添加db文件", accept: ".db", required: true },
      { key: "database", label: "数据库文件路径", type: "text", placeholder: "/data/app.db" },
      { key: "sql", label: "查询语句 (可选)", type: "textarea", placeholder: "SELECT * FROM metrics LIMIT 100" },
      { key: "bridgeUrl", label: "代理网关地址 (可选)", type: "text" },
    ],
  },

  // 其他 (3)
  {
    type: "shanhaibi-manager",
    officialId: "connectors_shanhaibi-manager",
    label: "山海鲸数据管家",
    category: "other",
    categoryLabel: "其他",
    description: "连接山海鲸数据管家私有化数据网关",
    planTier: "free",
    dataCategory: "dynamic",
    defaultName: "新的山海鲸数据管家",
    dialogTitle: "连接山海鲸数据管家",
    redBoxed: false,
    readOnly: true,
    fields: [
      { key: "endpoint", label: "数据管家地址", type: "text", placeholder: "http://127.0.0.1:8090/api/data", required: true },
      { key: "appKey", label: "AppKey", type: "text" },
      { key: "token", label: "访问令牌", type: "password" },
      { key: "datasetId", label: "数据集 ID", type: "text" },
    ],
  },
  {
    type: "washi-iot",
    officialId: "connectors_washi-iot",
    label: "瓦石物联",
    category: "other",
    categoryLabel: "其他",
    description: "接入瓦石物联平台设备与测点实时数据",
    planTier: "free",
    dataCategory: "dynamic",
    defaultName: "新的瓦石物联",
    dialogTitle: "连接瓦石物联",
    redBoxed: false,
    readOnly: true,
    fields: [
      { key: "endpoint", label: "平台地址", type: "text", placeholder: "https://iot.example.com/api/points", required: true },
      { key: "tenantId", label: "租户 ID", type: "text" },
      { key: "token", label: "访问令牌", type: "password" },
      { key: "deviceIds", label: "设备 ID (逗号分隔)", type: "text" },
    ],
  },
  {
    type: "banban-lowcode",
    officialId: "connectors_banban-lowcode",
    label: "斑斑低代码",
    category: "other",
    categoryLabel: "其他",
    description: "接入斑斑低代码平台表单/流程数据视图",
    planTier: "free",
    dataCategory: "dynamic",
    defaultName: "新的斑斑低代码",
    dialogTitle: "连接斑斑低代码",
    redBoxed: false,
    readOnly: true,
    fields: [
      { key: "endpoint", label: "平台接口地址", type: "text", placeholder: "https://lowcode.example.com/api/view", required: true },
      { key: "appId", label: "应用 ID", type: "text" },
      { key: "token", label: "访问令牌", type: "password" },
      { key: "viewId", label: "视图 ID", type: "text" },
    ],
  },
]

const CONNECTOR_MAP = new Map<string, ConnectorMeta>(CONNECTOR_CATALOG.map((item) => [item.type, item]))
const OFFICIAL_ID_MAP = new Map<string, ConnectorMeta>(
  CONNECTOR_CATALOG.map((item) => [item.officialId.toLowerCase(), item]),
)
const CONNECTOR_THUMBNAIL_TYPES = new Set<string>(CONNECTOR_CATALOG.map((item) => item.type))

export function getConnectorMeta(type: DataConnectorType | string | undefined): ConnectorMeta {
  const key = String(type ?? "json").toLowerCase()
  const bare = key.replace(/^connectors_/, "")
  const found = CONNECTOR_MAP.get(key) ?? OFFICIAL_ID_MAP.get(key) ?? CONNECTOR_MAP.get(bare)
  if (found) return found
  if (bare === "static") return CONNECTOR_MAP.get("json")!
  if (bare === "mssql") return CONNECTOR_MAP.get("sqlserver")!
  if (bare === "pgsql" || bare === "postgres") return CONNECTOR_MAP.get("postgresql")!
  if (bare === "post-message") return CONNECTOR_MAP.get("postmessage")!
  if (bare === "apiv2") return CONNECTOR_MAP.get("api")!
  if (bare === "dm8") return CONNECTOR_MAP.get("dm")!
  if (bare === "sap-hana") return CONNECTOR_MAP.get("hana")!
  if (bare === "shentongdb" || bare === "oscar") {
    return CONNECTOR_MAP.get("shentong")!
  }
  if (bare === "doris") {
    return {
      ...CONNECTOR_MAP.get("starrocks")!,
      type: "doris",
      officialId: "connectors_doris",
      label: "Doris数据库",
      description: "Apache Doris 分析型数据库",
      defaultName: "新的Doris",
      dialogTitle: "连接Doris",
      defaultPort: 9030,
      fields: genericDbFields(9030),
    }
  }
  if (bare === "polardb") {
    return {
      ...CONNECTOR_MAP.get("mysql")!,
      type: "polardb",
      officialId: "connectors_polardb",
      label: "PolarDB数据库",
      description: "PolarDB MySQL 兼容分布式数据库",
      defaultName: "新的PolarDB",
      dialogTitle: "连接PolarDB",
      redBoxed: false,
      defaultPort: 3306,
      fields: genericDbFields(3306),
    }
  }
  if (bare === "highgo") {
    return {
      ...CONNECTOR_MAP.get("postgresql")!,
      type: "highgo",
      officialId: "connectors_highgo",
      label: "HighGo数据库",
      description: "瀚高 HighGo PostgreSQL 兼容数据库",
      defaultName: "新的HighGo",
      dialogTitle: "连接HighGo",
      redBoxed: false,
      defaultPort: 5866,
      fields: genericDbFields(5866),
    }
  }
  if (bare === "gbase8s") {
    return {
      ...CONNECTOR_MAP.get("oracle")!,
      type: "gbase8s",
      officialId: "connectors_gbase8s",
      label: "GBase 8s数据库",
      description: "南大通用 GBase 8s 数据库",
      defaultName: "新的GBase 8s",
      dialogTitle: "连接GBase 8s",
      redBoxed: false,
      defaultPort: 9088,
      fields: proprietaryDbFields(9088),
    }
  }
  if (bare === "radium-data" || bare === "shb-data-manager") {
    return CONNECTOR_MAP.get("shanhaibi-manager")!
  }
  if (bare === "wakestone") {
    return CONNECTOR_MAP.get("washi-iot")!
  }
  if (bare === "nocode-data") {
    return CONNECTOR_MAP.get("banban-lowcode")!
  }
  return {
    type: key,
    officialId: `connectors_${key}`,
    label: key.toUpperCase(),
    category: "other",
    categoryLabel: "其他",
    description: `${key} 数据连接器`,
    planTier: "free",
    dataCategory: "dynamic",
    defaultName: key,
    dialogTitle: `连接${key}`,
    redBoxed: false,
    readOnly: true,
    fields: [
      { key: "endpoint", label: "服务地址", type: "text", placeholder: "https://..." },
      { key: "token", label: "令牌 (可选)", type: "password" },
    ],
  }
}

export function isPlatformConnectorType(type: DataConnectorType | string | undefined): boolean {
  const bare = String(type ?? "")
    .trim()
    .toLowerCase()
    .replace(/^connectors_/, "")
  return (
    bare === "shanhaibi-manager" ||
    bare === "shb-data-manager" ||
    bare === "radium-data" ||
    bare === "washi-iot" ||
    bare === "wakestone" ||
    bare === "banban-lowcode" ||
    bare === "nocode-data"
  )
}

export function isHttpSqlConnectorType(type: DataConnectorType | string | undefined): boolean {
  const bare = String(type ?? "")
    .trim()
    .toLowerCase()
    .replace(/^connectors_/, "")
  return bare === "clickhouse" || bare === "tdengine"
}

export function isProprietaryDbConnectorType(type: DataConnectorType | string | undefined): boolean {
  const bare = String(type ?? "")
    .trim()
    .toLowerCase()
    .replace(/^connectors_/, "")
  return (
    bare === "oracle" ||
    bare === "dm" ||
    bare === "dm8" ||
    bare === "hana" ||
    bare === "sap-hana" ||
    bare === "hive" ||
    bare === "shentong" ||
    bare === "shentongdb" ||
    bare === "oscar" ||
    bare === "gbase8s" ||
    bare === "presto"
  )
}

export function getConnectorProtocolBadge(
  type: DataConnectorType | string | undefined,
): { badge: string; kind: "native" | "mysql-wire" | "postgres-wire" | "http-sql" | "proprietary-bridge" | "platform" } {
  const bare = String(type ?? "")
    .trim()
    .toLowerCase()
    .replace(/^connectors_/, "")
  if (isPlatformConnectorType(bare)) {
    return { badge: "HTTP API 平台网关", kind: "platform" }
  }
  if (isHttpSqlConnectorType(bare)) {
    return {
      badge: bare === "tdengine" ? "REST /rest/sql" : "HTTP SQL 接口",
      kind: "http-sql",
    }
  }
  if (isProprietaryDbConnectorType(bare)) {
    return { badge: "HTTP SQL 代理桥接", kind: "proprietary-bridge" }
  }
  if (
    bare === "mariadb" ||
    bare === "tidb" ||
    bare === "oceanbase" ||
    bare === "starrocks" ||
    bare === "doris" ||
    bare === "polardb"
  ) {
    return { badge: "MySQL 协议兼容", kind: "mysql-wire" }
  }
  if (bare === "kingbase" || bare === "gaussdb" || bare === "highgo") {
    return { badge: "PostgreSQL 协议兼容", kind: "postgres-wire" }
  }
  return { badge: "原生 DTDF 驱动", kind: "native" }
}

export function getConnectorByOfficialId(officialId: string): ConnectorMeta | undefined {
  return OFFICIAL_ID_MAP.get(officialId.trim().toLowerCase())
}

export function getConnectorThumbnailUrl(
  type: DataConnectorType | string | undefined,
): string | null {
  const meta = getConnectorMeta(type)
  return CONNECTOR_THUMBNAIL_TYPES.has(meta.type)
    ? `/data-source-thumbs/${meta.type}.webp`
    : null
}

export function getRedBoxedConnectors(): readonly ConnectorMeta[] {
  return CONNECTOR_CATALOG.filter((item) => item.redBoxed)
}

export function getSourceDataCategory(
  sourceOrType: Pick<DataSourceDef, "type" | "connectorType" | "dataCategory"> | DataConnectorType | string,
): ConnectorDataCategory {
  if (typeof sourceOrType === "string") {
    return getConnectorMeta(sourceOrType).dataCategory
  }
  if (sourceOrType.dataCategory === "static" || sourceOrType.dataCategory === "dynamic") {
    return sourceOrType.dataCategory
  }
  return getConnectorMeta(sourceOrType.connectorType ?? sourceOrType.type).dataCategory
}

export const REFRESH_FREQUENCY_OPTIONS: readonly { id: string; label: string; intervalSec: number }[] = [
  { id: "none", label: "不刷新", intervalSec: 0 },
  { id: "1s", label: "每秒", intervalSec: 1 },
  { id: "10s", label: "每 10 秒", intervalSec: 10 },
  { id: "1m", label: "每分钟", intervalSec: 60 },
  { id: "1h", label: "每小时", intervalSec: 3600 },
  { id: "3h", label: "每 3 小时", intervalSec: 10800 },
  { id: "1d", label: "每天", intervalSec: 86400 },
  { id: "custom", label: "自定义", intervalSec: 30 },
]

export function resolveRefreshIntervalSec(source: Pick<DataSourceDef, "refreshSec" | "refreshPolicy">): number {
  const policy: DataRefreshPolicy | undefined = source.refreshPolicy
  if (policy) {
    if (policy.enabled === false || policy.mode === "none") return 0
    if (policy.mode === "custom" && typeof policy.customSec === "number" && Number.isFinite(policy.customSec)) {
      return Math.max(0, Math.round(policy.customSec))
    }
    if (policy.mode === "preset" && policy.presetId) {
      const preset = REFRESH_FREQUENCY_OPTIONS.find((item) => item.id === policy.presetId)
      if (preset) return preset.intervalSec
    }
    if (typeof policy.intervalSec === "number" && Number.isFinite(policy.intervalSec)) {
      return Math.max(0, Math.round(policy.intervalSec))
    }
  }
  if (typeof source.refreshSec === "number" && Number.isFinite(source.refreshSec)) {
    return Math.max(0, Math.round(source.refreshSec))
  }
  return 0
}

export function resolveTableRefreshIntervalSec(
  source: Pick<DataSourceDef, "refreshSec" | "refreshPolicy">,
  table?: Pick<DataTableDef, "refreshPolicy">,
): number {
  const policy = table?.refreshPolicy
  if (!policy || policy.mode === "follow_source") {
    return resolveRefreshIntervalSec(source)
  }
  if (policy.enabled === false || policy.mode === "none") {
    return 0
  }
  if (policy.mode === "custom" && typeof policy.customSec === "number" && Number.isFinite(policy.customSec)) {
    return Math.max(0, Math.round(policy.customSec))
  }
  if (policy.mode === "preset" && policy.presetId) {
    const preset = REFRESH_FREQUENCY_OPTIONS.find((item) => item.id === policy.presetId)
    if (preset) return preset.intervalSec
  }
  if (typeof policy.intervalSec === "number" && Number.isFinite(policy.intervalSec)) {
    return Math.max(0, Math.round(policy.intervalSec))
  }
  return resolveRefreshIntervalSec(source)
}

function canonicalizeFingerprintValue(value: unknown): unknown {
  if (value === undefined) return undefined
  if (value === null || typeof value === "string" || typeof value === "number" || typeof value === "boolean") {
    return value
  }
  if (value instanceof Uint8Array) {
    const head = Array.from(value.subarray(0, 16))
    const tail = Array.from(value.subarray(Math.max(0, value.byteLength - 16)))
    return { __bytesLen: value.byteLength, head, tail }
  }
  if (Array.isArray(value)) {
    return value.map((item) => canonicalizeFingerprintValue(item))
  }
  if (typeof value === "object") {
    const out: Record<string, unknown> = {}
    const rec = value as Record<string, unknown>
    for (const key of Object.keys(rec).sort()) {
      const normalized = canonicalizeFingerprintValue(rec[key])
      if (normalized !== undefined) {
        out[key] = normalized
      }
    }
    return out
  }
  return String(value)
}

export function computeDataSourceConfigFingerprint(ds: DataSourceDef): string {
  const cfg = (ds.config ?? {}) as Record<string, unknown>
  const dsExtra = ds as Record<string, unknown>
  const normalizedTables = (ds.tables ?? []).map((t) => ({
    id: t.id,
    name: t.name,
    jsonPath: t.jsonPath ?? "",
    eventName: t.eventName ?? "",
    eventParams: t.eventParams ?? "",
    sql: t.sql ?? "",
    maxRows: t.maxRows ?? null,
    columns: t.columns ?? [],
    fieldMappings: t.fieldMappings ?? [],
    columnTypes: t.columnTypes ?? {},
    columnSchemas: t.columnSchemas ?? [],
  }))

  const fingerprintObject = {
    id: ds.id,
    type: ds.type,
    connectorType: String(ds.connectorType ?? ds.type ?? "").toLowerCase(),
    endpoint: ds.endpoint ?? "",
    method: String(ds.method || "GET").toUpperCase(),
    query: ds.query ?? {},
    params: dsExtra.params ?? cfg.params ?? {},
    headers: ds.headers ?? {},
    variables: ds.variables ?? {},
    auth: ds.auth ?? { type: "none" },
    bodyMode: ds.bodyMode ?? "none",
    rawBodyFormat: ds.rawBodyFormat ?? "JSON",
    body: ds.body ?? null,
    signingKey: ds.signingKey ?? cfg.signingKey ?? "",
    preScript: ds.preScript ?? "",
    postScript: ds.postScript ?? "",
    parseMode: ds.parseMode ?? "auto",
    jsonPath: ds.jsonPath ?? "$",
    filePath: ds.filePath ?? "",
    fileName: cfg.filename ?? cfg.fileName ?? "",
    sheetName: cfg.sheetName ?? "",
    delimiter: cfg.delimiter ?? ",",
    headerRow: cfg.headerRow ?? true,
    contentText: cfg.contentText ?? "",
    contentBase64: cfg.contentBase64 ?? "",
    contentBytes: cfg.contentBytes ?? null,
    sqliteBytes: cfg.sqliteBytes ?? null,
    dbConfig: {
      host: cfg.host ?? "",
      port: cfg.port ?? "",
      username: cfg.username ?? "",
      password: cfg.password ?? "",
      database: cfg.database ?? "",
      defaultDatabase: cfg.defaultDatabase ?? "",
      schema: cfg.schema ?? "",
      charset: cfg.charset ?? "",
      ssl: Boolean(cfg.ssl),
      trustServerCertificate: Boolean(cfg.trustServerCertificate),
      serverVersion: cfg.serverVersion ?? "",
      deployment: cfg.deployment ?? "",
      influxVersion: cfg.influxVersion ?? "",
      org: cfg.org ?? "",
      token: cfg.token ?? "",
      mode: cfg.mode ?? "",
      sql: cfg.sql ?? "",
      selectedTables: cfg.selectedTables ?? [],
      bridgeUrl: cfg.bridgeUrl ?? "",
      collection: cfg.collection ?? "",
      endpoint: cfg.endpoint ?? "",
    },
    platformConfig: {
      endpoint: cfg.endpoint ?? "",
      apiPath: cfg.apiPath ?? "",
      appKey: cfg.appKey ?? "",
      appId: cfg.appId ?? "",
      tenantId: cfg.tenantId ?? "",
      datasetId: cfg.datasetId ?? "",
      viewId: cfg.viewId ?? "",
      deviceIds: cfg.deviceIds ?? "",
      authMethod: cfg.authMethod ?? "",
      authHeaderName: cfg.authHeaderName ?? "",
      timeoutMs: cfg.timeoutMs ?? null,
    },
    wsMode: cfg.wsMode ?? "",
    protocol: cfg.protocol ?? "",
    protocols: cfg.protocols ?? "",
    wsEvent: cfg.wsEvent ?? "",
    wsParams: cfg.wsParams ?? "",
    webhookChannel: cfg.channel ?? cfg.webhookChannel ?? "",
    webhookProjectId: cfg.projectId ?? "",
    webhookUpdateMode: cfg.streamMode ?? cfg.webhookUpdateMode ?? "",
    webhookMaxRows: cfg.maxRows ?? cfg.webhookMaxRows ?? null,
    linkId: cfg.linkId ?? "",
    origin: cfg.origin ?? "",
    messageType: cfg.messageType ?? "",
    postMessageUpdateMode: cfg.postMessageUpdateMode ?? cfg.streamMode ?? "",
    postMessageMaxRows: cfg.postMessageMaxRows ?? cfg.maxRows ?? null,
    extraFields: cfg.extraFields ?? [],
    tableExtraFields: cfg.tableExtraFields ?? {},
    columnSchemas: ds.columnSchemas ?? [],
    tables: normalizedTables,
  }

  return JSON.stringify(canonicalizeFingerprintValue(fingerprintObject))
}
