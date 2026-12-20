import assert from "node:assert/strict"
import fs from "node:fs"
import path from "node:path"
import { describe, it } from "node:test"
import { ByteBuffer } from "flatbuffers"

import {
  applyNodeSchemaOptionPatch,
  twinNodeToSchemaOptions,
} from "@/components/inspector/TwinNodeInspector"
import {
  dispatchPreviewCustomEventRules,
  resolveControl3dPopupTransition,
} from "@/components/ProjectPreview"
import { kitPieceOptionDefinitionsFor, resolve3dNodeSchemaType } from "@/kits/optionSchema"
import { LUA_INTERNAL_RPC_EVENT } from "@/lib/luaScriptHost"
import type { LuaScriptCommand } from "@/lib/luaScriptWire"
import {
  LuaExtensionBridge,
  wrapLuaWorkerHostDispatch,
} from "@/lib/luaExtensionBridge"
import { LuaScriptSandboxEngine } from "@/lib/luaScriptSandbox"
import { CanvasDocumentSnapshot } from "@/lib/generated/canvas-document/canvas_document"
import {
  hasUrlTemplatePlaceholders,
  serializeCanvasDocument,
} from "@/lib/twinRenderer"
import type { EditableLayer } from "@/lib/editorTypes"
import type { Scene } from "@/lib/projects"
import {
  createDefaultTwinSceneSettings,
  createDefaultTwinSkySettings,
  type TwinSceneDocument,
  type TwinSceneNode,
} from "@/lib/twinSceneTypes"
import { unpackTwinSceneDocument } from "@/lib/twinSceneWire"

function makeTwinDoc(overrides?: Partial<TwinSceneDocument>): TwinSceneDocument {
  return {
    schemaVersion: 2,
    sceneSettings: createDefaultTwinSceneSettings(),
    sky: createDefaultTwinSkySettings(),
    cameras: [],
    materials: [],
    nodes: [],
    interactions: [],
    dataBindings: [],
    extensions: [],
    ...overrides,
  }
}

