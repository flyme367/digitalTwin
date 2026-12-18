# 看板控件

`digitaltwin-controls` 使用 `bevy_egui` 绘制二维看板控件；图表模块负责复用同一个 Bevy WebGPU 设备。编辑器与发布页将控件配置编码为 `DTCT` FlatBuffers 快照，Rust 验证快照后绘制。项目保存接口仍使用现有的项目数据格式。

组件库包含下拉菜单、分组面板、列表、按钮、弹窗、选项卡、纵向和横向菜单、搜索框、进度条、网页、天气、时间、日历、计时器、时间轴、形状、时间选择和范围、二维孪生、复选框、输入框、开关、滑动条、时间进度、颜色、上传和树控件。文本输入、选择、文件对话框和嵌入网页由浏览器提供；控件外观由 Bevy 绘制。天气显示配置的值，时间和日历使用浏览器本地时间。

组合画布可调用 `paint::draw_styled`，使用父图层的裁剪、透明度和外观配置；独立画布可调用 `paint::draw`。

浏览器统一画布可为 `ControlRenderer` 指定 `nativeTargetsOnly`，并通过 `onRuntimeSnapshot` 接收交互后的 `DTCT` 字节；该模式由外层 Bevy 画布绘制，不再创建独立 GPU 画布，用户交互同时转发给画布的 `widgetInteraction` 回调。

在编辑器右侧「样式」或「数据」中修改控件配置。二维孪生区域按 `名称, x, y, 宽, 高, #颜色` 输入，坐标基于 600×360；树节点以两个空格缩进一级。上传控件填写上传地址后，在用户选择文件时使用 `POST` 和 `files` 字段发送；网页控件使用浏览器的 iframe，目标站点须允许嵌入。运行时变更通过冒泡的 `digitaltwin:control-change` 事件暴露，`detail` 包含图层 `id`、控件 `kind` 和 `value`。当前交互规则面板与数据源仍需接入运行时，控件变更不会自动修改其他图层。

协议在 [control.fbs](schema/control.fbs)，执行 `./generate.sh` 可使用项目已有的 `flatc 25.12.19` 更新 Rust 和 TypeScript 绑定。发布产物由 `backend‌/publish/build.sh` 生成。
