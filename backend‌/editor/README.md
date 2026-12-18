# 工作台与项目编辑器

此目录构建正式的 React 工作台。访问 `/` 打开项目列表，`/?folder=<id>` 打开文件夹，`/editor/<id>` 打开项目编辑器。

## 启动入口

生产构建使用 `npm run build` 生成 `dist/`，由 [Axum API](../api/README.md) 同源提供。开发时先按 [工作台启动步骤](../README.md#本地启动) 准备 API 和发布 Wasm，再在 `editor/` 中执行 `npm run dev`。开发代理由 [vite.config.ts](vite.config.ts) 配置，将 `/api` 和 `/publish` 转发到本机 `8080`。

| 入口 | 作用 |
| --- | --- |
| [index.html](index.html) · [src/main.tsx](src/main.tsx) | 提供 `#root`，加载主题样式和 React 应用。 |
| [src/App.tsx](src/App.tsx) | 根据路径选择工作台或项目编辑器，负责加载项目、提交草稿和处理发布。 |
| [Workspace](src/components/Workspace.tsx) · [CreateProjectDialog](src/components/CreateProjectDialog.tsx) · [ProjectDialogs](src/components/ProjectDialogs.tsx) | 维护项目列表、文件夹导航、模板建项和项目操作对话框。 |
| [SceneEditor](src/components/SceneEditor.tsx) · [BoardTabs](src/components/BoardTabs.tsx) · [LayerList](src/components/LayerList.tsx) | 管理编辑状态、看板标签和图层操作。 |
| [inspector/primitives](src/components/inspector/primitives.tsx) · [inspector/ChartConfigPanel](src/components/inspector/ChartConfigPanel.tsx) · [inspector/chartConfigSchema](src/components/inspector/chartConfigSchema.ts) · [inspector/chartSections](src/components/inspector/chartSections.ts) | 图表图层的山海鲸式配置面板：分区折叠、子标签页、子分组与字段控件；字段可见性由 `chartSettingKeys` 与渲染端消费键共同驱动。 |
| [EditorViewport](src/components/EditorViewport.tsx) · [EditorToolbar](src/components/EditorToolbar.tsx) · [ProjectPreview](src/components/ProjectPreview.tsx) | 维护视口缩放和标尺、编辑工具栏及看板预览。 |
| [SceneCanvas](src/components/SceneCanvas.tsx) | 从 `/publish/pkg/` 加载场景 Wasm，传入 `DTWS` FlatBuffers 快照。 |
| [图表入口](src/components/ChartCanvas.tsx) · [图表编码器](src/charts/wire.ts) | 把图表配置编码为 `DTCH` 字节，接入编辑器和发布页共用的 Bevy 图表模块。 |
| [src/lib/projects.ts](src/lib/projects.ts) | 定义项目、看板和场景的 JSON 类型，调用 `/api`，生成编辑和发布链接。 |
| [src/lib/imageUpload.ts](src/lib/imageUpload.ts) · [src/vendor/wasm-pic/](src/vendor/wasm-pic/) | 所有图片上传的统一入口，通过 `wasm-pic`（Web Worker 中的 Rust/WASM）自动转换为最小体积 WebP。同步产物脚本见 [sync-wasm-pic.sh](scripts/sync-wasm-pic.sh)。 |
| [src/index.css](src/index.css) · [components.json](components.json) · [package.json](package.json) | 维护主题与全局样式、组件生成配置和 npm 命令。 |

修改场景 JSON 字段时，一起核对编辑器类型、[API 校验](../api/src/scene.rs)和 [场景二进制编码器](src/lib/workspaceSceneWire.ts)。发布页和编辑器共享发布渲染器，改动其 Rust 源码后重新运行 [发布构建](../publish/README.md#构建与产物)。

[返回工作台说明](../README.md)
