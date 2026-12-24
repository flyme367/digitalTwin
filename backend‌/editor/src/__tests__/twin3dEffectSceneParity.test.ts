import assert from "node:assert/strict"
import fs from "node:fs"
import path from "node:path"
import { describe, it } from "node:test"
import { fileURLToPath } from "node:url"
import React from "react"
import { renderToStaticMarkup } from "react-dom/server"
import { TooltipProvider } from "../components/ui/tooltip"
import { InspectorPanel } from "../components/InspectorPanel"
import {
  Twin3DCardThumb,
  Twin3DCategoryIcon,
  Twin3DResourceThumbSvg,
} from "../components/Twin3DMenuIcons"
import { TwinFxViewportToolbar } from "../components/TwinFxViewportToolbar"
import { AoRegionInspector, aoBakeResolution } from "../components/inspector/AoRegionInspector"
import { EffectNodeInspector } from "../components/inspector/EffectNodeInspector"
import {
  TwinNodeInspector,
  applyCameraOptionPatch,
  applyNodeSchemaOptionPatch,
  twinCameraToOptions,
  twinNodeToSchemaOptions,
} from "../components/inspector/TwinNodeInspector"
import { applyImportedModelToScene } from "../components/SceneEditor"
import {
  TWIN_3D_CATEGORIES,
  TWIN_3D_PRESETS,
  getTwin3DSecondaryCategories,
  getTwin3DTertiaryTags,
} from "../lib/twin3dCatalog"
import {
  DEFAULT_BOARD_SETTINGS,
  createDefaultTwinScene,
  type EditableLayer,
  type EditableScene,
  type Twin3DPreset,
} from "../lib/editorTypes"
import {
  applyConstraintBodyAChange,
  applyNodePhysicsPatch,
  buildTwinFxOrSceneCreationResult,
  canDeleteTwinNode,
  canDragTwinNode,
  canReparentTwinNode,
  cleanupOrphanedAoRegionMaterials,
  createChildParticleNode,
  createDefaultParticleBody,
  defaultThirdPersonPresetConfig,
  formatColorStep,
  formatRangeStep,
  getPhysicsCandidateNodes,
  hasAncestorEnablePhysics,
  hasUnboundConstraintChild,
  isNodeKc,
  isPhysicsCapableGw,
  isTransformNodeT8,
  parseColorStep,
  parseRangeStep,
  resolveDirectT8Children,
  syncAoRegionMaterialsFromNodes,
  writeParticleBodiesToProps,
} from "../lib/twinFxSceneAuthoring"
import { isBuiltinEngineResourceUri, serializeCanvasDocument } from "../lib/twinRenderer"
import {
  createDefaultTwinCamera,
  createDefaultTwinSceneSettings,
  createDefaultTwinSkySettings,
  type TwinSceneDocument,
  type TwinSceneNode,
} from "../lib/twinSceneTypes"
import { decodeCanvasDocumentToBoard } from "../lib/twinSceneWire"

const noop = () => {}

function readWebpDimensions(filePath: string): { width: number; height: number } {
  const buf = fs.readFileSync(filePath)
  assert.equal(buf.subarray(0, 4).toString("ascii"), "RIFF", `${filePath} invalid RIFF`)
  assert.equal(buf.subarray(8, 12).toString("ascii"), "WEBP", `${filePath} invalid WEBP`)
  const chunk = buf.subarray(12, 16).toString("ascii")
  if (chunk === "VP8L") {
    const bits = buf.readUInt32LE(21)
    return {
      width: (bits & 0x3fff) + 1,
      height: ((bits >> 14) & 0x3fff) + 1,
    }
  }
  if (chunk === "VP8X") {
    return {
      width: (buf[24]! | (buf[25]! << 8) | (buf[26]! << 16)) + 1,
      height: (buf[27]! | (buf[28]! << 8) | (buf[29]! << 16)) + 1,
    }
  }
  assert.equal(chunk, "VP8 ", `${filePath} unsupported WebP chunk ${chunk}`)
  return {
    width: buf.readUInt16LE(26) & 0x3fff,
    height: buf.readUInt16LE(28) & 0x3fff,
  }
}

function makeIdFactory() {
  let i = 0
  return () => {
    i += 1
    return `id-${i}`
  }
}

function makeBaseScene(): EditableScene {
  const base = createDefaultTwinScene("3d-whaletwin")
  return {
    schemaVersion: 2,
    view: "scene",
    background: "#131820",
    cuboids: [],
    cameras: base.cameras ?? [createDefaultTwinCamera()],
    materials: base.materials ?? [],
    nodes: base.nodes ?? [],
    sceneSettings: base.sceneSettings ?? createDefaultTwinSceneSettings(),
    sky: base.sky ?? createDefaultTwinSkySettings(),
  }
}

function buildLayerHelper({
  id,
  name,
  center,
  size,
  materialId,
  nodeExt,
  preset,
}: {
  id: string
  name: string
  center: [number, number, number]
  size: [number, number, number]
  materialId?: string
  nodeExt?: Record<string, unknown>
  preset: Twin3DPreset
}): EditableLayer {
  return {
    id,
    name,
    category: "3d",
    presetId: preset.id,
    center,
    size,
    color: [...preset.defaultColor],
    ...(materialId ? { materialId } : {}),
    nodeKind: preset.nodeKind,
    nodeExt,
  }
}

