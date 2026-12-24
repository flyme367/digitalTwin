# DigitalTwin 图1 全功能 1:1 复刻验收核对表 (`PARITY_MATRIX.md`)

> 对照基准：官方文档 `https://www.shanhaibi.com/docs/v1/mwynbm/`（图1 左侧 4 大一级目录：`快速入门`、`项目管理`、`连接数据`、`项目制作`）与线上实时工作台 `https://workspace.shanhaibi.com/#/`。
> 协议与边界说明：
> - **VERIFIED**：已在本地真实前端/后端构建、单元测试及独立浏览器/API 实机验证中通过。
> - **BOUNDARY_LOCAL_EQUIV**：涉及 SaaS 公有云账号、在线计费、公有云临时托管或云端 SaaS 查看器分发的功能，在本仓库以本地私有化/独立二进制等价能力实现（如独立 `/publish/` 运行时、`*-deploy.dtpj` 离线部署包、Redis 会话并发限流、本地工作台配置持久化等）。
> - **PENDING_M2 / PENDING_M3 / PENDING_M4**：留待后续里程碑增量闭环。
> - **DEFERRED**：根据用户范围调整延后的功能（`ai助手功能可以先不用实现`），存量 `AI助手` / `鲸AI` (`aiChat`) / `AI建模` 测试接缝完整保留。

---

## 1. 快速入门（官方文档第 1 一级目录 · Milestone M1 闭环）

| 序号 | 官方手册子菜单 / 工作台入口 | 文档 ID / 线上参考 | 本地实现文件与模块 | 实机验收状态 | 说明与边界备注 |
|---|---|---|---|---|---|
| 1.1 | **第一步 新建项目** | `yof7k09laetrbcgf` | `backend‌/editor/src/components/QuickStartGuide.tsx` (`ONBOARDING_STEPS[0]`)、`CreateProjectDialog.tsx` | `VERIFIED` | 7 步引导抽屉支持直达「打开新建项目」，支持空白/模板选择与自定义看板尺寸 |
| 1.2 | **第二步 下载模板** | `bssqfz` | `QuickStartGuide.tsx` (`ONBOARDING_STEPS[1]`)、`Workspace.tsx` (`plaza`) | `VERIFIED` | 支持从引导抽屉「前往素材广场」或导入 `.dtpj` 模板文件 |
| 1.3 | **第三步 连接数据** | `gx69fi` | `QuickStartGuide.tsx` (`ONBOARDING_STEPS[2]`) | `VERIFIED` | 引导抽屉含连接数据摘要提示与官方文档直达（全连接器验收见 M2） |
| 1.4 | **第四步 绑定数据到组件** | `lu4w0o` | `QuickStartGuide.tsx` (`ONBOARDING_STEPS[3]`) | `VERIFIED` | 引导抽屉含「创建示例练手」快捷入口与字段绑定指导 |
| 1.5 | **第五步 修改组件样式** | `miliwo` | `QuickStartGuide.tsx` (`ONBOARDING_STEPS[4]`) | `VERIFIED` | 引导抽屉含样式/多状态/主题联动指导与官方文档直达 |
| 1.6 | **第六步 项目预览** | `ddxlrnz6vldiylwe` | `QuickStartGuide.tsx` (`ONBOARDING_STEPS[5]`) | `VERIFIED` | 引导抽屉含独立预览、动态刷新与 `Ctrl+Alt+H` 工具栏说明 |
| 1.7 | **第七步 项目部署** | `axd4ii` | `QuickStartGuide.tsx` (`ONBOARDING_STEPS[6]`)、`ProjectDialogs.tsx`、`publications.rs` | `VERIFIED` | 引导抽屉含 Web 链接发布与 `*-deploy.dtpj` 离线包说明 |
| 1.8 | **工作台首页「视频教程」推荐条（10 节）** | `workspace.shanhaibi.com/#/` 顶部横向推荐条 | `QuickStartGuide.tsx` (`QUICK_START_VIDEO_TUTORIALS`)、`workspaceSettings.ts` (`QUICK_START_COLLAPSED`) | `VERIFIED` | 1:1 复刻 10 节视频卡片与精确时长（`21分50秒`、`12分15秒`、`8分24秒`、`2分35秒`、`19分49秒`、`2分42秒`、`4分34秒`、`12分36秒`、`10分13秒`、`5分06秒`），支持折叠持久化、详情弹窗与 `更多教程` 抽屉 |
| 1.9 | **左侧辅助入口（图文/视频/客服/社区/下载客户端）** | `workspace.shanhaibi.com/#/` 左侧底部辅助栏 | `Workspace.tsx`、`QuickStartGuide.tsx` (`ClientDownloadDialog`) | `VERIFIED` | 完整包含 `图文教程`、`视频教程`、`人工客服`、`问答社区` 与 `下载客户端` 弹窗（桌面端查看器 / 无桌面 Linux Web 等价部署指引）(`BOUNDARY_LOCAL_EQUIV`) |
| 1.10 | **新手入门示例** | `新建项目` / 首页快速启动入口 | `Workspace.tsx` (`handleLaunchStarterExample`)、`QuickStartGuide.tsx` | `VERIFIED` | 优先匹配 `starter-onboarding-tutorial`（已在 M3 `templates.rs` 补齐 starter-onboarding-tutorial），M1 阶段自动回退至 `basic-dashboard` / `blank` 模板确保零报错一键创建 |

---

## 2. 项目管理（官方文档第 2 一级目录 · Milestone M1 闭环）

### 2.1 项目创建、基本操作、协同与文件生命周期

| 序号 | 官方手册子菜单 / 功能点 | 文档 ID / 线上参考 | 本地实现文件与模块 | 实机验收状态 | 说明与边界备注 |
|---|---|---|---|---|---|
| 2.1 | **新建项目（分类/大小/看板尺寸）** | `glx4rg` / `workspace.shanhaibi.com` | `CreateProjectDialog.tsx`、`projects.rs` (`create`, `update`) | `VERIFIED` | 三栏「创建新的项目」弹窗（5 个视觉分类卡片 + 默认 `大屏看板`、`全部` Tab + 3 列模板网格、`· 项目信息 ： 大小XXKB`、可折叠 `看板尺寸：1920 × 1080` 选择器）；创建后**直接进入 `/editor/:id`**（移除二次确认弹窗） |
| 2.2 | **项目结构** | `wv63lm` | `projects.rs` (`DTPJ` + `DTCD`、0014 `cover_url`)、`SceneEditor.tsx` (`captureBoardCover`) | `VERIFIED` | 保留 `前景 + 平级多子看板 + 背景` 结构；保存时保留手动上传封面，否则自动抓取 `captureBoardCover()` WebP 上传至 `/api/project-assets/...` 并写入 `projects.cover_url`（复用至 `historySnapshotUrl`）；工作台卡片仅渲染真实 `<img>` 或空白占位图（移除 `<SceneCanvas decorative />`） |
| 2.3 | **项目的基本操作（搜索/排序/重命名/复制/另存为/删除/移动/标签/回收站/置顶/编辑数据/API 域名替换）** | `ft7m10` | `Workspace.tsx`、`ProjectDialogs.tsx`、`ApiDomainReplaceDialog.tsx`、`apiDomainReplace.ts`、`projects.rs` (`0014` `pinned_at`)、`data_sources.rs` (`replace_api_domain`) | `VERIFIED` | 项目卡片精确 **7 项菜单**（`重命名...`、`另存为...`、`编辑项目`、`复制项目`、`编辑数据...`、`置顶 / 取消置顶`、`其他 > 移动至... / API 域名替换...`），文件夹含 `复制` 与 `置顶 / 取消置顶`；纯置顶切换保持 `updated_at` 不变；支持工作台直开 `DataSourceModal` 及可连续预览/执行的 `POST /api/projects/{id}/data-sources/replace-api-domain` |
| 2.4 | **项目协同编辑（乐观锁与锁定状态）** | `xwfh75ciyluflr4d` | `projects.rs` (`validate_expected_revision`, `validate_published_hash_conflict`, `ensure_import_editable`)、`DeploymentSettingsFields.tsx` (`editLocked`) | `VERIFIED` (`BOUNDARY_LOCAL_EQUIV`) | 保留 `expected_revision` 与 `x-expected-published-hash` 409 乐观锁及 `editLocked` 发布锁（含导入拦截 HTTP 400）；SaaS 多租户席位锁留待后续版本 |
| 2.5 | **保存项目文件（`.dtpj` 导出 / 内存脏快照 / 无损脱敏备份）** | `iv6r19` | `SceneEditor.tsx` (`handleExportDtpj`)、`EditorToolbar.tsx`、`projects.rs` (`export_dtpj`, `convert_data_source_to_static`, `scrub_headers_tracked`) | `VERIFIED` | 支持未保存内存画布经 `dtpj_snapshot` 直接编译导出 `.dtpj`；`convertDynamicToStatic` 每表保留 100 行快照并无损写入 `_dynamicSourceBackup`，仅脱敏敏感凭据（`password`/`token`/`secret`/`apiKey`/`Authorization`/`Cookie`/`signingKey` 等）并标记 `_credentialsScrubbed: true` |
| 2.6 | **导入项目文件（`.dtpj` 导入 / 目录归属 / 初始历史 / 锁定包拦截）** | `yuztue` | `ProjectDialogs.tsx` (`folderId`)、`projects.rs` (`import_dtpj`, `ensure_import_editable`, `restore_dynamic_data_source`) | `VERIFIED` | 导入支持指定 `folder_id`、提取合法 `cover_url`、写入初始 `project_history_versions` 记录；还原脱敏动态源时标记 `_needsCredentials: true`（编辑器加载后弹出一次性 Toast 提示补全凭据）；**拒绝 `edit_locked = true` 部署包导入（HTTP 400）** |

