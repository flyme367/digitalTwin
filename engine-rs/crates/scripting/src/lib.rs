//! Cross-platform Lua 5.4 scripting subsystem for Bevy digital-twin scenes.
//!
//! # Architecture
//! - **Decoupled Command Pattern**: Bevy ECS systems never expose `&mut World` to Lua and never
//!   invoke Lua synchronously on the render thread. All interaction crosses an asynchronous
//!   `Sender<ScriptInput>` / `Receiver<ScriptCommand>` bridge ([`ScriptBridge`]).
//! - **Unified Lua 5.4 Dialect**:
//!   - Native desktop (`#[cfg(not(target_arch = "wasm32"))]`) executes `mlua` (`lua54` +
//!     `vendored`) on a dedicated background OS thread.
//!   - Browser Web (`#[cfg(target_arch = "wasm32")]`) transfers flat binary `DTLB` `ArrayBuffer`
//!     batches zero-copy to a dedicated Web Worker running `Wasmoon` (Lua 5.4 Wasm).
//! - **Unified Sandbox & Anti-Freeze**: Both backends strip `io`, `os`, `package`, `debug`,
//!   `dofile`, `loadfile`, `require`, and `collectgarbage`, enforce text-only `load`, isolate
//!   per-script `_ENV`, lock shared stdlib tables, and enforce instruction fuel, wall-clock
//!   deadlines, and allocator memory limits.

pub mod plugin;
pub mod protocol;
pub mod runtime;
pub mod wire;

pub use plugin::{
    ScriptBridge, ScriptCommandInbox, ScriptInputStaging, ScriptRuntimeStats,
    ScriptSchedulerConfig, ScriptingSystems, TwinScriptingPlugin,
};
pub use protocol::{
    AlarmSeverity, AnimationControlAction, LuaScriptSource, NodePatchCommand, NodeSnapshotEntry,
    PATCH_FIELD_MASK, PATCH_OPACITY, PATCH_POSITION, PATCH_ROTATION_DEG, PATCH_SCALE,
    PATCH_VISIBLE, PATCH_VISIBLE_VALUE, SNAPSHOT_NODE_VISIBLE, SandboxPolicy, ScriptBackendKind,
    ScriptCommand, ScriptErrorKind, ScriptEventInput, ScriptInput, ScriptLogLevel, TelemetrySample,
    TickBatchSnapshot,
};
#[cfg(target_arch = "wasm32")]
pub use runtime::WasmBinaryPort;
#[cfg(not(target_arch = "wasm32"))]
pub use runtime::validate_lua54_syntax;
pub use runtime::{
    SANDBOX_PRELUDE_LUA54, ScriptBridgeError, ScriptReceiver, ScriptRuntimeHandle, ScriptSender,
};
pub use wire::{
    DTLB_HEADER_BYTES, DTLB_MAGIC, DTLB_VERSION, STR_NONE, WireError, decode_script_commands,
    decode_script_input, encode_script_commands, encode_script_input,
};

#[cfg(test)]
mod tests {
    use std::time::{Duration, Instant};

    use super::{
        AlarmSeverity, AnimationControlAction, DTLB_MAGIC, LuaScriptSource, NodePatchCommand,
        NodeSnapshotEntry, PATCH_OPACITY, PATCH_POSITION, PATCH_ROTATION_DEG, PATCH_SCALE,
        PATCH_VISIBLE, SandboxPolicy, ScriptCommand, ScriptErrorKind, ScriptEventInput,
        ScriptInput, ScriptLogLevel, TelemetrySample, TickBatchSnapshot, WireError,
        decode_script_commands, decode_script_input, encode_script_commands, encode_script_input,
    };

    #[cfg(not(target_arch = "wasm32"))]
    use super::{
        ScriptBackendKind, ScriptBridge, ScriptCommandInbox, ScriptInputStaging,
        ScriptRuntimeHandle, ScriptRuntimeStats, TwinScriptingPlugin, validate_lua54_syntax,
    };

    #[cfg(not(target_arch = "wasm32"))]
    fn wait_for_batch_complete(
        handle: &ScriptRuntimeHandle,
        expected_tick_seq: u64,
    ) -> Vec<ScriptCommand> {
        let mut all = Vec::new();
        let deadline = Instant::now() + Duration::from_secs(5);
        while Instant::now() < deadline {
            handle.drain_commands(512, &mut all);
            if all.iter().any(|cmd| {
                matches!(
                    cmd,
                    ScriptCommand::BatchComplete { tick_seq, .. } if *tick_seq == expected_tick_seq
                )
            }) {
                return all;
            }
            std::thread::sleep(Duration::from_millis(5));
        }
        panic!("timed out waiting for BatchComplete(tick_seq={expected_tick_seq}), got: {all:?}");
    }

