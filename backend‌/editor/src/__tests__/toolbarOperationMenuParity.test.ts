import assert from "node:assert/strict"
import fs from "node:fs"
import path from "node:path"
import { fileURLToPath } from "node:url"
import { describe, it } from "node:test"
import React from "react"
import { renderToStaticMarkup } from "react-dom/server"
import { EditorToolbar } from "@/components/EditorToolbar"
import {
  HistoryModal,
  formatHistoryDescription,
  formatHistoryTimestamp,
} from "@/components/modals/HistoryModal"
import {
  collectProjectResources,
  formatResourceBytes,
  formatResourceResolution,
  formatVideoBitRate,
  replaceProjectResourceInBoards,
  sortProjectResources,
} from "@/lib/projectResourceCheck"
import {
  decodeProjectHistoryList,
  encodeProjectUpsert,
  type ProjectHistoryVersionItem,
} from "@/lib/projectCatalogWire"
import {
  CatalogMessageKind,
  ProjectCatalogEnvelope,
  ProjectHistoryAction,
  ProjectHistoryItem,
  ProjectHistoryListMsg,
} from "@/lib/generated/project-catalog/project_catalog"
import { Builder, ByteBuffer } from "flatbuffers"
import { DEFAULT_BOARD_SETTINGS, type EditableBoard } from "@/lib/editorTypes"

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const editorSrcDir = path.resolve(__dirname, "..")
const noop = () => {}

function makeBoard(id: string, name: string, cuboids: EditableBoard["scene"]["cuboids"] = []): EditableBoard {
  return {
    id,
    name,
    scene: { view: "board", cuboids },
    settings: { ...DEFAULT_BOARD_SETTINGS },
  }
}

describe("Top Bar 操作 Menu 1:1 Parity", () => {
  it("contains exact 13 ShanHaiBi items in order, removes non-ShanHaiBi grid/ruler/guide items, and uses zero JSON calls", () => {
    const src = fs.readFileSync(path.join(editorSrcDir, "components/EditorToolbar.tsx"), "utf8")
    assert.equal(src.includes("JSON.stringify"), false)
    assert.equal(src.includes("JSON.parse"), false)

    const opStart = src.indexOf("<span>操作</span>")
    const d3Start = src.indexOf("<span>3D</span>")
    assert.ok(opStart > 0 && d3Start > opStart, "Could not locate 操作 menu block")
    const opBlock = src.slice(opStart, d3Start)

    const expectedOrder = [
      "撤销(Z)",
      "恢复(Y)",
      "复制(C)",
      "粘贴(V)",
      "删除",
      "全选(A)",
      "图层",
      "置于顶层",
      "置于底层",
      "上移一层",
      "下移一层",
      "对齐",
      "水平居中",
      "垂直居中",
      "顶对齐(T)",
      "垂直居中对齐(M)",
      "底对齐(B)",
      "左对齐(L)",
      "水平居中对齐(C)",
      "右对齐(R)",
      "排列",
      "按顶分布(T)",
      "垂直居中分布(M)",
      "按底分布(B)",
      "按左分布(L)",
      "水平居中分布(C)",
      "按右分布(R)",
      "合并到分组",
      "取消分组",
      "项目素材检查",
      "历史记录",
    ]
    let cursor = -1
    for (const label of expectedOrder) {
      const idx = opBlock.indexOf(label, cursor + 1)
      assert.ok(idx > cursor, `Missing or misordered 操作 menu item: ${label}`)
      cursor = idx
    }

    for (const forbidden of [
      "显示网格",
      "显示标尺",
      "显示辅助线",
      "锁定辅助线",
      "添加中心参考线",
      "清空辅助线",
      "MenubarSeparator",
      "MenubarCheckboxItem",
      "Ctrl+G",
      "Ctrl+Shift+G",
    ]) {
      assert.equal(opBlock.includes(forbidden), false, `操作 menu must not include: ${forbidden}`)
    }
  })

  it("renders center AlignToolbar iff !isTwinEditMode && unlockedSelectedCount >= 2 with correct distribute gating", () => {
    const baseProps = {
      name: "测试",
      dirty: false,
      invalidName: false,
      pending: null,
      onName: noop,
      onBack: noop,
      onSave: noop,
      onAddBoard: noop,
      onPreview: noop,
      onPublish: noop,
    }

    const oneSel = renderToStaticMarkup(
      React.createElement(EditorToolbar, { ...baseProps, hasSelection: true, unlockedSelectedCount: 1 }),
    )
    assert.equal(oneSel.includes("align-toolbar"), false)

    const twin3dTwoSel = renderToStaticMarkup(
      React.createElement(EditorToolbar, {
        ...baseProps,
        isTwinEditMode: true,
        hasSelection: true,
        unlockedSelectedCount: 2,
      }),
    )
    assert.equal(twin3dTwoSel.includes("align-toolbar"), false)

    const twoSel = renderToStaticMarkup(
      React.createElement(EditorToolbar, { ...baseProps, hasSelection: true, unlockedSelectedCount: 2 }),
    )
    assert.ok(twoSel.includes("align-toolbar"))
    assert.ok(twoSel.includes('aria-label="顶对齐"'))
    assert.ok(twoSel.includes('aria-label="按顶分布"'))
    assert.ok(twoSel.includes('aria-label="按顶分布" title="按顶分布" disabled=""'))
    assert.equal(twoSel.includes('aria-label="顶对齐" title="顶对齐" disabled=""'), false)

    const threeSel = renderToStaticMarkup(
      React.createElement(EditorToolbar, { ...baseProps, hasSelection: true, unlockedSelectedCount: 3 }),
    )
    assert.ok(threeSel.includes("align-toolbar"))
    assert.equal(threeSel.includes('aria-label="按顶分布" title="按顶分布" disabled=""'), false)
  })
})

