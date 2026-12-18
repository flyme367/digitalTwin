import assert from "node:assert/strict"
import { describe, it } from "node:test"
import { ByteBuffer } from "flatbuffers"

import { isBinaryAssetUrl, isNonImageMediaUrl } from "@/lib/canvasImages"
import { CanvasDocumentSnapshot, TwinPropFloatList, TwinPropStrList, TwinPropValue, TwinPropVec3 } from "@/lib/generated/canvas-document/canvas_document"
import { kitPiecesToTwinSceneDocument } from "@/lib/kitScene3dBridge"
import {
  collectTilesetChildUris,
  inferBinaryAssetMime,
  resolveTileRelativeUri,
  serializeCanvasDocument,
} from "@/lib/twinRenderer"
import { createDefaultTwinSceneSettings, createDefaultTwinSkySettings } from "@/lib/twinSceneTypes"

describe("M3.5 Cross-Module Integration", () => {
  it("routes .splat URLs and model/splat MIME blobs as binary geometry assets", () => {
    assert.equal(inferBinaryAssetMime("https://cdn.example.com/room.splat", "application/octet-stream"), "model/splat")
    assert.equal(inferBinaryAssetMime("/api/project-assets/p1/model/splat"), "model/splat")
    assert.equal(isBinaryAssetUrl("/api/project-assets/p1/model/splat"), true)
    assert.equal(isNonImageMediaUrl("/api/project-assets/p1/model/splat"), true)
    assert.equal(isBinaryAssetUrl("/assets/scan/lobby.splat"), true)
  })

  it("collects 3D Tiles child URIs recursively with depth <= 8 cap and visited-URL cycle guard", () => {
    assert.equal(resolveTileRelativeUri("https://host.test/city/tileset.json?token=1", "sub/tile_0.b3dm"), "https://host.test/city/sub/tile_0.b3dm")
    assert.equal(resolveTileRelativeUri("/kits/city/tileset.json", "nested/child.json"), "/kits/city/nested/child.json")

    const tileset = {
      root: {
        content: { uri: "root.b3dm" },
        contents: [{ uri: "alt_0.glb" }, { url: "alt_1.cmpt" }],
        children: [
          {
            content: { uri: "https://host.test/city/tileset.json" }, // cycle back to parent
            children: [
              { content: { uri: "child_sub.b3dm" } },
            ],
          },
          {
            content: { uri: "sub/tileset.json" },
          },
        ],
      },
    }

    const visited = new Set<string>(["https://host.test/city/tileset.json"])
    const uris = collectTilesetChildUris(tileset, "https://host.test/city/tileset.json", 0, visited)
    const uriStrings = uris.map((u) => u.uri)
    assert.ok(uriStrings.includes("https://host.test/city/root.b3dm"))
    assert.ok(uriStrings.includes("https://host.test/city/alt_0.glb"))
    assert.ok(uriStrings.includes("https://host.test/city/alt_1.cmpt"))
    assert.ok(uriStrings.includes("https://host.test/city/child_sub.b3dm"))
    assert.ok(uriStrings.includes("https://host.test/city/sub/tileset.json"))
    assert.equal(uriStrings.filter((u) => u === "https://host.test/city/tileset.json").length, 0)

    const overDepth = collectTilesetChildUris(tileset, "https://host.test/city/tileset.json", 9, new Set())
    assert.equal(overDepth.length, 0)
  })

  it("normalizes F14, P39 map, flyline-manager, and fence pieces in kitScene3dBridge", () => {
    const doc = kitPiecesToTwinSceneDocument({
      options: {},
      pieces: [
        {
          uid: "map-1",
          type: "map",
          name: "Basemap",
          options: {
            "base-image-url": "/kits/assets/basemap.png",
            "map-bounds": [120.1, 30.2, 120.3, 30.4],
          },
        },
        {
          uid: "fly-1",
          type: "flyline-manager",
          name: "Flylines",
          options: {
            "line-color": "#38bdf8",
            "curve-segments": 16,
          },
          pieces: [
            {
              uid: "fly-pair-1",
              type: "flyline",
              name: "Pair1",
              options: {
                "start-coordinate-data": [120.1, 30.2, 10],
                "end-coordinate-data": [120.5, 30.6, 15],
              },
            },
          ],
        },
        {
          uid: "fence-1",
          type: "fence",
          name: "ZoneFence",
          options: {
            "fence-points": [
              [0, 0, 0],
              [10, 0, 0],
              [10, 0, 10],
            ],
            close: true,
            "fence-height": 6,
          },
        },
        {
          uid: "particle-set-1",
          type: "particle-system-set",
          name: "ParticleSet",
          options: {
            "emit-mode": "per-second",
            "emit-rate": 24,
            "particle-shape": "cone",
          },
        },
        {
          uid: "path-1",
          type: "path-animation",
          name: "Patrol",
          options: {
            "target-id": "fly-1",
            "sync-rotation": true,
            "trail-kind": "pipe",
            "trail-size": 1.25,
          },
        },
      ],
    })

    const nodes = doc.nodes ?? []
    const mapNode = nodes.find((n) => n.id === "map-1")
    assert.ok(mapNode)
    assert.equal(mapNode.kind, "gisImagery")

    const flyNode = nodes.find((n) => n.id === "fly-1")
    assert.ok(flyNode)
    assert.equal(flyNode.kind, "flyline")
    const flyPairs = flyNode.props?.pairs as Array<Record<string, unknown>> | undefined
    assert.equal(flyPairs?.length, 1)
    assert.equal(flyPairs?.[0]?.useGeo, true)
    assert.equal(flyNode.props?.tessellation, 16)

    const fenceNode = nodes.find((n) => n.id === "fence-1")
    assert.ok(fenceNode)
    assert.equal(fenceNode.kind, "fence")
    assert.equal((fenceNode.props?.points as unknown[] | undefined)?.length, 4)

    const pSetNode = nodes.find((n) => n.id === "particle-set-1")
    assert.ok(pSetNode)
    assert.equal(pSetNode.kind, "transformGroup")

    const pathNode = nodes.find((n) => n.id === "path-1")
    assert.ok(pathNode)
    assert.equal(pathNode.kind, "pathAnimation")
  })

  it("flattens 2D offsets, nested number arrays, and heatmap color stops in FlatBuffers extraProps", () => {
    const twin = {
      schemaVersion: 2 as const,
      worldOrigin: { enabled: false, lon: 120, lat: 30, alt: 0, sourceProj: "EPSG:4326", presets: [], activePresetIndex: 0 },
      sky: createDefaultTwinSkySettings(),
      sceneSettings: createDefaultTwinSceneSettings(),
      assets: [],
      materials: [],
      animations: [],
      nodes: [
        {
          id: "gis-heat",
          name: "Heatmap",
          kind: "heatmap" as const,
          visible: true,
          selectable: true,
          locked: false,
          position: [0, 0, 0] as [number, number, number],
          rotation: [0, 0, 0] as [number, number, number],
          scale: [1, 1, 1] as [number, number, number],
          props: {
            "mark-panel-offset-2D": [12, 24],
            "mark-panel-offset": { x: 4, y: 8 },
            "heatmap-circle-bounds": [
              [0, 1],
              [2, 3],
            ],
            "heatmap-circle-color": [
              { offset: 0, color: "#00ff00" },
              { offset: 1, color: "#ff0000" },
            ],
          },
        },
      ],
    }

    const wire = serializeCanvasDocument({
      mode: "editor",
      activeRole: "board",
      activeBoard: {
        id: "b-extra",
        name: "ExtraProps",
        scene: {
          view: "scene",
          cuboids: [],
          ...twin,
        },
      },
      selectedIds: [],
      showGrid: false,
      showRulers: false,
      zoom: "fit",
      panOffset: [0, 0],
    })

    const snap = CanvasDocumentSnapshot.getRootAsCanvasDocumentSnapshot(new ByteBuffer(wire.snapshot))
    const board = snap.activeBoard()
    assert.ok(board)
    const twinDoc = board.twinScene()
    assert.ok(twinDoc)
    const wireNode = twinDoc.nodes(0)
    assert.ok(wireNode)

    const propsMap = new Map<string, { type: TwinPropValue; vec3?: [number, number, number]; floats?: number[]; strs?: string[] }>()
    for (let i = 0; i < wireNode.extraPropsLength(); i++) {
      const p = wireNode.extraProps(i)
      if (!p) continue
      const key = p.key() ?? ""
      const vt = p.valType()
      if (vt === TwinPropValue.TwinPropVec3) {
        const v = p.val(new TwinPropVec3())
        const vec = v?.val()
        propsMap.set(key, { type: vt, vec3: vec ? [vec.x(), vec.y(), vec.z()] : undefined })
      } else if (vt === TwinPropValue.TwinPropFloatList) {
        const fl = p.val(new TwinPropFloatList())
        const arr: number[] = []
        if (fl) {
          for (let j = 0; j < fl.itemsLength(); j++) arr.push(fl.items(j))
        }
        propsMap.set(key, { type: vt, floats: arr })
      } else if (vt === TwinPropValue.TwinPropStrList) {
        const sl = p.val(new TwinPropStrList())
        const arr: string[] = []
        if (sl) {
          for (let j = 0; j < sl.itemsLength(); j++) {
            const s = sl.items(j)
            if (s !== null) arr.push(s)
          }
        }
        propsMap.set(key, { type: vt, strs: arr })
      }
    }

    assert.equal(propsMap.get("mark-panel-offset-2D")?.type, TwinPropValue.TwinPropFloatList)
    assert.deepEqual(propsMap.get("mark-panel-offset-2D")?.floats, [12, 24])
    assert.deepEqual(propsMap.get("mark-panel-offset")?.vec3, [4, 8, 0])
    assert.deepEqual(propsMap.get("heatmap-circle-bounds")?.floats, [0, 1, 2, 3])
    assert.equal(propsMap.get("heatmap-circle-color")?.type, TwinPropValue.TwinPropStrList)
    assert.equal(propsMap.get("heatmap-circle-color")?.strs?.length, 2)
  })

  it("maps kitScene3dBridge map base-image-url and path-animation target-id aliases", () => {
    const doc = kitPiecesToTwinSceneDocument({
      options: {},
      pieces: [
        {
          uid: "map-1",
          type: "map",
          options: { "base-image-url": "/kits/assets/basemap.png" },
        },
        {
          uid: "pa-1",
          type: "path-animation",
          options: { "target-id": "fly-1", waypoints: [[0, 0, 0], [10, 0, 0]] },
        },
      ],
    })
    const mapNode = doc.nodes?.find((n) => n.id === "map-1")
    const pathNode = doc.nodes?.find((n) => n.id === "pa-1")
    assert.equal(mapNode?.props?.urlTemplate, "/kits/assets/basemap.png")
    assert.equal(pathNode?.props?.targetNodeId, "fly-1")
  })
})
