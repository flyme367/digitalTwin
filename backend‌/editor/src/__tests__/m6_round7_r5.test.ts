import assert from "node:assert/strict"
import fs from "node:fs"
import path from "node:path"
import { describe, it } from "node:test"
import vm from "node:vm"
import { ByteBuffer } from "flatbuffers"
import React from "react"
import { renderToStaticMarkup } from "react-dom/server"

import {
  extractFxDiagnosticEvent,
  formatFxDiagnosticMessage,
  resolveBoardDoubleClickWhaleLayer,
} from "@/components/EditorViewport"
import { EffectNodeInspector } from "@/components/inspector/EffectNodeInspector"
import { TwinNodeInspector } from "@/components/inspector/TwinNodeInspector"
import { DEFAULT_BOARD_SETTINGS, type EditableLayer } from "@/lib/editorTypes"
import { CanvasDocumentSnapshot } from "@/lib/generated/canvas-document/canvas_document"
import { FxDiagnosticCode } from "@/lib/generated/canvas-event/fx-diagnostic-code"
import { mountPublishedProject } from "@/charts/publishedBoard"
import { requireWebGpu } from "@/charts/renderer"
import { encodeKitSnapshot, decodeKitScene3dPayload } from "@/kits/wire"
import { KitSnapshot } from "@/kits/protocol/kit"
import { kitPiecesToTwinSceneDocument } from "@/lib/kitScene3dBridge"
import { setBlockedTestImageryDomainsOverride } from "@/lib/testImageryPolicy"
import { isSafeDataImageUri, isSafeMediaStreamUrl, isSafeWireUrl } from "@/lib/urlSafety"
import { MediaSnapshot } from "@/media/protocol/media"
import {
  TwinCanvasHost,
  collectDocumentBinaryAssetUrls,
  isBuiltinEngineResourceUri,
  isValidBuiltinEngineUri,
  serializeCanvasDocument,
  supportsWebGpu,
  type TwinHostStatus,
} from "@/lib/twinRenderer"
import { probeRuntimeCapabilities } from "@/lib/gpuCapabilities"
import {
  createDefaultTwinSceneSettings,
  createDefaultTwinSkySettings,
  type TwinSceneDocument,
  type TwinSceneNode,
} from "@/lib/twinSceneTypes"

const editorRoot = path.resolve(import.meta.dirname, "../..")

function makeWhaleLayer(overrides?: Partial<EditableLayer>): EditableLayer {
  return {
    id: "whaletwin-main",
    name: "鲸孪生 · 园区",
    category: "3d",
    presetId: "3d-whaletwin",
    center: [0, 0, 0],
    size: [16, 1, 9],
    color: [0.1, 0.2, 0.3],
    twinScene: {
      view: "scene",
      cuboids: [],
    },
    ...overrides,
  }
}

function makePopupLayer(overrides?: Partial<EditableLayer>): EditableLayer {
  return {
    id: "popup-overlay",
    name: "弹窗",
    category: "control",
    presetId: "widget-popup",
    center: [0, 0, 0],
    size: [480 / 120, 1, 320 / 120],
    color: [0.2, 0.2, 0.2],
    ...overrides,
  }
}

function makeTwinDoc(nodes: TwinSceneNode[]): TwinSceneDocument {
  return {
    schemaVersion: 2,
    sceneSettings: createDefaultTwinSceneSettings(),
    sky: createDefaultTwinSkySettings(),
    cameras: [],
    materials: [],
    nodes,
    interactions: [],
    dataBindings: [],
    extensions: [],
  }
}

