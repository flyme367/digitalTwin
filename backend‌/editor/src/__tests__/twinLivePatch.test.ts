import assert from "node:assert/strict"
import { describe, it } from "node:test"

import { DEFAULT_BOARD_SETTINGS, type EditableLayer, type EditableScene } from "@/lib/editorTypes"
import {
  extractTwin3dLivePatches,
  TwinCanvasHost,
  type TwinDocumentInput,
} from "@/lib/twinRenderer"
import {
  createDefaultTwinCamera,
  createDefaultTwinSceneSettings,
  type TwinSceneNode,
} from "@/lib/twinSceneTypes"

function makeBoxNode(id: string, overrides: Partial<TwinSceneNode> = {}): TwinSceneNode {
  return {
    id,
    name: id,
    kind: "primitive",
    visible: true,
    position: [1, 2, 3],
    rotationDeg: [0, 45, 0],
    scale: [1, 1, 1],
    opacity: 1,
    props: { shape: "box", width: 1, height: 1, depth: 1 },
    ...overrides,
  }
}

function makeTopLevel3dDoc(nodes: TwinSceneNode[]): TwinDocumentInput {
  const cam = createDefaultTwinCamera({ position: [12, 8, 12], target: [0, 0, 0] })
  const baseScene: EditableScene = {
    view: "scene",
    schemaVersion: 2,
    background: "#0b1120",
    camera: { position: [12, 8, 12], target: [0, 0, 0] },
    cameras: [cam],
    sceneSettings: createDefaultTwinSceneSettings(),
    cuboids: [],
    nodes,
  }
  return {
    mode: "preview",
    activeBoard: {
      id: "board-1",
      name: "主看板",
      scene: baseScene,
      settings: { ...DEFAULT_BOARD_SETTINGS },
    },
    selectedIds: [],
    showGrid: true,
    showRulers: false,
    theme: "dark",
  }
}

function withPatchedTopLevelNodes(
  doc: TwinDocumentInput,
  nodes: TwinSceneNode[],
  sceneExtra: Partial<EditableScene> = {},
  settingsOverride?: Partial<typeof DEFAULT_BOARD_SETTINGS>,
): TwinDocumentInput {
  return {
    ...doc,
    activeBoard: {
      ...doc.activeBoard,
      ...(settingsOverride
        ? { settings: { ...(doc.activeBoard.settings ?? DEFAULT_BOARD_SETTINGS), ...settingsOverride } }
        : {}),
      scene: {
        ...doc.activeBoard.scene,
        ...sceneExtra,
        nodes,
      },
    },
  }
}

function makeEmbeddedLayer(id: string, nodes: TwinSceneNode[], hidden = false): EditableLayer {
  const cam = createDefaultTwinCamera({ position: [10, 10, 10], target: [0, 0, 0] })
  return {
    id,
    name: id,
    category: "shape",
    presetId: "blank-3d",
    center: [0, 0, 0],
    size: [100, 100, 100],
    color: [0.2, 0.5, 0.8],
    hidden,
    twinScene: {
      view: "scene",
      schemaVersion: 2,
      background: null,
      cameras: [cam],
      sceneSettings: createDefaultTwinSceneSettings(),
      cuboids: [],
      nodes,
    },
  } as unknown as EditableLayer
}

function makeMockEl(): Record<string, unknown> {
  return {
    id: "live-patch-canvas",
    dataset: {},
    style: {},
    setAttribute() {},
    removeAttribute() {},
    getAttribute() {
      return null
    },
    appendChild() {},
    append() {},
    after() {},
    replaceChildren() {},
    remove() {},
    addEventListener() {},
    removeEventListener() {},
    getBoundingClientRect() {
      return { left: 0, top: 0, width: 800, height: 600, right: 800, bottom: 600 }
    },
  }
}

function withDomStub(fn: () => void) {
  const g = globalThis as { document?: unknown }
  const prevDocument = g.document
  g.document = {
    createElement: () => makeMockEl(),
    addEventListener() {},
    removeEventListener() {},
    pointerLockElement: null,
  }
  try {
    fn()
  } finally {
    if (prevDocument === undefined) {
      delete g.document
    } else {
      g.document = prevDocument
    }
  }
}

