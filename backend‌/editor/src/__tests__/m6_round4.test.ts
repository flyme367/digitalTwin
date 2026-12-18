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
import {
  buildExtensionFunctionBody,
  invokeExtensionDefaultLifecycle,
  transformExtensionScriptCode,
  type ExtensionExecutionEnvelope,
} from "@/lib/cesiumCompatBridge"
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
  it("T1-12-04: transforms and executes ES module export default lifecycle scripts without SyntaxError", () => {
    const scriptCode = `
// comment mentioning export default should stay untouched
const label = "export default inside string";
export default {
  onMount(ctx) {
    const inst = typeof ctx?.getMountedInstance === "function" ? ctx.getMountedInstance() : null;
    ctx.emit("e2eReadyEvent", { ready: true, hasInstance: Boolean(inst), label });
    return { mounted: true };
  },
  onReady(ctx) {
    ctx.emit("onReadyEvent", { ok: true });
  },
  onUpdate(ctx, data) {
    ctx.emit("onUpdateEvent", { count: Array.isArray(data) ? data.length : 0 });
  },
  onDestroy(ctx) {
    ctx.emit("onDestroyEvent", { closed: true });
  }
};
`.trim()

    const transformed = transformExtensionScriptCode(scriptCode)
    assert.equal(transformed.hasDefaultExport, true)
    assert.ok(transformed.code.includes('const label = "export default inside string"'))
    assert.ok(transformed.code.includes("// comment mentioning export default should stay untouched"))

    const { body } = buildExtensionFunctionBody(scriptCode)
    const emitted: Array<{ name: string; payload: unknown }> = []
    const ctx = {
      emit: (name: string, payload: unknown) => emitted.push({ name, payload }),
      getMountedInstance: () => ({ Cesium: {}, viewer: {} }),
    }

    const fn = new Function("ctx", "__payload", "__event", "__dw", "__hookName", body)
    const envelope = fn(ctx, {}, {}, {}, "mounted") as ExtensionExecutionEnvelope
    assert.equal(envelope.__dtExtEnv, true)
    assert.equal((envelope.result as { mounted?: boolean }).mounted, true)
    assert.deepEqual(emitted, [
      {
        name: "e2eReadyEvent",
        payload: { ready: true, hasInstance: true, label: "export default inside string" },
      },
    ])

    invokeExtensionDefaultLifecycle(envelope.defaultExport, "ready", { ctx })
    invokeExtensionDefaultLifecycle(envelope.defaultExport, "update", {
      ctx,
      payload: [1, 2, 3],
    })
    invokeExtensionDefaultLifecycle(envelope.defaultExport, "destroy", { ctx })
    assert.deepEqual(
      emitted.map((e) => e.name),
      ["e2eReadyEvent", "onReadyEvent", "onUpdateEvent", "onDestroyEvent"],
    )

    const previewSrc = fs.readFileSync(
      path.resolve(import.meta.dirname, "..", "components/ProjectPreview.tsx"),
      "utf8",
    )
    const publishSrc = fs.readFileSync(
      path.resolve(import.meta.dirname, "..", "charts/publishedBoard.ts"),
      "utf8",
    )
    assert.ok(previewSrc.includes("buildExtensionFunctionBody"))
    assert.ok(publishSrc.includes("buildExtensionFunctionBody"))
    assert.ok(previewSrc.includes("emit: Extension.emit"))
    assert.ok(publishSrc.includes("emit: Extension.emit"))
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
