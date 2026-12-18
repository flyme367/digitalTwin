# Bevy 浏览器渲染示例

[index.html](index.html) 是独立静态页。它加载 `pkg/digitaltwin_web.js`，初始化 Wasm，检查默认构建所需的 WebGPU 支持，再通过 HTTP 读取示例快照。

| 文件或目录 | 作用 |
| --- | --- |
| [index.html](index.html) | 提供 Canvas 和状态提示，将二进制响应转成 `Uint8Array` 并传给 `start_from_flatbuffers`。 |
| [demo_scene.dtscene](demo_scene.dtscene) | 用于出图的 FlatBuffers 快照，同时供 `start()` 在编译时嵌入。修改示例几何数据后从 [生成入口](../crates/protocol/examples/write_demo_scene.rs)重新生成。 |
| `pkg/` | `wasm-bindgen` 生成的 JS、类型声明和 Wasm。由引擎构建步骤生成。 |

按 [运行 Web 示例](../README.md#运行-web-示例)打包，从本地 HTTP 服务打开页面。更新快照后，如需同步更新 `start()` 的内置数据，一并重建 Wasm。

[返回引擎说明](../README.md)
