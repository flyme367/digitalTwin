import assert from "node:assert/strict"
import fs from "node:fs"
import path from "node:path"
import { describe, it } from "node:test"
import { fileURLToPath } from "node:url"
import { ByteBuffer } from "flatbuffers"
import React from "react"
import { renderToStaticMarkup } from "react-dom/server"

import { KitConfigPanel, KitOptionRow } from "@/components/inspector/KitConfigPanel"
import { TooltipProvider } from "@/components/ui/tooltip"
import { kitOptionDefinitionsFor } from "@/kits/optionSchema"
import {
  columnTextFontFamilies,
  columnTextFontFamilyOption,
} from "@/vendor/data-wind/data/columnChart"

import {
  COMPONENT_SUBCATEGORIES,
  type EditableLayer,
} from "@/lib/editorTypes"
import {
  SUITE_KIT_CATALOG,
  SUITE_KIT_FAMILIES,
  WASTEWATER_TOPOLOGY_KITS,
} from "@/components/ComponentRail"
import { AxisValueFormat, ChartSnapshot, LegendPosition } from "@/charts/protocol/chart"
import { encodeChartSnapshot } from "@/charts/wire"
import { CanvasDocumentSnapshot } from "@/lib/generated/canvas-document/canvas_document"
import { PublishedProject } from "@/lib/generated/published-project/published_project"
import { cloneLayersForPaste, resolveCanvasGroupSelection } from "@/lib/layerGroups"
import type { ProjectBoard } from "@/lib/projects"
import { compilePublishedProject, decodePublishedProject } from "@/lib/publishedProject"
import { serializeCanvasDocument } from "@/lib/twinRenderer"
import {
  countMatchingKits,
  filterKitEntries,
  kitAssetUrl,
  kitById,
  kitCatalog,
  kitFamilies,
  lightKitFamily,
  loadKitTemplate,
} from "@/kits/catalog"
import { importKitToLayers } from "@/kits/importer"
import { kitPieceAt } from "@/kits/optionSchema"
import {
  createConnectedPipeLayer,
  findPipesConnectedToLayer,
  getPipeEndpoints,
  isEquipment25dLayer,
  isPipeFlowLayer,
  syncConnectedPipeBounds,
} from "@/kits/pipeConnect"
import {
  KitAlign,
  KitImageFit,
  KitKind,
  KitShapeKind,
  KitSnapshot,
  KitVAlign,
} from "@/kits/protocol/kit"
import {
  applyKitOptionPatch,
  applyKitPieceOptionPatch,
  applyKitRuntimeToLayers,
  collectKitAncestorChain,
  collectKitDescendantIds,
  handleKitLayerClick,
  resolveKitParentLayerId,
  resolveKitStateLayer,
} from "@/kits/runtime"
import type { KitCatalogEntry, ReferenceKitWidget } from "@/kits/types"
import { encodeKitSnapshot } from "@/kits/wire"
import { starBluePulseKitId } from "@/vendor/data-wind/data/bubbleBars"

const HERE = path.dirname(fileURLToPath(import.meta.url))
const REPO_ROOT = path.resolve(HERE, "../../../..")
const BACKEND_ROOT = path.join(REPO_ROOT, "backend\u200c")
const KITS_ROOT = path.join(BACKEND_ROOT, "kits")

const HEX6_RE = /^#[0-9a-f]{6}$/i
const MAX_DTCD_BYTES = 16 * 1024 * 1024
const MAX_DTPJ_BYTES = 30 * 1024 * 1024

function readTemplateFromDisk(entry: KitCatalogEntry): ReferenceKitWidget {
  const url = kitAssetUrl(entry.template)
  assert.ok(url.startsWith("/kits/"), `Expected /kits/ template path for ${entry.id}, got ${url}`)
  const rel = url.slice("/kits/".length)
  const filePath = path.join(KITS_ROOT, rel)
  return JSON.parse(fs.readFileSync(filePath, "utf8")) as ReferenceKitWidget
}

function readMagic(bytes: Uint8Array): string {
  assert.ok(bytes.byteLength >= 8, `Expected >= 8 bytes, got ${bytes.byteLength}`)
  return String.fromCharCode(bytes[4] ?? 0, bytes[5] ?? 0, bytes[6] ?? 0, bytes[7] ?? 0)
}

function assertSceneRsBounds(layers: readonly EditableLayer[], contextLabel: string): void {
  assert.ok(
    layers.length <= 512,
    `${contextLabel}: cuboids.length ${layers.length} exceeds scene.rs limit 512`,
  )
  for (let i = 0; i < layers.length; i++) {
    const layer = layers[i]
    const prefix = `${contextLabel}[${i}:${layer.id}:${layer.kit?.widgetType ?? layer.category ?? "?"}]`

    assert.equal(layer.center.length, 3, `${prefix}: center must have 3 axes`)
    for (const axis of layer.center) {
      assert.ok(
        Number.isFinite(axis) && axis >= -10_000 && axis <= 10_000,
        `${prefix}: center axis out of [-10000, 10000]: ${axis}`,
      )
    }

    assert.equal(layer.size.length, 3, `${prefix}: size must have 3 axes`)
    for (const axis of layer.size) {
      assert.ok(
        Number.isFinite(axis) && axis > 0 && axis <= 10_000,
        `${prefix}: size axis out of (0, 10000]: ${axis}`,
      )
    }

    assert.equal(layer.color.length, 3, `${prefix}: color must have 3 channels`)
    for (const channel of layer.color) {
      assert.ok(
        Number.isFinite(channel) && channel >= 0 && channel <= 1,
        `${prefix}: color channel out of [0, 1]: ${channel}`,
      )
    }

    if (layer.borderColor !== undefined) {
      assert.ok(
        typeof layer.borderColor === "string" && HEX6_RE.test(layer.borderColor),
        `${prefix}: borderColor must be 6-hex #rrggbb or undefined, got ${String(layer.borderColor)}`,
      )
    }
    if (layer.panelBackground !== undefined) {
      assert.ok(
        typeof layer.panelBackground === "string" && HEX6_RE.test(layer.panelBackground),
        `${prefix}: panelBackground must be 6-hex #rrggbb or undefined, got ${String(layer.panelBackground)}`,
      )
    }
    if (layer.opacity !== undefined) {
      assert.ok(
        Number.isFinite(layer.opacity) && layer.opacity >= 0 && layer.opacity <= 1,
        `${prefix}: opacity out of [0, 1]: ${layer.opacity}`,
      )
    }
    if (layer.rotation !== undefined) {
      assert.ok(
        Number.isFinite(layer.rotation) && layer.rotation >= -360 && layer.rotation <= 360,
        `${prefix}: rotation out of [-360, 360]: ${layer.rotation}`,
      )
    }
    if (layer.borderRadius !== undefined) {
      assert.ok(
        Number.isFinite(layer.borderRadius) && layer.borderRadius >= 0 && layer.borderRadius <= 200,
        `${prefix}: borderRadius out of [0, 200]: ${layer.borderRadius}`,
      )
    }
    if (layer.borderWidth !== undefined) {
      assert.ok(
        Number.isFinite(layer.borderWidth) && layer.borderWidth >= 0 && layer.borderWidth <= 24,
        `${prefix}: borderWidth out of [0, 24]: ${layer.borderWidth}`,
      )
    }
  }
}

function mustKit(idOrPrefix: string): KitCatalogEntry {
  const exact = kitById(idOrPrefix)
  if (exact) return exact
  const byPrefix = kitCatalog.find((entry) => entry.id.startsWith(idOrPrefix))
  assert.ok(byPrefix, `Missing kit entry for id/prefix: ${idOrPrefix}`)
  return byPrefix
}

describe("Kit Catalog & On-Disk Asset Parity", () => {
  it("loads all 14 families and 913 entries with valid /kits/thumbs & /kits/templates files on disk", async () => {
    assert.equal(kitFamilies.length, 14)
    assert.equal(kitCatalog.length, 913)
    assert.equal(SUITE_KIT_FAMILIES.length, 13)
    assert.equal(SUITE_KIT_CATALOG.length, 872)
    assert.equal(WASTEWATER_TOPOLOGY_KITS.length, 41)
    assert.deepEqual(COMPONENT_SUBCATEGORIES.topology, [
      "产品研发",
      "入职培训",
      "网络安全",
      "污水厂",
      "钢铁制造",
      "散热器",
      "生产流程图",
    ])
    assert.ok(lightKitFamily, "Missing light kit family")
    assert.equal(lightKitFamily.id, "light")
    assert.equal(lightKitFamily.entries.length, 52)
    assert.equal(countMatchingKits({}, kitCatalog), 913)
    assert.equal(countMatchingKits({}, lightKitFamily.entries), 52)

    assert.equal(kitAssetUrl("./kits/thumbs/a.webp"), "/kits/thumbs/a.webp")
    assert.equal(kitAssetUrl("kits/templates/b.json"), "/kits/templates/b.json")
    assert.equal(kitAssetUrl("/kits/assets/c.webp"), "/kits/assets/c.webp")
    assert.equal(kitAssetUrl("https://cdn.example.com/a.webp"), "https://cdn.example.com/a.webp")

    for (const family of kitFamilies) {
      assert.ok(family.thumbnail.startsWith("/kits/"), `Non-/kits family thumb: ${family.id}`)
      const famThumbPath = path.join(KITS_ROOT, family.thumbnail.slice("/kits/".length))
      assert.ok(fs.existsSync(famThumbPath), `Missing family thumb on disk: ${famThumbPath}`)
    }

    const seenIds = new Set<string>()
    for (const entry of kitCatalog) {
      assert.ok(!seenIds.has(entry.id), `Duplicate kit id: ${entry.id}`)
      seenIds.add(entry.id)
      assert.equal(kitById(entry.id)?.id, entry.id)

      assert.ok(
        entry.thumbnail.startsWith("/kits/thumbs/"),
        `Unexpected thumbnail path for ${entry.id}: ${entry.thumbnail}`,
      )
      assert.ok(
        entry.template.startsWith("/kits/templates/"),
        `Unexpected template path for ${entry.id}: ${entry.template}`,
      )

      const thumbDisk = path.join(KITS_ROOT, entry.thumbnail.slice("/kits/".length))
      const tmplDisk = path.join(KITS_ROOT, entry.template.slice("/kits/".length))
      assert.ok(fs.existsSync(thumbDisk), `Missing thumb file for ${entry.id}: ${thumbDisk}`)
      assert.ok(fs.existsSync(tmplDisk), `Missing template file for ${entry.id}: ${tmplDisk}`)
    }

    assert.equal(
      filterKitEntries({ familyId: "light", category: "全部" }, lightKitFamily.entries).length,
      52,
    )
    const inlinePulse = await loadKitTemplate(starBluePulseKitId)
    assert.equal(inlinePulse.uid, starBluePulseKitId)
    assert.equal(inlinePulse.type, "widget.echarts.column")
  })
})

