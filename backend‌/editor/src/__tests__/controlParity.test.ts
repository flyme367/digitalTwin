import assert from "node:assert/strict"
import fs from "node:fs"
import path from "node:path"
import { describe, it } from "node:test"
import { fileURLToPath } from "node:url"
import { ByteBuffer } from "flatbuffers"

import {
  allControlEntries,
  controlDocLinkForWidgetType,
  controlEntryToKitCatalogEntry,
  darkControlEntries,
  lightControlEntries,
  type ControlReferenceEntry,
} from "@/controls/referenceCatalog"
import {
  CONTROL_INTERACTION_SPECS,
  controlActionsForWidgetType,
  controlTriggersForWidgetType,
} from "@/controls/controlInteractions"
import { controlCatalog } from "@/controls/catalog"
import { importKitToLayers } from "@/kits/importer"
import { kitAssetUrl } from "@/kits/catalog"
import {
  kitComponentMeta,
  kitOptionGroupsFor,
  kitPieceOptionDefinitionsFor,
} from "@/kits/optionSchema"
import { KitKind, KitSnapshot } from "@/kits/protocol/kit"
import { applyKitOptionPatch, handleKitLayerClick } from "@/kits/runtime"
import type { ReferenceKitWidget } from "@/kits/types"
import { encodeKitSnapshot } from "@/kits/wire"
import { CONTROL_PRESETS, DEFAULT_BOARD_SETTINGS, type EditableLayer } from "@/lib/editorTypes"
import type { ProjectBoard } from "@/lib/projects"
import { compilePublishedProject, decodePublishedProject } from "@/lib/publishedProject"
import { serializeCanvasDocument } from "@/lib/twinRenderer"

const HERE = path.dirname(fileURLToPath(import.meta.url))
const REPO_ROOT = path.resolve(HERE, "../../../..")
const BACKEND_ROOT = path.join(REPO_ROOT, "backend\u200c")
const KITS_ROOT = path.join(BACKEND_ROOT, "kits")

function readControlTemplate(entry: ControlReferenceEntry): ReferenceKitWidget {
  const url = kitAssetUrl(entry.template)
  assert.ok(url.startsWith("/kits/"), `Expected /kits/ template URL for ${entry.id}, got ${url}`)
  const diskPath = path.join(KITS_ROOT, url.slice("/kits/".length))
  assert.ok(fs.existsSync(diskPath), `Missing template file on disk: ${diskPath}`)
  return JSON.parse(fs.readFileSync(diskPath, "utf8")) as ReferenceKitWidget
}

function collectResourceUrls(value: unknown, out: Set<string>): void {
  if (typeof value === "string") {
    if (value.startsWith("/kits/") || value.startsWith("kits/") || value.startsWith("./kits/")) {
      out.add(value)
    }
    return
  }
  if (Array.isArray(value)) {
    for (const item of value) collectResourceUrls(item, out)
    return
  }
  if (value && typeof value === "object") {
    for (const val of Object.values(value)) collectResourceUrls(val, out)
  }
}

function readMagic(bytes: Uint8Array): string {
  assert.ok(bytes.byteLength >= 8)
  return String.fromCharCode(bytes[4] ?? 0, bytes[5] ?? 0, bytes[6] ?? 0, bytes[7] ?? 0)
}

function assertLayerBounds(layers: readonly EditableLayer[], label: string): void {
  assert.ok(layers.length > 0 && layers.length <= 512, `${label}: invalid layer count ${layers.length}`)
  for (const layer of layers) {
    assert.ok(layer.center.every((n) => Number.isFinite(n)), `${label}: non-finite center`)
    assert.ok(layer.size.every((n) => Number.isFinite(n) && n > 0), `${label}: invalid size`)
    assert.ok(layer.color.every((n) => Number.isFinite(n) && n >= 0 && n <= 1), `${label}: invalid color`)
  }
}