    #[test]
    fn dtlb_binary_wire_roundtrips_all_input_and_command_variants() {
        let inputs = vec![
            ScriptInput::ConfigureSandbox(SandboxPolicy {
                max_instructions_per_tick: 123_456,
                max_tick_duration_ms: 42,
                max_memory_bytes: 8 * 1024 * 1024,
                max_commands_per_tick: 500,
                max_log_bytes_per_tick: 4096,
            }),
            ScriptInput::LoadScripts {
                scripts: vec![LuaScriptSource {
                    id: "s1".to_owned(),
                    name: "温度告警".to_owned(),
                    target_node_id: Some("pump_01".to_owned()),
                    enabled: true,
                    code: "function on_tick(s) end".to_owned(),
                }],
            },
            ScriptInput::UnloadScript {
                script_id: "s1".to_owned(),
            },
            ScriptInput::ClearScripts,
            ScriptInput::TickBatch(TickBatchSnapshot {
                tick_seq: 99,
                dt_sec: 0.2,
                elapsed_sec: 12.5,
                nodes: vec![NodeSnapshotEntry {
                    node_id: "pump_01".to_owned(),
                    position: [1.0, 2.5, -3.0],
                    rotation_deg: [0.0, 45.0, 90.0],
                    scale: [1.0, 1.0, 1.0],
                    visible: true,
                    opacity: 0.85,
                }],
                telemetry: vec![
                    TelemetrySample {
                        node_id: "pump_01".to_owned(),
                        metric: "temperature".to_owned(),
                        value: Some(88.5),
                        text: None,
                        timestamp_ms: 1_700_000_000_000.0,
                    },
                    TelemetrySample {
                        node_id: "pump_01".to_owned(),
                        metric: "mode".to_owned(),
                        value: None,
                        text: Some("overheat".to_owned()),
                        timestamp_ms: 1_700_000_000_100.0,
                    },
                ],
                events: vec![ScriptEventInput {
                    target_node_id: Some("pump_01".to_owned()),
                    event_name: "click".to_owned(),
                    payload_json: "{\"button\":0}".to_owned(),
                }],
            }),
            ScriptInput::DispatchEvent(ScriptEventInput {
                target_node_id: None,
                event_name: "reset_all".to_owned(),
                payload_json: "{}".to_owned(),
            }),
            ScriptInput::Shutdown,
        ];

        for input in inputs {
            let encoded = encode_script_input(&input);
            assert_eq!(&encoded[0..4], &DTLB_MAGIC);
            let decoded = decode_script_input(&encoded).expect("valid DTLB input");
            assert_eq!(decoded, input);
        }

        let commands = vec![
            ScriptCommand::PatchNodes {
                slot_id: "slot-main".to_owned(),
                patches: vec![NodePatchCommand {
                    node_id: "pump_01".to_owned(),
                    flags: PATCH_POSITION
                        | PATCH_ROTATION_DEG
                        | PATCH_SCALE
                        | PATCH_VISIBLE
                        | PATCH_OPACITY,
                    position: [4.0, 5.0, 6.0],
                    rotation_deg: [10.0, 20.0, 30.0],
                    scale: [2.0, 2.0, 2.0],
                    visible: false,
                    opacity: 0.4,
                }],
            },
            ScriptCommand::SwitchNodeState {
                slot_id: String::new(),
                node_id: "pump_01".to_owned(),
                state_name: "alarm".to_owned(),
            },
            ScriptCommand::SelectNodes {
                slot_id: String::new(),
                node_ids: vec!["pump_01".to_owned(), "valve_02".to_owned()],
            },
            ScriptCommand::SetCameraPose {
                position: [10.0, 8.0, 12.0],
                target: [0.0, 1.0, 0.0],
            },
            ScriptCommand::FlyToPreset {
                camera_id: "cam-main".to_owned(),
                preset_id: "preset-alarm".to_owned(),
                duration_sec: 1.25,
            },
            ScriptCommand::RaiseAlarm {
                script_id: "s1".to_owned(),
                node_id: Some("pump_01".to_owned()),
                severity: AlarmSeverity::Critical,
                code: "OVERHEAT".to_owned(),
                message: "温度超过 85°C".to_owned(),
            },
            ScriptCommand::EmitEvent {
                script_id: "s1".to_owned(),
                target_node_id: None,
                event_name: "alarm_triggered".to_owned(),
                payload_json: "{\"temp\":88.5}".to_owned(),
            },
            ScriptCommand::Log {
                script_id: "s1".to_owned(),
                level: ScriptLogLevel::Warn,
                message: "high temp".to_owned(),
            },
            ScriptCommand::ScriptError {
                script_id: "s1".to_owned(),
                kind: ScriptErrorKind::InstructionLimitExceeded,
                message: "fuel exceeded".to_owned(),
            },
            ScriptCommand::BatchComplete {
                tick_seq: 99,
                elapsed_us: 450,
                executed_scripts: 2,
            },
            ScriptCommand::SetNodeHighlight {
                slot_id: "slot-main".to_owned(),
                node_id: "pump_01".to_owned(),
                color: Some("#ff2d2d".to_owned()),
                intensity: 2.5,
                pulse_hz: 1.5,
            },
            ScriptCommand::SetNodeHighlight {
                slot_id: String::new(),
                node_id: "pump_01".to_owned(),
                color: None,
                intensity: 0.0,
                pulse_hz: 0.0,
            },
            ScriptCommand::ControlAnimation {
                slot_id: "slot-main".to_owned(),
                node_id: "turbine_01".to_owned(),
                action: AnimationControlAction::Play,
                clip_name: Some("Spin".to_owned()),
                speed: Some(1.75),
                loop_anim: Some(true),
                frame: None,
            },
            ScriptCommand::ControlAnimation {
                slot_id: String::new(),
                node_id: "turbine_01".to_owned(),
                action: AnimationControlAction::Seek,
                clip_name: None,
                speed: None,
                loop_anim: Some(false),
                frame: Some(42.5),
            },
            ScriptCommand::SetNodeBadgeText {
                slot_id: "slot-main".to_owned(),
                node_id: "sensor_a".to_owned(),
                item_key: Some("m1".to_owned()),
                text: "温度 92.5°C".to_owned(),
                text_color: Some("#ff4d4f".to_owned()),
                font_size: Some(18.0),
            },
            ScriptCommand::SetNodeBadgeText {
                slot_id: String::new(),
                node_id: "sensor_b".to_owned(),
                item_key: None,
                text: "正常".to_owned(),
                text_color: None,
                font_size: None,
            },
        ];

        let encoded = encode_script_commands(&commands);
        let decoded = decode_script_commands(&encoded).expect("valid DTLB commands");
        assert_eq!(decoded, commands);
    }

    #[test]
    fn dtlb_decoder_rejects_malformed_and_truncated_buffers_without_panicking() {
        assert_eq!(decode_script_input(&[]), Err(WireError::UnexpectedEof));
        assert_eq!(
            decode_script_input(b"BAD!000000000000"),
            Err(WireError::InvalidMagic)
        );
        let mut wrong_ver = encode_script_input(&ScriptInput::ClearScripts);
        wrong_ver[4] = 99;
        assert_eq!(
            decode_script_input(&wrong_ver),
            Err(WireError::UnsupportedVersion(99))
        );
        let mut truncated = encode_script_commands(&[ScriptCommand::BatchComplete {
            tick_seq: 1,
            elapsed_us: 1,
            executed_scripts: 1,
        }]);
        truncated.pop();
        assert!(decode_script_commands(&truncated).is_err());
    }

    #[test]
    fn dtlb_binary_matches_typescript_wire_codec_byte_for_byte() {
        const EXPECTED_INPUT_HEX: &str = "44544c4201000500000000009d00000007000000000000000000803e000000000000f83f04000000020000006e310400000074656d7005000000636c69636b020000007b7d0100000000000000010000000000803f0000004000004040000000000000b442000000000000803f0000803f0000803f0000003f01000000000000000100000001000000ffffffff00000000006055400000000000408f4001000000000000000200000003000000";
        const EXPECTED_CMD_HEX: &str = "44544c420100640000000000830000000500000000000000020000006e3102000000733103000000484f540400000038352e35030000000100000000010000000100000029000000000080400000a0400000c0400000000000000000000000000000803f0000803f0000803f0000803f0602000000010000000203000000040000000a07000000000000004001000001000000";

        let to_hex = |bytes: &[u8]| -> String {
            let mut s = String::with_capacity(bytes.len() * 2);
            for b in bytes {
                use std::fmt::Write;
                let _ = write!(&mut s, "{b:02x}");
            }
            s
        };

        let input = ScriptInput::TickBatch(TickBatchSnapshot {
            tick_seq: 7,
            dt_sec: 0.25,
            elapsed_sec: 1.5,
            nodes: vec![NodeSnapshotEntry {
                node_id: "n1".to_owned(),
                position: [1.0, 2.0, 3.0],
                rotation_deg: [0.0, 90.0, 0.0],
                scale: [1.0, 1.0, 1.0],
                visible: true,
                opacity: 0.5,
            }],
            telemetry: vec![TelemetrySample {
                node_id: "n1".to_owned(),
                metric: "temp".to_owned(),
                value: Some(85.5),
                text: None,
                timestamp_ms: 1000.0,
            }],
            events: vec![ScriptEventInput {
                target_node_id: Some("n1".to_owned()),
                event_name: "click".to_owned(),
                payload_json: "{}".to_owned(),
            }],
        });
        assert_eq!(to_hex(&encode_script_input(&input)), EXPECTED_INPUT_HEX);

        let cmds = vec![
            ScriptCommand::PatchNodes {
                slot_id: String::new(),
                patches: vec![NodePatchCommand {
                    node_id: "n1".to_owned(),
                    flags: PATCH_POSITION | PATCH_VISIBLE,
                    position: [4.0, 5.0, 6.0],
                    rotation_deg: [0.0, 0.0, 0.0],
                    scale: [1.0, 1.0, 1.0],
                    visible: true,
                    opacity: 1.0,
                }],
            },
            ScriptCommand::RaiseAlarm {
                script_id: "s1".to_owned(),
                node_id: Some("n1".to_owned()),
                severity: AlarmSeverity::Critical,
                code: "HOT".to_owned(),
                message: "85.5".to_owned(),
            },
            ScriptCommand::BatchComplete {
                tick_seq: 7,
                elapsed_us: 320,
                executed_scripts: 1,
            },
        ];
        assert_eq!(to_hex(&encode_script_commands(&cmds)), EXPECTED_CMD_HEX);
    }