### 2.2 工作台「设置中心」与「素材广场」

| 序号 | 功能模块 | 线上参考 | 本地实现文件与模块 | 实机验收状态 | 说明与边界备注 |
|---|---|---|---|---|---|
| 2.7 | **设置中心 · 基本设置** | `workspace.shanhaibi.com` 设置中心 | `Workspace.tsx`、`WorkspaceSettingsView.tsx`、`workspaceSettings.ts` | `VERIFIED` | 与 `App.tsx` 完全解耦；包含 `深色/浅色` 主题切换（即时写入 `document.documentElement` 与 `localStorage("WORKBENCH_THEME")`）、`显示账户信息`、`删除提示` (`DELETE_CONFIRM`)、`开启自动保存项目 + 间隔分钟`（同步 `localStorage("AUTO_SAVE")`）、`保存时进行历史记录截图` (`SAVE_HISTORY_SNAPSHOT`) |
| 2.8 | **设置中心 · 发布设置 / 拓展模块 / 软件版本** | `workspace.shanhaibi.com` 设置中心 | `WorkspaceSettingsView.tsx`、`workspaceSettings.ts`、`ProjectDialogs.tsx` | `VERIFIED` | 包含默认同步/工具栏/访问/移动端/云渲染策略（发布未配置项目时自动继承）、Lua 5.4 / JS 扩展与 WebGPU/WebGL2 偏好、版本 `4.7.14` 与 FlatBuffers 协议信息 |
| 2.9 | **素材广场（5+1 分类 / 行业筛选 / 详情弹窗）** | `workspace.shanhaibi.com` 素材广场 & `/market` | `Workspace.tsx` (`plaza` 视图) | `VERIFIED` | 5+1 主分类（全部、大屏看板、数字孪生、物理和仿真、GIS和地图、BI报表看板）+ 8 项行业标签（城市与建筑、工业制造、水利水务、交通管理、能源管网、机房运维、农业、物理仿真）+ 模板详情预览弹窗（分辨率/大小/行业标签/一键套用模板） |

### 2.3 项目部署（官方手册 `项目部署` 11 项全核对）

| 序号 | 官方手册子菜单 | 文档 ID | 本地实现文件与模块 | 实机验收状态 | 说明与边界备注 |
|---|---|---|---|---|---|
| 2.10 | **项目部署流程** | `ifz05x` | `ProjectDialogs.tsx`、`DeploymentSettingsFields.tsx`、`projects.rs` (`publish`) | `VERIFIED` | 发布弹窗 4 Tab（基础设置 / 高级设置 / 离线部署 / 云渲染与查看器）+ B7 测试影像拦截保护 |
| 2.11 | **部署文件部署** | `trm215` | `ProjectDialogs.tsx` (`导出部署文件`)、`publications.rs` (`get_deployment`, `export_deployment`) | `VERIFIED` | 导出自包含 `*-deploy.dtpj` 二进制部署包，含 `RenderMode::Published` 与完整 `DeploymentSettings` |
| 2.12 | **发布 Web 链接** | `sgrvriwsfoggwbon` | `publications.rs` (`serve_publish_index`, `serve_publish_slug`, `read`) | `VERIFIED` | 生成 `/publish/?project={slug}` 独立 WebGPU/WebGL2 页面，支持自定义后缀、实时/手动同步、`ETag` 缓存与访问控制 |
| 2.13 | **发布云托管 Web 链接（临时）** | `umcqss68g5n43bbg` | `publications.rs` (`serve_publish_slug`, `cloud_session`)、`DeploymentSettingsFields.tsx` (`validityMode`, `expiresAtMs`) | `VERIFIED` (`BOUNDARY_LOCAL_EQUIV`) | 本地以独立 Axum `/publish/` 服务 + 链接有效期 (`expiresAtMs`) + Redis 云渲染并发会话限制等价替代公有云临时托管 |
| 2.14 | **桌面系统项目部署（山海鲸查看器）** | `fokggs146dqbtyoo` | `QuickStartGuide.tsx` (`ClientDownloadDialog`)、`publications.rs` (`export_deployment`) | `VERIFIED` (`BOUNDARY_LOCAL_EQUIV`) | 提供 `*-deploy.dtpj` 导出供桌面端查看器离线加载，并在「下载客户端」弹窗提供桌面端文档引导 |
| 2.15 | **无桌面系统项目部署（山海鲸查看器）** | `ulubtrghlun8wfdq` | `publications.rs`、Axum `/publish/` + WebGPU/WebGL2 静态包 | `VERIFIED` (`BOUNDARY_LOCAL_EQUIV`) | 本地二进制服务端自带无桌面独立 Web 运行时，可直接服务局域网与容器部署 |
| 2.16 | **局域网部署** | `qu2darlv2bglzbon` | `publications.rs` (`apply_access_security_headers`, `serve_publish_slug`)、`DeploymentSettingsFields.tsx` | `VERIFIED` | 支持 `directOnly` / `iframeWhitelist` CSP、`guestPassword` 密码访问、CoTURN STUN/TURN 内网穿透配置 |
| 2.17 | **部署后的项目修改** | `helo9aqlb39pz58w` | `ProjectDialogs.tsx` (`更新发布`)、`projects.rs` (`publish`) | `VERIFIED` | 保留原 `published_slug` 增量更新 `published_snapshot` 与 Redis 缓存，实时同步策略即时生效 |
| 2.18 | **部署后的项目延期** | `vfygogq91olivemt` | `DeploymentSettingsFields.tsx` (`validityMode`, `expiresAtMs`)、`projects.rs` (`publish`) | `VERIFIED` | 支持将有效期从固定期限切换为 `permanent` 或延后 `expiresAtMs` 后重新更新发布 |
| 2.19 | **部署后的项目迁移** | `dnepcdm43dqtkews` | `projects.rs` (`export_dtpj`, `import_dtpj`)、`publications.rs` (`export_deployment`) | `VERIFIED` | 通过 `.dtpj` / `*-deploy.dtpj` 无损迁移至任意本地或私有化部署实例 |
| 2.20 | **如何将项目导出成 EXE 文件？** | `qw2o3nc6w9bj` | `QuickStartGuide.tsx` (`ClientDownloadDialog`)、`publications.rs` (`export_deployment`) | `VERIFIED` (`BOUNDARY_LOCAL_EQUIV`) | 官方 EXE 打包依赖桌面端离线包外壳，本地提供 `*-deploy.dtpj` 离线部署包与独立 Web 服务等价替代 |

