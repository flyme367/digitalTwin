# 3D 资源加载进度与就绪态优化记录

**定位**：中后期体验与工程交付优化项（不引入 `bevy_asset_loader` 等第三方状态机加载库，直接基于现有 `BinaryAssetHub` + `syncBinaryAssets` 管线增强）。

---

## 一、背景与架构选型结论

1. **为什么不引入 `bevy::scene`（Bevy 0.20 `bsn!`）**
   - 本项目使用 `bevy = "0.20"`（[engine-rs/Cargo.toml](../../engine-rs/Cargo.toml)），该版本中的 `bevy::scene` 是编译期 Rust 声明式 `bsn!` / `Template` 拼装系统，不负责运行时动态场景与渲染管线。
   - glTF 实例化所需的 `bevy_world_serialization` 已在 [engine-rs/crates/render/Cargo.toml](../../engine-rs/crates/render/Cargo.toml) 与 [engine-rs/crates/web/Cargo.toml](../../engine-rs/crates/web/Cargo.toml) 中启用；编辑器场景驱动源为运行时 FlatBuffers (`DTCD`) + 原地更新管线，不适合 `bsn!`。
2. **为什么不引入 `bevy_asset_loader`**
   - `bevy_asset_loader`（`0.28.1` 适配 `bevy ^0.20.0`）面向“启动前静态资源列表 + `Loading -> Playing` 全局状态切换”的传统游戏模型，并会强制拉入 `bevy_state`、`bevy_common_assets` 与 derive 宏。
   - 本项目 3D 资产为运行期动态增删（模型拖拽上传、贴图替换、HDR、`.3dl`/`.cube` LUT、GIS/3D Tiles、高度图、`builtin://*` 程序化内置纹理），由 JS 采集下推到 Rust `mem://` 资产中心，应复用现有管线补齐汇总计数与就绪事件。

---

## 二、当前能力与缺口

| 维度 | 当前已具备 | 当前缺口 |
| :--- | :--- | :--- |
| **启动阶段与遮罩 UI** | [loaderLocale.ts](../../backend%E2%80%8C/editor/src/lib/loaderLocale.ts) 定义 4 阶段（`opening` → `checking` → `downloading` → `building`）；编辑器由 [CanvasLoadingOverlay.tsx](../../backend%E2%80%8C/editor/src/components/CanvasLoadingOverlay.tsx)、[EditorViewport.tsx](../../backend%E2%80%8C/editor/src/components/EditorViewport.tsx) 和 [SceneEditor.tsx](../../backend%E2%80%8C/editor/src/components/SceneEditor.tsx) 展示；发布运行时由 [main.js](../../backend%E2%80%8C/publish/site/main.js) 的 `setLoaderStage` 控制 | 只反映 WASM 引擎启动阶段，未体现具体外部资源加载百分比（如 `68% (8/12)`） |
| **前端资源采集与拉取** | `collectDocumentBinaryAssetUrls` 与 `syncBinaryAssets`（[twinRenderer.ts](../../backend%E2%80%8C/editor/src/lib/twinRenderer.ts)）已统一采集全场景二进制资源并异步 fetch、去重、递归预取 3D Tiles 子瓦片、上抛 `binaryAssetWarning` | `syncBinaryAssets` 以即发即弃（fire-and-forget）方式拉取，缺少跨请求的 `total / completed / failed / bytesLoaded` 进度汇聚 |
| **Rust 资产中心与解码追踪** | `BinaryAssetHub`（[asset_hub.rs](../../engine-rs/crates/render/src/asset_hub.rs)）已按 8 类路由写入 `mem://` 并维护 `failed_keys`、`is_failed()`、`asset_generation()`、`gltf_handles`、`image_handles_*`；WASM 通过 `register_binary_asset`（[twin_canvas.rs](../../engine-rs/crates/web/src/twin_canvas.rs)）入队 | 缺少统一的加载状态快照接口（如仍在 Bevy `AssetServer` 异步解码中的 `glTF` / 贴图计数与就绪判定） |
| **首屏资产就绪闭环** | 引擎首帧可交互时触发 `hostStatus.ready` | 缺少全场景首屏外部资产全部加载+解码完成后的 `allAssetsReady` 事件（影响发布页首屏遮罩策略、组件封面截屏与开屏相机动画时机） |

