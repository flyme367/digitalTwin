# 统一 Lua 5.4 跨端脚本架构（Wasmoon Web Worker + mlua Native 后台线程）

本文记录数字孪生 Bevy 引擎与工作台的统一 **Lua 5.4** 脚本运行时落地架构，严格覆盖以下四项工程原则：
1. **渲染与脚本彻底解耦**（批量快照输入 + 异步通道 + 指令队列回写 Command Pattern）
2. **双端无痛切换与方言锁定**（统一标准 Lua 5.4，禁用 Luau；`#[cfg(target_arch = "wasm32")]` 严格隔离平台层）
3. **高频 IoT 数据优化**（`FixedUpdate` 1–10Hz 降频 + `(node_id, metric)` 合并 + 扁平二进制 `DTLB` v1 + Web 端 `ArrayBuffer` Transferable 零拷贝）
4. **安全沙箱与防卡死**（统一裁剪危险库 + 指令计数/超时/内存上限 + 防 `pcall` 吞异常 + Web Worker Watchdog 自动拉起）

---

## 1. 数据流与边界

```mermaid
flowchart LR
    subgraph bevy [Bevy ECS 主渲染线程]
        staging["ScriptInputStaging<br/>节点快照 + IoT 合并 + 事件"]
        fixed["FixedUpdate (1–10Hz)<br/>dispatch_script_tick_batch"]
        bridge["ScriptBridge<br/>Sender&lt;ScriptInput&gt; / Receiver&lt;ScriptCommand&gt;"]
        drain["Update<br/>drain_script_commands → ScriptCommandInbox"]
        surface["TwinSurfaceState::patch_3d_nodes<br/>O(K) 零重建快路径"]
        staging --> fixed --> bridge
        bridge --> drain --> surface
    end

    subgraph native [Native 桌面端 · cfg(not(wasm32))]
        thread["独立 OS 线程<br/>digitaltwin-lua54-worker"]
        mlua["mlua 0.12<br/>features = lua54 + vendored"]
        thread --> mlua
    end

    subgraph web [Web 浏览器端 · cfg(wasm32)]
        worker["独立 Web Worker<br/>luaScript.worker.ts"]
        wasmoon["Wasmoon 1.16<br/>Lua 5.4 Wasm (glue.wasm)"]
        watchdog["LuaScriptWorkerHost<br/>Watchdog 超时强杀与重建"]
        worker --> wasmoon
        watchdog -.监控.-> worker
    end

    bridge <== "Native: crossbeam-channel<br/>零序列化" ==> thread
    bridge <== "Web: DTLB v1 二进制<br/>ArrayBuffer Transferable 零拷贝" ==> worker
```

### 核心边界类型（`engine-rs/crates/scripting/src/protocol.rs` & `backend‌/editor/src/lib/luaScriptWire.ts`）
- **输入通道 `ScriptInput`**：`ConfigureSandbox`、`LoadScripts`、`UnloadScript`、`ClearScripts`、`TickBatch(TickBatchSnapshot)`、`DispatchEvent`、`Shutdown`。
- **输出通道 `ScriptCommand`**：
  - 场景回写：`PatchNodes`（位掩码 1:1 对应 `NodeLivePatch` / `TwinSurfaceState::patch_3d_nodes`）、`SwitchNodeState`、`SelectNodes`、`SetCameraPose`、`FlyToPreset`。
  - 业务反馈：`RaiseAlarm`、`EmitEvent`、`Log`、`ScriptError`、`BatchComplete`（用于背压控制与耗时指标）。

---

## 2. 跨端差异与 Cargo 特性对照

| 维度 | Web 端 (`wasm32-unknown-unknown`) | Native 桌面端 (`not(target_arch = "wasm32")`) |
| --- | --- | --- |
| Lua 引擎 | `wasmoon@^1.16.0`（Lua 5.4 Wasm，`glue.wasm` ~271 KB） | `mlua = { version = "0.12", features = ["lua54", "vendored"] }` |
| Lua 方言 | 严格标准 **Lua 5.4**（禁用 Luau） | 严格标准 **Lua 5.4**（**禁止**开启 `luau` 特性） |
| 隔离执行模型 | 独立模块 Web Worker (`luaScript.worker.ts`) | 独立后台 OS 线程 (`digitaltwin-lua54-worker`) |
| 通信载体 | `DTLB` v1 扁平二进制 + `postMessage(buf, [buf])` Transferable 零拷贝 | `crossbeam-channel` 类型化 Rust 结构体直接传递（零序列化） |
| 平台依赖隔离 | `js-sys`、`wasm-bindgen`、`web-sys` 仅存在于 `crates/scripting/src/runtime/wasm.rs` | `crossbeam-channel`、`mlua` 仅存在于 `crates/scripting/src/runtime/native.rs` |
| Bevy 业务 System | `TwinScriptingPlugin` (`plugin.rs`) **零 `web_sys` / 零 `#[cfg]`** | 复用完全相同的 `TwinScriptingPlugin` |
| 防卡死机制 | 沙箱 `debug.sethook` 指令计数 + 墙钟截止 + `setMemoryMax` 分配器上限 + 主线程 Watchdog `worker.terminate()` 自动拉起 | `mlua::Lua::set_hook` C 层指令计数 + 墙钟截止 + `set_memory_limit` 分配器上限 + OOM 后自动 GC 恢复 |