describe("Twin 3D live patch extraction & TwinCanvasHost fast path", () => {
  it("extracts per-node transforms/visible/opacity diffs for top-level 3D scene despite cloned camera metadata", () => {
    const n1 = makeBoxNode("n1")
    const n2 = makeBoxNode("n2", { position: [4, 0, 0] })
    const prev = makeTopLevel3dDoc([n1, n2])
    const cam0 = prev.activeBoard.scene.cameras![0]!
    const next = withPatchedTopLevelNodes(
      prev,
      [
        {
          ...n1,
          position: [5, 2, -1],
          rotationDeg: [10, 20, 30],
          scale: [2, 2, 2],
          opacity: 0.65,
        },
        { ...n2, visible: false },
      ],
      {
        camera: { position: [12, 8, 12], target: [0, 0, 0] },
        cameras: [{ ...cam0, pose: { position: [12, 8, 12], target: [0, 0, 0] } }],
        sceneSettings: { ...prev.activeBoard.scene.sceneSettings! },
      },
      {},
    )

    const batches = extractTwin3dLivePatches(prev, next)
    assert.deepEqual(batches, [
      {
        slotId: "",
        patches: [
          {
            nodeId: "n1",
            position: [5, 2, -1],
            rotationDeg: [10, 20, 30],
            scale: [2, 2, 2],
            opacity: 0.65,
          },
          {
            nodeId: "n2",
            visible: false,
          },
        ],
      },
    ])

    const noop = extractTwin3dLivePatches(
      prev,
      withPatchedTopLevelNodes(prev, [{ ...n1 }, { ...n2 }]),
    )
    assert.deepEqual(noop, [])
  })

  it("extracts embedded 3D cuboid twinScene node patches keyed by layer id", () => {
    const embNode = makeBoxNode("emb-1", { position: [0, 0, 0], opacity: 1 })
    const embLayer = makeEmbeddedLayer("twin-slot-1", [embNode])
    const prev: TwinDocumentInput = {
      mode: "preview",
      activeBoard: {
        id: "board-2d",
        name: "看板",
        scene: {
          view: "board",
          background: "#020617",
          cuboids: [embLayer],
        },
      },
    }
    const nextLayer: EditableLayer = {
      ...embLayer,
      twinScene: {
        ...embLayer.twinScene!,
        nodes: [{ ...embNode, position: [3, 1.5, -2], opacity: 0.4 }],
      },
    }
    const next: TwinDocumentInput = {
      ...prev,
      activeBoard: {
        ...prev.activeBoard,
        scene: {
          ...prev.activeBoard.scene,
          cuboids: [nextLayer],
        },
      },
    }

    assert.deepEqual(extractTwin3dLivePatches(prev, next), [
      {
        slotId: "twin-slot-1",
        patches: [{ nodeId: "emb-1", position: [3, 1.5, -2], opacity: 0.4 }],
      },
    ])
  })

  it("returns null for non-patchable structural, material, prop, camera, selection, or spotlight changes", () => {
    const n1 = makeBoxNode("n1")
    const spot1 = makeBoxNode("spot-1", { kind: "spotLight", props: { target: [0, 0, 0] } })
    const base = makeTopLevel3dDoc([n1, spot1])

    assert.equal(extractTwin3dLivePatches(base, { ...base, selectedIds: ["n1"] }), null)
    assert.equal(
      extractTwin3dLivePatches(
        base,
        withPatchedTopLevelNodes(base, [{ ...n1, materialId: "mat-2" }, spot1]),
      ),
      null,
    )
    assert.equal(
      extractTwin3dLivePatches(
        base,
        withPatchedTopLevelNodes(base, [{ ...n1, props: { shape: "sphere" } }, spot1]),
      ),
      null,
    )
    assert.equal(
      extractTwin3dLivePatches(
        base,
        withPatchedTopLevelNodes(base, [n1, spot1], {
          camera: { position: [20, 8, 12], target: [0, 0, 0] },
        }),
      ),
      null,
    )
    assert.equal(
      extractTwin3dLivePatches(base, withPatchedTopLevelNodes(base, [n1])),
      null,
    )
    assert.equal(
      extractTwin3dLivePatches(
        base,
        withPatchedTopLevelNodes(base, [n1, { ...spot1, position: [2, 5, 0] }]),
      ),
      null,
    )
    assert.equal(
      extractTwin3dLivePatches(
        base,
        withPatchedTopLevelNodes(base, [{ ...n1, position: [Number.NaN, 0, 0] }, spot1]),
      ),
      null,
    )
  })

  it("routes TwinCanvasHost update/tryPatch3dDocument through patch_3d_nodes and falls back cleanly", () => {
    withDomStub(() => {
      const hostProto = TwinCanvasHost.prototype as unknown as {
        init: (...args: unknown[]) => Promise<void>
      }
      const origInit = hostProto.init
      hostProto.init = async () => {}

      const n1 = makeBoxNode("n1")
      const doc0 = makeTopLevel3dDoc([n1])
      const host = new TwinCanvasHost(
        makeMockEl() as unknown as HTMLCanvasElement,
        doc0,
        () => {},
      )
      const fullUpdateCalls: number[] = []
      const patchCalls: Array<{
        slotId: string
        nodeIds: string[]
        flags: number[]
        values: number[]
      }> = []
      let nextPatchResult: number | null = null

      hostProto.init = origInit
      ;(
        host as unknown as {
          instance: {
            update_document: (s: Uint8Array) => void
            patch_3d_nodes: (
              slotId: string,
              nodeIds: string[],
              flags: Uint32Array,
              values: Float32Array,
            ) => number
            free: () => void
          }
        }
      ).instance = {
        update_document(s: Uint8Array) {
          fullUpdateCalls.push(s.byteLength)
        },
        patch_3d_nodes(slotId: string, nodeIds: string[], flags: Uint32Array, values: Float32Array) {
          patchCalls.push({
            slotId,
            nodeIds: [...nodeIds],
            flags: Array.from(flags),
            values: Array.from(values),
          })
          return nextPatchResult ?? nodeIds.length
        },
        free() {},
      }

      try {
        // First update serializes baseline document.
        host.update(doc0)
        assert.equal(fullUpdateCalls.length, 1)
        assert.equal(patchCalls.length, 0)

        // Transform-only update via host.update skips update_document and calls patch_3d_nodes.
        const n1Moved: TwinSceneNode = {
          ...n1,
          position: [9, 3, -4],
          visible: false,
          opacity: 0.5,
        }
        const doc1 = withPatchedTopLevelNodes(doc0, [n1Moved])
        host.update(doc1)
        assert.equal(fullUpdateCalls.length, 1)
        assert.equal(patchCalls.length, 1)
        assert.equal(patchCalls[0]!.slotId, "")
        assert.deepEqual(patchCalls[0]!.nodeIds, ["n1"])
        assert.equal(patchCalls[0]!.values[0], 9)
        assert.equal(patchCalls[0]!.values[1], 3)
        assert.equal(patchCalls[0]!.values[2], -4)
        assert.equal(patchCalls[0]!.values[9], 0.5)

        // tryPatch3dDocument also patches in-place with zero update_document.
        const n1Step2: TwinSceneNode = { ...n1Moved, position: [10, 3, -4] }
        const doc2 = withPatchedTopLevelNodes(doc1, [n1Step2])
        assert.equal(host.tryPatch3dDocument(doc2), true)
        assert.equal(fullUpdateCalls.length, 1)
        assert.equal(patchCalls.length, 2)

        // Partial WASM apply falls back to full update_document.
        nextPatchResult = 0
        const doc3 = withPatchedTopLevelNodes(doc2, [{ ...n1Step2, position: [11, 3, -4] }])
        assert.equal(host.tryPatch3dDocument(doc3), false)
        host.update(doc3)
        assert.equal(fullUpdateCalls.length, 2)
        nextPatchResult = null

        // Direct imperative patch3dNodes invalidates cached input so next host.update resyncs.
        assert.equal(host.patch3dNodes("", [{ nodeId: "n1", position: [99, 0, 0] }]), 1)
        host.update(doc3)
        assert.equal(fullUpdateCalls.length, 3)
      } finally {
        hostProto.init = origInit
        host.dispose()
      }
    })
  })
})