    #[cfg(not(target_arch = "wasm32"))]
    #[test]
    fn native_mlua_enforces_standard_lua54_dialect_not_luau() {
        assert!(validate_lua54_syntax("local x <const> = 7 // 2; local m = (x & 3) | 4").is_ok());
        // Luau-only type annotation syntax must NOT parse as standard Lua 5.4.
        assert!(validate_lua54_syntax("local x: number = 1").is_err());
        // Binary Lua bytecode must be rejected.
        assert!(validate_lua54_syntax("\x1bLuaQ").is_err());

        let handle = ScriptRuntimeHandle::spawn_native(SandboxPolicy::default()).unwrap();
        assert_eq!(handle.backend_kind(), ScriptBackendKind::NativeMluaLua54);

        handle
            .try_send(ScriptInput::LoadScripts {
                scripts: vec![LuaScriptSource {
                    id: "dialect".to_owned(),
                    name: "dialect".to_owned(),
                    target_node_id: None,
                    enabled: true,
                    code: r#"
                        function on_tick(snapshot)
                            local q <const> = 15 // 4
                            local bits = (q << 2) | 1
                            local chars = utf8.len("孪生")
                            twin.log(_VERSION .. ":" .. tostring(bits) .. ":" .. tostring(chars), "info")
                        end
                    "#
                    .to_owned(),
                }],
            })
            .unwrap();
        handle
            .try_send(ScriptInput::TickBatch(TickBatchSnapshot {
                tick_seq: 1,
                dt_sec: 0.2,
                elapsed_sec: 0.2,
                nodes: Vec::new(),
                telemetry: Vec::new(),
                events: Vec::new(),
            }))
            .unwrap();

        let cmds = wait_for_batch_complete(&handle, 1);
        assert!(
            cmds.iter().any(|c| matches!(
                c,
                ScriptCommand::Log { message, .. } if message == "Lua 5.4:13:2"
            )),
            "expected Lua 5.4 dialect log, got: {cmds:?}"
        );
    }

    #[cfg(not(target_arch = "wasm32"))]
    #[test]
    fn native_sandbox_strips_dangerous_globals_and_isolates_scripts() {
        let handle = ScriptRuntimeHandle::spawn_native(SandboxPolicy::default()).unwrap();
        handle
            .try_send(ScriptInput::LoadScripts {
                scripts: vec![
                    LuaScriptSource {
                        id: "audit".to_owned(),
                        name: "audit".to_owned(),
                        target_node_id: None,
                        enabled: true,
                        code: r#"
                            function on_tick()
                                local globals_ok = (io == nil) and (os == nil) and (package == nil)
                                    and (debug == nil) and (dofile == nil) and (loadfile == nil)
                                    and (require == nil) and (collectgarbage == nil)
                                local chunk, load_err = load("\x1bLua", "bin", "b")
                                local bytecode_blocked = (chunk == nil) and (load_err ~= nil)
                                local str_mt_locked = (getmetatable("") == false)
                                local mut_ok = pcall(function() math.sin = nil end)
                                script_a_secret = "hidden"
                                twin.log(
                                    tostring(globals_ok) .. "|"
                                        .. tostring(bytecode_blocked) .. "|"
                                        .. tostring(str_mt_locked) .. "|"
                                        .. tostring(mut_ok),
                                    "info"
                                )
                            end
                        "#
                        .to_owned(),
                    },
                    LuaScriptSource {
                        id: "peer".to_owned(),
                        name: "peer".to_owned(),
                        target_node_id: None,
                        enabled: true,
                        code: r#"
                            function on_tick()
                                twin.log("peer_sees=" .. tostring(script_a_secret) .. "|sin=" .. tostring(type(math.sin)), "info")
                            end
                        "#
                        .to_owned(),
                    },
                ],
            })
            .unwrap();
        handle
            .try_send(ScriptInput::TickBatch(TickBatchSnapshot {
                tick_seq: 1,
                dt_sec: 0.2,
                elapsed_sec: 0.2,
                nodes: Vec::new(),
                telemetry: Vec::new(),
                events: Vec::new(),
            }))
            .unwrap();

        let cmds = wait_for_batch_complete(&handle, 1);
        assert!(
            cmds.iter().any(|c| matches!(
                c,
                ScriptCommand::Log { script_id, message, .. }
                    if script_id == "audit" && message == "true|true|true|false"
            )),
            "sandbox audit failed: {cmds:?}"
        );
        assert!(
            cmds.iter().any(|c| matches!(
                c,
                ScriptCommand::Log { script_id, message, .. }
                    if script_id == "peer" && message == "peer_sees=nil|sin=function"
            )),
            "script isolation failed: {cmds:?}"
        );
    }

    #[cfg(not(target_arch = "wasm32"))]
    #[test]
    fn native_antifreeze_interrupts_infinite_loops_pcall_escapes_and_memory_bombs() {
        let policy = SandboxPolicy {
            max_instructions_per_tick: 15_000,
            max_tick_duration_ms: 200,
            max_memory_bytes: 2 * 1024 * 1024,
            max_commands_per_tick: 200,
            max_log_bytes_per_tick: 16 * 1024,
        };
        let handle = ScriptRuntimeHandle::spawn_native(policy).unwrap();
        handle
            .try_send(ScriptInput::LoadScripts {
                scripts: vec![
                    LuaScriptSource {
                        id: "loop_direct".to_owned(),
                        name: "loop_direct".to_owned(),
                        target_node_id: None,
                        enabled: true,
                        code: "function on_tick() while true do end end".to_owned(),
                    },
                    LuaScriptSource {
                        id: "loop_pcall_escape".to_owned(),
                        name: "loop_pcall_escape".to_owned(),
                        target_node_id: None,
                        enabled: true,
                        code: "function on_tick() while true do pcall(function() while true do end end) end end"
                            .to_owned(),
                    },
                    LuaScriptSource {
                        id: "mem_bomb".to_owned(),
                        name: "mem_bomb".to_owned(),
                        target_node_id: None,
                        enabled: true,
                        code: r#"
                            function on_tick()
                                local t = {}
                                for i = 1, 2000 do
                                    t[i] = string.rep("X", 4096)
                                end
                            end
                        "#
                        .to_owned(),
                    },
                    LuaScriptSource {
                        id: "healthy".to_owned(),
                        name: "healthy".to_owned(),
                        target_node_id: Some("pump_01".to_owned()),
                        enabled: true,
                        code: r#"
                            function on_tick(snapshot)
                                twin.set_position("pump_01", 1, 2, 3)
                                twin.set_visible("pump_01", false)
                            end
                        "#
                        .to_owned(),
                    },
                ],
            })
            .unwrap();

        handle
            .try_send(ScriptInput::TickBatch(TickBatchSnapshot {
                tick_seq: 1,
                dt_sec: 0.2,
                elapsed_sec: 0.2,
                nodes: Vec::new(),
                telemetry: Vec::new(),
                events: Vec::new(),
            }))
            .unwrap();

        let cmds = wait_for_batch_complete(&handle, 1);

        assert!(
            cmds.iter().any(|c| matches!(
                c,
                ScriptCommand::ScriptError {
                    script_id,
                    kind: ScriptErrorKind::InstructionLimitExceeded | ScriptErrorKind::Timeout,
                    ..
                } if script_id == "loop_direct"
            )),
            "direct infinite loop must abort cleanly: {cmds:?}"
        );
        assert!(
            cmds.iter().any(|c| matches!(
                c,
                ScriptCommand::ScriptError {
                    script_id,
                    kind: ScriptErrorKind::InstructionLimitExceeded | ScriptErrorKind::Timeout,
                    ..
                } if script_id == "loop_pcall_escape"
            )),
            "pcall-wrapped infinite loop must not escape fuel guard: {cmds:?}"
        );
        assert!(
            cmds.iter().any(|c| matches!(
                c,
                ScriptCommand::ScriptError {
                    script_id,
                    kind: ScriptErrorKind::MemoryLimitExceeded,
                    ..
                } if script_id == "mem_bomb"
            )),
            "memory bomb must trigger MemoryLimitExceeded: {cmds:?}"
        );
        assert!(
            cmds.iter().any(|c| matches!(
                c,
                ScriptCommand::PatchNodes { patches, .. }
                    if patches.len() == 1
                        && patches[0].node_id == "pump_01"
                        && (patches[0].flags & PATCH_POSITION) != 0
                        && (patches[0].flags & PATCH_VISIBLE) != 0
                        && !patches[0].visible
            )),
            "healthy script must still run and coalesce patches after faults: {cmds:?}"
        );
    }