describe("M6 Round 4 editor/preview/publish fixes", () => {
  it("T1-12-04: executes Lua 5.4 Extension lifecycle scripts in Preview/Publish without new Function", async () => {
    const engine = await LuaScriptSandboxEngine.create()
    try {
      const emitted: Array<{ name: string; payload: unknown }> = []
      const pendingEvents: Array<{ targetNodeId?: string; eventName: string; payloadJson: string }> = []
      let draining = false
      let tickSeq = 0
      let bridge: LuaExtensionBridge
      const drainCmds = (cmds: LuaScriptCommand[]) => {
        for (const cmd of cmds) {
          if (cmd.kind === "emitEvent") {
            if (cmd.eventName === LUA_INTERNAL_RPC_EVENT) {
              bridge.handleRpc({
                scriptId: cmd.scriptId,
                targetNodeId: cmd.targetNodeId ?? "",
                payloadJson: cmd.payloadJson,
              })
            }
          }
        }
      }
      bridge = new LuaExtensionBridge(
        wrapLuaWorkerHostDispatch({
          dispatchEvent(ev) {
            pendingEvents.push({
              ...(ev.targetNodeId !== undefined ? { targetNodeId: ev.targetNodeId } : {}),
              eventName: ev.eventName,
              payloadJson: ev.payloadJson ?? "{}",
            })
            if (draining) return
            draining = true
            try {
              while (pendingEvents.length > 0) {
                const nextEv = pendingEvents.shift()!
                drainCmds(engine.handleInput({ kind: "dispatchEvent", event: nextEv }))
              }
            } finally {
              draining = false
            }
          },
        }),
        {
          getProjectSnapshot: () => ({ id: "b1", name: "Proj", title: "Proj", currentBoardId: "b1", variables: {} }),
          getSceneNodesSnapshot: () => ({
            "layer-1": { id: "layer-1", key: "layer-1", name: "L1", type: "chart", visible: true, childIds: [], options: {} },
          }),
          readLayerOption: () => undefined,
          writeLayerOption: () => {},
          applyLinkage: () => {},
          withdrawLinkage: () => {},
          readData: () => [],
          emitElementEvent: (_targetId, eventName, payload) => {
            emitted.push({ name: eventName, payload })
          },
        },
      )

      const luaScript = `
local Ext = {}
function Ext:mounted()
  self.element:emit("e2eReadyEvent", { ready = true, label = "lua54" })
end
function Ext:ready()
  self.element:emit("onReadyEvent", { ok = true })
end
function Ext:update(dt)
  self._dt = dt
  if not self._updatedOnce then
    self._updatedOnce = true
    self.element:emit("onUpdateEvent", { count = 3 })
  end
end
function Ext:destroy()
  self.element:emit("onDestroyEvent", { closed = true })
end
return Ext
`.trim()

      engine.handleInput({
        kind: "loadScripts",
        scripts: [{ id: "ext-1", name: "ext-1", targetNodeId: "layer-1", enabled: true, code: luaScript }],
      })
      bridge.syncAll({
        "ext-1": { scriptId: "ext-1", name: "ext-1", isExtension: true, enabled: true, elementId: "layer-1", layerId: "layer-1" },
      })
      bridge.startLifecycle(["ext-1"])
      tickSeq += 1
      drainCmds(engine.handleInput({
        kind: "tickBatch",
        batch: { tickSeq, dtSec: 0.016, elapsedSec: 0.016, nodes: [], telemetry: [], events: [] },
      }))
      bridge.notifyLifecyclePhase("destroy", "ext-1")
      assert.deepEqual(
        emitted.map((e) => e.name),
        ["e2eReadyEvent", "onReadyEvent", "onUpdateEvent", "onDestroyEvent"],
      )
      assert.deepEqual(emitted[0]?.payload, { ready: true, label: "lua54" })
    } finally {
      engine.close()
    }

    const previewSrc = fs.readFileSync(
      path.resolve(import.meta.dirname, "..", "components/ProjectPreview.tsx"),
      "utf8",
    )
    const publishSrc = fs.readFileSync(
      path.resolve(import.meta.dirname, "..", "charts/publishedBoard.ts"),
      "utf8",
    )
    assert.ok(previewSrc.includes("LuaExtensionBridge"))
    assert.ok(publishSrc.includes("LuaExtensionBridge"))
    assert.ok(previewSrc.includes("runInlineScript"))
    assert.ok(publishSrc.includes("runInlineScript"))
    assert.equal(previewSrc.includes("new Function("), false)
    assert.equal(publishSrc.includes("new Function("), false)
  })

  it("T1-12-01: falls back controlPopup when targetId is empty and renders dialog/twin-popup attributes", () => {
    const openPopups = new Map<string, boolean>()
    const boardScene: Scene = {
      view: "board",
      cuboids: [
        {
          id: "whaletwin-main",
          name: "鲸孪生",
          center: [0, 0, 0],
          size: [100, 1, 100],
          color: [0, 0, 0],
          presetId: "3d-whaletwin-park",
          twinScene: {
            ...makeTwinDoc({
              nodes: [
                {
                  id: "office-b",
                  name: "办公塔楼 B",
                  kind: "primitive",
                  visible: true,
                  position: [0, 0, 0],
                },
              ],
              interactions: [
                {
                  id: "rule-popup-empty",
                  enabled: true,
                  trigger: "custom-event",
                  eventName: "probe:open-popup",
                  action: "control-popup",
                  target: "",
                  actionPayload: "toggle",
                  delayMs: 0,
                },
              ],
            }),
            cuboids: [],
          },
        },
      ],
    }

    const first = resolveControl3dPopupTransition({
      targetId: "",
      payload: "toggle",
      boardScene,
      hintNodeId: "office-b",
      openPopups,
    })
    assert.ok(first)
    assert.equal(first.open, true)
    assert.equal(first.nodeId, "office-b")
    assert.equal(first.title, "办公塔楼 B")

    const second = resolveControl3dPopupTransition({
      targetId: "",
      payload: "toggle",
      boardScene,
      hintNodeId: "office-b",
      openPopups,
    })
    assert.ok(second)
    assert.equal(second.open, false)

    const fallbackCalls: Array<{ targetId: string; payload?: string }> = []
    const hiddenUpdates: string[] = []
    dispatchPreviewCustomEventRules(
      { eventName: "probe:open-popup", layerId: "whaletwin-main" },
      {
        boardScene,
        orderedBoardIds: ["b1"],
        host: null,
        getLayerEntry: (id) =>
          id === "whaletwin-main"
            ? { boardId: "b1", layer: boardScene.cuboids![0]! as EditableLayer }
            : undefined,
        updateLayer: (id) => {
          hiddenUpdates.push(id)
        },
        updateKitPopup: () => {},
        updateKitTab: () => {},
        setCarouselPlaying: () => {},
        isCarouselPlaying: () => false,
        navigateBoard: () => {},
        onControl3dPopup: (targetId, payload) => {
          fallbackCalls.push({ targetId, payload })
        },
      },
    )
    assert.deepEqual(hiddenUpdates, [])
    assert.deepEqual(fallbackCalls, [{ targetId: "", payload: "toggle" }])

    const previewSrc = fs.readFileSync(
      path.resolve(import.meta.dirname, "..", "components/ProjectPreview.tsx"),
      "utf8",
    )
    const publishSrc = fs.readFileSync(
      path.resolve(import.meta.dirname, "..", "charts/publishedBoard.ts"),
      "utf8",
    )
    assert.ok(previewSrc.includes('data-popup-open="true"'))
    assert.ok(previewSrc.includes("twin-popup"))
    assert.ok(previewSrc.includes("<dialog"))
    assert.ok(previewSrc.includes('"dt:control-popup"'))
    assert.ok(publishSrc.includes('"data-popup-open", "true"'))
    assert.ok(publishSrc.includes("twin-popup"))
    assert.ok(publishSrc.includes('"role", "dialog"'))
    assert.ok(publishSrc.includes('"dt:control-popup"'))
  })

  it("T1-08-01 & T1-08-02: excludes GIS {z}/{x}/{y} templates from mediaUrls and registers concrete z=0..1 tiles", () => {
    const tpl = "http://127.0.0.1:57750/api/mock/gis/tiles/{z}/{x}/{y}.png"
    assert.equal(hasUrlTemplatePlaceholders(tpl), true)
    assert.equal(hasUrlTemplatePlaceholders("http://127.0.0.1:57750/api/mock/gis/tiles/0/0/0.png"), false)
    assert.equal(hasUrlTemplatePlaceholders("https://example.com/{quadkey}.png"), true)
    assert.equal(hasUrlTemplatePlaceholders("https://example.com/wms?bbox={bbox}"), true)

    let gisNode: TwinSceneNode = {
      id: "gis-img-r4",
      name: "URL 模板影像",
      kind: "gisImagery",
      visible: true,
      position: [0, 0, 0],
      props: {},
    }
    gisNode = applyNodeSchemaOptionPatch(gisNode, "urlTemplate", tpl)
    assert.equal(gisNode.props?.urlTemplate, tpl)
    assert.equal(gisNode.props?.url, undefined)

    const { mediaUrls } = serializeCanvasDocument({
      mode: "editor",
      activeBoard: {
        id: "b-gis-r4",
        name: "GIS R4",
        scene: {
          ...makeTwinDoc({ nodes: [gisNode] }),
          view: "scene",
          cuboids: [],
        },
      },
    })

    assert.equal(mediaUrls.has(tpl), false)
    assert.equal(
      mediaUrls.get("http://127.0.0.1:57750/api/mock/gis/tiles/0/0/0.png"),
      "http://127.0.0.1:57750/api/mock/gis/tiles/0/0/0.png",
    )
    assert.equal(
      mediaUrls.get("http://127.0.0.1:57750/api/mock/gis/tiles/1/0/0.png"),
      "http://127.0.0.1:57750/api/mock/gis/tiles/1/0/0.png",
    )
    assert.equal(
      mediaUrls.get("http://127.0.0.1:57750/api/mock/gis/tiles/1/1/0.png"),
      "http://127.0.0.1:57750/api/mock/gis/tiles/1/1/0.png",
    )
    assert.equal(
      mediaUrls.get("http://127.0.0.1:57750/api/mock/gis/tiles/1/0/1.png"),
      "http://127.0.0.1:57750/api/mock/gis/tiles/1/0/1.png",
    )
    assert.equal(
      mediaUrls.get("http://127.0.0.1:57750/api/mock/gis/tiles/1/1/1.png"),
      "http://127.0.0.1:57750/api/mock/gis/tiles/1/1/1.png",
    )
  })

  it("T1-10-01: wires animation-from, animation-to, animation-count-frame, and target-id parent binding", () => {
    assert.equal(
      resolve3dNodeSchemaType("transformGroup", { kitPieceType: "animation" }),
      "animation",
    )
    const defs = kitPieceOptionDefinitionsFor("animation")
    const keys = defs.map((d) => d.key)
    assert.ok(keys.includes("target-id"))
    assert.ok(keys.includes("animation-from"))
    assert.ok(keys.includes("animation-to"))
    assert.ok(keys.includes("animation-count-frame"))

    let animNode: TwinSceneNode = {
      id: "anim-1",
      name: "GLTF 剪辑动画",
      kind: "transformGroup",
      visible: true,
      position: [0, 0, 0],
      props: { kitPieceType: "animation" },
    }
    animNode = applyNodeSchemaOptionPatch(animNode, "target-id", "gltf-1")
    animNode = applyNodeSchemaOptionPatch(animNode, "play-animation", true)
    animNode = applyNodeSchemaOptionPatch(animNode, "animation-loop", true)
    animNode = applyNodeSchemaOptionPatch(animNode, "animation-speed", 2)
    animNode = applyNodeSchemaOptionPatch(animNode, "animation-from", 10)
    animNode = applyNodeSchemaOptionPatch(animNode, "animation-to", 60)
    animNode = applyNodeSchemaOptionPatch(animNode, "animation-count-frame", 24)

    assert.equal(animNode.parentId, "gltf-1")
    assert.equal(animNode.props?.targetNodeId, "gltf-1")
    assert.equal(animNode.props?.["animation-from"], 10)
    assert.equal(animNode.props?.["animation-to"], 60)
    assert.equal(animNode.props?.["animation-count-frame"], 24)

    const schemaOpts = twinNodeToSchemaOptions(animNode)
    assert.equal(schemaOpts["target-id"], "gltf-1")
    assert.equal(schemaOpts["play-animation"], true)
    assert.equal(schemaOpts["animation-loop"], true)
    assert.equal(schemaOpts["animation-speed"], 2)
    assert.equal(schemaOpts["animation-from"], 10)
    assert.equal(schemaOpts["animation-to"], 60)
    assert.equal(schemaOpts["animation-count-frame"], 24)

    const gltfNode: TwinSceneNode = {
      id: "gltf-1",
      name: "ImportedModel",
      kind: "gltfModel",
      visible: true,
      position: [0, 0, 0],
      children: ["anim-1"],
      props: { modelUrl: "/kits/assets/sample.glb" },
    }
    const { snapshot } = serializeCanvasDocument({
      mode: "editor",
      activeBoard: {
        id: "b-anim",
        name: "Anim Board",
        scene: {
          ...makeTwinDoc({ nodes: [gltfNode, animNode] }),
          view: "scene",
          cuboids: [],
        },
      },
    })
    const root = CanvasDocumentSnapshot.getRootAsCanvasDocumentSnapshot(new ByteBuffer(snapshot))
    const unpacked = unpackTwinSceneDocument(root.activeBoard()!.twinScene()!)
    const rtAnim = unpacked.nodes?.find((n) => n.id === "anim-1")
    assert.ok(rtAnim)
    assert.equal(rtAnim.parentId, "gltf-1")
    assert.equal(rtAnim.props?.["animation-from"], 10)
    assert.equal(rtAnim.props?.["animation-to"], 60)
    assert.equal(rtAnim.props?.["animation-count-frame"], 24)
  })

  it("T1-01-06: suppresses Light-3D promptBeforeLoad modal inside authoring SceneEditor", () => {
    const viewportSrc = fs.readFileSync(
      path.resolve(import.meta.dirname, "..", "components/EditorViewport.tsx"),
      "utf8",
    )
    const sceneEditorSrc = fs.readFileSync(
      path.resolve(import.meta.dirname, "..", "components/SceneEditor.tsx"),
      "utf8",
    )
    assert.ok(viewportSrc.includes("suppressLight3dPrompt"))
    assert.ok(viewportSrc.includes("!light3dPromptSuppressed"))
    assert.ok(sceneEditorSrc.includes("suppressLight3dPrompt={!preview}"))
  })
})