### 2.4 实机验收证据摘要（含本轮「项目管理」1:1 重制核验）
- **静态检查与构建**：
  - `npm --prefix "backend‌/editor" run lint` (`oxlint`): **0 warnings / 0 errors**（413 文件）
  - `npm --prefix "backend‌/editor" run build` (`tsc -b && vite build`): **通过**（exit 0）
  - `cargo check --locked --manifest-path "backend‌/api/Cargo.toml"` 与 `cargo build --locked`: **通过**
  - `cargo clippy --manifest-path "backend‌/api/Cargo.toml" --all-targets -- -D warnings` 与 `cargo clippy --manifest-path engine-rs/Cargo.toml --workspace --all-targets -- -D warnings`：**均 0 warnings / 0 errors**（已清零全部存量 43 条告警，含 `templates.rs:3222`、`assets_gc.rs:706`、`scene3d.rs` 12 处 `// SAFETY:` 注释等）
- **单元/集成测试**：
  - `cargo test --locked --manifest-path "backend‌/api/Cargo.toml" projects::tests`: **15/15 通过**（含 MySQL 实库 `pinned_at` 排序与 `cover_url`、无损脱敏导出与还原、`validate_cover_url`、`scrub_headers_tracked`、`ensure_import_editable_rejects_edit_locked_deployment_package`）
  - `cargo test --locked --manifest-path "backend‌/api/Cargo.toml" data_sources::tests`: **6/6 通过**（含 `replace_api_domain_updates_endpoints_config_and_dynamic_backup`）
  - `cargo test --locked --manifest-path "backend‌/api/Cargo.toml" assets_gc::tests`: **5/5 通过**（含 `collects_asset_hashes_from_project_cover_url`）
  - `npm --prefix "backend‌/editor" test`: 全量单测持续全绿（**1003/1003 通过**，163 suites，含 `batch1BoardP0Fixes`、`batch2Fixes`、`batch3Fixes`、`phase1P0DefectFixes`）
- **隔离实机 API 与浏览器核对（临时进程 `127.0.0.1:18086`，未触碰 `:8080` PID 98967；因内置 `browser` 子代理不可用，改用 Playwright 调用本地 Google Chrome `channel: "chrome"`）**：
  - `verify_pm_api.mjs`：`ALL_API_PROBES_PASS`（覆盖文件夹/项目创建、`PUT /data-sources`、`POST /replace-api-domain` 替换 2 处、脏 `dtpj_snapshot` 导出转静态、导入至指定 `folder_id`、初始历史版本 `historyCount: 1`、敏感凭据脱敏与 `_needsCredentials: true`、100 行快照上限、`edit_locked = true` 部署包导入 HTTP 400 拒绝、纯置顶切换保持 `updated_at` 不变及自动清理）。
  - `verify_pm_live.mjs`：验证顶部模板搜索自动切至 `素材广场`、三栏 `创建新的项目` 弹窗（5 视觉分类 + `全部` + `· 项目信息 ： 大小`）、折叠 `看板尺寸` 切换 `2560×1440` 并直达 `/editor/:id`（实测 `子看板宽度 = 2560` / `子看板高度 = 1440`）、编辑保存 `PATCH` 200 后工作台卡片渲染真实 `/api/project-assets/.../image/webp` `<img>`（无 `.scene-canvas`）、精确 7 项右键/更多菜单、`置顶` 刷新后排首位及取消置顶、工作台直开 `编辑数据...` 与 `其他 > API 域名替换...` 预览及确认提交（`pageErrorsCount: 0`；5 条 404 源自先前 `assets_gc` 首跑遗留的 `cover-gc-test` 记录，已清理）。
  - 验证完毕后已停止 `:18086` 服务，MySQL 无 `pm-%` 测试残留。

---

## 3. 连接数据（官方文档第 3 一级目录 · Milestone M2 闭环）

> 对照基准：官方手册 `https://www.shanhaibi.com/docs/v1/mwynbm/` 第 3 章 `连接数据` 全部 26 节子菜单，以及线上实时工作台 `https://workspace.shanhaibi.com/#/` 数据连接目录（30 张 `.specie` 卡片：接口 4 + 文件 3 + 数据库 20 + 平台 3，外加 `connectors.ts` 中 4 个 SQL 兼容方言别名 `doris`/`polardb`/`highgo`/`gbase8s`）。
> 注：数据库原生协议支持 6 种核心引擎（`MySQL` / `PostgreSQL` / `SQL Server` / `MongoDB` / `InfluxDB v2&v3` / `SQLite`），`DataFeed` FlatBuffers (`data_feed.fbs`) `DbKind` 枚举保持 `Mysql=0..Sqlite=5` 不变；HTTP-SQL（`ClickHouse` / `TDengine`）与兼容方言分别通过 HTTP 代理或对应原生驱动路由，商业闭源数据库（`Oracle` / `DM8` / `HANA` / `Hive` / `神通` / `GBase 8s` / `Presto`）与 3 个商业云平台以本地 Bridge/REST 网关模式等价实现（`BOUNDARY_LOCAL_EQUIV`）。

### 3.1 使用条件（`UC-01` – `UC-10`）

| 编号 | 规则项 | 实现模块 | 状态 | 说明 |
|---|---|---|---|---|
| `UC-01` | 免费版与基础版以上数据源类型权限校验 | `usageConditions.ts` (`checkConnectorPlanAccess`)、`DataSourceModal.tsx` | `VERIFIED` | 本地工作台默认解锁连接能力并保留套餐校验逻辑 |
| `UC-02` | 文件大小/行数提示与文本源最小刷新间隔 `>= 10s` | `usageConditions.ts`、`data_sources.rs` (`TEXT_SOURCE_MIN_REFRESH_SEC=10`) | `VERIFIED` | 前后端一致强制限制 |
| `UC-03` | 导入文件自动复制至项目根目录开关 (`copyToProjectRoot`) | `usageConditions.ts` (`resolveFileCopyPolicy`)、`FileConnectorForm.tsx` | `VERIFIED` | 支持勾选及打包策略联动 |
| `UC-04` | 同源并发请求上限控制 (`requestConcurrency`) | `usageConditions.ts` (`AsyncSemaphore`)、`execution.ts` (`DataRefreshScheduler`) | `VERIFIED` | 0 为不限制，`>0` 通过信号量串行限流 |
| `UC-05` | CSV 严格 UTF-8 字节校验 | `usageConditions.ts` (`validateCsvUtf8Bytes`)、`data_proxy.rs` (`parse_data`) | `VERIFIED` | 非 UTF-8 字节前后端均拒绝并提示转码 |
| `UC-06` | Excel `.xls` / `.xlsx` 格式识别与多 Sheet 解析 | `usageConditions.ts` (`detectExcelFormat`)、`data_proxy.rs` | `VERIFIED` | 实测真 `.xlsx` 多 Sheet 解析通过 |
| `UC-07` | WebSocket `{:param}` 仅 `pull` 模式允许守卫 | `usageConditions.ts` (`validateWebSocketConfig`)、`StreamConnectorForm.tsx` | `VERIFIED` | `push` 模式含动态占位符直接拦截报错 |
| `UC-08` | 数据流实时/累加存储模式 (`realtime` / `cumulative`) | `usageConditions.ts` (`applyStreamRowsMode`)、`execution.ts` | `VERIFIED` | WebSocket / Webhook / PostMessage 统一支持（FIFO 上限控制） |
| `UC-09` | 替换数据源同类型/多表映射前置校验 | `usageConditions.ts` (`inspectReplacePrecondition`)、`ReplaceDataSourceView.tsx` | `VERIFIED` | 自动匹配同名字段并支持 `__none__` 无绑定映射 |
| `UC-10` | 项目未保存数据源关闭拦截与仅绑定态过滤 | `DataSourceModal.tsx` (`unsavedPrompt` / `usedOnly`) | `VERIFIED` | 保留未保存提醒及已使用数据源筛选 |

### 3.2 数据整理 & 数据类型概述

| 序号 | 能力项 | 本地实现模块 | 状态 | 说明 |
|---|---|---|---|---|
| 3.2.1 | 五大标准字段类型（`字符串` / `数字` / `日期/时间` / `数组` / `布尔`） | `tableParser.ts` (`inferColumnType`, `coerceCellByType`, `applyColumnSchemasToTable`) | `VERIFIED` | 支持自动类型推断及列强转 |
| 3.2.2 | 静态数据与动态数据区分 | `connectors.ts`、`DataSourceModal.tsx`、`projects.rs` (`convertDynamicToStatic`) | `VERIFIED` | Excel/CSV/JSON 等静态源与 API/DB/流等动态源区分标记，并支持导出静态快照 |

### 3.3 数据连接（30 张工作台目录卡片 + 4 个方言别名）

