import assert from "node:assert/strict"
import fs from "node:fs"
import path from "node:path"
import { describe, it } from "node:test"
import { Builder } from "flatbuffers"
import React from "react"
import { renderToStaticMarkup } from "react-dom/server"

import {
  decodeCloudSessionResponse,
  encodeCloudSessionRequest,
  normalizePublishedPayload,
} from "@/charts/publishedBoard"
import {
  DeploymentSettingsFields,
  defaultDeploymentSettings,
  normalizeDeploymentSettings,
} from "@/components/modals/DeploymentSettingsFields"
import { normalizeProjectWithExtras, type DeploymentSettingsConfig, type ProjectSettings } from "@/lib/api"
import { publishedUrl } from "@/lib/projects"
import {
  CatalogMessageKind,
  CloudSessionRespMsg,
  ProjectCatalogEnvelope,
  ProjectDetailMsg,
  ProjectEntryKind,
  ProjectRecordMeta,
} from "@/lib/generated/project-catalog/project_catalog"
import { decodeProjectDetail } from "@/lib/projectCatalogWire"
import {
  compilePublishedProjectBytes,
  decodePublishedProject,
} from "@/lib/publishedProject"

const REPO_ROOT = process.cwd()
const BACKEND_ROOT = path.join(REPO_ROOT, "backend\u200c")

