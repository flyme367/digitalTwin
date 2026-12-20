import assert from "node:assert/strict"
import { describe, it } from "node:test"
import React from "react"
import { renderToStaticMarkup } from "react-dom/server"
import { previewApiDomainReplacement } from "@/lib/apiDomainReplace"
import {
  decodeProjectDetail,
  encodeProjectExportReq,
  encodeProjectImportReq,
  encodeProjectUpsert,
} from "@/lib/projectCatalogWire"
import {
  CatalogMessageKind,
  ProjectCatalogEnvelope,
  ProjectDetailMsg,
  ProjectEntryKind,
  ProjectRecordMeta,
} from "@/lib/generated/project-catalog/project_catalog"
import { Builder, ByteBuffer } from "flatbuffers"
import type { DataSourceDef, Project, ProjectTemplate } from "@/lib/api"
import { TemplatePicker } from "@/components/CreateProjectDialog"
import { ApiDomainReplaceBody } from "@/components/modals/ApiDomainReplaceDialog"
import { Dialog } from "@/components/ui/dialog"
import { Workspace } from "@/components/Workspace"

function makeProject(overrides: Partial<Project> = {}): Project {
  return {
    id: "11111111-1111-4111-8111-111111111111",
    name: "智慧工厂看板",
    kind: "project",
    folderId: null,
    tags: [],
    templateId: "blank",
    scene: { view: "board", cuboids: [] },
    draftRevision: "rev-1",
    publishedHash: null,
    createdAt: "2026-12-01T00:00:00.000Z",
    updatedAt: "2026-12-02T00:00:00.000Z",
    deletedAt: null,
    pinnedAt: null,
    coverUrl: null,
    publishedSlug: null,
    ...overrides,
  }
}