describe("Kit Importer Coverage & scene.rs Validation Bounds", () => {
  it("imports templates across all 8 categories and all major widgetTypes within scene.rs bounds", () => {
    const requiredCategories = [
      "示例",
      "图表",
      "交互组件",
      "装饰",
      "主视觉",
      "主视觉元素",
      "图标",
      "拓扑图",
    ] as const

    const requiredWidgetTypes = [
      "widget.echarts.",
      "widget.group.panel",
      "widget.group.popup",
      "widget.group.panel-tab",
      "widget.group.list-v2",
      "widget.group.buttons-v2",
      "widget.basic.card-v2",
      "widget.basic.table-v3",
      "widget.basic.button-v2",
      "widget.basic.weather-v2",
      "widget.basic.timer",
      "widget.basic.trend",
      "widget.basic.image",
      "widget.basic.video",
      "widget.3d.city-builder",
      "widget.basic.graphical",
    ] as const

    const selectedEntries = new Map<string, KitCatalogEntry>()

    const pinnedIds = [
      "smart-park-000",
      "free-000",
      "free-002",
      "free-008",
      "star-blue-000",
      "star-blue-023",
      "china-red-002",
      "china-red-030",
      "china-red-038",
      "china-red-084",
      "china-red-090",
      "china-red-091",
      "china-red-094",
      "china-red-097",
      "city-ioc-099",
      "general-000",
      "general-005",
      "spring-blue-058",
      "violet-046-705",
      "violet-049-720",
    ]
    for (const idOrPrefix of pinnedIds) {
      const entry = mustKit(idOrPrefix)
      selectedEntries.set(entry.id, entry)
    }

    for (const cat of requiredCategories) {
      const match = kitCatalog.find(
        (entry) => entry.category === cat || entry.categories?.includes(cat),
      )
      assert.ok(match, `No catalog entry found for category ${cat}`)
      selectedEntries.set(match.id, match)
    }

    for (const wt of requiredWidgetTypes) {
      const match = wt.endsWith(".")
        ? kitCatalog.find((entry) => entry.widgetTypes.some((type) => type.startsWith(wt)))
        : kitCatalog.find((entry) => entry.widgetTypes.includes(wt))
      assert.ok(match, `No catalog entry found for widgetType ${wt}`)
      selectedEntries.set(match.id, match)
    }

    const coveredCategories = new Set<string>()
    const coveredWidgetTypes = new Set<string>()
    let smartParkLayerCount = 0

    for (const entry of selectedEntries.values()) {
      coveredCategories.add(entry.category)
      for (const c of entry.categories ?? []) coveredCategories.add(c)
      for (const wt of entry.widgetTypes) coveredWidgetTypes.add(wt)

      const template = readTemplateFromDisk(entry)
      const layers = importKitToLayers(entry, template, {
        boardWidthPx: 1920,
        boardHeightPx: 1080,
      })
      assert.ok(layers.length > 0, `Expected imported layers for ${entry.id}`)
      assertSceneRsBounds(layers, entry.id)

      for (const layer of layers) {
        if (layer.kit?.widgetType) coveredWidgetTypes.add(layer.kit.widgetType)
      }
      if (entry.id.startsWith("smart-park-000")) {
        smartParkLayerCount = layers.length
      }
    }

    assert.equal(smartParkLayerCount, 240)
    for (const cat of requiredCategories) {
      assert.ok(coveredCategories.has(cat), `Category not covered: ${cat}`)
    }
    for (const wt of requiredWidgetTypes) {
      const hasWt = wt.endsWith(".")
        ? [...coveredWidgetTypes].some((t) => t.startsWith(wt))
        : coveredWidgetTypes.has(wt)
      assert.ok(hasWt, `WidgetType not covered: ${wt}`)
    }
  })
})

