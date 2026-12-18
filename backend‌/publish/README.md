# 项目发布页与 Canvas 渲染器

发布页支持以下方式打开：
- `/publish/<slug>` 或 `/publish/?project=<slug>`（附加 `board=<id>` 选择看板，缺省使用项目默认首页 `activeBoardId`）
- `/publish/?deployment=<projectId>`（从 `/api/projects/{id}/deployment` 加载 `DTPJ` 部署包）
- `/publish/?manifest=<url>`（加载同源 `*-deploy.dtpj` FlatBuffers 部署包）
- 直接访问 `/publish/` 并选择或拖入导出的 `*-deploy.dtpj` 离线部署文件

发布页与编辑器预览共用 Bevy 画布渲染器与 `dataEngine.ts` 运行时引擎，且完全独立于 React / shadcn / Vite 开发服务器。

## 入口

| 入口 | 作用 |
| --- | --- |
| [site/index.html](site/index.html) · [site/style.css](site/style.css) | 定义发布页 Canvas、深浅主题样式、控制栏（上下看板/轮播/显示模式/隐藏/全屏）、访客密码门与防泄密水印层。 |
| [site/main.js](site/main.js) · [publishedBoard.ts](../editor/src/charts/publishedBoard.ts) | 纯 FlatBuffers（`DTPJ`/`DTPC`）解析与发布页运行时，强制执行有效期、OEM、水印、访问安全 CSP/白名单、访客密码与 E9 云渲染并发模拟，运行数据源轮询、条件规则、数据联动、多状态自动切换、全量交互动作及安全二开脚本并交给 Bevy Wasm 渲染。 |
| [published_project.fbs](schema/published_project.fbs) · [publishedProject.ts](../editor/src/lib/publishedProject.ts) | 定义发布响应的项目名称、版本、有序看板、渲染数据、纹理地址和运行时配置。编辑器在提交发布时编译 `DTCD`，API 根据已保存草稿填充运行时配置。 |
| [src/lib.rs](src/lib.rs) | 导出 `render_scene(canvas, bytes, selectedIndex?, fillBoard?, grid?)`。入参 `bytes` 是 `DTWS` FlatBuffers 快照。 |
| [src/scene.rs](src/scene.rs) | 验证场景快照，处理相机默认值和隐藏图层，并转换为引擎的共享场景类型。 |
| [src/board.rs](src/board.rs) · [src/project.rs](src/project.rs) | 分别维护二维看板绘制与三维投影。三维场景的绘制入口在 [src/lib.rs](src/lib.rs)。 |
| [schema/workspace_scene.fbs](schema/workspace_scene.fbs) · [前端编码器](../editor/src/lib/workspaceSceneWire.ts) | 编辑器缩略图使用的 `DTWS` 场景几何。发布 `DTCD` 内的图表仍使用 [DTCH FlatBuffers 快照](../../engine-rs/crates/charts/README.md)。 |
| [Cargo.toml](Cargo.toml) · [build.sh](build.sh) | 声明 `digitaltwin-publish-renderer`，编译四个 Wasm 包并清理重建发布页产物。 |

## 构建与产物

在后端目录运行 `./publish/build.sh`。脚本构建四个 `wasm32-unknown-unknown` Wasm 包（`twin_renderer`、`digitaltwin_charts`、`digitaltwin_web`、`digitaltwin_web_webgl2`），清理旧的 `dist/assets` 与 `dist/chart-assets` 后打包 `charts.js` 并拷贝 `site/` 静态资源。场景使用 PATH 中的 `wasm-bindgen 0.2.129`，图表与主引擎使用 `engine-rs/target/wasm-tools/bin/` 内的 `0.2.130`。产物位于 `publish/dist/`，由 [API](../api/README.md) 挂载到 `/publish/`。

修改发布 schema 后，在后端目录运行 `sh publish/generate-project-wire.sh` 更新 Rust 和 TypeScript 绑定。脚本使用 `flatc 25.12.19`，也可通过 `FLATC` 指定编译器路径。

维护不同环节时，从 [编辑器视图](../editor/src/components/EditorViewport.tsx) / [编辑器 Canvas](../editor/src/components/SceneCanvas.tsx) 查看调用方式，从 [API 发布接口](../api/src/publications.rs) 查看快照来源。

[返回工作台说明](../README.md)
