import assert from "node:assert/strict"
import fs from "node:fs"
import path from "node:path"
import { describe, it } from "node:test"
import { fileURLToPath } from "node:url"
import { ByteBuffer } from "flatbuffers"

import { ChartSnapshot } from "@/charts/protocol/chart"
import { collectKitTextureUrls } from "@/kits/runtime"
import { encodeKitSnapshot } from "@/kits/wire"
import type { ReferenceKitWidget } from "@/kits/types"
import { isTrailingSlashDirectoryUrl, isVideoTextureUrl } from "@/lib/canvasImages"
import { DEFAULT_BOARD_SETTINGS, type EditableLayer } from "@/lib/editorTypes"
import { CanvasDocumentSnapshot } from "@/lib/generated/canvas-document/canvas_document"
import { kitPiecesToTwinSceneDocument } from "@/lib/kitScene3dBridge"
import { MediaSnapshot } from "@/media/protocol/media"
import { compilePublishedProjectBytes, decodePublishedProject } from "@/lib/publishedProject"
import {
  collectDocumentBinaryAssetUrls,
  inferBinaryAssetMime,
  serializeCanvasDocument,
  TwinCanvasHost,
  type CanvasWire,
  type TwinDocumentInput,
} from "@/lib/twinRenderer"
import { createDefaultTwinCamera, createDefaultTwinSceneSettings } from "@/lib/twinSceneTypes"

const HERE = path.dirname(fileURLToPath(import.meta.url))
const REPO_ROOT = path.resolve(HERE, "../../../..")
const KITS_ROOT = path.join(REPO_ROOT, "backend\u200c", "kits")

