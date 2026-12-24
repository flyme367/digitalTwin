import assert from "node:assert/strict"
import fs from "node:fs"
import path from "node:path"
import { describe, it } from "node:test"
import { fileURLToPath } from "node:url"
import * as React from "react"
import { renderToStaticMarkup } from "react-dom/server"
import { ComponentRail, filterComponentPresets } from "@/components/ComponentRail"
import { InspectorPanel } from "@/components/InspectorPanel"
import { LayerList } from "@/components/LayerList"
import { Twin3DCardThumb } from "@/components/Twin3DMenuIcons"
import { PanoramaSkyInspector } from "@/components/inspector/PanoramaSkyInspector"
import { applyNodeSchemaOptionPatch } from "@/components/inspector/TwinNodeInspector"
import { TooltipProvider } from "@/components/ui/tooltip"
import { kitPieceOptionDefinitionsFor, resolve3dNodeSchemaType } from "@/kits/optionSchema"
import {
  DEFAULT_BOARD_SETTINGS,
  createDefaultTwinScene,
  type EditableScene,
  type Twin3DPreset,
} from "@/lib/editorTypes"
import { getTwin3DSecondaryCategories } from "@/lib/twin3dCatalog"
import type { ProjectBoard, Scene } from "@/lib/projects"
import { compilePublishedProjectBytes, decodePublishedProject } from "@/lib/publishedProject"
import { TWIN_3D_PRESETS } from "@/lib/twin3dCatalog"
import {
  collectDocumentBinaryAssetUrls,
  serializeCanvasDocument,
} from "@/lib/twinRenderer"
import {
  TWIN_PANORAMA_CUBE_FACES,
  TWIN_PANORAMA_PRESETS,
  resolvePanoramaPresetTextureUrl,
  type TwinSceneNode,
} from "@/lib/twinSceneTypes"
import { decodeCanvasDocumentToBoard } from "@/lib/twinSceneWire"

const HERE = path.dirname(fileURLToPath(import.meta.url))
const EDITOR_ROOT = path.resolve(HERE, "../..")
const PANORAMA_ASSETS_DIR = path.resolve(EDITOR_ROOT, "../kits/panorama")
const noop = () => {}

function makeTwinEditScene(overrides: Partial<EditableScene> = {}): EditableScene {
  const base = createDefaultTwinScene("3d-whaletwin")
  return {
    ...base,
    view: "scene",
    cuboids: [],
    ...overrides,
  }
}

function makePanoramaFolderAndNodes(): TwinSceneNode[] {
  const folder: TwinSceneNode = {
    id: "group-panorama",
    name: "全景层",
    kind: "transformGroup",
    visible: true,
    selectable: true,
    position: [0, 0, 0],
    rotationDeg: [0, 0, 0],
    scale: [1, 1, 1],
    children: ["pano-clear", "pano-sky2"],
    props: { folderRole: "panorama", isBuiltinGroup: true },
  }
  const clearNode: TwinSceneNode = {
    id: "pano-clear",
    name: "晴空",
    parentId: "group-panorama",
    kind: "panorama",
    visible: true,
    selectable: true,
    position: [0, 0, 0],
    rotationDeg: [0, 0, 0],
    scale: [1, 1, 1],
    props: {
      presetId: "clear",
      enable: true,
      enabled: true,
      "panorama-texture-type": "single",
      "panorama-type-video": "image",
      "panorama-color": "#ffffffff",
      "skybox-color": "#000000",
      "panorama-texture-intensity": 1.2,
      "follow-camera": "cam-main",
      followCameraId: "cam-main",
      "allow-pick": true,
    },
  }
  const sky2Node: TwinSceneNode = {
    id: "pano-sky2",
    name: "天空2",
    parentId: "group-panorama",
    kind: "panorama",
    visible: true,
    selectable: true,
    position: [0, 0, 0],
    rotationDeg: [0, 0, 0],
    scale: [1, 1, 1],
    props: {
      presetId: "sky-2",
      enable: true,
      enabled: true,
      "panorama-texture-type": "single",
      "panorama-type-video": "image",
      "panorama-color": "#ffeeddff",
      "skybox-color": "#000000",
      "panorama-texture-intensity": 0.9,
      "follow-camera": "cam-main",
      followCameraId: "cam-main",
      "allow-pick": true,
    },
  }
  return [...(createDefaultTwinScene("3d-whaletwin").nodes ?? []), folder, clearNode, sky2Node]
}

