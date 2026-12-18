import assert from "node:assert/strict"
import { describe, it } from "node:test"
import React from "react"
import { renderToStaticMarkup } from "react-dom/server"
import { ByteBuffer } from "flatbuffers"

import { decodeKitScene3dPayload, encodeKitSnapshot } from "@/kits/wire"
import { KitSnapshot } from "@/kits/protocol/kit"
import { setBlockedTestImageryDomainsOverride } from "@/lib/testImageryPolicy"
import { scanProjectAssets } from "@/components/modals/AssetCheckModal"
import {
  ProjectDialogBody,
  collectPublishB7Errors,
  executeWithB7Guard,
} from "@/components/ProjectDialogs"
import type { ProjectWithExtras } from "@/lib/api"
import { createDefaultTwinScene, type EditableBoard } from "@/lib/editorTypes"

const noop = async () => {}

function makeTwinBoardWithNodes(
  boardId: string,
  nodes: NonNullable<ReturnType<typeof createDefaultTwinScene>["nodes"]>,
): EditableBoard {
  const twin = createDefaultTwinScene()
  twin.nodes = nodes
  return {
    id: boardId,
    name: "GIS测试看板",
    scene: {
      view: "board",
      cuboids: [
        {
          id: "wt-1",
          name: "鲸孪生",
          category: "3d",
          presetId: "3d-whaletwin",
          center: [0, 0, 0],
          size: [8, 1, 5],
          color: [0.2, 0.5, 0.8],
          twinScene: { view: "scene", ...twin, cuboids: [] },
        },
      ],
    },
  }
}

