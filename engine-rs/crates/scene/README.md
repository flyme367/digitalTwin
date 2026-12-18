# digitaltwin-scene

[src/lib.rs](src/lib.rs) 是共享场景类型的入口。坐标采用右手系，以米为单位，Y 轴向上。此 crate 只依赖 Rust 标准库。

| 类型 | 作用 |
| --- | --- |
| `Scene` | 保存相机和场景中的方块列表。 |
| `CameraPose` | 描述透视相机的世界坐标和观察目标，均按 XYZ 排列。 |
| `SceneCuboid` | 描述轴对齐方块的中心、XYZ 方向的完整尺寸及 sRGB 颜色，色值范围为 0 到 1。 |

修改共享字段时，检查 [FlatBuffers 转换](../protocol/src/lib.rs)、[Bevy 渲染](../render/src/lib.rs)和[工作台发布渲染器的二进制转换](../../../backend%E2%80%8C/publish/src/scene.rs)。

[返回引擎说明](../../README.md)