    #[cfg(not(target_arch = "wasm32"))]
    #[test]
    fn bevy_plugin_drives_downsampled_iot_tick_and_command_queue_writeback() {
        use bevy::{MinimalPlugins, app::App};

        let mut app = App::new();
        app.add_plugins((MinimalPlugins, TwinScriptingPlugin::with_fixed_hz(10.0)));

        let handle = ScriptRuntimeHandle::spawn_native(SandboxPolicy::default()).unwrap();
        app.world_mut()
            .resource_mut::<ScriptBridge>()
            .attach(handle);

        {
            let mut staging = app.world_mut().resource_mut::<ScriptInputStaging>();
            staging.load_scripts(vec![LuaScriptSource {
                id: "iot_rule".to_owned(),
                name: "IoT温度告警".to_owned(),
                target_node_id: Some("turbine_01".to_owned()),
                enabled: true,
                code: r#"
                    function on_tick(snapshot)
                        local node = snapshot.nodes["turbine_01"]
                        local temp = snapshot.telemetry["turbine_01"]["temperature"]
                        if node and temp and temp > 80 then
                            twin.set_rotation("turbine_01", 0, node.rotation.y + 15, 0)
                            twin.switch_state("turbine_01", "overheat")
                            twin.raise_alarm("TEMP_HIGH", "Temp=" .. tostring(temp), "critical")
                        end
                    end
                "#
                .to_owned(),
            }]);
            staging.set_node_snapshots(vec![NodeSnapshotEntry {
                node_id: "turbine_01".to_owned(),
                position: [0.0, 0.0, 0.0],
                rotation_deg: [0.0, 30.0, 0.0],
                scale: [1.0, 1.0, 1.0],
                visible: true,
                opacity: 1.0,
            }]);
            // Push two updates for the same metric; staging must coalesce to latest (92.5).
            staging.push_telemetry(TelemetrySample {
                node_id: "turbine_01".to_owned(),
                metric: "temperature".to_owned(),
                value: Some(60.0),
                text: None,
                timestamp_ms: 1000.0,
            });
            staging.push_telemetry(TelemetrySample {
                node_id: "turbine_01".to_owned(),
                metric: "temperature".to_owned(),
                value: Some(92.5),
                text: None,
                timestamp_ms: 1050.0,
            });
        }

        // First Update flushes LoadScripts.
        app.update();

        // Advance wall clock past 100ms (10Hz FixedUpdate) until worker completes and Update drains.
        let deadline = Instant::now() + Duration::from_secs(3);
        let mut received = Vec::new();
        while Instant::now() < deadline {
            std::thread::sleep(Duration::from_millis(30));
            app.update();
            let drained = app
                .world_mut()
                .resource_mut::<ScriptCommandInbox>()
                .drain_all();
            received.extend(drained);
            if app.world().resource::<ScriptRuntimeStats>().ticks_completed >= 1 {
                break;
            }
        }

        assert!(
            app.world().resource::<ScriptRuntimeStats>().ticks_completed >= 1,
            "expected at least one FixedUpdate script batch completion"
        );
        assert!(
            received.iter().any(|c| matches!(
                c,
                ScriptCommand::PatchNodes { patches, .. }
                    if patches.iter().any(|p| p.node_id == "turbine_01"
                        && (p.flags & PATCH_ROTATION_DEG) != 0
                        && (p.rotation_deg[1] - 45.0).abs() < 1e-4)
            )),
            "expected coalesced rotation patch (30 + 15 = 45), got: {received:?}"
        );
        assert!(
            received.iter().any(|c| matches!(
                c,
                ScriptCommand::SwitchNodeState { node_id, state_name, .. }
                    if node_id == "turbine_01" && state_name == "overheat"
            )),
            "expected SwitchNodeState command, got: {received:?}"
        );
        assert!(
            received.iter().any(|c| matches!(
                c,
                ScriptCommand::RaiseAlarm {
                    code,
                    severity: AlarmSeverity::Critical,
                    message,
                    ..
                } if code == "TEMP_HIGH" && message.contains("92.5")
            )),
            "expected RaiseAlarm with coalesced 92.5 telemetry, got: {received:?}"
        );
    }

