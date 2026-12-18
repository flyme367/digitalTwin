/**
 * Dedicated Browser Web Worker hosting Wasmoon (Lua 5.4 Wasm) for decoupled digital-twin scripting.
 *
 * Accepts BOTH:
 * 1. Raw `ArrayBuffer` (`DTLB` v1) transferred directly from Rust `digitaltwin-scripting` /
 *    `TwinCanvas::attach_lua_worker` -> responds with raw Transferable `ArrayBuffer`.
 * 2. Envelope `{ kind: "batch", requestId, buffer }` / `{ kind: "validate", requestId, code }`
 *    from `LuaScriptWorkerHost` (supporting request-ID watchdog correlation & syntax validation).
 */

import wasmoonWasmUrl from "wasmoon/dist/glue.wasm?url"
import { LuaScriptSandboxEngine } from "@/lib/luaScriptSandbox"
import { encodeLuaScriptCommands } from "@/lib/luaScriptWire"

export type LuaWorkerInboundMessage =
  | ArrayBuffer
  | { kind: "batch"; requestId: number; buffer: ArrayBuffer }
  | { kind: "validate"; requestId: number; code: string }

export type LuaWorkerOutboundMessage =
  | ArrayBuffer
  | { kind: "batch"; requestId: number; buffer: ArrayBuffer }
  | { kind: "validate"; requestId: number; error: string | null }

interface LuaWorkerScope {
  onmessage: ((event: MessageEvent<LuaWorkerInboundMessage>) => void) | null
  postMessage(message: LuaWorkerOutboundMessage, transfer?: Transferable[]): void
}

const scope = globalThis as unknown as LuaWorkerScope

let enginePromise: Promise<LuaScriptSandboxEngine> | null = null

function getEngine(): Promise<LuaScriptSandboxEngine> {
  if (!enginePromise) {
    enginePromise = LuaScriptSandboxEngine.create({
      wasmUri: wasmoonWasmUrl,
    }).catch((err) => {
      enginePromise = null
      throw err
    })
  }
  return enginePromise
}

// Serialize inbound messages sequentially so Lua VM state never interleaves across async init.
let workChain: Promise<void> = Promise.resolve()

async function processMessage(data: LuaWorkerInboundMessage): Promise<void> {
  if (data instanceof ArrayBuffer) {
    try {
      const engine = await getEngine()
      const outBuf = engine.handleBinaryInput(data)
      scope.postMessage(outBuf, [outBuf])
    } catch (err) {
      const errBuf = encodeLuaScriptCommands([
        {
          kind: "scriptError",
          scriptId: "__worker__",
          errorKind: "workerCrashed",
          message: err instanceof Error ? err.message : String(err),
        },
      ])
      scope.postMessage(errBuf, [errBuf])
    }
    return
  }

  if (data && typeof data === "object" && data.kind === "batch") {
    try {
      const engine = await getEngine()
      const outBuf = engine.handleBinaryInput(data.buffer)
      scope.postMessage({ kind: "batch", requestId: data.requestId, buffer: outBuf }, [outBuf])
    } catch (err) {
      const errBuf = encodeLuaScriptCommands([
        {
          kind: "scriptError",
          scriptId: "__worker__",
          errorKind: "workerCrashed",
          message: err instanceof Error ? err.message : String(err),
        },
      ])
      scope.postMessage({ kind: "batch", requestId: data.requestId, buffer: errBuf }, [errBuf])
    }
    return
  }

  if (data && typeof data === "object" && data.kind === "validate") {
    try {
      const engine = await getEngine()
      const syntaxError = engine.validateSyntax(data.code)
      scope.postMessage({ kind: "validate", requestId: data.requestId, error: syntaxError })
    } catch (err) {
      scope.postMessage({
        kind: "validate",
        requestId: data.requestId,
        error: err instanceof Error ? err.message : String(err),
      })
    }
  }
}

scope.onmessage = (event: MessageEvent<LuaWorkerInboundMessage>) => {
  const payload = event.data
  workChain = workChain.then(() => processMessage(payload)).catch(() => {})
}
