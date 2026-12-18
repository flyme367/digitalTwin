# digitaltwin-render

[src/lib.rs](src/lib.rs) 导出 `add_scene(&mut App, Scene)`。平台入口安装 Bevy 的资源和渲染插件后调用此函数。函数设置背景色，并注册启动系统来创建相机、方向光、方块网格和材质。

- 修改背景、相机色调映射、灯光或基础几何体时，从 [src/lib.rs](src/lib.rs) 入手。
- [Cargo.toml](Cargo.toml) 仅为渲染层启用所需的 Bevy PBR 和标准库功能。Canvas、窗口事件循环和图形后端选项由 [Web 入口](../web/README.md)配置。

[返回引擎说明](../../README.md)