describe("M3.3 B7 Built-In Test Imagery Production Guard", () => {
  it("keeps draft mode as warn and escalates to error in production mode across all GIS imagery shapes", () => {
    const flagBoard = makeTwinBoardWithNodes("b-flag", [
      {
        id: "img-1",
        name: "内置测试底图",
        kind: "gisImagery",
        props: { isTestImagery: true, projection: "webMercator" },
      },
    ])

    const draftIssues = scanProjectAssets([flagBoard])
    const draftB7 = draftIssues.filter((i) => i.category === "GIS底图")
    assert.equal(draftB7.length, 1)
    assert.equal(draftB7[0]?.severity, "warn")

    const prodIssues = scanProjectAssets([flagBoard], null, null, [], { mode: "production" })
    const prodB7 = prodIssues.filter((i) => i.category === "GIS底图")
    assert.equal(prodB7.length, 1)
    assert.equal(prodB7[0]?.severity, "error")
    assert.match(prodB7[0]!.message, /测试影像.*生产|禁止用于生产/)

    // kebab-case is-test-imagery and camelCase string flag on gisImagery nodes
    const kebabAndUrlBoard = makeTwinBoardWithNodes("b-kebab-url", [
      {
        id: "img-kebab",
        name: "Kebab测试底图",
        kind: "gisImagery",
        props: { "is-test-imagery": true },
      },
      {
        id: "img-flag-str",
        name: "Flag测试底图",
        kind: "gisImagery",
        props: { isTestImagery: "1", urlTemplate: "https://tiles.example.com/{z}/{x}/{y}.png" },
      },
    ])
    const kebabProd = scanProjectAssets([kebabAndUrlBoard], null, null, [], { mode: "production" })
      .filter((i) => i.category === "GIS底图")
    assert.equal(kebabProd.length, 2)
    assert.ok(kebabProd.every((i) => i.severity === "error"))

    // layer.nodeExt & layer.kit.source.pieces (gis-imagery / gisImagery)
    const layerAndKitBoard: EditableBoard = {
      id: "b-layer-kit",
      name: "图层与套件看板",
      scene: {
        view: "board",
        cuboids: [
          {
            id: "layer-ext-gis",
            name: "Ext影像图层",
            category: "3d",
            center: [0, 0, 0],
            size: [1, 1, 1],
            color: [1, 1, 1],
            nodeKind: "gisImagery",
            nodeExt: {
              isTestImagery: true,
              url: "https://tiles.example.com/gis/tile/{z}/{x}/{y}.png",
            },
          },
          {
            id: "layer-kit-gis",
            name: "Kit影像图层",
            category: "suite",
            center: [0, 0, 0],
            size: [4, 1, 3],
            color: [1, 1, 1],
            kit: {
              templateId: "city-builder",
              widgetType: "widget.3d.city-builder",
              source: {
                uid: "root-kit",
                pieces: [
                  {
                    uid: "piece-gis-1",
                    name: "套件测试影像",
                    type: "gis-imagery",
                    options: { "is-test-imagery": true },
                  },
                  {
                    uid: "piece-gis-nested",
                    type: "group",
                    pieces: [
                      {
                        uid: "piece-gis-2",
                        name: "嵌套套件测试影像",
                        widgetType: "gisImagery",
                        options: { isTestImagery: true, urlTemplate: "https://tiles.example.com/map/{z}/{x}/{y}.jpg" },
                      },
                    ],
                  },
                ],
              },
            },
          },
        ],
      },
    }
    const layerKitB7 = scanProjectAssets([layerAndKitBoard], null, null, [], { mode: "production" })
      .filter((i) => i.category === "GIS底图")
    assert.equal(layerKitB7.length, 3)
    assert.ok(layerKitB7.every((i) => i.severity === "error"))
  })

  it("does not flag clean production imagery or non-GIS video nodes with test flags", () => {
    const cleanAndVideoBoard: EditableBoard = {
      id: "b-clean-video",
      name: "正式影像与视频看板",
      scene: {
        view: "board",
        cuboids: [
          {
            id: "wt-clean",
            name: "鲸孪生",
            category: "3d",
            presetId: "3d-whaletwin",
            center: [0, 0, 0],
            size: [8, 1, 5],
            color: [0.2, 0.5, 0.8],
            twinScene: {
              view: "scene",
              ...createDefaultTwinScene(),
              nodes: [
                {
                  id: "gis-prod",
                  name: "正式影像服务",
                  kind: "gisImagery",
                  props: {
                    isTestImagery: false,
                    urlTemplate: "https://tiles.example.com/sat/{z}/{x}/{y}.png",
                  },
                },
                {
                  id: "video-fusion",
                  name: "道路监控融合",
                  kind: "videoFusion",
                  props: {
                    isTestImagery: true,
                    videoUrl: "https://media.example.com/video/sample.m3u8",
                  },
                },
              ],
              cuboids: [],
            },
          },
          {
            id: "kit-video",
            name: "视频套件",
            category: "suite",
            center: [0, 0, 0],
            size: [2, 1, 2],
            color: [1, 1, 1],
            kit: {
              templateId: "video-kit",
              widgetType: "widget.media.video",
              source: {
                uid: "video-root",
                pieces: [
                  {
                    uid: "video-piece",
                    type: "video",
                    options: { isTestImagery: true, url: "https://media.example.com/video/sample.m3u8" },
                  },
                ],
              },
            },
          },
        ],
      },
    }

    const issues = scanProjectAssets([cleanAndVideoBoard], null, null, [], { mode: "production" })
    assert.equal(issues.filter((i) => i.category === "GIS底图").length, 0)
  })

  it("renders B7 production block banner in ProjectDialogBody and blocks submit/export callbacks", async () => {
    const testBoard = makeTwinBoardWithNodes("b-pub-block", [
      {
        id: "img-block",
        name: "测试影像图层",
        kind: "gisImagery",
        props: { isTestImagery: true },
      },
    ])
    const blockedProject: ProjectWithExtras = {
      id: "proj-b7",
      name: "B7测试项目",
      kind: "project",
      folderId: null,
      tags: [],
      templateId: null,
      scene: testBoard.scene,
      boards: [testBoard],
      draftRevision: "rev-1",
      publishedHash: null,
      createdAt: "2026-12-01T00:00:00Z",
      updatedAt: "2026-12-01T00:00:00Z",
      publishedSlug: null,
    }

    const blockedHtml = renderToStaticMarkup(
      React.createElement(ProjectDialogBody, {
        action: { kind: "publish", project: blockedProject },
        destinations: [],
        onClose: noop,
        onSubmit: noop,
        onExportDeployment: noop,
      }),
    )
    assert.ok(blockedHtml.includes('data-testid="b7-production-block"'))
    assert.match(blockedHtml, /测试影像.*生产|禁止用于生产/)
    assert.match(blockedHtml, /<button[^>]*disabled[^>]*>[\s\S]*?导出部署文件/)
    assert.match(blockedHtml, /<button[^>]*disabled[^>]*>[\s\S]*?发布/)

    const b7Errors = collectPublishB7Errors(blockedProject)
    assert.equal(b7Errors.length, 1)
    let called = false
    const blockedOutcome = await executeWithB7Guard(b7Errors, async () => {
      called = true
    })
    assert.equal(blockedOutcome.blocked, true)
    assert.equal(called, false)
    assert.match(blockedOutcome.message ?? "", /测试影像.*生产|禁止用于生产/)

    // Clean production project renders without B7 block and allows publish/export
    const cleanBoard = makeTwinBoardWithNodes("b-pub-clean", [
      {
        id: "img-ok",
        name: "正式底图",
        kind: "gisImagery",
        props: { isTestImagery: false, urlTemplate: "https://tiles.example.com/{z}/{x}/{y}.png" },
      },
      {
        id: "video-ok",
        name: "视频",
        kind: "videoFusion",
        props: { isTestImagery: true, videoUrl: "https://media.example.com/video/sample.m3u8" },
      },
    ])
    const cleanProject: ProjectWithExtras = {
      ...blockedProject,
      id: "proj-clean",
      scene: cleanBoard.scene,
      boards: [cleanBoard],
    }

    const cleanHtml = renderToStaticMarkup(
      React.createElement(ProjectDialogBody, {
        action: { kind: "publish", project: cleanProject },
        destinations: [],
        onClose: noop,
        onSubmit: noop,
        onExportDeployment: noop,
      }),
    )
    assert.ok(!cleanHtml.includes('data-testid="b7-production-block"'))

    const cleanErrors = collectPublishB7Errors(cleanProject)
    assert.equal(cleanErrors.length, 0)
    const allowedOutcome = await executeWithB7Guard(cleanErrors, async () => {
      called = true
    })
    assert.equal(allowedOutcome.blocked, false)
    assert.equal(called, true)

    // Offline tab export button (*-deploy.dtpj) in DeploymentSettingsFields must also be disabled when hasB7Block is true
    const blockedOfflineHtml = renderToStaticMarkup(
      React.createElement(ProjectDialogBody, {
        action: { kind: "publish", project: blockedProject },
        destinations: [],
        onClose: noop,
        onSubmit: noop,
        onExportDeployment: noop,
        defaultDeploymentTab: "offline",
      }),
    )
    const blockedOfflineBtnMatch = blockedOfflineHtml.match(
      /(<button\b[^>]*>)(?:(?!<button\b)[\s\S])*?导出部署文件 \(\*-deploy\.dtpj\)/,
    )
    assert.ok(blockedOfflineBtnMatch, "expected offline export button in blocked dialog")
    assert.match(blockedOfflineBtnMatch[1]!, /(?:\s)disabled(?:=""|\s|>)/)

    const cleanOfflineHtml = renderToStaticMarkup(
      React.createElement(ProjectDialogBody, {
        action: { kind: "publish", project: cleanProject },
        destinations: [],
        onClose: noop,
        onSubmit: noop,
        onExportDeployment: noop,
        defaultDeploymentTab: "offline",
      }),
    )
    const cleanOfflineBtnMatch = cleanOfflineHtml.match(
      /(<button\b[^>]*>)(?:(?!<button\b)[\s\S])*?导出部署文件 \(\*-deploy\.dtpj\)/,
    )
    assert.ok(cleanOfflineBtnMatch, "expected offline export button in clean dialog")
    assert.equal(/(?:\s)disabled(?:=""|\s|>)/.test(cleanOfflineBtnMatch[1]!), false)
  })

  it("catches deeply nested layer.twinScene.cuboids[].twinScene.nodes, all GIS URL/flag aliases, and multi-board fore/back", () => {
    const nestedTwin = createDefaultTwinScene()
    nestedTwin.nodes = [
      {
        id: "hidden-test-img",
        name: "深层嵌套测试影像",
        kind: "gisImagery",
        props: { isTestImagery: true },
      },
      {
        id: "flag-bool-kebab",
        name: "布尔kebab标志",
        kind: "gisImagery",
        props: { "is-test-imagery": true },
      },
      {
        id: "flag-str-1",
        name: "字符串1标志",
        kind: "gisImagery",
        props: { isTestImagery: "1" },
      },
      {
        id: "flag-str-upper",
        name: "大写TRUE标志",
        kind: "gisImagery",
        props: { "is-test-imagery": "TRUE" },
      },
      {
        id: "alias-flag-str",
        name: "字符串真值标志",
        kind: "gisImagery",
        props: { isTestImagery: "true" },
      },
      {
        id: "alias-flag-num",
        name: "数值真值标志",
        kind: "gisImagery",
        props: { "is-test-imagery": 1 },
      },
      {
        id: "safe-video-aliases",
        name: "安全视频融合",
        kind: "videoFusion",
        props: {
          isTestImagery: true,
          "is-test-imagery": true,
          "image-address": "https://media.example.com/video/sample.m3u8",
          baseMapUrl: "https://media.example.com/video/sample.m3u8",
          url_template: "https://media.example.com/video/sample.m3u8",
        },
      },
    ]

    const deepBoard: EditableBoard = {
      id: "b-deep",
      name: "深层嵌套看板",
      scene: {
        view: "board",
        cuboids: [
          {
            id: "wt-outer",
            name: "外层鲸孪生",
            category: "3d",
            presetId: "3d-whaletwin",
            center: [0, 0, 0],
            size: [8, 1, 5],
            color: [0.2, 0.5, 0.8],
            twinScene: {
              view: "scene",
              ...createDefaultTwinScene(),
              nodes: [],
              cuboids: [
                {
                  id: "wt-inner",
                  name: "内层鲸孪生",
                  category: "3d",
                  presetId: "3d-whaletwin",
                  center: [0, 0, 0],
                  size: [4, 1, 4],
                  color: [0.2, 0.5, 0.8],
                  twinScene: { view: "scene", ...nestedTwin, cuboids: [] },
                },
              ],
            },
          },
        ],
      },
    }

    const deepIssues = scanProjectAssets([deepBoard], null, null, [], { mode: "production" })
      .filter((i) => i.category === "GIS底图")
    assert.equal(deepIssues.length, 6)
    assert.ok(deepIssues.every((i) => i.severity === "error"))

    // Multi-board foreboard / backboard in boards[1] must be caught by collectPublishB7Errors
    const cleanBoard0: EditableBoard = {
      id: "b-0",
      name: "干净主板",
      scene: { view: "board", cuboids: [] },
    }
    const board1WithForeBack: EditableBoard = {
      id: "b-1",
      name: "第二看板",
      scene: {
        view: "board",
        cuboids: [],
        foreboard: {
          view: "scene",
          ...createDefaultTwinScene(),
          nodes: [
            {
              id: "b1-fore-img",
              name: "第二看板前景测试影像",
              kind: "gisImagery",
              props: { isTestImagery: true },
            },
          ],
          cuboids: [],
        },
        backboard: {
          view: "scene",
          ...createDefaultTwinScene(),
          nodes: [
            {
              id: "b1-back-img",
              name: "第二看板背景测试影像",
              kind: "gisImagery",
              props: { "is-test-imagery": "true" },
            },
          ],
          cuboids: [],
        },
      },
    }

    const multiBoardProject: ProjectWithExtras = {
      id: "proj-multi-foreback",
      name: "多看板前背景B7测试",
      kind: "project",
      folderId: null,
      tags: [],
      templateId: null,
      scene: cleanBoard0.scene,
      boards: [cleanBoard0, board1WithForeBack],
      draftRevision: "rev-1",
      publishedHash: null,
      createdAt: "2026-12-01T00:00:00Z",
      updatedAt: "2026-12-01T00:00:00Z",
      publishedSlug: null,
    }

    const multiErrors = collectPublishB7Errors(multiBoardProject)
    assert.equal(multiErrors.length, 2)
    assert.ok(multiErrors.every((i) => i.severity === "error" && i.category === "GIS底图"))

    // Passing explicit options.foreboard/options.backboard (even null) only overrides primary board (boards[0]);
    // secondary boards[1..] must still be scanned for foreboard/backboard test imagery.
    const overrideWithDirtySecondary = collectPublishB7Errors(multiBoardProject, {
      boards: [cleanBoard0, board1WithForeBack],
      foreboard: null,
      backboard: null,
    })
    assert.equal(overrideWithDirtySecondary.length, 2)
    assert.ok(
      overrideWithDirtySecondary.every((i) => i.severity === "error" && i.category === "GIS底图"),
    )

    // Explicit primary foreboard/backboard null overrides suppress boards[0] fore/back when secondary boards are clean
    // (and ignore stale project.boards when options.boards is supplied).
    const dirtyForeBoard0: EditableBoard = {
      id: "b-0-dirty-fore",
      name: "主板脏前景",
      scene: {
        view: "board",
        cuboids: [],
        foreboard: {
          view: "scene",
          ...createDefaultTwinScene(),
          nodes: [
            {
              id: "b0-fore-img",
              name: "主板前景测试影像",
              kind: "gisImagery",
              props: { isTestImagery: true },
            },
          ],
          cuboids: [],
        },
      },
    }
    const cleanBoard1: EditableBoard = {
      id: "b-1-clean",
      name: "干净第二看板",
      scene: { view: "board", cuboids: [] },
    }
    const overridePrimaryCleanSecondary = collectPublishB7Errors(multiBoardProject, {
      boards: [dirtyForeBoard0, cleanBoard1],
      foreboard: null,
      backboard: null,
    })
    assert.equal(overridePrimaryCleanSecondary.length, 0)
  })

  it("preserves B7 test-imagery flags and urlTemplate in DTKT while omitting blocked domains from mediaUrls and stripping unsafe URLs", () => {
    setBlockedTestImageryDomainsOverride(["gis.test"])
    try {
      const encoded = encodeKitSnapshot({
        id: "kit-b7-dtkt",
        name: "KitB7Dtkt",
        center: [0, 0, 0],
        size: [10, 1, 8],
        color: [1, 1, 1],
        kit: {
          templateId: "city-builder",
          widgetType: "widget.3d.city-builder",
          source: {
            uid: "root",
            type: "widget.3d.city-builder",
            options: {},
            pieces: [
              {
                uid: "gis-b7",
                type: "gis-imagery",
                options: {
                  isTestImagery: true,
                  urlTemplate: "https://sub.staging.gis.test/tiles/{z}/{x}/{y}.png",
                  badUrl: "javascript:alert(1)",
                },
                pieces: [],
              },
            ],
          },
        },
      })
      assert.ok(encoded)
      for (const url of encoded.mediaUrls.values()) {
        assert.equal(url.includes("sub.staging.gis.test"), false)
        assert.equal(url.startsWith("javascript:"), false)
      }
      const snap = KitSnapshot.getRootAsKitSnapshot(new ByteBuffer(encoded.snapshot)).unpack()
      const s3d = decodeKitScene3dPayload(snap.scene3d)
      assert.ok(s3d)
      assert.equal(s3d.pieces[0]?.options?.isTestImagery, true)
      assert.equal(
        s3d.pieces[0]?.options?.urlTemplate,
        "https://sub.staging.gis.test/tiles/{z}/{x}/{y}.png",
      )
      assert.equal(s3d.pieces[0]?.options?.badUrl, "")
    } finally {
      setBlockedTestImageryDomainsOverride(null)
    }
  })
})