describe("DTKT, DTCD, and DTPJ Binary Encoding & Round-Trip", () => {
  it("encodes all 14 KitKinds with DTKT magic, feature fidelity, DTCD kitSnapshot, and DTPJ textures", async () => {
    const fixturePrefixes = [
      "smart-park-000",
      "free-000",
      "free-008",
      "star-blue-000",
      "star-blue-023",
      "china-red-030",
      "china-red-084",
      "china-red-091",
      "china-red-094",
      "china-red-097",
      "city-ioc-099",
      "highway-014",
      "spring-blue-058",
      "violet-046-705",
    ]

    const allImportedLayers: EditableLayer[] = []
    for (const prefix of fixturePrefixes) {
      const entry = mustKit(prefix)
      const layers = importKitToLayers(entry, readTemplateFromDisk(entry), {
        boardWidthPx: 1920,
        boardHeightPx: 1080,
      })
      allImportedLayers.push(...layers)
    }

    const encodedByKind = new Map<
      KitKind,
      { layer: EditableLayer; snapshot: Uint8Array; unpacked: ReturnType<KitSnapshot["unpack"]>; mediaUrls: Map<string, string> }
    >()
    const allMediaUrls = new Map<string, string>()

    let sawNineSlice = false
    let sawLinearGradient = false
    let sawMultiStateButton = false
    let sawWeather = false
    let sawTable = false
    let sawCard = false
    let sawPopup = false
    let sawPanel = false
    let sawGraphical = false
    let sawScene3d = false
    let sawPanelTab = false
    let sawMainVisual = false

    for (const layer of allImportedLayers) {
      const encoded = encodeKitSnapshot(layer)
      if (!encoded) continue

      assert.equal(readMagic(encoded.snapshot), "DTKT", `Bad DTKT magic for ${layer.kit?.widgetType}`)
      const bb = new ByteBuffer(encoded.snapshot)
      assert.equal(KitSnapshot.bufferHasIdentifier(bb), true)
      const unpacked = KitSnapshot.getRootAsKitSnapshot(bb).unpack()

      for (const [k, v] of encoded.mediaUrls) {
        allMediaUrls.set(k, v)
      }
      if (!encodedByKind.has(unpacked.kind)) {
        encodedByKind.set(unpacked.kind, {
          layer,
          snapshot: encoded.snapshot,
          unpacked,
          mediaUrls: encoded.mediaUrls,
        })
      }

      if (unpacked.fill?.bgFit === KitImageFit.NinePatch && unpacked.fill.ninePatch) {
        sawNineSlice = true
      }
      if ((unpacked.fill?.gradientStops.length ?? 0) > 1) {
        sawLinearGradient = true
      }
      if (
        unpacked.kind === KitKind.Button &&
        unpacked.showSelected &&
        unpacked.hoverStyle &&
        unpacked.activeStyle
      ) {
        sawMultiStateButton = true
      }
      if (
        unpacked.kind === KitKind.PanelTab &&
        unpacked.items.length >= 2 &&
        unpacked.hoverStyle &&
        unpacked.activeStyle
      ) {
        sawPanelTab = true
      }
      if (
        unpacked.kind === KitKind.Weather &&
        unpacked.weatherCity &&
        (unpacked.weatherCondition || unpacked.weatherTemp) &&
        unpacked.weatherIconKey
      ) {
        sawWeather = true
      }
      if (unpacked.kind === KitKind.Table && unpacked.tableColumns.length > 0) {
        sawTable = true
      }
      if (unpacked.kind === KitKind.Card && unpacked.value !== null) {
        sawCard = true
      }
      if (unpacked.kind === KitKind.Popup) {
        sawPopup = true
      }
      if (unpacked.kind === KitKind.Panel) {
        sawPanel = true
      }
      if (unpacked.kind === KitKind.Graphical && unpacked.shapeKind === KitShapeKind.Circle) {
        sawGraphical = true
      }
      if (
        unpacked.kind === KitKind.Scene3D &&
        typeof unpacked.fill?.bgImageKey === "string" &&
        unpacked.fill.bgImageKey.startsWith("/kits/")
      ) {
        assert.ok(unpacked.scene3d && unpacked.scene3d.pieces.length > 0, "Expected native scene3d pieces")
        sawScene3d = true
      }
      if (
        unpacked.kind === KitKind.MainVisual &&
        typeof unpacked.mainElementImageKey === "string" &&
        unpacked.mainElementImageKey.startsWith("/kits/assets/")
      ) {
        sawMainVisual = true
      }
    }

    const expectedKinds: KitKind[] = [
      KitKind.Panel,
      KitKind.Popup,
      KitKind.Card,
      KitKind.Button,
      KitKind.ButtonGroup,
      KitKind.PanelTab,
      KitKind.Weather,
      KitKind.Table,
      KitKind.Text,
      KitKind.Trend,
      KitKind.List,
      KitKind.Graphical,
      KitKind.Scene3D,
      KitKind.MainVisual,
    ]
    for (const kind of expectedKinds) {
      assert.ok(encodedByKind.has(kind), `Missing DTKT encoding for KitKind ${kind}`)
    }
    assert.ok(encodedByKind.size >= 14, `Expected >= 14 KitKinds, got ${encodedByKind.size}`)

    assert.equal(sawNineSlice, true, "Expected 9-slice KitImageFit.NinePatch in DTKT fixtures")
    assert.equal(sawLinearGradient, true, "Expected multi-stop linear gradient in DTKT fixtures")
    assert.equal(sawMultiStateButton, true, "Expected multi-state Button in DTKT fixtures")
    assert.equal(sawPanelTab, true, "Expected multi-state PanelTab in DTKT fixtures")
    assert.equal(sawWeather, true, "Expected Weather DTKT fixture")
    assert.equal(sawTable, true, "Expected Table DTKT fixture")
    assert.equal(sawCard, true, "Expected Card DTKT fixture")
    assert.equal(sawPopup, true, "Expected Popup DTKT fixture")
    assert.equal(sawPanel, true, "Expected Panel DTKT fixture")
    assert.equal(sawGraphical, true, "Expected Graphical shape DTKT fixture")
    assert.equal(sawScene3d, true, "Expected Scene3D DTKT fixture with /kits/ cover")
    assert.equal(sawMainVisual, true, "Expected MainVisual DTKT fixture with /kits/assets/ element")

    const kitAssetUrls = [...allMediaUrls.values()].filter((u) => u.startsWith("/kits/"))
    assert.ok(kitAssetUrls.length > 0, "Expected /kits/... mediaUrls populated from DTKT fixtures")

    // Pack DTCD board with smart-park-000 (240 layers) + representative DTKT widgets (<= 512 layers)
    const smartParkLayers = importKitToLayers(
      mustKit("smart-park-000"),
      readTemplateFromDisk(mustKit("smart-park-000")),
      { boardWidthPx: 1920, boardHeightPx: 1080 },
    )
    const extraFixtures = [
      ...importKitToLayers(mustKit("china-red-091"), readTemplateFromDisk(mustKit("china-red-091")), {
        boardWidthPx: 1920,
        boardHeightPx: 1080,
      }),
      ...importKitToLayers(mustKit("china-red-094"), readTemplateFromDisk(mustKit("china-red-094")), {
        boardWidthPx: 1920,
        boardHeightPx: 1080,
      }),
      ...importKitToLayers(mustKit("china-red-097"), readTemplateFromDisk(mustKit("china-red-097")), {
        boardWidthPx: 1920,
        boardHeightPx: 1080,
      }),
      ...importKitToLayers(mustKit("violet-046-705"), readTemplateFromDisk(mustKit("violet-046-705")), {
        boardWidthPx: 1920,
        boardHeightPx: 1080,
      }),
      ...importKitToLayers(mustKit("city-ioc-099"), readTemplateFromDisk(mustKit("city-ioc-099")), {
        boardWidthPx: 1920,
        boardHeightPx: 1080,
      }),
    ]
    const combinedLayers = [...smartParkLayers, ...extraFixtures]
    assert.ok(combinedLayers.length <= 512, `Combined layers ${combinedLayers.length} > 512`)
    assertSceneRsBounds(combinedLayers, "combined-dtcd-dtpj")

    const boardId = "11111111-1111-4111-8111-111111111111"
    const board: ProjectBoard = {
      id: boardId,
      name: "智慧套件压测看板",
      scene: {
        view: "board",
        background: "#0b1120",
        cuboids: combinedLayers,
      },
    }

    const dtcd = serializeCanvasDocument({
      mode: "published",
      activeRole: "board",
      activeBoard: board,
      showGrid: false,
      showRulers: false,
      zoom: "fit",
    })
    assert.equal(readMagic(dtcd.snapshot), "DTCD")
    assert.ok(
      dtcd.snapshot.byteLength <= MAX_DTCD_BYTES,
      `DTCD exceeded 16 MB: ${dtcd.snapshot.byteLength}`,
    )

    const unpackedDoc = CanvasDocumentSnapshot.getRootAsCanvasDocumentSnapshot(
      new ByteBuffer(dtcd.snapshot),
    ).unpack()
    const dtktEmbedded = (unpackedDoc.activeBoard?.layers ?? []).filter(
      (l) => Array.isArray(l.kitSnapshot) && l.kitSnapshot.length >= 8,
    )
    assert.ok(dtktEmbedded.length > 0, "Expected CanvasLayer.kitSnapshot blobs in DTCD")
    for (const packedLayer of dtktEmbedded) {
      const blobBytes = Uint8Array.from(packedLayer.kitSnapshot)
      assert.equal(readMagic(blobBytes), "DTKT")
    }
    const dtcdKitUrls = [...dtcd.mediaUrls.values()].filter((u) => u.startsWith("/kits/"))
    assert.ok(dtcdKitUrls.length > 0, "Expected /kits/... mediaUrls in DTCD")

    // Compile DTPJ and verify round-trip
    const blob = compilePublishedProject({
      id: "00000000-0000-4000-8000-000000000099",
      name: "KitRoundTrip",
      kind: "project",
      folderId: null,
      tags: [],
      templateId: null,
      scene: board.scene,
      boards: [board],
      draftRevision: null,
      publishedHash: null,
      createdAt: "",
      publishedSlug: null,
      updatedAt: "",
    })
    const dtpjBuffer = await blob.arrayBuffer()
    const dtpjBytes = new Uint8Array(dtpjBuffer)
    assert.equal(readMagic(dtpjBytes), "DTPJ")
    assert.ok(
      dtpjBytes.byteLength <= MAX_DTPJ_BYTES,
      `DTPJ exceeded 30 MB: ${dtpjBytes.byteLength}`,
    )

    const rawPublished = PublishedProject.getRootAsPublishedProject(new ByteBuffer(dtpjBytes))
    const rawBoard = rawPublished.boards(0)
    assert.ok(rawBoard, "Expected PublishedBoard[0] in DTPJ")
    const rawTextureUrls: string[] = []
    for (let i = 0; i < rawBoard.texturesLength(); i++) {
      const texUrl = rawBoard.textures(i)?.url()
      if (texUrl) rawTextureUrls.push(texUrl)
    }
    assert.ok(
      rawTextureUrls.some((u) => u.startsWith("/kits/")),
      "Expected PublishedBoard.textures to preserve /kits/... URLs",
    )

    const decoded = decodePublishedProject(dtpjBuffer)
    assert.equal(decoded.boards?.length, 1)
    const wire = decoded.wires?.get(boardId)
    assert.ok(wire, "Expected decoded wire for published board")
    assert.equal(readMagic(wire.snapshot), "DTCD")
    assert.ok(
      [...wire.mediaUrls.values()].some((u) => u.startsWith("/kits/")),
      "Expected decoded mediaUrls to preserve /kits/... URLs",
    )
    const decodedCuboids = decoded.boards?.[0]?.scene.cuboids ?? []
    assert.equal(decodedCuboids.length, combinedLayers.length)
    assert.ok(
      decodedCuboids.some((c) => c.kit?.widgetType === "widget.3d.city-builder"),
      "Expected decoded runtime cuboids to preserve kit metadata",
    )
  })

  it("encodes china-red-000 empty-image widget.basic.image layers as DTKT Panel without DTMD mediaSnapshot", () => {
    const entry = mustKit("china-red-000")
    const layers = importKitToLayers(entry, readTemplateFromDisk(entry), {
      boardWidthPx: 1920,
      boardHeightPx: 1080,
    })
    assertSceneRsBounds(layers, entry.id)

    const imageLayers = layers.filter((l) => l.kit?.widgetType === "widget.basic.image")
    assert.equal(imageLayers.length, 18)

    const emptyImageLayerIds = new Set<string>()
    const foregroundImageLayerIds = new Set<string>()
    for (const layer of imageLayers) {
      const encoded = encodeKitSnapshot(layer)
      if (encoded) {
        emptyImageLayerIds.add(layer.id)
        assert.equal(readMagic(encoded.snapshot), "DTKT")
        const unpacked = KitSnapshot.getRootAsKitSnapshot(new ByteBuffer(encoded.snapshot)).unpack()
        assert.equal(unpacked.kind, KitKind.Panel)
        const bgKey = unpacked.fill?.bgImageKey
        assert.ok(
          typeof bgKey === "string" && bgKey.startsWith("/kits/assets/"),
          `Expected /kits/assets/ bgImageKey, got ${String(bgKey)}`,
        )
        assert.equal(encoded.mediaUrls.get(bgKey), bgKey)
      } else {
        foregroundImageLayerIds.add(layer.id)
      }
    }
    assert.equal(emptyImageLayerIds.size, 6)
    assert.equal(foregroundImageLayerIds.size, 12)

    const dtcd = serializeCanvasDocument({
      mode: "published",
      activeRole: "board",
      activeBoard: {
        id: "22222222-2222-4222-8222-222222222222",
        name: "china-red-000",
        scene: { view: "board", cuboids: layers },
      },
      showGrid: false,
      showRulers: false,
      zoom: "fit",
    })
    assert.equal(readMagic(dtcd.snapshot), "DTCD")
    const unpackedDoc = CanvasDocumentSnapshot.getRootAsCanvasDocumentSnapshot(
      new ByteBuffer(dtcd.snapshot),
    ).unpack()
    const packedLayers = unpackedDoc.activeBoard?.layers ?? []

    for (const emptyId of emptyImageLayerIds) {
      const packed = packedLayers.find((l) => l.id === emptyId)
      assert.ok(packed, `Missing DTCD layer for empty-image kit layer ${emptyId}`)
      assert.ok(packed.kitSnapshot.length >= 8, `Expected kitSnapshot on ${emptyId}`)
      assert.equal(readMagic(Uint8Array.from(packed.kitSnapshot)), "DTKT")
      assert.equal(packed.mediaSnapshot.length, 0, `Expected 0 mediaSnapshot on ${emptyId}`)
    }
    for (const fgId of foregroundImageLayerIds) {
      const packed = packedLayers.find((l) => l.id === fgId)
      assert.ok(packed, `Missing DTCD layer for foreground-image kit layer ${fgId}`)
      assert.ok(packed.mediaSnapshot.length >= 8, `Expected mediaSnapshot on ${fgId}`)
      assert.equal(packed.kitSnapshot.length, 0, `Expected 0 kitSnapshot on ${fgId}`)
    }
  })
})

