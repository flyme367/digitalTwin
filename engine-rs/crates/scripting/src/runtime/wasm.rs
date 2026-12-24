//! Browser `wasm32-unknown-unknown` script bridge targeting a dedicated Web Worker running
//! Wasmoon (Lua 5.4 Wasm) via zero-copy Transferable `ArrayBuffer` `DTLB` binary frames.
//!
//! Uses a `thread_local!` worker registry keyed by `u32` so `ScriptSender`, `ScriptReceiver`, and
//! `ScriptRuntimeHandle` remain genuinely `Send + Sync` for Bevy `Resource` without any `unsafe`.

use std::{
    cell::{Cell, RefCell},
    collections::VecDeque,
    sync::Arc,
};

use bevy::platform::collections::HashMap;
use js_sys::{Array, ArrayBuffer, Reflect, Uint8Array};
use parking_lot::Mutex;
use wasm_bindgen::{JsCast, JsValue, closure::Closure};
use web_sys::{ErrorEvent, MessageEvent, Worker, WorkerOptions, WorkerType};

use crate::{
    protocol::{SandboxPolicy, ScriptCommand, ScriptErrorKind, ScriptInput},
    runtime::ScriptBridgeError,
    wire::{decode_script_commands, encode_script_input},
};

struct ActiveWasmWorker {
    worker: Worker,
    _on_message: Closure<dyn FnMut(MessageEvent)>,
    _on_error: Closure<dyn FnMut(ErrorEvent)>,
}

thread_local! {
    static NEXT_WORKER_ID: Cell<u32> = const { Cell::new(1) };
    static WORKERS: RefCell<HashMap<u32, ActiveWasmWorker>> = const { RefCell::new(HashMap::new()) };
}

#[derive(Clone)]
enum WasmTransport {
    Worker {
        worker_id: u32,
    },
    BinaryQueue {
        outbound: Arc<Mutex<VecDeque<Vec<u8>>>>,
    },
}

#[derive(Clone)]
pub(super) struct WasmSender {
    transport: WasmTransport,
}

impl WasmSender {
    pub(super) fn try_send(&self, input: ScriptInput) -> Result<(), ScriptBridgeError> {
        self.try_send_ref(&input)
    }

    pub(super) fn try_send_ref(&self, input: &ScriptInput) -> Result<(), ScriptBridgeError> {
        match &self.transport {
            WasmTransport::Worker { worker_id } => {
                let bytes = encode_script_input(input);
                post_binary_to_worker(*worker_id, &bytes)
            }
            WasmTransport::BinaryQueue { outbound } => {
                {
                    let q = outbound.lock();
                    if q.len() >= 64 {
                        return Err(ScriptBridgeError::ChannelFull);
                    }
                }
                let bytes = encode_script_input(input);
                let mut q = outbound.lock();
                if q.len() >= 64 {
                    return Err(ScriptBridgeError::ChannelFull);
                }
                q.push_back(bytes);
                Ok(())
            }
        }
    }
}

pub(super) struct WasmReceiver {
    inbound: Arc<Mutex<VecDeque<ScriptCommand>>>,
}

impl WasmReceiver {
    pub(super) fn try_recv(&self) -> Option<ScriptCommand> {
        self.inbound.lock().pop_front()
    }
}

pub(super) struct WasmWorkerGuard {
    worker_id: Option<u32>,
}

impl Drop for WasmWorkerGuard {
    fn drop(&mut self) {
        if let Some(worker_id) = self.worker_id.take() {
            let shutdown = encode_script_input(&ScriptInput::Shutdown);
            let _ = post_binary_to_worker(worker_id, &shutdown);
            WORKERS.with_borrow_mut(|map| {
                if let Some(active) = map.remove(&worker_id) {
                    active.worker.set_onmessage(None);
                    active.worker.set_onerror(None);
                    active.worker.terminate();
                }
            });
        }
    }
}

/// Host-pumped binary transport handle paired with [`crate::ScriptRuntimeHandle::new_wasm_binary_bridge`].
#[derive(Clone)]
pub struct WasmBinaryPort {
    outbound: Arc<Mutex<VecDeque<Vec<u8>>>>,
    inbound: Arc<Mutex<VecDeque<ScriptCommand>>>,
}

impl WasmBinaryPort {
    /// Pops the next encoded `DTLB` [`ScriptInput`] frame destined for the Wasmoon Web Worker.
    #[must_use]
    pub fn pop_outbound(&self) -> Option<Vec<u8>> {
        self.outbound.lock().pop_front()
    }

    /// Decodes a `DTLB` [`ScriptCommand`] batch returned from the Wasmoon Web Worker and enqueues
    /// it for Bevy's `Update` drain system.
    ///
    /// # Errors
    /// Returns [`ScriptBridgeError::Wire`] if `bytes` is not a valid `DTLB` command batch.
    pub fn push_inbound_binary(&self, bytes: &[u8]) -> Result<usize, ScriptBridgeError> {
        let cmds = decode_script_commands(bytes)?;
        let count = cmds.len();
        self.inbound.lock().extend(cmds);
        Ok(count)
    }

    /// Injects a synthesized [`ScriptCommand`] (e.g. a watchdog timeout error) directly into Bevy.
    pub fn push_command(&self, command: ScriptCommand) {
        self.inbound.lock().push_back(command);
    }
}

