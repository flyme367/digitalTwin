# digitaltwin-web

此 crate 是 Bevy 引擎的浏览器入口。[Cargo.toml](Cargo.toml) 将它构建为 `wasm32-unknown-unknown` 的 `cdylib`，默认 feature 为 `webgpu`，也可显式构建 `webgl2` 版本。打包命令见 [引擎构建说明](../../README.md#运行-web-示例)。

## JavaScript 入口

| [src/lib.rs](src/lib.rs) 中的导出 | 作用 |
| --- | --- |
| `start_from_flatbuffers(canvasSelector, bytes)` | 验证并解码 `Uint8Array` 快照，查找目标 Canvas，然后启动 Bevy。 |
| `start(canvasSelector)` | 使用编译时嵌入的 [示例快照](../../web/demo_scene.dtscene) 走同一套启动流程。 |
| `uses_webgpu()` | 返回构建是否启用了 WebGPU，供宿主页面检查浏览器能力。 |

宿主页面先挂载 Canvas，再初始化 `wasm-bindgen` 生成的模块，然后在浏览器主线程调用一个启动入口。每页启动一次。Canvas 随容器尺寸调整，页面需要为容器设置可见尺寸。

[独立示例页](../../web/README.md)展示了如何获取并传入快照。[返回引擎说明](../../README.md)
