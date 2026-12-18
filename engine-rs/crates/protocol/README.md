# digitaltwin-protocol

此 crate 在共享的 Rust 场景类型和 FlatBuffers 字节之间转换。当前消息是用于初始化场景的 `SceneSnapshot`，文件标识为 `DTSC`，消息体为一个无长度前缀的 FlatBuffer。

统一画布使用 `DTCD`，其中 `WidgetConfig` 包含文本表格的列和行、词云词条及权重。更新 [canvas_document.fbs](schema/canvas_document.fbs) 后，可运行 `sh crates/protocol/generate_canvas_document.sh` 同步 Rust 和编辑器 TypeScript 绑定。

| 入口 | 作用 |
| --- | --- |
| [schema/scene_snapshot.fbs](schema/scene_snapshot.fbs) | 定义相机、方块和场景快照的跨语言格式。 |
| [src/lib.rs](src/lib.rs) | 导出 `encode_scene_snapshot` 和 `decode_scene_snapshot`。解码时检查文件标识、缓冲区布局和场景字段。 |
| [src/scene_snapshot_generated.rs](src/scene_snapshot_generated.rs) | 保存 `flatc` 生成的 Rust 绑定。修改协议后由 schema 重新生成。 |
| [examples/write_demo_scene.rs](examples/write_demo_scene.rs) | 将示例场景编码到命令行指定的文件，供浏览器示例使用。 |

修改 schema 后按 [引擎协议说明](../../README.md#flatbuffers-通讯协议)重新生成绑定和示例快照。新增字段时，在 table 末尾追加可选字段并保留已有布局。

[返回引擎说明](../../README.md)