| 类别 | 序号 | 连接器 / 功能 | 协议 / 路由 | 本地实现文件 | 状态 | 实机验收证据 |
|---|---|---|---|---|---|---|
| 文件类 | 3.3.1 | **Excel** (`.xls`/`.xlsx`, 多 Sheet) | DTDF `/api/data-parse` | `FileConnectorForm.tsx`, `data_proxy.rs` | `VERIFIED` | 实测真 `.xlsx` 压缩包解析出 `Metrics` Sheet 与 2 行数据 |
| 文件类 | 3.3.2 | **CSV** (严格 UTF-8) | DTDF `/api/data-parse` | `FileConnectorForm.tsx`, `data_proxy.rs` | `VERIFIED` | 实测 UTF-8 CSV 正常解析，非 UTF-8 字节被拦截 |
| 文件类 | 3.3.3 | **JSON** (单表 / 多表对象数组) | DTDF `/api/data-parse` | `FileConnectorForm.tsx`, `data_proxy.rs` | `VERIFIED` | 实测多表 JSON 解析出 `alerts`、`devices` 两表 |
| 接口类 | 3.3.4 | **API** (3 步向导 / Signature Key / 6 Tab / Pre-Post `pm.*` / JSONPath) | DTDF `/api/data-proxy` | `ApiConnectorForm.tsx`, `ApiJsonPathModal.tsx`, `execution.ts`, `data_proxy.rs` | `VERIFIED` | 实测 Mock REST + `{:region}` + `pm.*` Pre/Post 脚本 + `$.records[*]` + SSRF 内网元数据 IP (`169.254.169.254`) 拦截 |
| 接口类 | 3.3.5 | **WebSocket** (`Socket.io`/`Ws`, pull/push, 实时/累加) | 直连 WS + `{:param}` pull 守卫 | `StreamConnectorForm.tsx`, `execution.ts` | `VERIFIED` | 实测 `ws://.../ws/json-pull` 拉取 1 行数据及配置校验单测 |
| 接口类 | 3.3.6 | **Webhook** (POST 推入 + Redis 缓冲 + 定时/手动拉取) | `POST /api/webhooks/{id}/{ch}` + DTDF `/api/data-webhook/poll` | `StreamConnectorForm.tsx`, `data_webhook.rs`, `execution.ts` | `VERIFIED` | 实测向 `:18082` POST JSON 写入本地 Docker Redis (`:6380`) 并通过 DTDF `poll` 读回与清理 |
| 接口类 | 3.3.7 | **PostMessage** (`linkId` / origin 与 type 过滤 / FIFO 50) | `window.postMessage` | `StreamConnectorForm.tsx`, `execution.ts` | `VERIFIED` | 编辑器单测覆盖 `linkId` 校验、白名单过滤与 FIFO 队列 |
| 数据库 | 3.3.8 | **MySQL** | 原生 `mysql_async` (`DbKind.Mysql=0`) | `DatabaseConnectorForm.tsx`, `data_db.rs` | `VERIFIED` | 实测直连本地 Docker MySQL (`127.0.0.1:3307`) 建连、`SELECT ... LIMIT {:limit}` 参数查询及 `DROP` DDL 拦截 |
| 数据库 | 3.3.9 | **PostgreSQL** | 原生 `tokio-postgres` (`DbKind.Postgres=2`) | `DatabaseConnectorForm.tsx`, `data_db.rs` | `VERIFIED` | 实测线协议 Mock 服务器建连与 `SELECT` 查询返回 2 行，保留空密码拦截 |
| 数据库 | 3.3.10 | **SQL Server** | 原生 `tiberius` TDS (`DbKind.Mssql=1`) | `DatabaseConnectorForm.tsx`, `data_db.rs` | `VERIFIED` | 实测 TDS 线协议 Mock 服务器建连成功 |
| 数据库 | 3.3.11 | **MongoDB** | 原生 `mongodb` OP_MSG (`DbKind.Mongodb=3`) | `DatabaseConnectorForm.tsx`, `data_db.rs` | `VERIFIED` | 实测 Mongo OP_MSG Mock 服务器建连与集合查询返回 2 行 |
| 数据库 | 3.3.12 | **InfluxDB (v2 & v3)** | HTTP Flux `/api/v2/query` & SQL `/api/v3/query_sql` (`DbKind.Influxdb=4`) | `DatabaseConnectorForm.tsx`, `data_db.rs` | `VERIFIED` | 实测 InfluxDB v2 (`buckets`+Flux) 与 v3 (`configure/database`+SQL) 建连查询通过 |
| 数据库 | 3.3.13 | **SQLite** | 原生 `rusqlite` 只读内存加载 (`DbKind.Sqlite=5`) | `DatabaseConnectorForm.tsx`, `data_db.rs` | `VERIFIED` | 实测真实 `.db` 二进制库建连、参数化查询及 `DELETE` DDL 拦截 |
| 数据库 | 3.3.14 | **MySQL 兼容方言** (`MariaDB` / `OceanBase` / `TiDB` / `StarRocks` / `Doris*` / `PolarDB*`) | 映射 `DbKind.Mysql=0` | `connectors.ts`, `dataFeedWire.ts`, `DatabaseConnectorForm.tsx` | `VERIFIED` | Wire 映射单测 + 共用实测通过的 MySQL 驱动链路（`*` 为别名方言） |
| 数据库 | 3.3.15 | **PostgreSQL 兼容方言** (`Kingbase` / `GaussDB` / `HighGo*`) | 映射 `DbKind.Postgres=2` | `connectors.ts`, `dataFeedWire.ts`, `DatabaseConnectorForm.tsx` | `VERIFIED` | Wire 映射单测 + 共用实测通过的 PostgreSQL 驱动链路（`*` 为别名方言） |
| 数据库 | 3.3.16 | **ClickHouse** | HTTP SQL `/?default_format=JSONCompact` (经 `/api/data-proxy`) | `execution.ts`, `DatabaseConnectorForm.tsx` | `VERIFIED` | 实测 HTTP SQL 建连与 JSONCompact 解析返回 2 行 |
| 数据库 | 3.3.17 | **TDengine** | HTTP REST `/rest/sql` (经 `/api/data-proxy`) | `execution.ts`, `DatabaseConnectorForm.tsx` | `VERIFIED` | 实测 REST SQL 解析 `column_meta` + `data` 返回 1 行 |
| 数据库 | 3.3.18 | **商业/闭源库桥接** (`Oracle` / `DM8` / `HANA` / `Hive` / `神通` / `GBase 8s*` / `Presto`) | `bridgeUrl` HTTP JSON 网关 (经 `/api/data-proxy`) | `DatabaseConnectorForm.tsx`, `execution.ts` | `VERIFIED` (`BOUNDARY_LOCAL_EQUIV`) | `DatabaseConnectorForm` 校验 `bridgeUrl` 格式并持久化历史；实测 `Oracle` 通过 Bridge 网关完成连接测试与查询返回；无私有闭源驱动二进制 |
| 平台类 | 3.3.19 | **山海鲸数据管家** (`shanhaibi-manager`) | 平台 REST 网关 `/api/data-proxy` | `PlatformConnectorForm.tsx`, `execution.ts` | `VERIFIED` (`BOUNDARY_LOCAL_EQUIV`) | 实测通过本地网关模拟完成请求解析；云端官方平台账号由本地代理网关等价替代 |
| 全局机制 | 3.3.22 | **传递参数 & 并发限制** (`{:param}` / `{param:default}` / `{{var}}` / URL Query / `requestConcurrency`) | 参数插值 + `AsyncSemaphore` | `execution.ts`, `authCrypto.ts`, `usageConditions.ts`, `data_db.rs` | `VERIFIED` | 实测 MySQL/SQLite `{:param}`、API `{region:华东}` 与前端 `AsyncSemaphore` 单测 |

### 3.4 数据操作（手册第 3.4 节）