describe("Kit Runtime Patches, States, & Click Interactions", () => {
  it("supports applyKitOptionPatch, applyKitPieceOptionPatch, and resolveKitStateLayer", () => {
    const weatherEntry = mustKit("city-ioc-099")
    const weatherLayers = importKitToLayers(weatherEntry, readTemplateFromDisk(weatherEntry), {
      boardWidthPx: 1920,
      boardHeightPx: 1080,
    })
    const weatherLayer = weatherLayers.find(
      (l) => l.kit?.widgetType === "widget.basic.weather-v2",
    )
    assert.ok(weatherLayer, "Expected weather-v2 layer in city-ioc-099")

    const patchedWeather = applyKitOptionPatch(weatherLayer, { "data-city": 310000 })
    assert.equal(patchedWeather.widgetConfig?.title, "上海市")
    const weatherSnap = encodeKitSnapshot(patchedWeather)
    assert.ok(weatherSnap, "Expected DTKT snapshot for weather-v2")
    const unpackedWeather = KitSnapshot.getRootAsKitSnapshot(
      new ByteBuffer(weatherSnap.snapshot),
    ).unpack()
    assert.equal(unpackedWeather.weatherCity, "上海市")
    assertSceneRsBounds([patchedWeather], "patched-weather")

    const btnEntry = mustKit("china-red-097")
    const btnLayers = importKitToLayers(btnEntry, readTemplateFromDisk(btnEntry), {
      boardWidthPx: 1920,
      boardHeightPx: 1080,
    })
    const btn1 = btnLayers.find((l) => l.kit?.sourceUid === "kshyqqv433vn")!
    const patchedStateBtn = applyKitOptionPatch(btn1, { text: "新状态文本" }, "ilcdz2bus1mh")
    assert.equal(patchedStateBtn.kit?.source.statesOptions?.ilcdz2bus1mh?.text, "新状态文本")

    const cityEntry = mustKit("china-red-084")
    const cityLayers = importKitToLayers(cityEntry, readTemplateFromDisk(cityEntry), {
      boardWidthPx: 1920,
      boardHeightPx: 1080,
    })
    assert.equal(cityLayers.length, 1)
    const cityLayer = cityLayers[0]
    const patchedCity = applyKitPieceOptionPatch(cityLayer, [0, 0], { "ambient-intensity": 1.35 })
    assert.equal(
      kitPieceAt(patchedCity.kit!.source, [0, 0])?.options?.["ambient-intensity"],
      1.35,
    )
    assert.notEqual(
      kitPieceAt(cityLayer.kit!.source, [0, 0])?.options?.["ambient-intensity"],
      1.35,
    )

    const imgEntry = mustKit("china-red-090")
    const imgLayers = importKitToLayers(imgEntry, readTemplateFromDisk(imgEntry), {
      boardWidthPx: 1920,
      boardHeightPx: 1080,
    })
    const imgLayer = imgLayers[0]
    assert.ok(imgLayer.kit?.bgImage?.includes("21a1710082ebdf5d"))
    const defaultImg = resolveKitStateLayer(imgLayer, "")
    assert.equal(defaultImg.kit?.activeStateId, "")
    assert.ok(defaultImg.kit?.bgImage?.includes("4b8b924574283416"))
    const activeImg = resolveKitStateLayer(defaultImg, "w34itijr4fvy")
    assert.equal(activeImg.kit?.activeStateId, "w34itijr4fvy")
    assert.ok(activeImg.kit?.bgImage?.includes("21a1710082ebdf5d"))
  })

  it("handles tab:1, item:1, page:1, toggle, china-red-090 revert, china-red-091 popup, and china-red-097 button-v2 reset", () => {
    // 1. tab:1 on china-red-094 (nested tab descendants follow visibility)
    const tabLayers = importKitToLayers(
      mustKit("china-red-094"),
      readTemplateFromDisk(mustKit("china-red-094")),
      { boardWidthPx: 1920, boardHeightPx: 1080 },
    )
    const tabRoot = tabLayers.find((l) => l.kit?.widgetType === "widget.group.panel-tab")
    assert.ok(tabRoot)
    const initialTabApplied = applyKitRuntimeToLayers(tabLayers, {})
    const tab0Panel = initialTabApplied.find((l) => l.kit?.sourceUid === "8ysphg6c2095")
    const tab1Panel = initialTabApplied.find((l) => l.kit?.sourceUid === "558fxpg6bn6a")
    const tab1Child = initialTabApplied.find((l) => l.kit?.sourceUid === "gsl18b1xrbov")
    assert.equal(tab0Panel?.hidden, false)
    assert.equal(tab1Panel?.hidden, true)
    assert.equal(tab1Child?.hidden, true)

    const tabOv = handleKitLayerClick(tabLayers, tabRoot.id, {}, "tab:1")
    assert.equal(tabOv.tabByLayerId?.[tabRoot.id], 1)
    const afterTabApplied = applyKitRuntimeToLayers(tabLayers, tabOv)
    assert.equal(afterTabApplied.find((l) => l.kit?.sourceUid === "8ysphg6c2095")?.hidden, true)
    assert.equal(afterTabApplied.find((l) => l.kit?.sourceUid === "t8we61wzl59d")?.hidden, true)
    assert.equal(afterTabApplied.find((l) => l.kit?.sourceUid === "558fxpg6bn6a")?.hidden, false)
    assert.equal(afterTabApplied.find((l) => l.kit?.sourceUid === "gsl18b1xrbov")?.hidden, false)

    // 2. item:1 on widget.group.buttons-v2 (free-000)
    const freeLayers = importKitToLayers(
      mustKit("free-000"),
      readTemplateFromDisk(mustKit("free-000")),
      { boardWidthPx: 1920, boardHeightPx: 1080 },
    )
    const buttonsGroup = freeLayers.find((l) => l.kit?.widgetType === "widget.group.buttons-v2")
    assert.ok(buttonsGroup)
    const itemOv = handleKitLayerClick(freeLayers, buttonsGroup.id, {}, "item:1")
    assert.equal(itemOv.activeIndexByLayerId?.[buttonsGroup.id], 1)
    const afterItemApplied = applyKitRuntimeToLayers(freeLayers, itemOv)
    const updatedButtons = afterItemApplied.find((l) => l.id === buttonsGroup.id)
    assert.equal(updatedButtons?.kit?.activeItemIndex, 1)
    assert.equal(updatedButtons?.control?.active, 1)

    // 3. page:1 on china-red-030 (widget.group.list-v2)
    const listLayers = importKitToLayers(
      mustKit("china-red-030"),
      readTemplateFromDisk(mustKit("china-red-030")),
      { boardWidthPx: 1920, boardHeightPx: 1080 },
    )
    const listRoot = listLayers.find((l) => l.kit?.widgetType === "widget.group.list-v2")
    assert.ok(listRoot)
    const pageOv = handleKitLayerClick(listLayers, listRoot.id, {}, "page:1")
    assert.equal(pageOv.pageByLayerId?.[listRoot.id], 1)
    const afterPageApplied = applyKitRuntimeToLayers(listLayers, pageOv)
    const updatedList = afterPageApplied.find((l) => l.id === listRoot.id)!
    assert.equal(updatedList.kit?.activePageIndex, 1)
    const listDtkt = encodeKitSnapshot(updatedList)
    assert.ok(listDtkt)
    assert.equal(
      KitSnapshot.getRootAsKitSnapshot(new ByteBuffer(listDtkt.snapshot)).pageIndex(),
      1,
    )

    // 4. china-red-090 toggle & revert to ""
    const imgLayers = importKitToLayers(
      mustKit("china-red-090"),
      readTemplateFromDisk(mustKit("china-red-090")),
      { boardWidthPx: 1920, boardHeightPx: 1080 },
    )
    const imgId = imgLayers[0].id
    const imgClick1 = handleKitLayerClick(imgLayers, imgId, {})
    assert.equal(imgClick1.stateByLayerId?.[imgId], "")
    const imgAfter1 = applyKitRuntimeToLayers(imgLayers, imgClick1)[0]
    assert.ok(imgAfter1.kit?.bgImage?.includes("4b8b924574283416"))
    const imgClick2 = handleKitLayerClick(imgLayers, imgId, imgClick1)
    assert.equal(imgClick2.stateByLayerId?.[imgId], "w34itijr4fvy")
    const imgAfter2 = applyKitRuntimeToLayers(imgLayers, imgClick2)[0]
    assert.ok(imgAfter2.kit?.bgImage?.includes("21a1710082ebdf5d"))

    // 5. china-red-091 popup open / inside-click keep-open / outside-close
    const popupLayers = importKitToLayers(
      mustKit("china-red-091"),
      readTemplateFromDisk(mustKit("china-red-091")),
      { boardWidthPx: 1920, boardHeightPx: 1080 },
    )
    const popupRoot = popupLayers.find((l) => l.kit?.widgetType === "widget.group.popup")!
    const popupChild = popupLayers.find((l) => l.kit?.parentUid === popupRoot.kit?.sourceUid)!
    const popupTrigger: EditableLayer = {
      id: "popup-trigger",
      name: "弹窗触发器",
      center: [-4, 0, 0],
      size: [1.5, 1, 0.5],
      color: [0.2, 0.5, 0.9],
      category: "control",
      kit: {
        templateId: "trigger-stub",
        widgetType: "widget.basic.button-v2",
        source: { uid: "trigger-uid", type: "widget.basic.button-v2", options: {} },
      },
      interactions: [
        {
          id: "rule-open-popup",
          enabled: true,
          trigger: "click",
          action: "control-popup",
          target: popupRoot.id,
          delayMs: 0,
          actionPayload: "toggle",
        },
      ],
    }
    const popupBoardLayers = [popupTrigger, ...popupLayers]
    const closedInitOv = {
      popupOpenByLayerId: { [popupRoot.id]: false },
      hiddenByLayerId: { [popupRoot.id]: true },
    }
    const openedOv = handleKitLayerClick(popupBoardLayers, popupTrigger.id, closedInitOv, "toggle")
    assert.equal(openedOv.popupOpenByLayerId?.[popupRoot.id], true)
    assert.equal(openedOv.hiddenByLayerId?.[popupRoot.id], false)
    const openedApplied = applyKitRuntimeToLayers(popupBoardLayers, openedOv)
    assert.equal(openedApplied.find((l) => l.id === popupRoot.id)?.hidden, false)
    assert.equal(openedApplied.find((l) => l.id === popupChild.id)?.hidden, false)

    // Clicking descendant inside open popup keeps popup open
    const insideClickOv = handleKitLayerClick(popupBoardLayers, popupChild.id, openedOv)
    assert.equal(insideClickOv.popupOpenByLayerId?.[popupRoot.id], true)
    // Clicking outside closes popup and hides descendants
    const outsideOv = handleKitLayerClick(popupBoardLayers, null, insideClickOv, { outside: true })
    assert.equal(outsideOv.popupOpenByLayerId?.[popupRoot.id], false)
    assert.equal(outsideOv.hiddenByLayerId?.[popupRoot.id], true)
    const closedApplied = applyKitRuntimeToLayers(popupBoardLayers, outsideOv)
    assert.equal(closedApplied.find((l) => l.id === popupRoot.id)?.hidden, true)
    assert.equal(closedApplied.find((l) => l.id === popupChild.id)?.hidden, true)

    // 6. china-red-097 button-v2 toggle + sibling reset + "toggle" command
    const btnLayers = importKitToLayers(
      mustKit("china-red-097"),
      readTemplateFromDisk(mustKit("china-red-097")),
      { boardWidthPx: 1920, boardHeightPx: 1080 },
    )
    const btn1 = btnLayers.find((l) => l.kit?.sourceUid === "kshyqqv433vn")!
    const btn2 = btnLayers.find((l) => l.kit?.sourceUid === "9n6id07dp8hd")!
    const btn3 = btnLayers.find((l) => l.kit?.sourceUid === "cupba266lkq6")!

    const btnClick1 = handleKitLayerClick(btnLayers, btn1.id, {}, "toggle")
    assert.equal(btnClick1.stateByLayerId?.[btn1.id], "ilcdz2bus1mh")
    assert.equal(btnClick1.selectedByLayerId?.[btn1.id], true)
    assert.equal(btnClick1.stateByLayerId?.[btn2.id], "")
    assert.equal(btnClick1.stateByLayerId?.[btn3.id], "")

    const btnClick2 = handleKitLayerClick(btnLayers, btn2.id, btnClick1, "toggle")
    assert.equal(btnClick2.stateByLayerId?.[btn2.id], "ilcdz2bus1mh")
    assert.equal(btnClick2.selectedByLayerId?.[btn2.id], true)
    assert.equal(btnClick2.stateByLayerId?.[btn1.id], "")
    assert.equal(btnClick2.selectedByLayerId?.[btn1.id], false)
    assert.equal(btnClick2.stateByLayerId?.[btn3.id], "")

    const btnClick3 = handleKitLayerClick(btnLayers, btn2.id, btnClick2, "toggle")
    assert.equal(btnClick3.stateByLayerId?.[btn2.id], "")
    assert.equal(btnClick3.selectedByLayerId?.[btn2.id], false)
  })
})

