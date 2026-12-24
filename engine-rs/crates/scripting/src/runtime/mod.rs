//! Platform-isolated script runtime bridge (`#[cfg(not(target_arch = "wasm32"))]` native `mlua`
//! background thread vs. `#[cfg(target_arch = "wasm32")]` Web Worker + Wasmoon).

use std::fmt;

use crate::{
    protocol::{SandboxPolicy, ScriptBackendKind, ScriptCommand, ScriptInput},
    wire::WireError,
};

#[cfg(not(target_arch = "wasm32"))]
mod native;
#[cfg(target_arch = "wasm32")]
mod wasm;

#[cfg(not(target_arch = "wasm32"))]
pub use native::validate_lua54_syntax;
#[cfg(target_arch = "wasm32")]
pub use wasm::WasmBinaryPort;

/// Shared Lua 5.4 sandbox bootstrap script executed on both Native (`mlua`) and Web (`Wasmoon`).
pub const SANDBOX_PRELUDE_LUA54: &str = include_str!("../sandbox_prelude.lua");

/// Error returned when spawning or interacting with the off-thread Lua 5.4 runtime.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum ScriptBridgeError {
    /// Failed to initialize the underlying thread or Web Worker.
    SpawnFailed(String),
    /// Outbound input channel is full (backpressure active).
    ChannelFull,
    /// Outbound input channel is disconnected (worker shut down).
    Disconnected,
    /// Failed to decode a binary `DTLB` payload received from the worker.
    Wire(WireError),
}

impl fmt::Display for ScriptBridgeError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::SpawnFailed(msg) => write!(f, "failed to spawn Lua 5.4 runtime: {msg}"),
            Self::ChannelFull => f.write_str("Lua 5.4 script input channel is full"),
            Self::Disconnected => f.write_str("Lua 5.4 script runtime is disconnected"),
            Self::Wire(err) => write!(f, "Lua 5.4 binary wire error: {err}"),
        }
    }
}

impl std::error::Error for ScriptBridgeError {}

impl From<WireError> for ScriptBridgeError {
    fn from(value: WireError) -> Self {
        Self::Wire(value)
    }
}

/// Platform-independent non-blocking sender pushing [`ScriptInput`] batches off the render thread.
#[derive(Clone)]
pub struct ScriptSender {
    #[cfg(not(target_arch = "wasm32"))]
    inner: native::NativeSender,
    #[cfg(target_arch = "wasm32")]
    inner: wasm::WasmSender,
}

impl fmt::Debug for ScriptSender {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.debug_struct("ScriptSender")
            .field("backend", &self.backend_kind())
            .finish()
    }
}

impl ScriptSender {
    /// Returns the active compile-time backend kind.
    #[must_use]
    pub const fn backend_kind(&self) -> ScriptBackendKind {
        #[cfg(not(target_arch = "wasm32"))]
        {
            ScriptBackendKind::NativeMluaLua54
        }
        #[cfg(target_arch = "wasm32")]
        {
            ScriptBackendKind::WasmWorkerWasmoonLua54
        }
    }

    /// Attempts to push an input message without blocking the Bevy render thread.
    ///
    /// # Errors
    /// Returns [`ScriptBridgeError::ChannelFull`] when backpressure is saturated or
    /// [`ScriptBridgeError::Disconnected`] when the background runtime has exited.
    pub fn try_send(&self, input: ScriptInput) -> Result<(), ScriptBridgeError> {
        self.inner.try_send(input)
    }

    /// Attempts to encode and push a borrowed input message without consuming owned buffers.
    ///
    /// # Errors
    /// Returns [`ScriptBridgeError::ChannelFull`] when backpressure is saturated or
    /// [`ScriptBridgeError::Disconnected`] when the background runtime has exited.
    #[cfg(target_arch = "wasm32")]
    pub fn try_send_ref(&self, input: &ScriptInput) -> Result<(), ScriptBridgeError> {
        self.inner.try_send_ref(input)
    }
}

/// Platform-independent non-blocking receiver draining [`ScriptCommand`] items on the render thread.
pub struct ScriptReceiver {
    #[cfg(not(target_arch = "wasm32"))]
    inner: native::NativeReceiver,
    #[cfg(target_arch = "wasm32")]
    inner: wasm::WasmReceiver,
}

impl fmt::Debug for ScriptReceiver {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.debug_struct("ScriptReceiver").finish()
    }
}

impl ScriptReceiver {
    /// Attempts to receive the next available [`ScriptCommand`] without blocking.
    #[must_use]
    pub fn try_recv(&self) -> Option<ScriptCommand> {
        self.inner.try_recv()
    }

    /// Drains up to `max_count` pending [`ScriptCommand`] items without blocking.
    pub fn drain_up_to(&self, max_count: usize, out: &mut Vec<ScriptCommand>) -> usize {
        let mut drained = 0;
        while drained < max_count {
            let Some(cmd) = self.try_recv() else {
                break;
            };
            out.push(cmd);
            drained += 1;
        }
        drained
    }
}