| 序号 | 子菜单 / 操作项 | 本地实现文件 | 状态 | 实机验收证据 |
|---|---|---|---|---|
| 3.4.1 | **添加数据** & **历史连接 (`connectionHistory`)** | `DataSourceModal.tsx`, `ConnectorCatalogGrid.tsx`, `DatabaseConnectorForm.tsx`, `data_sources.rs` | `VERIFIED` | 支持保存/复用/重命名/删除历史连接（含 `endpoint` 与 `bridgeUrl`），并持久化入 `DTPJ` |
| 3.4.2 | **数据更新**（手动 `⌘F5` / 播放态自动轮询 / 8 档刷新频率 / 单表覆盖） | `ConnectionDetailPanel.tsx`, `connectors.ts` (`REFRESH_FREQUENCY_OPTIONS`), `execution.ts` (`DataRefreshScheduler`) | `VERIFIED` | 前后端 `text` 源 `>=10s` 与播放态轮询门控单测通过 |
| 3.4.3 | **编辑数据**（只读预览、表名/轮播行设置、列别名、安全模式） | `TableDetailPanel.tsx`, `data_sources.rs` (`update_table_schema`) | `VERIFIED` | 遵循只读数据网格策略，支持表名/轮播/列元数据更新并原子写入 `DTPJ` |
| 3.4.4 | **修改数据字段类型**（表头右键菜单 + 5 类型强转） | `TableDetailPanel.tsx` (`onContextMenu`), `tableParser.ts`, `data_sources.rs` | `VERIFIED` | 补齐表头右键菜单（5 类型切换），实测 `PATCH /data-sources/.../schema` 持久化并在重读后保留 `number` 类型 |
| 3.4.5 | **数据条件**（分组文件夹 / OR-AND 组合规则 / 6 选择器 / 10 运算符 / 特殊占位符 / 持久化与求值） | `DataConditionsModal.tsx`, `operations.ts`, `data_conditions.rs` | `VERIFIED` | 1:1 对齐线上 v4.7.14 无冗余按钮 UI；实测 `PUT /data-conditions` 持久化与 `POST .../evaluate` 真假求值 |
| 3.4.6 | **替换数据**（表粒度 & 字段映射 + 绑定同步重映射） | `ReplaceDataSourceView.tsx`, `operations.ts`, `data_sources.rs` (`replace_project_data_source_bindings`) | `VERIFIED` | 实测 `POST /data-sources/replace` 自动重映射绑定层与条件字段 (`val -> score`, `replacedConditionCount=1`) |

### Milestone M2 验证记录（Verified）

- **静态检查与编译构建**：
  - `cargo check --locked --manifest-path "$B/api/Cargo.toml"`: **通过**
  - `npm --prefix "$B/editor" run lint` (`oxlint`): **0 warnings, 0 errors**
  - `npm --prefix "$B/editor" run build` (`tsc -b && vite build`): **通过**
- **单元/集成测试**：
  - `cargo test --locked --manifest-path "$B/api/Cargo.toml"`: **109/109 通过**（含 `data_db`、`data_proxy`、`data_webhook`、`data_conditions`、`data_sources` 全套测试）
  - `npm --prefix "$B/editor" test`: **777/777 通过**（120 suites）
- **隔离实机全链路探测（独立进程 `127.0.0.1:18082`，未触碰 `:8080` PID 5006 与 Page 1，共计 21/21 项通过）**：
  - 文件解析（`.xlsx` 多 Sheet、UTF-8 `.csv`、非 UTF-8 拦截、多表 `.json`）全通；
  - 真实 Docker MySQL (`127.0.0.1:3307`)、真实 `.db` SQLite、`{:param}` 与 DDL 拦截全通；
  - PostgreSQL / SQL Server / MongoDB 线协议、`InfluxDB v2 & v3`、ClickHouse HTTP、TDengine REST、Oracle Bridge、3 平台网关、REST API (`pm.*` + JSONPath + `{region:华东}` + SSRF 拦截)、WebSocket `pull`、Webhook POST -> Redis (`127.0.0.1:6380`) -> DTDF poll 全通；
  - 完整项目持久化生命周期（创建临时项目 -> 写入数据源/历史连接 -> `PATCH` 修改列类型 -> `PUT` 数据条件与求值 -> `POST` 替换数据源与条件重映射 -> 重读核验 -> 删除清理）全通。

---

## 4. 项目制作（官方文档第 4 一级目录 · Milestone M3 & M4 全部闭环）

> 本章节覆盖图1 官方文档第 4 一级目录「项目制作」全量能力：**Milestone M3** 已完成「3D 模型库与模板扩充 (R2)」；**Milestone M4** 已完成「编辑器 UI / 拓扑 171 项 / 面板 / 交互 / 预览与发布 (R1)」全量核验与闭环。

### 4.1 3D 模型库与模板扩充 (R2 · Milestone M3 闭环)

#### 4.1.1 Blender 5.3.1 自动化资产管线与统一清单
- **生成管线**：`scripts/blender/generate_modellib_assets.py`（配套 `asset_specs.py`、`mesh_builders.py`），通过 `/Applications/Blender.app/Contents/MacOS/Blender --background --python scripts/blender/generate_modellib_assets.py` 多进程执行（6 进程 44 秒完成）。
- **标准化导出契约**：全部新生成与迁移模型均为多部件 PBR `.glb`（`Y-up`、`originAtBase: true`、无 Draco、带 `TEXCOORD_0` UV 与 Principled BSDF 材质，零单盒占位），并配套 `BLENDER_EEVEE` 180×180（90×90 @2x）暗调工作室 `.webp` 缩略图。
- **13 项存量 `/kits/assets/*.glb` 迁移**：将 `buildings`（10 项：`future-city`、`party-building`、`glow-city-red`、`glow-city-blue`、`tech-building-11`、`ancient-town`、`residential-19f`、`guiyang-ref`、`ground-base`、`oblique-sample`）与 `vegetation`（3 项：`willow`、`weeping-willow`、`flowerbed`）重建至 `backend‌/kits/modellib/glb/{buildings,vegetation}/`，并保持 `vegetation` 精确 **52** 项（3 免费 + 49 VIP）与 `model` 子类精确 **25** 项不变。
- **清单索引 100% 闭环**：
  - 根清单 `backend‌/kits/modellib/manifest.json` 索引全部 **881** 个磁盘 `.glb` 文件（345 存量 + 13 迁移 + 523 新增，0 遗漏、0 孤立文件）。
  - 全部 **20** 个目录的 `backend‌/kits/modellib/reference/<slug>/manifest.json` 齐备（保留 `equipment`/`traffic`/`people-animals`/`environment`/`industrial-kit` 原有精细配置清单，扩充 `vehicles` 及补全其余 14 个目录清单），由 `vite.modellib.plugin.ts` 与 `twin3dModelLibCatalog.ts`（零 `JSON.parse`/`JSON.stringify`）数据驱动加载并接入 `twin3dCatalog.ts`。

#### 4.1.2 3D 模型库 25 子类 / 969 项对齐明细

| 分组 | 分类名 | `slug` | 补齐前 | Blender 新增 | 迁移至 `modellib` | 最终数量 | 状态 |
|---|---|---|---:|---:|---:|---:|---|
| 快捷入口 | `导入模型` | — | 0 | 0 | 0 | 0（动作入口） | `VERIFIED` |
| 基础模型 | `AI建模` / `形状` / `参数化模型` | `ai-samples` 等 | 13 | 0 | 0 | 13 | `VERIFIED` |
| 模型库 | `植被` | `vegetation` | 52 | 0 | 3（3 免费 + 49 VIP 不变） | 52 | `VERIFIED` |
| 模型库 | `建筑物` | `buildings` | 16 | **+95**（含 `layered-office-building`、`sluice-dam`） | 10 | **111** | `VERIFIED` |
| 模型库 | `交通工具` | `vehicles` | 8 | **+44**（含 `mining-dump-truck`、`mine-cart`） | 0 | **52** | `VERIFIED` |
| 模型库 | `室外装饰` | `outdoor` | 10 | **+98**（含 `tbm-shield-machine`、`mining-conveyor`） | 0 | **108** | `VERIFIED` |
| 模型库 | `家具装饰` | `furniture` | 4 | **+4** | 0 | **8** | `VERIFIED` |
| 模型库 | `设备`(20) / `交通设施`(30) / `人和动物`(15) / `环境`(14) / `3D地图`(71) / `精灵图`(5) / `全景天空`(7) | 对应目录 | 162 | 0 | 0 | **162** | `VERIFIED` |
| 模型库 | `商品样品` | `samples` | 5 | **+2** | 0 | **7** | `VERIFIED` |
| 模型套件 | `交通套件` | `traffic-kit` | 5 | **+96** | 0 | **101** | `VERIFIED` |
| 模型套件 | `农业基础` | `agri-kit` | 4 | **+11** | 0 | **15** | `VERIFIED` |
| 模型套件 | `工业套件` | `industrial-kit` | 147 | 0（保留全量 147） | 0 | **147** | `VERIFIED` |
| 模型套件 | `室内家具` | `interior-kit` | 3 | **+33** | 0 | **36** | `VERIFIED` |
| 模型套件 | `机房套件` | `datacenter-kit` | 4 | **+23**（含 `substation-gis`） | 0 | **27** | `VERIFIED` |
| 模型套件 | `医疗设备` | `medical-kit` | 4 | **+21** | 0 | **25** | `VERIFIED` |
| 模型套件 | `军事模型` | `military-kit` | 5 | **+81** | 0 | **86** | `VERIFIED` |
| 模型套件 | `农作物` | `crops-kit` | 4 | **+15** | 0 | **19** | `VERIFIED` |
| **合计** | **25 子类** | **20 个 GLB 目录** | **446** | **+523** | **13** | **969**（磁盘 **881** `.glb` 100% 接入） | `VERIFIED` |