describe("ShanHaiBi v4.7.14 Effects (动效 27) & Scene (场景 12) 1:1 Parity", () => {
  it("matches exact 27 动效 + 12 场景 catalog counts, multi-tag particle filtering, SVGs & VIP badges", () => {
    const effectPresets = TWIN_3D_PRESETS.filter((p) => p.twinCategory === "effect")
    const scenePresets = TWIN_3D_PRESETS.filter((p) => p.twinCategory === "scene")

    assert.equal(effectPresets.length, 27)
    assert.equal(scenePresets.length, 12)
    assert.equal(TWIN_3D_PRESETS.some((p) => p.id === "3d-beacon-node"), false)

    assert.deepEqual(
      getTwin3DSecondaryCategories("effect").map((c) => c.id),
      ["动画", "粒子", "约束"],
    )
    assert.deepEqual(
      getTwin3DSecondaryCategories("scene").map((c) => c.id),
      ["相机", "灯光", "功能区域"],
    )
    assert.deepEqual(getTwin3DTertiaryTags("effect", "粒子"), ["全部", "烟雾", "粒子", "火"])

    const particles = effectPresets.filter((p) => p.subCategory === "粒子")
    assert.equal(particles.length, 18)
    const matchTag = (tag: string) =>
      particles.filter((p) => p.tertiaryTag === tag || p.tertiaryTags?.includes(tag))
    assert.deepEqual(
      matchTag("烟雾").map((p) => p.name),
      ["扬尘尾流", "焚烧烟雾", "烟雾"],
    )
    assert.deepEqual(
      matchTag("粒子").map((p) => p.name),
      ["发射尾流", "火焰", "烟雾"],
    )
    assert.deepEqual(
      matchTag("火").map((p) => p.name),
      ["扩散火焰", "化学爆炸", "白炽燃烧", "火焰"],
    )

    // Verify all 27 动效 presets have synced 4x HD WebP thumbnails + referenced textures on disk
    const here = path.dirname(fileURLToPath(import.meta.url))
    const kitsDir = path.resolve(here, "../../../kits")
    for (const p of effectPresets) {
      assert.equal(
        p.thumbnailUrl,
        `/kits/effects/thumbs/${p.id}.webp`,
        `${p.id} must point to synced HD WebP thumbnail`,
      )
      const thumbDiskPath = path.join(kitsDir, p.thumbnailUrl.replace(/^\/kits\//, ""))
      assert.ok(fs.existsSync(thumbDiskPath), `Missing HD thumbnail file: ${thumbDiskPath}`)
      assert.ok(fs.statSync(thumbDiskPath).size > 1000, `HD thumbnail too small: ${thumbDiskPath}`)

      const cardHtml = renderToStaticMarkup(React.createElement(Twin3DCardThumb, { preset: p }))
      assert.ok(cardHtml.includes(`src="${p.thumbnailUrl}"`), `${p.id} card must render <img>`)
      if (p.subCategory === "约束") {
        assert.ok(cardHtml.includes('aria-label="VIP"'), `${p.id} constraint card must overlay VIP badge`)
      }

      if (p.nodeProps) {
        for (const val of Object.values(p.nodeProps)) {
          if (typeof val === "string" && val.startsWith("/kits/effects/")) {
            const texDiskPath = path.join(kitsDir, val.replace(/^\/kits\//, ""))
            assert.ok(fs.existsSync(texDiskPath), `Missing synced effect texture: ${texDiskPath}`)
          }
        }
      }
    }

    // Verify all 12 场景 presets have synced 360x360 WebP thumbnails, VIP badges (exact 5), and all 8 category SVGs
    let sceneCardVipCount = 0
    for (const p of scenePresets) {
      assert.equal(
        p.thumbnailUrl,
        `/kits/scene/thumbs/${p.id}.webp`,
        `${p.id} must point to synced 4x WebP thumbnail`,
      )
      const thumbDiskPath = path.join(kitsDir, p.thumbnailUrl.replace(/^\/kits\//, ""))
      assert.ok(fs.existsSync(thumbDiskPath), `Missing scene thumbnail: ${thumbDiskPath}`)
      assert.ok(fs.statSync(thumbDiskPath).size > 1000, `Scene thumbnail too small: ${thumbDiskPath}`)
      assert.deepEqual(readWebpDimensions(thumbDiskPath), { width: 360, height: 360 })

      const cardHtml = renderToStaticMarkup(React.createElement(Twin3DCardThumb, { preset: p }))
      assert.ok(cardHtml.includes(`src="${p.thumbnailUrl}"`), `${p.id} card must render <img>`)
      if (p.nodeProps?.vipBadge === true) {
        sceneCardVipCount += 1
        assert.ok(cardHtml.includes('aria-label="VIP"'), `${p.id} VIP card must overlay VIP badge`)
      }
    }
    assert.equal(sceneCardVipCount, 5)

    const catSvgs = new Set(
      TWIN_3D_CATEGORIES.map((cat) =>
        renderToStaticMarkup(React.createElement(Twin3DCategoryIcon, { categoryId: cat.id })),
      ),
    )
    assert.equal(catSvgs.size, 8)

    // Verify 39 distinct 90x90 fallback SVGs & exact 10 VIP badges (5 constraints + 4 VIP carriers + AO区域)
    const svgs = new Map<string, string>()
    let vipCount = 0
    for (const p of [...effectPresets, ...scenePresets]) {
      const markup = renderToStaticMarkup(React.createElement(Twin3DResourceThumbSvg, { preset: p }))
      assert.ok(markup.includes("<svg"), `${p.id} should render inline SVG thumbnail`)
      svgs.set(p.id, markup)
      if (p.nodeProps?.vipBadge) vipCount += 1
    }
    assert.equal(new Set(svgs.values()).size, 39)
    assert.equal(vipCount, 10)
    assert.equal(isBuiltinEngineResourceUri("2e402660/city-builder/static/images/passTravelAlbedo.png"), true)
  })

  it("enforces ShanHaiBi layer routing, precondition alerts, GLTF auto-clip child, and AO region cascade", () => {
    const makeId = makeIdFactory()
    let scene = makeBaseScene()

    // 1. Standalone 粒子 routes lazily to 粒子特效 and preserves multi-body emitters & textures
    const flamePreset = TWIN_3D_PRESETS.find((p) => p.id === "3d-fx-particle-flame")!
    const flameRes = buildTwinFxOrSceneCreationResult({
      scene,
      preset: flamePreset,
      selectedTwinTarget: null,
      selectedIds: [],
      size: [1.8, 2, 1.8],
      center: [0, 1, 0],
      interactiveClick: true,
      defaultCameraPose: { position: [11, 8.5, 13], target: [0, 0.7, 0] },
      makeId,
      buildLayer: (args) => buildLayerHelper({ ...args, preset: flamePreset }),
    })
    assert.equal(flameRes.ok, true)
    if (flameRes.ok) {
      scene = flameRes.nextScene
      assert.ok(scene.nodes?.some((n) => n.name === "粒子特效" && n.props?.folderRole === "particles"))
      const flameNode = scene.nodes?.find((n) => n.name === "火焰" && n.parentId === "group-particles")
      assert.ok(flameNode)
      assert.equal(flameNode.props?.bodyCount, 3)
      const { mediaUrls } = serializeCanvasDocument({
        mode: "editor",
        activeBoard: { id: "b-fx", name: "fx", scene },
      })
      const ptexUrls = Array.from(mediaUrls.keys()).filter((u) =>
        u.startsWith("/kits/effects/textures/ptex-"),
      )
      assert.ok(
        ptexUrls.length >= 2,
        `serializeCanvasDocument.mediaUrls must include multi-body /kits/effects/textures/ assets (got ${ptexUrls.length})`,
      )
    }

    // 2. Standalone 轮播动画 routes lazily to 动画层
    const carouselPreset = TWIN_3D_PRESETS.find((p) => p.id === "3d-fx-carousel-animation")!
    const carouselRes = buildTwinFxOrSceneCreationResult({
      scene,
      preset: carouselPreset,
      selectedTwinTarget: null,
      selectedIds: [],
      size: [2.4, 1.4, 2.4],
      center: [2, 0.7, 0],
      interactiveClick: true,
      defaultCameraPose: { position: [11, 8.5, 13], target: [0, 0.7, 0] },
      makeId,
      buildLayer: (args) => buildLayerHelper({ ...args, preset: carouselPreset }),
    })
    assert.equal(carouselRes.ok, true)
    if (carouselRes.ok) {
      scene = carouselRes.nextScene
      assert.ok(scene.nodes?.some((n) => n.name === "动画层" && n.props?.folderRole === "animations"))
    }

    // 3. Standalone AO区域 routes to 功能区域, pairs TwinMaterialDef, syncs & cascades on delete
    const aoPreset = TWIN_3D_PRESETS.find((p) => p.id === "3d-scene-ao-region")!
    const aoRes = buildTwinFxOrSceneCreationResult({
      scene,
      preset: aoPreset,
      selectedTwinTarget: null,
      selectedIds: [],
      size: [10, 4, 10],
      center: [5, 2, -3],
      interactiveClick: true,
      defaultCameraPose: { position: [11, 8.5, 13], target: [0, 0.7, 0] },
      makeId,
      buildLayer: (args) => buildLayerHelper({ ...args, preset: aoPreset }),
    })
    assert.equal(aoRes.ok, true)
    if (aoRes.ok) {
      scene = aoRes.nextScene
      const aoNode = scene.nodes!.find((n) => n.props?.kitPieceType === "ao-region")!
      assert.equal(aoNode.parentId, "group-functional-areas")
      const pairedMatId = String(aoNode.props!.aoMaterialId)
      const movedNodes = scene.nodes!.map((n) =>
        n.id === aoNode.id ? { ...n, position: [9, 3, -1] as [number, number, number] } : n,
      )
      const syncedMats = syncAoRegionMaterialsFromNodes(movedNodes, scene.materials)
      assert.deepEqual(syncedMats?.find((m) => m.id === pairedMatId)?.aoRegion?.center, [9, 3, -1])

      const remainingNodes = movedNodes.filter((n) => n.id !== aoNode.id)
      const cleanedMats = cleanupOrphanedAoRegionMaterials([aoNode], remainingNodes, syncedMats)
      assert.equal(cleanedMats?.some((m) => m.id === pairedMatId), false)

      // Per ShanHaiBi v4.7.14: ao-region is Kc so it accepts 路径动画, whereas non-Kc panorama/sky rejects
      const pathPreset = TWIN_3D_PRESETS.find((p) => p.id === "3d-fx-path-animation")!
      const okAoPath = buildTwinFxOrSceneCreationResult({
        scene,
        preset: pathPreset,
        selectedTwinTarget: { kind: "node", id: aoNode.id },
        selectedIds: [],
        size: [4, 1, 3],
        center: [0, 0.5, 0],
        interactiveClick: true,
        defaultCameraPose: { position: [11, 8.5, 13], target: [0, 0.7, 0] },
        makeId,
        buildLayer: (args) => buildLayerHelper({ ...args, preset: pathPreset }),
      })
      assert.equal(okAoPath.ok, true)

      const skyScene: EditableScene = {
        ...scene,
        nodes: [
          ...(scene.nodes ?? []),
          {
            id: "sky-pano-1",
            name: "全景球",
            kind: "transformGroup",
            visible: true,
            props: { kitPieceType: "panorama" },
          },
        ],
      }
      const badPath = buildTwinFxOrSceneCreationResult({
        scene: skyScene,
        preset: pathPreset,
        selectedTwinTarget: { kind: "node", id: "sky-pano-1" },
        selectedIds: [],
        size: [4, 1, 3],
        center: [0, 0.5, 0],
        interactiveClick: true,
        defaultCameraPose: { position: [11, 8.5, 13], target: [0, 0.7, 0] },
        makeId,
        buildLayer: (args) => buildLayerHelper({ ...args, preset: pathPreset }),
      })
      assert.equal(badPath.ok, false)
      if (!badPath.ok) assert.equal(badPath.error, "当前物体无法添加路径动画！")
    }

    // 4. Static GLB without animationClips does NOT mount GLTF 剪辑动画 (avoiding false-positive missing-clip diagnostics),
    // while animated GLB (animationClips.length > 0) auto-attaches GLTF 剪辑动画 & accepts path/layer/explode + blocks constraints until physics ON
    const staticImported = applyImportedModelToScene({
      isTwinEditMode: true,
      currentScene: scene,
      fileName: "static-tower.glb",
      assetUrl: "/kits/assets/static-tower.glb",
      modelId: "m-static-tower",
    })
    assert.equal(
      staticImported.nextScene.nodes?.some(
        (n) => n.parentId === staticImported.modelNode.id && n.props?.kitPieceType === "animation",
      ),
      false,
    )

    const imported = applyImportedModelToScene({
      isTwinEditMode: true,
      currentScene: scene,
      fileName: "tower.glb",
      assetUrl: "/kits/assets/tower.glb",
      modelId: "m-tower",
      extractedGlb: {
        materials: [],
        meshNames: [],
        animationClips: ["Spin"],
      },
    })
    scene = imported.nextScene
    assert.ok(scene.nodes?.some((n) => n.parentId === imported.modelNode.id && n.props?.kitPieceType === "animation"))

    const hingePreset = TWIN_3D_PRESETS.find((p) => p.id === "3d-fx-constraint-hinge")!
    const badConstraint = buildTwinFxOrSceneCreationResult({
      scene,
      preset: hingePreset,
      selectedTwinTarget: { kind: "node", id: imported.modelNode.id },
      selectedIds: [],
      size: [1, 1, 1],
      center: [0, 0, 0],
      interactiveClick: true,
      defaultCameraPose: { position: [11, 8.5, 13], target: [0, 0.7, 0] },
      makeId,
      buildLayer: (args) => buildLayerHelper({ ...args, preset: hingePreset }),
    })
    assert.equal(badConstraint.ok, false)
    if (!badConstraint.ok) assert.equal(badConstraint.error, "当前物体无法添加约束！")

    scene = {
      ...scene,
      nodes: scene.nodes?.map((n) =>
        n.id === imported.modelNode.id
          ? { ...n, props: { ...n.props, enablePhysics: true, "enable-physics": true } }
          : n,
      ),
    }
    const okConstraint = buildTwinFxOrSceneCreationResult({
      scene,
      preset: hingePreset,
      selectedTwinTarget: { kind: "node", id: imported.modelNode.id },
      selectedIds: [],
      size: [1, 1, 1],
      center: [0, 0, 0],
      interactiveClick: true,
      defaultCameraPose: { position: [11, 8.5, 13], target: [0, 0.7, 0] },
      makeId,
      buildLayer: (args) => buildLayerHelper({ ...args, preset: hingePreset }),
    })
    assert.equal(okConstraint.ok, true)

    // 5. Walk camera + 路径动画 enables巡视路径 authoring
    const walkPreset = TWIN_3D_PRESETS.find((p) => p.id === "3d-cam-walk")!
    const walkRes = buildTwinFxOrSceneCreationResult({
      scene,
      preset: walkPreset,
      selectedTwinTarget: null,
      selectedIds: [],
      size: [1, 1, 1],
      center: [0, 0, 0],
      interactiveClick: true,
      defaultCameraPose: { position: [11, 8.5, 13], target: [0, 0.7, 0] },
      makeId,
      buildLayer: (args) => buildLayerHelper({ ...args, preset: walkPreset }),
    })
    assert.equal(walkRes.ok, true)
    if (walkRes.ok) {
      const pathPreset = TWIN_3D_PRESETS.find((p) => p.id === "3d-fx-path-animation")!
      const patrolRes = buildTwinFxOrSceneCreationResult({
        scene: walkRes.nextScene,
        preset: pathPreset,
        selectedTwinTarget: walkRes.selectedTwinTarget,
        selectedIds: [],
        size: [4, 1, 3],
        center: [0, 0.5, 0],
        interactiveClick: true,
        defaultCameraPose: { position: [11, 8.5, 13], target: [0, 0.7, 0] },
        makeId,
        buildLayer: (args) => buildLayerHelper({ ...args, preset: pathPreset }),
      })
      assert.equal(patrolRes.ok, true)
      if (patrolRes.ok) {
        assert.equal(patrolRes.pathAuthoring?.kind, "walk-camera")
      }
    }
  })

  it("renders v4.7.14 Style Inspectors, TwinFxViewportToolbar, and survives Pure FlatBuffers DTCD roundtrip", () => {
    const sampleNodes: TwinSceneNode[] = [
      {
        id: "fx-path-1",
        name: "路径动画1",
        kind: "pathAnimation",
        visible: true,
        props: {
          enable: true,
          showTrail: true,
          trailKind: "pipe",
          waypoints: [
            [0, 0, 0],
            [5, 0, 5],
          ],
        },
      },
      {
        id: "fx-layer-1",
        name: "分层动画",
        kind: "layerAnimation",
        visible: true,
        props: { enable: true, selectMode: "drawerPull", layerBindings: ["box-1"] },
      },
      {
        id: "fx-explode-1",
        name: "爆炸动画",
        kind: "explodeAnimation",
        visible: true,
        props: { enable: true, distanceFactor: 1.5, fragmentBindings: ["box-1"] },
      },
      {
        id: "fx-carousel-1",
        name: "轮播动画",
        kind: "carouselAnimation",
        visible: true,
        props: {
          enable: true,
          switchPerspective: true,
          groupCount: 1,
          "group:1:name": "物体组1",
          "group:1:targets": ["box-1"],
          targetNodeIds: ["box-1"],
        },
      },
      {
        id: "fx-particle-1",
        name: "喷泉",
        kind: "particleSystem",
        visible: true,
        props: {
          enable: true,
          bodyCount: 2,
          "body:1:emitterShape": "cone",
          "body:2:emitterShape": "sphere",
          emitterShape: "cone",
          capacity: 1200,
          emitRate: 90,
        },
      },
      {
        id: "fx-hinge-1",
        name: "铰链约束",
        kind: "transformGroup",
        visible: true,
        props: {
          kitPieceType: "physics-constraint",
          constraintType: "hinge",
          bodyANodeId: "box-1",
          targetNodeId: "box-2",
          minAngle: -45,
          maxAngle: 45,
        },
      },
      {
        id: "fx-ao-1",
        name: "AO区域",
        kind: "transformGroup",
        visible: true,
        props: {
          kitPieceType: "ao-region",
          center: [1, 2, 3],
          size: [10, 4, 10],
          intensity: 0.85,
          maxTextureLimit: "4096",
          precision: 0.1,
        },
      },
      {
        id: "box-1",
        name: "建筑主体",
        kind: "primitive",
        visible: true,
        props: { shape: "box", enablePhysics: true },
      },
      {
        id: "box-2",
        name: "门扇",
        kind: "primitive",
        visible: true,
        props: { shape: "box", enablePhysics: true },
      },
    ]

    for (const node of sampleNodes.slice(0, 6)) {
      const html = renderToStaticMarkup(
        React.createElement(
          TooltipProvider,
          null,
          React.createElement(EffectNodeInspector, {
            node,
            allNodes: sampleNodes,
            onPatchNode: noop,
          }),
        ),
      )
      assert.ok(html.includes("v4.7.14"), `${node.id} inspector must show v4.7.14 badge`)
    }

    const aoHtml = renderToStaticMarkup(
      React.createElement(
        TooltipProvider,
        null,
        React.createElement(AoRegionInspector, {
          node: sampleNodes[6]!,
          onPatchNode: noop,
        }),
      ),
    )
    assert.ok(aoHtml.includes("AO区域 | v4.7.14"))
    assert.ok(aoHtml.includes("烘焙AO区域"))

    const pointLightScene = {
      ...makeBaseScene(),
      nodes: [
        ...sampleNodes,
        { id: "pl-1", name: "点光源", kind: "pointLight" as const, visible: true, props: { intensity: 15, rangeM: 30 } },
      ],
    }
    const pointLightHtml = renderToStaticMarkup(
      React.createElement(
        TooltipProvider,
        null,
        React.createElement(TwinNodeInspector, {
          scene: { ...pointLightScene, schemaVersion: 2 } as TwinSceneDocument,
          selectedTarget: { kind: "node", id: "pl-1" },
          selectedLayer: null,
          onSelectTarget: noop,
          onUpdateScene: noop,
        }),
      ),
    )
    assert.ok(pointLightHtml.includes("光线强度"))
    assert.ok(pointLightHtml.includes("丁达尔效应"))
    assert.ok(pointLightHtml.includes("发光光色"))
    assert.ok(pointLightHtml.includes("光程"))
    assert.equal(pointLightHtml.includes("照射区半径"), false)
    assert.equal(pointLightHtml.includes("基本属性"), false)

    const barHtml = renderToStaticMarkup(
      React.createElement(TwinFxViewportToolbar, {
        scene: pointLightScene,
        selectedTwinTarget: { kind: "node", id: "fx-path-1" },
        pathAuthoring: { kind: "node", id: "fx-path-1", waypoints: [[0, 0, 0]] },
        onChangePathAuthoring: noop,
      }),
    )
    assert.ok(barHtml.includes("完成绘制 (右键)"))

    const renderInspectorTab = (targetNodeId: string, activeTab: "data" | "code") =>
      renderToStaticMarkup(
        React.createElement(
          TooltipProvider,
          null,
          React.createElement(InspectorPanel, {
            boardName: "3D动效与场景",
            scene: pointLightScene,
            settings: DEFAULT_BOARD_SETTINGS,
            selectedLayer: null,
            activeTab,
            onTabChange: noop,
            stateMode: "default",
            onStateModeChange: noop,
            grid: true,
            onGridChange: noop,
            rulers: true,
            onRulersChange: noop,
            onSelectBoard: noop,
            onUpdateSettings: noop,
            onBackgroundChange: noop,
            onUpdateLayer: noop,
            selectedTwinTarget: { kind: "node", id: targetNodeId },
            isTwinEditMode: true,
          }),
        ),
      )

    const pathDataHtml = renderInspectorTab("fx-path-1", "data")
    assert.ok(pathDataHtml.includes("数据层"))

    const particleDataHtml = renderInspectorTab("fx-particle-1", "data")
    assert.ok(particleDataHtml.includes("数据粒子层"))
    const particleCodeHtml = renderInspectorTab("fx-particle-1", "code")
    assert.ok(particleCodeHtml.includes("粒子组"))
    assert.ok(particleCodeHtml.includes(">4.7.14<"))

    const hingeCodeHtml = renderInspectorTab("fx-hinge-1", "code")
    assert.ok(hingeCodeHtml.includes("铰链约束"))
    assert.ok(hingeCodeHtml.includes(">4.7.14<"))

    const aoDataHtml = renderInspectorTab("fx-ao-1", "data")
    assert.ok(aoDataHtml.includes("联动字段绑定"))
    const aoCodeHtml = renderInspectorTab("fx-ao-1", "code")
    assert.ok(aoCodeHtml.includes("AO区域"))

    // Pure FlatBuffers DTCD encode -> decode roundtrip
    const { snapshot } = serializeCanvasDocument({
      mode: "editor",
      activeBoard: {
        id: "board-fx-scene",
        name: "3D动效与场景",
        scene: pointLightScene,
      },
    })
    assert.ok(snapshot.length > 0)
    const decodedBoard = decodeCanvasDocumentToBoard(snapshot)
    assert.ok(decodedBoard)
    const decHinge = decodedBoard.scene.nodes?.find((n) => n.id === "fx-hinge-1")
    assert.equal(decHinge?.props?.constraintType, "hinge")
    assert.equal(decHinge?.props?.targetNodeId, "box-2")
    const decParticle = decodedBoard.scene.nodes?.find((n) => n.id === "fx-particle-1")
    assert.equal(decParticle?.props?.bodyCount, 2)
    assert.equal(decParticle?.props?.["body:2:emitterShape"], "sphere")
    const decCarousel = decodedBoard.scene.nodes?.find((n) => n.id === "fx-carousel-1")
    assert.equal(decCarousel?.props?.groupCount, 1)
    assert.deepEqual(decCarousel?.props?.["group:1:targets"], ["box-1"])
  })

  it("round-trips particle gradient steps, rampColor, and originPresets through codecs, DTCD wire, and SSR", () => {
    assert.deepEqual(parseColorStep("0.25|#ff8800cc"), { pos: 0.25, color: "#ff8800cc" })
    assert.equal(formatColorStep(0.25, "#ff8800"), "0.25|#ff8800")
    assert.equal(parseColorStep("invalid"), null)
    assert.equal(parseColorStep("0.5|notacolor"), null)

    assert.deepEqual(parseRangeStep("0.5|1.5|3.25"), { pos: 0.5, min: 1.5, max: 3.25 })
    assert.equal(formatRangeStep(0.5, 1.5, 3.25), "0.5|1.5|3.25")
    assert.equal(parseRangeStep("bad-range"), null)
    assert.equal(parseRangeStep("0.5|1"), null)

    const body = createDefaultParticleBody(0, {
      name: "火焰梯度主体",
      multiColor: true,
      useColorGradient: true,
      colorGradientSteps: ["0|#ffaa00ff", "0.6|#ff3300cc", "1|#22000000"],
      useRampGradient: true,
      rampColor: "#00ffcc",
      rampGradientSteps: ["0|0.2|0.6", "1|0.8|1"],
      speedLimitEnabled: true,
      speedLimitSteps: ["0|0.5|1", "1|2|4"],
      sizeGradientSteps: ["0|0.2|0.4", "1|1.2|2"],
    })
    const props = writeParticleBodiesToProps({ useIndependentOrigin: true, originPresetName: "园区原点" }, [
      body,
    ])
    const particleNode: TwinSceneNode = {
      id: "fx-particle-grad-1",
      name: "粒子梯度组",
      kind: "particleSystem",
      visible: true,
      position: [0, 1, 0],
      props,
    }
    const baseScene = makeBaseScene()
    const gradScene: EditableScene = {
      ...baseScene,
      nodes: [...(baseScene.nodes ?? []), particleNode],
    }

    const { snapshot } = serializeCanvasDocument({
      mode: "editor",
      activeBoard: {
        id: "board-particle-grad",
        name: "粒子渐变板",
        scene: gradScene,
      },
    })
    const decodedBoard = decodeCanvasDocumentToBoard(snapshot)
    assert.ok(decodedBoard)
    const decNode = decodedBoard.scene.nodes?.find((n) => n.id === "fx-particle-grad-1")
    assert.ok(decNode)
    assert.deepEqual(decNode.props?.["body:1:colorGradientSteps"], [
      "0|#ffaa00ff",
      "0.6|#ff3300cc",
      "1|#22000000",
    ])
    assert.deepEqual(decNode.props?.["body:1:rampGradientSteps"], ["0|0.2|0.6", "1|0.8|1"])
    assert.deepEqual(decNode.props?.["body:1:sizeGradientSteps"], ["0|0.2|0.4", "1|1.2|2"])
    assert.deepEqual(decNode.props?.["body:1:speedLimitSteps"], ["0|0.5|1", "1|2|4"])
    assert.equal(decNode.props?.["body:1:rampColor"], "#00ffcc")

    const ssrHtml = renderToStaticMarkup(
      React.createElement(
        TooltipProvider,
        null,
        React.createElement(EffectNodeInspector, {
          node: particleNode,
          allNodes: [particleNode],
          originPresets: [{ name: "园区原点" }, { name: "南门原点" }],
          onPatchNode: noop,
        }),
      ),
    )
    assert.ok(ssrHtml.includes("颜色渐变"), "Particle inspector SSR should include 颜色渐变")
    assert.ok(ssrHtml.includes("大小渐变"), "Particle inspector SSR should include 大小渐变")
    assert.ok(ssrHtml.includes("梯度系数渐变"), "Particle inspector SSR should include 梯度系数渐变")
    assert.ok(ssrHtml.includes("速度限制渐变"), "Particle inspector SSR should include 速度限制渐变")
    assert.ok(ssrHtml.includes("经纬海拔"), "Particle inspector SSR should render independent origin coordinates")
    const presetHtml = renderToStaticMarkup(
      React.createElement(TooltipProvider, null, React.createElement(EffectNodeInspector, {
        node: { ...particleNode, props: { ...particleNode.props, useIndependentOrigin: false } },
        allNodes: [particleNode],
        originPresets: [{ name: "园区原点" }, { name: "南门原点" }],
        onPatchNode: noop,
      })),
    )
    assert.ok(presetHtml.includes("园区原点"), "Particle inspector SSR should render selected originPresetName")
  })

  it("computes AO bake resolution and displays baked dimensions in AoRegionInspector SSR", () => {
    assert.equal(aoBakeResolution(4096, 0.1), 102)
    assert.equal(aoBakeResolution("4096", 0.1), 102)

    const aoNode: TwinSceneNode = {
      id: "ao-baked-1",
      name: "已烘焙AO",
      kind: "transformGroup",
      visible: true,
      position: [0, 0, 0],
      props: {
        kitPieceType: "ao-region",
        baked: true,
        lastBakedAt: 1700000000000,
        maxTextureLimit: "4096",
        precision: 0.1,
      },
    }
    const html = renderToStaticMarkup(
      React.createElement(
        TooltipProvider,
        null,
        React.createElement(AoRegionInspector, {
          node: aoNode,
          onPatchNode: noop,
        }),
      ),
    )
    assert.ok(html.includes("102×102"), "AoRegionInspector SSR should render 102×102 when baked")
  })

  it("toggles follow-camera limit switches, maps 轻3D camera fields, and persists node origin-current", () => {
    const followCam = {
      ...createDefaultTwinCamera(),
      id: "cam-follow-1",
      name: "跟随相机",
      kind: "follow" as const,
      followDistanceLimits: [2, 80] as [number, number],
    }
    assert.equal(twinCameraToOptions(followCam)["follow-distance-limit-enabled"], true)
    assert.equal(twinCameraToOptions(followCam)["fast3d-index"], -1)

    const disabledDist = applyCameraOptionPatch(followCam, "follow-distance-limit-enabled", false)
    assert.equal(disabledDist.followDistanceLimits, undefined)
    assert.equal(twinCameraToOptions(disabledDist)["follow-distance-limit-enabled"], false)

    const enabledDist = applyCameraOptionPatch(disabledDist, "follow-distance-limit-enabled", true)
    assert.deepEqual(enabledDist.followDistanceLimits, [0, 10000])

    const enabledHeight = applyCameraOptionPatch(disabledDist, "follow-height-limit-enabled", true)
    assert.deepEqual(enabledHeight.followHeightOffsetLimits, [0, 10000])
    assert.equal(
      applyCameraOptionPatch(enabledHeight, "follow-height-limit-enabled", false)
        .followHeightOffsetLimits,
      undefined,
    )

    const enabledRot = applyCameraOptionPatch(disabledDist, "follow-rotation-limit-enabled", true)
    assert.deepEqual(enabledRot.followRotationLimits, [-180, 180])
    assert.equal(
      applyCameraOptionPatch(enabledRot, "follow-rotation-limit-enabled", false)
        .followRotationLimits,
      undefined,
    )

    const withFast3d = applyCameraOptionPatch(
      applyCameraOptionPatch(
        applyCameraOptionPatch(followCam, "fast3d-index", 0),
        "light3d-prerender-url",
        "/assets/prerender.webp",
      ),
      "fast3d-snapshots",
      {
        indexes: ["snap-1"],
        "snap-1": {
          "snapshot-name": "鸟瞰快照",
          "snapshot-images": ["/assets/snap0.png"],
          "snapshot-viewpoint": "vp-0",
        },
      },
    )
    assert.equal(withFast3d.fast3dIndex, 0)
    assert.equal(withFast3d.light3dPrerenderUrl, "/assets/prerender.webp")
    assert.deepEqual(withFast3d.fast3dSnapshots, [
      { name: "鸟瞰快照", images: ["/assets/snap0.png"], viewpoint: "vp-0" },
    ])
    const optsBack = twinCameraToOptions(withFast3d)
    assert.equal(optsBack["fast3d-index"], 0)
    assert.equal(optsBack["light3d-prerender-url"], "/assets/prerender.webp")

    const sampleNode: TwinSceneNode = {
      id: "pt-light-1",
      name: "点光源",
      kind: "pointLight",
      visible: true,
      position: [0, 3, 0],
      props: {},
    }
    const patchedNode = applyNodeSchemaOptionPatch(sampleNode, "origin-current", 2)
    assert.equal(patchedNode.props?.originPresetIndex, 2)
    assert.equal(twinNodeToSchemaOptions(patchedNode)["origin-current"], 2)

    // SpotLight & PointLight tyndallIntensity / origin-radius / target-radius round-trip
    const spotBase: TwinSceneNode = {
      id: "spot-rt-1",
      name: "聚光灯",
      kind: "spotLight",
      visible: true,
      position: [0, 6.5, 0],
      props: { intensity: 2.5, tyndallIntensity: 1.6, volumetricGodRay: true, lightRadius: 0.6, coneRadius: 4.5 },
    }
    const spotOpts = twinNodeToSchemaOptions(spotBase)
    assert.equal(spotOpts.tyndallIntensity, 1.6)
    assert.equal(spotOpts["origin-radius"], 0.6)
    assert.equal(spotOpts["target-radius"], 4.5)

    const updatedSpot = applyNodeSchemaOptionPatch(
      applyNodeSchemaOptionPatch(
        applyNodeSchemaOptionPatch(spotBase, "tyndallIntensity", 0),
        "origin-radius",
        1.1,
      ),
      "target-radius",
      7.2,
    )
    assert.equal(updatedSpot.props?.tyndallIntensity, 0)
    assert.equal(updatedSpot.props?.volumetricGodRay, false)
    assert.equal(updatedSpot.props?.lightRadius, 1.1)
    assert.equal(updatedSpot.props?.coneRadius, 7.2)

    // Per-avatar thirdPerson defaults & camera meta propagation
    const balloonCfg = defaultThirdPersonPresetConfig("balloon")
    const sedanCfg = defaultThirdPersonPresetConfig("sedan-black")
    assert.equal(balloonCfg.gravity, false)
    assert.equal(balloonCfg.speed, 6)
    assert.equal(balloonCfg.initialElevation, 15)
    assert.equal(sedanCfg.gravity, true)
    assert.equal(sedanCfg.speed, 10)
    assert.deepEqual(sedanCfg.focusOffset, [0, 1.3, 0])

    const balloonPreset = TWIN_3D_PRESETS.find((p) => p.id === "3d-cam-third-person-balloon")!
    const balloonRes = buildTwinFxOrSceneCreationResult({
      scene: makeBaseScene(),
      preset: balloonPreset,
      selectedTwinTarget: null,
      selectedIds: [],
      size: [1, 1, 1],
      center: [0, 0, 0],
      interactiveClick: true,
      defaultCameraPose: { position: [11, 8.5, 13], target: [0, 0.7, 0] },
      makeId: makeIdFactory(),
      buildLayer: (args) => buildLayerHelper({ ...args, preset: balloonPreset }),
    })
    assert.equal(balloonRes.ok, true)
    if (balloonRes.ok) {
      const createdCam = balloonRes.nextScene.cameras?.find((c) => c.presetAvatar === "balloon")
      assert.ok(createdCam)
      assert.equal(createdCam.speed, 6)
      assert.equal(createdCam.followDistance, 10.5)
      assert.equal(createdCam.followHeightOffset, 4.4)
      assert.equal(createdCam.collision?.gravity, false)
      assert.ok(createdCam.pose)
      assert.deepEqual(createdCam.pose.target, [0, 17, 0])
      assert.deepEqual(createdCam.pose.position, [0, 19.4, 10.5])
      const meta = balloonRes.nextScene.nodes?.find((n) => n.id === `__cam_meta_${createdCam.id}`)
      assert.deepEqual(meta?.props?.modelPosition, [0, 15, 0])
      assert.deepEqual(meta?.props?.focusOffset, [0, 2, 0])
      assert.deepEqual(meta?.props?.colliderOffset, [0, 10.877, 0])
    }
  })

  it("enforces full ShanHaiBi v4.7.14 layer restrictions, particle authoring, physics/constraint locks, and v2 FX DTCD roundtrip", () => {
    const makeId = makeIdFactory()
    const pathPreset = TWIN_3D_PRESETS.find((p) => p.id === "3d-fx-path-animation")!
    const layerPreset = TWIN_3D_PRESETS.find((p) => p.id === "3d-fx-layer-animation")!
    const explodePreset = TWIN_3D_PRESETS.find((p) => p.id === "3d-fx-explode-animation")!
    const particlePreset = TWIN_3D_PRESETS.find((p) => p.id === "3d-fx-particle-fountain")!
    const hingePreset = TWIN_3D_PRESETS.find((p) => p.id === "3d-fx-constraint-hinge")!

    // 1. Restriction rules: layerAnimation T8 check + explodeAnimation >1 direct T8 children
    const baseNodes: TwinSceneNode[] = [
      { id: "grp-parent", name: "塔楼组", kind: "transformGroup", visible: true, children: ["mesh-a"] },
      { id: "mesh-a", name: "部件A", parentId: "grp-parent", kind: "primitive", visible: true, props: { shape: "box" } },
      { id: "mesh-b", name: "部件B", kind: "primitive", visible: true, props: { shape: "box" } },
      { id: "ao-non-t8", name: "AO区", kind: "transformGroup", visible: true, props: { kitPieceType: "ao-region" } },
      { id: "walk-gltf", name: "机器人", kind: "gltfModel", visible: true },
      {
        id: "walk-clip",
        name: "WalkLoop",
        parentId: "walk-gltf",
        kind: "transformGroup",
        visible: true,
        props: { kitPieceType: "animation", name: "Walk" },
      },
    ]
    let scene: EditableScene = { ...makeBaseScene(), nodes: baseNodes }
    assert.equal(isNodeKc(baseNodes[3], baseNodes), true)
    assert.equal(isTransformNodeT8(baseNodes[3], baseNodes), false)
    assert.equal(isPhysicsCapableGw(baseNodes[1]), true)
    assert.equal(resolveDirectT8Children(baseNodes[0]!, baseNodes).length, 1)

    const badLayerOnAo = buildTwinFxOrSceneCreationResult({
      scene,
      preset: layerPreset,
      selectedTwinTarget: { kind: "node", id: "ao-non-t8" },
      selectedIds: [],
      size: [1, 1, 1],
      center: [0, 0, 0],
      interactiveClick: true,
      defaultCameraPose: { position: [10, 8, 12], target: [0, 0, 0] },
      makeId,
      buildLayer: (args) => buildLayerHelper({ ...args, preset: layerPreset }),
    })
    assert.equal(badLayerOnAo.ok, false)
    if (!badLayerOnAo.ok) assert.equal(badLayerOnAo.error, "当前组件无法添加分层动画")

    const badExplodeSingleChild = buildTwinFxOrSceneCreationResult({
      scene,
      preset: explodePreset,
      selectedTwinTarget: { kind: "node", id: "grp-parent" },
      selectedIds: [],
      size: [1, 1, 1],
      center: [0, 0, 0],
      interactiveClick: true,
      defaultCameraPose: { position: [10, 8, 12], target: [0, 0, 0] },
      makeId,
      buildLayer: (args) => buildLayerHelper({ ...args, preset: explodePreset }),
    })
    assert.equal(badExplodeSingleChild.ok, false)
    if (!badExplodeSingleChild.ok) {
      assert.equal(badExplodeSingleChild.error, "当前物体无法添加爆炸动画！")
    }

    const twoChildScene: EditableScene = {
      ...scene,
      nodes: [
        ...baseNodes,
        { id: "mesh-c", name: "部件C", parentId: "grp-parent", kind: "primitive", visible: true, props: { shape: "box" } },
      ],
    }
    const okExplode = buildTwinFxOrSceneCreationResult({
      scene: twoChildScene,
      preset: explodePreset,
      selectedTwinTarget: { kind: "node", id: "grp-parent" },
      selectedIds: [],
      size: [1, 1, 1],
      center: [0, 0, 0],
      interactiveClick: true,
      defaultCameraPose: { position: [10, 8, 12], target: [0, 0, 0] },
      makeId,
      buildLayer: (args) => buildLayerHelper({ ...args, preset: explodePreset }),
    })
    assert.equal(okExplode.ok, true)

    // 2. All camera types support 巡视动画{N} & walk-animation auto-upgrade
    const multiCamScene: EditableScene = {
      ...twoChildScene,
      cameras: [
        { ...createDefaultTwinCamera(), id: "cam-orbit-1", name: "环绕相机", kind: "arcRotate" },
        { ...createDefaultTwinCamera(), id: "cam-follow-1", name: "跟随相机", kind: "follow" },
      ],
    }
    const camPath1 = buildTwinFxOrSceneCreationResult({
      scene: multiCamScene,
      preset: pathPreset,
      selectedTwinTarget: { kind: "camera", id: "cam-orbit-1" },
      selectedIds: [],
      size: [1, 1, 1],
      center: [0, 0, 0],
      interactiveClick: true,
      defaultCameraPose: { position: [10, 8, 12], target: [0, 0, 0] },
      makeId,
      buildLayer: (args) => buildLayerHelper({ ...args, preset: pathPreset }),
    })
    assert.equal(camPath1.ok, true)
    if (camPath1.ok) {
      const patrol1 = camPath1.nextScene.nodes?.find((n) => n.name === "巡视动画1")
      assert.ok(patrol1)
      assert.equal(patrol1.props?.cameraId, "cam-orbit-1")
      const camPath2 = buildTwinFxOrSceneCreationResult({
        scene: camPath1.nextScene,
        preset: pathPreset,
        selectedTwinTarget: { kind: "camera", id: "cam-orbit-1" },
        selectedIds: [],
        size: [1, 1, 1],
        center: [0, 0, 0],
        interactiveClick: false,
        defaultCameraPose: { position: [10, 8, 12], target: [0, 0, 0] },
        makeId,
        buildLayer: (args) => buildLayerHelper({ ...args, preset: pathPreset }),
      })
      assert.equal(camPath2.ok, true)
      if (camPath2.ok) {
        assert.ok(camPath2.nextScene.nodes?.some((n) => n.name === "巡视动画2"))
      }
    }

    const walkPathRes = buildTwinFxOrSceneCreationResult({
      scene: twoChildScene,
      preset: pathPreset,
      selectedTwinTarget: { kind: "node", id: "walk-gltf" },
      selectedIds: [],
      size: [1, 1, 1],
      center: [0, 0, 0],
      interactiveClick: false,
      defaultCameraPose: { position: [10, 8, 12], target: [0, 0, 0] },
      makeId,
      buildLayer: (args) => buildLayerHelper({ ...args, preset: pathPreset }),
    })
    assert.equal(walkPathRes.ok, true)
    if (walkPathRes.ok) {
      const walkNode = walkPathRes.nextScene.nodes?.find((n) => n.parentId === "walk-gltf" && n.kind === "pathAnimation")
      assert.equal(walkNode?.props?.kitPieceType, "walk-animation")
      assert.equal(walkNode?.props?.isWalkAnimation, true)
    }

    // 3. particle-manager click placement vs drag auto-child 自由粒子1
    const pmClickRes = buildTwinFxOrSceneCreationResult({
      scene: twoChildScene,
      preset: particlePreset,
      selectedTwinTarget: null,
      selectedIds: [],
      size: [1, 1, 1],
      center: [0, 1, 0],
      interactiveClick: true,
      defaultCameraPose: { position: [10, 8, 12], target: [0, 0, 0] },
      makeId,
      buildLayer: (args) => buildLayerHelper({ ...args, preset: particlePreset }),
    })
    assert.equal(pmClickRes.ok, true)
    if (pmClickRes.ok) {
      assert.ok(pmClickRes.particleAuthoring?.managerId)
      const mgr = pmClickRes.nextScene.nodes!.find((n) => n.id === pmClickRes.particleAuthoring!.managerId)!
      assert.equal(mgr.props?.kitPieceType, "particle-manager")
      const c1 = createChildParticleNode({
        parentManager: mgr,
        scene: pmClickRes.nextScene,
        center: [2, 1, 0],
        size: [1, 1, 1],
        makeId,
        buildLayer: (args) => buildLayerHelper({ ...args, preset: particlePreset }),
      })
      assert.equal(c1.childNode.name, "自由粒子1")
      assert.equal(c1.childNode.props?.particleRole, "particle")
      const c2 = createChildParticleNode({
        parentManager: mgr,
        scene: c1.nextScene,
        center: [4, 1, 0],
        size: [1, 1, 1],
        makeId,
        buildLayer: (args) => buildLayerHelper({ ...args, preset: particlePreset }),
      })
      assert.equal(c2.childNode.name, "自由粒子2")
    }

    const pmDragRes = buildTwinFxOrSceneCreationResult({
      scene: twoChildScene,
      preset: particlePreset,
      selectedTwinTarget: null,
      selectedIds: [],
      size: [1, 1, 1],
      center: [0, 1, 0],
      interactiveClick: false,
      defaultCameraPose: { position: [10, 8, 12], target: [0, 0, 0] },
      makeId,
      buildLayer: (args) => buildLayerHelper({ ...args, preset: particlePreset }),
    })
    assert.equal(pmDragRes.ok, true)
    if (pmDragRes.ok) {
      assert.equal(pmDragRes.particleAuthoring, undefined)
      assert.ok(pmDragRes.nextScene.nodes?.some((n) => n.name === "自由粒子1" && n.props?.particleRole === "particle"))
    }

    // 4. Physics & constraint linkage + drag/reparent/delete guards
    let physNodes = applyNodePhysicsPatch(twoChildScene.nodes!, "grp-parent", { enabled: true, dynamic: true })
    const childA = physNodes.find((n) => n.id === "mesh-a")!
    assert.equal(hasAncestorEnablePhysics(childA, physNodes), true)
    // Enabling physics on descendant while ancestor has physics enabled stays locked false
    physNodes = applyNodePhysicsPatch(physNodes, "mesh-a", { enabled: true })
    assert.equal(physNodes.find((n) => n.id === "mesh-a")?.physics?.enabled, false)

    // Enable physics on mesh-b as valid second rigid body candidate
    physNodes = applyNodePhysicsPatch(physNodes, "mesh-b", { enabled: true, dynamic: true })
    const candidates = getPhysicsCandidateNodes(physNodes, "grp-parent")
    assert.deepEqual(
      candidates.map((n) => n.id),
      ["mesh-b"],
    )

    const cAddRes = buildTwinFxOrSceneCreationResult({
      scene: { ...twoChildScene, nodes: physNodes },
      preset: hingePreset,
      selectedTwinTarget: { kind: "node", id: "grp-parent" },
      selectedIds: [],
      size: [1, 1, 1],
      center: [0, 0, 0],
      interactiveClick: false,
      defaultCameraPose: { position: [10, 8, 12], target: [0, 0, 0] },
      makeId,
      buildLayer: (args) => buildLayerHelper({ ...args, preset: hingePreset }),
    })
    assert.equal(cAddRes.ok, true)
    if (cAddRes.ok) {
      let cNodes = cAddRes.nextScene.nodes!
      const cNode = cNodes.find((n) => n.props?.kitPieceType === "physics-constraint")!
      assert.equal(cNode.constraint?.bodyANodeId, "")
      assert.equal(cNode.constraint?.bodyBNodeId, "grp-parent")
      assert.equal(hasUnboundConstraintChild(cNodes.find((n) => n.id === "grp-parent"), cNodes), true)
      assert.equal(cNodes.find((n) => n.id === "grp-parent")?.physics?.dynamic, false)

      cNodes = applyConstraintBodyAChange(cNodes, cNode.id, "mesh-b")
      assert.equal(hasUnboundConstraintChild(cNodes.find((n) => n.id === "grp-parent"), cNodes), false)
      // Disabling physics on mesh-b clears constraint bodyA and relocks grp-parent dynamic = false
      cNodes = applyNodePhysicsPatch(cNodes, "grp-parent", { dynamic: true })
      cNodes = applyNodePhysicsPatch(cNodes, "mesh-b", { enabled: false })
      assert.equal(cNodes.find((n) => n.id === cNode.id)?.constraint?.bodyANodeId, "")
      assert.equal(cNodes.find((n) => n.id === "grp-parent")?.physics?.dynamic, false)

      assert.equal(canDragTwinNode(cNode, cNodes), false)
      assert.equal(canDragTwinNode(cNodes.find((n) => n.id === "mesh-b")!, cNodes), true)
      assert.equal(canReparentTwinNode(cNodes.find((n) => n.id === "mesh-b")!, cNodes.find((n) => n.id === "grp-parent"), cNodes), true)
      assert.equal(canReparentTwinNode(cNodes.find((n) => n.id === "mesh-b")!, cNodes.find((n) => n.id === "ao-non-t8"), cNodes), false)
      assert.equal(canDeleteTwinNode(cNodes.find((n) => n.id === "walk-clip"), null), false)
      assert.equal(canDeleteTwinNode(cNode, null), true)
    }

    // 5. Pure FlatBuffers DTCD roundtrip for all new v2 Ext + physics + constraint fields
    const extNodes: TwinSceneNode[] = [
      {
        id: "rt-body-a",
        name: "刚体A",
        kind: "primitive",
        visible: true,
        physics: { enabled: true, dynamic: true, disableSync: false, mass: 12.5, shape: "sphere" },
        props: { shape: "box", enablePhysics: true, dynamic: true, mass: 12.5, physicsShape: "sphere" },
      },
      {
        id: "rt-body-b",
        name: "刚体B",
        kind: "primitive",
        visible: true,
        physics: { enabled: true, dynamic: false, disableSync: true, mass: 0, shape: "box" },
        props: { shape: "box", enablePhysics: true, dynamic: false, disableSync: true },
      },
      {
        id: "rt-constraint",
        name: "距离约束",
        parentId: "rt-body-b",
        kind: "transformGroup",
        visible: true,
        constraint: {
          constraintType: "distance",
          bodyANodeId: "rt-body-a",
          bodyBNodeId: "rt-body-b",
          minAngleDeg: 0,
          maxAngleDeg: 0,
          distance: 7.5,
          enabled: true,
        },
        props: { kitPieceType: "physics-constraint" },
      },
      {
        id: "rt-path",
        name: "行走路径",
        kind: "pathAnimation",
        visible: true,
        props: {
          kitPieceType: "walk-animation",
          targetNodeId: "rt-body-a",
          waypoints: [[0, 0, 0], [5, 0, 5], [10, 0, 0]],
          closedLoop: true,
          passedUvScale: [2.5, 1],
          unpassedUvScale: [1.5, 1],
          transparencyMode: "alphatest",
          useNodeRotation: true,
          curveSmooth: 0.75,
          enableAnimationBlending: true,
          idleAnimationId: "idle-clip",
          walkAnimationId: "walk-clip",
          walkSwitchSpeed: 1.5,
          runAnimationId: "run-clip",
          runSwitchSpeed: 4.5,
        },
      },
      {
        id: "rt-layer",
        name: "分层",
        kind: "layerAnimation",
        visible: true,
        props: {
          enable: true,
          allowClick: true,
          clickAnimEnabled: false,
          floorBindings: ["rt-body-a"],
          pullDistanceXz: [3, 6],
        },
      },
      {
        id: "rt-explode",
        name: "爆炸",
        kind: "explodeAnimation",
        visible: true,
        props: {
          targetGroupId: "rt-body-a",
          fragmentBindings: ["rt-body-a", "rt-body-b"],
          explodeEasingName: "Cubic.easeOut",
        },
      },
      {
        id: "rt-carousel",
        name: "轮播",
        kind: "carouselAnimation",
        visible: true,
        props: {
          switchPerspective: true,
          selectCameraId: "cam-rt",
          groups: [{ targetNodeIds: ["rt-body-a"], perspectiveKind: 1, perspectiveValues: [1, 2, 3, 0, 0, 0] }],
        },
      },
      {
        id: "rt-particle",
        name: "自由粒子1",
        kind: "particleSystem",
        visible: true,
        props: {
          particleRole: "particle",
          emitting: false,
          followMeshId: "rt-body-a",
          noiseStrength: [2, 3, 4],
          minScale: [1.5, 0.5],
          maxScale: [2.5, 1.5],
          coneAngle: 360,
          preWarmCycles: 5,
        },
      },
    ]
    const rtScene: EditableScene = { ...makeBaseScene(), nodes: extNodes }
    const { snapshot: extSnap } = serializeCanvasDocument({
      mode: "editor",
      activeBoard: { id: "b-ext-rt", name: "FX Ext RT", scene: rtScene },
    })
    const decExtBoard = decodeCanvasDocumentToBoard(extSnap)
    assert.ok(decExtBoard)
    const decNodes = decExtBoard.scene.nodes ?? []
    assert.deepEqual(decNodes.find((n) => n.id === "rt-body-a")?.physics, {
      enabled: true,
      dynamic: true,
      disableSync: false,
      mass: 12.5,
      shape: "sphere",
    })
    assert.deepEqual(decNodes.find((n) => n.id === "rt-constraint")?.constraint, {
      constraintType: "distance",
      bodyANodeId: "rt-body-a",
      bodyBNodeId: "rt-body-b",
      minAngleDeg: 0,
      maxAngleDeg: 0,
      distance: 7.5,
      enabled: true,
    })
    const decPath = decNodes.find((n) => n.id === "rt-path")!
    assert.equal(decPath.props?.closed, true)
    assert.equal(decPath.props?.passedUvScale, 2.5)
    assert.equal(decPath.props?.transparencyMode, 1)
    assert.equal(decPath.props?.walkAnimation, "walk-clip")
    const decLayer = decNodes.find((n) => n.id === "rt-layer")!
    assert.equal(decLayer.props?.clickAnimEnabled, false)
    assert.deepEqual(decLayer.props?.floorBindings, ["rt-body-a"])
    assert.deepEqual(decLayer.props?.pullDistanceXz, [3, 6])
    const decCar = decNodes.find((n) => n.id === "rt-carousel")!
    assert.equal(decCar.props?.selectCameraId, "cam-rt")
    assert.deepEqual(
      (decCar.props?.groups as { perspectiveValues: number[] }[] | undefined)?.[0]
        ?.perspectiveValues,
      [1, 2, 3, 0, 0, 0],
    )
    const decPs = decNodes.find((n) => n.id === "rt-particle")!
    assert.equal(decPs.props?.particleRole, "particle")
    assert.equal(decPs.props?.emitting, false)
    assert.equal(decPs.props?.followMeshId, "rt-body-a")
    assert.deepEqual(decPs.props?.noiseStrength, [2, 3, 4])
    assert.deepEqual(decPs.props?.minScale, [1.5, 0.5])
    assert.equal(decPs.props?.coneAngle, 360)
  })
})