/// Owning handle to an off-thread Lua 5.4 script runtime (`Sender<ScriptInput>` +
/// `Receiver<ScriptCommand>`).
pub struct ScriptRuntimeHandle {
    sender: ScriptSender,
    receiver: ScriptReceiver,
    #[cfg(not(target_arch = "wasm32"))]
    _guard: native::NativeWorkerGuard,
    #[cfg(target_arch = "wasm32")]
    _guard: wasm::WasmWorkerGuard,
}

impl fmt::Debug for ScriptRuntimeHandle {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.debug_struct("ScriptRuntimeHandle")
            .field("backend", &self.backend_kind())
            .finish()
    }
}

impl ScriptRuntimeHandle {
    /// Spawns a Native desktop background OS thread running `mlua` Lua 5.4 (`vendored`).
    ///
    /// # Errors
    /// Returns [`ScriptBridgeError::SpawnFailed`] if the OS thread or Lua 5.4 VM fails to start.
    #[cfg(not(target_arch = "wasm32"))]
    pub fn spawn_native(policy: SandboxPolicy) -> Result<Self, ScriptBridgeError> {
        let (sender, receiver, guard) = native::spawn_worker(policy)?;
        Ok(Self {
            sender: ScriptSender { inner: sender },
            receiver: ScriptReceiver { inner: receiver },
            _guard: guard,
        })
    }

    /// Spawns a Web Worker from `worker_url` running Wasmoon Lua 5.4 via zero-copy `ArrayBuffer`
    /// Transferable messages.
    ///
    /// # Errors
    /// Returns [`ScriptBridgeError::SpawnFailed`] if `Worker` creation fails.
    #[cfg(target_arch = "wasm32")]
    pub fn spawn_wasm_worker_url(
        worker_url: &str,
        policy: SandboxPolicy,
    ) -> Result<Self, ScriptBridgeError> {
        let (sender, receiver, guard) = wasm::spawn_worker_url(worker_url, policy)?;
        Ok(Self {
            sender: ScriptSender { inner: sender },
            receiver: ScriptReceiver { inner: receiver },
            _guard: guard,
        })
    }

    /// Attaches an externally constructed `web_sys::Worker` (e.g. bundled via Vite module Worker).
    ///
    /// # Errors
    /// Returns [`ScriptBridgeError::SpawnFailed`] if attaching listeners or sending initial policy
    /// fails.
    #[cfg(target_arch = "wasm32")]
    pub fn from_wasm_worker(
        worker: web_sys::Worker,
        policy: SandboxPolicy,
    ) -> Result<Self, ScriptBridgeError> {
        let (sender, receiver, guard) = wasm::attach_worker(worker, policy)?;
        Ok(Self {
            sender: ScriptSender { inner: sender },
            receiver: ScriptReceiver { inner: receiver },
            _guard: guard,
        })
    }

    /// Creates a host-pumped binary `DTLB` bridge for Web environments managing Worker lifecycle in
    /// TypeScript (e.g. watchdog auto-respawn).
    #[cfg(target_arch = "wasm32")]
    #[must_use]
    pub fn new_wasm_binary_bridge(policy: SandboxPolicy) -> (Self, WasmBinaryPort) {
        let (sender, receiver, guard, port) = wasm::new_binary_bridge(policy);
        (
            Self {
                sender: ScriptSender { inner: sender },
                receiver: ScriptReceiver { inner: receiver },
                _guard: guard,
            },
            port,
        )
    }

    /// Returns the active platform backend kind.
    #[must_use]
    pub const fn backend_kind(&self) -> ScriptBackendKind {
        self.sender.backend_kind()
    }

    /// Borrows the non-blocking [`ScriptSender`].
    #[must_use]
    pub const fn sender(&self) -> &ScriptSender {
        &self.sender
    }

    /// Borrows the non-blocking [`ScriptReceiver`].
    #[must_use]
    pub const fn receiver(&self) -> &ScriptReceiver {
        &self.receiver
    }

    /// Attempts to enqueue a [`ScriptInput`] without blocking the caller.
    ///
    /// # Errors
    /// Returns [`ScriptBridgeError`] when full or disconnected.
    pub fn try_send(&self, input: ScriptInput) -> Result<(), ScriptBridgeError> {
        self.sender.try_send(input)
    }

    /// Attempts to encode and enqueue a borrowed [`ScriptInput`] without consuming owned buffers.
    ///
    /// # Errors
    /// Returns [`ScriptBridgeError`] when full or disconnected.
    #[cfg(target_arch = "wasm32")]
    pub fn try_send_ref(&self, input: &ScriptInput) -> Result<(), ScriptBridgeError> {
        self.sender.try_send_ref(input)
    }

    /// Attempts to dequeue a single [`ScriptCommand`] without blocking.
    #[must_use]
    pub fn try_recv(&self) -> Option<ScriptCommand> {
        self.receiver.try_recv()
    }

    /// Drains up to `max_count` queued [`ScriptCommand`] entries into `out`.
    pub fn drain_commands(&self, max_count: usize, out: &mut Vec<ScriptCommand>) -> usize {
        self.receiver.drain_up_to(max_count, out)
    }
}