---

## 3. 统一 Lua 5.4 沙箱与脚本 API

两端加载**字节级完全一致**的启动脚本（`engine-rs/crates/scripting/src/sandbox_prelude.lua` 与 `backend‌/editor/src/lib/luaScriptPrelude.ts`，已由单测强校验）：
- **全局裁剪**：移除 `io`、`os`、`package`、`debug`、`dofile`、`loadfile`、`require`、`collectgarbage` 及 `string.dump`。
- **字节码禁用**：`load` 强制锁定文本模式 `"t"`，拒绝 `\x1bLua` 二进制字节码并绑定到脚本独立 `_ENV`。
- **共享库与快照深度只读冻结**：`math`、`string`、`table`、`utf8`、`coroutine`、`twin` 以及 `snapshot.nodes` / `telemetry_list` / `events` 均深度冻结并受 `rawset`/`setmetatable` 保护（禁止 `rawset` 绕过与 `__gc` 析构逃逸）；字符串元表指向裁剪后的 `safe_string` 且锁定 `getmetatable("") == false`。
- **全链路防逃逸与防 C 层卡死**：包装 `pcall`、`xpcall`、`coroutine.resume`/`wrap`/`close`，使子协程在两端（Wasmoon `debug.sethook(co, ...)` 与 mlua `Thread::set_hook`）继承同一燃料/超时钩子且不可吞噬中止信号；防止 Lua 5.4 `<close>` 覆盖中止原因；对 `string.find`/`match`/`gmatch`/`gsub` 限制量词数量与目标长度以拦截灾难性回溯；Web 端主线程 Watchdog 连续超时达阈值触发熔断。
- **持久化兼容**：通过 `-- @lang: lua54` / `-- @hook:` / `-- @settings:` 合法 Lua 注释头无损透传现有 `DTCD`/`DTPJ` FlatBuffers（`TwinExtensionScript.code`）。

### 统一脚本回调与 `twin` 命令接口
- 生命周期回调：`on_init(ctx)`、`on_tick(snapshot, ctx)`、`on_telemetry(samples, ctx)`、`on_event(ev, ctx)`、`on_destroy(ctx)`。
- 命令写入（同一 tick 内自动按 `(slot_id, node_id)` 合并）：`twin.set_position`、`twin.set_rotation`、`twin.set_scale`、`twin.set_visible`、`twin.set_opacity`、`twin.patch_node`、`twin.switch_state`、`twin.select_nodes`、`twin.set_camera_pose`、`twin.fly_to_preset`、`twin.raise_alarm`、`twin.emit_event`、`twin.log`、`twin.get_node`、`twin.get_telemetry`、`twin.state`。

---

## 4. 模块清单与后续演进

### 已落地模块
- `engine-rs/crates/scene/src/twin_v2.rs`：纯 Lua 5.4 `-- @lang:`/`-- @hook:`/`-- @settings:` pragma 解析与剥离辅助。
- `engine-rs/crates/scripting/`：`digitaltwin-scripting` crate（`protocol`、`wire` (`DTLB` v1)、`sandbox_prelude.lua`、`runtime::{native, wasm}`、`plugin::TwinScriptingPlugin`）。
- `engine-rs/crates/render/src/scripting_bridge.rs`：`ScriptCommand` 与 `TwinSurfaceState::patch_3d_nodes` O(K) 零重建桥接。
- `engine-rs/crates/web/src/twin_canvas.rs`：`TwinCanvas` 二进制批处理与 Worker 桥接接口（`snapshot_lua_tick_batch`、`apply_lua_command_batch`、`attach_lua_worker`、`detach_lua_worker`、`send_lua_input_batch`、`sync_lua_scripts_from_scene`、`dispatch_lua_tick_to_worker`）。
- `backend‌/editor/src/lib/luaScript{Wire,Prelude,Sandbox,Host}.ts` & `luaScript.worker.ts`：Wasmoon Web Worker 运行时、二进制编解码与 Watchdog 宿主。
- `backend‌/editor/src/components/{InspectorPanel,ProjectPreview}.tsx` & `backend‌/editor/src/charts/publishedBoard.ts`：纯 Lua 5.4 编辑器官方模板、实时 Wasmoon 语法校验及预览/发布态统一沙箱运行时。

### 后续演进点
1. **`digitaltwin-player` 原生播放器接入**：直接在原生 Bevy App 注册 `TwinScriptingPlugin` 并调用 `ScriptRuntimeHandle::spawn_native(...)`，通过 `apply_script_commands_to_surface` 无缝复用全部逻辑。
2. **订阅过滤（Node Interest Mask）**：节点规模达到数万级时，按脚本声明关注的 node ID / 前缀过滤快照打包，进一步降低 `TickBatch` 字节体积。
3. **增量脏节点快照**：仅在节点 transform/visible 相对上次 `tick_seq` 发生变更时写入 `TickBatch`，配合 IoT 变更事件实现空闲态零带宽。