describe("Project Management Web 1:1 Parity", () => {
  it("previewApiDomainReplacement matches endpoint, config URL keys, and _dynamicSourceBackup", () => {
    const sources = [
      {
        id: "ds-1",
        name: "生产API",
        type: "api",
        endpoint: "https://old.api.local/v1/stats",
        refreshSec: 10,
        sampleJson: "[]",
        updatedAt: "",
        config: {
          url: "https://old.api.local/v1/stats",
          baseUrl: "https://old.api.local",
          wsUrl: "wss://old.api.local/ws",
        },
      },
      {
        id: "ds-2",
        name: "快照API",
        type: "static",
        endpoint: "",
        refreshSec: 0,
        sampleJson: "[]",
        updatedAt: "",
        _dynamicSourceBackup: {
          endpoint: "https://old.api.local/v2/items",
          config: { bridgeUrl: "https://old.api.local/bridge" },
        },
      },
    ] as unknown as DataSourceDef[]

    const res = previewApiDomainReplacement(
      sources,
      "https://old.api.local",
      "https://prod.api.local",
    )
    assert.equal(res.matchedCount, 2)
    assert.equal(res.totalReplacements, 5)
    assert.ok(res.items.every((item) => item.after.includes("https://prod.api.local")))
    assert.equal(
      previewApiDomainReplacement(sources, "https://old.api.local", "https://old.api.local")
        .totalReplacements,
      0,
    )
  })

  it("encodes and decodes DTPC pinned, coverUrl, folderId (import), and dtpjSnapshot (export)", () => {
    const upsertBytes = encodeProjectUpsert({
      name: "置顶项目",
      pinned: true,
      coverUrl: "/api/project-assets/aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa/image/webp",
    })
    const upsertEnv = ProjectCatalogEnvelope.getRootAsProjectCatalogEnvelope(
      new ByteBuffer(upsertBytes),
    )
    assert.equal(upsertEnv.kind(), CatalogMessageKind.ProjectUpsert)
    const upsertMsg = upsertEnv.projectUpsert()!
    assert.equal(upsertMsg.hasPinned(), true)
    assert.equal(upsertMsg.pinned(), true)
    assert.equal(
      upsertMsg.coverUrl(),
      "/api/project-assets/aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa/image/webp",
    )
    assert.equal(upsertMsg.clearCoverUrl(), false)

    const clearCoverBytes = encodeProjectUpsert({ coverUrl: null })
    const clearEnv = ProjectCatalogEnvelope.getRootAsProjectCatalogEnvelope(
      new ByteBuffer(clearCoverBytes),
    )
    assert.equal(clearEnv.projectUpsert()!.clearCoverUrl(), true)

    const fakeDtpj = new Uint8Array([0, 0, 0, 0, 68, 84, 80, 74, 0, 0, 0, 0])
    const importBytes = encodeProjectImportReq({
      dtpjBytes: fakeDtpj,
      restoreDynamicSources: true,
      name: "导入项目",
      folderId: "44444444-4444-4444-8444-444444444444",
    })
    const importEnv = ProjectCatalogEnvelope.getRootAsProjectCatalogEnvelope(
      new ByteBuffer(importBytes),
    )
    assert.equal(
      importEnv.projectImportReq()!.folderId(),
      "44444444-4444-4444-8444-444444444444",
    )

    const exportBytes = encodeProjectExportReq({
      projectId: "p-1",
      convertDynamicToStatic: true,
      dtpjSnapshot: fakeDtpj,
    })
    const exportEnv = ProjectCatalogEnvelope.getRootAsProjectCatalogEnvelope(
      new ByteBuffer(exportBytes),
    )
    assert.equal(exportEnv.projectExportReq()!.dtpjSnapshotLength(), fakeDtpj.byteLength)

    const builder = new Builder(256)
    const idOff = builder.createString("p-meta")
    const nameOff = builder.createString("封面测试")
    const cover = "/api/project-assets/bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb/image/webp"
    const coverOff = builder.createString(cover)
    ProjectRecordMeta.startProjectRecordMeta(builder)
    ProjectRecordMeta.addId(builder, idOff)
    ProjectRecordMeta.addName(builder, nameOff)
    ProjectRecordMeta.addKind(builder, ProjectEntryKind.Project)
    ProjectRecordMeta.addPinnedAtMs(builder, 1_766_000_000_000n)
    ProjectRecordMeta.addCoverUrl(builder, coverOff)
    const metaOff = ProjectRecordMeta.endProjectRecordMeta(builder)
    ProjectDetailMsg.startProjectDetailMsg(builder)
    ProjectDetailMsg.addMeta(builder, metaOff)
    const detailOff = ProjectDetailMsg.endProjectDetailMsg(builder)
    ProjectCatalogEnvelope.startProjectCatalogEnvelope(builder)
    ProjectCatalogEnvelope.addKind(builder, CatalogMessageKind.ProjectDetail)
    ProjectCatalogEnvelope.addProjectDetail(builder, detailOff)
    const root = ProjectCatalogEnvelope.endProjectCatalogEnvelope(builder)
    ProjectCatalogEnvelope.finishProjectCatalogEnvelopeBuffer(builder, root)
    const bytes = builder.asUint8Array()
    const buf = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength)
    const decoded = decodeProjectDetail(buf as ArrayBuffer)
    assert.equal(decoded.coverUrl, cover)
    assert.equal(decoded.pinnedAt, new Date(1_766_000_000_000).toISOString())
  })

  it("renders Workspace with topbar template search, pinned-first order, real cover img, no SceneCanvas, and published hover actions", () => {
    const coverUrl =
      "/api/project-assets/cccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccc/image/webp"
    const oldPinned = makeProject({
      id: "pinned-old",
      name: "置顶旧项目",
      updatedAt: "2026-01-01T00:00:00.000Z",
      pinnedAt: "2026-12-19T12:00:00.000Z",
      coverUrl,
      publishedSlug: "live-slug-1",
    })
    const newUnpinned = makeProject({
      id: "unpinned-new",
      name: "最新草稿项目",
      updatedAt: "2026-12-19T10:00:00.000Z",
      pinnedAt: null,
      coverUrl: null,
      publishedSlug: null,
    })

    const html = renderToStaticMarkup(
      React.createElement(Workspace, {
        view: "projects",
        onViewChange: () => {},
        items: [newUnpinned, oldPinned],
        trashItems: [],
        templates: [],
        folderId: null,
        error: "",
        pending: false,
        onReload: () => {},
        onAction: () => {},
      }),
    )

    assert.ok(html.includes("输入关键词搜索模板"))
    assert.ok(html.includes(coverUrl))
    assert.ok(html.includes("全屏查看"))
    assert.ok(html.includes("进入编辑"))
    assert.ok(html.includes("已置顶"))
    assert.ok(html.includes("is-published"))
    assert.ok(!html.includes("scene-canvas"), "ProjectCard must not mount SceneCanvas")
    assert.ok(
      html.indexOf("置顶旧项目") < html.indexOf("最新草稿项目"),
      "Pinned project must render before newer unpinned project",
    )
  })

  it("renders 3-column TemplatePicker with 5 categories, 全部 tab, collapsible board size, and ApiDomainReplaceBody", () => {
    const templates: ProjectTemplate[] = [
      {
        id: "blank",
        category: "visualization",
        name: "空白项目",
        description: "空白大屏画布",
        suggestedName: "我的空白项目",
        scene: { view: "board", cuboids: [] },
        dtpjByteLength: 24576,
      },
      {
        id: "twin-1",
        category: "twin",
        name: "工厂底座场景",
        description: "3D 工厂底座",
        suggestedName: "工厂项目",
        scene: { view: "board", cuboids: [] },
        dtpjByteLength: 40960,
      },
    ]

    const pickerHtml = renderToStaticMarkup(
      React.createElement(
        Dialog,
        { open: true },
        React.createElement(TemplatePicker, {
          templates,
          busy: false,
          setBusy: () => {},
          onCreate: async () => {},
          onCreated: () => {},
        }),
      ),
    )
    for (const label of ["大屏看板", "数字孪生", "物理和仿真", "GIS和地图", "BI报表看板", "全部"]) {
      assert.ok(pickerHtml.includes(label), `expected TemplatePicker label: ${label}`)
    }
    assert.ok(pickerHtml.includes("· 项目信息 ： 大小24KB"))
    assert.ok(pickerHtml.includes("看板尺寸：1920 × 1080"))
    assert.ok(!pickerHtml.includes('id="new-project-board-size-panel"'), "board size should start collapsed")

    const replaceHtml = renderToStaticMarkup(
      React.createElement(
        Dialog,
        { open: true },
        React.createElement(ApiDomainReplaceBody, {
          project: makeProject(),
          initialSources: [
            {
              id: "ds-api",
              name: "测试API",
              type: "api",
              endpoint: "https://old.example.com/a",
              refreshSec: 10,
              sampleJson: "[]",
              updatedAt: "",
            },
          ],
          initialRevision: "rev-1",
          onClose: () => {},
        }),
      ),
    )
    assert.ok(replaceHtml.includes("API 域名替换"))
    assert.ok(replaceHtml.includes("原 API 域名"))
    assert.ok(replaceHtml.includes("新 API 域名"))
    assert.ok(replaceHtml.includes("替换预览"))
  })
})
