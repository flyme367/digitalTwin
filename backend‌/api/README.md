# 工作台 HTTP API

[src/main.rs](src/main.rs) 是 `digitaltwin-api` 的可执行入口。它加载模板，连接 MySQL 并执行迁移，连接 Redis，再注册 Axum 路由和静态资源服务。默认监听 `127.0.0.1:8080`。完整启动步骤见 [工作台说明](../README.md#本地启动)。

## 路由入口

| 路由 | 维护入口 | 作用 |
| --- | --- | --- |
| `GET /api/health` | [main.rs](src/main.rs) | 并行检查 MySQL 和 Redis，两者正常时返回 200，否则返回 503。 |
| `GET /api/project-templates` | [templates.rs](src/templates.rs) | 读取启动时载入的 [templates.json](src/templates.json)，提供建项模板及预览场景。 |
| `GET /api/projects` · `POST /api/projects` | [projects.rs](src/projects.rs) | 列出工作台条目，或创建项目和文件夹。项目由所选模板初始化。 |
| `GET /api/projects/{id}` · `PATCH /api/projects/{id}` · `DELETE /api/projects/{id}` | [projects.rs](src/projects.rs) | 读取详情，更新元数据或草稿，软删除条目。删除文件夹时同时软删除其下的条目。 |
| `POST /api/projects/{id}/duplicate` · `POST /api/projects/{id}/publish` | [projects.rs](src/projects.rs) | 复制项目草稿，或为已保存的草稿提交发布快照。再次发布沿用原有 slug。 |
| `POST /api/project-assets` · `GET /api/project-assets/{id}/{kind}/{subtype}` | [project_files.rs](src/project_files.rs) | 保存和读取图片、音视频、PDF 等素材。 |
| `GET /api/public/projects/{slug}` | [publications.rs](src/publications.rs) | 从 MySQL 获取当前发布版本，再读取对应的 FlatBuffers 快照。 |
| `/` · `/editor/{id}` · `/publish/` | [main.rs](src/main.rs) | 同源提供编辑器页面、发布页和对应构建产物。 |

## 数据维护

- [boards.rs](src/boards.rs) 校验看板列表并同步首页场景，[scene.rs](src/scene.rs) 校验二维或三维场景 JSON。保存完整看板列表时提交 `expectedRevision`，草稿版本冲突返回 409。
- [migrations/](migrations/) 按编号管理项目表、初始数据、模板字段和看板字段。[build.rs](build.rs) 让迁移变更触发重新编译，API 在启动时执行待应用迁移。
- [error.rs](src/error.rs) 将业务错误映射为 HTTP 状态和 JSON 消息。[编辑器 API 客户端](../editor/src/lib/projects.ts) 维护对应的 TypeScript 类型。

## 保存与发布

- 保存使用 `PATCH /api/projects/{id}`。JSON 请求提交 `name`、完整且有序的 `boards`，以及编辑器加载时得到的 `expectedRevision`。返回的 `draftRevision` 用于下一次保存。浏览器本地素材通过 `POST /api/project-assets` 提交带 `Content-Type` 的原始文件，返回 `{ "url": "…" }`。单个文件上限为 30 MiB，素材读取支持 `Range`。
- 发布使用 `POST /api/projects/{id}/publish`，请求体为 `application/x-flatbuffers` 格式的 `DTPJ`。根对象包含 `name`、`draft_revision` 和按首页顺序排列的 `boards`。每个看板包含 `id`、`name`、`canvas_snapshot`（`DTCD`）和可选的 `textures`。版本冲突返回 HTTP 409。
- `GET /api/public/projects/{slug}` 为新发布快照返回 `application/x-flatbuffers`，并在 `DTPJ` 中附上浏览器运行媒体、控件和交互需要的 `runtime` 字段。旧发布链接和指定 `Accept: application/json` 的客户端可读取历史 JSON 格式。空请求体发布使用旧协议。[发布 schema](../publish/schema/published_project.fbs)

## 运行配置

| 环境变量 | 作用 |
| --- | --- |
| `HTTP_ADDR` | API 监听地址，默认 `127.0.0.1:8080`。 |
| `DATABASE_URL` · `REDIS_URL` | MySQL 和 Redis 连接地址。默认端口与 [compose.yaml](../compose.yaml) 一致。 |
| `EDITOR_DIST` · `PUBLISH_DIST` | 静态资源目录。默认分别从 `editor/dist/` 和 `publish/dist/` 提供文件。 |
| `PROJECT_DATA_DIR` | 素材和发布快照的持久化目录，默认 `api/data/`。备份时与 MySQL 数据一起保存。 |
| `RUST_LOG` | 日志过滤级别，未配置时使用 `info`。 |

[返回工作台说明](../README.md)