describe("Phase 2 Parity: free-000 Charts, MainVisual Hybrid, Text/Buttons, & Kit Hierarchy", () => {
  it("preserves free-000 chart options, labels, gradients, axis formatting, and DTCH packing", () => {
    const entry = mustKit("free-000-a91cd19b0a3afbbf378ecfe7b13829c1")
    const layers = importKitToLayers(entry, readTemplateFromDisk(entry), {
      boardWidthPx: 1920,
      boardHeightPx: 1080,
    })

    const inspectChart = (widgetType: string) => {
      const layer = layers.find((l) => l.kit?.widgetType === widgetType)
      assert.ok(layer, `Missing ${widgetType} in free-000`)
      assert.ok(layer.chart, `Missing chart config on ${widgetType}`)
      const data = layer.chart.data as Record<string, unknown>
      const chartOpts = data.chart as Record<string, unknown>
      const dtchBytes = encodeChartSnapshot({
        id: layer.id,
        name: layer.name ?? widgetType,
        color: "#0089ff",
        chart: layer.chart,
      })
      assert.equal(readMagic(dtchBytes), "DTCH", `Bad DTCH magic for ${widgetType}`)
      const dtch = ChartSnapshot.getRootAsChartSnapshot(new ByteBuffer(dtchBytes)).unpack()
      return { layer, data, chartOpts, dtch }
    }

    // 1. widget.echarts.bubble: 1 series ("数值"), showYAxis: true, legendPosition: "top-right"
    const bubble = inspectChart("widget.echarts.bubble")
    assert.deepEqual(bubble.data.seriesLabels, ["数值"])
    assert.equal(bubble.chartOpts.seriesCount, 1)
    assert.equal(bubble.chartOpts.showYAxis, true)
    assert.equal(bubble.chartOpts.legendPosition, "top-right")
    assert.equal(bubble.dtch.series.length, 1)
    assert.equal(bubble.dtch.series[0]?.label, "数值")
    assert.equal(bubble.dtch.style?.showYLabel, true)
    assert.equal(bubble.dtch.style?.legendPosition, LegendPosition.TopRight)

    // 2. widget.echarts.area: translucent kitAreaGradients, showYAxis: true, fillOpacity: 0.35, gradient: true
    const area = inspectChart("widget.echarts.area")
    const areaGradients = area.chartOpts.kitAreaGradients as Array<{
      angle?: number
      colors?: Array<{ color?: string; position?: number }>
    }>
    assert.ok(Array.isArray(areaGradients) && areaGradients.length === 3)
    assert.equal(areaGradients[0]?.colors?.[0]?.color, "rgba(16, 135, 228, 0.5)")
    assert.equal(areaGradients[0]?.colors?.[1]?.color, "rgba(71, 197, 238, 0)")
    assert.equal(area.chartOpts.showYAxis, true)
    assert.equal(area.chartOpts.fillOpacity, 0.35)
    assert.equal(area.chartOpts.gradient, true)
    assert.equal(area.dtch.style?.showYLabel, true)
    assert.equal(area.dtch.style?.gradient, true)
    const areaTopAlpha = (area.dtch.series[0]?.areaTopColor ?? 0) & 0xff
    const areaBottomAlpha = (area.dtch.series[0]?.areaBottomColor ?? 0) & 0xff
    assert.ok(areaTopAlpha > 0 && areaTopAlpha < 0xff, `Expected translucent areaTopColor, got alpha=${areaTopAlpha}`)
    assert.equal(areaBottomAlpha, 0)

    // 3. widget.echarts.biaxial-stack: rightAxisValueFormat: "percent", barWidth: 8, barWidthMode: "custom"
    const biaxial = inspectChart("widget.echarts.biaxial-stack")
    assert.equal(biaxial.chartOpts.rightAxisValueFormat, "percent")
    assert.equal(biaxial.chartOpts.barWidth, 8)
    assert.equal(biaxial.chartOpts.barWidthMode, "custom")
    assert.equal(biaxial.dtch.style?.formatRight, AxisValueFormat.Percent)
    assert.equal(biaxial.dtch.style?.barWidthPx, 8)

    // 4. widget.echarts.bar-stack: 3 series incl. string-typed f_4 ("值3"), custom 5 categories, showYAxis: true
    const barStack = inspectChart("widget.echarts.bar-stack")
    assert.deepEqual(barStack.data.seriesLabels, ["值1", "值2", "值3"])
    const barRows = barStack.data.rows as Array<Record<string, unknown>>
    assert.equal(barRows[0]?.value3, 621)
    assert.equal(barStack.chartOpts.categoryVisibilityMode, "custom")
    assert.equal(barStack.chartOpts.visibleCategoryCount, 5)
    assert.equal(barStack.chartOpts.showYAxis, true)
    assert.equal(barStack.chartOpts.showLabels, true)
    assert.equal(barStack.chartOpts.labelPosition, "right")
    const barKitPadding = barStack.chartOpts.kitPadding as number[]
    assert.ok(Array.isArray(barKitPadding) && barKitPadding.length === 4)
    assert.ok(barKitPadding[1] >= 34, `Expected right padding >= 34, got ${barKitPadding[1]}`)
    assert.ok(barKitPadding[3] >= 44, `Expected left padding >= 44, got ${barKitPadding[3]}`)
    assert.deepEqual(
      barStack.dtch.series.map((s) => s.label),
      ["值1", "值2", "值3"],
    )
    assert.equal(barStack.dtch.style?.visibleCategories, 5)
    assert.equal(barStack.dtch.style?.showYLabel, true)
    assert.ok((barStack.dtch.style?.padding?.[1] ?? 0) >= 34)
    assert.ok((barStack.dtch.style?.padding?.[3] ?? 0) >= 44)

    // 5. widget.echarts.donut: inside name+value labels & sleek innerRadius > 0.7
    const donut = inspectChart("widget.echarts.donut")
    assert.equal(donut.chartOpts.pieLabelNameInside, true)
    assert.equal(donut.chartOpts.pieLabelValueInside, true)
    assert.ok(
      typeof donut.chartOpts.innerRadius === "number" && donut.chartOpts.innerRadius > 0.7,
      `Expected innerRadius > 0.7, got ${String(donut.chartOpts.innerRadius)}`,
    )
    assert.equal(donut.dtch.style?.pieLabelInsideName, true)
    assert.equal(donut.dtch.style?.pieLabelInsideValue, true)
    assert.ok((donut.dtch.style?.innerRadius ?? 0) > 0.7)
  })

  it("encodes free-000 single-line text, hybrid MainVisual, [1,5] buttons-v2, and DTCD parentId", () => {
    const entry = mustKit("free-000-a91cd19b0a3afbbf378ecfe7b13829c1")
    const layers = importKitToLayers(entry, readTemplateFromDisk(entry), {
      boardWidthPx: 1920,
      boardHeightPx: 1080,
    })
    assert.equal(layers.length, 38)
    const root = layers.find((l) => !l.kit?.parentUid)
    assert.ok(root, "Expected root layer in free-000")

    // 1. widget.basic.text: center alignment + singleLine: true in DTKT
    const textLayers = layers.filter((l) => l.kit?.widgetType === "widget.basic.text")
    assert.ok(textLayers.length >= 6, `Expected >= 6 text layers in free-000, got ${textLayers.length}`)
    for (const textLayer of textLayers) {
      assert.equal(textLayer.widgetConfig?.textAlign, "center")
      const encoded = encodeKitSnapshot(textLayer)
      assert.ok(encoded, `Expected DTKT snapshot for ${textLayer.name}`)
      assert.equal(readMagic(encoded.snapshot), "DTKT")
      const unpacked = KitSnapshot.getRootAsKitSnapshot(new ByteBuffer(encoded.snapshot)).unpack()
      assert.equal(unpacked.kind, KitKind.Text)
      assert.equal(unpacked.singleLine, true)
      assert.equal(unpacked.textStyle?.align, KitAlign.Center)
      assert.equal(unpacked.textStyle?.vAlign, KitVAlign.Middle)
    }

    // 2. widget.basic.main-video1: KitKind.MainVisual + hybrid DTMD + DTKT + parentId
    const mainVideo = layers.find((l) => l.kit?.widgetType === "widget.basic.main-video1")
    assert.ok(mainVideo, "Missing widget.basic.main-video1 in free-000")
    const mvEncoded = encodeKitSnapshot(mainVideo)
    assert.ok(mvEncoded, "Expected DTKT snapshot for main-video1")
    assert.equal(readMagic(mvEncoded.snapshot), "DTKT")
    const mvUnpacked = KitSnapshot.getRootAsKitSnapshot(new ByteBuffer(mvEncoded.snapshot)).unpack()
    assert.equal(mvUnpacked.kind, KitKind.MainVisual)
    assert.ok(
      typeof mvUnpacked.mainElementImageKey === "string" &&
        mvUnpacked.mainElementImageKey.startsWith("/kits/assets/"),
      `Expected /kits/assets/ mainElementImageKey, got ${String(mvUnpacked.mainElementImageKey)}`,
    )
    assert.equal(mvEncoded.mediaUrls.get(mvUnpacked.mainElementImageKey), mvUnpacked.mainElementImageKey)
    assert.equal(mvUnpacked.kpiItems.length, 4)
    assert.ok(
      mvUnpacked.kpiItems.some((k) => k.label === "较上月增长" && k.value === "85%"),
      "Expected 85% KPI item on MainVisual",
    )
    assert.equal(mvUnpacked.items.length, 5)
    assert.deepEqual(
      mvUnpacked.items.map((item) => item.label),
      ["服装", "食品", "玩具", "数码产品", "生鲜"],
    )

    const dtcd = serializeCanvasDocument({
      mode: "published",
      activeRole: "board",
      activeBoard: {
        id: "33333333-3333-4333-8333-333333333333",
        name: "free-000-phase2",
        scene: { view: "board", cuboids: layers },
      },
      showGrid: false,
      showRulers: false,
      zoom: "fit",
    })
    assert.equal(readMagic(dtcd.snapshot), "DTCD")
    const unpackedDoc = CanvasDocumentSnapshot.getRootAsCanvasDocumentSnapshot(
      new ByteBuffer(dtcd.snapshot),
    ).unpack()
    const packedLayers = unpackedDoc.activeBoard?.layers ?? []
    const packedMainVideo = packedLayers.find((l) => l.id === mainVideo.id)
    assert.ok(packedMainVideo, "Missing packed MainVisual layer in DTCD")
    assert.ok(packedMainVideo.mediaSnapshot.length >= 8, "Expected hybrid DTMD mediaSnapshot on MainVisual")
    assert.equal(readMagic(Uint8Array.from(packedMainVideo.mediaSnapshot)), "DTMD")
    assert.ok(packedMainVideo.kitSnapshot.length >= 8, "Expected hybrid DTKT kitSnapshot on MainVisual")
    assert.equal(readMagic(Uint8Array.from(packedMainVideo.kitSnapshot)), "DTKT")
    assert.equal(packedMainVideo.parentId, root.id)

    const packedRoot = packedLayers.find((l) => l.id === root.id)
    assert.ok(packedRoot, "Missing packed root layer in DTCD")
    assert.ok(!packedRoot.parentId, "Root layer should not have parentId")
    const childrenWithParentId = packedLayers.filter((l) => Boolean(l.parentId))
    assert.equal(childrenWithParentId.length, layers.length - 1)
    for (const layer of layers) {
      if (layer.id === root.id) continue
      const packed = packedLayers.find((l) => l.id === layer.id)
      assert.equal(packed?.parentId, resolveKitParentLayerId(layers, layer))
    }

    // 3. widget.group.buttons-v2: [1, 5] layout, itemDefaultFill populated, "菜单1-0" active index 0
    const buttonsLayer = layers.find((l) => l.kit?.widgetType === "widget.group.buttons-v2")
    assert.ok(buttonsLayer, "Missing widget.group.buttons-v2 in free-000")
    const btnEncoded = encodeKitSnapshot(buttonsLayer)
    assert.ok(btnEncoded, "Expected DTKT snapshot for buttons-v2")
    const btnUnpacked = KitSnapshot.getRootAsKitSnapshot(new ByteBuffer(btnEncoded.snapshot)).unpack()
    assert.equal(btnUnpacked.kind, KitKind.ButtonGroup)
    assert.equal(btnUnpacked.rowsCount, 1)
    assert.equal(btnUnpacked.colsCount, 5)
    assert.equal(btnUnpacked.activeIndex, 0)
    assert.equal(btnUnpacked.items.length, 5)
    assert.equal(btnUnpacked.items[0]?.label, "菜单1")
    assert.equal(btnUnpacked.items[0]?.selected, true)
    assert.ok(btnUnpacked.itemDefaultFill, "Expected itemDefaultFill populated on buttons-v2")
    assert.ok(
      typeof btnUnpacked.itemDefaultFill.bgImageKey === "string" &&
        btnUnpacked.itemDefaultFill.bgImageKey.startsWith("/kits/assets/"),
      `Expected /kits/assets/ itemDefaultFill.bgImageKey, got ${String(btnUnpacked.itemDefaultFill.bgImageKey)}`,
    )
    assert.equal(
      btnEncoded.mediaUrls.get(btnUnpacked.itemDefaultFill.bgImageKey),
      btnUnpacked.itemDefaultFill.bgImageKey,
    )
    assert.equal(btnUnpacked.itemDefaultFill.bgFit, KitImageFit.NinePatch)
  })

  it("verifies hierarchy helpers and nested-kit vs flat-group canvas selection", () => {
    const entry = mustKit("free-000-a91cd19b0a3afbbf378ecfe7b13829c1")
    const layers = importKitToLayers(entry, readTemplateFromDisk(entry), {
      boardWidthPx: 1920,
      boardHeightPx: 1080,
    })
    const root = layers.find((l) => !l.kit?.parentUid)!
    const mainVideo = layers.find((l) => l.kit?.widgetType === "widget.basic.main-video1")!
    const buttonsLayer = layers.find((l) => l.kit?.widgetType === "widget.group.buttons-v2")!
    const deepText = layers.find(
      (l) =>
        l.kit?.widgetType === "widget.basic.text" &&
        l.kit.parentUid &&
        l.kit.parentUid !== root.kit?.sourceUid,
    )!
    assert.ok(deepText, "Expected nested grandchild text layer in free-000")

    assert.equal(resolveKitParentLayerId(layers, root), undefined)
    const directParentId = resolveKitParentLayerId(layers, deepText)
    assert.ok(directParentId && directParentId !== root.id)

    const rootDescendants = collectKitDescendantIds(layers, root.id)
    assert.equal(rootDescendants.length, layers.length - 1)
    assert.equal(rootDescendants.includes(root.id), false)
    assert.equal(rootDescendants.includes(mainVideo.id), true)
    assert.equal(rootDescendants.includes(buttonsLayer.id), true)
    assert.equal(rootDescendants.includes(deepText.id), true)

    const ancestors = collectKitAncestorChain(layers, deepText)
    assert.deepEqual(
      ancestors.map((a) => a.id),
      [root.id, directParentId],
    )

    // Cycle safety + groupId scoping
    const cyclicLayers: EditableLayer[] = [
      {
        id: "cyc-a",
        name: "A",
        center: [0, 0, 0],
        size: [1, 0.2, 1],
        color: [0.2, 0.4, 0.8],
        groupId: "g-cyc",
        kit: {
          templateId: "stub",
          widgetType: "widget.group.panel",
          sourceUid: "uid-a",
          parentUid: "uid-b",
          source: { uid: "uid-a", type: "widget.group.panel", options: {} },
        },
      },
      {
        id: "cyc-b",
        name: "B",
        center: [0, 0, 0],
        size: [1, 0.2, 1],
        color: [0.2, 0.4, 0.8],
        groupId: "g-cyc",
        kit: {
          templateId: "stub",
          widgetType: "widget.basic.text",
          sourceUid: "uid-b",
          parentUid: "uid-a",
          source: { uid: "uid-b", type: "widget.basic.text", options: {} },
        },
      },
      {
        id: "other-group-a",
        name: "OtherA",
        center: [0, 0, 0],
        size: [1, 0.2, 1],
        color: [0.2, 0.4, 0.8],
        groupId: "g-other",
        kit: {
          templateId: "stub",
          widgetType: "widget.group.panel",
          sourceUid: "uid-a",
          source: { uid: "uid-a", type: "widget.group.panel", options: {} },
        },
      },
    ]
    assert.deepEqual(collectKitDescendantIds(cyclicLayers, "cyc-a"), ["cyc-b"])
    assert.deepEqual(
      collectKitAncestorChain(cyclicLayers, cyclicLayers[0]).map((l) => l.id),
      ["cyc-b"],
    )
    assert.equal(resolveKitParentLayerId(cyclicLayers, cyclicLayers[2]), undefined)

    // resolveCanvasGroupSelection: nested kit returns engineSelectedIds verbatim
    assert.deepEqual(resolveCanvasGroupSelection(layers, [], [root.id]), [root.id])
    assert.deepEqual(resolveCanvasGroupSelection(layers, [root.id], [deepText.id]), [deepText.id])

    // resolveCanvasGroupSelection: flat manual group expands on first click and drills down on second
    const flatManualLayers: EditableLayer[] = [
      {
        id: "flat-1",
        name: "Flat 1",
        center: [-1, 0, 0],
        size: [1, 0.2, 1],
        color: [0.2, 0.4, 0.8],
        groupId: "manual-g1",
      },
      {
        id: "flat-2",
        name: "Flat 2",
        center: [1, 0, 0],
        size: [1, 0.2, 1],
        color: [0.2, 0.4, 0.8],
        groupId: "manual-g1",
      },
    ]
    const firstFlat = resolveCanvasGroupSelection(flatManualLayers, [], ["flat-1"])
    assert.deepEqual(firstFlat, ["flat-1", "flat-2"])
    const drillFlat = resolveCanvasGroupSelection(flatManualLayers, firstFlat, ["flat-2"])
    assert.deepEqual(drillFlat, ["flat-2"])
  })
  it("keeps card-v2 single-row without layer-name title and protects Cartesian chart axis paddings", () => {
    const entry = mustKit("china-red-000")
    const layers = importKitToLayers(entry, readTemplateFromDisk(entry), {
      boardWidthPx: 1920,
      boardHeightPx: 1080,
    })

    const card = layers.find((l) => l.kit?.widgetType === "widget.basic.card-v2")
    assert.ok(card, "china-red-000 should include widget.basic.card-v2")
    assert.equal(card.widgetConfig?.title, "", "card-v2 must not inject source.name into title")
    const encodedCard = encodeKitSnapshot(card)
    assert.ok(encodedCard, "card-v2 should encode DTKT")
    const unpackedCard = KitSnapshot.getRootAsKitSnapshot(
      new ByteBuffer(encodedCard.snapshot),
    ).unpack()
    assert.equal(unpackedCard.kind, KitKind.Card)
    assert.equal(unpackedCard.text, "")
    assert.equal(unpackedCard.singleLine, true)
    assert.ok(String(unpackedCard.value ?? "").length > 0)

    const column = layers.find((l) => l.kit?.widgetType === "widget.echarts.column")
    assert.ok(column, "china-red-000 should include widget.echarts.column")
    const colChart = (column.chart?.data as { chart?: Record<string, unknown> } | undefined)?.chart
    const colPad = colChart?.kitPadding as number[] | undefined
    assert.ok(Array.isArray(colPad) && colPad.length === 4)
    assert.ok(colPad[3] >= 40, `Expected vertical column left padding >= 40, got ${colPad[3]}`)
    assert.ok(colPad[2] >= 24, `Expected vertical column bottom padding >= 24, got ${colPad[2]}`)

    const areaStack = layers.find((l) => l.kit?.widgetType === "widget.echarts.area-stack")
    assert.ok(areaStack, "china-red-000 should include widget.echarts.area-stack")
    const areaChart = (areaStack.chart?.data as { chart?: Record<string, unknown> } | undefined)?.chart
    const areaPad = areaChart?.kitPadding as number[] | undefined
    const areaModes = areaChart?.tBarPaddingModes as string[] | undefined
    assert.ok(Array.isArray(areaPad) && Array.isArray(areaModes))
    assert.equal(Number.isNaN(areaPad[3]), true, "diy with undefined bottom (leftFirst idx 3) must stay auto (NaN)")
    assert.equal(Number.isNaN(areaPad[0]), true, "diy with undefined left (leftFirst idx 0) must stay auto (NaN)")
    assert.equal(areaModes[3], "auto")
    assert.equal(areaModes[0], "auto")
  })

  it("encodes light-036 search hover/click nine-patch into activeStyle separately from default hoverStyle", () => {
    const entry = mustKit("light-036")
    const layers = importKitToLayers(entry, readTemplateFromDisk(entry), {
      boardWidthPx: 1920,
      boardHeightPx: 1080,
    })
    const searchLayer = layers.find((l) => l.kit?.widgetType === "widget.basic.search")
    assert.ok(searchLayer, "light-036 should import widget.basic.search")

    const encoded = encodeKitSnapshot(searchLayer)
    assert.ok(encoded, "search layer should encode DTKT")
    const unpacked = KitSnapshot.getRootAsKitSnapshot(new ByteBuffer(encoded.snapshot)).unpack()
    assert.equal(unpacked.kind, KitKind.Search)
    assert.equal(unpacked.tabWidth, 56)
    assert.equal(unpacked.menuIconKey, "")
    assert.ok(
      String(unpacked.hoverStyle?.fill?.bgImageKey ?? "").includes("b49274b4"),
      `Expected default button texture b49274b4 in hoverStyle, got ${unpacked.hoverStyle?.fill?.bgImageKey}`,
    )
    assert.ok(
      String(unpacked.activeStyle?.fill?.bgImageKey ?? "").includes("4e730980"),
      `Expected hover button texture 4e730980 in activeStyle, got ${unpacked.activeStyle?.fill?.bgImageKey}`,
    )
    assert.equal(unpacked.activeStyle?.fill?.bgFit, KitImageFit.NinePatch)
    assert.ok(unpacked.activeStyle?.fill?.ninePatch, "Expected ninePatch on activeStyle fill")

    const overridden: EditableLayer = {
      ...searchLayer,
      kit: {
        ...searchLayer.kit!,
        source: {
          ...searchLayer.kit!.source,
          options: {
            ...(searchLayer.kit!.source.options as Record<string, unknown>),
            "button-use-nine-patch-hover": true,
            "button-nine-patch-hover": { top: 10, right: 20, bottom: 10, left: 20 },
          },
        },
      },
    }
    const encodedOverride = encodeKitSnapshot(overridden)
    assert.ok(encodedOverride, "overridden search layer should encode DTKT")
    const unpackedOverride = KitSnapshot.getRootAsKitSnapshot(
      new ByteBuffer(encodedOverride.snapshot),
    ).unpack()
    assert.equal(unpackedOverride.activeStyle?.fill?.bgFit, KitImageFit.NinePatch)
    assert.equal(unpackedOverride.activeStyle?.fill?.ninePatch?.top, 10)
    assert.equal(unpackedOverride.activeStyle?.fill?.ninePatch?.right, 20)
    assert.equal(unpackedOverride.activeStyle?.fill?.ninePatch?.bottom, 10)
    assert.equal(unpackedOverride.activeStyle?.fill?.ninePatch?.left, 20)
  })

  it("normalizes quoted font family in china-red-000 table-v3 without expanding columnTextFontFamilies", () => {
    const entry = mustKit("china-red-000")
    const layers = importKitToLayers(entry, readTemplateFromDisk(entry), {
      boardWidthPx: 1920,
      boardHeightPx: 1080,
    })
    const tableLayer = layers.find(
      (l) => l.name === "表格1" && l.kit?.widgetType === "widget.basic.table-v3",
    )
    assert.ok(tableLayer, "china-red-000 should include 表格1 (widget.basic.table-v3)")
    const headerFont = (tableLayer.kit?.source.options as Record<string, unknown> | undefined)?.[
      "header-font"
    ] as { family?: string } | undefined
    assert.equal(headerFont?.family, '"思源黑体 CN"')
    assert.equal(columnTextFontFamilyOption(headerFont.family), "board-cjk")
    assert.equal(
      columnTextFontFamilies.find((opt) => opt.value === "board-cjk")?.label,
      "思源黑体 CN",
    )

    const panelHtml = renderToStaticMarkup(
      React.createElement(
        TooltipProvider,
        null,
        React.createElement(KitConfigPanel, {
          layer: tableLayer,
          onUpdateLayer: () => {},
        }),
      ),
    )
    assert.ok(panelHtml.includes("行配置"), "KitConfigPanel should render 行配置 section for table-v3")
    assert.ok(
      !panelHtml.includes("&quot;思源黑体 CN&quot;"),
      "KitConfigPanel must not render raw quoted font name",
    )

    const defs = kitOptionDefinitionsFor("widget.basic.table-v3", "style")
    const defsByKey = new Map(defs.map((d) => [d.key, d]))
    const headerFontDef = defsByKey.get("header-font")
    assert.ok(headerFontDef, "table-v3 style schema should include header-font")
    const rowHtml = renderToStaticMarkup(
      React.createElement(
        TooltipProvider,
        null,
        React.createElement(KitOptionRow, {
          idPrefix: "test-table-v3",
          def: headerFontDef,
          sourceType: "widget.basic.table-v3",
          rawVal: headerFont,
          disabled: false,
          defsByKey,
          effectiveOptions: (tableLayer.kit?.source.options as Record<string, unknown>) ?? {},
          privateFields: [],
          dataConditions: [],
          onPatch: () => {},
        }),
      ),
    )
    assert.ok(
      rowHtml.includes('role="combobox"') && rowHtml.includes('aria-label="文字字体"'),
      "header-font must render a Select combobox labeled 文字字体",
    )
    assert.ok(
      !rowHtml.includes("&quot;思源黑体 CN&quot;"),
      "header-font row must not render raw quoted font name",
    )
    assert.equal(columnTextFontFamilies.length, 32)
  })
})

