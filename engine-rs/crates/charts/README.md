# DigitalTwin 图表渲染

`digitaltwin-charts` 是工作台编辑器、预览和发布页共用的图表模块。预设的数据字段在前端整理为 `DTCH` FlatBuffers 快照，Rust 验证快照后绘制坐标轴、图例、图形和提示框。每个图表有独立的配置与交互状态，同一页面的画布共用 Bevy 渲染设备。

- [chart.fbs](schema/chart.fbs) 声明布局、数据行、系列、样式和刻度。
- [model.rs](src/model.rs) 验证快照并转换为 Rust 类型。
- [paint](src/paint/) 实现直角坐标、径向和专用图表布局。
- [browser.rs](src/browser.rs) 将浏览器画布接到 Bevy，并用 `bevy_egui` 提交绘制。
- [前端编码器](../../../backend%E2%80%8C/editor/src/charts/wire.ts) 将项目配置转换为图表快照。

使用 [发布构建](../../../backend%E2%80%8C/publish/README.md#构建与产物) 生成图表 Wasm。浏览器需要可用的 WebGPU 适配器。

独立图表的默认功能启用 WebGPU；作为统一画布的依赖时关闭该默认功能，由 `digitaltwin-web` 选择 WebGPU 或 WebGL2，避免两种后端的功能开关互相覆盖。

修改协议后，使用与运行库一致的 `flatc 25.12.19` 从本目录执行 `./generate.sh` 更新 Rust 和 TypeScript 绑定。
