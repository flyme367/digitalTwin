# 数字孪生渲染引擎

当前交付目标是浏览器上的 `wasm32-unknown-unknown`。默认后端是 WebGPU，也可按需构建 WebGL2 版本。

[项目总览](../README.md)列出了完整工作台及其发布入口。本目录的 [Cargo.toml](Cargo.toml) 声明引擎 Workspace 和共享依赖，[web/](web/README.md) 提供独立的浏览器示例。

## Crate 分层

| Crate | 职责 | 直接依赖 |
| --- | --- | --- |
| [digitaltwin-scene](crates/scene/README.md) | 描述场景、相机和物体。场景坐标使用米，Y 轴向上。 | Rust 标准库 |
| [digitaltwin-protocol](crates/protocol/README.md) | 定义 FlatBuffers schema，验证并编解码场景快照。 | `digitaltwin-scene`、`flatbuffers` |
| [digitaltwin-render](crates/render/README.md) | 将场景转换成 Bevy 的相机、网格、材质和灯光。 | `digitaltwin-scene`、Bevy |
| [digitaltwin-charts](crates/charts/README.md) | 验证 DTCH 图表快照并绘制工作台和发布页图表。 | Bevy、`bevy_egui`、FlatBuffers |
| [digitaltwin-web](crates/web/README.md) | 接收 Canvas 选择器和快照字节，配置浏览器窗口并启动渲染循环。 | `digitaltwin-scene`、`digitaltwin-protocol`、`digitaltwin-render`、Bevy 的 Web 功能、`wasm-bindgen`、`web-sys` |

Web 入口通过协议层将字节解码为场景，再通过 `add_scene` 将纯 Rust 场景数据交给渲染层。各端入口负责安装 Bevy 插件和选择窗口与图形后端。将来接入桌面端时，新增桌面入口 crate 即可复用场景、协议与渲染层。

## 按需引入依赖

