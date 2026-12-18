# 数字孪生项目

项目包含正式工作台、独立的前端界面演示，以及基于 Bevy 的渲染引擎。根据要维护的功能进入对应目录。

## 启动入口

| 要启动的功能 | 入口和运行方式 | 维护文档 |
| --- | --- | --- |
| 完整工作台 | 在后端目录启动 Compose、构建编辑器和发布包，再运行 Axum API。默认访问 `http://127.0.0.1:8080/`。 | [工作台启动步骤](backend%E2%80%8C/README.md#本地启动) |
| API 和数据库 | [API 入口](backend%E2%80%8C/api/src/main.rs) 提供 HTTP 服务，[Compose](backend%E2%80%8C/compose.yaml) 启动 MySQL 和 Redis。 | [API 与数据维护](backend%E2%80%8C/api/README.md) |
| 正式编辑器 | 工作台从 `/` 打开，从 `/editor/<id>` 编辑项目。开发时可在 `editor/` 单独启动 Vite。 | [编辑器入口](backend%E2%80%8C/editor/README.md) |
| 已发布项目 | `/publish/?project=<slug>` 读取发布快照，可附加 `board=<id>` 选中看板。 | [发布页与 Canvas Wasm](backend%E2%80%8C/publish/README.md) |
| 前端界面演示 | 在 `frontend/` 执行 `npm ci` 和 `npm run dev`。页面使用内置项目数据。 | [前端演示入口](frontend/README.md) |
| Bevy 渲染示例 | 在 `engine-rs/` 构建并打包 Wasm，再启动静态服务。示例默认访问 `http://127.0.0.1:8000/`。 | [引擎构建步骤](engine-rs/README.md#运行-web-示例) · [示例页入口](engine-rs/web/README.md) |

后端目录的实际名称是 `backend` 后接 U+200C（零宽非连接符）。可以用表格中的链接打开，或在终端用 Tab 补全目录名。

## 渲染链路

- [智慧工厂的 Blender 工程与实时预览](docs/SMART_FACTORY_RENDERING.md) 介绍日夜场景、储罐区、门岗动画和光照烘焙。打开看板无需启动 Blender。
- 编辑器通过 JSON API 保存草稿，发布时使用同一份看板编码器生成 `DTCD`，其中包含图表、控件和媒体的渲染数据。公开 API 返回包含全部发布看板的 `DTPJ` FlatBuffers，发布页将对应的 `DTCD` 交给 Bevy Wasm。[发布协议](backend%E2%80%8C/publish/README.md)
- Bevy 引擎示例读取 FlatBuffers `SceneSnapshot`，解码后由 Bevy 绘制，Web 默认启用 WebGPU。工作台的 Canvas 渲染器通过路径依赖复用引擎的 Rust 场景类型。[引擎各 crate 入口](engine-rs/README.md#crate-分层)

## 发布页目标

发布页应保持独立、最小、轻量：运行时不依赖编辑器的 React、shadcn 或 Vite 开发服务，只加载查看发布内容所需的静态页面、JavaScript 运行时、Rust/WASM 渲染模块和项目数据。JavaScript 仅承担必要的加载、输入交互和看板切换；项目快照由 API 提供。发布端构建和运行应与编辑器解耦，避免把编辑器依赖或开发界面带入发布包。

发布构建使用 PATH 中的 `wasm-bindgen 0.2.129` 构建场景 Wasm，使用 `engine-rs/target/wasm-tools/` 中的 `0.2.130` 构建图表 Wasm。