describe("F04: Pure FlatBuffers DTPJ DeploymentSettings & DTPC CloudSession", () => {
  it("round-trips all 26 DeploymentSettings fields in DTPJ and preserves them in normalizePublishedPayload", () => {
    const dep: DeploymentSettingsConfig = {
      watermarkEnabled: true,
      watermarkText: "机密数字孪生",
      validityMode: "customExpiry",
      expiresAtMs: 1_900_000_000_000,
      oemTitle: "企业孪生门户",
      oemNavIcon: "/api/project-assets/nav/image/png",
      oemLoadingLogo: "/api/project-assets/logo/image/png",
      oemLoginBg: "/api/project-assets/bg/image/png",
      showToolbar: false,
      syncMode: "manual",
      accessMode: "iframeWhitelist",
      iframeWhitelist: ["https://trusted.local", "https://portal.example.com"],
      guestMode: true,
      guestPasswordRequired: true,
      guestPassword: "pass-42",
      mobileScale: false,
      customSlug: "smart-park-2026",
      cloudRenderEnabled: true,
      cloudMaxConcurrency: 12,
      cloudOverflowUrl: "/fallback",
      stunTurnUrls: ["stun:stun.example.org:3478", "turn:turn.example.org:3478"],
      editLocked: true,
      projectCode: "PRJ-CODE-01",
      cloudQuality: "balanced",
      cloudResolution: "2560x1440",
      cloudAspect: "21:9",
    }

    const bytes = compilePublishedProjectBytes({
      id: "11111111-1111-4111-8111-111111111111",
      name: "部署配置测试",
      kind: "project",
      folderId: null,
      tags: [],
      templateId: null,
      scene: { view: "board", cuboids: [] },
      boards: [
        {
          id: "22222222-2222-4222-8222-222222222222",
          name: "主看板",
          scene: { view: "board", cuboids: [] },
        },
      ],
      draftRevision: "rev-1",
      publishedHash: null,
      createdAt: "",
      updatedAt: "",
      publishedSlug: "smart-park-2026",
      projectSettings: { deployment: dep },
      mode: "published",
      exportedAtMs: 1_750_000_000_000,
    })

    const decoded = decodePublishedProject(bytes.slice().buffer as ArrayBuffer)
    assert.ok(decoded.deployment, "compilePublishedProjectBytes should fall back to projectSettings.deployment")
    assert.deepEqual(decoded.deployment, dep)

    const normalized = normalizePublishedPayload(decoded)
    assert.deepEqual(normalized.deployment, dep, "normalizePublishedPayload must preserve deployment")
  })

  it("preserves decoded.deployment across DTPC decodeProjectDetail and normalizeProjectWithExtras", () => {
    const dep: DeploymentSettingsConfig = {
      watermarkEnabled: true,
      watermarkText: "DTPC水印",
      validityMode: "permanent",
      showToolbar: true,
      syncMode: "realtime",
      accessMode: "directOnly",
      guestMode: false,
      guestPasswordRequired: false,
      mobileScale: true,
      customSlug: "dtpc-slug",
      cloudRenderEnabled: true,
      cloudMaxConcurrency: 2,
      cloudOverflowUrl: "/fallback",
      editLocked: false,
      cloudQuality: "high",
      cloudResolution: "1920x1080",
      cloudAspect: "16:9",
    }

    const dtpj = compilePublishedProjectBytes({
      id: "33333333-3333-4333-8333-333333333333",
      name: "DTPC项目",
      kind: "project",
      folderId: null,
      tags: [],
      templateId: null,
      scene: { view: "board", cuboids: [] },
      draftRevision: "rev-dtpc",
      publishedHash: null,
      createdAt: "",
      updatedAt: "",
      publishedSlug: "dtpc-slug",
      deployment: dep,
      mode: "editor",
    })

    const builder = new Builder(1024)
    const idOff = builder.createString("33333333-3333-4333-8333-333333333333")
    const nameOff = builder.createString("DTPC项目")
    const slugOff = builder.createString("dtpc-slug")
    ProjectRecordMeta.startProjectRecordMeta(builder)
    ProjectRecordMeta.addId(builder, idOff)
    ProjectRecordMeta.addName(builder, nameOff)
    ProjectRecordMeta.addKind(builder, ProjectEntryKind.Project)
    ProjectRecordMeta.addPublishedSlug(builder, slugOff)
    const metaOff = ProjectRecordMeta.endProjectRecordMeta(builder)

    const snapVec = ProjectDetailMsg.createDtpjSnapshotVector(builder, dtpj)
    const detailOff = ProjectDetailMsg.createProjectDetailMsg(builder, metaOff, snapVec)
    ProjectCatalogEnvelope.startProjectCatalogEnvelope(builder)
    ProjectCatalogEnvelope.addKind(builder, CatalogMessageKind.ProjectDetail)
    ProjectCatalogEnvelope.addProjectDetail(builder, detailOff)
    ProjectCatalogEnvelope.finishProjectCatalogEnvelopeBuffer(
      builder,
      ProjectCatalogEnvelope.endProjectCatalogEnvelope(builder),
    )

    const detailBytes = builder.asUint8Array().slice().buffer as ArrayBuffer
    const decoded = decodeProjectDetail(detailBytes)
    assert.deepEqual(decoded.deployment, dep)
    assert.deepEqual(decoded.projectSettings?.deployment, dep)

    const normalized = normalizeProjectWithExtras(decoded)
    assert.deepEqual(normalized.deployment, dep)
    assert.deepEqual(normalized.projectSettings?.deployment, dep)
  })

  it("encodes CloudSessionRequest and decodes CloudSessionResponse in pure DTPC FlatBuffers", () => {
    const reqBytes = encodeCloudSessionRequest("viewer-tab-1", "acquire")
    assert.equal(String.fromCharCode(...reqBytes.slice(4, 8)), "DTPC")

    const builder = new Builder(512)
    const overflowOff = builder.createString("/fallback")
    const sessionOff = builder.createString("viewer-tab-1")
    const stunVec = CloudSessionRespMsg.createStunTurnUrlsVector(builder, [
      builder.createString("stun:stun.example.org:3478"),
    ])
    const respOff = CloudSessionRespMsg.createCloudSessionRespMsg(
      builder,
      false,
      1,
      1,
      overflowOff,
      stunVec,
      sessionOff,
      30,
      true,
    )
    ProjectCatalogEnvelope.startProjectCatalogEnvelope(builder)
    ProjectCatalogEnvelope.addKind(builder, CatalogMessageKind.CloudSessionResponse)
    ProjectCatalogEnvelope.addCloudSessionResp(builder, respOff)
    ProjectCatalogEnvelope.finishProjectCatalogEnvelopeBuffer(
      builder,
      ProjectCatalogEnvelope.endProjectCatalogEnvelope(builder),
    )

    const decoded = decodeCloudSessionResponse(builder.asUint8Array().slice().buffer as ArrayBuffer)
    assert.equal(decoded.allowed, false)
    assert.equal(decoded.activeCount, 1)
    assert.equal(decoded.maxConcurrency, 1)
    assert.equal(decoded.overflowUrl, "/fallback")
    assert.deepEqual(decoded.stunTurnUrls, ["stun:stun.example.org:3478"])
    assert.equal(decoded.sessionId, "viewer-tab-1")
    assert.equal(decoded.ttlSec, 30)
    assert.equal(decoded.cloudRenderEnabled, true)
  })

  it("forces expiresAtMs=0 when validityMode is permanent and infers customExpiry when omitted with expiresAtMs>0", () => {
    const permanentBytes = compilePublishedProjectBytes({
      id: "44444444-4444-4444-8444-444444444444",
      name: "永久有效覆盖过期时间戳",
      kind: "project",
      folderId: null,
      tags: [],
      templateId: null,
      scene: { view: "board", cuboids: [] },
      draftRevision: "rev-perm",
      publishedHash: null,
      publishedSlug: null,
      createdAt: "",
      updatedAt: "",
      deployment: {
        validityMode: "permanent",
        expiresAtMs: 1_000_000_000_000,
      },
      mode: "published",
    })
    const decodedPerm = decodePublishedProject(permanentBytes.slice().buffer as ArrayBuffer)
    assert.equal(decodedPerm.deployment?.validityMode, "permanent")
    assert.equal(decodedPerm.deployment?.expiresAtMs, undefined)

    const inferredBytes = compilePublishedProjectBytes({
      id: "55555555-5555-4555-8555-555555555555",
      name: "省略validityMode推断customExpiry",
      kind: "project",
      folderId: null,
      tags: [],
      templateId: null,
      scene: { view: "board", cuboids: [] },
      draftRevision: "rev-inf",
      publishedHash: null,
      publishedSlug: null,
      createdAt: "",
      updatedAt: "",
      deployment: {
        expiresAtMs: 1_900_000_000_000,
      },
      mode: "published",
    })
    const decodedInf = decodePublishedProject(inferredBytes.slice().buffer as ArrayBuffer)
    assert.equal(decodedInf.deployment?.validityMode, "customExpiry")
    assert.equal(decodedInf.deployment?.expiresAtMs, 1_900_000_000_000)

    const defaults = defaultDeploymentSettings({
      deployment: {
        validityMode: "permanent",
        expiresAtMs: 1_000_000_000_000,
      },
    })
    assert.equal(defaults.validityMode, "permanent")
    assert.equal(defaults.expiresAtMs, 0)
  })
})

