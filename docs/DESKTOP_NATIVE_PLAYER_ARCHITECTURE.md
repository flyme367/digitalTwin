# 数字孪生桌面端技术路线

**桌面工作台用 Tauri 2，成品运行用 Bevy 原生播放器。** Tauri 的系统 WebView 承载 React + Vite 工作台，负责项目设计、保存、发布和发起预览。成品预览与客户交付使用同一套 `digitaltwin-player`。播放器编译为平台原生可执行程序，独立启动进程，由 Bevy 创建系统窗口并使用 GPU 绘制完整项目。 [正式工作台](../backend%E2%80%8C/editor/README.md) · [Bevy 窗口与渲染插件](https://docs.rs/bevy/latest/bevy/struct.DefaultPlugins.html)

本文记录目标架构。仓库当前已有工作台、Axum 发布接口、`DTPJ` 部署包和浏览器发布运行时。Tauri 桌面工作台与 Bevy 原生播放器是本路线的新增入口。 [项目入口](../README.md) · [当前发布链路](../backend%E2%80%8C/publish/README.md)

## 架构图

```mermaid
flowchart TB
    subgraph workbench [Tauri 2 桌面工作台]
        editor["React + Vite 工作台<br/>系统 WebView"]
        launcher["Tauri Rust 预览启动命令"]
        editor -->|成品预览| launcher
    end

    api["Axum 发布服务"]
    project["DTPJ 部署包<br/>DTCD 看板快照与资源引用"]
    delivery["桌面交付包<br/>播放器、部署包和项目资源"]

    subgraph runtime [Bevy 原生进程]
        player["digitaltwin-player"]
        window["Bevy 原生窗口<br/>GPU 渲染、输入和交互"]
        player --> window
    end

    editor -->|发布| api
    api -->|生成部署文件| project
    project -->|准备本地预览文件| launcher
    launcher -->|启动进程并传入部署包路径| player
    project -->|随播放器打包| delivery
    delivery -->|独立启动| player
```

## 脑图

```mermaid
mindmap
  root((数字孪生桌面端))
    设计工作台
      Tauri 2 和 React
      设计、保存与发布
      启动成品预览
    项目交付
      DTPJ 部署包
        DTCD 看板快照
      模型、纹理、字体和媒体资源
      对应平台的播放器
    Bevy 原生运行
      原生窗口和 GPU 渲染
      2D 看板与 3D 场景
      输入、数据联动和媒体
      预览与正式交付共用
    共享代码
      scene 场景类型
      protocol 二进制协议
      render 渲染插件
      图表和控件绘制
```

## 成品预览

1. 用户在 Tauri 工作台点击「成品预览」。工作台取出所选项目的已发布版本，将 `.dtpj` 写到本次预览的本地目录。 [部署包入口](../backend%E2%80%8C/publish/README.md#入口)
2. Tauri 的 Rust 命令通过 `tauri-plugin-shell` 启动随工作台打包的 `digitaltwin-player`，传入部署包路径和可选的看板 ID。构建工作台安装包时，用 `bundle.externalBin` 配置各目标平台对应的播放器。 [Tauri Sidecar](https://v2.tauri.app/develop/sidecar/#running-it-from-rust)
3. Bevy 播放器在自己的窗口中加载项目，默认进入项目首页，指定看板 ID 时打开对应看板。播放器负责渲染、输入、看板切换和全屏。

### 拟定的播放器启动参数

```sh
digitaltwin-player --project "/path/to/project-deploy.dtpj" --board "board-id"
```

## 正式交付与资源

- 桌面交付包包含目标平台的播放器、项目 `.dtpj` 和交付所需的资源。用户可以从播放器直接打开项目。工作台发起的预览与客户启动成品走同一个项目加载入口。
- `DTPJ` 记录项目版本、看板列表和运行时配置。每个看板包含 `DTCD` 快照，项目还可记录模型、纹理和媒体等资源的引用。 [发布包 Schema](../backend%E2%80%8C/publish/schema/published_project.fbs)
- 播放器以部署包所在目录为基准加载包内资源。引用服务端资源的项目需要提供资源服务地址，供播放器解析项目中的相对 URL。要求离线交付时，将项目所需资源随包提供，并为动态数据选择本地来源或快照。

## 引擎复用与原生适配

| 部分 | 实现路线 |
| --- | --- |
| 部署包读取 | 播放器使用现有 `DTPJ` Schema 和 Rust 绑定，抽取可共享的读取与校验逻辑。各看板的 `DTCD` 使用现有 `decode_canvas_document` 解码。 [DTPJ 绑定](../backend%E2%80%8C/api/src/published_project_generated.rs) · [DTCD 解码](../engine-rs/crates/protocol/src/canvas_wire/mod.rs) |
| 3D 渲染 | 在 `engine-rs` 新增 `digitaltwin-player` 可执行 crate，接入 Bevy 原生窗口与渲染插件，复用 `digitaltwin-scene`、`digitaltwin-protocol`、`digitaltwin-render`。 [引擎分层](../engine-rs/README.md#crate-分层) |
| 2D 看板 | 复用现有图表和控件绘制。图表合成入口当前按 Wasm 目标编译，需要接入 Bevy 原生窗口的合成与输入流程。 [图表入口](../engine-rs/crates/charts/src/lib.rs) · [控件绘制](../engine-rs/crates/widgets/src/lib.rs) |
| 播放逻辑 | 实现成品需要的数据源轮询、图表联动、交互规则和媒体播放。以当前浏览器发布运行时的行为作为迁移依据，按成品项目实际用到的功能验证。 [发布运行时](../backend%E2%80%8C/publish/README.md#入口) |

## 实施顺序

1. 选取一份已有的部署包，包含至少一个 3D 场景和一个 2D 图表。先跑通原生播放器的资源加载、看板绘制、切换和全屏。
2. 在工作台接入「成品预览」，验证 Tauri 能把指定发布版本和看板传给播放器，并在播放器启动失败时给出错误提示。
3. 接入代表性成品需要的动态数据、联动和媒体能力。打包播放器、部署文件和资源，用同一个发布版本验证工作台预览与独立交付的行为。

## 验收标准

- 点击「成品预览」后，操作系统启动独立的 `digitaltwin-player` 进程，成品窗口由原生 Bevy 程序创建和渲染。
- 工作台预览与独立启动能加载同一发布版本，正确显示项目首页或指定看板，并支持交互、切换和全屏。
- 退出工作台后，用户可以通过交付的播放器和项目包重新启动成品。交付所需的模型、纹理、字体和媒体能从项目声明的来源加载。