describe("Shanhaibi 1:1 Control Parity", () => {
  it("contains exact 29 dark controls and 10 light controls with thumbnails, templates & assets on disk", () => {
    assert.equal(darkControlEntries.length, 29, "Shanhaibi dark 默认控件 count")
    assert.equal(lightControlEntries.length, 10, "Shanhaibi light 默认控件 count")
    assert.equal(allControlEntries.length, 39)
    assert.equal(controlCatalog.length, 29, "controlCatalog should cover all 29 kinds including aiChat")

    const darkPresets = CONTROL_PRESETS.filter((p) => p.themes?.includes("dark"))
    const lightPresets = CONTROL_PRESETS.filter((p) => p.themes?.includes("light"))
    assert.equal(darkPresets.length, 29, "Dark CONTROL_PRESETS count")
    assert.equal(lightPresets.length, 10, "Light CONTROL_PRESETS count")
    assert.ok(darkPresets.some((p) => p.id === "control-select"), "Preserves legacy control-select ID")
    assert.ok(darkPresets.some((p) => p.id === "control-button"), "Preserves legacy control-button ID")
    assert.ok(darkPresets.some((p) => p.id === "control-switch"), "Preserves legacy control-switch ID")
    assert.ok(darkPresets.some((p) => p.controlKind === "aiChat"), "Includes new 鲸AI preset")

    const referencedAssets = new Set<string>()
    for (const entry of allControlEntries) {
      const thumbUrl = kitAssetUrl(entry.thumbnail)
      assert.ok(thumbUrl.startsWith("/kits/controls/thumbs/"), `Unexpected thumb path for ${entry.id}: ${thumbUrl}`)
      const thumbDisk = path.join(KITS_ROOT, thumbUrl.slice("/kits/".length))
      assert.ok(fs.existsSync(thumbDisk), `Missing thumbnail file: ${thumbDisk}`)
      assert.ok(fs.statSync(thumbDisk).size > 200, `Thumbnail looks empty: ${thumbDisk}`)

      const tpl = readControlTemplate(entry)
      collectResourceUrls(tpl, referencedAssets)
    }

    assert.ok(referencedAssets.size >= 40, `Expected >=40 embedded control assets, got ${referencedAssets.size}`)
    for (const rawUrl of referencedAssets) {
      const url = kitAssetUrl(rawUrl)
      const assetDisk = path.join(KITS_ROOT, url.slice("/kits/".length))
      assert.ok(fs.existsSync(assetDisk), `Missing referenced asset on disk: ${assetDisk}`)
    }
  })

  it("provides full Shanhaibi option schemas, interactions, doc links and piece trees for every control", () => {
    for (const entry of allControlEntries) {
      const groups = kitOptionGroupsFor(entry.widgetType)
      assert.ok(
        groups.length > 0 || entry.widgetType === "widget.map.gis2d",
        `${entry.id} (${entry.widgetType}) must have non-empty inspector option groups`,
      )

      const triggers = controlTriggersForWidgetType(entry.widgetType)
      const actions = controlActionsForWidgetType(entry.widgetType)
      assert.ok(
        CONTROL_INTERACTION_SPECS[entry.widgetType],
        `${entry.id} (${entry.widgetType}) missing CONTROL_INTERACTION_SPECS`,
      )
      assert.ok(triggers.length > 0, `${entry.id} (${entry.widgetType}) must expose triggers`)
      assert.ok(Array.isArray(actions), `${entry.id} (${entry.widgetType}) must expose actions`)

      const meta = kitComponentMeta(entry.widgetType)
      const docLink = controlDocLinkForWidgetType(entry.widgetType)
      assert.ok(meta.name.length > 0, `${entry.id} (${entry.widgetType}) must have component name`)
      assert.equal(meta.manualUrl, "", `${entry.id} (${entry.widgetType}) manualUrl must be empty`)
      assert.equal(docLink, "", `${entry.id} (${entry.widgetType}) docLink must be empty`)
    }

    // Verify 二维孪生 piece definitions exist
    const mapDefs = kitPieceOptionDefinitionsFor("map")
    const imgLayerDefs = kitPieceOptionDefinitionsFor("bottomImaLayer")
    assert.ok(mapDefs.length > 0, "二维孪生 map piece schema missing")
    assert.ok(imgLayerDefs.length > 0, "二维孪生 bottomImaLayer piece schema missing")
  })

  it("imports all 39 control templates within bounds and encodes valid DTKT snapshots", () => {
    const seenKinds = new Set<KitKind>()
    for (const entry of allControlEntries) {
      const tpl = readControlTemplate(entry)
      const layers = importKitToLayers(controlEntryToKitCatalogEntry(entry), tpl, {
        boardWidthPx: 1920,
        boardHeightPx: 1080,
      })
      assertLayerBounds(layers, entry.id)

      const rootLayer = layers[0]!
      const encoded = encodeKitSnapshot(rootLayer)
      assert.ok(encoded, `${entry.id} (${entry.widgetType}) failed to encode DTKT snapshot`)
      assert.equal(readMagic(encoded.snapshot), "DTKT")
      const decoded = KitSnapshot.getRootAsKitSnapshot(new ByteBuffer(encoded.snapshot))
      seenKinds.add(decoded.kind())
    }

    const expectedNewKinds: KitKind[] = [
      KitKind.Dropdown,
      KitKind.Search,
      KitKind.ProgressBar,
      KitKind.Iframe,
      KitKind.Clock,
      KitKind.Calendar,
      KitKind.Timing,
      KitKind.TimeScale,
      KitKind.TimeSelect,
      KitKind.TimeRange,
      KitKind.AiChat,
      KitKind.Gis2d,
      KitKind.Checkbox,
      KitKind.Input,
      KitKind.Switch,
      KitKind.NumberSlider,
      KitKind.TimeSlider,
      KitKind.ColorPicker,
      KitKind.Upload,
      KitKind.Tree,
    ]
    for (const kind of expectedNewKinds) {
      assert.ok(seenKinds.has(kind), `Expected KitKind.${KitKind[kind]} to be produced by control templates`)
    }
  })

  it("handles interactive clicks and live option patches across control types", () => {
    const importByKind = (kind: string) => {
      const entry = darkControlEntries.find((e) => e.controlKind === kind)
      assert.ok(entry, `Control kind ${kind} not found`)
      return importKitToLayers(controlEntryToKitCatalogEntry(entry), readControlTemplate(entry), {
        boardWidthPx: 1920,
        boardHeightPx: 1080,
      })
    }

    // Switch toggle
    const switchLayers = importByKind("switch")
    const swRoot = switchLayers[0]!
    const swOv1 = handleKitLayerClick(switchLayers, swRoot.id, {}, "toggle")
    assert.equal(swOv1.selectedByLayerId?.[swRoot.id], true)
    const swOv2 = handleKitLayerClick(switchLayers, swRoot.id, swOv1, "toggle")
    assert.equal(swOv2.selectedByLayerId?.[swRoot.id], false)

    // Checkbox toggle
    const cbLayers = importByKind("checkbox")
    const cbRoot = cbLayers[0]!
    const cbOv1 = handleKitLayerClick(cbLayers, cbRoot.id, {}, "toggle")
    assert.equal(cbOv1.selectedByLayerId?.[cbRoot.id], true)

    // Dropdown selection
    const ddLayers = importByKind("dropdown")
    const ddRoot = ddLayers[0]!
    const ddOv = handleKitLayerClick(ddLayers, ddRoot.id, {}, "item:1")
    assert.equal(ddOv.activeIndexByLayerId?.[ddRoot.id], 1)

    // Tree selection
    const treeLayers = importByKind("tree")
    const treeRoot = treeLayers[0]!
    const treeOv = handleKitLayerClick(treeLayers, treeRoot.id, {}, "item:2")
    assert.equal(treeOv.activeIndexByLayerId?.[treeRoot.id], 2)

    // Option patch re-encodes cleanly (changing switch opened & text)
    const patchedSwitch = applyKitOptionPatch(swRoot, { opened: true, text: "已开启" })
    const patchedSnap = encodeKitSnapshot(patchedSwitch)
    assert.ok(patchedSnap)
    const decodedSw = KitSnapshot.getRootAsKitSnapshot(new ByteBuffer(patchedSnap.snapshot))
    assert.equal(decodedSw.checked(), true)
    assert.equal(decodedSw.text(), "已开启")
  })

  it("serializes and publishes boards containing all 29 dark and all 10 light controls", async () => {
    const buildBoard = (id: string, name: string, entries: ControlReferenceEntry[]): ProjectBoard => {
      const cuboids: EditableLayer[] = []
      for (const entry of entries) {
        const layers = importKitToLayers(
          controlEntryToKitCatalogEntry(entry),
          readControlTemplate(entry),
          {
            boardWidthPx: 1920,
            boardHeightPx: 1080,
          },
        )
        cuboids.push(...layers)
      }
      assertLayerBounds(cuboids, id)
      return {
        id,
        name,
        scene: {
          view: "board",
          background: "#0b111a",
          cuboids,
          settings: {
            ...DEFAULT_BOARD_SETTINGS,
            widthPx: 1920,
            heightPx: 1080,
          },
        },
      }
    }

    const darkBoard = buildBoard("board-dark-controls", "深色控件全集", darkControlEntries)
    const lightBoard = buildBoard("board-light-controls", "浅色控件全集", lightControlEntries)

    const docWire = serializeCanvasDocument({
      mode: "preview",
      activeBoard: darkBoard,
      selectedIds: [],
      theme: "dark",
    })
    assert.equal(readMagic(docWire.snapshot), "DTCD")
    assert.ok(docWire.mediaUrls.size >= 15, "Expected embedded control textures to be registered in mediaUrls")

    const blob = compilePublishedProject({
      id: "00000000-0000-4000-8000-000000000101",
      name: "山海鲸控件1:1测试",
      kind: "project",
      folderId: null,
      tags: [],
      templateId: null,
      scene: darkBoard.scene,
      boards: [darkBoard, lightBoard],
      draftRevision: null,
      publishedHash: null,
      createdAt: "",
      updatedAt: "",
      publishedSlug: null,
    })
    const buf = await blob.arrayBuffer()
    assert.equal(readMagic(new Uint8Array(buf)), "DTPJ")
    const decoded = decodePublishedProject(buf)
    assert.equal(decoded.boards?.length, 2)
  })
})