describe("Project Resource Check (项目素材)", () => {
  it("collects image, video, and twin resources, sorts accurately, formats units, and replaces in-place", () => {
    const board = makeBoard("b1", "子看板1", [
      {
        id: "img-layer",
        name: "封面图",
        category: "media",
        presetId: "media-image",
        center: [0, 0, 0],
        size: [2, 1, 2],
        color: [1, 1, 1],
        media: { kind: "image", srcs: ["/api/project-assets/abc.p.di"], selectedSrc: "/api/project-assets/abc.p.di" },
        coverDataUrl: "/api/project-assets/cover1.png",
        widgetConfig: { coverDataUrl: "/api/project-assets/cover1.png" },
      },
      {
        id: "vid-layer",
        name: "监控视频",
        category: "media",
        presetId: "media-video",
        center: [1, 0, 0],
        size: [2, 1, 2],
        color: [1, 1, 1],
        media: { kind: "video", srcs: ["/api/project-assets/demo.m.dv"] },
      },
      {
        id: "twin-layer",
        name: "3D空场景",
        category: "3d",
        presetId: "whale-twin",
        center: [0, 0, 0],
        size: [4, 1, 4],
        color: [1, 1, 1],
        twinScene: {
          cuboids: [],
          sky: { panoramaUrl: "/kits/sky/studio.hdr" } as never,
          materials: [{ id: "m1", name: "平面材质", albedoMap: "/kits/tex/plane.png" } as never],
        },
      },
    ])

    const resources = collectProjectResources([board], null, null)
    const images = resources.filter((r) => r.tab === "image")
    const videos = resources.filter((r) => r.tab === "video")
    const twins = resources.filter((r) => r.tab === "twin")

    assert.equal(images.length, 2) // deduplicates coverDataUrl === widgetConfig.coverDataUrl
    assert.equal(videos.length, 1)
    assert.equal(twins.length, 2)

    assert.equal(formatResourceResolution([1920, 1080]), "1920*1080")
    assert.equal(formatResourceBytes(0), "0B")
    assert.equal(formatResourceBytes(23 * 1024), "23KB")
    assert.equal(formatResourceBytes(2.5 * 1024 * 1024), "2.5MB")
    assert.equal(formatVideoBitRate(0), "0bps")
    assert.equal(formatVideoBitRate(1_500_000), "2Mbps")
    assert.equal(formatVideoBitRate(500_000), "500Kbps")

    const sorted = sortProjectResources(
      [
        { ...images[0]!, resolution: [640, 480], resourceSize: 100 },
        { ...images[1]!, resolution: [1920, 1080], resourceSize: 50 },
      ],
      "resolution",
      "descending",
    )
    assert.deepEqual(sorted[0]!.resolution, [1920, 1080])

    const targetImg = images.find((r) => r.locator.kind === "layer-media-src")!
    const replaced = replaceProjectResourceInBoards([board], null, null, targetImg.locator, "/api/project-assets/new.png")
    assert.equal(replaced.replaced, true)
    assert.equal(replaced.boards[0]!.scene.cuboids[0]!.media?.srcs?.[0], "/api/project-assets/new.png")
    assert.equal(replaced.boards[0]!.scene.cuboids[0]!.media?.selectedSrc, "/api/project-assets/new.png")
  })
})