describe("M6 Round 7 R5 editor fixes", () => {
  it("T2-02-02: suppresses WhaleTwin double-click entry when topmost visible layer at cursor is a 2D overlay", () => {
    const whale = makeWhaleLayer()
    const popup = makePopupLayer()

    // Visible 2D popup covering board center (960, 540) suppresses WhaleTwin entry even when WhaleTwin is selected
    const blocked = resolveBoardDoubleClickWhaleLayer({
      cuboids: [whale, popup],
      boardX: 960,
      boardY: 540,
      widthPx: 1920,
      heightPx: 1080,
      primarySelectedLayer: whale,
      selectedIds: [whale.id],
    })
    assert.equal(blocked, undefined)

    // Clicking outside the 2D popup bounds (e.g., (200, 200)) still hits the underlying WhaleTwin layer
    const exposed = resolveBoardDoubleClickWhaleLayer({
      cuboids: [whale, popup],
      boardX: 200,
      boardY: 200,
      widthPx: 1920,
      heightPx: 1080,
      primarySelectedLayer: undefined,
      selectedIds: [],
    })
    assert.equal(exposed?.id, whale.id)

    // Hidden 2D popup does not block double-clicking the underlying WhaleTwin layer
    const hiddenPopup = makePopupLayer({ hidden: true })
    const unblocked = resolveBoardDoubleClickWhaleLayer({
      cuboids: [whale, hiddenPopup],
      boardX: 960,
      boardY: 540,
      widthPx: 1920,
      heightPx: 1080,
      primarySelectedLayer: undefined,
      selectedIds: [],
    })
    assert.equal(unblocked?.id, whale.id)

    const throughPopup = makePopupLayer({ widgetConfig: { mouseThrough: true } })
    const through = resolveBoardDoubleClickWhaleLayer({
      cuboids: [whale, throughPopup],
      boardX: 960,
      boardY: 540,
      widthPx: 1920,
      heightPx: 1080,
      selectedIds: [],
    })
    assert.equal(through?.id, whale.id)

    // If WhaleTwin is stacked above the 2D popup, double-clicking enters 3D edit mode
    const whaleOnTop = resolveBoardDoubleClickWhaleLayer({
      cuboids: [popup, whale],
      boardX: 960,
      boardY: 540,
      widthPx: 1920,
      heightPx: 1080,
      primarySelectedLayer: undefined,
      selectedIds: [],
    })
    assert.equal(whaleOnTop?.id, whale.id)

    // Double-clicking empty background with a single visible WhaleTwin falls back cleanly
    const smallWhale = makeWhaleLayer({ center: [-500 / 120, 0, -300 / 120], size: [200 / 120, 1, 200 / 120] })
    const backgroundClick = resolveBoardDoubleClickWhaleLayer({
      cuboids: [smallWhale, makePopupLayer({ center: [500 / 120, 0, 300 / 120], size: [200 / 120, 1, 200 / 120] })],
      boardX: 960,
      boardY: 540,
      widthPx: 1920,
      heightPx: 1080,
      primarySelectedLayer: undefined,
      selectedIds: [],
    })
    assert.equal(backgroundClick?.id, smallWhale.id)
  })

  it("T2-10-01 & T2-10-02: formats fxDiagnostic events and wires ProjectPreview fxDiagnostic alert", () => {
    const zeroPivot = extractFxDiagnosticEvent({
      type: "fxDiagnostic",
      layerId: "whaletwin-main",
      nodeId: "explode-1",
      code: FxDiagnosticCode.ExplodeAnimZeroPivots,
      message: "raw",
    })
    assert.deepEqual(zeroPivot, {
      layerId: "whaletwin-main",
      nodeId: "explode-1",
      code: FxDiagnosticCode.ExplodeAnimZeroPivots,
      message: "子部件共享同一原点 (0,0,0)，无法爆炸分离",
    })

    assert.equal(
      formatFxDiagnosticMessage(FxDiagnosticCode.BuildingAnimNoFloors),
      "目标节点缺少 楼栋>楼层>物体 层级结构",
    )

    const previewSrc = fs.readFileSync(
      path.join(editorRoot, "src/components/ProjectPreview.tsx"),
      "utf8",
    )
    assert.ok(previewSrc.includes("extractFxDiagnosticEvent(event)"))
    assert.ok(previewSrc.includes('data-testid="preview-fx-diagnostic-alert"'))
  })

  it("T2-10-02: EffectNodeInspector warns when LayerAnimation targets a flat primitive even if LayerAnimation is its child", () => {
    const cubeNode: TwinSceneNode = {
      id: "cube-1",
      name: "立方体 (Box)",
      kind: "primitive",
      visible: true,
      position: [0, 0, 0],
      children: ["layer-anim-1"],
      props: { shape: "box" },
    }
    const animNode: TwinSceneNode = {
      id: "layer-anim-1",
      name: "分层动画",
      kind: "layerAnimation",
      parentId: "cube-1",
      visible: true,
      position: [0, 0, 0],
      props: { targetBuildingId: "cube-1" },
    }
    const flatHtml = renderToStaticMarkup(
      React.createElement(EffectNodeInspector, {
        node: animNode,
        allNodes: [cubeNode, animNode],
        originPresets: [],
        onPatchNode: () => {},
      }),
    )
    assert.ok(flatHtml.includes('role="alert"'))
    assert.ok(flatHtml.includes("楼栋 &gt; 楼层 &gt; 物体"))

    const bldgNode: TwinSceneNode = {
      id: "bldg-1",
      name: "主楼",
      kind: "transformGroup",
      visible: true,
      position: [0, 0, 0],
      children: ["floor-1", "layer-anim-2"],
    }
    const floorNode: TwinSceneNode = {
      id: "floor-1",
      name: "1F",
      kind: "primitive",
      parentId: "bldg-1",
      visible: true,
      position: [0, 1, 0],
      props: { shape: "box" },
    }
    const validAnim: TwinSceneNode = {
      id: "layer-anim-2",
      name: "分层动画",
      kind: "layerAnimation",
      parentId: "bldg-1",
      visible: true,
      position: [0, 0, 0],
      props: { targetBuildingId: "bldg-1" },
    }
    const validHtml = renderToStaticMarkup(
      React.createElement(EffectNodeInspector, {
        node: validAnim,
        allNodes: [bldgNode, floorNode, validAnim],
        originPresets: [],
        onPatchNode: () => {},
      }),
    )
    assert.equal(validHtml.includes("目标建筑需满足"), false)
  })

  it("T1-10-03: TwinNodeInspector renders 组件名称 input for TransformGroup nodes", () => {
    const tgNode: TwinSceneNode = {
      id: "node-tg-1",
      name: "变换组 (TransformGroup)",
      kind: "transformGroup",
      visible: true,
      position: [0, 0, 0],
      props: { localAssetLibraryOnly: true, sourceLayerId: "layer-tg-1" },
    }
    const tgLayer: EditableLayer = {
      id: "layer-tg-1",
      name: "变换组 (TransformGroup)",
      category: "3d",
      presetId: "3d-transform-group",
      center: [0, 0, 0],
      size: [2, 2, 2],
      color: [0.42, 0.56, 0.78],
      nodeKind: "transformGroup",
      nodeExt: { localAssetLibraryOnly: true },
    }
    const doc = makeTwinDoc([tgNode])
    const html = renderToStaticMarkup(
      React.createElement(TwinNodeInspector, {
        scene: doc,
        selectedTarget: { kind: "node", id: tgNode.id },
        selectedLayer: tgLayer,
        onSelectTarget: () => {},
        onUpdateScene: () => {},
      }),
    )
    assert.ok(html.includes('id="twin-node-name"'))
    assert.ok(html.includes("组件名称"))
  })

  it("Challenge 2: validates builtin:// URIs strictly and excludes malformed builtin:// URIs from asset registration", () => {
    const validBuiltinUris = [
      "builtin://terrain-grass",
      "builtin://shanhaibi-ground-grid",
      "BUILTIN://terrain-land-normal",
      "builtin://sub/path_1.0-alpha",
    ]
    for (const uri of validBuiltinUris) {
      assert.equal(isValidBuiltinEngineUri(uri), true, `expected valid builtin URI: ${uri}`)
      assert.equal(isBuiltinEngineResourceUri(uri), true, `expected builtin resource URI: ${uri}`)
    }

    assert.equal(isBuiltinEngineResourceUri("resources/Group 2.p_13.di"), true)
    assert.equal(isBuiltinEngineResourceUri("resources/warmup-bj4vctz3bxbo.bin"), true)
    assert.equal(
      isBuiltinEngineResourceUri("2e402660/city-builder/static/images/passTravelAlbedo.png"),
      true,
    )
    assert.equal(
      isBuiltinEngineResourceUri("2e402660/city-builder/static/images/particles/火花.p.di"),
      true,
    )

    const invalidBuiltinUris = [
      "builtin://",
      "builtin:/terrain-grass",
      " builtin://terrain-grass ",
      "builtin://../etc/passwd",
      "builtin://..",
      "builtin://a/../b",
      "builtin://a/./b",
      "builtin://a/",
      "builtin://a//b",
      "builtin://..\\secret",
      "builtin://javascript:alert(1)",
      "builtin://http://evil.com/x.glb",
      "builtin://a?b#c",
      "builtin://foo bar",
      "builtin://terrain-grass\nX-Injected: 1",
      "builtin://terrain-grass\r\n",
      "builtin:///etc/passwd",
      "builtin://.hidden",
    ]
    for (const uri of invalidBuiltinUris) {
      assert.equal(isValidBuiltinEngineUri(uri), false, `expected invalid builtin URI: ${JSON.stringify(uri)}`)
      assert.equal(isBuiltinEngineResourceUri(uri), false, `expected non-builtin URI: ${JSON.stringify(uri)}`)
    }

    const invalidRelativeResourceUris = [
      "resources/../../etc/passwd",
      "resources/./secret.png",
      "resources/",
      "resources//secret.png",
      "resources/a\\secret.png",
      "resources/secret.png\r\n",
      " resources/Group 2.p_13.di ",
      "2e402660/city-builder/static/../../etc/passwd",
      "2e402660/city-builder/static/./a.png",
      "2e402660/city-builder/static/",
      "2e402660/city-builder/static//a.png",
      "2e402660/city-builder/static/a\\b.png",
      "2e402660/city-builder/static/a.png\n",
    ]
    for (const uri of invalidRelativeResourceUris) {
      assert.equal(
        isBuiltinEngineResourceUri(uri),
        false,
        `expected invalid relative resource URI: ${JSON.stringify(uri)}`,
      )
    }

    const maliciousBoard = {
      id: "board-builtin-check",
      name: "Builtin URI Check",
      scene: {
        view: "scene" as const,
        cuboids: [],
        schemaVersion: 2,
        sceneSettings: createDefaultTwinSceneSettings(),
        sky: {
          ...createDefaultTwinSkySettings(),
          hdriUrl: "builtin://http://evil.com/x.glb",
          ibl: {
            ...createDefaultTwinSkySettings().ibl,
            url: "builtin://../etc/passwd",
          },
        },
        materials: [
          {
            id: "mat-adv",
            name: "adv",
            kind: "pbr" as const,
            pbr: {
              albedoTextureUrl: "builtin://javascript:alert(1)",
              normalTextureUrl: "builtin://a?b#c",
              roughnessMetallicTextureUrl: "builtin://foo bar",
              emissiveTextureUrl: "builtin://terrain-grass",
              lightmapTextureUrl: "builtin:/terrain-grass",
              alphaTextureUrl: "resources/../../etc/passwd",
              aoTextureUrl: "2e402660/city-builder/static/../../etc/passwd",
            },
          },
        ],
        nodes: [
          {
            id: "node-adv",
            name: "adv",
            kind: "primitive" as const,
            visible: true,
            position: [0, 0, 0] as [number, number, number],
            props: {
              modelUrl: "builtin://..\\secret",
              videoUrl: "builtin://http://evil.com/x.mp4",
              url: " builtin://terrain-grass ",
              textureUrl: "builtin://terrain-grass\r\n",
              baseTextureUrl: "builtin://a/./b",
              emissiveTextureUrl: "builtin://a//b",
              alphaTextureUrl: "builtin://a/",
              gltfUrl: "builtin:/terrain-grass.glb",
            },
          },
        ],
      },
    }
    const serialized = serializeCanvasDocument({
      mode: "editor",
      activeBoard: maliciousBoard,
    })
    assert.equal(serialized.mediaUrls.size, 0)
    assert.equal(serialized.binaryAssetUrls.size, 0)
    assert.equal(
      collectDocumentBinaryAssetUrls({
        mode: "editor",
        activeBoard: maliciousBoard,
      }).size,
      0,
    )
  })

  it("Iter 7: publish/site/main.js isSafeAssetUrl & isSafeRedirectUrl reject protocol-relative //, backslashes, control chars, SVG data URIs, untrimmed whitespace, and %2e%2e traversal", () => {
    const mainJs = fs.readFileSync(path.resolve(editorRoot, "../publish/site/main.js"), "utf8")
    const helperMatch = mainJs.match(
      /function nonEmpty\(value\)\s*\{[\s\S]*?\n\}\s*\nfunction isSafeAssetUrl\(raw\)\s*\{[\s\S]*?\n\}\s*\nfunction isSafeRedirectUrl\(raw\)\s*\{[\s\S]*?\n\}/,
    )
    assert.ok(helperMatch, "expected nonEmpty + isSafeAssetUrl + isSafeRedirectUrl in publish/site/main.js")
    const context: Record<string, unknown> = {}
    vm.runInNewContext(
      `${helperMatch[0]}\nthis.isSafeAssetUrl = isSafeAssetUrl;\nthis.isSafeRedirectUrl = isSafeRedirectUrl;`,
      context,
    )
    const isSafeAssetUrl = context.isSafeAssetUrl as (raw: unknown) => boolean
    const isSafeRedirectUrl = context.isSafeRedirectUrl as (raw: unknown) => boolean

    assert.equal(isSafeAssetUrl("/api/project-assets/logo/image/png"), true)
    assert.equal(isSafeAssetUrl("/kits/favicon.ico"), true)
    assert.equal(isSafeAssetUrl("https://cdn.example.com/logo.png"), true)
    assert.equal(isSafeAssetUrl("http://127.0.0.1:8080/logo.png"), true)
    assert.equal(isSafeAssetUrl("data:image/png;base64,AA=="), true)
    assert.equal(isSafeAssetUrl("blob:https://example.com/123"), true)

    assert.equal(isSafeAssetUrl("//evil.com/logo.png"), false)
    assert.equal(isSafeAssetUrl("/\\evil.com/logo.png"), false)
    assert.equal(isSafeAssetUrl("/api/logo.png\\..\\secret"), false)
    assert.equal(isSafeAssetUrl("javascript:alert(1)"), false)
    assert.equal(isSafeAssetUrl("data:image/svg+xml,<svg/>"), false)
    assert.equal(isSafeAssetUrl("data:image/svg;base64,PHN2Zz4="), false)
    assert.equal(isSafeAssetUrl("data: image/svg;base64,PHN2Zz4="), false)
    assert.equal(isSafeAssetUrl("data:application/javascript,alert(1)"), false)
    assert.equal(isSafeAssetUrl("builtin://terrain-grass"), false)
    assert.equal(isSafeAssetUrl("builtin:/terrain-grass"), false)
    assert.equal(isSafeAssetUrl("resources/Group 2.p_13.di"), false)
    assert.equal(isSafeAssetUrl("https://example.com/a\r\nb.png"), false)
    assert.equal(isSafeAssetUrl("https://example.com/a.png\r\n"), false)
    assert.equal(isSafeAssetUrl("https://example.com/a.png "), false)
    assert.equal(isSafeAssetUrl(" https://example.com/a.png"), false)
    assert.equal(isSafeAssetUrl("/api/%2e%2e/etc/passwd"), false)
    assert.equal(isSafeAssetUrl("https://example.com/%2e%2e/etc/passwd"), false)
    assert.equal(isSafeAssetUrl("https://%2e%2e/a.png"), false)
    assert.equal(isSafeAssetUrl("https://example.com%2f%2e%2e"), false)
    assert.equal(isSafeAssetUrl("https:///a.png"), false)
    assert.equal(isSafeAssetUrl("https://"), false)
    assert.equal(isSafeAssetUrl("https://example.com/a.png?v=1#frag"), true)
    assert.equal(isSafeAssetUrl("/api/%2e/etc/passwd"), false)
    assert.equal(isSafeAssetUrl("/api/a%5cb.png"), false)
    assert.equal(isSafeAssetUrl(""), false)

    assert.equal(isSafeRedirectUrl("https://example.com/next"), true)
    assert.equal(isSafeRedirectUrl("https://example.com/a.png?v=1#frag"), true)
    assert.equal(isSafeRedirectUrl("/publish/?project=123"), true)
    assert.equal(isSafeRedirectUrl("//evil.com/next"), false)
    assert.equal(isSafeRedirectUrl("https://example.com/next\r\n"), false)
    assert.equal(isSafeRedirectUrl("https://example.com/next "), false)
    assert.equal(isSafeRedirectUrl("/api/%2e%2e/etc/passwd"), false)
    assert.equal(isSafeRedirectUrl("https://example.com/%2e%2e/secret"), false)
    assert.equal(isSafeRedirectUrl("https://%2e%2e/a.png"), false)
    assert.equal(isSafeRedirectUrl("https://example.com%2f%2e%2e"), false)
    assert.equal(isSafeRedirectUrl("https:///a.png"), false)
    assert.equal(isSafeRedirectUrl("https://"), false)
  })

  it("Iter 8: twinRenderer enforces cross-stack URI/traversal/SVG parity and case-insensitive resources/ prefix", () => {
    assert.equal(isBuiltinEngineResourceUri("Resources/Group 2.p_13.di"), true)
    assert.equal(isBuiltinEngineResourceUri("resources/%2e%2e/etc/passwd"), false)
    assert.equal(
      isBuiltinEngineResourceUri("2e402660/city-builder/static/%2e%2e/%2e%2e/etc/passwd"),
      false,
    )

    const maliciousBoard = {
      id: "board-wave7-uri-parity",
      name: "Wave7 URI Parity",
      scene: {
        view: "scene" as const,
        cuboids: [],
        schemaVersion: 2,
        sceneSettings: createDefaultTwinSceneSettings(),
        sky: {
          ...createDefaultTwinSkySettings(),
          hdriUrl: "https://example.com/sky.hdr\r\n",
          ibl: {
            ...createDefaultTwinSkySettings().ibl,
            url: "/api/%2e%2e/etc/passwd",
          },
        },
        materials: [
          {
            id: "mat-wave7",
            name: "wave7",
            kind: "pbr" as const,
            pbr: {
              albedoTextureUrl: "//evil.com/a.png",
              normalTextureUrl: "data:image/svg+xml,<svg/>",
              roughnessMetallicTextureUrl: "data:image/svg;base64,PHN2Zz4=",
              emissiveTextureUrl: "data: image/svg+xml,<svg/>",
              lightmapTextureUrl: "https://example.com/a.png ",
              alphaTextureUrl: "https://example.com/a.png\r\n",
              aoTextureUrl: "resources/%2e%2e/etc/passwd",
            },
          },
        ],
        nodes: [
          {
            id: "node-wave7",
            name: "wave7",
            kind: "primitive" as const,
            visible: true,
            position: [0, 0, 0] as [number, number, number],
            props: {
              textureUrl: "Resources/Group 2.p_13.di",
              baseTextureUrl: "/api/%2e%2e/etc/passwd",
              emissiveTextureUrl: "data:image/png;base64,AA==",
              alphaTextureUrl: "DATA:IMAGE/PNG;base64,AA==",
              modelUrl: "https://example.com/%2e%2e/model.glb",
              gltfUrl: "2e402660/city-builder/static/%2e%2e/%2e%2e/etc/passwd",
            },
          },
        ],
      },
    }

    const serialized = serializeCanvasDocument({
      mode: "editor",
      activeBoard: maliciousBoard,
    })
    assert.deepEqual(Array.from(serialized.mediaUrls.keys()).sort(), [
      "DATA:IMAGE/PNG;base64,AA==",
      "data:image/png;base64,AA==",
    ])
    assert.equal(serialized.binaryAssetUrls.size, 0)
    assert.equal(
      collectDocumentBinaryAssetUrls({
        mode: "editor",
        activeBoard: maliciousBoard,
      }).size,
      0,
    )
  })

  it("Iter 8: probeRuntimeCapabilities and supportsWebGpu fall back cleanly when navigator.gpu.requestAdapter hangs", async () => {
    const prevDescriptor = Object.getOwnPropertyDescriptor(globalThis, "navigator")
    Object.defineProperty(globalThis, "navigator", {
      configurable: true,
      value: {
        userAgent: "Mozilla/5.0 Chrome/135.0.0.0 Safari/537.36",
        hardwareConcurrency: 8,
        gpu: {
          requestAdapter: () => new Promise<null>(() => {}),
        },
      },
    })
    try {
      const start = Date.now()
      const report = await probeRuntimeCapabilities({
        requestAdapterTimeoutMs: 30,
        webgl2Info: {
          available: true,
          hardwareAccelerated: true,
          renderer: "ANGLE (Apple, Apple M3, OpenGL 4.1)",
          vendor: "Google Inc.",
        },
      })
      const elapsed = Date.now() - start
      assert.equal(report.webgpuAvailable, false)
      assert.equal(report.webgl2Available, true)
      assert.equal(report.canRender3d, true)
      assert.ok(elapsed < 1000, `expected bounded timeout fallback, took ${elapsed}ms`)

      const gpuSupported = await supportsWebGpu(30)
      assert.equal(gpuSupported, false)
    } finally {
      if (prevDescriptor) {
        Object.defineProperty(globalThis, "navigator", prevDescriptor)
      } else {
        Reflect.deleteProperty(globalThis, "navigator")
      }
    }
  })

  it("Iter 8: probeRuntimeCapabilities and supportsWebGpu fall back cleanly when adapter.requestDevice hangs or rejects, and destroy probe device on success", async () => {
    const prevDescriptor = Object.getOwnPropertyDescriptor(globalThis, "navigator")
    const webgl2Info = {
      available: true,
      hardwareAccelerated: true,
      renderer: "ANGLE (Apple, Apple M3, OpenGL 4.1)",
      vendor: "Google Inc.",
    }
    try {
      // 1. Hanging requestDevice()
      Object.defineProperty(globalThis, "navigator", {
        configurable: true,
        value: {
          userAgent: "Mozilla/5.0 Chrome/135.0.0.0 Safari/537.36",
          hardwareConcurrency: 8,
          gpu: {
            requestAdapter: async () => ({
              info: { description: "Apple M3" },
              requestDevice: () => new Promise<null>(() => {}),
            }),
          },
        },
      })
      const hangStart = Date.now()
      const hangReport = await probeRuntimeCapabilities({
        requestAdapterTimeoutMs: 30,
        webgl2Info,
      })
      assert.equal(hangReport.webgpuAvailable, false)
      assert.equal(hangReport.webgl2Available, true)
      assert.equal(hangReport.canRender3d, true)
      assert.ok(Date.now() - hangStart < 1000)
      assert.equal(await supportsWebGpu(30), false)

      // 2. Rejecting requestDevice()
      Object.defineProperty(globalThis, "navigator", {
        configurable: true,
        value: {
          userAgent: "Mozilla/5.0 Chrome/135.0.0.0 Safari/537.36",
          hardwareConcurrency: 8,
          gpu: {
            requestAdapter: async () => ({
              info: { description: "Apple M3" },
              requestDevice: async () => {
                throw new Error("GPUDevice creation failed")
              },
            }),
          },
        },
      })
      const rejectReport = await probeRuntimeCapabilities({
        requestAdapterTimeoutMs: 50,
        webgl2Info,
      })
      assert.equal(rejectReport.webgpuAvailable, false)
      assert.equal(await supportsWebGpu(50), false)
      await assert.rejects(() => requireWebGpu(), /WebGPU/)

      // 3. Working requestDevice() destroys probe device immediately and reports true
      let destroyedCount = 0
      Object.defineProperty(globalThis, "navigator", {
        configurable: true,
        value: {
          userAgent: "Mozilla/5.0 Chrome/135.0.0.0 Safari/537.36",
          hardwareConcurrency: 8,
          gpu: {
            requestAdapter: async () => ({
              info: { description: "Apple M3" },
              requestDevice: async () => ({
                destroy: () => {
                  destroyedCount += 1
                },
              }),
            }),
          },
        },
      })
      const okReport = await probeRuntimeCapabilities({
        requestAdapterTimeoutMs: 50,
        webgl2Info,
      })
      assert.equal(okReport.webgpuAvailable, true)
      assert.equal(await supportsWebGpu(50), true)
      await requireWebGpu()
      assert.equal(destroyedCount, 3)
    } finally {
      if (prevDescriptor) {
        Object.defineProperty(globalThis, "navigator", prevDescriptor)
      } else {
        Reflect.deleteProperty(globalThis, "navigator")
      }
    }
  })

  it("Iter 8: TwinCanvasHost replaces WebGPU-locked <canvas> cleanly on webgpu -> webgl2 fallback and rebinds mountPublishedProject", async () => {
    type MockNode = {
      tagName: string
      parentNode: MockParent | null
      parentElement: MockParent | null
      id: string
      className: string
      tabIndex: number
      width: number
      height: number
      style: { cssText: string; [k: string]: string }
      dataset: Record<string, string | undefined>
      attrs: Record<string, string>
      listeners: Map<string, Set<(...args: unknown[]) => void>>
      lockedContext?: string
      getAttribute: (name: string) => string | null
      setAttribute: (name: string, val: string) => void
      removeAttribute: (name: string) => void
      addEventListener: (type: string, cb: (...args: unknown[]) => void) => void
      removeEventListener: (type: string, cb: (...args: unknown[]) => void) => void
      getBoundingClientRect: () => { left: number; top: number; width: number; height: number }
      getContext: (kind: string) => object | null
      replaceWith: (next: MockNode) => void
      after: (sibling: MockNode) => void
      append: (...nodes: MockNode[]) => void
      replaceChildren: (...nodes: MockNode[]) => void
      remove: () => void
      get previousElementSibling(): MockNode | null
    }
    type MockParent = MockNode & { children: MockNode[] }

    const createMockEl = (tagName: string): MockParent => {
      const el: MockParent = {
        tagName: tagName.toUpperCase(),
        parentNode: null,
        parentElement: null,
        id: "",
        className: "",
        tabIndex: -1,
        width: 300,
        height: 150,
        style: { cssText: "" },
        dataset: {},
        attrs: {},
        listeners: new Map(),
        children: [],
        getAttribute(name: string) {
          return name in this.attrs ? this.attrs[name]! : null
        },
        setAttribute(name: string, val: string) {
          this.attrs[name] = val
        },
        removeAttribute(name: string) {
          delete this.attrs[name]
        },
        addEventListener(type: string, cb: (...args: unknown[]) => void) {
          let set = this.listeners.get(type)
          if (!set) {
            set = new Set()
            this.listeners.set(type, set)
          }
          set.add(cb)
        },
        removeEventListener(type: string, cb: (...args: unknown[]) => void) {
          this.listeners.get(type)?.delete(cb)
        },
        getBoundingClientRect() {
          return { left: 0, top: 0, width: 1280, height: 720 }
        },
        getContext(kind: string) {
          if (this.tagName !== "CANVAS") return null
          if (this.lockedContext && this.lockedContext !== kind) return null
          this.lockedContext = kind
          return { kind }
        },
        replaceWith(next: MockNode) {
          const parent = this.parentNode
          if (!parent) return
          const idx = parent.children.indexOf(this)
          if (idx < 0) return
          this.parentNode = null
          this.parentElement = null
          next.parentNode = parent
          next.parentElement = parent
          parent.children.splice(idx, 1, next)
        },
        after(sibling: MockNode) {
          const parent = this.parentNode
          if (!parent) return
          if (sibling.parentNode) {
            const oldIdx = sibling.parentNode.children.indexOf(sibling)
            if (oldIdx >= 0) sibling.parentNode.children.splice(oldIdx, 1)
          }
          const idx = parent.children.indexOf(this)
          sibling.parentNode = parent
          sibling.parentElement = parent
          parent.children.splice(idx + 1, 0, sibling)
        },
        append(...nodes: MockNode[]) {
          for (const n of nodes) {
            n.parentNode = this
            n.parentElement = this
            this.children.push(n)
          }
        },
        replaceChildren(...nodes: MockNode[]) {
          for (const c of this.children) {
            c.parentNode = null
            c.parentElement = null
          }
          this.children = []
          this.append(...nodes)
        },
        remove() {
          const parent = this.parentNode
          if (!parent) return
          const idx = parent.children.indexOf(this)
          if (idx >= 0) parent.children.splice(idx, 1)
          this.parentNode = null
          this.parentElement = null
        },
        get previousElementSibling() {
          const parent = this.parentNode
          if (!parent) return null
          const idx = parent.children.indexOf(this)
          return idx > 0 ? parent.children[idx - 1]! : null
        },
      }
      return el
    }

    const prevDocument = (globalThis as { document?: unknown }).document
    const prevWindow = (globalThis as { window?: unknown }).window
    const hostProto = TwinCanvasHost.prototype as unknown as {
      createWithBackend: (backend: "webgpu" | "webgl2", snapshot: Uint8Array) => Promise<unknown>
    }
    const origCreateWithBackend = hostProto.createWithBackend

    const viewport = createMockEl("main")
    const initialCanvas = createMockEl("canvas")
    initialCanvas.id = "scene-root"
    initialCanvas.className = "scene"
    initialCanvas.setAttribute("aria-label", "发布场景")
    initialCanvas.style.cssText = "width: 100%; height: 100%;"
    initialCanvas.tabIndex = 0
    initialCanvas.width = 1280
    initialCanvas.height = 720
    initialCanvas.dataset.light3d = "false"
    initialCanvas.dataset.engine = "pending"
    viewport.append(initialCanvas)

    const rootEl = createMockEl("div")
    ;(globalThis as { document?: unknown }).document = {
      createElement: (tag: string) => createMockEl(tag),
      documentElement: rootEl,
      fullscreenElement: null,
      addEventListener() {},
      removeEventListener() {},
    }
    ;(globalThis as { window?: unknown }).window = {
      addEventListener() {},
      removeEventListener() {},
      dispatchEvent() {
        return true
      },
      setInterval,
      clearInterval,
      setTimeout,
      clearTimeout,
      localStorage: { removeItem() {} },
      sessionStorage: { removeItem() {} },
      location: { origin: "http://localhost:3000", assign() {} },
      open() {},
    }

    const pointerDownCalls: Array<[number, number, number]> = []
    const backendAttempts: Array<{ backend: string; canvas: MockNode }> = []
    hostProto.createWithBackend = async function (
      this: TwinCanvasHost,
      backend: "webgpu" | "webgl2",
    ) {
      const active = this.getCanvas() as unknown as MockNode
      backendAttempts.push({ backend, canvas: active })
      if (backend === "webgpu") {
        // Simulate WebGPU locking the canvas context and overwriting canvas.id
        active.getContext("webgpu")
        active.id = "digitaltwin-twin-1"
        throw new Error("TwinCanvas (webgpu) 初始化超时")
      }
      // WebGL2 MUST receive a fresh canvas not locked to webgpu
      const gl = active.getContext("webgl2")
      assert.ok(gl, "expected fresh replacement canvas to allow getContext('webgl2')")
      return {
        update_document() {},
        update_control() {},
        register_image() {},
        pointer_down(x: number, y: number, button: number) {
          pointerDownCalls.push([x, y, button])
        },
        pointer_move() {},
        pointer_up() {},
        pointer_leave() {},
        wheel() {},
        set_zoom() {},
        center_viewport() {},
        trigger_board_transition() {},
        free() {},
      }
    }

    try {
      const statuses: TwinHostStatus[] = []
      const replacedEvents: Array<{ next: HTMLCanvasElement; prev: HTMLCanvasElement }> = []
      const capabilities = {
        webgpuAvailable: true,
        webgl2Available: true,
        canRender3d: true,
        hardwareAccelerated: true,
        isSoftwareRasterizer: false,
        rendererName: "Apple M3",
        vendorName: "Apple",
        cpuCores: 8,
        deviceMemoryGb: 16,
        gpuScore: 95,
        gpuTier: "discrete-high" as const,
        platform: {
          osKind: "macos" as const,
          browserStatus: "supported" as const,
          isMobileBrowser: false,
          isCompanionApp: false,
          unsupportedMobileEditorControl: false,
        },
        warnings: [],
      }

      const player = mountPublishedProject(
        initialCanvas as unknown as HTMLCanvasElement,
        {
          id: "proj-fallback",
          name: "WebGPU Fallback Test",
          boards: [
            {
              id: "board-1",
              name: "Main",
              scene: { view: "scene", cuboids: [] },
            },
          ],
        },
        null,
        {
          capabilities,
          onStatus: (s) => statuses.push(s),
          onCanvasReplaced: (next, prev) => replacedEvents.push({ next, prev }),
        },
      )

      try {
        await new Promise((r) => setTimeout(r, 20))

        assert.equal(backendAttempts.length, 2)
        assert.equal(backendAttempts[0]?.backend, "webgpu")
        assert.equal(backendAttempts[0]?.canvas, initialCanvas)
        assert.equal(backendAttempts[1]?.backend, "webgl2")

        assert.equal(replacedEvents.length, 1)
        const nextCanvas = replacedEvents[0]!.next as unknown as MockParent
        assert.notEqual(nextCanvas, initialCanvas)
        assert.equal(replacedEvents[0]!.prev, initialCanvas as unknown as HTMLCanvasElement)
        assert.equal(backendAttempts[1]?.canvas, nextCanvas)

        // Old canvas was detached and replacement canvas occupies its slot right before overlay root
        assert.equal(initialCanvas.parentNode, null)
        assert.equal(nextCanvas.parentNode, viewport)
        assert.equal(viewport.children[0], nextCanvas)

        // Preserved metadata/styles/original id without stale data-engine
        assert.equal(nextCanvas.id, "scene-root")
        assert.equal(nextCanvas.className, "scene")
        assert.equal(nextCanvas.getAttribute("aria-label"), "发布场景")
        assert.equal(nextCanvas.style.cssText, "width: 100%; height: 100%;")
        assert.equal(nextCanvas.tabIndex, 0)
        assert.equal(nextCanvas.width, 1280)
        assert.equal(nextCanvas.height, 720)
        assert.equal(nextCanvas.dataset.light3d, "false")
        assert.equal(nextCanvas.dataset.engine, "webgl2")

        const readyStatus = statuses.find((s) => s.ready)
        assert.ok(readyStatus)
        assert.equal(readyStatus.backend, "webgl2")
        assert.equal(readyStatus.canvas, nextCanvas as unknown as HTMLCanvasElement)

        // Pointer listeners must be detached from old canvas and active on replacement canvas
        assert.equal(initialCanvas.listeners.get("pointerdown")?.size ?? 0, 0)
        const nextPointerListeners = nextCanvas.listeners.get("pointerdown")
        assert.equal(nextPointerListeners?.size, 1)
        for (const cb of nextPointerListeners!) {
          cb({ isPrimary: true, clientX: 120, clientY: 240, button: 0, shiftKey: false, ctrlKey: false, metaKey: false, pointerId: 1 })
        }
        assert.deepEqual(pointerDownCalls, [[120, 240, 0]])
      } finally {
        player.dispose()
      }
    } finally {
      hostProto.createWithBackend = origCreateWithBackend
      if (prevDocument === undefined) {
        delete (globalThis as { document?: unknown }).document
      } else {
        ;(globalThis as { document?: unknown }).document = prevDocument
      }
      if (prevWindow === undefined) {
        delete (globalThis as { window?: unknown }).window
      } else {
        ;(globalThis as { window?: unknown }).window = prevWindow
      }
    }
  })

  it("Iter 9: twinRenderer serializeCanvasDocument rejects authority/empty-authority traversal URLs and accepts valid https URLs with query/fragment", () => {
    const board = {
      id: "board-iter9-authority",
      name: "Authority Traversal Parity",
      scene: {
        view: "scene" as const,
        cuboids: [],
        schemaVersion: 2,
        sceneSettings: createDefaultTwinSceneSettings(),
        sky: createDefaultTwinSkySettings(),
        materials: [
          {
            id: "mat-authority",
            name: "authority",
            kind: "pbr" as const,
            pbr: {
              albedoTextureUrl: "https://%2e%2e/a.png",
              normalTextureUrl: "https://example.com%2f%2e%2e",
              roughnessMetallicTextureUrl: "https:///a.png",
              emissiveTextureUrl: "https://example.com/a.png?v=1#frag",
            },
          },
        ],
        nodes: [
          {
            id: "node-authority",
            name: "authority",
            kind: "primitive" as const,
            visible: true,
            position: [0, 0, 0] as [number, number, number],
            props: {
              textureUrl: "https://%2e%2e/a.png",
              baseTextureUrl: "https://example.com%2f%2e%2e",
              alphaTextureUrl: "https:///a.png",
              emissiveTextureUrl: "https://example.com/a.png?v=1#frag",
              modelUrl: "https://%2e%2e/a.glb",
              gltfUrl: "https:///a.glb",
            },
          },
        ],
      },
    }

    const serialized = serializeCanvasDocument({
      mode: "editor",
      activeBoard: board,
    })
    assert.deepEqual(Array.from(serialized.mediaUrls.keys()), [
      "https://example.com/a.png?v=1#frag",
    ])
    assert.equal(serialized.binaryAssetUrls.size, 0)
    assert.equal(
      collectDocumentBinaryAssetUrls({
        mode: "editor",
        activeBoard: board,
      }).size,
      0,
    )
  })

  it("Iter 9: TwinCanvasHost invokes TwinCanvas.cancel_create on createWithBackendTimeout expiry and dispose() mid-create", async () => {
    type MockEl = {
      tagName: string
      parentNode: MockEl | null
      parentElement: MockEl | null
      id: string
      className: string
      tabIndex: number
      width: number
      height: number
      style: Record<string, string>
      dataset: Record<string, string | undefined>
      attrs: Record<string, string>
      children: MockEl[]
      getAttribute: (name: string) => string | null
      setAttribute: (name: string, val: string) => void
      removeAttribute: (name: string) => void
      addEventListener: () => void
      removeEventListener: () => void
      getBoundingClientRect: () => { left: number; top: number; width: number; height: number }
      after: () => void
      append: (...nodes: MockEl[]) => void
      replaceChildren: (...nodes: MockEl[]) => void
      remove: () => void
    }
    const makeMockEl = (tagName: string): MockEl => {
      const children: MockEl[] = []
      const el: MockEl = {
        tagName: tagName.toUpperCase(),
        parentNode: null,
        parentElement: null,
        id: "canvas-cancel-test",
        className: "",
        tabIndex: 0,
        width: 800,
        height: 600,
        style: { cssText: "" },
        dataset: {},
        attrs: {},
        children,
        getAttribute(name: string) {
          return name in this.attrs ? this.attrs[name]! : null
        },
        setAttribute(name: string, val: string) {
          this.attrs[name] = val
        },
        removeAttribute(name: string) {
          delete this.attrs[name]
        },
        addEventListener() {},
        removeEventListener() {},
        getBoundingClientRect() {
          return { left: 0, top: 0, width: 800, height: 600 }
        },
        after() {},
        append(...nodes: MockEl[]) {
          for (const n of nodes) {
            n.parentNode = this
            n.parentElement = this
            this.children.push(n)
          }
        },
        replaceChildren(...nodes: MockEl[]) {
          this.children = []
          this.append(...nodes)
        },
        remove() {},
      }
      return el
    }

    type MockTwinCtor = {
      register_font: (bytes: Uint8Array) => void
      cancel_create?: (canvas: HTMLCanvasElement) => boolean
      create: (
        canvas: HTMLCanvasElement,
        snapshot: Uint8Array,
        onEvent: (bytes: Uint8Array) => void,
      ) => Promise<unknown>
    }

    const hostProto = TwinCanvasHost.prototype as unknown as {
      init: (initialInput: unknown, publishedWire?: unknown, caps?: unknown) => Promise<void>
      loadModule: (backend: "webgpu" | "webgl2") => Promise<MockTwinCtor>
      createWithBackendTimeout: (
        backend: "webgpu" | "webgl2",
        snapshot: Uint8Array,
        timeoutMs: number,
      ) => Promise<unknown>
    }
    const origInit = hostProto.init
    const origLoadModule = hostProto.loadModule

    const prevDocument = (globalThis as { document?: unknown }).document
    const prevWindow = (globalThis as { window?: unknown }).window
    ;(globalThis as { document?: unknown }).document = {
      createElement: (tag: string) => makeMockEl(tag),
      documentElement: makeMockEl("div"),
      fullscreenElement: null,
      addEventListener() {},
      removeEventListener() {},
    }
    ;(globalThis as { window?: unknown }).window = {
      addEventListener() {},
      removeEventListener() {},
      dispatchEvent() {
        return true
      },
      setInterval,
      clearInterval,
      setTimeout,
      clearTimeout,
      localStorage: { removeItem() {} },
      sessionStorage: { removeItem() {} },
      location: { origin: "http://localhost:3000", assign() {} },
      open() {},
    }

    const capabilities = {
      webgpuAvailable: true,
      webgl2Available: true,
      canRender3d: true,
      hardwareAccelerated: true,
      isSoftwareRasterizer: false,
      rendererName: "Apple M3",
      vendorName: "Apple",
      cpuCores: 8,
      deviceMemoryGb: 16,
      gpuScore: 95,
      gpuTier: "discrete-high" as const,
      platform: {
        osKind: "macos" as const,
        browserStatus: "supported" as const,
        isMobileBrowser: false,
        isCompanionApp: false,
        unsupportedMobileEditorControl: false,
      },
      warnings: [],
    }
    const docInput = {
      mode: "preview" as const,
      activeBoard: {
        id: "board-cancel",
        name: "Cancel Test",
        scene: { view: "scene" as const, cuboids: [] },
      },
    }

    try {
      // 1. Timeout on "webgpu" in createWithBackendTimeout invokes TwinCanvas.cancel_create(canvas)
      const timeoutCancelled: HTMLCanvasElement[] = []
      hostProto.init = async function () {}
      hostProto.loadModule = async () => ({
        register_font() {},
        cancel_create(canvas: HTMLCanvasElement) {
          timeoutCancelled.push(canvas)
          return true
        },
        create: () => new Promise(() => {}),
      })
      const canvas1 = makeMockEl("canvas") as unknown as HTMLCanvasElement
      const host1 = new TwinCanvasHost(canvas1, docInput, () => {})
      await assert.rejects(
        () => hostProto.createWithBackendTimeout.call(host1, "webgpu", new Uint8Array(), 15),
        /TwinCanvas \(webgpu\) 初始化超时/,
      )
      assert.deepEqual(timeoutCancelled, [canvas1])
      host1.dispose()

      // 2. TwinCanvasHost.dispose() mid-create invokes TwinCanvas.cancel_create(canvas) and avoids webgl2 fallback
      hostProto.init = origInit
      const disposeCancelled: HTMLCanvasElement[] = []
      const loadCalls: Array<"webgpu" | "webgl2"> = []
      let markCreateStarted: (() => void) | undefined
      const createStarted = new Promise<void>((resolve) => {
        markCreateStarted = resolve
      })
      hostProto.loadModule = async (backend) => {
        loadCalls.push(backend)
        return {
          register_font() {},
          cancel_create(canvas: HTMLCanvasElement) {
            disposeCancelled.push(canvas)
            return true
          },
          create: () => {
            markCreateStarted?.()
            return new Promise(() => {})
          },
        }
      }
      const statuses: TwinHostStatus[] = []
      const canvas2 = makeMockEl("canvas") as unknown as HTMLCanvasElement
      const host2 = new TwinCanvasHost(
        canvas2,
        docInput,
        () => {},
        (s) => statuses.push(s),
        undefined,
        undefined,
        capabilities,
      )
      await createStarted
      host2.dispose()
      await new Promise((r) => setTimeout(r, 15))
      assert.deepEqual(disposeCancelled, [canvas2])
      assert.deepEqual(loadCalls, ["webgpu"])
      // Only boot-milestone statuses may have been reported; disposal must never surface
      // a ready, error, or webgl2-fallback status.
      assert.deepEqual(
        statuses.map((s) => s.stage),
        ["downloading", "building"],
      )
      assert.equal(
        statuses.some((s) => s.ready || s.error !== undefined),
        false,
      )

      // 3. Safe guards when loadModule hasn't resolved or cancel_create is absent in mock
      hostProto.init = async function () {}
      hostProto.loadModule = () => new Promise(() => {})
      const canvas3 = makeMockEl("canvas") as unknown as HTMLCanvasElement
      const host3 = new TwinCanvasHost(canvas3, docInput, () => {})
      await assert.rejects(
        () => hostProto.createWithBackendTimeout.call(host3, "webgpu", new Uint8Array(), 15),
        /TwinCanvas \(webgpu\) 初始化超时/,
      )
      host3.dispose()

      hostProto.loadModule = async () => ({
        register_font() {},
        create: () => new Promise(() => {}),
      })
      const canvas4 = makeMockEl("canvas") as unknown as HTMLCanvasElement
      const host4 = new TwinCanvasHost(canvas4, docInput, () => {})
      await assert.rejects(
        () => hostProto.createWithBackendTimeout.call(host4, "webgpu", new Uint8Array(), 15),
        /TwinCanvas \(webgpu\) 初始化超时/,
      )
      host4.dispose()
    } finally {
      hostProto.init = origInit
      hostProto.loadModule = origLoadModule
      if (prevDocument === undefined) {
        delete (globalThis as { document?: unknown }).document
      } else {
        ;(globalThis as { document?: unknown }).document = prevDocument
      }
      if (prevWindow === undefined) {
        delete (globalThis as { window?: unknown }).window
      } else {
        ;(globalThis as { window?: unknown }).window = prevWindow
      }
    }
  })

  it("Iter 10: twinRenderer rejects authority userinfo/port/%2f, /%2f root-relative, non-raster data:image/, and sanitizes backgroundMediaUrl & sky.* URLs before FlatBuffers", () => {
    const adversarialUrls = [
      "https://%2e%2e:8080/a.png",
      "https://user@%2e%2e/a.png",
      "https://%2f/a.png",
      "/%2f/evil.com",
      "/%2F/evil.com",
      "https://example.com:abc/a.png",
      "https://@example.com/a.png",
      "https://user@/a.png",
      "https://a:b:c/a.png",
      "https://[%2e%2e]/a.png",
      "data:image/x-icon;base64,AA==",
      "data:image/png,hello",
      `data:image/png;base64,${"A".repeat(4 * 1024 * 1024 + 16)}`,
    ]

    for (const badUrl of adversarialUrls) {
      const board = {
        id: "board-iter10-bad",
        name: "Iter 10 Bad",
        settings: {
          ...DEFAULT_BOARD_SETTINGS,
          backgroundEnabled: true,
          backgroundMediaUrl: badUrl,
        },
        scene: {
          view: "scene" as const,
          cuboids: [],
          schemaVersion: 2,
          sceneSettings: createDefaultTwinSceneSettings(),
          sky: {
            ...createDefaultTwinSkySettings(),
            hdriUrl: badUrl,
            ibl: {
              ...createDefaultTwinSkySettings().ibl,
              url: badUrl,
            },
            clouds: {
              ...createDefaultTwinSkySettings().clouds,
              densityMapUrl: badUrl,
            },
            skyTexturesCluster: [badUrl, "https://cdn.example.com/ok.png"],
          },
          materials: [
            {
              id: "mat-iter10",
              name: "iter10",
              kind: "pbr" as const,
              pbr: {
                albedoTextureUrl: badUrl,
              },
            },
          ],
          nodes: [
            {
              id: "node-iter10",
              name: "iter10",
              kind: "primitive" as const,
              visible: true,
              position: [0, 0, 0] as [number, number, number],
              props: {
                textureUrl: badUrl,
                modelUrl: badUrl,
              },
            },
          ],
        },
      }
      const serialized = serializeCanvasDocument({
        mode: "editor",
        activeBoard: board,
      })
      assert.deepEqual(
        Array.from(serialized.mediaUrls.keys()),
        ["https://cdn.example.com/ok.png"],
        `expected unsafe URL rejected from mediaUrls: ${badUrl}`,
      )
      assert.equal(serialized.binaryAssetUrls.size, 0, `expected no binaryAssetUrls for ${badUrl}`)

      const doc = CanvasDocumentSnapshot.getRootAsCanvasDocumentSnapshot(new ByteBuffer(serialized.snapshot))
      const activeBoard = doc.activeBoard()
      assert.ok(activeBoard)
      assert.equal(
        activeBoard.settings()?.backgroundMediaKey() ?? null,
        null,
        `expected unsafe backgroundMediaUrl omitted from FlatBuffers: ${badUrl}`,
      )
      const twinSky = activeBoard.twinScene()?.sky()
      assert.ok(twinSky)
      assert.equal(twinSky.hdriUrl(), null, `expected unsafe sky.hdriUrl omitted: ${badUrl}`)
      assert.equal(twinSky.ibl()?.url() ?? null, null, `expected unsafe sky.ibl.url omitted: ${badUrl}`)
      assert.equal(
        twinSky.clouds()?.densityMapUrl() ?? null,
        null,
        `expected unsafe sky.clouds.densityMapUrl omitted: ${badUrl}`,
      )
      assert.equal(twinSky.skyTexturesClusterLength(), 1)
      assert.equal(twinSky.skyTexturesCluster(0), "https://cdn.example.com/ok.png")
    }

    // Also verify javascript:/data:image/svg+xml in backgroundMediaUrl and sky.* are omitted,
    // while valid builtin://, resources/, IPv6, user@host:port, and raster data:image/ URIs are preserved.
    const safeBoard = {
      id: "board-iter10-good",
      name: "Iter 10 Good",
      settings: {
        ...DEFAULT_BOARD_SETTINGS,
        backgroundEnabled: true,
        backgroundMediaUrl: "data:image/webp;base64,UklGRg==",
      },
      scene: {
        view: "scene" as const,
        cuboids: [],
        schemaVersion: 2,
        sceneSettings: createDefaultTwinSceneSettings(),
        sky: {
          ...createDefaultTwinSkySettings(),
          hdriUrl: "builtin://terrain-grass",
          ibl: {
            ...createDefaultTwinSkySettings().ibl,
            url: "sky",
          },
          clouds: {
            ...createDefaultTwinSkySettings().clouds,
            densityMapUrl: "resources/sky/cloud.png",
          },
          skyTexturesCluster: [
            "javascript:alert(1)",
            "data:image/svg+xml,<svg/>",
            "https://user@cdn.example.com:8443/px.png?v=1#f",
            "http://[::1]:8080/nx.png",
          ],
        },
        nodes: [],
      },
    }
    const safeSerialized = serializeCanvasDocument({
      mode: "editor",
      activeBoard: safeBoard,
    })
    assert.deepEqual(Array.from(safeSerialized.mediaUrls.keys()).sort(), [
      "data:image/webp;base64,UklGRg==",
      "http://[::1]:8080/nx.png",
      "https://user@cdn.example.com:8443/px.png?v=1#f",
    ])
    const safeDoc = CanvasDocumentSnapshot.getRootAsCanvasDocumentSnapshot(
      new ByteBuffer(safeSerialized.snapshot),
    )
    const safeActive = safeDoc.activeBoard()!
    assert.equal(safeActive.settings()?.backgroundMediaKey(), "data:image/webp;base64,UklGRg==")
    const safeSky = safeActive.twinScene()!.sky()!
    assert.equal(safeSky.hdriUrl(), "builtin://terrain-grass")
    assert.equal(safeSky.ibl()?.url(), "sky")
    assert.equal(safeSky.clouds()?.densityMapUrl(), "resources/sky/cloud.png")
    assert.equal(safeSky.skyTexturesClusterLength(), 2)
    assert.equal(safeSky.skyTexturesCluster(0), "https://user@cdn.example.com:8443/px.png?v=1#f")
    assert.equal(safeSky.skyTexturesCluster(1), "http://[::1]:8080/nx.png")

    const jsBgSerialized = serializeCanvasDocument({
      mode: "editor",
      activeBoard: {
        id: "board-iter10-js-bg",
        name: "JS BG",
        settings: {
          ...DEFAULT_BOARD_SETTINGS,
          backgroundEnabled: true,
          backgroundMediaUrl: "javascript:alert(1)",
        },
        scene: { view: "board" as const, cuboids: [] },
      },
    })
    assert.equal(jsBgSerialized.mediaUrls.size, 0)
    const jsBgDoc = CanvasDocumentSnapshot.getRootAsCanvasDocumentSnapshot(
      new ByteBuffer(jsBgSerialized.snapshot),
    )
    assert.equal(jsBgDoc.activeBoard()?.settings()?.backgroundMediaKey() ?? null, null)
  })

  it("Iter 10: publish/site/main.js aligns isSafeAssetUrl & isSafeRedirectUrl on authority userinfo/port/%2f, /%2f root-relative, and raster data:image/ MIME allowlist", () => {
    const mainJs = fs.readFileSync(path.resolve(editorRoot, "../publish/site/main.js"), "utf8")
    const helperMatch = mainJs.match(
      /function nonEmpty\(value\)\s*\{[\s\S]*?\n\}\s*\nfunction isSafeAssetUrl\(raw\)\s*\{[\s\S]*?\n\}\s*\nfunction isSafeRedirectUrl\(raw\)\s*\{[\s\S]*?\n\}/,
    )
    assert.ok(helperMatch, "expected nonEmpty + isSafeAssetUrl + isSafeRedirectUrl in publish/site/main.js")
    const context: Record<string, unknown> = {}
    vm.runInNewContext(
      `${helperMatch[0]}\nthis.isSafeAssetUrl = isSafeAssetUrl;\nthis.isSafeRedirectUrl = isSafeRedirectUrl;`,
      context,
    )
    const isSafeAssetUrl = context.isSafeAssetUrl as (raw: unknown) => boolean
    const isSafeRedirectUrl = context.isSafeRedirectUrl as (raw: unknown) => boolean

    for (const bad of [
      "https://%2e%2e:8080/a.png",
      "https://user@%2e%2e/a.png",
      "https://%2f/a.png",
      "/%2f/evil.com",
      "/%2F/evil.com",
      "https://example.com:abc/a.png",
      "https://@example.com/a.png",
      "https://user@/a.png",
      "https://a:b:c/a.png",
      "https://[::1]bad/a.png",
      "https://[%2e%2e]/a.png",
      "/api/a%2f..%2fb.png",
    ]) {
      assert.equal(isSafeAssetUrl(bad), false, `expected isSafeAssetUrl(${bad}) === false`)
      assert.equal(isSafeRedirectUrl(bad), false, `expected isSafeRedirectUrl(${bad}) === false`)
    }

    assert.equal(isSafeAssetUrl("data:image/x-icon;base64,AA=="), false)
    assert.equal(isSafeAssetUrl("data:image/png,hello"), false)
    assert.equal(isSafeAssetUrl(`data:image/png;base64,${"A".repeat(4 * 1024 * 1024 + 16)}`), false)

    for (const goodRaster of [
      "data:image/png;base64,AA==",
      "data:image/jpeg;base64,AA==",
      "data:image/jpg;base64,AA==",
      "data:image/webp;base64,UklGRg==",
      "data:image/gif;base64,R0lGODlh",
      "data:image/avif;base64,AAAA",
      "data:image/bmp;base64,Qk0=",
      `data:image/png;base64,${"A".repeat(4096)}`,
    ]) {
      assert.equal(isSafeAssetUrl(goodRaster), true, `expected raster data URI allowed`)
      assert.equal(isSafeRedirectUrl(goodRaster), false)
    }

    for (const goodHttpOrPath of [
      "https://user@cdn.example.com:8443/a.png?v=1#frag",
      "http://[::1]:8080/a.png",
      "http://[::1]/a.png",
      "/api/project-assets/logo/image/png",
    ]) {
      assert.equal(isSafeAssetUrl(goodHttpOrPath), true, `expected isSafeAssetUrl(${goodHttpOrPath}) === true`)
      assert.equal(isSafeRedirectUrl(goodHttpOrPath), true, `expected isSafeRedirectUrl(${goodHttpOrPath}) === true`)
    }
  })

  it("Iter 11: enforces strict ;base64, RFC 4648 padded base64 across urlSafety.ts and publish/site/main.js", () => {
    const mainJs = fs.readFileSync(path.resolve(editorRoot, "../publish/site/main.js"), "utf8")
    const helperMatch = mainJs.match(
      /function nonEmpty\(value\)\s*\{[\s\S]*?\n\}\s*\nfunction isSafeAssetUrl\(raw\)\s*\{[\s\S]*?\n\}\s*\nfunction isSafeRedirectUrl\(raw\)\s*\{[\s\S]*?\n\}/,
    )
    assert.ok(helperMatch)
    const context: Record<string, unknown> = {}
    vm.runInNewContext(`${helperMatch[0]}\nthis.isSafeAssetUrl = isSafeAssetUrl;`, context)
    const isSafeAssetUrl = context.isSafeAssetUrl as (raw: unknown) => boolean

    const badRasterUris = [
      "data:image/png;charset=utf-8,<script>alert(1)</script>",
      "data:image/png;charset=utf-8;base64,AAAA",
      "data:image/png;base64,",
      "data:image/png;base64,AAA",
      "data:image/png;base64,iVBORw0KGgo=/",
      "data:image/png;base64,AA=A",
      "data:image/png;base64,A===",
      "data:image/png;base64,AA==\u00a0",
      "data:image/png;base64,AA==\r\n",
      "data:image/png;base64,AA!=",
    ]
    for (const bad of badRasterUris) {
      assert.equal(isSafeDataImageUri(bad), false, `expected isSafeDataImageUri(${bad}) === false`)
      assert.equal(isSafeWireUrl(bad), false, `expected isSafeWireUrl(${bad}) === false`)
      assert.equal(isSafeMediaStreamUrl(bad), false, `expected isSafeMediaStreamUrl(${bad}) === false`)
      assert.equal(isSafeAssetUrl(bad), false, `expected publish isSafeAssetUrl(${bad}) === false`)
    }

    const goodRasterUris = [
      "data:image/png;base64,AA==",
      "data:image/png;base64,AAA=",
      "data:image/png;base64,AAA/",
      "data:image/webp;base64,UklGRg==",
      "DATA:IMAGE/JPEG;BASE64,AAAA",
    ]
    for (const good of goodRasterUris) {
      assert.equal(isSafeDataImageUri(good), true, `expected isSafeDataImageUri(${good}) === true`)
      assert.equal(isSafeWireUrl(good), true, `expected isSafeWireUrl(${good}) === true`)
      assert.equal(isSafeAssetUrl(good), true, `expected publish isSafeAssetUrl(${good}) === true`)
    }
  })

  it("Iter 11: sanitizes nbsp_trail, coverDataUrl, panelBackgroundImage, cameras, materials, nodes, extraProps, and non-image media_blobs in DTCD", () => {
    const nbspUrl = "https://example.com/asset.png\u00a0"
    const xssDataUri = "data:image/png;charset=utf-8,<script>alert(1)</script>"
    const unpaddedDataUri = "data:image/png;base64,AAA"
    const jsUrl = "javascript:alert(1)"

    const twinDoc: TwinSceneDocument = {
      schemaVersion: 2,
      sceneSettings: {
        ...createDefaultTwinSceneSettings(),
        quality: {
          ...createDefaultTwinSceneSettings().quality,
          warmupFile: nbspUrl,
        },
        postProcess: {
          ...createDefaultTwinSceneSettings().postProcess,
          colorGrading: {
            enabled: true,
            lutUrl: jsUrl,
            intensity: 1,
          },
        },
        compass: {
          ...createDefaultTwinSceneSettings().compass,
          backgroundImage: xssDataUri,
          needleImage: unpaddedDataUri,
        },
      },
      cameras: [
        {
          id: "cam-good-avatar",
          name: "GoodAvatarCam",
          kind: "thirdPerson",
          presetAvatar: "救护车(第3人称)",
          pose: { position: [10, 5, 10], target: [0, 0, 0] },
          light3dPrerenderUrl: xssDataUri,
          fast3dSnapshots: [
            {
              name: "snap-1",
              images: [nbspUrl, jsUrl, "https://cdn.example.com/ok-snap.png"],
            },
          ],
        },
        {
          id: "cam-bad-avatar",
          name: "BadAvatarCam",
          kind: "thirdPerson",
          presetAvatar: jsUrl,
          pose: { position: [10, 5, 10], target: [0, 0, 0] },
        },
      ],
      materials: [
        {
          id: "mat-pbr",
          name: "PBR",
          kind: "pbr",
          pbr: {
            albedoTextureUrl: nbspUrl,
            roughnessMetallicTextureUrl: jsUrl,
            normalTextureUrl: xssDataUri,
            emissiveTextureUrl: unpaddedDataUri,
            lightmapTextureUrl: "vbscript:msgbox(1)",
            alphaTextureUrl: "file:///etc/passwd",
            aoTextureUrl: "https://cdn.example.com/ao.png",
          },
          water: {
            flowMapUrl: nbspUrl,
          },
        },
      ],
      nodes: [
        { id: "n-gltf", name: "gltf", kind: "gltfModel", props: { modelUrl: nbspUrl, customUrl: xssDataUri, label: "12:00" } },
        { id: "n-inst", name: "inst", kind: "instancedMesh", props: { sourceModelUrl: jsUrl } },
        { id: "n-img-b7", name: "img", kind: "gisImagery", props: { urlTemplate: "https://sub.staging.gis.test/tiles/{z}/{x}/{y}.png" } },
        { id: "n-img-bad", name: "imgBad", kind: "gisImagery", props: { urlTemplate: nbspUrl } },
        { id: "n-ter-ok", name: "terOk", kind: "gisTerrain", props: { provider: "cesiumTerrain", url: "https://terrain.example.com/" } },
        { id: "n-ter-bad", name: "terBad", kind: "gisTerrain", props: { provider: "cesiumTerrain", url: nbspUrl } },
        { id: "n-tiles", name: "tiles", kind: "tiles3d", props: { tilesetUrl: xssDataUri } },
        { id: "n-vec", name: "vec", kind: "gisVector", props: { url: unpaddedDataUri } },
        { id: "n-ter2", name: "ter2", kind: "terrain", props: { heightmapUrl: nbspUrl } },
        { id: "n-veg", name: "veg", kind: "vegetationBrush", props: { instances: [{ position: [0, 0, 0], modelUrl: jsUrl }] } },
        { id: "n-mrk", name: "mrk", kind: "marker", props: { states: [{ stateId: "default", bodyUrl: xssDataUri }] } },
        { id: "n-fly", name: "fly", kind: "flyline", props: { baseTextureUrl: nbspUrl, emissiveTextureUrl: jsUrl } },
        { id: "n-fnc", name: "fnc", kind: "fence", props: { baseTextureUrl: xssDataUri, emissiveTextureUrl: unpaddedDataUri } },
        {
          id: "n-pip",
          name: "pip",
          kind: "pipeline",
          props: {
            baseTextureUrl: nbspUrl,
            alphaTextureUrl: jsUrl,
            emissiveTextureUrl: xssDataUri,
            roughMetalTextureUrl: "https://cdn.example.com/rm.png",
          },
        },
        { id: "n-str", name: "str", kind: "streamer", props: { textureUrl: nbspUrl } },
        { id: "n-pol", name: "pol", kind: "polygon", props: { textureUrl: jsUrl } },
        { id: "n-vid", name: "vid", kind: "videoFusion", props: { videoUrl: nbspUrl, alphaMapUrl: xssDataUri } },
        { id: "n-pth", name: "pth", kind: "pathAnimation", props: { targetNodeId: "n-gltf", passedTextureUrl: nbspUrl, unpassedTextureUrl: jsUrl } },
        { id: "n-prt", name: "prt", kind: "particleSystem", props: { textureUrl: xssDataUri } },
        {
          id: "n-pan",
          name: "pan",
          kind: "panorama",
          props: {
            textureUrl: nbspUrl,
            videoUrl: jsUrl,
            cubePx: xssDataUri,
            cubePy: unpaddedDataUri,
            cubePz: "https://cdn.example.com/pz.png",
          },
        },
      ],
    }

    const coverBadLayer: EditableLayer = {
      id: "layer-cover-bad",
      name: "CoverBad",
      category: "3d",
      presetId: "3d-equipment",
      center: [0, 0, 0],
      size: [2, 2, 2],
      color: [1, 1, 1],
      panelBackgroundImage: nbspUrl,
      widgetConfig: {
        content: jsUrl,
        coverDataUrl: nbspUrl,
      },
    }

    const coverGoodLayer: EditableLayer = {
      id: "layer-cover-good",
      name: "CoverGood",
      category: "3d",
      presetId: "3d-equipment",
      center: [1, 0, 0],
      size: [2, 2, 2],
      color: [1, 1, 1],
      panelBackgroundImage: "https://cdn.example.com/panel.png",
      widgetConfig: {
        content: "/kits/assets/pump.glb",
        coverDataUrl: "data:image/png;base64,AA==",
      },
    }

    const monitorLayer: EditableLayer = {
      id: "layer-monitor",
      name: "Monitor",
      category: "media",
      presetId: "media-monitor",
      center: [2, 0, 0],
      size: [4, 2, 1],
      color: [1, 1, 1],
      media: {
        kind: "monitor",
        srcs: [
          "rtsp://cam.example.com/live/1",
          "rtmp://live.example.com/app/stream",
          "rtsp://",
          jsUrl,
          nbspUrl,
          xssDataUri,
          "../secret.mp4",
        ],
        selectedSrc: nbspUrl,
        prevArrowSrc: jsUrl,
        nextArrowSrc: "https://cdn.example.com/next.png",
        backgroundSrc: nbspUrl,
      },
    }

    setBlockedTestImageryDomainsOverride(["gis.test"])
    let serialized: ReturnType<typeof serializeCanvasDocument>
    try {
      serialized = serializeCanvasDocument({
        mode: "editor",
        activeBoard: {
          id: "board-iter11",
          name: "Iter 11",
          scene: {
            view: "scene",
            ...twinDoc,
            cuboids: [coverBadLayer, coverGoodLayer, monitorLayer],
          },
        },
      })
    } finally {
      setBlockedTestImageryDomainsOverride(null)
    }

    for (const url of serialized.mediaUrls.values()) {
      assert.equal(url.includes("\u00a0"), false, `leaked nbsp into mediaUrls: ${url}`)
      assert.equal(url.startsWith("javascript:"), false)
      assert.equal(url.includes("sub.staging.gis.test"), false)
    }
    assert.equal(serialized.mediaUrls.get("data:image/png;base64,AA=="), "data:image/png;base64,AA==")
    assert.equal(serialized.mediaUrls.get("https://cdn.example.com/panel.png"), "https://cdn.example.com/panel.png")

    const doc = CanvasDocumentSnapshot.getRootAsCanvasDocumentSnapshot(new ByteBuffer(serialized.snapshot))
    const active = doc.activeBoard()!
    const unpackedTwin = active.twinScene()!.unpack()

    assert.equal(unpackedTwin.sceneSettings?.quality?.warmupFile ?? null, null)
    assert.equal(unpackedTwin.sceneSettings?.postProcess?.colorGrading?.lutUrl ?? null, null)
    assert.equal(unpackedTwin.sceneSettings?.compass?.backgroundImage ?? null, null)
    assert.equal(unpackedTwin.sceneSettings?.compass?.needleImage ?? null, null)

    assert.equal(unpackedTwin.cameras[0]?.presetAvatar, "救护车(第3人称)")
    assert.equal(unpackedTwin.cameras[0]?.light3dPrerenderUrl ?? null, null)
    assert.deepEqual(unpackedTwin.cameras[0]?.fast3dSnapshots[0]?.images, ["https://cdn.example.com/ok-snap.png"])
    assert.equal(unpackedTwin.cameras[1]?.presetAvatar ?? null, null)

    const pbr = unpackedTwin.materials[0]?.pbr
    assert.equal(pbr?.albedoTextureUrl ?? null, null)
    assert.equal(pbr?.roughnessMetallicTextureUrl ?? null, null)
    assert.equal(pbr?.normalTextureUrl ?? null, null)
    assert.equal(pbr?.emissiveTextureUrl ?? null, null)
    assert.equal(pbr?.lightmapTextureUrl ?? null, null)
    assert.equal(pbr?.alphaTextureUrl ?? null, null)
    assert.equal(pbr?.aoTextureUrl ?? null, "https://cdn.example.com/ao.png")
    assert.equal(unpackedTwin.materials[0]?.water?.flowMapUrl ?? null, null)

    const nodeById = new Map(unpackedTwin.nodes.map((n) => [n.id, n]))
    assert.equal((nodeById.get("n-gltf")?.payload as { modelUrl?: string })?.modelUrl, "")
    assert.equal(nodeById.get("n-gltf")?.extraProps.some((e) => e.key === "customUrl"), false)
    assert.equal((nodeById.get("n-inst")?.payload as { sourceModelUrl?: string })?.sourceModelUrl, "")
    assert.equal(
      (nodeById.get("n-img-b7")?.payload as { urlTemplate?: string | null })?.urlTemplate,
      "https://sub.staging.gis.test/tiles/{z}/{x}/{y}.png",
    )
    assert.equal((nodeById.get("n-img-bad")?.payload as { urlTemplate?: string | null })?.urlTemplate ?? null, null)
    assert.equal((nodeById.get("n-ter-ok")?.payload as { url?: string | null })?.url, "https://terrain.example.com/")
    assert.equal((nodeById.get("n-ter-bad")?.payload as { url?: string | null })?.url ?? null, null)
    assert.equal((nodeById.get("n-tiles")?.payload as { tilesetUrl?: string })?.tilesetUrl, "")
    assert.equal((nodeById.get("n-vec")?.payload as { url?: string })?.url, "")
    assert.equal((nodeById.get("n-ter2")?.payload as { heightmapUrl?: string | null })?.heightmapUrl ?? null, null)
    assert.equal((nodeById.get("n-veg")?.payload as { instances?: { modelUrl: string }[] })?.instances?.[0]?.modelUrl, "")
    assert.equal((nodeById.get("n-mrk")?.payload as { states?: { bodyUrl?: string | null }[] })?.states?.[0]?.bodyUrl ?? null, null)
    assert.equal((nodeById.get("n-fly")?.payload as { baseTextureUrl?: string | null })?.baseTextureUrl ?? null, null)
    assert.equal((nodeById.get("n-fly")?.payload as { emissiveTextureUrl?: string | null })?.emissiveTextureUrl ?? null, null)
    assert.equal((nodeById.get("n-fnc")?.payload as { baseTextureUrl?: string | null })?.baseTextureUrl ?? null, null)
    assert.equal((nodeById.get("n-pip")?.payload as { roughMetalTextureUrl?: string | null })?.roughMetalTextureUrl, "https://cdn.example.com/rm.png")
    assert.equal((nodeById.get("n-pip")?.payload as { baseTextureUrl?: string | null })?.baseTextureUrl ?? null, null)
    assert.equal((nodeById.get("n-str")?.payload as { textureUrl?: string | null })?.textureUrl ?? null, null)
    assert.equal((nodeById.get("n-pol")?.payload as { textureUrl?: string | null })?.textureUrl ?? null, null)
    assert.equal((nodeById.get("n-vid")?.payload as { videoUrl?: string })?.videoUrl, "")
    assert.equal((nodeById.get("n-vid")?.payload as { alphaMapUrl?: string | null })?.alphaMapUrl ?? null, null)
    assert.equal((nodeById.get("n-pth")?.payload as { passedTextureUrl?: string | null })?.passedTextureUrl ?? null, null)
    assert.equal((nodeById.get("n-prt")?.payload as { textureUrl?: string | null })?.textureUrl ?? null, null)
    assert.equal((nodeById.get("n-pan")?.payload as { textureUrl?: string | null })?.textureUrl ?? null, null)
    assert.equal((nodeById.get("n-pan")?.payload as { videoUrl?: string | null })?.videoUrl ?? null, null)
    assert.equal((nodeById.get("n-pan")?.payload as { cubePx?: string | null })?.cubePx ?? null, null)
    assert.equal((nodeById.get("n-pan")?.payload as { cubePy?: string | null })?.cubePy ?? null, null)
    assert.equal((nodeById.get("n-pan")?.payload as { cubePz?: string | null })?.cubePz, "https://cdn.example.com/pz.png")

    const layer0 = active.layers(0)!
    assert.equal(layer0.style()?.panelBackgroundMediaKey() ?? null, null)
    assert.equal(layer0.widgetConfig()?.coverMediaKey() ?? null, null)
    assert.equal(layer0.widgetConfig()?.content() ?? null, null)

    const layer1 = active.layers(1)!
    assert.equal(layer1.style()?.panelBackgroundMediaKey(), "https://cdn.example.com/panel.png")
    assert.equal(layer1.widgetConfig()?.coverMediaKey(), "data:image/png;base64,AA==")
    assert.equal(layer1.widgetConfig()?.content(), "/kits/assets/pump.glb")

    const monitorSnapBytes = active.layers(2)!.mediaSnapshotArray()!
    const monitorSnap = MediaSnapshot.getRootAsMediaSnapshot(new ByteBuffer(monitorSnapBytes)).unpack()
    assert.deepEqual(monitorSnap.srcUrls, [
      "rtsp://cam.example.com/live/1",
      "rtmp://live.example.com/app/stream",
      "rtsp://",
    ])
    assert.equal(monitorSnap.selectedUrl, "")
    assert.equal(monitorSnap.prevArrowUrl, "")
    assert.equal(monitorSnap.nextArrowUrl, "https://cdn.example.com/next.png")
    assert.equal(monitorSnap.backgroundUrl, "")
  })

  it("Iter 11: sanitizes DTKT and kitPiecesToTwinSceneDocument while preserving builtin://, rtsp://, rtmp://, and UID elementPath arrays", () => {
    const encoded = encodeKitSnapshot({
      id: "kit-sec",
      name: "KitSec",
      center: [0, 0, 0],
      size: [800, 600, 1],
      color: [1, 1, 1],
      kit: {
        templateId: "city-builder",
        widgetType: "widget.3d.city-builder",
        bgImage: "https://example.com/bg.png\u00a0",
        source: {
          type: "widget.3d.city-builder",
          options: {
            "sky-texture": "builtin://sky-clear",
            badTex: "javascript:alert(1)",
          },
          pieces: [
            {
              uid: "cam-1",
              type: "third-person-camera",
              options: {
                "preset-avatar": "救护车(第3人称)",
                "light3d-prerender-url": "data:image/png;charset=utf-8,<script>alert(1)</script>",
              },
              pieces: [],
            },
            {
              uid: "mon-1",
              type: "video-fusion",
              options: {
                videoUrl: "rtsp://cam.example.com/live/2",
                rtmpStream: "rtmp://live.example.com/app/main",
                badScheme: "vbscript:msgbox(1)",
                model: {
                  __opt_type: "file",
                  relativePath: "./kits/assets/factory.glb",
                  elementPath: "javascript:alert(1)",
                  relativeDir: "../etc",
                },
                "panel-uid": {
                  __opt_type: "element",
                  elementPath: ["board-1", "popup-bldg"],
                },
              },
              statesOptions: {
                alert: {
                  url: "https://example.com/bad.png\u00a0",
                  validTex: "data:image/png;base64,AAA=",
                },
              },
              pieces: [],
            },
          ],
        },
      },
    } as unknown as EditableLayer)

    assert.ok(encoded)
    assert.equal(encoded.binaryAssetUrls.has("/kits/assets/factory.glb"), true)
    for (const u of [...encoded.mediaUrls.values(), ...encoded.binaryAssetUrls.values()]) {
      assert.equal(u.includes("\u00a0"), false)
      assert.equal(u.startsWith("javascript:"), false)
      assert.equal(u.startsWith("vbscript:"), false)
    }

    const kitSnap = KitSnapshot.getRootAsKitSnapshot(new ByteBuffer(encoded.snapshot)).unpack()
    assert.equal(kitSnap.fill?.bgImageKey, "")
    const decodedS3d = decodeKitScene3dPayload(kitSnap.scene3d)
    assert.ok(decodedS3d)
    assert.equal(decodedS3d.options["sky-texture"], "builtin://sky-clear")
    assert.equal(decodedS3d.options.badTex, "")

    const monPiece = decodedS3d.pieces[1]!
    assert.equal(monPiece.options?.videoUrl, "rtsp://cam.example.com/live/2")
    assert.equal(monPiece.options?.rtmpStream, "rtmp://live.example.com/app/main")
    assert.equal(monPiece.options?.badScheme, "")
    const modelFile = monPiece.options?.model as Record<string, unknown>
    assert.equal(modelFile.relativePath, "/kits/assets/factory.glb")
    assert.equal(modelFile.elementPath, undefined)
    assert.equal(modelFile.relativeDir, undefined)
    const panelUid = monPiece.options?.["panel-uid"] as Record<string, unknown>
    assert.deepEqual(panelUid.elementPath, ["board-1", "popup-bldg"])
    const alertState = (
      monPiece.statesOptions as Record<string, Record<string, unknown> | undefined> | undefined
    )?.alert
    assert.equal(alertState?.url, "")
    assert.equal(alertState?.validTex, "data:image/png;base64,AAA=")

    const bridged = kitPiecesToTwinSceneDocument({
      options: decodedS3d.options,
      pieces: decodedS3d.pieces,
    })
    assert.equal(bridged.cameras?.[0]?.presetAvatar, "救护车(第3人称)")
    assert.equal(bridged.cameras?.[0]?.light3dPrerenderUrl, undefined)
  })
})