---

## 三、目标方案（3 个轻量改造点）

```mermaid
flowchart LR
    A["collectDocumentBinaryAssetUrls<br/>统计待加载资源总数"] --> B["syncBinaryAssets<br/>追踪 fetch 完成/失败/字节数"]
    B -->|register_binary_asset| C["BinaryAssetHub<br/>追踪解码中 / 就绪 / 失败计数"]
    C -->|状态汇总事件| D["TwinCanvasHost<br/>合并下载进度与解码计数"]
    D --> E["CanvasLoadingOverlay & 发布运行时<br/>展示百分比 / 触发 allAssetsReady"]
```

1. **Rust 侧：暴露 `BinaryAssetHub` 加载状态汇总**
   - 在 [asset_hub.rs](../../engine-rs/crates/render/src/asset_hub.rs) 为 `BinaryAssetHub` 增加轻量计数查询（利用现有 `gltf_handles` / `image_handles_*` + Bevy `AssetServer::load_state` 判定异步解码进度：`pending / loading / loaded / failed`）。
   - 在 [twin_canvas.rs](../../engine-rs/crates/web/src/twin_canvas.rs) 的遥测或事件派发链路中按需下发状态变更（仅在计数变化时触发，避免每帧无意义序列化）。
2. **前端宿主层：`syncBinaryAssets` 进度汇聚与 `allAssetsReady` 合成**
   - 在 [twinRenderer.ts](../../backend%E2%80%8C/editor/src/lib/twinRenderer.ts) 中把单次场景同步所需的非惰性关键资源（`.glb`/`.gltf`、贴图、`.hdr`、`.cube`/`.3dl`、地形高度图、`warmupFile`）记录为当前批次，跟踪 HTTP 下载计数/字节量，并与 Rust 解码计数合并。
   - 向上层暴露 `assetProgress`（`{ total, loaded, failed, percent }`）与单次里程碑事件 `allAssetsReady`（以及具体失败 URL 列表）。
3. **UI 与业务集成**
   - **发布运行时（高优先）**：[CanvasLoadingOverlay.tsx](../../backend%E2%80%8C/editor/src/components/CanvasLoadingOverlay.tsx) 与 [main.js](../../backend%E2%80%8C/publish/site/main.js) 支持可选进度显示，并可配置“等关键外部资产就绪后再撤掉开屏遮罩 / 执行开场相机飞行”。
   - **编辑器（低打扰）**：保持“先渲染底图再渐进显现模型”，在状态栏或加载提示条轻量显示剩余资源数，同时让**组件封面截屏**等动作可等待或提示当前资产是否已全部落帧。

---

## 四、实施时机与优先级

- **推荐实施时机**：核心 3D 模块复刻稳定后，进入**大型园区/城市级 `.glb` 与 3D Tiles 实景联调**或**发布页交付体验打磨**阶段时实施。
- **涉及主要文件**：
  - [engine-rs/crates/render/src/asset_hub.rs](../../engine-rs/crates/render/src/asset_hub.rs)
  - [engine-rs/crates/web/src/twin_canvas.rs](../../engine-rs/crates/web/src/twin_canvas.rs)
  - [backend‌/editor/src/lib/twinRenderer.ts](../../backend%E2%80%8C/editor/src/lib/twinRenderer.ts)
  - [backend‌/editor/src/components/CanvasLoadingOverlay.tsx](../../backend%E2%80%8C/editor/src/components/CanvasLoadingOverlay.tsx)
  - [backend‌/publish/site/main.js](../../backend%E2%80%8C/publish/site/main.js)

## 五、验收标准

1. **准确性**：包含 `.glb`、`.hdr`、`.cube`/`.3dl` 与纹理的混合场景在慢网速（节流测试）下，加载百分比单调递增至 100%，不会出现“已到 100% 但主模型仍未渲染”的假就绪。
2. **故障隔离**：单个远端资源 404/CORS 失败时，不卡死 `allAssetsReady`，能上报失败条目并回退默认渲染。
3. **跨端兼容**：编辑器内预览、组件封面截屏、独立发布页（`/publish/`）以及 WebGPU / WebGL2 两种后端均正常工作。
4. **零性能回归**：无资源新增/变更的常规帧，不能增加额外分配或每帧 `Assets` 全表扫描。