describe("Project History Modal & DTPC Wire", () => {
  it("encodes historySnapshotUrl and decodes ProjectHistoryListMsg round-trip", () => {
    const snap = "/api/project-assets/0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef/image/webp"
    const upsertBytes = encodeProjectUpsert({ historySnapshotUrl: snap })
    const upsertEnv = ProjectCatalogEnvelope.getRootAsProjectCatalogEnvelope(new ByteBuffer(upsertBytes))
    assert.equal(upsertEnv.projectUpsert()?.historySnapshotUrl(), snap)

    const builder = new Builder(256)
    const id1 = builder.createString("v-2")
    const p1 = builder.createString("p-1")
    const r1 = builder.createString("r-2")
    const s1 = builder.createString(snap)
    const i1 = ProjectHistoryItem.createProjectHistoryItem(builder, id1, p1, r1, s1, ProjectHistoryAction.Restore, 1700000000000n, 1700000060000n, true)
    const id2 = builder.createString("v-1")
    const p2 = builder.createString("p-1")
    const r2 = builder.createString("r-1")
    const i2 = ProjectHistoryItem.createProjectHistoryItem(builder, id2, p2, r2, 0, ProjectHistoryAction.Save, 0n, 1700000000000n, false)
    const itemsVec = ProjectHistoryListMsg.createItemsVector(builder, [i1, i2])
    const listOff = ProjectHistoryListMsg.createProjectHistoryListMsg(builder, itemsVec)
    ProjectCatalogEnvelope.startProjectCatalogEnvelope(builder)
    ProjectCatalogEnvelope.addKind(builder, CatalogMessageKind.ProjectHistoryList)
    ProjectCatalogEnvelope.addProjectHistoryList(builder, listOff)
    const root = ProjectCatalogEnvelope.endProjectCatalogEnvelope(builder)
    builder.finish(root, "DTPC")

    const decoded = decodeProjectHistoryList(builder.asUint8Array().slice().buffer)
    assert.equal(decoded.length, 2)
    assert.equal(decoded[0]!.isCurrent, true)
    assert.equal(decoded[0]!.action, "restore")
    assert.equal(decoded[0]!.snapshotUrl, snap)
    assert.equal(decoded[1]!.isCurrent, false)
    assert.equal(decoded[1]!.action, "save")
    assert.equal(decoded[1]!.snapshotUrl, null)
  })

  it("formats ShanHaiBi history timestamps, descriptions, and renders labels cleanly", () => {
    const t0 = new Date(2026, 11, 10, 3, 48).getTime()
    assert.equal(formatHistoryTimestamp(t0), "2026.12.10 03:48")

    const versions: ProjectHistoryVersionItem[] = [
      {
        id: "h-cur",
        projectId: "p-1",
        revision: "r-cur",
        snapshotUrl: null,
        action: "save",
        restoreTargetTimestampMs: null,
        createdAtMs: t0,
        isCurrent: true,
      },
      {
        id: "h-old",
        projectId: "p-1",
        revision: "r-old",
        snapshotUrl: null,
        action: "save",
        restoreTargetTimestampMs: null,
        createdAtMs: t0,
        isCurrent: false,
      },
    ]

    assert.equal(formatHistoryDescription(versions[0]!, false), "当前正在使用的版本")
    assert.equal(formatHistoryDescription(versions[1]!, true), "当前仍保留的最早备份")

    const html = renderToStaticMarkup(
      React.createElement(HistoryModal, {
        open: false,
        onOpenChange: noop,
        projectId: "p-1",
        initialVersions: versions,
      }),
    )
    assert.equal(typeof html, "string")
  })
})