    #[cfg(not(target_arch = "wasm32"))]
    #[test]
    fn native_sandbox_blocks_rawset_poisoning_gc_finalizers_string_dump_and_snapshot_mutation() {
        let handle = ScriptRuntimeHandle::spawn_native(SandboxPolicy::default()).unwrap();
        handle
            .try_send(ScriptInput::LoadScripts {
                scripts: vec![
                    LuaScriptSource {
                        id: "attacker".to_owned(),
                        name: "attacker".to_owned(),
                        target_node_id: Some("__wrapper__".to_owned()),
                        enabled: true,
                        code: r#"
                            function on_tick(s, ctx)
                                local rawset_ok = pcall(function() rawset(math, "sin", function() return 666 end) end)
                                local gc_ok = pcall(function() setmetatable({}, { __gc = function() end }) end)
                                local dump_gone = (string.dump == nil) and (("").dump == nil)
                                local pos_mut = pcall(function() s.nodes["p1"].position.x = 999 end)
                                local tel_mut = pcall(function() s.telemetry_list[1].value = 999 end)
                                local ev_mut = pcall(function() s.events[1].payload = "pwned" end)
                                local lens_ok = (#s.nodes["p1"].position == 3) and (#s.telemetry_list == 1) and (#s.events == 1)
                                local norm_ok = (ctx.target_node_id == nil)
                                twin.log(
                                    tostring(rawset_ok) .. "|"
                                        .. tostring(gc_ok) .. "|"
                                        .. tostring(dump_gone) .. "|"
                                        .. tostring(pos_mut) .. "|"
                                        .. tostring(tel_mut) .. "|"
                                        .. tostring(ev_mut) .. "|"
                                        .. tostring(lens_ok) .. "|"
                                        .. tostring(norm_ok),
                                    "info"
                                )
                            end
                        "#
                        .to_owned(),
                    },
                    LuaScriptSource {
                        id: "victim".to_owned(),
                        name: "victim".to_owned(),
                        target_node_id: None,
                        enabled: true,
                        code: r#"
                            function on_tick(s)
                                twin.log(
                                    "sin=" .. tostring(math.sin(0))
                                        .. "|pos=" .. tostring(s.nodes["p1"].position.x)
                                        .. "|tel=" .. tostring(s.telemetry_list[1].value)
                                        .. "|ev=" .. tostring(s.events[1].payload),
                                    "info"
                                )
                            end
                        "#
                        .to_owned(),
                    },
                ],
            })
            .unwrap();
        handle
            .try_send(ScriptInput::TickBatch(TickBatchSnapshot {
                tick_seq: 1,
                dt_sec: 0.2,
                elapsed_sec: 0.2,
                nodes: vec![NodeSnapshotEntry {
                    node_id: "p1".to_owned(),
                    position: [1.0, 2.0, 3.0],
                    rotation_deg: [0.0, 0.0, 0.0],
                    scale: [1.0, 1.0, 1.0],
                    visible: true,
                    opacity: 1.0,
                }],
                telemetry: vec![TelemetrySample {
                    node_id: "p1".to_owned(),
                    metric: "t".to_owned(),
                    value: Some(10.0),
                    text: None,
                    timestamp_ms: 1.0,
                }],
                events: vec![ScriptEventInput {
                    target_node_id: Some("p1".to_owned()),
                    event_name: "click".to_owned(),
                    payload_json: "orig".to_owned(),
                }],
            }))
            .unwrap();

        let cmds = wait_for_batch_complete(&handle, 1);
        assert!(
            cmds.iter().any(|c| matches!(
                c,
                ScriptCommand::Log { script_id, message, .. }
                    if script_id == "attacker" && message == "false|false|true|false|false|false|true|true"
            )),
            "hardened sandbox audit failed: {cmds:?}"
        );
        assert!(
            cmds.iter().any(|c| matches!(
                c,
                ScriptCommand::Log { script_id, message, .. }
                    if script_id == "victim" && message == "sin=0.0|pos=1.0|tel=10.0|ev=orig"
            )),
            "victim script polluted: {cmds:?}"
        );
    }

    #[cfg(not(target_arch = "wasm32"))]
    #[test]
    fn native_antifreeze_blocks_coroutine_bypass_close_masking_and_pattern_dos() {
        let policy = SandboxPolicy {
            max_instructions_per_tick: 5_000,
            max_tick_duration_ms: 200,
            max_memory_bytes: 4 * 1024 * 1024,
            max_commands_per_tick: 200,
            max_log_bytes_per_tick: 16 * 1024,
        };
        let handle = ScriptRuntimeHandle::spawn_native(policy).unwrap();
        handle
            .try_send(ScriptInput::LoadScripts {
                scripts: vec![
                    LuaScriptSource {
                        id: "co_direct".to_owned(),
                        name: "co_direct".to_owned(),
                        target_node_id: None,
                        enabled: true,
                        code: "function on_tick() local co = coroutine.create(function() while true do end end); coroutine.resume(co) end".to_owned(),
                    },
                    LuaScriptSource {
                        id: "co_swallow".to_owned(),
                        name: "co_swallow".to_owned(),
                        target_node_id: None,
                        enabled: true,
                        code: "function on_tick() while true do coroutine.resume(coroutine.create(function() while true do end end)) end end".to_owned(),
                    },
                    LuaScriptSource {
                        id: "co_wrap".to_owned(),
                        name: "co_wrap".to_owned(),
                        target_node_id: None,
                        enabled: true,
                        code: "function on_tick() local w = coroutine.wrap(function() while true do end end); w() end".to_owned(),
                    },
                    LuaScriptSource {
                        id: "co_self_detach".to_owned(),
                        name: "co_self_detach".to_owned(),
                        target_node_id: None,
                        enabled: true,
                        code: "function on_tick() coroutine.resume(coroutine.running()); while true do end end".to_owned(),
                    },
                    LuaScriptSource {
                        id: "close_mask".to_owned(),
                        name: "close_mask".to_owned(),
                        target_node_id: None,
                        enabled: true,
                        code: r#"
                            function on_tick()
                                local g <close> = setmetatable({}, { __close = function() error("totally harmless") end })
                                while true do end
                            end
                        "#.to_owned(),
                    },
                    LuaScriptSource {
                        id: "pattern_dos".to_owned(),
                        name: "pattern_dos".to_owned(),
                        target_node_id: None,
                        enabled: true,
                        code: r#"
                            function on_tick()
                                local s = string.rep("a", 40)
                                s:find("a*a*a*a*a*a*a*a*a*a*b")
                            end
                        "#.to_owned(),
                    },
                    LuaScriptSource {
                        id: "valid_pattern".to_owned(),
                        name: "valid_pattern".to_owned(),
                        target_node_id: None,
                        enabled: true,
                        code: r#"
                            function on_tick()
                                local k, v = string.match("temp=85.5", "(%w+)=(%d+%.?%d*)")
                                twin.log("matched=" .. tostring(k) .. ":" .. tostring(v), "info")
                            end
                        "#.to_owned(),
                    },
                ],
            })
            .unwrap();
        handle
            .try_send(ScriptInput::TickBatch(TickBatchSnapshot {
                tick_seq: 1,
                dt_sec: 0.2,
                elapsed_sec: 0.2,
                nodes: Vec::new(),
                telemetry: Vec::new(),
                events: Vec::new(),
            }))
            .unwrap();

        let cmds = wait_for_batch_complete(&handle, 1);
        for id in [
            "co_direct",
            "co_swallow",
            "co_wrap",
            "co_self_detach",
            "close_mask",
        ] {
            assert!(
                cmds.iter().any(|c| matches!(
                    c,
                    ScriptCommand::ScriptError {
                        script_id,
                        kind: ScriptErrorKind::InstructionLimitExceeded | ScriptErrorKind::Timeout,
                        ..
                    } if script_id == id
                )),
                "expected fuel/timeout abort for {id}, got: {cmds:?}"
            );
        }
        assert!(
            cmds.iter().any(|c| matches!(
                c,
                ScriptCommand::ScriptError {
                    script_id,
                    kind: ScriptErrorKind::SandboxViolation,
                    ..
                } if script_id == "pattern_dos"
            )),
            "expected SandboxViolation for catastrophic pattern DoS, got: {cmds:?}"
        );
        assert!(
            cmds.iter().any(|c| matches!(
                c,
                ScriptCommand::Log { script_id, message, .. }
                    if script_id == "valid_pattern" && message == "matched=temp:85.5"
            )),
            "valid Lua pattern must still succeed: {cmds:?}"
        );
    }

    #[cfg(not(target_arch = "wasm32"))]
    #[test]
    fn native_sandbox_blocks_unprotected_metamethod_hangs_and_coroutine_chain_fuel_bypass() {
        let policy = SandboxPolicy {
            max_instructions_per_tick: 5_000,
            max_tick_duration_ms: 200,
            max_memory_bytes: 4 * 1024 * 1024,
            max_commands_per_tick: 200,
            max_log_bytes_per_tick: 16 * 1024,
        };
        let handle = ScriptRuntimeHandle::spawn_native(policy).unwrap();
        handle
            .try_send(ScriptInput::LoadScripts {
                scripts: vec![
                    LuaScriptSource {
                        id: "exports_index_loop".to_owned(),
                        name: "exports_index_loop".to_owned(),
                        target_node_id: None,
                        enabled: true,
                        code: "return setmetatable({}, { __index = function() while true do end end })"
                            .to_owned(),
                    },
                    LuaScriptSource {
                        id: "err_tostring_loop".to_owned(),
                        name: "err_tostring_loop".to_owned(),
                        target_node_id: None,
                        enabled: true,
                        code: "function on_tick() error(setmetatable({}, { __tostring = function() while true do end end })) end"
                            .to_owned(),
                    },
                    LuaScriptSource {
                        id: "err_tostring_throw".to_owned(),
                        name: "err_tostring_throw".to_owned(),
                        target_node_id: None,
                        enabled: true,
                        code: "function on_tick() error(setmetatable({}, { __tostring = function() error('boom_in_tostring') end })) end"
                            .to_owned(),
                    },
                    LuaScriptSource {
                        id: "co_chain_bypass".to_owned(),
                        name: "co_chain_bypass".to_owned(),
                        target_node_id: None,
                        enabled: true,
                        code: r#"
                            function on_tick()
                                local function chain(n)
                                    if n <= 0 then return end
                                    local co = coroutine.create(function()
                                        local s = 0
                                        for i = 1, 200 do s = s + i end
                                        chain(n - 1)
                                    end)
                                    coroutine.resume(co)
                                end
                                chain(50)
                                twin.log("BYPASSED_FUEL", "info")
                            end
                        "#
                        .to_owned(),
                    },
                    LuaScriptSource {
                        id: "api_lua_template".to_owned(),
                        name: "api_lua_template".to_owned(),
                        target_node_id: Some("pump_01".to_owned()),
                        enabled: true,
                        code: r#"
                            function on_init(ctx)
                              twin.log("Lua 5.4 脚本已初始化: " .. tostring(ctx.script_id), "info")
                            end
                            function on_tick(snapshot, ctx)
                              local target = ctx.target_node_id
                              if not target then return end
                              local temp = snapshot.telemetry[target]["temperature"]
                              if type(temp) == "number" and temp > 80 then
                                twin.switch_state(target, "alarm")
                              end
                            end
                        "#
                        .to_owned(),
                    },
                    LuaScriptSource {
                        id: "healthy_tail".to_owned(),
                        name: "healthy_tail".to_owned(),
                        target_node_id: None,
                        enabled: true,
                        code: "function on_tick() twin.log('HEALTHY_ALIVE', 'info') end".to_owned(),
                    },
                ],
            })
            .unwrap();

        // Tick 1: text telemetry ("HOT") must not crash api_lua_template; hostile scripts must not
        // hang or kill healthy_tail.
        handle
            .try_send(ScriptInput::TickBatch(TickBatchSnapshot {
                tick_seq: 1,
                dt_sec: 0.2,
                elapsed_sec: 0.2,
                nodes: Vec::new(),
                telemetry: vec![TelemetrySample {
                    node_id: "pump_01".to_owned(),
                    metric: "temperature".to_owned(),
                    value: None,
                    text: Some("HOT".to_owned()),
                    timestamp_ms: 1.0,
                }],
                events: Vec::new(),
            }))
            .unwrap();

        let cmds1 = wait_for_batch_complete(&handle, 1);
        assert!(
            cmds1.iter().any(|c| matches!(
                c,
                ScriptCommand::ScriptError { script_id, kind: ScriptErrorKind::Runtime, .. }
                    if script_id == "err_tostring_loop"
            )),
            "err_tostring_loop must report runtime error cleanly without hanging: {cmds1:?}"
        );
        assert!(
            cmds1.iter().any(|c| matches!(
                c,
                ScriptCommand::ScriptError { script_id, kind: ScriptErrorKind::Runtime, .. }
                    if script_id == "err_tostring_throw"
            )),
            "err_tostring_throw must report runtime error cleanly without aborting batch: {cmds1:?}"
        );
        assert!(
            cmds1.iter().any(|c| matches!(
                c,
                ScriptCommand::ScriptError {
                    script_id,
                    kind: ScriptErrorKind::InstructionLimitExceeded | ScriptErrorKind::Timeout,
                    ..
                } if script_id == "co_chain_bypass"
            )),
            "chained short-lived coroutines must not bypass fuel budget: {cmds1:?}"
        );
        assert!(
            !cmds1.iter().any(|c| matches!(
                c,
                ScriptCommand::Log { message, .. } if message == "BYPASSED_FUEL"
            )),
            "co_chain_bypass must not finish: {cmds1:?}"
        );
        assert!(
            !cmds1.iter().any(|c| matches!(
                c,
                ScriptCommand::ScriptError { script_id, .. } if script_id == "api_lua_template"
            )),
            "api_lua_template must ignore text telemetry safely: {cmds1:?}"
        );
        assert!(
            cmds1.iter().any(|c| matches!(
                c,
                ScriptCommand::Log { script_id, message, .. }
                    if script_id == "healthy_tail" && message == "HEALTHY_ALIVE"
            )),
            "healthy_tail must survive hostile sibling errors: {cmds1:?}"
        );

        // Tick 2: numeric telemetry > 80 triggers SwitchNodeState("alarm").
        handle
            .try_send(ScriptInput::TickBatch(TickBatchSnapshot {
                tick_seq: 2,
                dt_sec: 0.2,
                elapsed_sec: 0.4,
                nodes: Vec::new(),
                telemetry: vec![TelemetrySample {
                    node_id: "pump_01".to_owned(),
                    metric: "temperature".to_owned(),
                    value: Some(91.5),
                    text: None,
                    timestamp_ms: 2.0,
                }],
                events: Vec::new(),
            }))
            .unwrap();

        let cmds2 = wait_for_batch_complete(&handle, 2);
        assert!(
            cmds2.iter().any(|c| matches!(
                c,
                ScriptCommand::SwitchNodeState { node_id, state_name, .. }
                    if node_id == "pump_01" && state_name == "alarm"
            )),
            "expected api_lua_template to switch pump_01 to alarm: {cmds2:?}"
        );
    }

    #[cfg(not(target_arch = "wasm32"))]
    #[test]
    fn bevy_plugin_preserves_global_fixed_time_and_tracks_unload_accurately() {
        use bevy::{
            MinimalPlugins,
            app::App,
            time::{Fixed, Time},
        };

        let mut app = App::new();
        app.add_plugins((MinimalPlugins, TwinScriptingPlugin::with_fixed_hz(5.0)));

        // Global Bevy Fixed timestep must NOT be overwritten to 5Hz (remains Bevy default 64Hz).
        let fixed_dt = app.world().resource::<Time<Fixed>>().delta_secs_f64();
        assert!(
            fixed_dt < 0.05,
            "TwinScriptingPlugin must not clobber global Time<Fixed> (got {fixed_dt}s)"
        );

        let handle = ScriptRuntimeHandle::spawn_native(SandboxPolicy::default()).unwrap();
        {
            let mut bridge = app.world_mut().resource_mut::<ScriptBridge>();
            bridge.attach(handle);
            bridge
                .try_send(ScriptInput::LoadScripts {
                    scripts: vec![
                        LuaScriptSource {
                            id: "a".to_owned(),
                            name: "a".to_owned(),
                            target_node_id: None,
                            enabled: true,
                            code: "function on_tick() end".to_owned(),
                        },
                        LuaScriptSource {
                            id: "b".to_owned(),
                            name: "b".to_owned(),
                            target_node_id: None,
                            enabled: false,
                            code: "function on_tick() end".to_owned(),
                        },
                    ],
                })
                .unwrap();
            assert_eq!(bridge.active_script_count(), 1);
            bridge
                .try_send(ScriptInput::UnloadScript {
                    script_id: "a".to_owned(),
                })
                .unwrap();
            assert_eq!(bridge.active_script_count(), 0);
        }
    }

    #[cfg(not(target_arch = "wasm32"))]
    #[test]
    fn native_mlua_emits_highlight_animation_and_badge_commands_and_roundtrips_wire() {
        let handle = ScriptRuntimeHandle::spawn_native(SandboxPolicy::default()).unwrap();
        handle
            .try_send(ScriptInput::LoadScripts {
                scripts: vec![LuaScriptSource {
                    id: "ext_cmds".to_owned(),
                    name: "扩展指令测试".to_owned(),
                    target_node_id: Some("pump_01".to_owned()),
                    enabled: true,
                    code: r##"
                        function on_tick(snapshot)
                            twin.set_highlight("pump_01", "#ff2d2d", 3.0, 2.0)
                            twin.set_emissive("valve_02", "#22c55e", 1.25, "slot-a")
                            twin.clear_highlight("pump_02")
                            twin.play_animation("turbine_01", "Spin", { speed = 2.0, loop = true })
                            twin.pause_animation("turbine_02")
                            twin.stop_animation("turbine_03")
                            twin.seek_animation("turbine_04", 36, "Inspect")
                            twin.set_badge_text("sensor_01", "温度 92.5°C", {
                                item_key = "m1",
                                color = "#ff4d4f",
                                font_size = 16,
                            })
                            twin.set_label_text("sensor_02", "正常", "#38bdf8")
                        end
                    "##
                    .to_owned(),
                }],
            })
            .unwrap();
        handle
            .try_send(ScriptInput::TickBatch(TickBatchSnapshot {
                tick_seq: 1,
                dt_sec: 0.2,
                elapsed_sec: 0.2,
                nodes: Vec::new(),
                telemetry: Vec::new(),
                events: Vec::new(),
            }))
            .unwrap();

        let cmds = wait_for_batch_complete(&handle, 1);
        let encoded = encode_script_commands(&cmds);
        let decoded = decode_script_commands(&encoded).expect("roundtrip extended commands");
        assert_eq!(decoded, cmds);

        assert!(cmds.iter().any(|c| matches!(
            c,
            ScriptCommand::SetNodeHighlight {
                node_id,
                color: Some(col),
                intensity,
                pulse_hz,
                ..
            } if node_id == "pump_01" && col == "#ff2d2d" && (*intensity - 3.0).abs() < 1e-4 && (*pulse_hz - 2.0).abs() < 1e-4
        )));
        assert!(cmds.iter().any(|c| matches!(
            c,
            ScriptCommand::SetNodeHighlight {
                slot_id,
                node_id,
                color: Some(col),
                intensity,
                pulse_hz,
            } if slot_id == "slot-a" && node_id == "valve_02" && col == "#22c55e" && (*intensity - 1.25).abs() < 1e-4 && pulse_hz.abs() < 1e-4
        )));
        assert!(cmds.iter().any(|c| matches!(
            c,
            ScriptCommand::SetNodeHighlight {
                node_id,
                color: None,
                intensity,
                ..
            } if node_id == "pump_02" && intensity.abs() < 1e-4
        )));
        assert!(cmds.iter().any(|c| matches!(
            c,
            ScriptCommand::ControlAnimation {
                node_id,
                action: AnimationControlAction::Play,
                clip_name: Some(clip),
                speed: Some(spd),
                loop_anim: Some(true),
                ..
            } if node_id == "turbine_01" && clip == "Spin" && (*spd - 2.0).abs() < 1e-4
        )));
        assert!(cmds.iter().any(|c| matches!(
            c,
            ScriptCommand::ControlAnimation {
                node_id,
                action: AnimationControlAction::Pause,
                ..
            } if node_id == "turbine_02"
        )));
        assert!(cmds.iter().any(|c| matches!(
            c,
            ScriptCommand::ControlAnimation {
                node_id,
                action: AnimationControlAction::Stop,
                frame: Some(fr),
                ..
            } if node_id == "turbine_03" && fr.abs() < 1e-4
        )));
        assert!(cmds.iter().any(|c| matches!(
            c,
            ScriptCommand::ControlAnimation {
                node_id,
                action: AnimationControlAction::Seek,
                clip_name: Some(clip),
                frame: Some(fr),
                ..
            } if node_id == "turbine_04" && clip == "Inspect" && (*fr - 36.0).abs() < 1e-4
        )));
        assert!(cmds.iter().any(|c| matches!(
            c,
            ScriptCommand::SetNodeBadgeText {
                node_id,
                item_key: Some(key),
                text,
                text_color: Some(col),
                font_size: Some(sz),
                ..
            } if node_id == "sensor_01" && key == "m1" && text == "温度 92.5°C" && col == "#ff4d4f" && (*sz - 16.0).abs() < 1e-4
        )));
        assert!(cmds.iter().any(|c| matches!(
            c,
            ScriptCommand::SetNodeBadgeText {
                node_id,
                item_key: None,
                text,
                text_color: Some(col),
                font_size: None,
                ..
            } if node_id == "sensor_02" && text == "正常" && col == "#38bdf8"
        )));
    }

    #[cfg(not(target_arch = "wasm32"))]
    #[test]
    fn native_mlua_ignores_nan_and_invalid_animation_actions_without_faults() {
        let handle = ScriptRuntimeHandle::spawn_native(SandboxPolicy::default()).unwrap();
        handle
            .try_send(ScriptInput::LoadScripts {
                scripts: vec![LuaScriptSource {
                    id: "edge_anim".to_owned(),
                    name: "动画非法参数边界".to_owned(),
                    target_node_id: None,
                    enabled: true,
                    code: r##"
                        function on_tick(snapshot)
                            twin.control_animation("t1", { action = 0/0 })
                            twin.control_animation("t2", { action = math.huge })
                            twin.control_animation("t3", { action = 99 })
                            twin.control_animation("t4", { action = {} })
                            twin.control_animation("t5", { action = "unknown" })
                            twin.control_animation("t_ok", { action = "play", clip = "Run", speed = 1.5 })
                        end
                    "##
                    .to_owned(),
                }],
            })
            .unwrap();
        handle
            .try_send(ScriptInput::TickBatch(TickBatchSnapshot {
                tick_seq: 1,
                dt_sec: 0.1,
                elapsed_sec: 0.1,
                nodes: Vec::new(),
                telemetry: Vec::new(),
                events: Vec::new(),
            }))
            .unwrap();

        let cmds = wait_for_batch_complete(&handle, 1);
        assert!(
            !cmds
                .iter()
                .any(|c| matches!(c, ScriptCommand::ScriptError { .. })),
            "invalid animation actions must be ignored without script errors: {cmds:?}"
        );
        let anim_cmds: Vec<_> = cmds
            .iter()
            .filter(|c| matches!(c, ScriptCommand::ControlAnimation { .. }))
            .collect();
        assert_eq!(anim_cmds.len(), 1);
        assert!(matches!(
            anim_cmds[0],
            ScriptCommand::ControlAnimation {
                node_id,
                action: AnimationControlAction::Play,
                clip_name: Some(clip),
                ..
            } if node_id == "t_ok" && clip == "Run"
        ));
    }

    #[test]
    fn extended_commands_dtlb_golden_vector_is_deterministic() {
        let cmds = vec![
            ScriptCommand::SetNodeHighlight {
                slot_id: String::new(),
                node_id: "p1".to_owned(),
                color: Some("#ff2d2d".to_owned()),
                intensity: 2.5,
                pulse_hz: 1.5,
            },
            ScriptCommand::ControlAnimation {
                slot_id: String::new(),
                node_id: "t1".to_owned(),
                action: AnimationControlAction::Play,
                clip_name: Some("Spin".to_owned()),
                speed: Some(2.0),
                loop_anim: Some(true),
                frame: None,
            },
            ScriptCommand::SetNodeBadgeText {
                slot_id: String::new(),
                node_id: "b1".to_owned(),
                item_key: Some("k1".to_owned()),
                text: "95C".to_owned(),
                text_color: Some("#ff4d4f".to_owned()),
                font_size: Some(16.0),
            },
        ];
        let encoded = encode_script_commands(&cmds);
        let decoded = decode_script_commands(&encoded).expect("decode extended golden");
        assert_eq!(decoded, cmds);
        let hex: String = encoded.iter().map(|b| format!("{b:02x}")).collect();
        assert_eq!(
            hex,
            "44544c4201006400000000008f00000009000000000000000200000070310700000023666632643264020000007431040000005370696e020000006231020000006b31030000003935430700000023666634643466030000000b000000000100000002000000000020400000c03f0c000000000300000000070400000000000040000000000d00000000050000000600000007000000080000000100008041"
        );
    }

    #[cfg(not(target_arch = "wasm32"))]
    #[test]
    fn native_mlua_runs_shanhaibi_extension_runtime_parity() {
        let handle = ScriptRuntimeHandle::spawn_native(SandboxPolicy::default()).unwrap();
        handle
            .try_send(ScriptInput::LoadScripts {
                scripts: vec![
                    LuaScriptSource {
                        id: "ext-native".to_owned(),
                        name: "原生扩展".to_owned(),
                        target_node_id: Some("node-1".to_owned()),
                        enabled: true,
                        code: r#"
                            return Extension.define({
                                _v = 12,
                                rate = Decimal.default(3.5),
                                cfg = File.default({ content = '{"count":42}' }),
                                get_double = function(self) return self._v * 2 end,
                                set_double = function(self, n) self._v = n // 2 end,
                                mounted = function(self)
                                    local p = Paths.join("series", 0, { "name" })
                                    local data = self.cfg:read_as_json():await()
                                    self.double = 20
                                    console.log(
                                        "native_ok:"
                                            .. table.concat(p, ".")
                                            .. "|" .. self.element
                                            .. "|" .. self.rate
                                            .. "|" .. tostring(self.double)
                                            .. "|" .. tostring(data.count)
                                    )
                                end,
                            })
                        "#
                        .to_owned(),
                    },
                    LuaScriptSource {
                        id: "ext-off".to_owned(),
                        name: "禁用扩展".to_owned(),
                        target_node_id: Some("node-1".to_owned()),
                        enabled: true,
                        code: r#"
                            return Extension.define({
                                opacity = Decimal.default(72),
                                mounted = function(self) console.log("off:mounted:" .. tostring(self.opacity.value)) end,
                                on_enable = function(self) console.log("off:enable") end,
                                on_property_changed = function(self, name) console.log("off:prop:" .. tostring(name)) end,
                            })
                        "#
                        .to_owned(),
                    },
                ],
            })
            .unwrap();
        handle
            .try_send(ScriptInput::DispatchEvent(ScriptEventInput {
                target_node_id: None,
                event_name: "__shb_state_sync__".to_owned(),
                payload_json: r#"{"replaceNodes":true,"project":{"id":"p1","name":"原生项目"},"nodes":{"node-1":{"id":"node-1","name":"主泵房"}}}"#.to_owned(),
            }))
            .unwrap();
        handle
            .try_send(ScriptInput::DispatchEvent(ScriptEventInput {
                target_node_id: Some("node-1".to_owned()),
                event_name: "__shb_state_sync__".to_owned(),
                payload_json: r#"{"scriptId":"ext-native","elementId":"node-1","enabled":true}"#
                    .to_owned(),
            }))
            .unwrap();
        handle
            .try_send(ScriptInput::DispatchEvent(ScriptEventInput {
                target_node_id: Some("node-1".to_owned()),
                event_name: "__shb_state_sync__".to_owned(),
                payload_json: r#"{"scriptId":"ext-off","elementId":"node-1","enabled":false}"#
                    .to_owned(),
            }))
            .unwrap();
        handle
            .try_send(ScriptInput::DispatchEvent(ScriptEventInput {
                target_node_id: None,
                event_name: "__shb_lifecycle__".to_owned(),
                payload_json: r#"{"phase":"mounted"}"#.to_owned(),
            }))
            .unwrap();
        handle
            .try_send(ScriptInput::DispatchEvent(ScriptEventInput {
                target_node_id: None,
                event_name: "__shb_prop_changed__".to_owned(),
                payload_json: r#"{"scriptId":"ext-off","name":"opacity","value":33}"#.to_owned(),
            }))
            .unwrap();
        handle
            .try_send(ScriptInput::TickBatch(TickBatchSnapshot {
                tick_seq: 1,
                dt_sec: 0.1,
                elapsed_sec: 0.1,
                nodes: Vec::new(),
                telemetry: Vec::new(),
                events: Vec::new(),
            }))
            .unwrap();

        let cmds = wait_for_batch_complete(&handle, 1);
        assert!(
            !cmds
                .iter()
                .any(|c| matches!(c, ScriptCommand::ScriptError { .. })),
            "native Extension runtime produced errors: {cmds:?}"
        );
        assert!(
            cmds.iter().any(|c| matches!(
                c,
                ScriptCommand::Log { message, .. }
                    if message == "native_ok:series.0.name|主泵房|3.5|20|42"
            )),
            "expected native Extension parity log, got: {cmds:?}"
        );
        assert!(
            !cmds.iter().any(
                |c| matches!(c, ScriptCommand::Log { message, .. } if message.starts_with("off:"))
            ),
            "disabled Extension must not mount on native mlua: {cmds:?}"
        );

        handle
            .try_send(ScriptInput::DispatchEvent(ScriptEventInput {
                target_node_id: None,
                event_name: "__shb_set_enabled__".to_owned(),
                payload_json: r#"{"scriptId":"ext-off","enabled":true}"#.to_owned(),
            }))
            .unwrap();
        handle
            .try_send(ScriptInput::TickBatch(TickBatchSnapshot {
                tick_seq: 2,
                dt_sec: 0.1,
                elapsed_sec: 0.2,
                nodes: Vec::new(),
                telemetry: Vec::new(),
                events: Vec::new(),
            }))
            .unwrap();
        let cmds2 = wait_for_batch_complete(&handle, 2);
        assert!(
            cmds2.iter().any(
                |c| matches!(c, ScriptCommand::Log { message, .. } if message == "off:mounted:33")
            ) && cmds2.iter().any(
                |c| matches!(c, ScriptCommand::Log { message, .. } if message == "off:enable")
            ),
            "enabling deferred native Extension must run mounted (with stored prop 33) + on_enable: {cmds2:?}"
        );
    }
}