fn post_binary_to_worker(worker_id: u32, bytes: &[u8]) -> Result<(), ScriptBridgeError> {
    WORKERS.with_borrow(|map| {
        let Some(active) = map.get(&worker_id) else {
            return Err(ScriptBridgeError::Disconnected);
        };
        let view = Uint8Array::from(bytes);
        let buffer = view.buffer();
        let transfer = Array::of1(&buffer);
        active
            .worker
            .post_message_with_transfer(&buffer, &transfer)
            .map_err(|err| ScriptBridgeError::SpawnFailed(format!("{err:?}")))
    })
}

fn extract_binary_bytes(data: &JsValue) -> Option<Vec<u8>> {
    if let Ok(buf) = data.clone().dyn_into::<ArrayBuffer>() {
        return Some(Uint8Array::new(&buf).to_vec());
    }
    if let Ok(view) = data.clone().dyn_into::<Uint8Array>() {
        return Some(view.to_vec());
    }
    if data.is_object()
        && let Ok(inner) = Reflect::get(data, &JsValue::from_str("buffer"))
    {
        if let Ok(buf) = inner.clone().dyn_into::<ArrayBuffer>() {
            return Some(Uint8Array::new(&buf).to_vec());
        }
        if let Ok(view) = inner.dyn_into::<Uint8Array>() {
            return Some(view.to_vec());
        }
    }
    None
}

pub(super) fn spawn_worker_url(
    worker_url: &str,
    policy: SandboxPolicy,
) -> Result<(WasmSender, WasmReceiver, WasmWorkerGuard), ScriptBridgeError> {
    let opts = WorkerOptions::new();
    opts.set_type(WorkerType::Module);
    opts.set_name("digitaltwin-lua54-wasmoon");
    let worker = Worker::new_with_options(worker_url, &opts)
        .map_err(|err| ScriptBridgeError::SpawnFailed(format!("{err:?}")))?;
    attach_worker(worker, policy)
}

pub(super) fn attach_worker(
    worker: Worker,
    policy: SandboxPolicy,
) -> Result<(WasmSender, WasmReceiver, WasmWorkerGuard), ScriptBridgeError> {
    let inbound: Arc<Mutex<VecDeque<ScriptCommand>>> = Arc::new(Mutex::new(VecDeque::new()));
    let msg_inbound = Arc::clone(&inbound);
    let on_message = Closure::<dyn FnMut(MessageEvent)>::new(move |event: MessageEvent| {
        let Some(bytes) = extract_binary_bytes(&event.data()) else {
            return;
        };
        match decode_script_commands(&bytes) {
            Ok(commands) => {
                msg_inbound.lock().extend(commands);
            }
            Err(err) => {
                msg_inbound.lock().push_back(ScriptCommand::ScriptError {
                    script_id: "__worker__".to_owned(),
                    kind: ScriptErrorKind::Runtime,
                    message: format!("failed to decode DTLB worker batch: {err}"),
                });
            }
        }
    });

    let err_inbound = Arc::clone(&inbound);
    let on_error = Closure::<dyn FnMut(ErrorEvent)>::new(move |event: ErrorEvent| {
        err_inbound.lock().push_back(ScriptCommand::ScriptError {
            script_id: "__worker__".to_owned(),
            kind: ScriptErrorKind::WorkerCrashed,
            message: event.message(),
        });
    });

    worker.set_onmessage(Some(on_message.as_ref().unchecked_ref()));
    worker.set_onerror(Some(on_error.as_ref().unchecked_ref()));

    let worker_id = NEXT_WORKER_ID.with(|cell| {
        let id = cell.get();
        cell.set(id.wrapping_add(1).max(1));
        id
    });

    WORKERS.with_borrow_mut(|map| {
        map.insert(
            worker_id,
            ActiveWasmWorker {
                worker,
                _on_message: on_message,
                _on_error: on_error,
            },
        );
    });

    let sender = WasmSender {
        transport: WasmTransport::Worker { worker_id },
    };
    let receiver = WasmReceiver { inbound };
    let guard = WasmWorkerGuard {
        worker_id: Some(worker_id),
    };

    sender.try_send(ScriptInput::ConfigureSandbox(policy))?;

    Ok((sender, receiver, guard))
}

pub(super) fn new_binary_bridge(
    policy: SandboxPolicy,
) -> (WasmSender, WasmReceiver, WasmWorkerGuard, WasmBinaryPort) {
    let outbound: Arc<Mutex<VecDeque<Vec<u8>>>> = Arc::new(Mutex::new(VecDeque::new()));
    let inbound: Arc<Mutex<VecDeque<ScriptCommand>>> = Arc::new(Mutex::new(VecDeque::new()));
    let sender = WasmSender {
        transport: WasmTransport::BinaryQueue {
            outbound: Arc::clone(&outbound),
        },
    };
    let _ = sender.try_send(ScriptInput::ConfigureSandbox(policy));
    let receiver = WasmReceiver {
        inbound: Arc::clone(&inbound),
    };
    let port = WasmBinaryPort { outbound, inbound };
    let guard = WasmWorkerGuard { worker_id: None };
    (sender, receiver, guard, port)
}