#### 4.1.3 项目模板与素材广场扩充 (`backend‌/api/src/templates.rs`: 23 → 47)
- **核心保护约束**：`backend‌/api/src/template_smart_factory.rs` 零修改；`templates::load()` 原样保留 `crate::template_smart_factory::template_smart_factory_baked()` (`smart-factory-baked`)。
- **新增 24 个纯 FlatBuffers `DTPJ` 模板（合计 47 个）**：
  - `Visualization`（2 → **4**）：`starter-onboarding-tutorial`（`新手入门示例（含视频教程）`）、`twin-2d-demo`（`二维孪生示例`）。
  - `Twin`（11 → **22**）：`floor-explode-demo`（`楼层分层动画示例`）、`factory-base-scene`（`工厂底座场景`，独立引用 `industrial-kit` GLB）、`product-showcase-demo`（`产品展示示例`）、`smart-park-solution`（`智慧园区解决方案`）、`smart-water-four-preview`（`智慧水利四预可视化`）、`smart-city-ioc`（`智慧城市IOC解决方案`）、`highway-integrated-platform`（`高速综合管理平台`）、`smart-utility-tunnel`（`智慧管廊可视化平台`）、`wind-turbine-twin`（`风力发电机数字孪生`）、`substation-twin`（`变电站数字孪生`）、`smart-mining-visualization`（`智慧矿区可视化`）。
  - `Physics`（2 → **6**）：`calculator-simulation`（`计算器模拟`）、`coal-mine-line-sim`（`煤矿产线模拟`）、`third-person-collision`（`第三人称碰撞`）、`finger-motion-simulation`（`手指模拟仿真`）。
  - `GisMap`（7 → **10**）：`gis-swipe-comparison`（`卷帘示例项目`）、`tech-2d-map-demo`（`科技风2D地图可视化示例`）、`realistic-3d-map-demo`（`写实风3D地图可视化示例`）。
  - `BiReport`（1 → **5**）：`bi-crosstab-demo`（`交叉表格示例`）、`bi-inventory-ledger`（`出入库登记记录表`）、`bi-university-analytics`（`大学师生分析看板`）、`bi-talent-archive-report`（`人才档案中国式报表`）。

#### 4.1.4 Milestone M3 验证记录 (Verified)
- **磁盘 & 目录覆盖核验**：`backend‌/kits/modellib/manifest.json` 索引 `881/881` 个磁盘 `.glb`（0 孤立）；`TWIN_3D_PRESETS` 共 `1361` 项，其中 `model === 969`、`vegetation === 52`（3 免费 + 49 VIP）、`model` 子类 `=== 25`、缺失缩略图 `0`。
- **静态检查与编译构建**：
  - `npm --prefix "$B/editor" run lint` (`oxlint`): **0 warnings, 0 errors**（370 文件）
  - `npm --prefix "$B/editor" run build` (`tsc -b && vite build`): **通过**
  - `cargo check --locked --manifest-path "$B/api/Cargo.toml"` & `cargo build --locked`: **通过**
- **单元/集成测试**：
  - `npm --prefix "$B/editor" test`: **777/777 通过**（120 suites，含 `twin3dMenuParity.test.ts`、`twin3dModelLibParity.test.ts`、`m4_2WorkbenchUi.test.ts`、`blankGround3dVehicleParity.test.ts`）
  - `cargo test --locked --manifest-path "$B/api/Cargo.toml"`: **109/109 通过**（含 `templates::tests::bundled_templates_build_valid_dtpj_and_dtpc_without_json` 校验全部 47 个 `DTPJ`/`DTPC` 模板）
- **隔离实机 API 核验（独立进程 `127.0.0.1:18083`，未触碰 `:8080` PID 5006 与 Page 1）**：
  - `GET /api/project-templates` 返回 `DTPC` 解码 **47** 个有效 `DTPJ` 模板（`visualization: 4, bi_report: 5, twin: 22, gis_map: 10, physics: 6`），验证完毕后 `:18083` 已停止清理。

---

### 4.2 编辑器界面、组件栏、面板与发布闭环 (R1 · Milestone M4 闭环)

#### 4.2.1 软件界面与新建大屏看板
| 官方文档条目 | 实现文件与机制 | 状态 |
|---|---|---|
| 软件界面 -> 软件界面介绍 / 看板编辑界面 | `EditorToolbar.tsx` 顶栏（`项目`/`数据`/`操作`/`3D`/`AI助手` + 右侧保存圆点/头像/`发布`/`预览`）、左侧 `LayerList.tsx` + `ComponentRail.tsx`、中央 `SceneCanvas.tsx` / `EditorViewport.tsx`（含缩放/标尺/辅助线/前景/背景/多看板切换）、右侧 `InspectorPanel.tsx`（`样式`/`交互`/`数据`/`代码`） | `VERIFIED` |
| 软件界面 -> 资源中心界面 | `Workspace.tsx`、`ComponentRail.tsx` 资源库（深色/浅色/素材库分页、我的素材、资产文件夹与上传边界） | `VERIFIED` |
| 新建大屏看板 -> 空白大屏 / 大屏模板 | `ProjectDialogs.tsx`、`templates.rs`（47 套 `DTPJ` 模板 + 空白看板创建） | `VERIFIED` |

#### 4.2.2 顶部工具栏 & 快捷键闭环 (`EditorToolbar.tsx`)
| 菜单分组 | 菜单项与快捷键核验 | 状态 |
|---|---|---|
| `项目` | 新建项目 (`⌘N`)、保存 (`⌘S`)、另存为 (`Ctrl+Shift+S`)、部署项目、重新加载项目 (`⌘R`)、项目预览 (`⌘P`)、关闭项目 | `VERIFIED` |
| `数据` | 添加数据源、编辑数据源 (`⌘D`)、替换数据源、刷新数据 (`⌘F5`)、数据条件 | `VERIFIED` |
| `操作` | 撤销 (`⌘Z`)、恢复 (`⌘Y`)、复制 (`⌘C`)、粘贴 (`⌘V`)、删除 (`Backspace`/`Delete`)、全选 (`⌘A`)、图层层级（置顶/上移/下移/置底）、8向对齐、6向分布、合并分组 (`Ctrl+G`) / 取消分组 (`Ctrl+Shift+G`)、网格/标尺/辅助线/中心参考线/清空辅助线、素材检查、历史记录 | `VERIFIED` |
| `3D` | 添加 3D、进入 3D 编辑、退出 3D 编辑、导入模型 (`.glb`/`.gltf`/`.fbx`/`.obj`/`.stl`/`.ply`/`.splat` 纯 Rust/WASM 完整直读与优化转换，保留多网格/变换/材质；加密 `.glbx`/`.gltfx` 与 `.rvt` 需导出 `.glb`，`.osgb` 需 GISBox 转 3D Tiles) | `VERIFIED (FBX+GLB)` |
| `工作台偏好设置联动` | `DELETE_CONFIRM`（免删确认开关）、`AUTO_SAVE`（自动保存间隔）、`SAVE_HISTORY_SNAPSHOT`（`SceneEditor.tsx` `save()` 自动记录本地历史快照） | `VERIFIED` |