describe("F04: Editor UI & Pure-FlatBuffers Standalone Publish Runtime", () => {
  it("renders DeploymentSettingsFields tabs and syncs visitor settings defaults", () => {
    const settings: ProjectSettings = {
      visitorConfig: {
        watermark: "访客水印",
        requirePassword: true,
        password: "secret",
      },
      otherSettings: {
        title: "默认标题",
        favicon: "/favicon.ico",
      },
    }
    const init = defaultDeploymentSettings(settings)
    assert.equal(init.watermarkEnabled, true)
    assert.equal(init.watermarkText, "访客水印")
    assert.equal(init.guestPasswordRequired, true)
    assert.equal(init.guestPassword, "secret")
    assert.equal(init.oemTitle, "默认标题")

    const normalized = normalizeDeploymentSettings({
      ...init,
      customSlug: "  my-twin-slug  ",
      cloudMaxConcurrency: 99,
      iframeWhitelist: [" https://trusted.local ", ""],
    })
    assert.equal(normalized.customSlug, "my-twin-slug")
    assert.equal(normalized.cloudMaxConcurrency, 64)
    assert.deepEqual(normalized.iframeWhitelist, ["https://trusted.local"])

    const basicHtml = renderToStaticMarkup(
      React.createElement(DeploymentSettingsFields, {
        value: init,
        onChange: () => {},
        onExportDeployment: () => {},
      }),
    )
    assert.ok(basicHtml.includes("基础设置"))
    assert.ok(basicHtml.includes("高级设置"))
    assert.ok(basicHtml.includes("离线部署"))
    assert.ok(basicHtml.includes("云渲染 / 查看器"))
    assert.ok(basicHtml.includes("开启发布水印"))
    assert.ok(basicHtml.includes("OEM 页面标题"))

    const offlineHtml = renderToStaticMarkup(
      React.createElement(DeploymentSettingsFields, {
        value: init,
        onChange: () => {},
        onExportDeployment: () => {},
        defaultTab: "offline",
      }),
    )
    assert.ok(offlineHtml.includes("导出部署文件 (*-deploy.dtpj)"))

    const cloudHtml = renderToStaticMarkup(
      React.createElement(DeploymentSettingsFields, {
        value: init,
        onChange: () => {},
        defaultTab: "cloud",
      }),
    )
    assert.ok(cloudHtml.includes("本地云渲染模拟与硬件边界说明"))
    assert.ok(cloudHtml.includes("最大并发实例数"))
  })

  it("verifies publish/site and publish/dist have zero deploy.json / JSON.parse leftovers and enforce F04", () => {
    const indexHtml = fs.readFileSync(path.join(BACKEND_ROOT, "publish/site/index.html"), "utf8")
    const mainJs = fs.readFileSync(path.join(BACKEND_ROOT, "publish/site/main.js"), "utf8")
    const styleCss = fs.readFileSync(path.join(BACKEND_ROOT, "publish/site/style.css"), "utf8")
    const readme = fs.readFileSync(path.join(BACKEND_ROOT, "publish/README.md"), "utf8")

    for (const [name, content] of [
      ["index.html", indexHtml],
      ["main.js", mainJs],
      ["style.css", styleCss],
      ["README.md", readme],
    ]) {
      assert.equal(/deploy\.json|decodeDeploymentManifest|JSON\.parse|response\.json/.test(content), false, `${name} must not contain JSON deployment leftovers`)
    }

    assert.ok(indexHtml.includes("*-deploy.dtpj"))
    assert.ok(indexHtml.includes('accept=".dtpj'))
    assert.ok(indexHtml.includes("./style.css?v=m5-2"))
    assert.ok(indexHtml.includes("./main.js?v=m5-13"))
    assert.ok(indexHtml.includes(".zip,application/zip"))
    assert.ok(indexHtml.includes("oem-loading-logo"))
    assert.ok(indexHtml.includes("sync-refresh-btn"))
    assert.ok(indexHtml.includes("cloud-ime-btn"))
    assert.ok(indexHtml.includes("cloud-ime-overlay"))

    assert.ok(mainJs.includes("encodeCloudSessionRequest"))
    assert.ok(mainJs.includes("decodeCloudSessionResponse"))
    assert.ok(mainJs.includes("openOfflineProject(file)"))
    const offline = fs.readFileSync(path.join(BACKEND_ROOT, "editor/src/lib/portableProject.ts"), "utf8")
    assert.ok(offline.includes("file.arrayBuffer()"))
    assert.ok(offline.includes("decodePublishedProject(buffer)"))
    assert.ok(mainJs.includes("expiresAtMs"))
    assert.ok(mainJs.includes('deployment.validityMode === "permanent"'))
    assert.ok(mainJs.includes("checkClientIframeAccess"))
    assert.ok(mainJs.includes("extractPathSlug"))

    // Verify publishedUrl generates /publish/?project=<slug> (E2E oracle compatibility)
    const prevWindow = (globalThis as { window?: unknown }).window
    try {
      ;(globalThis as { window: { location: { origin: string } } }).window = {
        location: { origin: "http://127.0.0.1:8080" },
      }
      const link = publishedUrl("my-slug")
      assert.match(link, /\/publish\/\?project=my-slug$/)
    } finally {
      if (prevWindow === undefined) {
        delete (globalThis as { window?: unknown }).window
      } else {
        ;(globalThis as { window?: unknown }).window = prevWindow
      }
    }

    // Verify dist/* matches site/* byte-for-byte after build.sh
    for (const file of ["index.html", "main.js", "style.css"]) {
      const siteBytes = fs.readFileSync(path.join(BACKEND_ROOT, "publish/site", file))
      const distBytes = fs.readFileSync(path.join(BACKEND_ROOT, "publish/dist", file))
      assert.equal(Buffer.compare(siteBytes, distBytes), 0, `publish/dist/${file} must be byte-identical to publish/site/${file}`)
    }
  })

  it("verifies docs/SHANHAIBI_3D_PARITY_CHECKLIST.md integrity, doc IDs, disk paths, and M1-M4 VERIFIED status", () => {
    const checklistPath = path.join(REPO_ROOT, "docs/SHANHAIBI_3D_PARITY_CHECKLIST.md")
    const text = fs.readFileSync(checklistPath, "utf8")

    for (const stale of ["NO_FLATC", "deploy.json", "templates.json", "canvas_wire.rs", "16 Cesium placeholders"]) {
      assert.equal(text.includes(stale), false, `Checklist must not contain stale token: ${stale}`)
    }
    for (const docId of ["hxv08t", "pl6wt8nwn2vc4qzx", "mc3co6fqrtn5e9q4", "lug7t1nw2qxexygw", "lp5k0h"]) {
      assert.ok(text.includes(docId), `Checklist must document boundary doc ID: ${docId}`)
    }

    const lines = text.split("\n")
    const u72 = lines.find((l) => l.startsWith("| U7.2 |")) ?? ""
    const f101 = lines.find((l) => l.startsWith("| F10.1 |")) ?? ""
    assert.ok(u72.includes("17 Cesium placeholders"))
    assert.ok(f101.includes("17 Cesium placeholders"))

    const allowedVerified = new Set([
      "F01", "F02", "F03", "F04", "F05",
      "F06", "F07", "F08", "F09",
      "F10", "F11", "F12", "F13", "F14",
      "F15", "F16",
      "U1.1", "U1.2", "U1.3", "U1.4",
      "U2.1", "U2.2", "U2.3",
      "U3.1", "U3.2", "U3.3",
      "U4.1", "U4.2", "U4.3",
      "U5.1", "U5.2", "U5.3", "U5.4", "U5.5",
      "U6.4", "U7.1", "U7.2", "U7.3", "U7.4", "U7.5",
      "U8.1", "U8.2", "U8.3", "U9.1", "U9.2",
      "F1.1", "F1.2", "F1.3", "F1.4",
      "F2.1", "F2.2", "F2.3", "F2.4", "F2.5",
      "F3.1", "F3.2", "F3.3", "F3.4",
      "F4.1", "F4.2", "F4.3", "F4.4", "F4.5",
      "F5.1", "F5.2", "F5.3", "F5.4", "F5.5", "F5.6", "F5.7", "F5.8", "F5.9", "F5.10", "F5.11", "F5.12",
      "F6.1", "F6.2", "F6.3", "F6.4", "F6.5",
      "F7.1", "F7.2", "F7.3", "F7.4",
      "F8.1", "F8.2", "F8.3", "F8.4", "F8.5",
      "F9.1", "F9.2", "F9.3", "F9.4", "F9.5", "F9.6",
      "F10.1", "F10.2", "F10.3", "F10.4",
      "F11.1", "F11.2", "F11.3", "F11.4", "F11.5",
      "F12.1", "F12.2", "F12.3", "F12.4", "F12.5", "F12.6", "F12.7", "F12.8", "F12.9",
      "F13.1", "F13.2", "F13.3",
      "F14.1", "F14.2", "F14.3", "F14.4", "F14.5", "F14.6", "F14.7",
      "F15.1", "F15.2", "F15.3", "F15.4", "F15.5", "F15.6",
      "F16.1", "F16.2", "F16.3", "F16.4",
      "F17.1", "F17.2", "F17.3", "F17.4",
      "P01", "P02", "P03", "P04", "P05", "P06", "P07", "P08", "P09", "P10",
      "P11", "P12", "P13", "P14", "P15", "P16", "P17", "P18", "P19", "P20",
      "P21", "P22", "P23", "P24", "P25", "P26", "P27", "P28", "P29", "P30",
      "P31", "P32", "P33", "P34", "P35", "P36", "P37", "P38", "P39",
      "E1", "E2", "E3", "E4", "E5", "E6", "E7", "E8", "E9", "E10",
      "B1", "B2", "B3", "B4", "B5", "B6", "B7", "B8", "B9", "B10",
    ])
    for (const line of lines) {
      if (!line.startsWith("| ")) continue
      const cols = line.split("|").slice(1, -1).map((c) => c.trim())
      if (cols.length < 6 || cols[0] === "ID") continue
      if (cols[5].includes("VERIFIED")) {
        assert.ok(allowedVerified.has(cols[0]), `Row ${cols[0]} must not be marked VERIFIED before M5+`)
      }
      const locClean = cols[4].replace(/\[Planned:.*?\]/g, "")
      for (const match of locClean.matchAll(/`([^`]+)`/g)) {
        const tok = match[1] ?? ""
        if (!tok.includes("/")) continue
        const target = tok.split(" ")[0].replace(/\/$/, "")
        if (
          target.startsWith("engine-rs/") ||
          target.startsWith("backend\u200c/") ||
          target.startsWith("tests/") ||
          target.startsWith("docs/")
        ) {
          const checkPath = target.includes("*") ? path.dirname(target) : target
          assert.ok(fs.existsSync(path.join(REPO_ROOT, checkPath)), `Missing checklist path on disk: ${target}`)
        }
      }
    }
  })
})
