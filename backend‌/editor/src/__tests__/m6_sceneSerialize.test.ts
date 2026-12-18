import assert from "node:assert/strict"
import { describe, it } from "node:test"
import { ByteBuffer } from "flatbuffers"

import { serializeSceneData } from "@/components/SceneEditor"
import { DEFAULT_BOARD_SETTINGS, type EditableScene } from "@/lib/editorTypes"
import { CanvasDocumentSnapshot } from "@/lib/generated/canvas-document/canvas_document"
import { compilePublishedProjectBytes, decodePublishedProject } from "@/lib/publishedProject"
import { serializeCanvasDocument } from "@/lib/twinRenderer"

describe("M6 T1-02-06: SceneEditor serializeSceneData 3D wrapper persistence", () => {
  it("preserves rotateX, rotateY, coverDataUrl, opacity, borderWidth, and widgetConfig across save & DTPJ/DTCD roundtrip", () => {
    const cover = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg=="
    const editable: EditableScene = {
      view: "board",
      background: "#1c222a",
      cuboids: [
        {
          id: "whaletwin-1",
          name: "鲸孪生场景",
          category: "3d",
          presetId: "3d-whaletwin",
          center: [0, 0, 0],
          size: [16, 1, 9],
          color: [0, 0.54, 1],
          opacity: 0.7,
          borderWidth: 4,
          rotateX: 12,
          rotateY: -8,
          coverDataUrl: cover,
          widgetConfig: {
            mouseThrough: true,
            shouldLoad: false,
            coverDataUrl: cover,
          },
          twinScene: {
            view: "scene",
            camera: { position: [10, 8, 12], target: [0, 0, 0] },
            background: "#131820",
            cuboids: [
              {
                id: "sub-cube",
                name: "子节点",
                center: [1, 0.5, 2],
                size: [1, 1, 1],
                color: [0.2, 0.6, 0.9],
                rotateX: 5,
                rotateY: -3,
              },
            ],
          },
        },
        {
          id: "whaletwin-defaults",
          name: "默认属性",
          category: "3d",
          presetId: "3d-whaletwin",
          center: [2, 0, 1],
          size: [4, 1, 3],
          color: [0, 0.54, 1],
          opacity: 1,
          borderWidth: 0,
          rotateX: 0,
          rotateY: 0,
          coverDataUrl: "",
        },
      ],
    }

    const serialized = serializeSceneData(editable, DEFAULT_BOARD_SETTINGS)
    assert.equal(serialized.cuboids?.length, 2)

    const primary = serialized.cuboids![0]
    assert.equal(primary.rotateX, 12)
    assert.equal(primary.rotateY, -8)
    assert.equal(primary.coverDataUrl, cover)
    assert.equal(primary.opacity, 0.7)
    assert.equal(primary.borderWidth, 4)
    assert.equal(primary.widgetConfig?.mouseThrough, true)
    assert.equal(primary.widgetConfig?.shouldLoad, false)
    assert.equal(primary.widgetConfig?.coverDataUrl, cover)
    assert.equal(primary.twinScene?.cuboids?.[0]?.rotateX, 5)
    assert.equal(primary.twinScene?.cuboids?.[0]?.rotateY, -3)

    const defaults = serialized.cuboids![1]
    assert.equal("rotateX" in defaults, false)
    assert.equal("rotateY" in defaults, false)
    assert.equal("coverDataUrl" in defaults, false)

    // Full DTPJ save/reload roundtrip
    const dtpjBytes = compilePublishedProjectBytes({
      id: "11111111-1111-4111-8111-111111111111",
      name: "3D外壳持久化测试",
      kind: "project",
      folderId: null,
      tags: [],
      templateId: null,
      scene: serialized,
      boards: [
        {
          id: "22222222-2222-4222-8222-222222222222",
          name: "主看板",
          scene: serialized,
        },
      ],
      draftRevision: "rev-t1-02-06",
      publishedHash: null,
      publishedSlug: null,
      createdAt: "",
      updatedAt: "",
      mode: "editor",
    })

    const decoded = decodePublishedProject(dtpjBytes.slice().buffer as ArrayBuffer)
    const reloadedLayer = decoded.boards?.[0]?.scene.cuboids?.[0]
    assert.ok(reloadedLayer)
    assert.equal(reloadedLayer.rotateX, 12)
    assert.equal(reloadedLayer.rotateY, -8)
    assert.equal(reloadedLayer.coverDataUrl, cover)
    assert.equal(reloadedLayer.opacity, 0.7)
    assert.equal(reloadedLayer.borderWidth, 4)
    assert.equal(reloadedLayer.widgetConfig?.mouseThrough, true)
    assert.equal(reloadedLayer.widgetConfig?.shouldLoad, false)
    assert.equal(reloadedLayer.widgetConfig?.coverDataUrl, cover)

    // DTCD wire encoding check
    const { snapshot, mediaUrls } = serializeCanvasDocument({
      mode: "published",
      activeRole: "board",
      activeBoard: {
        id: "22222222-2222-4222-8222-222222222222",
        name: "主看板",
        scene: {
          ...serialized,
          cuboids: [reloadedLayer],
        },
        settings: DEFAULT_BOARD_SETTINGS,
      },
      showGrid: false,
      showRulers: false,
      zoom: "fit",
    })
    assert.equal(mediaUrls.get(cover), cover)
    const doc = CanvasDocumentSnapshot.getRootAsCanvasDocumentSnapshot(new ByteBuffer(snapshot))
    const dtcdLayer = doc.activeBoard()?.layers(0)
    assert.ok(dtcdLayer)
    assert.equal(dtcdLayer.style()?.rotateXDeg(), 12)
    assert.equal(dtcdLayer.style()?.rotateYDeg(), -8)
    assert.ok(Math.abs((dtcdLayer.style()?.opacity() ?? 0) - 0.7) < 1e-4)
    assert.equal(dtcdLayer.style()?.borderWidth(), 4)
    assert.equal(dtcdLayer.widgetConfig()?.mouseThrough(), true)
    assert.equal(dtcdLayer.widgetConfig()?.shouldLoad(), false)
    assert.equal(dtcdLayer.widgetConfig()?.coverMediaKey(), cover)
  })
})