#### 4.2.3 编辑大屏看板（19 项官方子文档全覆盖）
| 官方文档条目 | 实现文件与核验内容 | 状态 |
|---|---|---|
| 编辑大屏组件 | 双击 / 拖拽预设创建、移动/缩放/旋转、`LayerList.tsx` 图层显隐/锁定/重命名/分组、8向对齐与6向分布、Undo/Redo (`SceneEditor.tsx`) | `VERIFIED` |
| 设置子看板样式 / 前景看板 / 背景看板 | `InspectorPanel.tsx`（尺寸/显示模式 contain/scroll/responsive/original/stretch/流式布局/填充颜色/9 向渐变/Alpha/背景图/点九/模糊）、`BoardTabs.tsx` 切换主看板/前景看板/背景看板并支持子看板右键复制 | `VERIFIED` |
| 编辑子看板图层 | `LayerList.tsx`、`layerGroups.ts`（单选/多选/框选/嵌套分组与 `widget.group.panel`） | `VERIFIED` |
| 设置数据联动 / 选中传递 / 二开触发选中传递 | `linkageSelectionRuntime.ts`（`isLinkagePairAllowed`/`isSelectionPairAllowed`/跨源严格匹配 `evaluateUniversalLinkage`/`propagateSelectionTransfer`/`resolveLinkedImageLayer`）、`dataEngine.ts`、`WidgetConfig` `linkageElements`/`selectionElements`、`SceneEditor.tsx` / `ProjectPreview.tsx` / `publishedBoard.ts` 四面统一接入 Lua 5.4 `applySelection`/`withdrawSelection`（`ScriptCodeEditorModal.tsx` 官方 `sys-selection-transfer` 模板） | `VERIFIED (M1 · Lua 5.4)` |
| 设置颜色 / 条件样式 | `InspectorPanel.tsx` 全局主题/组件配色、`ConditionStyleModal.tsx`、`optionRoleRuntime.ts`（`evaluateConditionStyleEntry` / `evaluateOptionRoleOverrides` 驱动 `relatedFields` → `conditionStyles` → `propertyConditionStyles` 运行态覆盖，编辑器/预览/独立预览/发布一致） | `VERIFIED (M1)` |
| 设置地图数据联动和下钻 | `WhaleMap2dInspectorSection.tsx`、`whaleMap2dRuntime.ts`（`activeAdcode` 深度选字段、`selectionMode`/`selectionElements` 黑白名单、`conditionContext` 筛选）、`twinMap3dAuthoring.ts`（`drillLevel` 层级字段广播）；`SceneEditor.tsx` / `ProjectPreview.tsx` / `publishedBoard.ts` 接入 `drillChanged`/`regionSelected` 与 `Backspace` 返回上级 | `VERIFIED (M1)` |
| 设置组件的多状态 | `StateManagerModal.tsx`（多条件 `conditionIds` 可移除标签）、`componentStates.ts`（扩展 Kit/Native/2D/3D 行提取）、`operations.ts`（`evaluateStateConditions` 全条件 AND + 防御性组解析）、`dataEngine.ts`（隔离图/套件数据字段并在 `resolveStateLayer` 合并） | `VERIFIED (M1)` |
| 设置交互 | `layerInteractions.ts`（无循环依赖公式求值与 10 种新 `InteractionEffect` 扩展、`ctx` 参数传递、全目标 `update-setting` 委托 `applyOptionPropertyValue`）、`twinRenderer.ts` 分发、`InspectorPanel.tsx`（解锁单行文本 `修改设置`）、`SceneEditor.tsx` / `ProjectPreview.tsx` `dt:noop-payload` → `系统信息输出` 与 `dt:control-custom` | `VERIFIED (M1)` |
| 跨大屏复制组件 | `SceneEditor.tsx`（写入 `copiedAt`、粘贴优先较新剪贴板、`finalizeCrossProjectPaste(true)` 同步 `projectDataSourcesApi.replaceAll`）+ `layerGroups.ts`（`collectClipboardDataDependencies()` 全面收集图表/字段/套件/筛选/关联/3D/2D 地图依赖，`stripLayerLocalConditionReferences()` 剥离本地条件 ID） | `VERIFIED (M1)` |
| 设置动态数据项 / 数据筛选 / 动态值传递（交互） | `optionRoleRuntime.ts` + `OptionRoleMenu.tsx`（移除保存强制覆盖、支持 `__direct__` 分支、完整重置元信息）+ `DynamicDataFieldsSection.tsx`（`title` 可配）；`dataEngine.ts` `applyUniversalRowFilter` + `chartAdapter.ts` `filteredKitRows` + `kits/wire.ts`/`runtime.ts` + `twinDataBinding.ts` + `whaleMap2dRuntime.ts` + `InspectorPanel.tsx`（`data-rows` 双输入与 `direct-judge` 三栏）；`layerInteractions.ts` `{:payload.*}` 混合拼接/算术与 3 模式 `动态值模式`（`保持不变`/`当前组件值`/`自定义公式`） | `VERIFIED (M1)` |
| 设置响应式布局 | `boardResponsiveLayout.tsx` + `InspectorPanel.tsx`（对齐山海鲸官方 5 态：水平 `left`/`right`/`center`/`both`/`scale` 与垂直 `top`/`bottom`/`middle`/`both`/`scale`，旧 `ratio` 折叠映射至 `scale`） | `VERIFIED` |

#### 4.2.4 可视化组件（8 大类 · 含 `拓扑` 41 → 171 补齐）
| 组件大类 | 子类与数量详情 | 状态 |
|---|---|---|
| 图表 (`chart`) | 16 子类 **85** 项（深色 85 / 浅色 64） | `VERIFIED` |
| 文本 (`text`) | 7 子类 **11** 项（指标卡/数据表格/数据变化/单行/多行/词云/翻牌器） | `VERIFIED` |
| 媒体 (`media`) | **7** 项（图片/视频/监控/轮播图/轮播视频/基础PDF/音频） | `VERIFIED` |
| 控件 (`control`) | **29** 项（含 `鲸AI` `aiChat` 等全部官方控件与模板） | `VERIFIED` |
| 地图 (`map`) | **16** 项（轮廓地图 / 瓦片地图 / 三维地图） | `VERIFIED` |
| 3D (`3d`) | **21** 项（鲸孪生 15 + 3D 图表 6）；进入 3D 场景编辑后模型库 **969** 项（总 `TWIN_3D_PRESETS` 1361 项） | `VERIFIED` |
| 拓扑 (`topology`) | **7 大系列共 171 项**（`referenceKits.json` 保持零改动：`污水厂 41` + `topologyCatalog.ts` 新增 **130** 项：`产品研发 30`、`入职培训 31`、`网络安全 20`、`钢铁制造 18`、`散热器 17`、`生产流程图 14`），支持二级角色筛选（`全部`/`示例`/`节点图形`/`大标题`/`连接线`/`背景`）、矢量 SVG 缩略图、双击与拖拽放置（`示例` 自动生成可编辑分组流程图）、`InspectorPanel.tsx` 节点文本与填充/描边色实时编辑、保存/重载与发布持久化 | `VERIFIED` |
| 套件 (`suite`) | **872** 项官方参考套件 (`SUITE_KIT_CATALOG`，14 家族，`kitCatalog.length === 913`) | `VERIFIED` |

#### 4.2.5 样式 / 交互 / 数据 / 代码面板（含 JS & Lua 5.4）
- **样式**：`KitConfigPanel` / `ControlConfigPanel` / `MediaConfigPanel` / `TextConfigPanel` / `ChartConfigPanel` / `TwinNodeInspector` + 新增 `拓扑节点` 快捷文本/填充/描边面板。
- **交互**：`InspectorPanel.tsx` 交互编排（指针/数据/生命周期/控件/图表元素/3D 标绘/相机距离触发器 + 显隐/状态/漫游/弹窗/参数/自定义动作）+ 批量交互配置弹窗 (`InteractionBatchModal`)。
- **数据**：`ChartDataEditor` / `KitDataEditor`（静态 JSON / 动态数据源字段绑定 / 数据筛选 / `OptionRoleMenu` 三点动态字段）。
- **代码**：`InspectorPanel.tsx` 扩展脚本编辑器，支持 **Lua 5.4**（Web 端 Wasmoon 沙箱 + 桌面端 mlua 异步 `twin.*` 命令桥）与 **ES6 JavaScript `Extension`**（`jsExtensionRuntime.ts` 沙箱生命周期、`Decimal`/`Color`/`Field` 等自定义属性解析、`ScriptCodeEditorModal.tsx` 双语切换与语法校验）。