- Workspace 集中声明共享依赖。Bevy 关闭默认 features，渲染层只启用标准库和当前使用的 PBR 渲染。Web 层在 `wasm32-unknown-unknown` 下启用 Canvas 窗口、浏览器日志和选定的渲染后端。[Bevy 0.20.1 features](https://github.com/bevyengine/bevy/blob/v0.20.1/docs/cargo_features.md)
- 接入模型时，在渲染层按实际资源格式启用 `bevy_gltf` 和所需的纹理解码。若平台需要共享独立的资源解析逻辑，再提取资源 crate，由各端读取或下载数据并传入字节。
- 接入实时孪生数据时，让场景层持有对象 ID 和更新数据，让渲染层维护对象 ID 到 Bevy 实体的映射。协议层按实际消息补充 schema，网络连接由各端入口或其宿主应用管理。

## FlatBuffers 通讯协议

[场景快照 schema](crates/protocol/schema/scene_snapshot.fbs) 定义了 `SceneSnapshot`，文件标识为 `DTSC`，字段包含相机位置、观察目标和方块。每条消息携带一个无长度前缀的 FlatBuffer，可通过 HTTP 响应体或 WebSocket 二进制消息传输。

Rust 调用 `encode_scene_snapshot(&scene)` 和 `decode_scene_snapshot(&bytes)` 生成和读取快照。浏览器把收到的数据封装为 `Uint8Array`，再调用 `start_from_flatbuffers("#canvas-id", bytes)`。当前这条消息用于初始化场景。

生成的 Rust 绑定随源码保存。修改 schema 后，用 [flatc 25.12.19](https://github.com/google/flatbuffers/releases/tag/v25.12.19) 在 `engine-rs` 中重新生成绑定和示例包。扩展已有消息时，在 table 末尾追加可选字段并保持已发布字段的布局。[FlatBuffers schema 演进规则](https://flatbuffers.dev/evolution/)

```sh
flatc --rust -o crates/protocol/src crates/protocol/schema/scene_snapshot.fbs
cargo run --locked -p digitaltwin-protocol --example write_demo_scene -- web/demo_scene.dtscene
```

## 运行 Web 示例

在 `engine-rs` 下执行。打包所用的 `wasm-bindgen` CLI 版本需与 `Cargo.lock` 中的库版本一致。`--remove-name-section` 移除 Wasm 的调试名称，减少浏览器下载量。[wasm-bindgen CLI](https://wasm-bindgen.github.io/wasm-bindgen/reference/cli.html)

```sh
rustup target add wasm32-unknown-unknown
cargo install --locked --version 0.2.130 --root target/wasm-tools wasm-bindgen-cli
cargo build --locked -p digitaltwin-web --target wasm32-unknown-unknown --release
target/wasm-tools/bin/wasm-bindgen --target web --out-dir web/pkg --remove-name-section \
  target/wasm32-unknown-unknown/release/digitaltwin_web.wasm
python3 -m http.server --bind 127.0.0.1 --directory web 8000
```

用支持 WebGPU 的浏览器打开 [127.0.0.1:8000](http://127.0.0.1:8000/)，页面会请求 Web 目录中的示例快照并在 Canvas 中绘制方块。WebGPU 要求安全上下文，本地开发可用环回地址，线上部署使用 HTTPS。[WebGPU 规范](https://www.w3.org/TR/webgpu/#navigatorgpu) [安全上下文规范](https://w3c.github.io/webappsec-secure-contexts/#is-origin-trustworthy)

接入前端 Canvas 时，等元素挂载后调用生成模块的 `init()`，再传入快照启动场景。`start("#canvas-id")` 仍可直接加载内置示例快照。每个页面启动一次。`uses_webgpu()` 返回当前产物是否使用 WebGPU。

### WebGL2 兼容构建

将上面的 `cargo build` 替换为以下命令，然后重新运行 `wasm-bindgen`。同时发布两种版本时，用 `--out-dir` 将同名产物输出到不同目录。[Bevy 0.20.1 Web 后端](https://github.com/bevyengine/bevy/blob/v0.20.1/examples/README.md#webgl2-and-webgpu)

```sh
cargo build --locked -p digitaltwin-web --target wasm32-unknown-unknown --release \
  --no-default-features --features webgl2
```

## 查看依赖

锁文件记录整个 Workspace 的解析结果。用以下命令分别查看场景层和 Web 目标实际启用的依赖。

```sh
cargo tree --locked -p digitaltwin-scene
cargo tree --locked -p digitaltwin-protocol
cargo tree --locked -p digitaltwin-web --target wasm32-unknown-unknown -e features
```

## Rust 风格与检查

本 Workspace 以三份上游规范原文作为风格契约（未改写、未翻译）：[Google Rust Style Guide](docs/reference/google-rust-style.md)、[Rust API Guidelines](docs/reference/rust-api-guidelines.md)、[The Rust Style Guide (nightly)](docs/reference/rust-style-guide.md)。文档约束与 Clippy / rustfmt 的对应关系见 [docs/rust-constraints-and-clippy.md](docs/rust-constraints-and-clippy.md)。

约束通过 `Cargo.toml` 的 `[workspace.lints]`、`clippy.toml`、`rustfmt.toml` 落地，各 crate 已用 `[lints] workspace = true` 继承。日常检查：

```sh
scripts/check-style.sh              # fmt --check + clippy --workspace --all-targets
scripts/check-style.sh --strict     # 把告警当失败（待基线清零后启用）
scripts/check-style.sh --nightly    # 追加 Google 的 nightly rustfmt 选项
scripts/check-style.sh --fix        # 执行 cargo fmt --all
```

`rustfmt-nightly.toml` 中的 `imports_granularity`、`hex_literal_case`、`format_macro_matchers` 需要 nightly；当前 `cargo fmt --check` 仍有历史差异（含 FlatBuffers 生成代码），执行 `--fix` 前请确认。生成的 `*_generated.rs` 在 `mod` 声明处已按规约豁免，新增手写代码必须满足 workspace lints。