describe("ShanHaiBi 全景天空 (摄影半球 | v4.7.14) Full Parity", () => {
  it("provides all 7 panorama assets on disk and exposes 资源库 > 模型 > 全景天空 presets without altering /kits/assets count", () => {
    assert.equal(TWIN_PANORAMA_PRESETS.length, 7)
    for (const preset of TWIN_PANORAMA_PRESETS) {
      const mainFile = path.join(PANORAMA_ASSETS_DIR, `${preset.id}.webp`)
      const thumbFile = path.join(PANORAMA_ASSETS_DIR, `${preset.id}-thumb.webp`)
      assert.ok(fs.existsSync(mainFile), `Missing panorama file ${mainFile}`)
      assert.ok(fs.existsSync(thumbFile), `Missing panorama thumb ${thumbFile}`)
      assert.equal(resolvePanoramaPresetTextureUrl(preset.id), `/kits/panorama/${preset.id}.webp`)
    }

    const catalogPanos = filterComponentPresets({
      is3DMode: true,
      themeTab: "dark",
      activeCategory: "model",
      subCategory: "全景天空",
      normalizedQuery: "",
    })
    assert.equal(catalogPanos.length, 7)
    assert.deepEqual(
      catalogPanos.map((p) => p.name),
      ["晴空", "天空2", "天空3", "天空4", "天空5", "天空6", "天空7"],
    )
    assert.equal(
      TWIN_3D_PRESETS.some((p) => p.id.startsWith("3d-sky-hdr-")),
      false,
      "synthetic non-ShanHaiBi HDR/IBL sky cards must not exist in catalog",
    )
    for (const p of TWIN_3D_PRESETS.filter((item) => item.nodeKind === "panorama")) {
      assert.equal(p.twinCategory, "model")
      assert.ok(p.thumbnailUrl?.startsWith("/kits/panorama/"))
      assert.equal(p.assetUrl, undefined)
    }

    const railHtml = renderToStaticMarkup(
      React.createElement(
        TooltipProvider,
        null,
        React.createElement(ComponentRail, {
          mode: "3d",
          disabled: false,
          onAddPreset: noop,
        }),
      ),
    )
    assert.ok(railHtml.includes("三维模型分类"))
    assert.ok(railHtml.includes("模型"))
    const secondaryCats = getTwin3DSecondaryCategories("model")
    assert.ok(
      secondaryCats.some((item) => item.id === "全景天空" && item.group === "模型库"),
      "expected 模型库 > 全景天空 secondary category",
    )
    const clearThumbHtml = renderToStaticMarkup(
      React.createElement(Twin3DCardThumb, {
        preset: catalogPanos[0] as Twin3DPreset,
      }),
    )
    assert.ok(clearThumbHtml.includes('src="/kits/panorama/clear-thumb.webp"'))
  })

  it("round-trips single, video, and 6-face cubemap panorama nodes losslessly across DTCD & DTPJ and collects assets", () => {
    const hdrUrl = "/api/project-assets/deadbeef1111/image/vnd.radiance"
    const videoUrl = "/api/project-assets/deadbeef2222/video/mp4"
    const faceUrls = TWIN_PANORAMA_CUBE_FACES.map(
      (face) => `/api/project-assets/deadbeef3333/${face}/image/png`,
    )
    const nodes: TwinSceneNode[] = [
      {
        id: "group-panorama",
        name: "全景层",
        kind: "transformGroup",
        visible: true,
        selectable: true,
        position: [0, 0, 0],
        rotationDeg: [0, 0, 0],
        scale: [1, 1, 1],
        children: ["pano-single", "pano-video", "pano-cube"],
        props: { folderRole: "panorama", isBuiltinGroup: true },
      },
      {
        id: "pano-single",
        name: "晴空",
        parentId: "group-panorama",
        kind: "panorama",
        visible: true,
        selectable: true,
        position: [0, 0, 0],
        rotationDeg: [0, 0, 0],
        scale: [1, 1, 1],
        props: {
          presetId: "clear",
          enable: true,
          "panorama-texture-type": "single",
          "panorama-type-video": "image",
          "panorama-texture": hdrUrl,
          "panorama-color": "#aabbccff",
          "panorama-texture-intensity": 1.5,
          "follow-camera": "cam-main",
          "allow-pick": false,
        },
      },
      {
        id: "pano-video",
        name: "天空2",
        parentId: "group-panorama",
        kind: "panorama",
        visible: true,
        selectable: true,
        position: [0, 0, 0],
        rotationDeg: [0, 0, 0],
        scale: [1, 1, 1],
        props: {
          presetId: "sky-2",
          enable: false,
          "panorama-texture-type": "single",
          "panorama-type-video": "video",
          "panorama-texture-video": videoUrl,
          "panorama-color": "#ffffffff",
          "panorama-texture-intensity": 0.8,
        },
      },
      {
        id: "pano-cube",
        name: "天空3",
        parentId: "group-panorama",
        kind: "panorama",
        visible: true,
        selectable: true,
        position: [0, 0, 0],
        rotationDeg: [0, 0, 0],
        scale: [1, 1, 1],
        props: {
          presetId: "sky-3",
          enable: true,
          "panorama-texture-type": "multi",
          cubePx: faceUrls[0],
          cubePy: faceUrls[1],
          cubePz: faceUrls[2],
          cubeNx: faceUrls[3],
          cubeNy: faceUrls[4],
          cubeNz: faceUrls[5],
          "skybox-color": "#112233",
          "panorama-texture-intensity": 1.8,
        },
      },
    ]

    const base = createDefaultTwinScene("3d-whaletwin")
    const scene: Scene = {
      ...base,
      view: "scene",
      cuboids: [],
      nodes,
    }
    const wire = serializeCanvasDocument({
      activeBoard: {
        id: "board-pano",
        name: "3D空场景",
        scene,
        settings: DEFAULT_BOARD_SETTINGS,
      },
      selectedIds: [],
      mode: "editor",
    })
    assert.equal(wire.mediaUrls.has(videoUrl), true)
    for (const faceUrl of faceUrls) {
      assert.equal(wire.mediaUrls.has(faceUrl), true)
    }

    const binaryUrls = collectDocumentBinaryAssetUrls({
      mode: "editor",
      activeBoard: {
        id: "board-pano",
        name: "3D空场景",
        scene,
        settings: DEFAULT_BOARD_SETTINGS,
      },
    })
    assert.equal(binaryUrls.get(hdrUrl), hdrUrl)

    const decoded = decodeCanvasDocumentToBoard(wire.snapshot)
    assert.ok(decoded)
    const decodedSingle = decoded.scene.nodes?.find((n) => n.id === "pano-single")
    const decodedVideo = decoded.scene.nodes?.find((n) => n.id === "pano-video")
    const decodedCube = decoded.scene.nodes?.find((n) => n.id === "pano-cube")
    assert.equal(decodedSingle?.kind, "panorama")
    assert.equal(decodedSingle?.props?.textureUrl, hdrUrl)
    assert.equal(decodedSingle?.props?.allowPick, false)
    assert.equal(decodedVideo?.props?.enable, false)
    assert.equal(decodedVideo?.props?.mediaType, "video")
    assert.equal(decodedVideo?.props?.videoUrl, videoUrl)
    assert.equal(decodedCube?.props?.textureMode, "multi")
    assert.equal(decodedCube?.props?.cubeNz, faceUrls[5])
    assert.equal(decodedCube?.props?.skyboxColor, "#112233")

    const pubBoardId = "31313131-3131-4313-8313-313131313131"
    const boards: ProjectBoard[] = [{ id: pubBoardId, name: "3D空场景", scene }]
    const dtpj = compilePublishedProjectBytes({
      id: "30303030-3030-4303-8303-303030303030",
      name: "全景测试",
      kind: "project",
      folderId: null,
      tags: [],
      templateId: null,
      scene,
      boards,
      draftRevision: null,
      publishedHash: null,
      createdAt: "2026-12-02T00:00:00Z",
      updatedAt: "2026-12-02T00:00:00Z",
      publishedSlug: "pano-slug",
    })
    const published = decodePublishedProject(
      (dtpj.buffer as ArrayBuffer).slice(dtpj.byteOffset, dtpj.byteOffset + dtpj.byteLength),
    )
    const pubCube = published.boards?.[0]?.scene.nodes?.find((n) => n.id === "pano-cube")
    assert.equal(pubCube?.kind, "panorama")
    assert.equal(pubCube?.props?.cubePx, faceUrls[0])
    assert.equal(published.wires?.get(pubBoardId)?.binaryAssetUrls?.get(hdrUrl), hdrUrl)
  })

  it("wires schema resolution, independent enable vs visible, 全景层 LayerList, InspectorPanel tabs, and 场景>天空 tutorial", () => {
    assert.equal(resolve3dNodeSchemaType("panorama"), "panorama")
    const schemaDefs = kitPieceOptionDefinitionsFor("panorama")
    for (const key of [
      "enable",
      "panorama-texture-type",
      "panorama-type-video",
      "panorama-texture",
      "panorama-texture-video",
      "panorama-textures-cluster",
      "panorama-color",
      "skybox-color",
      "panorama-texture-intensity",
      "follow-camera",
      "allow-pick",
    ]) {
      assert.ok(
        schemaDefs.some((d) => d.key === key),
        `Missing panorama schema key ${key}`,
      )
    }

    const baseNode = makePanoramaFolderAndNodes().find((n) => n.id === "pano-clear")!
    const toggledEnableOff = applyNodeSchemaOptionPatch(baseNode, "enable", false)
    assert.equal(toggledEnableOff.visible, true, "toggling `enable` switch must NOT mutate layer-tree `visible`")
    assert.equal(toggledEnableOff.props?.enable, false)
    assert.equal(toggledEnableOff.props?.enabled, false)

    const scene = makeTwinEditScene({ nodes: makePanoramaFolderAndNodes() })
    const layerHtml = renderToStaticMarkup(
      React.createElement(
        TooltipProvider,
        null,
        React.createElement(LayerList, {
          layers: [],
          selectedId: undefined,
          selectedIds: [],
          board: false,
          boardName: "3D空场景",
          isTwinEditMode: true,
          twinName: "3D空场景",
          twinScene: { ...scene, schemaVersion: scene.schemaVersion ?? 2 },
          selectedTwinTarget: { kind: "node", id: "pano-clear" },
          onSelect: noop,
          onSelectIds: noop,
          onUpdate: noop,
          onDuplicate: noop,
          onRemove: noop,
          onMove: noop,
          onEnterTwin3D: noop,
        }),
      ),
    )
    assert.ok(layerHtml.includes("全景层"))
    assert.ok(layerHtml.includes("晴空"))
    assert.ok(layerHtml.includes("天空2"))

    const renderInspectorTab = (
      tab: "style" | "interaction" | "data" | "code",
      target: { kind: "node"; id: string } | { kind: "sky" } = { kind: "node", id: "pano-clear" },
    ) =>
      renderToStaticMarkup(
        React.createElement(
          TooltipProvider,
          null,
          React.createElement(InspectorPanel, {
            boardId: "board-1::whale-1",
            boardName: "3D空场景",
            scene,
            settings: DEFAULT_BOARD_SETTINGS,
            selectedLayer: null,
            activeTab: tab,
            onTabChange: noop,
            stateMode: "default",
            onStateModeChange: noop,
            grid: false,
            onGridChange: noop,
            rulers: false,
            onRulersChange: noop,
            onSelectBoard: noop,
            onUpdateSettings: noop,
            onBackgroundChange: noop,
            onUpdateLayer: noop,
            selectedTwinTarget: target,
            isTwinEditMode: true,
          }),
        ),
      )

    const styleHtml = renderInspectorTab("style")
    for (const expected of [
      "3D空场景",
      "场景",
      "全景层",
      "晴空",
      "摄影半球 | v4.7.14",
      "基础设置",
      "是否显示",
      "环境贴图类型",
      "单张贴图",
      "立方体贴图",
      "贴图类型",
      "图片",
      "视频",
      "环境贴图",
      "环境颜色",
      "环境贴图强度",
      "摄影半球",
      "跟随相机",
      "其他",
      "默认状态",
    ]) {
      assert.ok(styleHtml.includes(expected), `Expected style inspector HTML to include "${expected}"`)
    }
    // 1:1 ShanHaiBi parity: no invented "内置预设" row, no header trash button, and "其他" starts collapsed
    assert.equal(styleHtml.includes("内置预设"), false)
    assert.equal(styleHtml.includes("删除全景天空"), false)
    assert.equal(styleHtml.includes("允许点击"), false, "其他 group must be collapsed by default")

    // Expanding 其他 renders 允许点击
    const expandedOtherHtml = renderToStaticMarkup(
      React.createElement(
        TooltipProvider,
        null,
        React.createElement(PanoramaSkyInspector, {
          node: baseNode,
          cameras: scene.cameras ?? [],
          mainCameraId: "cam-main",
          defaultOtherOpen: true,
          onPatchNode: noop,
        }),
      ),
    )
    assert.ok(expandedOtherHtml.includes("允许点击"))

    const codeHtml = renderInspectorTab("code")
    assert.ok(codeHtml.includes("摄影半球"))
    assert.ok(codeHtml.includes("4.7.14"))
    assert.ok(
      codeHtml.includes("[&quot;whale-1&quot;,&quot;group-panorama&quot;,&quot;pano-clear&quot;]"),
      "expected 3-part elementUID in code tab",
    )

    const interactHtml = renderInspectorTab("interaction")
    assert.ok(interactHtml.includes("添加交互"))
    const dataHtml = renderInspectorTab("data")
    for (const expected of ["数据联动", "数据筛选", "数据条件字段", "看板公共数据", "组件自有数据", "开启数据逐条轮播"]) {
      assert.ok(dataHtml.includes(expected), `Expected data tab to include "${expected}"`)
    }

    // Selecting 全景层 folder shows ONLY header 全景层 / 全景 | v4.7.14 in style tab, and 全景 in code tab
    const folderStyleHtml = renderInspectorTab("style", { kind: "node", id: "group-panorama" })
    assert.ok(folderStyleHtml.includes("全景层"))
    assert.ok(folderStyleHtml.includes("全景 | v4.7.14"))
    assert.equal(folderStyleHtml.includes("位置与尺寸"), false)
    assert.equal(folderStyleHtml.includes("基础设置"), false)
    const folderCodeHtml = renderInspectorTab("code", { kind: "node", id: "group-panorama" })
    assert.ok(folderCodeHtml.includes("全景"))
    assert.ok(folderCodeHtml.includes("[&quot;whale-1&quot;,&quot;group-panorama&quot;]"))

    // Verify cubemap & video inspector modes directly (cluster collapsed by default, opens to tabs)
    const cubeNode: TwinSceneNode = {
      ...baseNode,
      props: { ...baseNode.props, "panorama-texture-type": "multi" },
    }
    const cubeCollapsedHtml = renderToStaticMarkup(
      React.createElement(
        TooltipProvider,
        null,
        React.createElement(PanoramaSkyInspector, {
          node: cubeNode,
          cameras: scene.cameras ?? [],
          mainCameraId: "cam-main",
          onPatchNode: noop,
        }),
      ),
    )
    assert.ok(cubeCollapsedHtml.includes("清理"))
    assert.ok(cubeCollapsedHtml.includes("当前项不可删除"))
    assert.equal(cubeCollapsedHtml.includes("上一贴图面"), false, "cubemap cluster starts collapsed")

    const cubeHtml = renderToStaticMarkup(
      React.createElement(
        TooltipProvider,
        null,
        React.createElement(PanoramaSkyInspector, {
          node: cubeNode,
          cameras: scene.cameras ?? [],
          mainCameraId: "cam-main",
          defaultClusterOpen: true,
          onPatchNode: noop,
        }),
      ),
    )
    for (const face of TWIN_PANORAMA_CUBE_FACES) {
      assert.ok(cubeHtml.includes(face), `Expected cube tab "${face}"`)
    }
    assert.ok(cubeHtml.includes("贴图"))

    const videoNode: TwinSceneNode = {
      ...baseNode,
      props: { ...baseNode.props, "panorama-type-video": "video" },
    }
    const videoHtml = renderToStaticMarkup(
      React.createElement(
        TooltipProvider,
        null,
        React.createElement(PanoramaSkyInspector, {
          node: videoNode,
          cameras: scene.cameras ?? [],
          mainCameraId: "cam-main",
          onPatchNode: noop,
        }),
      ),
    )
    assert.ok(videoHtml.includes("视频贴图"))

    const skyHtml = renderInspectorTab("style", { kind: "sky" })
    assert.ok(skyHtml.includes("天空与环境"))
    assert.equal(skyHtml.includes("查看教程"), false)
  })
})