describe("Wastewater 2.5D Animated Kit Suite (污水处理厂套件)", () => {
  it("imports all 41 wastewater 2.5D templates within scene.rs bounds, encodes DTKT/DTPJ, and handles node selection", async () => {
    const wwFamily = kitFamilies.find((f) => f.id === "wastewater")
    assert.ok(wwFamily, "Missing wastewater kit family")
    assert.equal(wwFamily.label, "污水处理厂套件")
    assert.equal(wwFamily.entries.length, 41)

    for (const entry of wwFamily.entries) {
      const template = readTemplateFromDisk(entry)
      const layers = importKitToLayers(entry, template, {
        boardWidthPx: 1920,
        boardHeightPx: 1080,
      })
      assert.ok(layers.length > 0, `Expected imported layers for ${entry.id}`)
      assertSceneRsBounds(layers, entry.id)

      const dtcd = serializeCanvasDocument({
        mode: "editor",
        activeBoard: {
          id: `board-${entry.id}`,
          name: entry.label,
          scene: { view: "board", camera: { position: [0, 8, 8], target: [0, 0, 0] }, cuboids: layers },
        },
        selectedIds: [],
        showGrid: true,
        showRulers: true,
        zoom: "fit",
      })
      assert.equal(readMagic(dtcd.snapshot), "DTCD")
      assert.ok(dtcd.snapshot.byteLength <= MAX_DTCD_BYTES)
    }

    // 1. Decomposed full-plant templates (wastewater-000 & wastewater-002):
    //    17 independent 2.5D equipment layers + 17 connected flowing pipe/power layers, zero broken links
    const fullDashEntry = mustKit("wastewater-000")
    const fullDashLayers = importKitToLayers(fullDashEntry, readTemplateFromDisk(fullDashEntry), {
      boardWidthPx: 1920,
      boardHeightPx: 1080,
    })
    const dashEquips = fullDashLayers.filter(isEquipment25dLayer)
    const dashPipes = fullDashLayers.filter(isPipeFlowLayer)
    assert.equal(dashEquips.length, 17, "wastewater-000 must decompose into 17 independent 2.5D equipment layers")
    assert.equal(dashPipes.length, 17, "wastewater-000 must include 17 connected flowing pipe/power layers")

    const dashIndexById = new Map(fullDashLayers.map((l, idx) => [l.id, idx]))
    const dashEquipIds = new Set(dashEquips.map((l) => l.id))
    for (const pipe of dashPipes) {
      const { fromLayerId, toLayerId } = getPipeEndpoints(pipe)
      assert.ok(dashEquipIds.has(fromLayerId), `pipe ${pipe.name} from-layer must resolve to an imported equipment`)
      assert.ok(dashEquipIds.has(toLayerId), `pipe ${pipe.name} to-layer must resolve to an imported equipment`)
      assert.notEqual(fromLayerId, toLayerId)
      const pIdx = dashIndexById.get(pipe.id)!
      assert.ok(
        pIdx < dashIndexById.get(fromLayerId)! && pIdx < dashIndexById.get(toLayerId)!,
        `pipe ${pipe.name} must sit below its connected equipment layers so equipment stays on top`,
      )
      const encodedPipe = encodeKitSnapshot(pipe)
      assert.ok(encodedPipe, `pipe ${pipe.name} must encode DTKT`)
      assert.equal(readMagic(encodedPipe.snapshot), "DTKT")
      const unpackedPipe = KitSnapshot.getRootAsKitSnapshot(
        new ByteBuffer(encodedPipe.snapshot),
      ).unpack()
      assert.equal(unpackedPipe.kind, KitKind.ProcessEquipment25d)
      assert.equal(unpackedPipe.subtext, "pipe-flow")
      assert.equal(unpackedPipe.weatherCity, fromLayerId)
      assert.equal(unpackedPipe.weatherCondition, toLayerId)
      assert.equal(unpackedPipe.animateEnabled, true)
    }

    // Verify first-click selection picks a single independent equipment directly (not the whole dashboard group)
    const clarifier = dashEquips.find((l) => l.name === "澄清池")
    assert.ok(clarifier, "wastewater-000 must contain independent 澄清池 equipment layer")
    assert.deepEqual(resolveCanvasGroupSelection(fullDashLayers, [], [clarifier.id]), [clarifier.id])
    assert.ok(
      findPipesConnectedToLayer(fullDashLayers, clarifier.id).length >= 3,
      "澄清池 must report connected incoming/outgoing pipes",
    )

    // 2. Compact biochemical templates (wastewater-001 & wastewater-003): 8 devices + 7 connected pipes
    for (const prefix of ["wastewater-001", "wastewater-003"]) {
      const compactEntry = mustKit(prefix)
      const compactLayers = importKitToLayers(compactEntry, readTemplateFromDisk(compactEntry), {
        boardWidthPx: 1920,
        boardHeightPx: 1080,
      })
      const cEquips = compactLayers.filter(isEquipment25dLayer)
      const cPipes = compactLayers.filter(isPipeFlowLayer)
      const cEquipIds = new Set(cEquips.map((l) => l.id))
      assert.equal(cEquips.length, 8, `${prefix} must decompose into 8 independent 2.5D devices`)
      assert.equal(cPipes.length, 7, `${prefix} must include 7 connected flowing pipes`)
      for (const pipe of cPipes) {
        const ep = getPipeEndpoints(pipe)
        assert.ok(cEquipIds.has(ep.fromLayerId) && cEquipIds.has(ep.toLayerId))
      }
    }

    // 3. Moving an equipment + syncConnectedPipeBounds updates connected pipes & stays referentially stable when idle
    assert.equal(syncConnectedPipeBounds(fullDashLayers), fullDashLayers)
    const movedDash = fullDashLayers.map((l) =>
      l.id === clarifier.id ? { ...l, center: [l.center[0] + 1.8, l.center[1], l.center[2] - 0.9] as [number, number, number] } : l,
    )
    const syncedDash = syncConnectedPipeBounds(movedDash)
    assert.notEqual(syncedDash, movedDash)
    const clarifierPipeIds = new Set(findPipesConnectedToLayer(fullDashLayers, clarifier.id).map((m) => m.pipe.id))
    for (const pipeId of clarifierPipeIds) {
      const before = fullDashLayers.find((l) => l.id === pipeId)!
      const after = syncedDash.find((l) => l.id === pipeId)!
      assert.ok(
        Math.abs(before.center[0] - after.center[0]) > 0.1 ||
          Math.abs(before.center[2] - after.center[2]) > 0.1,
        "connected pipe bounding center must follow moved equipment",
      )
    }

    // 4. createConnectedPipeLayer connects ANY two components (including non-2.5D cards) & encodes DTKT
    const kpiLayer = fullDashLayers.find((l) => l.name?.includes("总进水流量卡"))!
    assert.ok(kpiLayer)
    const customPipe = createConnectedPipeLayer(kpiLayer, clarifier, {
      pipeStyle: "dual",
      routeMode: "curve",
      pipeWidth: 12,
      existingLayers: fullDashLayers,
    })
    const encCustom = encodeKitSnapshot(customPipe)
    assert.ok(encCustom)
    const unpackedCustom = KitSnapshot.getRootAsKitSnapshot(new ByteBuffer(encCustom.snapshot)).unpack()
    assert.equal(unpackedCustom.kind, KitKind.ProcessEquipment25d)
    assert.equal(unpackedCustom.subtext, "pipe-flow")
    assert.equal(unpackedCustom.weatherCity, kpiLayer.id)
    assert.equal(unpackedCustom.weatherCondition, clarifier.id)
    assert.equal(unpackedCustom.value, "curve")
    assert.equal(unpackedCustom.unit, "dual")
    assert.equal(unpackedCustom.controlSize, 12)
    assert.ok((unpackedCustom.controlFlags & 64) !== 0, "show-arrow flag must be encoded")

    // 5. Copy/paste preserves internal pipe connections with remapped layer IDs
    const pumpLayer = dashEquips.find((l) => l.name === "潜污泵")!
    const influentLayer = dashEquips.find((l) => l.name === "进水池")!
    const inletPipe = dashPipes.find((p) => {
      const ep = getPipeEndpoints(p)
      return ep.fromLayerId === influentLayer.id && ep.toLayerId === pumpLayer.id
    })!
    assert.ok(inletPipe)
    let pasteSeq = 0
    const pasted = cloneLayersForPaste([inletPipe, influentLayer, pumpLayer], fullDashLayers, {
      isBoard: true,
      boardWidth: 16,
      boardHeight: 9,
      maxLayers: 512,
      defaultLabel: "组件",
      generateId: () => `pasted-${++pasteSeq}`,
      uniqueName: (_existing, base) => `${base} 副本`,
      cloneInteractions: (rules) => rules,
    })
    assert.equal(pasted.length, 3)
    const pastedPipe = pasted.find(isPipeFlowLayer)!
    const pastedEp = getPipeEndpoints(pastedPipe)
    assert.equal(pastedEp.fromLayerId, pasted[1].id)
    assert.equal(pastedEp.toLayerId, pasted[2].id)
    assert.notEqual(pastedEp.fromLayerId, influentLayer.id)

    // 6. Click interaction on independent equipment + legacy monolithic ProcessChain25d still encodes DTKT cleanly
    const overrides = handleKitLayerClick(fullDashLayers, clarifier.id, {})
    const updatedLayers = applyKitRuntimeToLayers(fullDashLayers, overrides)
    const updatedClarifier = updatedLayers.find((l) => l.id === clarifier.id)!
    assert.equal(updatedClarifier.kit?.selected, true)

    const syntheticChain: EditableLayer = {
      id: "chain-legacy",
      name: "工艺链路",
      center: [0, 0, 0],
      size: [14, 1, 7],
      color: [0.1, 0.2, 0.4],
      kit: {
        templateId: "wastewater-002",
        familyId: "wastewater",
        familyLabel: "污水处理厂套件",
        label: "2.5D全厂工艺链路图",
        thumbnail: "/kits/thumbs/wastewater-002.webp",
        sourceUid: "chain-legacy",
        zIndex: 0,
        widgetType: "widget.25d.process-chain",
        source: {
          uid: "chain-legacy",
          type: "widget.25d.process-chain",
          options: { "chain-variant": "full", animate: true, "show-grid": true, "show-label": true },
        },
      },
    }
    const encodedChain = encodeKitSnapshot(syntheticChain)
    assert.ok(encodedChain, "widget.25d.process-chain must still encode DTKT")
    const unpackedChain = KitSnapshot.getRootAsKitSnapshot(new ByteBuffer(encodedChain.snapshot)).unpack()
    assert.equal(unpackedChain.kind, KitKind.ProcessChain25d)
    assert.equal(unpackedChain.subtext, "full")

    // 7. Verify DTPJ publication compiles cleanly for the decomposed 70-layer wastewater management system
    const board: ProjectBoard = {
      id: "board-wwtp",
      name: "工艺链路图",
      scene: {
        view: "board",
        camera: { position: [0, 8, 8], target: [0, 0, 0] },
        cuboids: updatedLayers,
      },
    }
    const blob = compilePublishedProject({
      id: "00000000-0000-4000-8000-000000000088",
      name: "污水处理厂管理系统",
      kind: "project",
      folderId: null,
      tags: [],
      templateId: null,
      scene: board.scene,
      boards: [board],
      draftRevision: null,
      publishedHash: null,
      createdAt: "",
      publishedSlug: null,
      updatedAt: "",
    })
    const dtpjBuffer = await blob.arrayBuffer()
    const dtpjBytes = new Uint8Array(dtpjBuffer)
    assert.equal(readMagic(dtpjBytes), "DTPJ")
    assert.ok(dtpjBytes.byteLength <= MAX_DTPJ_BYTES)
    const decodedDtpj = decodePublishedProject(dtpjBuffer)
    assert.equal(decodedDtpj.boards?.length, 1)
  })
})

describe("Publish Bundle Purity (charts.js)", () => {
  it("confirms backend/publish/dist/charts.js excludes React and kit catalog JSON data", () => {
    const chartsJsPath = path.join(BACKEND_ROOT, "publish/dist/charts.js")
    assert.ok(fs.existsSync(chartsJsPath), `Missing built charts.js at ${chartsJsPath}`)
    const bundle = fs.readFileSync(chartsJsPath, "utf8")
    assert.ok(bundle.length > 0, "charts.js should not be empty")

    const forbiddenTokens = [
      "react-dom",
      "referenceKits",
      "kitOptionDefinitions",
      "kitPieceOptionDefinitions",
      "智慧城市IOC套件",
    ]
    for (const token of forbiddenTokens) {
      assert.equal(
        bundle.includes(token),
        false,
        `Publish bundle charts.js must not contain ${token}`,
      )
    }
  })
})