describe("M3.0 Host Foundation: kitScene3dBridge F10-F14, collectors, wire, and obj3 normalization", () => {
  it("bridges F10-F14 pieces: model container, target-uid, ground plane+clip, opacity, popups, pbr/water, tree-manager, managers", () => {
    const doc = kitPiecesToTwinSceneDocument({
      options: {},
      pieces: [
        {
          uid: "mat-pbr-full",
          type: "pbr-material",
          name: "FullPBR",
          options: {
            ior: 1.45,
            unlit: false,
            disableLighting: false,
            backFaceCulling: false,
            "separate-culling-pass": true,
            "receive-video-fusion": true,
            "plugin-snow-cover": true,
            "plugin-ponding": true,
            "receive-ao-area": true,
            "albedo-color": "#abcdef",
            "albedo-texture": "./kits/assets/albedo.ktx2",
            "albedo-texture-uvScale": [2, 3],
            "albedo-texture-uvOffset": [0.1, 0.2],
            "albedo-texture-uvSet": 1,
            "albedo-strength": 1.25,
            "albedo-texture-has-alpha": true,
            roughness: 0.35,
            metallic: 0.85,
            "metallic-texture": "./kits/assets/rm.ktx2",
            "metallic-texture-uvSet": 1,
            "bump-texture": "./kits/assets/nrm.png",
            "bump-texture-uvSet": 1,
            "bump-texture-level": 0.9,
            "bump-texture-space": "object",
            "emissive-color": "#00ffaa",
            "emissive-at-night": true,
            "emissive-intensity": 3.0,
            "emissive-texture": "./kits/assets/em.mp4",
            "lightmap-texture": "./kits/assets/lm.png",
            "lightmap-at-night": true,
            "material-alpha": 0.75,
            "opacity-texture-transparency-mode": "2",
            "opacity-texture-alpha-mode": "10",
            "opacity-texture": "./kits/assets/op.ktx2",
            "ssr-enabled": true,
            "reflectance-color": "#ffffff",
            "f0-factor": 0.08,
            "ao-texture": "./kits/assets/ao.png",
            "tint-color": "#ffddee",
            "zOffset-factor": -1.5,
            "depth-write": "disable-depth-write",
          },
          pieces: [],
        },
        {
          uid: "mat-water-full",
          type: "water-material",
          name: "WaterFull",
          options: {
            wireframe: true,
            "foam-width": 1.2,
            "bump-texture-animation-speed": 0.4,
            "bump-texture-rotation": 45,
            "use-flowmap": true,
            flowmap: "./kits/assets/flow.png",
            "flowmap-uvScale": [4, 4],
            "flowmap-uvOffset": [0.2, 0.3],
            "bump-texture-mix-level": 0.65,
            "glow-auto-adapt": false,
            "depth-effect-factor": 0.25,
            "albedo-color-for-water": {
              colors: [{ color: "#11aaff" }, { color: "#003366" }],
            },
            "material-alpha-for-water": 0.9,
            "albedo-texture": "./kits/assets/water_albedo.webp",
            "ssr-enabled": true,
          },
          pieces: [],
        },
        {
          uid: "modelLayer",
          type: "model",
          name: "模型组",
          options: {},
          pieces: [
            {
              uid: "gltf-1",
              type: "gltf",
              name: "MainBuilding",
              options: {
                model: { __opt_type: "file", relativePath: "./kits/assets/building.obj3" },
                panel: true,
                "panel-uid": { elementPath: ["board-1", "popup-bldg"], __opt_type: "element" },
                "panel-way": "3D",
                "panel-size-3D": [320, 180],
                "panel-offset-3D": [0, 12, 0],
                "panel-face-mode": "all",
                "panel-show-mode": "hover-show",
              },
              pieces: [
                {
                  uid: "matref-1",
                  type: "material-ref",
                  name: "MatRef",
                  options: { "target-uid": "mat-pbr-full" },
                  pieces: [],
                },
                {
                  uid: "anim-clip-1",
                  type: "animation",
                  name: "Take01",
                  options: {
                    "play-animation": true,
                    "animation-loop": true,
                    "animation-speed": 1.5,
                  },
                  pieces: [],
                },
              ],
            },
          ],
        },
        {
          uid: "ground-plane",
          type: "ground",
          name: "地面",
          options: {
            "ground-size": [2400, 1600],
            opacity: 80,
            clip: true,
            "affect-targets": [{ elementPath: ["gltf-1"] }],
          },
          pieces: [],
        },
        {
          uid: "mesh-opacity",
          type: "mesh",
          name: "BoxMesh",
          options: { opacity: 50 },
          pieces: [],
        },
        {
          uid: "layer-anim-1",
          type: "layer-animation",
          name: "FloorAnim",
          options: {},
          pieces: [],
        },
        {
          uid: "tree-1",
          type: "tree-manager",
          name: "Trees",
          options: {
            "thinInstance-matrices-json": {
              "1706-843": {
                __opt_type: "file",
                relativePath: "./kits/assets/tree_matrices.json",
              },
            },
            "template-soul": {
              type: "gltf",
              uid: "soul-should-not-spawn",
              name: "柳树",
              options: {
                model: { __opt_type: "file", relativePath: "./kits/assets/willow.glb" },
              },
              pieces: [
                {
                  type: "material-group",
                  pieces: [
                    {
                      uid: "soul-leaf-mat",
                      type: "pbr-material",
                      name: "Leaf",
                      options: {
                        "opacity-texture": {
                          __opt_type: "file",
                          relativePath: "./kits/assets/leaf.ktx2",
                        },
                      },
                    },
                  ],
                },
              ],
            },
          },
          pieces: [],
        },
        {
          uid: "mm-1",
          type: "marker-manager-v2",
          name: "Markers",
          options: {
            markPanel: true,
            "mark-panel-uid": { elementPath: ["popup-marker"] },
            "mark-panel-way": "2D_static",
            "mark-panel-offset": [[1, 20, 2]],
            "mark-style-cluster": {
              indexes: ["idx-default"],
              "idx-default": {
                "mark-gltf-template": {
                  __opt_type: "file",
                  relativePath: "./kits/assets/pin.glb",
                },
              },
            },
          },
          pieces: [
            {
              uid: "dm-1",
              type: "data-marker-v2",
              name: "ZoneA",
              options: {
                key: "zone-a",
                position: [10, 2, 3],
                "mark-text": "Zone A",
              },
              pieces: [],
            },
          ],
        },
        {
          uid: "fly-mgr",
          type: "flyline-manager",
          name: "Flylines",
          options: {
            "straight-flyline": true,
            "flyline-size": 3,
            "emissive-texture": "./kits/assets/fly.webp",
          },
          pieces: [
            {
              uid: "fly-1",
              type: "flyline",
              name: "F1",
              options: {
                "start-position": [0, 1, 0],
                "end-position": [10, 5, 10],
              },
              pieces: [],
            },
          ],
        },
        {
          uid: "fence-mgr",
          type: "fence-manager",
          name: "Fences",
          options: {
            "fence-height": 18,
            "fence-y": 2,
            "emissive-texture": "./kits/assets/fence.webp",
            fenceTube: true,
            "tube-size": 0.4,
          },
          pieces: [
            {
              uid: "fence-1",
              type: "fence",
              name: "FenceA",
              options: {
                points: [
                  [0, 0, 0],
                  [10, 0, 0],
                ],
              },
              pieces: [],
            },
          ],
        },
        {
          uid: "hm-1",
          type: "heatmap",
          name: "Heat",
          options: {
            "render-mode": "bar",
            "heatmap-circle-size": 120,
            "heatmap-circle-color": {
              colors: [{ color: "#00ff00" }, { color: "#ff0000" }],
            },
          },
          pieces: [],
        },
        {
          uid: "ps-1",
          type: "particle-system",
          name: "Particles",
          options: {
            "use-gpu": true,
            capacity: 2500,
            "particle-texture": "./kits/assets/spark.webp",
            "blend-mode": "1",
            "emitter-type": "Cylinder",
            "emit-rate": 120,
          },
          pieces: [],
        },
        {
          uid: "spot-1",
          type: "volumetric-spot-light",
          name: "Spot",
          options: {
            enable: true,
            "show-at-night": true,
            intensity: 8,
            tyndallIntensity: 1.5,
            diffuseColor: "#ffddaa",
            range: 45,
            "origin-radius": 0.8,
            "target-radius": 12,
            rotation: [0, 0, 0],
          },
          pieces: [],
        },
      ],
    })

    const pbr = doc.materials?.find((m) => m.id === "mat-pbr-full")?.pbr
    assert.ok(pbr)
    assert.equal(pbr.ior, 1.45)
    assert.equal(pbr.twoSidedLighting, true)
    assert.equal(pbr.receiveVideoFusion, true)
    assert.equal(pbr.receiveSnow, true)
    assert.equal(pbr.receiveWater, true)
    assert.equal(pbr.receiveAoRegion, true)
    assert.equal(pbr.albedoTextureUrl, "/kits/assets/albedo.ktx2")
    assert.deepEqual(pbr.albedoUvScale, [2, 3])
    assert.equal(pbr.normalSpace, "object")
    assert.equal(pbr.alpha, 0.75)
    assert.equal(pbr.transparencyMode, "alphaBlend")
    assert.equal(pbr.alphaMode, "screenMode")
    assert.equal(pbr.alphaTextureUrl, "/kits/assets/op.ktx2")
    assert.equal(pbr.f0Coeff, 0.08)
    assert.equal(pbr.depthWrite, false)

    const waterMat = doc.materials?.find((m) => m.id === "mat-water-full")
    assert.equal(waterMat?.water?.wireframe, true)
    assert.equal(waterMat?.water?.animSpeed, 0.4)
    assert.equal(waterMat?.water?.flowMapUrl, "/kits/assets/flow.png")
    assert.equal(waterMat?.water?.refractionColor, "#11aaff")
    assert.equal(waterMat?.water?.scatterColor, "#003366")
    assert.equal(waterMat?.pbr?.albedoTextureUrl, "/kits/assets/water_albedo.webp")
    assert.equal(waterMat?.pbr?.ssrEnabled, true)

    const modelGroup = doc.nodes?.find((n) => n.id === "modelLayer")
    assert.equal(modelGroup?.kind, "transformGroup")

    const gltf = doc.nodes?.find((n) => n.id === "gltf-1")
    assert.equal(gltf?.kind, "gltfModel")
    assert.equal(gltf?.materialId, "mat-pbr-full")
    assert.equal(gltf?.props?.modelUrl, "/kits/assets/building.obj3")
    assert.deepEqual(gltf?.props?.animationClips, ["Take01"])
    assert.equal(gltf?.props?.activeClip, "Take01")
    assert.equal(gltf?.popup?.panelUid, "popup-bldg")
    assert.equal(gltf?.popup?.mode, "3dFollow")
    assert.equal(gltf?.popup?.showMode, "hover")

    const animClip = doc.nodes?.find((n) => n.id === "anim-clip-1")
    assert.equal(animClip?.kind, "transformGroup")
    assert.equal(animClip?.props?.clipName, "Take01")

    const layerAnim = doc.nodes?.find((n) => n.id === "layer-anim-1")
    assert.equal(layerAnim?.kind, "layerAnimation")

    const ground = doc.nodes?.find((n) => n.id === "ground-plane")
    assert.equal(ground?.kind, "primitive")
    assert.equal(ground?.castShadows, false)
    assert.equal(ground?.opacity, 0.8)
    assert.equal(ground?.props?.shape, "plane")
    assert.equal(ground?.props?.width, 2400)
    assert.equal(ground?.props?.depth, 1600)
    assert.equal(ground?.props?.clippingEnabled, true)
    assert.equal(ground?.props?.clippingTargetId, "gltf-1")

    const meshOpacity = doc.nodes?.find((n) => n.id === "mesh-opacity")
    assert.equal(meshOpacity?.opacity, 0.5)

    // tree-manager extracts matricesJsonUrl & template-soul material without spawning duplicate origin GLTF node
    const tree = doc.nodes?.find((n) => n.id === "tree-1")
    assert.equal(tree?.kind, "vegetationBrush")
    assert.equal(tree?.props?.matricesJsonUrl, "/kits/assets/tree_matrices.json")
    assert.equal(tree?.props?.modelUrl, "/kits/assets/willow.glb")
    assert.equal(doc.nodes?.some((n) => n.id === "soul-should-not-spawn"), false)
    assert.equal(
      doc.materials?.find((m) => m.id === "soul-leaf-mat")?.pbr?.alphaTextureUrl,
      "/kits/assets/leaf.ktx2",
    )

    // marker-manager-v2 folds child data-marker-v2 items and unwraps nested mark-panel-offset
    const mm = doc.nodes?.find((n) => n.id === "mm-1")
    assert.equal(mm?.kind, "marker")
    assert.equal(mm?.popup?.panelUid, "popup-marker")
    assert.equal(mm?.popup?.mode, "2dFixed")
    assert.deepEqual(mm?.popup?.offset, [1, 20, 2])
    assert.equal((mm?.props?.states as Array<Record<string, unknown>>)?.[0]?.bodyKind, 1)
    assert.equal((mm?.props?.items as Array<Record<string, unknown>>)?.length, 1)
    assert.equal(doc.nodes?.some((n) => n.id === "dm-1"), false)

    // flyline-manager folds child flyline pairs
    const fly = doc.nodes?.find((n) => n.id === "fly-mgr")
    assert.equal(fly?.kind, "flyline")
    assert.equal((fly?.props?.pairs as Array<Record<string, unknown>>)?.length, 1)
    assert.equal(doc.nodes?.some((n) => n.id === "fly-1"), false)

    // fence-manager propagates style to child fence
    const fence = doc.nodes?.find((n) => n.id === "fence-1")
    assert.equal(fence?.kind, "fence")
    assert.equal(fence?.props?.height, 18)
    assert.equal(fence?.props?.yOffset, 2)
    assert.equal(fence?.props?.hasPipe, true)
    assert.equal(fence?.props?.pipeRadius, 0.4)

    const hm = doc.nodes?.find((n) => n.id === "hm-1")
    assert.equal(hm?.kind, "heatmap")
    assert.equal(hm?.props?.mode, "bar3d")
    assert.deepEqual(hm?.props?.gradientColors, ["#00ff00", "#ff0000"])

    const ps = doc.nodes?.find((n) => n.id === "ps-1")
    assert.equal(ps?.kind, "particleSystem")
    assert.equal(ps?.props?.emitterShape, "cylinder")
    assert.equal(ps?.props?.blendMode, "add")
    assert.equal(ps?.props?.textureUrl, "/kits/assets/spark.webp")

    const spot = doc.nodes?.find((n) => n.id === "spot-1")
    assert.equal(spot?.kind, "spotLight")
    assert.equal(spot?.props?.volumetricGodRay, true)
    assert.equal(spot?.props?.coneRadius, 12)
    assert.deepEqual(spot?.props?.direction, [0, -1, 0])
  })

  it("bridges real spring-blue-060 tree-manager template without spawning duplicate template-soul GLTF nodes", () => {
    const tplDir = path.join(KITS_ROOT, "templates")
    const f60 = fs.readdirSync(tplDir).find((f) => f.startsWith("spring-blue-060"))
    assert.ok(f60)
    const widget = JSON.parse(fs.readFileSync(path.join(tplDir, f60), "utf8")) as ReferenceKitWidget
    const doc = kitPiecesToTwinSceneDocument({
      options: widget.options ?? {},
      pieces: widget.pieces ?? [],
    })
    const trees = doc.nodes?.filter((n) => n.kind === "vegetationBrush") ?? []
    assert.ok(trees.length >= 2)
    assert.ok(trees.some((t) => String(t.props?.matricesJsonUrl ?? "").endsWith(".json")))
    assert.ok(trees.some((t) => String(t.props?.modelUrl ?? "").endsWith(".glb")))
    assert.ok(doc.materials?.some((m) => String(m.pbr?.alphaTextureUrl ?? "").endsWith(".ktx2")))
  })

  it("collects binaryAssetUrls from KitKind.Scene3D (wire.ts), twinRenderer.ts, and publishedProject.ts (.json/.b3dm/.obj3)", () => {
    const scene3dLayer = {
      id: "city-1",
      name: "City",
      category: "3d",
      presetId: "3d-city-builder",
      center: [0, 0, 0],
      size: [8, 0.2, 5],
      color: [0.2, 0.4, 0.8],
      kit: {
        widgetType: "widget.3d.city-builder",
        source: {
          type: "widget.3d.city-builder",
          options: {},
          pieces: [
            {
              uid: "g1",
              type: "gltf",
              options: {
                model: { __opt_type: "file", relativePath: "./kits/assets/hero.obj3" },
              },
              pieces: [],
            },
            {
              uid: "t1",
              type: "tree-manager",
              options: {
                "thinInstance-matrices-json": {
                  k1: { __opt_type: "file", relativePath: "./kits/assets/trees.json" },
                },
                "template-soul": {
                  type: "gltf",
                  options: { model: { __opt_type: "file", relativePath: "./kits/assets/tree.glb" } },
                },
              },
              pieces: [],
            },
            {
              uid: "m1",
              type: "pbr-material",
              options: {
                "opacity-texture": { __opt_type: "file", relativePath: "./kits/assets/mask.ktx2" },
                "emissive-texture": { __opt_type: "file", relativePath: "./kits/assets/screen.mp4" },
              },
            },
          ],
        },
      },
    } as unknown as EditableLayer

    const encodedKit = encodeKitSnapshot(scene3dLayer)
    assert.ok(encodedKit)
    assert.equal(encodedKit.binaryAssetUrls.get("/kits/assets/hero.obj3"), "/kits/assets/hero.obj3")
    assert.equal(encodedKit.binaryAssetUrls.get("/kits/assets/trees.json"), "/kits/assets/trees.json")
    assert.equal(encodedKit.binaryAssetUrls.get("/kits/assets/tree.glb"), "/kits/assets/tree.glb")
    assert.equal(encodedKit.binaryAssetUrls.get("/kits/assets/mask.ktx2"), "/kits/assets/mask.ktx2")
    assert.equal(encodedKit.mediaUrls.get("/kits/assets/screen.mp4"), "/kits/assets/screen.mp4")

    const docInput: TwinDocumentInput = {
      mode: "preview",
      activeBoard: {
        id: "11111111-1111-4111-8111-111111111111",
        name: "Board",
        scene: {
          view: "board",
          cuboids: [
            scene3dLayer as unknown as EditableLayer,
            {
              id: "equip-1",
              name: "Equip",
              category: "3d",
              presetId: "3d-equipment",
              center: [0, 0, 0],
              size: [4, 0.2, 4],
              color: [0.3, 0.5, 0.7],
              widgetConfig: { content: "/api/project-assets/abc/model/gltf-binary/pump.glb" },
            },
            {
              id: "tiles-ext",
              name: "Tiles",
              category: "3d",
              presetId: "3d-tiles",
              center: [0, 0, 0],
              size: [4, 0.2, 4],
              color: [0.3, 0.5, 0.7],
              nodeKind: "tiles3d",
              nodeExt: { tilesetUrl: "/kits/assets/tileset.json" },
            },
          ],
          schemaVersion: 2,
          sceneSettings: createDefaultTwinSceneSettings(),
          cameras: [createDefaultTwinCamera()],
          materials: [
            {
              id: "mat-ktx",
              name: "MatKtx",
              kind: "pbr",
              pbr: {
                albedoTextureUrl: "/kits/assets/diffuse.ktx2",
                emissiveTextureUrl: "/kits/assets/loop.mp4",
              },
            },
          ],
          nodes: [
            {
              id: "tile-node",
              name: "Tile",
              kind: "tiles3d",
              props: { url: "/kits/assets/tile_0.b3dm", tilesetUrl: "/kits/assets/city/tileset.json" },
            },
          ],
        },
      },
    }

    const collected = collectDocumentBinaryAssetUrls(docInput)
    assert.equal(collected.get("/kits/assets/hero.obj3"), "/kits/assets/hero.obj3")
    assert.equal(collected.get("/kits/assets/trees.json"), "/kits/assets/trees.json")
    assert.equal(collected.get("/kits/assets/mask.ktx2"), "/kits/assets/mask.ktx2")
    assert.equal(
      collected.get("/api/project-assets/abc/model/gltf-binary/pump.glb"),
      "/api/project-assets/abc/model/gltf-binary/pump.glb",
    )
    assert.equal(collected.get("/kits/assets/tileset.json"), "/kits/assets/tileset.json")
    assert.equal(collected.get("/kits/assets/diffuse.ktx2"), "/kits/assets/diffuse.ktx2")
    assert.equal(collected.get("/kits/assets/tile_0.b3dm"), "/kits/assets/tile_0.b3dm")

    const serialized = serializeCanvasDocument(docInput)
    assert.equal(serialized.binaryAssetUrls.get("/kits/assets/diffuse.ktx2"), "/kits/assets/diffuse.ktx2")
    assert.equal(serialized.mediaUrls.get("/kits/assets/loop.mp4"), "/kits/assets/loop.mp4")
    assert.equal(serialized.mediaUrls.has("/kits/assets/tileset.json"), false)

    // Verify publishedProject preserves .json and .b3dm in binaryAssetUrls
    const dtpj = compilePublishedProjectBytes({
      id: "proj-m3",
      name: "M3 Publish",
      kind: "project",
      folderId: null,
      tags: [],
      templateId: null,
      draftRevision: null,
      publishedHash: null,
      createdAt: "",
      publishedSlug: null,
      updatedAt: "",
      scene: null,
      boards: [
        {
          id: "11111111-1111-4111-8111-111111111111",
          name: "Main",
          scene: docInput.activeBoard.scene,
        },
      ],
    })
    const decoded = decodePublishedProject(
      dtpj.buffer.slice(dtpj.byteOffset, dtpj.byteOffset + dtpj.byteLength) as ArrayBuffer,
    )
    const wire = decoded.wires?.get("11111111-1111-4111-8111-111111111111")
    assert.equal(wire?.binaryAssetUrls?.get("/kits/assets/city/tileset.json"), "/kits/assets/city/tileset.json")
    assert.equal(wire?.binaryAssetUrls?.get("/kits/assets/tile_0.b3dm"), "/kits/assets/tile_0.b3dm")
    assert.equal(wire?.mediaUrls.has("/kits/assets/city/tileset.json"), false)
  })

  it("normalizes obj3 magic header to glTF and forces model/gltf-binary in TwinCanvasHost", async () => {
    const prevDocument = (globalThis as { document?: unknown }).document
    const prevWindow = (globalThis as { window?: unknown }).window
    const stubEl = () => ({
      style: {},
      dataset: {} as Record<string, string>,
      className: "",
      append() {},
      after() {},
      replaceChildren() {},
      addEventListener() {},
      removeEventListener() {},
      setAttribute() {},
      remove() {},
    })
    ;(globalThis as { document?: unknown }).document = {
      createElement: stubEl,
      documentElement: stubEl(),
      addEventListener() {},
      removeEventListener() {},
      fullscreenElement: null,
    }
    ;(globalThis as { window?: unknown }).window = {
      addEventListener() {},
      removeEventListener() {},
      location: { origin: "http://localhost:3000", assign() {} },
    }
    const origFetch = globalThis.fetch
    const registered: Array<{ key: string; mime: string; magic: string }> = []
    const hostProto = TwinCanvasHost.prototype as unknown as {
      init: (initialInput: unknown, publishedWire?: CanvasWire) => Promise<void>
    }
    const origInit = hostProto.init
    hostProto.init = async function (this: TwinCanvasHost, initialInput: unknown) {
      const mutable = this as unknown as {
        instance?: unknown
        backend?: string
        pendingInput?: unknown
        redraw?: (input: unknown) => void
      }
      mutable.instance = {
        update_document() {},
        update_control() {},
        register_image() {},
        register_binary_asset(key: string, mime: string, payload: Uint8Array) {
          registered.push({
            key,
            mime,
            magic: new TextDecoder().decode(payload.slice(0, 4)),
          })
        },
        free() {},
      }
      mutable.backend = "webgl2"
      mutable.redraw?.(mutable.pendingInput ?? initialInput)
    }

    const rawObj3 = new Uint8Array(24)
    rawObj3.set([0x6f, 0x62, 0x6a, 0x33, 0x02, 0x00, 0x00, 0x00], 0)
    globalThis.fetch = (async () =>
      new Response(rawObj3, {
        status: 200,
        headers: { "content-type": "application/octet-stream" },
      })) as typeof fetch

    try {
      const host = new TwinCanvasHost(
        stubEl() as unknown as HTMLCanvasElement,
        {
          mode: "preview",
          activeBoard: {
            id: "44444444-4444-4444-8444-444444444444",
            name: "OBJ3",
            scene: {
              view: "scene",
              cuboids: [],
              schemaVersion: 2,
              nodes: [
                {
                  id: "obj3-node",
                  name: "City",
                  kind: "gltfModel",
                  props: { gltfUrl: "/kits/assets/city.obj3" },
                },
              ],
            },
          },
        },
        () => {},
      )
      await new Promise((resolve) => setTimeout(resolve, 15))
      host.dispose()

      assert.equal(registered.length, 1)
      assert.equal(registered[0]?.key, "/kits/assets/city.obj3")
      assert.equal(registered[0]?.mime, "model/gltf-binary")
      assert.equal(registered[0]?.magic, "glTF")
    } finally {
      globalThis.fetch = origFetch
      hostProto.init = origInit
      ;(globalThis as { document?: unknown }).document = prevDocument
      ;(globalThis as { window?: unknown }).window = prevWindow
    }
  })

  it("classifies extensionless /api/project-assets/{id}/{kind}/{subtype} URLs and guards directory URLs across collectors and DTPJ", () => {
    const glbApi = "/api/project-assets/deadbeef0001/model/gltf-binary"
    const ktx2Api = "/api/project-assets/deadbeef0002/image/ktx2"
    const hdrApi = "/api/project-assets/deadbeef0003/image/vnd.radiance"
    const exrApi = "/api/project-assets/deadbeef0004/image/x-exr"
    const ddsApi = "/api/project-assets/deadbeef0005/image/vnd-ms.dds"
    const geojsonApi = "/api/project-assets/deadbeef0006/application/geo+json"
    const jsonApi = "/api/project-assets/deadbeef0007/application/json"
    const equipGlbApi = "/api/project-assets/deadbeef0008/model/gltf-binary"
    const equipOctetApi = "/api/project-assets/deadbeef0009/application/octet-stream"
    const textOctetApi = "/api/project-assets/deadbeef000a/application/octet-stream"
    const lutApi = "/api/project-assets/deadbeef000b/text/plain"
    const mp4Api = "/api/project-assets/deadbeef000c/video/mp4"
    const webmApi = "/api/project-assets/deadbeef000d/video/webm"
    const pngApi = "/api/project-assets/deadbeef000e/image/png"
    const webpApi = "/api/project-assets/deadbeef000f/image/webp"

    assert.equal(inferBinaryAssetMime(glbApi, "application/octet-stream"), "model/gltf-binary")
    assert.equal(inferBinaryAssetMime(ktx2Api), "image/ktx2")
    assert.equal(inferBinaryAssetMime(hdrApi), "image/vnd.radiance")
    assert.equal(inferBinaryAssetMime(geojsonApi), "application/geo+json")
    assert.equal(isVideoTextureUrl(mp4Api), true)
    assert.equal(isVideoTextureUrl(webmApi), true)
    assert.equal(isVideoTextureUrl(pngApi), false)

    const kitLayer = {
      id: "city-extless",
      name: "CityExtless",
      category: "3d",
      presetId: "3d-city-builder",
      center: [0, 0, 0],
      size: [8, 0.2, 5],
      color: [0.2, 0.4, 0.8],
      kit: {
        widgetType: "widget.3d.city-builder",
        source: {
          type: "widget.3d.city-builder",
          options: {
            dirPath: "/kits/assets/",
            relDir: "./kits/assets/",
          },
          pieces: [
            {
              uid: "g-api",
              type: "gltf",
              options: { model: { __opt_type: "file", url: glbApi } },
              pieces: [],
            },
            {
              uid: "m-api",
              type: "pbr-material",
              options: {
                "albedo-texture": pngApi,
                "opacity-texture": ktx2Api,
                "emissive-texture": webmApi,
              },
              pieces: [],
            },
          ],
        },
      },
    } as unknown as EditableLayer

    const encodedKit = encodeKitSnapshot(kitLayer)
    assert.ok(encodedKit)
    assert.equal(encodedKit.binaryAssetUrls.get(glbApi), glbApi)
    assert.equal(encodedKit.binaryAssetUrls.get(ktx2Api), ktx2Api)
    assert.equal(encodedKit.mediaUrls.get(pngApi), pngApi)
    assert.equal(encodedKit.mediaUrls.get(webmApi), webmApi)
    assert.equal(encodedKit.mediaUrls.has(glbApi), false)
    assert.equal(encodedKit.mediaUrls.has(ktx2Api), false)
    assert.equal(encodedKit.mediaUrls.has("/kits/assets/"), false)
    assert.equal(encodedKit.binaryAssetUrls.has("/kits/assets/"), false)

    const ss = createDefaultTwinSceneSettings()
    ss.postProcess = {
      ...ss.postProcess,
      colorGrading: { enabled: true, lutUrl: lutApi, intensity: 1 },
    }
    const docInput: TwinDocumentInput = {
      mode: "preview",
      activeBoard: {
        id: "55555555-5555-4555-8555-555555555555",
        name: "ExtlessBoard",
        scene: {
          view: "board",
          cuboids: [
            kitLayer,
            {
              id: "equip-api",
              name: "EquipAPI",
              category: "3d",
              presetId: "3d-equipment",
              center: [0, 0, 0],
              size: [4, 0.2, 4],
              color: [0.3, 0.5, 0.7],
              widgetConfig: { content: equipGlbApi },
            },
            {
              id: "equip-octet",
              name: "EquipOctet",
              category: "3d",
              presetId: "3d-equipment",
              center: [0, 0, 0],
              size: [4, 0.2, 4],
              color: [0.3, 0.5, 0.7],
              widgetConfig: { content: equipOctetApi },
            },
            {
              id: "text-octet",
              name: "TextOctet",
              category: "text",
              presetId: "text-single",
              center: [0, 0, 0],
              size: [4, 0.2, 4],
              color: [0.3, 0.5, 0.7],
              widgetConfig: { content: textOctetApi },
            },
          ],
          schemaVersion: 2,
          sceneSettings: ss,
          sky: {
            type: "static",
            hdriUrl: hdrApi,
            ibl: { source: "url", url: exrApi },
          },
          cameras: [createDefaultTwinCamera()],
          materials: [
            {
              id: "mat-api",
              name: "MatAPI",
              kind: "pbr",
              pbr: {
                albedoTextureUrl: webpApi,
                roughnessMetallicTextureUrl: ktx2Api,
                aoTextureUrl: ddsApi,
                emissiveTextureUrl: mp4Api,
              },
            },
          ],
          nodes: [
            {
              id: "gis-api",
              name: "GisAPI",
              kind: "gisVector",
              props: { geojsonUrl: geojsonApi, url: jsonApi },
            },
          ],
        },
      },
    }

    const collected = collectDocumentBinaryAssetUrls(docInput)
    for (const expected of [
      glbApi,
      ktx2Api,
      hdrApi,
      exrApi,
      ddsApi,
      geojsonApi,
      jsonApi,
      equipGlbApi,
      equipOctetApi,
      lutApi,
    ]) {
      assert.equal(collected.get(expected), expected, `collectDocumentBinaryAssetUrls missing ${expected}`)
    }
    assert.equal(collected.has(textOctetApi), false)
    assert.equal(collected.has(pngApi), false)
    assert.equal(collected.has(webpApi), false)
    assert.equal(collected.has(mp4Api), false)
    assert.equal(collected.has(webmApi), false)

    const serialized = serializeCanvasDocument(docInput)
    for (const expected of [
      glbApi,
      ktx2Api,
      hdrApi,
      exrApi,
      ddsApi,
      geojsonApi,
      jsonApi,
      equipGlbApi,
      equipOctetApi,
      lutApi,
    ]) {
      assert.equal(serialized.binaryAssetUrls.get(expected), expected)
      assert.equal(serialized.mediaUrls.has(expected), false, `mediaUrls must exclude ${expected}`)
    }
    assert.equal(serialized.mediaUrls.get(mp4Api), mp4Api)
    assert.equal(serialized.mediaUrls.get(webmApi), webmApi)
    assert.equal(serialized.mediaUrls.get(pngApi), pngApi)
    assert.equal(serialized.mediaUrls.get(webpApi), webpApi)

    const dtpj = compilePublishedProjectBytes({
      id: "proj-extless",
      name: "Extless Publish",
      kind: "project",
      folderId: null,
      tags: [],
      templateId: null,
      draftRevision: null,
      publishedHash: null,
      createdAt: "",
      publishedSlug: null,
      updatedAt: "",
      scene: null,
      boards: [
        {
          id: "55555555-5555-4555-8555-555555555555",
          name: "Main",
          scene: docInput.activeBoard.scene,
        },
      ],
    })
    const decoded = decodePublishedProject(
      dtpj.buffer.slice(dtpj.byteOffset, dtpj.byteOffset + dtpj.byteLength) as ArrayBuffer,
    )
    const wire = decoded.wires?.get("55555555-5555-4555-8555-555555555555")
    assert.equal(wire?.binaryAssetUrls?.get(glbApi), glbApi)
    assert.equal(wire?.binaryAssetUrls?.get(ktx2Api), ktx2Api)
    assert.equal(wire?.binaryAssetUrls?.get(hdrApi), hdrApi)
    assert.equal(wire?.binaryAssetUrls?.get(geojsonApi), geojsonApi)
    assert.equal(wire?.mediaUrls.has(glbApi), false)
    assert.equal(wire?.mediaUrls.has(ktx2Api), false)
    assert.equal(wire?.mediaUrls.has(hdrApi), false)
    assert.equal(wire?.mediaUrls.has(geojsonApi), false)
    assert.equal(wire?.mediaUrls.get(mp4Api), mp4Api)
    assert.equal(wire?.mediaUrls.get(pngApi), pngApi)
  })

  it("propagates nested multi-hop animation clips to nearest ancestor gltfModel in real china-red-101 template", () => {
    const tplDir = path.join(KITS_ROOT, "templates")
    const f101 = fs.readdirSync(tplDir).find((f) => f.startsWith("china-red-101"))
    assert.ok(f101)
    const widget = JSON.parse(fs.readFileSync(path.join(tplDir, f101), "utf8")) as ReferenceKitWidget
    const doc = kitPiecesToTwinSceneDocument({
      options: widget.options ?? {},
      pieces: widget.pieces ?? [],
    })

    const cityGltf = doc.nodes?.find((n) => n.id === "4963hl5i9s4o")
    assert.equal(cityGltf?.kind, "gltfModel")
    assert.deepEqual(cityGltf?.props?.animationClips, ["圆环Action.001"])
    assert.equal(cityGltf?.props?.activeClip, "圆环Action.001")

    const animNode = doc.nodes?.find((n) => n.id === "hql1sj50rd4g")
    assert.equal(animNode?.props?.clipName, "圆环Action.001")
    assert.equal(animNode?.props?.targetNodeId, "4963hl5i9s4o")

    const markGltf = doc.nodes?.find(
      (n) => n.id === "SourceMesh_resources/基础标记组-v1/resources/mark.glb_0",
    )
    assert.equal(markGltf?.kind, "gltfModel")
    assert.deepEqual(markGltf?.props?.animationClips, ["CurveAction.001"])
    assert.equal(markGltf?.props?.activeClip, "CurveAction.001")
  })

  it("excludes trailing-slash directory URLs from mediaUrls/binaryAssetUrls across encodeKitSnapshot, collectKitTextureUrls, serializeCanvasDocument, and DTPJ", () => {
    assert.equal(isTrailingSlashDirectoryUrl(""), true)
    assert.equal(isTrailingSlashDirectoryUrl("?v=1#frag"), true)
    assert.equal(isTrailingSlashDirectoryUrl("/kits/assets/"), true)
    assert.equal(isTrailingSlashDirectoryUrl("./kits/assets/?v=1#frag"), true)
    assert.equal(isTrailingSlashDirectoryUrl("kits/assets/#thumb"), true)
    assert.equal(isTrailingSlashDirectoryUrl("data:image/png;base64,AAA/"), false)
    assert.equal(isTrailingSlashDirectoryUrl("/kits/assets/valid-cover.png"), false)
    assert.equal(isTrailingSlashDirectoryUrl("/api/project-assets/abc/image/png"), false)

    const validThumb = "/kits/assets/valid-cover.png"
    const validDataUri = "data:image/png;base64,AAA/"
    const validCarouselSlide = "/kits/assets/valid-slide.png"
    const dirMediaAndChartLayer = {
      id: "media-chart-dir-guard",
      name: "MediaChartDirGuard",
      category: "chart",
      presetId: "bar",
      center: [0, 0, 0],
      size: [8, 0.2, 5],
      color: [0.2, 0.4, 0.8],
      media: {
        kind: "image",
        showSelected: true,
        srcs: ["/kits/assets/", "./kits/assets/?v=1#frag"],
        selectedSrc: "/kits/assets/",
        backgroundSrc: "./kits/assets/",
      },
      chart: {
        kind: "bar",
        data: {
          rows: [{ name: "A", value: 12, imageUrl: "/kits/assets/?row=1" }],
          chart: {
            barTextureImageUrl: "/kits/assets/?bar=1",
            progressEndPointImage: "kits/assets/#end",
            barTopShapeImageUrl: "./kits/assets/?top=1",
            dynamicBarTopImageUrl: "kits/assets/#dyn",
            pieDecorationImageUrl: "/kits/assets/#pie",
            gaugePointerImageUrl: "/kits/assets/?ptr=1",
          },
        },
      },
    } as unknown as EditableLayer

    const mediaChartUrls = collectKitTextureUrls(dirMediaAndChartLayer)
    assert.deepEqual(mediaChartUrls, [])

    const dirMediaOnlyLayer = {
      id: "media-only-dir-guard",
      name: "MediaOnlyDirGuard",
      category: "media",
      presetId: "media-image",
      center: [2, 0, 0],
      size: [6, 0.2, 4],
      color: [0.2, 0.4, 0.8],
      media: {
        kind: "image",
        showSelected: true,
        srcs: ["/kits/assets/", "./kits/assets/?v=1#frag"],
        selectedSrc: "./kits/assets/?sel=1#frag",
        backgroundSrc: "kits/assets/#bg",
      },
    } as unknown as EditableLayer

    const dirCarouselLayer = {
      id: "carousel-dir-guard",
      name: "CarouselDirGuard",
      category: "media",
      presetId: "media-carousel",
      center: [4, 0, 0],
      size: [6, 0.2, 4],
      color: [0.2, 0.4, 0.8],
      media: {
        kind: "carousel",
        srcs: ["/kits/assets/", validCarouselSlide, "./kits/assets/?slide=2#frag"],
        prevArrowSrc: "kits/assets/#prev",
        nextArrowSrc: "/kits/assets/?next=1",
      },
    } as unknown as EditableLayer

    const dataUriMediaLayer = {
      id: "media-data-uri-preserve",
      name: "MediaDataUriPreserve",
      category: "media",
      presetId: "media-image",
      center: [6, 0, 0],
      size: [6, 0.2, 4],
      color: [0.2, 0.4, 0.8],
      media: {
        kind: "image",
        showSelected: true,
        srcs: [validDataUri],
        selectedSrc: validDataUri,
      },
    } as unknown as EditableLayer

    const dirLayer = {
      id: "city-dir-guard",
      name: "CityDirGuard",
      category: "3d",
      presetId: "3d-city-builder",
      center: [0, 0, 0],
      size: [8, 0.2, 5],
      color: [0.2, 0.4, 0.8],
      kit: {
        widgetType: "widget.3d.city-builder",
        bgImage: "/kits/assets/",
        panelBackgroundImage: "./kits/assets/?panel=1",
        thumbnail: "kits/assets/#thumb",
        source: {
          type: "widget.3d.city-builder",
          options: {
            "cover-path": "/kits/assets/",
            "background-image": "./kits/assets/?bg=1#hash",
            validCover: validThumb,
          },
          pieces: [],
        },
      },
    } as unknown as EditableLayer

    const kitUrls = collectKitTextureUrls(dirLayer)
    assert.equal(kitUrls.includes("/kits/assets/"), false)
    assert.equal(kitUrls.includes("/kits/assets/?panel=1"), false)
    assert.equal(kitUrls.includes("/kits/assets/#thumb"), false)
    assert.equal(kitUrls.includes("/kits/assets/?bg=1#hash"), false)
    assert.equal(kitUrls.includes(validThumb), true)

    const encodedKit = encodeKitSnapshot(dirLayer)
    assert.ok(encodedKit)
    for (const [key, url] of encodedKit.mediaUrls) {
      assert.equal(key.split(/[?#]/)[0]?.endsWith("/"), false, `kit mediaUrls key leaked dir: ${key}`)
      assert.equal(url.split(/[?#]/)[0]?.endsWith("/"), false, `kit mediaUrls url leaked dir: ${url}`)
    }
    assert.equal(encodedKit.mediaUrls.get(validThumb), validThumb)

    const coverOptsLayer = {
      id: "city-cover-opts-dir",
      name: "CityCoverOptsDir",
      category: "3d",
      presetId: "3d-city-builder",
      center: [0, 0, 0],
      size: [8, 0.2, 5],
      color: [0.2, 0.4, 0.8],
      kit: {
        widgetType: "widget.3d.city-builder",
        source: {
          type: "widget.3d.city-builder",
          options: {
            "cover-path": "/kits/assets/",
            "background-image": "/kits/assets/?q=2",
          },
          pieces: [],
        },
      },
    } as unknown as EditableLayer

    const encodedCoverOpts = encodeKitSnapshot(coverOptsLayer)
    assert.ok(encodedCoverOpts)
    assert.equal(encodedCoverOpts.mediaUrls.has("/kits/assets/"), false)
    assert.equal(encodedCoverOpts.mediaUrls.has("/kits/assets/?q=2"), false)

    const boardSettingsWithDirBg = {
      ...DEFAULT_BOARD_SETTINGS,
      backgroundEnabled: true,
      backgroundMediaUrl: "/kits/assets/",
    }

    const docInput: TwinDocumentInput = {
      mode: "preview",
      activeBoard: {
        id: "66666666-6666-4666-8666-666666666666",
        name: "DirGuardBoard",
        settings: boardSettingsWithDirBg,
        scene: {
          view: "board",
          settings: boardSettingsWithDirBg,
          cuboids: [
            dirMediaAndChartLayer,
            dirMediaOnlyLayer,
            dirCarouselLayer,
            dataUriMediaLayer,
            dirLayer,
            coverOptsLayer,
          ],
          schemaVersion: 2,
          sceneSettings: createDefaultTwinSceneSettings(),
          cameras: [createDefaultTwinCamera()],
        },
      },
    }

    const serialized = serializeCanvasDocument(docInput)
    for (const [key, url] of serialized.mediaUrls) {
      if (!key.startsWith("data:")) {
        assert.equal(key.split(/[?#]/)[0]?.endsWith("/"), false, `serialized mediaUrls key leaked dir: ${key}`)
      }
      if (!url.startsWith("data:")) {
        assert.equal(url.split(/[?#]/)[0]?.endsWith("/"), false, `serialized mediaUrls url leaked dir: ${url}`)
      }
    }
    for (const [key, url] of serialized.binaryAssetUrls) {
      if (!key.startsWith("data:")) {
        assert.equal(key.split(/[?#]/)[0]?.endsWith("/"), false, `serialized binaryAssetUrls key leaked dir: ${key}`)
      }
      if (!url.startsWith("data:")) {
        assert.equal(url.split(/[?#]/)[0]?.endsWith("/"), false, `serialized binaryAssetUrls url leaked dir: ${url}`)
      }
    }
    assert.equal(serialized.mediaUrls.get(validThumb), validThumb)
    assert.equal(serialized.mediaUrls.get("carousel-dir-guard::slide:1"), validCarouselSlide)
    assert.equal(serialized.mediaUrls.get("media-data-uri-preserve"), validDataUri)
    assert.equal(serialized.mediaUrls.get("media-data-uri-preserve::selected"), validDataUri)
    assert.equal(serialized.mediaUrls.has("media-only-dir-guard"), false)
    assert.equal(serialized.mediaUrls.has("media-only-dir-guard::selected"), false)
    assert.equal(serialized.mediaUrls.has("carousel-dir-guard::slide:0"), false)
    assert.equal(serialized.mediaUrls.has("carousel-dir-guard::slide:2"), false)
    assert.equal(serialized.mediaUrls.has("carousel-dir-guard::arrow:prev"), false)
    assert.equal(serialized.mediaUrls.has("carousel-dir-guard::arrow:next"), false)

    const docSnap = CanvasDocumentSnapshot.getRootAsCanvasDocumentSnapshot(new ByteBuffer(serialized.snapshot))
    const activeSnapBoard = docSnap.activeBoard()
    assert.ok(activeSnapBoard)
    assert.equal(activeSnapBoard.settings()?.backgroundMediaKey() ?? null, null)

    for (let i = 0; i < activeSnapBoard.layersLength(); i += 1) {
      const layerSnap = activeSnapBoard.layers(i)
      const layerId = layerSnap?.id()
      if (layerId === "media-chart-dir-guard") {
        const chartBytes: Uint8Array | null = layerSnap?.chartSnapshotArray() ?? null
        assert.ok(chartBytes && chartBytes.length > 0)
        const chartSnap = ChartSnapshot.getRootAsChartSnapshot(new ByteBuffer(chartBytes))
        assert.equal(chartSnap.style()?.barTextureKey() ?? null, null)
        assert.equal(chartSnap.style()?.progressEndImageKey() ?? null, null)
        assert.equal(chartSnap.style()?.barTopShapeImageKey() ?? null, null)
        assert.equal(chartSnap.style()?.dynamicBarTopImageKey() ?? null, null)
        assert.equal(chartSnap.style()?.pieDecorationImageKey() ?? null, null)
        assert.equal(chartSnap.style()?.gaugePointerImageKey() ?? null, null)
        assert.equal(chartSnap.rows(0)?.imageKey() ?? null, null)
      } else if (layerId === "media-only-dir-guard") {
        const mediaBytes: Uint8Array | null = layerSnap?.mediaSnapshotArray() ?? null
        assert.ok(mediaBytes && mediaBytes.length > 0)
        const mediaSnap = MediaSnapshot.getRootAsMediaSnapshot(new ByteBuffer(mediaBytes))
        assert.equal(mediaSnap.srcUrlsLength(), 0)
        assert.equal(mediaSnap.selectedUrl() || null, null)
        assert.equal(mediaSnap.backgroundUrl() || null, null)
      } else if (layerId === "carousel-dir-guard") {
        const mediaBytes: Uint8Array | null = layerSnap?.mediaSnapshotArray() ?? null
        assert.ok(mediaBytes && mediaBytes.length > 0)
        const mediaSnap = MediaSnapshot.getRootAsMediaSnapshot(new ByteBuffer(mediaBytes))
        assert.equal(mediaSnap.srcUrlsLength(), 1)
        assert.equal(mediaSnap.srcUrls(0), validCarouselSlide)
        assert.equal(mediaSnap.prevArrowUrl() || null, null)
        assert.equal(mediaSnap.nextArrowUrl() || null, null)
      }
    }

    const dtpj = compilePublishedProjectBytes({
      id: "proj-dir-guard",
      name: "Dir Guard Publish",
      kind: "project",
      folderId: null,
      tags: [],
      templateId: null,
      draftRevision: null,
      publishedHash: null,
      createdAt: "",
      publishedSlug: null,
      updatedAt: "",
      scene: null,
      boards: [
        {
          id: "66666666-6666-4666-8666-666666666666",
          name: "Main",
          scene: docInput.activeBoard.scene,
        },
      ],
    })
    const decoded = decodePublishedProject(
      dtpj.buffer.slice(dtpj.byteOffset, dtpj.byteOffset + dtpj.byteLength) as ArrayBuffer,
    )
    const wire = decoded.wires?.get("66666666-6666-4666-8666-666666666666")
    assert.ok(wire)
    for (const [key, url] of wire.mediaUrls) {
      if (!key.startsWith("data:")) {
        assert.equal(key.split(/[?#]/)[0]?.endsWith("/"), false, `dtpj mediaUrls key leaked dir: ${key}`)
      }
      if (!url.startsWith("data:")) {
        assert.equal(url.split(/[?#]/)[0]?.endsWith("/"), false, `dtpj mediaUrls url leaked dir: ${url}`)
      }
    }
    for (const [key, url] of wire.binaryAssetUrls ?? []) {
      if (!key.startsWith("data:")) {
        assert.equal(key.split(/[?#]/)[0]?.endsWith("/"), false, `dtpj binaryAssetUrls key leaked dir: ${key}`)
      }
      if (!url.startsWith("data:")) {
        assert.equal(url.split(/[?#]/)[0]?.endsWith("/"), false, `dtpj binaryAssetUrls url leaked dir: ${url}`)
      }
    }
    assert.equal(wire.mediaUrls.get(validThumb), validThumb)
    assert.equal(wire.mediaUrls.get("carousel-dir-guard::slide:1"), validCarouselSlide)
    assert.equal(wire.mediaUrls.get("media-data-uri-preserve"), validDataUri)
    assert.equal(wire.mediaUrls.get("media-data-uri-preserve::selected"), validDataUri)
    assert.equal(wire.mediaUrls.has("media-only-dir-guard"), false)
    assert.equal(wire.mediaUrls.has("media-only-dir-guard::selected"), false)
    assert.equal(wire.mediaUrls.has("carousel-dir-guard::arrow:prev"), false)
    assert.equal(wire.mediaUrls.has("carousel-dir-guard::arrow:next"), false)
  })
})