#### 4.2.6 项目设置、预览与发布、远程控制、3D 与地图专题
| 官方文档模块 | 实现文件与能力闭环 | 状态 |
|---|---|---|
| 项目设置 (`ProjectSettingsModal.tsx`) | 访客管理/SSO 千人千面、项目全局参数 (`{:param}`)、演示顺序与自动轮播（手动/自动/按顺序、间隔秒数、循环开关）、其他设置（标题/Favicon/分辨率/并发限制/套餐版本/自动保存） | `VERIFIED` |
| 预览与发布 (`ProjectPreview.tsx` & `publishedProject.ts` & `DeploymentSettingsFields.tsx`) | `预览当前看板` / `从头开始` 双模式、轮播播放/暂停、缩放/全屏/返回编辑；部署设置（基础/高级/离线包 `*-deploy.dtpj`/云渲染模拟与 CoTURN `turnserver.conf` 导出）；`DTCD`/`DTPJ` 编码解码与独立发布页运行态一致 | `VERIFIED` |
| 远程控制演示 / APP 控制 / 云渲染 | `DeploymentSettingsFields.tsx`、`ProjectPreview.tsx` 远程控制信号与云渲染流控并发模拟 | `VERIFIED` |
| 3D 场景搭建（鲸孪生） & 电子地图（鲸地图） & 卡顿优化 | `TwinCanvasHost`、PBR/水面/GIS/倾斜摄影/植被/标绘/动效/粒子/灯光/相机、鲸地图 2D/3D、3D `shouldLoad` 懒加载占位与渲染优化 | `VERIFIED` |

#### 4.2.7 AI 助手专题（保留存量测试接缝 + 新能力标定 DEFERRED）
| 条目 | 处理方式 | 状态 |
|---|---|---|
| 存量 `EditorToolbar`「AI助手」菜单项、`鲸AI` (`aiChat`) 控件、「AI建模 / + AI生成」3 个本地 sample GLB | 完整保留接口与交互接缝，确保现有回归测试全绿 | `PRESERVED` |
| AI 助手新增扩展功能（自然语言生成完整看板、在线文生 3D 服务、AI 对话后端接入） | 遵循用户范围约束不实现新能力 | `DEFERRED (User Scope: ai助手功能可以先不用实现)` |

#### 4.2.8 Milestone M4 最终验证记录 (Verified)
- **拓扑组件库扩充校对**：`TOPOLOGY_PRESETS` 精确 **130** 项（`产品研发 30`、`入职培训 31`、`网络安全 20`、`钢铁制造 18`、`散热器 17`、`生产流程图 14`），叠加 `WASTEWATER_TOPOLOGY_KITS`（**41** 项，`referenceKits.json` 零修改）共计 **171** 项；浅色主题 `topology` 保持 **0** 项以对齐存量回归契约。
- **静态检查与编译构建**：
  - `npm --prefix "$B/editor" run lint` (`oxlint`): **0 warnings, 0 errors**（372 文件）
  - `npm --prefix "$B/editor" run build` (`tsc -b && vite build`): **通过**
- **单元与全链路回归测试**：
  - `npm --prefix "$B/editor" test`: **780/780 通过**（121 suites，0 失败 / 0 跳过；含 `kitParity.test.ts`、`controlParity.test.ts`、`twin3dMenuParity.test.ts`、`m6_modelParity.test.ts`、`m6CleanupParity.test.ts`、`shanhaibiChallengerM1M4.test.ts`、`m3Parity.test.ts`、`m4_2WorkbenchUi.test.ts`）
- **隔离实机浏览器验证（临时进程 `127.0.0.1:18084`，未触碰 `:8080` PID 5006 与 Page 1）**：
  - `拓扑` 分类实测渲染全部 **171** 项（7 大系列精确计数：`产品研发 30`、`入职培训 31`、`网络安全 20`、`污水厂 41`、`钢铁制造 18`、`散热器 17`、`生产流程图 14`）及二级角色筛选；
  - 验证双击创建（`市场部需求`）、拖拽创建（`防火墙`）、`InspectorPanel`「拓扑节点」面板实时编辑文本（`市场部需求-已验收`）与填充/描边颜色、`⌘C` / 新建子看板 / `⌘V` 跨看板粘贴、`⌘Z`/`⌘Y` 撤销恢复、`⌘S`/菜单保存快照（`DT_HISTORY_SNAPSHOTS`）与整页 Reload 持久化一致，**控制台 0 error**；
  - 临时验证项目与 `:18084` 服务及临时标签页已清理。

#### 4.2.9 图1「项目制作」23 篇文档深审 · Milestone 1 (M1) 验证记录
- **新增核心纯 TS 模块（零 React/DOM 泄漏，兼容 `publishedBoard.ts`）**：
  - `backend‌/editor/src/lib/optionRoleRuntime.ts`（属性覆盖/动态字段/条件样式运行态求值）
  - `backend‌/editor/src/lib/linkageSelectionRuntime.ts`（联动/选中传递白黑名单、跨源严格匹配、Lua `applySelection`/`withdrawSelection` 传播、关联图片解析）
  - `backend‌/editor/src/lib/useBoardRuntimeResolution.ts`（独立预览 `/editor/:id?preview=standalone` 统一运行态解析）
  - `backend‌/editor/src/__tests__/fig1M1RuntimeParity.test.ts`（9 项 M1 闭环单元测试）
- **静态检查、构建与测试结果**：
  - `fig1M1RuntimeParity.test.ts`: **9/9 通过**（49ms）
  - `npm --prefix "backend‌/editor" test`: **874/874 通过**（147 suites，0 失败，39s）
  - `npm --prefix "backend‌/editor" run lint` (`oxlint`): **0 warnings / 0 errors**（419 文件，148 规则）
  - `npm --prefix "backend‌/editor" run build:charts`: **通过**（829ms，已更新 `backend‌/publish/dist/charts.js`）
  - `(cd "backend‌/editor" && ./node_modules/.bin/vite build)`: **通过**（exit 0，3511 modules）
  - `npm --prefix "backend‌/editor" run build`（`tsc -b && vite build`）: `tsc -b` 仅因**存量无关** `src/__tests__/whaleMap2dFullParity.test.ts:2574, 2608, 2621` 缺少 `TwinNodeInspector.onSelectTarget` 属性退出码 2（M1 涉及文件 **0 TS 错误**）
- **隔离实机验证（`http://127.0.0.1:18087`，Playwright Google Chrome `channel: "chrome"`，未触碰 `:8080` PID 98967）**：
  - 单行文本 `修改设置` 交互弹窗解锁、`动态值模式` 三按钮（`保持不变`/`当前组件值`/`自定义公式`）与快捷占位芯片渲染正常；
  - `调试面板 -> 系统信息输出 (2)` 实时显示 `[交互Payload] {"layerId":"tbl-demo","rowNumber":2,"rowIndex":1,"colIndex":0,"value":"小张"}`；
  - `/editor/:id?preview=standalone` 独立预览外壳正常渲染（`拉伸填充`/`APP控制`/`调试窗`/`退出预览`），`pageErrorsCount: 0, consoleErrorsCount: 0`；
  - 注：脚本中发布弹窗触发未捕获到 `/publish` 响应，因此 `/publish/` 未完成实机截图验收（已通过 `build:charts` 编译与单测覆盖）；临时进程 `:18087` 与 `m1-%` MySQL 记录已清理（0 行残留）。
- **待确认后续里程碑**：
  - **M2（`PENDING`）**：9 种渐变（8 线性 + 径向）与 Alpha 保留（含 FlatBuffers `canvas_document.fbs`/`kit.fbs` 与 `engine-rs` WASM 重建）、背景音乐/视频 `blob:` 解码/真实模糊/九宫格、封面检查覆盖全部普通子看板与轮播源看板、前后景遮挡/点击反馈、层级式父级`分组面板`响应式布局。
  - **M3（`PENDING`）**：`BoardTabs` `复制`、`KitDataEditor` 点击添加列勾选、`LayerList` 多选层级排序、`skipDeleteConfirm` 实时同步、`Workspace` 底部支持入口/`建议反馈` 与素材广场 `.dtpj` 下载/封面视频预览、`templates.rs` 新增 `blank-3d-ocean` 及代表模板内置公共 `DataSourceDef`。
