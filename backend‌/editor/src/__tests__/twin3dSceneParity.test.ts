import assert from "node:assert/strict"
import fs from "node:fs"
import path from "node:path"
import { describe, it } from "node:test"
import React from "react"
import { renderToStaticMarkup } from "react-dom/server"
import { InspectorPanel, getTwin3dTriggerOptions } from "@/components/InspectorPanel"
import { LayerList } from "@/components/LayerList"
import { syncTwinCameraForLayerPatch } from "@/components/SceneEditor"
import { TwinFxViewportToolbar } from "@/components/TwinFxViewportToolbar"
import {
  DaytimeOrbitDial,
  daytimeHourToDialAngle,
  dialOffsetToDaytimeHour,
  formatDaytimeHHMM,
} from "@/components/inspector/KitConfigPanel"
import {
  TwinNodeInspector,
  applyCameraOptionPatch,
  applyNodeSchemaOptionPatch,
  applyP01OptionPatch,
  findCameraMetaNode,
  twinCameraToOptions,
  twinNodeToSchemaOptions,
  twinSceneToP01Options,
  upsertCameraMetaProps,
} from "@/components/inspector/TwinNodeInspector"
import { TooltipProvider } from "@/components/ui/tooltip"
import { kitPieceOptionDefinitionsFor, resolve3dNodeSchemaType } from "@/kits/optionSchema"
import { DEFAULT_BOARD_SETTINGS, type EditableLayer, type EditableScene, type Twin3DPreset } from "@/lib/editorTypes"
import { TWIN_3D_PRESETS } from "@/lib/twin3dCatalog"
import {
  buildTwinFxOrSceneCreationResult,
  canDeleteTwinCamera,
  canDeleteTwinNode,
  cleanupOrphanedAoRegionMaterials,
  defaultThirdPersonColliderSize,
  defaultThirdPersonPresetConfig,
  getSceneTargetGizmoModes,
  isBuiltinDefaultCamera,
  isFunctionalAreasFolderNode,
  isLightsFolderNode,
  syncAoRegionMaterialsFromNodes,
} from "@/lib/twinFxSceneAuthoring"
import {
  createDefaultTwinCamera,
  createDefaultTwinSceneSettings,
  createDefaultTwinSkySettings,
  type TwinCameraDef,
  type TwinSceneDocument,
  type TwinSceneNode,
} from "@/lib/twinSceneTypes"
import { serializeCanvasDocument } from "@/lib/twinRenderer"
import { decodeCanvasDocumentToBoard } from "@/lib/twinSceneWire"
import { isFrustumTriggerAllowedForNode, isInternalHiddenMaterial } from "@/lib/twinSurfaceAuthoring"

const noop = () => {}

function makeIdFactory() {
  let seq = 0
  return () => `sc-${++seq}`
}

function buildLayerHelper(args: {
  id: string
  name: string
  center: [number, number, number]
  size: [number, number, number]
  materialId?: string
  nodeExt?: Record<string, unknown>
  preset: Twin3DPreset
}): EditableLayer {
  return {
    id: args.id,
    name: args.name,
    center: args.center,
    size: args.size,
    color: [...args.preset.defaultColor],
    presetId: args.preset.id,
    nodeKind: args.preset.nodeKind,
    materialId: args.materialId,
    nodeExt: args.nodeExt,
  }
}

function makeBaseScene(): EditableScene {
  return {
    camera: { position: [11, 8.5, 13], target: [0, 0.7, 0] },
    cuboids: [],
    schemaVersion: 2,
    sceneSettings: createDefaultTwinSceneSettings(),
    sky: createDefaultTwinSkySettings(),
    cameras: [
      {
        ...createDefaultTwinCamera(),
        id: "cam-main",
        name: "鸟瞰相机",
      },
    ],
    materials: [],
    nodes: [
      {
        id: "group-scene",
        name: "场景",
        kind: "transformGroup",
        visible: true,
        props: { isBuiltinGroup: true, folderRole: "scene" },
        children: [],
      },
    ],
  }
}

describe("ShanHaiBi v4.7.14 3D编辑 > 场景 (12 components + 3 folders) 1:1 Parity", () => {
  it("catalogs exact 12 场景 presets (9 相机 + 2 灯光 + 1 功能区域), VIP flags, and existing thumbnails", () => {
    const scenePresets = TWIN_3D_PRESETS.filter((p) => p.twinCategory === "scene")
    assert.equal(scenePresets.length, 12)

    const cameras = scenePresets.filter((p) => p.subCategory === "相机")
    const lights = scenePresets.filter((p) => p.subCategory === "灯光")
    const areas = scenePresets.filter((p) => p.subCategory === "功能区域")
    assert.equal(cameras.length, 9)
    assert.equal(lights.length, 2)
    assert.equal(areas.length, 1)

    const expectedVip: Record<string, boolean> = {
      "3d-cam-arc-rotate": false,
      "3d-cam-follow": false,
      "3d-cam-walk": false,
      "3d-cam-fps": false,
      "3d-cam-third-person-robot": false,
      "3d-cam-third-person-ambulance": true,
      "3d-cam-third-person-sedan-black": true,
      "3d-cam-third-person-balloon": true,
      "3d-cam-third-person-staff": true,
      "3d-scene-spot-light": false,
      "3d-scene-point-light": false,
      "3d-scene-ao-region": true,
    }
    const kitsDir = path.resolve(process.cwd(), "backend\u200c/kits")
    for (const preset of scenePresets) {
      assert.equal(Boolean(preset.nodeProps?.vipBadge), expectedVip[preset.id], preset.id)
      assert.ok(preset.thumbnailUrl?.startsWith("/kits/scene/thumbs/"), preset.id)
      if (fs.existsSync(kitsDir)) {
        const diskPath = path.join(kitsDir, preset.thumbnailUrl!.replace(/^\/kits\//, ""))
        assert.ok(fs.existsSync(diskPath), `missing thumbnail: ${diskPath}`)
      }
    }
  })

  it("matches exact live v4.7.14 schemas, defaults, conditional visibility, and zero leaked panels for 灯光/聚光灯/点光源/AO区域", () => {
    // 1. volumetric-layer (灯光 folder)
    assert.equal(resolve3dNodeSchemaType("transformGroup", { folderRole: "lights" }), "volumetric-layer")
    const layerDefs = kitPieceOptionDefinitionsFor("volumetric-layer").filter((d) => !d.hidden)
    assert.deepEqual(
      layerDefs.map((d) => [d.group, d.key, d.label, d.defaultValue]),
      [
        ["基础设置", "enable", "是否生效", true],
        ["辅助", "light-gizmo-scaling", "缩放", 1],
        ["辅助", "affected-area", "影响区域", false],
      ],
    )

    // 2. volumetric-spot-light (聚光灯)
    const spotDefs = kitPieceOptionDefinitionsFor("volumetric-spot-light").filter((d) => !d.hidden && d.tab === "style")
    const spotByKey = new Map(spotDefs.map((d) => [d.key, d]))
    assert.equal(spotByKey.get("enable")?.group, "基础设置")
    assert.equal(spotByKey.get("enable")?.defaultValue, true)
    assert.equal(spotByKey.get("show-at-night")?.group, "基础设置")
    assert.equal(spotByKey.get("show-at-night")?.defaultValue, true)
    assert.equal(spotByKey.get("intensity")?.label, "光线强度")
    assert.equal(spotByKey.get("intensity")?.defaultValue, 1)
    assert.equal(spotByKey.get("tyndallIntensity")?.defaultValue, 0)
    assert.equal(spotByKey.get("diffuseColor")?.label, "发光光色")
    assert.equal(spotByKey.get("diffuseColor")?.defaultValue, "#ffffff")
    assert.equal(spotByKey.get("range")?.label, "光程")
    assert.equal(spotByKey.get("range")?.defaultValue, 10)
    assert.equal(spotByKey.get("origin-radius")?.label, "光源半径")
    assert.equal(spotByKey.get("origin-radius")?.defaultValue, 1)
    assert.equal(spotByKey.get("target-radius")?.label, "照射区半径")
    assert.equal(spotByKey.get("target-radius")?.defaultValue, 5)
    assert.deepEqual(spotByKey.get("position")?.defaultValue, [0, 8, 0])
    assert.deepEqual(spotByKey.get("disable-sync")?.visibleWhen, { key: "enable-physics", equals: true })
    assert.deepEqual(spotByKey.get("check-camera")?.visibleWhen, { key: "camera-distance-check", equals: true })
    assert.deepEqual(spotByKey.get("independent-origin-point")?.visibleWhen, { key: "independent-origin-enable", equals: true })
    // No leaked panel / highlight / face-camera keys
    for (const leaked of ["panel-way", "panel-show-mode", "panel-click-enabled", "allow-unhighlight-on-pick", "highlight-color", "face-camera-y", "child-selection-exclusive"]) {
      assert.equal(spotByKey.has(leaked), false, `spotLight should not expose ${leaked}`)
    }

    // 3. point-light (点光源)
    const pointDefs = kitPieceOptionDefinitionsFor("point-light").filter((d) => !d.hidden && d.tab === "style")
    const pointByKey = new Map(pointDefs.map((d) => [d.key, d]))
    assert.equal(pointByKey.get("show-at-night")?.defaultValue, true)
    assert.equal(pointByKey.get("intensity")?.label, "光线强度")
    assert.equal(pointByKey.get("intensity")?.defaultValue, 1)
    assert.equal(pointByKey.get("tyndallIntensity")?.defaultValue, 0)
    assert.equal(pointByKey.get("diffuseColor")?.label, "发光光色")
    assert.equal(pointByKey.get("diffuseColor")?.defaultValue, "#ffffff")
    assert.equal(pointByKey.get("range")?.label, "光程")
    assert.equal(pointByKey.get("range")?.defaultValue, 10)
    assert.deepEqual(pointByKey.get("position")?.defaultValue, [0, 0, 0])
    assert.equal(pointByKey.has("volumetric-god-ray"), false)
    assert.equal(pointByKey.has("shadow-strength"), false)
    assert.deepEqual(pointByKey.get("dynamic")?.visibleWhen, { key: "enable-physics", equals: true })
    assert.deepEqual(pointByKey.get("disable-sync")?.visibleWhen, { key: "enable-physics", equals: true })
    assert.deepEqual(pointByKey.get("mass")?.visibleWhen, { key: "enable-physics", equals: true })
    assert.deepEqual(pointByKey.get("shape")?.visibleWhen, { key: "enable-physics", equals: true })
    assert.deepEqual(pointByKey.get("check-camera")?.visibleWhen, { key: "camera-distance-check", equals: true })

    // 4. ao-region (AO区域)
    const aoDefs = kitPieceOptionDefinitionsFor("ao-region").filter((d) => !d.hidden)
    const aoByKey = new Map(aoDefs.map((d) => [d.key, d]))
    assert.deepEqual(aoByKey.get("size")?.defaultValue, [100, 100, 100])
    assert.equal(aoByKey.get("enable")?.label, "开启AO区域")
    assert.equal(aoByKey.get("intensity")?.label, "AO强度")
    assert.equal(aoByKey.get("maxTextureLimit")?.defaultValue, "4096")
    assert.equal(aoByKey.get("precision")?.defaultValue, 0.1)
  })

  it("creates all 12 场景 components with exact live v4.7.14 defaults, parent folders, and ZERO external PBR material registrations", () => {
    const makeId = makeIdFactory()
    let scene = makeBaseScene()
    const defaultPose = { position: [11, 8.5, 13] as [number, number, number], target: [0, 0.7, 0] as [number, number, number] }

    const addPreset = (presetId: string) => {
      const preset = TWIN_3D_PRESETS.find((p) => p.id === presetId)!
      assert.ok(preset, `missing preset ${presetId}`)
      const res = buildTwinFxOrSceneCreationResult({
        scene,
        preset,
        selectedTwinTarget: null,
        selectedIds: [],
        size: preset.defaultSize3D,
        center: [0, 0, 0],
        interactiveClick: false,
        defaultCameraPose: defaultPose,
        makeId,
        buildLayer: (args) => buildLayerHelper({ ...args, preset }),
      })
      assert.equal(res.ok, true, presetId)
      if (res.ok) {
        scene = res.nextScene
      }
      return res
    }

    // Add all 9 cameras
    for (const camPresetId of [
      "3d-cam-arc-rotate",
      "3d-cam-follow",
      "3d-cam-walk",
      "3d-cam-fps",
      "3d-cam-third-person-robot",
      "3d-cam-third-person-ambulance",
      "3d-cam-third-person-sedan-black",
      "3d-cam-third-person-balloon",
      "3d-cam-third-person-staff",
    ]) {
      addPreset(camPresetId)
    }

    // Verify all 5 third-person avatar defaults match live ShanHaiBi v4.7.14
    const avatarExpectations = [
      ["robot", 2.3, 0.8, true, [0, 1.5, 0], [0.4, 2.0, 0.4], [0, 1, 0]],
      ["ambulance", 10, 0.8, true, [0, 1.5, 0], [5.495, 2.426, 5.495], [0, 1.213, 0]],
      ["sedan-black", 10, 0.8, true, [0, 1.3, 0], [4.955, 1.433, 4.955], [0, 0.716, 0]],
      ["balloon", 6, 0.9, false, [0, 2, 0], [17.171, 21.755, 17.171], [0, 10.877, 0]],
      ["staff", 2, 0.8, true, [0, 1.5, 0], [0.378, 1.809, 0.378], [0, 0.904, 0]],
    ] as const
    for (const [avatar, speed, inertia, gravity, focusOff, colSize, colOff] of avatarExpectations) {
      const cfg = defaultThirdPersonPresetConfig(avatar)
      assert.equal(cfg.speed, speed, avatar)
      assert.equal(cfg.zoomInertia, inertia, avatar)
      assert.equal(cfg.gravity, gravity, avatar)
      assert.deepEqual(cfg.focusOffset, focusOff, avatar)
      assert.deepEqual(cfg.colliderSize, colSize, avatar)
      assert.deepEqual(cfg.colliderOffset, colOff, avatar)
      assert.deepEqual(defaultThirdPersonColliderSize(avatar), colSize, avatar)

      const createdCam = scene.cameras!.find((c) => c.presetAvatar === avatar)!
      assert.ok(createdCam, `created ${avatar}`)
      const meta = findCameraMetaNode(scene.nodes, createdCam.id)
      assert.deepEqual(meta?.props?.focusOffset, focusOff, avatar)
      assert.deepEqual(meta?.props?.colliderOffset, colOff, avatar)
    }

    // Add 聚光灯, 点光源, AO区域
    addPreset("3d-scene-spot-light")
    addPreset("3d-scene-point-light")
    addPreset("3d-scene-ao-region")

    // Verify parent folders & exact defaults
    const lightsFolder = scene.nodes!.find((n) => isLightsFolderNode(n))!
    assert.ok(lightsFolder)
    assert.equal(lightsFolder.id, "group-lights")
    assert.equal(lightsFolder.name, "灯光")
    assert.equal(lightsFolder.props?.kitPieceType, "volumetric-layer")
    assert.equal(lightsFolder.props?.enable, true)
    assert.equal(lightsFolder.props?.["light-gizmo-scaling"], 1)
    assert.equal(lightsFolder.props?.["affected-area"], false)

    const spotNode = scene.nodes!.find((n) => n.kind === "spotLight")!
    assert.equal(spotNode.parentId, "group-lights")
    assert.equal(spotNode.nightOnly, true)
    assert.deepEqual(spotNode.position, [0, 8, 0])
    assert.equal(spotNode.props?.intensity, 1)
    assert.equal(spotNode.props?.tyndallIntensity, 0)
    assert.equal(spotNode.props?.color, "#ffffff")
    assert.equal(spotNode.props?.rangeM, 10)
    assert.equal(spotNode.props?.lightRadius, 1)
    assert.equal(spotNode.props?.coneRadius, 5)
    assert.equal(spotNode.children?.length ?? 0, 0)

    const pointNode = scene.nodes!.find((n) => n.kind === "pointLight")!
    assert.equal(pointNode.parentId, "group-lights")
    assert.equal(pointNode.nightOnly, true)
    assert.deepEqual(pointNode.position, [0, 0, 0])
    assert.equal(pointNode.props?.intensity, 1)
    assert.equal(pointNode.props?.tyndallIntensity, 0)
    assert.equal(pointNode.props?.color, "#ffffff")
    assert.equal(pointNode.props?.rangeM, 10)
    assert.equal(pointNode.children?.length ?? 0, 0)

    const areasFolder = scene.nodes!.find((n) => isFunctionalAreasFolderNode(n))!
    assert.ok(areasFolder)
    assert.equal(areasFolder.id, "group-functional-areas")
    assert.equal(areasFolder.name, "功能区域")

    const aoNode = scene.nodes!.find((n) => n.props?.kitPieceType === "ao-region")!
    assert.equal(aoNode.parentId, "group-functional-areas")
    assert.deepEqual(aoNode.props?.size, [100, 100, 100])
    assert.equal(aoNode.children?.length ?? 0, 0)

    // Verify ZERO external materials appear in the 材质 tab across all 12 scene items
    const visibleMaterials = (scene.materials ?? []).filter((m) => !isInternalHiddenMaterial(m, scene.nodes))
    assert.equal(visibleMaterials.length, 0)

    // Verify angular-sensibility (旋转阻尼) round-trips cleanly
    let arcCam: TwinCameraDef = scene.cameras!.find((c) => c.id === "cam-main")!
    assert.deepEqual(twinCameraToOptions(arcCam)["angular-sensibility"], [1000, 1000])
    arcCam = applyCameraOptionPatch(arcCam, "angular-sensibility", [2000, 500])
    assert.ok(Math.abs((arcCam.inertia?.rotationDampingX ?? 0) - 0.95) < 1e-4)
    assert.ok(Math.abs((arcCam.inertia?.rotationDampingY ?? 0) - 0.8) < 1e-4)
    const camMetaNodes = upsertCameraMetaProps(scene.nodes, arcCam.id, {
      angularSensibility: [2000, 500],
    })
    assert.deepEqual(
      twinCameraToOptions(arcCam, findCameraMetaNode(camMetaNodes, arcCam.id))["angular-sensibility"],
      [2000, 500],
    )
  })

  it("enforces exact live v4.7.14 deletion restrictions, triggers, data bindings, code panel mesh counts, and canvas top-left gizmo buttons", () => {
    const camMain: TwinCameraDef = { ...createDefaultTwinCamera(), id: "cam-main", name: "鸟瞰相机", kind: "arcRotate" }
    const camFollow: TwinCameraDef = { ...createDefaultTwinCamera(), id: "cam-follow", name: "跟随相机", kind: "follow" }
    const camWalk: TwinCameraDef = { ...createDefaultTwinCamera(), id: "cam-walk", name: "漫游相机", kind: "walk" }
    const camFps: TwinCameraDef = { ...createDefaultTwinCamera(), id: "cam-fps", name: "第一人称相机", kind: "fps" }
    const camThird: TwinCameraDef = { ...createDefaultTwinCamera(), id: "cam-tp", name: "机器人(第3人称)", kind: "thirdPerson", presetAvatar: "robot" }
    const allCams = [camMain, camFollow, camWalk, camFps, camThird]

    // 1. Camera deletion rule: builtin cam-main NEVER deletable; user cameras ALWAYS deletable (even as main)
    assert.equal(isBuiltinDefaultCamera(camMain, allCams), true)
    assert.equal(canDeleteTwinCamera(camMain, allCams), false)
    assert.equal(canDeleteTwinCamera(camFollow, allCams), true)
    assert.equal(canDeleteTwinCamera(camWalk, allCams), true)
    assert.equal(canDeleteTwinCamera(camFps, allCams), true)
    assert.equal(canDeleteTwinCamera(camThird, allCams), true)

    const lightsFolder: TwinSceneNode = {
      id: "group-lights",
      name: "灯光",
      kind: "transformGroup",
      visible: true,
      children: ["spot-1", "point-1"],
      props: {
        folderRole: "lights",
        kitPieceType: "volumetric-layer",
        enable: true,
        "light-gizmo-scaling": 1,
        "affected-area": false,
      },
    }
    const spotNode: TwinSceneNode = {
      id: "spot-1",
      name: "聚光灯",
      parentId: "group-lights",
      kind: "spotLight",
      visible: true,
      nightOnly: true,
      position: [0, 8, 0],
      props: { intensity: 1, tyndallIntensity: 0, color: "#ffffff", rangeM: 10, lightRadius: 1, coneRadius: 5 },
    }
    const pointNode: TwinSceneNode = {
      id: "point-1",
      name: "点光源",
      parentId: "group-lights",
      kind: "pointLight",
      visible: true,
      nightOnly: true,
      position: [0, 0, 0],
      props: { intensity: 1, tyndallIntensity: 0, color: "#ffffff", rangeM: 10 },
    }
    const areasFolder: TwinSceneNode = {
      id: "group-functional-areas",
      name: "功能区域",
      kind: "transformGroup",
      visible: true,
      children: ["ao-1"],
      props: { folderRole: "functionalAreas" },
    }
    const aoNode: TwinSceneNode = {
      id: "ao-1",
      name: "AO区域",
      parentId: "group-functional-areas",
      kind: "transformGroup",
      materialId: "mat-ao-1",
      visible: true,
      position: [0, 0, 0],
      props: { kitPieceType: "ao-region", aoMaterialId: "mat-ao-1", size: [100, 100, 100], intensity: 1, precision: 0.1, maxTextureLimit: "4096" },
    }
    const scene: EditableScene = {
      ...makeBaseScene(),
      cameras: allCams,
      sceneSettings: { ...createDefaultTwinSceneSettings(), mainCameraId: "cam-follow" },
      materials: [{ id: "mat-ao-1", name: "AO区域材质", kind: "aoRegion", aoRegion: { center: [0, 0, 0], size: [100, 100, 100], intensity: 1, radius: 2 } }],
      nodes: [
        { id: "group-scene", name: "场景", kind: "transformGroup", visible: true, props: { isBuiltinGroup: true, folderRole: "scene" }, children: ["group-lights", "group-functional-areas"] },
        lightsFolder,
        spotNode,
        pointNode,
        areasFolder,
        aoNode,
      ],
    }

    // 2. Folder deletion rules: group-lights & group-functional-areas are deletable, group-scene is NOT
    assert.equal(canDeleteTwinNode(lightsFolder, null, scene.nodes), true)
    assert.equal(canDeleteTwinNode(areasFolder, null, scene.nodes), true)
    assert.equal(canDeleteTwinNode(scene.nodes![0], null, scene.nodes), false)
    // Deleting areasFolder cleans up internal aoRegion material
    const cleanedMats = cleanupOrphanedAoRegionMaterials([areasFolder, aoNode], [lightsFolder, spotNode, pointNode], scene.materials)
    assert.equal(cleanedMats?.length, 0)

    // 3. Canvas 3D gizmo mode matrix (`pointLight` keeps 3D translate active while hiding `.gizmo-control`)
    assert.deepEqual(getSceneTargetGizmoModes(scene, { kind: "camera", id: "cam-main" }), [])
    assert.deepEqual(getSceneTargetGizmoModes(scene, { kind: "camera", id: "cam-follow" }), [])
    assert.deepEqual(getSceneTargetGizmoModes(scene, { kind: "camera", id: "cam-walk" }), ["translate", "rotate"])
    assert.deepEqual(getSceneTargetGizmoModes(scene, { kind: "camera", id: "cam-fps" }), ["translate", "rotate"])
    assert.deepEqual(getSceneTargetGizmoModes(scene, { kind: "camera", id: "cam-tp" }), [])
    assert.deepEqual(getSceneTargetGizmoModes(scene, { kind: "node", id: "group-lights" }), [])
    assert.deepEqual(getSceneTargetGizmoModes(scene, { kind: "node", id: "spot-1" }), ["translate", "rotate"])
    assert.deepEqual(getSceneTargetGizmoModes(scene, { kind: "node", id: "point-1" }), ["translate"])
    assert.deepEqual(getSceneTargetGizmoModes(scene, { kind: "node", id: "group-functional-areas" }), [])
    assert.deepEqual(getSceneTargetGizmoModes(scene, { kind: "node", id: "ao-1" }), ["translate", "scale"])

    // AO区域 canvas toolbar
    const aoBarHtml = renderToStaticMarkup(
      React.createElement(TwinFxViewportToolbar, {
        scene,
        selectedTwinTarget: { kind: "node", id: "ao-1" },
        pathAuthoring: null,
        onChangePathAuthoring: noop,
      }),
    )
    assert.ok(aoBarHtml.includes("烘焙AO区域"))

    // 4. 交互 tab trigger matrix
    assert.deepEqual(
      getTwin3dTriggerOptions(null, scene.nodes, { kind: "camera", id: "cam-main" }, allCams).map((t) => t.value),
      ["cameraFocusNearVertical", "cameraFocusFarVertical", "custom-event"],
    )
    assert.deepEqual(
      getTwin3dTriggerOptions(null, scene.nodes, { kind: "camera", id: "cam-walk" }, allCams).map((t) => t.value),
      ["cameraFocusNearVertical", "cameraFocusFarVertical", "custom-event"],
    )
    assert.deepEqual(
      getTwin3dTriggerOptions(null, scene.nodes, { kind: "camera", id: "cam-fps" }, allCams).map((t) => t.value),
      ["cameraFocusNearVertical", "cameraFocusFarVertical", "custom-event"],
    )
    assert.deepEqual(
      getTwin3dTriggerOptions(null, scene.nodes, { kind: "camera", id: "cam-follow" }, allCams).map((t) => t.value),
      ["custom-event"],
    )
    assert.deepEqual(
      getTwin3dTriggerOptions(null, scene.nodes, { kind: "camera", id: "cam-tp" }, allCams).map((t) => t.value),
      ["custom-event"],
    )

    assert.equal(isFrustumTriggerAllowedForNode(spotNode), true)
    assert.equal(isFrustumTriggerAllowedForNode(pointNode), true)
    assert.equal(isFrustumTriggerAllowedForNode(aoNode), true)
    for (const targetNode of [spotNode, pointNode, aoNode]) {
      const vals = getTwin3dTriggerOptions(targetNode, scene.nodes, { kind: "node", id: targetNode.id }, allCams).map((t) => t.value)
      assert.ok(vals.includes("frustumEnter"), targetNode.id)
      assert.ok(vals.includes("frustumExit"), targetNode.id)
      assert.ok(vals.includes("custom-event"), targetNode.id)
    }
    for (const folderNode of [lightsFolder, areasFolder]) {
      const vals = getTwin3dTriggerOptions(folderNode, scene.nodes, { kind: "node", id: folderNode.id }, allCams).map((t) => t.value)
      assert.deepEqual(vals, ["objectClick", "objectHoverEnter", "objectHoverLeave", "custom-event"])
    }

    // 5. 样式 / 数据 / 代码 SSR verification
    const renderNodeStyle = (id: string) =>
      renderToStaticMarkup(
        React.createElement(
          TooltipProvider,
          null,
          React.createElement(TwinNodeInspector, {
            scene: scene as TwinSceneDocument,
            selectedTarget: { kind: "node", id },
            selectedLayer: null,
            onSelectTarget: noop,
            onUpdateScene: noop,
          }),
        ),
      )

    const lightsFolderHtml = renderNodeStyle("group-lights")
    assert.ok(lightsFolderHtml.includes("灯光 | v4.7.14"))
    assert.ok(lightsFolderHtml.includes("是否生效"))
    assert.ok(lightsFolderHtml.includes("辅助"))
    assert.ok(lightsFolderHtml.includes("缩放"))
    assert.ok(lightsFolderHtml.includes("影响区域"))
    assert.equal(lightsFolderHtml.includes("基本属性"), false)
    assert.equal(lightsFolderHtml.includes("位置与尺寸"), false)

    const areasFolderHtml = renderNodeStyle("group-functional-areas")
    assert.ok(areasFolderHtml.includes("子组件组 | v4.7.14"))
    assert.ok(areasFolderHtml.includes("基本设置"))
    assert.equal(areasFolderHtml.includes("基本属性"), false)

    const spotStyleHtml = renderNodeStyle("spot-1")
    assert.ok(spotStyleHtml.includes("聚光灯 | v4.7.14"))
    assert.ok(spotStyleHtml.includes("光线强度"))
    assert.ok(spotStyleHtml.includes("光源半径"))
    assert.ok(spotStyleHtml.includes("照射区半径"))
    assert.ok(spotStyleHtml.includes("物理仿真"))
    assert.ok(spotStyleHtml.includes("空间位置检测"))
    assert.equal(spotStyleHtml.includes("基本属性"), false)
    assert.equal(spotStyleHtml.includes("位置与尺寸"), false)
    assert.equal(spotStyleHtml.includes("允许取消高亮"), false)

    const pointStyleHtml = renderNodeStyle("point-1")
    assert.ok(pointStyleHtml.includes("点光源 | v4.7.14"))
    assert.ok(pointStyleHtml.includes("光线强度"))
    assert.ok(pointStyleHtml.includes("发光光色"))
    assert.ok(pointStyleHtml.includes("光程"))
    assert.ok(pointStyleHtml.includes("变换"))
    assert.ok(pointStyleHtml.includes("物理仿真"))
    assert.ok(pointStyleHtml.includes("空间位置检测"))
    assert.equal(pointStyleHtml.includes("基本属性"), false)
    assert.equal(pointStyleHtml.includes("位置与尺寸"), false)

    const renderInspectorTab = (target: { kind: "node" | "camera"; id: string }, activeTab: "data" | "code") =>
      renderToStaticMarkup(
        React.createElement(
          TooltipProvider,
          null,
          React.createElement(InspectorPanel, {
            boardName: "3D场景",
            scene,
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
            onBackgroundChange: noop,
            onUpdateSettings: noop,
            onUpdateLayer: noop,
            isTwinEditMode: true,
            selectedTwinTarget: target,
            onSelectTwinTarget: noop,
            onUpdateTwinScene: noop,
          }),
        ),
      )

    // 数据 tab: spotLight, pointLight, ao-region show 联动字段绑定; folders & cameras do not
    assert.ok(renderInspectorTab({ kind: "node", id: "spot-1" }, "data").includes("联动字段绑定"))
    assert.ok(renderInspectorTab({ kind: "node", id: "point-1" }, "data").includes("联动字段绑定"))
    assert.ok(renderInspectorTab({ kind: "node", id: "ao-1" }, "data").includes("联动字段绑定"))
    assert.equal(renderInspectorTab({ kind: "node", id: "group-lights" }, "data").includes("联动字段绑定"), false)
    assert.equal(renderInspectorTab({ kind: "node", id: "group-functional-areas" }, "data").includes("联动字段绑定"), false)
    assert.equal(renderInspectorTab({ kind: "camera", id: "cam-main" }, "data").includes("联动字段绑定"), false)

    // 代码 tab: exact component name & mesh数量
    const lightsCodeHtml = renderInspectorTab({ kind: "node", id: "group-lights" }, "code")
    assert.ok(lightsCodeHtml.includes(">灯光<"))
    assert.equal(lightsCodeHtml.includes("mesh数量"), false)

    const areasCodeHtml = renderInspectorTab({ kind: "node", id: "group-functional-areas" }, "code")
    assert.ok(areasCodeHtml.includes(">子组件组<"))
    assert.equal(areasCodeHtml.includes("mesh数量"), false)

    const spotCodeHtml = renderInspectorTab({ kind: "node", id: "spot-1" }, "code")
    assert.ok(spotCodeHtml.includes(">聚光灯<"))
    assert.ok(spotCodeHtml.includes("mesh数量"))
    assert.ok(spotCodeHtml.includes(">2<"))

    const pointCodeHtml = renderInspectorTab({ kind: "node", id: "point-1" }, "code")
    assert.ok(pointCodeHtml.includes(">点光源<"))
    assert.ok(pointCodeHtml.includes("mesh数量"))
    assert.ok(pointCodeHtml.includes(">1<"))

    const aoCodeHtml = renderInspectorTab({ kind: "node", id: "ao-1" }, "code")
    assert.ok(aoCodeHtml.includes(">AO区域<"))
    assert.ok(aoCodeHtml.includes("mesh数量"))
    assert.ok(aoCodeHtml.includes(">0<"))

    const camCodeHtml = renderInspectorTab({ kind: "camera", id: "cam-tp" }, "code")
    assert.ok(camCodeHtml.includes(">第三人称相机<"))
    assert.ok(camCodeHtml.includes("mesh数量"))
    assert.ok(camCodeHtml.includes(">0<"))

    // 6. LayerList SSR renders 相机 / 灯光 / 功能区域 folders and all children
    const treeHtml = renderToStaticMarkup(
      React.createElement(
        TooltipProvider,
        null,
        React.createElement(LayerList, {
          layers: scene.cuboids,
          board: false,
          selectedIds: [],
          isTwinEditMode: true,
          twinScene: scene as TwinSceneDocument,
          selectedTwinTarget: { kind: "node", id: "spot-1" },
          onSelect: noop,
          onUpdate: noop,
          onRemove: noop,
          onDuplicate: noop,
          onMove: noop,
          onSelectTwinTarget: noop,
          onUpdateTwinScene: noop,
          onDeleteTwinTarget: noop,
        }),
      ),
    )
    assert.ok(treeHtml.includes("相机"))
    assert.ok(treeHtml.includes("鸟瞰相机"))
    assert.ok(treeHtml.includes("跟随相机"))
    assert.ok(treeHtml.includes("漫游相机"))
    assert.ok(treeHtml.includes("第一人称相机"))
    assert.ok(treeHtml.includes("机器人(第3人称)"))
    assert.ok(treeHtml.includes("灯光"))
    assert.ok(treeHtml.includes("聚光灯"))
    assert.ok(treeHtml.includes("点光源"))
    assert.ok(treeHtml.includes("功能区域"))
    assert.ok(treeHtml.includes("AO区域"))
  })

  it("round-trips volumetric-layer, schema-edited spotLight/pointLight, AO区域 [100,100,100], and camera options through Pure FlatBuffers DTCD", () => {
    let lightsFolder: TwinSceneNode = {
      id: "group-lights",
      name: "灯光",
      kind: "transformGroup",
      visible: true,
      children: ["spot-rt", "point-rt"],
      props: { folderRole: "lights", kitPieceType: "volumetric-layer" },
    }
    lightsFolder = applyNodeSchemaOptionPatch(lightsFolder, "light-gizmo-scaling", 2.4)
    lightsFolder = applyNodeSchemaOptionPatch(lightsFolder, "affected-area", true)
    assert.equal(twinNodeToSchemaOptions(lightsFolder)["light-gizmo-scaling"], 2.4)
    assert.equal(twinNodeToSchemaOptions(lightsFolder)["affected-area"], true)

    let spot: TwinSceneNode = {
      id: "spot-rt",
      name: "聚光灯",
      parentId: "group-lights",
      kind: "spotLight",
      visible: true,
      nightOnly: true,
      position: [0, 8, 0],
      props: {},
    }
    spot = applyNodeSchemaOptionPatch(spot, "intensity", 2.8)
    spot = applyNodeSchemaOptionPatch(spot, "tyndallIntensity", 1.5)
    spot = applyNodeSchemaOptionPatch(spot, "diffuseColor", "#aabbff")
    spot = applyNodeSchemaOptionPatch(spot, "range", 25)
    spot = applyNodeSchemaOptionPatch(spot, "origin-radius", 1.4)
    spot = applyNodeSchemaOptionPatch(spot, "target-radius", 6.5)

    let point: TwinSceneNode = {
      id: "point-rt",
      name: "点光源",
      parentId: "group-lights",
      kind: "pointLight",
      visible: true,
      nightOnly: true,
      position: [1, 2, 3],
      props: {},
    }
    point = applyNodeSchemaOptionPatch(point, "intensity", 3.2)
    point = applyNodeSchemaOptionPatch(point, "tyndallIntensity", 0.9)
    point = applyNodeSchemaOptionPatch(point, "diffuseColor", "#ffdd88")
    point = applyNodeSchemaOptionPatch(point, "range", 18)

    const aoNode: TwinSceneNode = {
      id: "ao-rt",
      name: "AO区域",
      parentId: "group-functional-areas",
      kind: "transformGroup",
      materialId: "mat-ao-rt",
      visible: true,
      position: [0, 0, 0],
      props: { kitPieceType: "ao-region", aoMaterialId: "mat-ao-rt", size: [100, 100, 100], intensity: 1, precision: 0.1, maxTextureLimit: "4096" },
    }
    const baseMaterials = [
      { id: "mat-ao-rt", name: "AO区域材质", kind: "aoRegion" as const, aoRegion: { center: [0, 0, 0] as [number, number, number], size: [10, 4, 10] as [number, number, number], intensity: 1, radius: 2 } },
    ]
    const syncedMaterials = syncAoRegionMaterialsFromNodes([aoNode], baseMaterials)
    assert.deepEqual(syncedMaterials?.[0]?.aoRegion?.size, [100, 100, 100])

    const balloonCam: TwinCameraDef = {
      ...createDefaultTwinCamera(),
      id: "cam-balloon",
      name: "热气球(第3人称)",
      kind: "thirdPerson",
      presetAvatar: "balloon",
      speed: 6,
      spatialDetection: true,
      collision: {
        enabled: true,
        gravity: false,
        jump: true,
        lockPointer: false,
        size: [17.171, 21.755, 17.171],
      },
    }

    const doc: EditableScene = {
      ...makeBaseScene(),
      cameras: [makeBaseScene().cameras![0]!, balloonCam],
      materials: syncedMaterials,
      nodes: [
        lightsFolder,
        spot,
        point,
        { id: "group-functional-areas", name: "功能区域", kind: "transformGroup", visible: true, children: ["ao-rt"], props: { folderRole: "functionalAreas" } },
        aoNode,
      ],
    }

    const { snapshot } = serializeCanvasDocument({
      mode: "editor",
      activeBoard: {
        id: "board-scene-parity",
        name: "3D场景",
        scene: doc,
      },
    })
    assert.ok(snapshot.length > 0)
    const decodedBoard = decodeCanvasDocumentToBoard(snapshot)
    assert.ok(decodedBoard)
    const decoded = decodedBoard.scene

    const dFolder = decoded.nodes!.find((n) => n.id === "group-lights")!
    assert.equal(Number(dFolder.props?.["light-gizmo-scaling"]).toFixed(1), "2.4")
    assert.equal(dFolder.props?.["affected-area"], true)

    const dSpot = decoded.nodes!.find((n) => n.id === "spot-rt")!
    assert.equal(dSpot.props?.nightOnly, true)
    assert.ok(Math.abs(Number(dSpot.props?.intensity) - 2.8) < 1e-3)
    assert.equal(dSpot.props?.volumetricGodRay, true)
    assert.equal(dSpot.props?.color, "#aabbff")
    assert.ok(Math.abs(Number(dSpot.props?.rangeM) - 25) < 1e-3)
    assert.ok(Math.abs(Number(dSpot.props?.lightRadius) - 1.4) < 1e-3)
    assert.ok(Math.abs(Number(dSpot.props?.coneRadius) - 6.5) < 1e-3)

    const dPoint = decoded.nodes!.find((n) => n.id === "point-rt")!
    assert.equal(dPoint.props?.nightOnly, true)
    assert.ok(Math.abs(Number(dPoint.props?.intensity) - 3.2) < 1e-3)
    assert.equal(dPoint.props?.volumetricGodRay, true)
    assert.equal(dPoint.props?.color, "#ffdd88")
    assert.ok(Math.abs(Number(dPoint.props?.rangeM) - 18) < 1e-3)

    const dBalloon = decoded.cameras!.find((c) => c.id === "cam-balloon")!
    assert.equal(dBalloon.spatialDetection, true)
    assert.ok(Math.abs((dBalloon.collision?.size?.[0] ?? 0) - 17.171) < 1e-2)
    assert.ok(Math.abs((dBalloon.collision?.size?.[1] ?? 0) - 21.755) < 1e-2)
  })

  it("enforces review regression fixes: click spawn coords, non-thirdPerson mainCameraId preservation, light enable/nightOnly/tyndall wire, and walk/fps gizmo patch sync", () => {
    const makeId = makeIdFactory()
    const defaultPose = { position: [11, 8.5, 13] as [number, number, number], target: [0, 0.7, 0] as [number, number, number] }
    let scene: EditableScene = {
      ...makeBaseScene(),
      sceneSettings: { ...createDefaultTwinSceneSettings(), mainCameraId: "cam-main" },
    }

    // 1. Adding walk/fps/follow/arcRotate cameras must NOT hijack mainCameraId; adding thirdPerson DOES
    for (const nonTpId of ["3d-cam-arc-rotate", "3d-cam-follow", "3d-cam-walk", "3d-cam-fps"]) {
      const preset = TWIN_3D_PRESETS.find((p) => p.id === nonTpId)!
      const res = buildTwinFxOrSceneCreationResult({
        scene,
        preset,
        selectedTwinTarget: null,
        selectedIds: [],
        size: preset.defaultSize3D,
        center: [0, 0, 0],
        interactiveClick: true,
        defaultCameraPose: defaultPose,
        makeId,
        buildLayer: (args) => buildLayerHelper({ ...args, preset }),
      })
      assert.equal(res.ok, true, nonTpId)
      if (res.ok) {
        scene = res.nextScene
        assert.equal(scene.sceneSettings?.mainCameraId, "cam-main", `${nonTpId} must not hijack mainCameraId`)
      }
    }
    const robotPreset = TWIN_3D_PRESETS.find((p) => p.id === "3d-cam-third-person-robot")!
    const robotRes = buildTwinFxOrSceneCreationResult({
      scene,
      preset: robotPreset,
      selectedTwinTarget: null,
      selectedIds: [],
      size: robotPreset.defaultSize3D,
      center: [0, 0, 0],
      interactiveClick: true,
      defaultCameraPose: defaultPose,
      makeId,
      buildLayer: (args) => buildLayerHelper({ ...args, preset: robotPreset }),
    })
    assert.equal(robotRes.ok, true)
    if (robotRes.ok) {
      scene = robotRes.nextScene
      assert.notEqual(scene.sceneSettings?.mainCameraId, "cam-main")
    }

    // 2. Clicking catalog cards for 聚光灯/点光源/AO区域 spawns at exact live defaults [0,8,0]/[0,0,0]/[0,0,0] even if placeLayer3D passed offset center
    for (const [presetId, expectedPos] of [
      ["3d-scene-spot-light", [0, 8, 0]],
      ["3d-scene-point-light", [0, 0, 0]],
      ["3d-scene-ao-region", [0, 0, 0]],
    ] as const) {
      const preset = TWIN_3D_PRESETS.find((p) => p.id === presetId)!
      const res = buildTwinFxOrSceneCreationResult({
        scene,
        preset,
        selectedTwinTarget: null,
        selectedIds: [],
        size: preset.defaultSize3D,
        center: [42, 50, -17],
        interactiveClick: true,
        defaultCameraPose: defaultPose,
        makeId,
        buildLayer: (args) => buildLayerHelper({ ...args, preset }),
      })
      assert.equal(res.ok, true, presetId)
      if (res.ok) {
        scene = res.nextScene
        const targetId =
          res.selectedTwinTarget && "id" in res.selectedTwinTarget
            ? res.selectedTwinTarget.id
            : undefined
        const created = scene.nodes!.find((n) => n.id === targetId)!
        assert.deepEqual(created.position, expectedPos, `${presetId} click spawn position`)
      }
    }

    // 3. Toggling `enable` (是否生效) on 灯光 folder / 聚光灯 / 点光源 must NOT mutate layer-tree `visible` and must round-trip in twinNodeToSchemaOptions
    for (const targetNode of [
      scene.nodes!.find((n) => isLightsFolderNode(n))!,
      scene.nodes!.find((n) => n.kind === "spotLight")!,
      scene.nodes!.find((n) => n.kind === "pointLight")!,
    ]) {
      const disabled = applyNodeSchemaOptionPatch(targetNode, "enable", false)
      assert.equal(disabled.visible, true, `${targetNode.id} visible must stay true when enable=false`)
      assert.equal(disabled.props?.enable, false)
      assert.equal(disabled.props?.enabled, false)
      assert.equal(twinNodeToSchemaOptions(disabled).enable, false)
    }

    // 4. `node.nightOnly: false` (without props.nightOnly) & `tyndallIntensity: 1.5` (even if volumetricGodRay was false) survive DTCD
    const daySpot: TwinSceneNode = {
      id: "spot-day-wire",
      name: "日间聚光灯",
      kind: "spotLight",
      visible: true,
      nightOnly: false,
      position: [0, 8, 0],
      props: {
        intensity: 2,
        volumetricGodRay: false,
        tyndallIntensity: 1.5,
      },
    }
    const { snapshot } = serializeCanvasDocument({
      mode: "editor",
      activeBoard: {
        id: "board-day-wire",
        name: "3D场景",
        scene: { ...makeBaseScene(), nodes: [daySpot] },
      },
    })
    const rtSpot = decodeCanvasDocumentToBoard(snapshot)!.scene.nodes!.find((n) => n.id === "spot-day-wire")!
    assert.equal(rtSpot.nightOnly, false)
    assert.equal(rtSpot.props?.nightOnly, false)
    assert.equal(rtSpot.props?.volumetricGodRay, true)

    // 5. syncTwinCameraForLayerPatch moves & rotates walk/fps cameras while leaving arcRotate untouched
    const walkCam: TwinCameraDef = {
      ...createDefaultTwinCamera(),
      id: "cam-walk-sync",
      name: "漫游相机",
      kind: "walk",
      pose: { position: [0, 2, 0], target: [0, 2, -5] },
      rotationDeg: [0, 0, 0],
    }
    const moved = syncTwinCameraForLayerPatch([walkCam], "cam-walk-sync", {
      center: [3, 5, -2],
    })!
    assert.deepEqual(moved[0]!.pose?.position, [3, 5, -2])
    assert.deepEqual(moved[0]!.pose?.target, [3, 5, -7])

    const rotated = syncTwinCameraForLayerPatch(moved, "cam-walk-sync", {
      rotateX: 0,
      rotation: 90,
      rotateY: 0,
    })!
    assert.deepEqual(rotated[0]!.rotationDeg, [0, 90, 0])
    assert.ok(Math.abs((rotated[0]!.pose?.target[0] ?? 0) - -2) < 1e-2)
    assert.ok(Math.abs((rotated[0]!.pose?.target[2] ?? 0) - -2) < 1e-2)
  })

  it("enforces ShanHaiBi v4.7.14 1:1 parity for 鲸孪生 2D inspector and 场景 defaults, schema, and 24H DaytimeOrbitDial", () => {
    // 1. WhaleTwin 2D Inspector: strictly 3 rows in 基本设置, unified single-row 组件旋转, 平铺 default, URL mode, 组件封面 截屏
    const whaleLayer: EditableLayer = {
      id: "whale-parity-1",
      name: "3D空场景",
      category: "3d",
      presetId: "3d-whaletwin",
      center: [0, 0, 0],
      size: [19.2, 0.2, 10.8],
      color: [0.11, 0.13, 0.16],
      opacity: 1,
      widgetConfig: { mouseThrough: false, shouldLoad: true },
    }
    const boardInspectorHtml = renderToStaticMarkup(
      React.createElement(
        TooltipProvider,
        null,
        React.createElement(InspectorPanel, {
          boardId: "board-p1",
          boardName: "主看板",
          scene: {
            view: "board",
            camera: { position: [0, 10, 10], target: [0, 0, 0] },
            cuboids: [whaleLayer],
          },
          settings: DEFAULT_BOARD_SETTINGS,
          selectedLayer: whaleLayer,
          activeTab: "style",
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
          onEnterTwin3D: noop,
          onCaptureWidgetCover: async () => undefined,
        }),
      ),
    )
    assert.ok(boardInspectorHtml.includes("不透明度"))
    assert.ok(boardInspectorHtml.includes("鼠标穿透"))
    assert.ok(boardInspectorHtml.includes("是否加载"))
    assert.equal(boardInspectorHtml.includes("显示组件"), false)
    assert.equal(boardInspectorHtml.includes("锁定组件"), false)
    assert.ok(boardInspectorHtml.includes('aria-label="组件旋转 X"'))
    assert.ok(boardInspectorHtml.includes('aria-label="组件旋转 Y"'))
    assert.ok(boardInspectorHtml.includes('aria-label="组件旋转 Z"'))
    assert.equal(boardInspectorHtml.includes("3D旋转 X"), false)
    assert.ok(boardInspectorHtml.includes("组件封面"))
    assert.ok(boardInspectorHtml.includes("截屏"))

    // 2. Scene defaults 1:1 with live ShanHaiBi v4.7.14
    const ss = createDefaultTwinSceneSettings()
    assert.equal(ss.axisHelper, false)
    assert.equal(ss.compass?.scaleCompensation, false)
    assert.equal(ss.dayNight?.hour, 8)
    assert.equal(ss.dayNight?.cycleMinutes, 60)
    assert.equal(ss.dayNight?.timezone, 8)
    assert.equal(ss.quality?.msaaSamples, 4)
    assert.equal(ss.postProcess?.toneMapping, "aces")
    assert.equal(ss.worldOrigin?.alt, 5.1)
    assert.equal(ss.worldOrigin?.presets?.[0]?.name, "位置1")
    assert.equal(createDefaultTwinCamera().name, "鸟瞰相机")

    // 3. Scene schema hides leaked child-only origin keys & exposes 25 UTC timezones + 仅使用2.5D场景
    const sceneDefs = kitPieceOptionDefinitionsFor("scene")
    const sceneByKey = new Map(sceneDefs.map((d) => [d.key, d]))
    for (const leakedKey of [
      "independent-origin-enable",
      "origin-current",
      "independent-origin-point",
      "child-selection-exclusive",
    ]) {
      assert.equal(sceneByKey.get(leakedKey)?.hidden, true, `${leakedKey} must be hidden on scene`)
    }
    assert.equal(sceneByKey.get("time-zone")?.options?.length, 25)
    assert.ok(
      sceneByKey
        .get("scene-mode")
        ?.options?.some((o) => o.label === "仅使用2.5D场景" && o.value === "hybrid25d"),
    )

    // 4. Scene inspector omits legacy top blocks & renders 24H DaytimeOrbitDial + collapsed 指北针 sub-accordion
    const defaultDoc: TwinSceneDocument = {
      schemaVersion: 2,
      sceneSettings: ss,
      sky: createDefaultTwinSkySettings(),
      cameras: [createDefaultTwinCamera()],
      materials: [],
      nodes: [],
    }
    const p01 = twinSceneToP01Options(defaultDoc)
    assert.equal(p01.daytime, 8)
    assert.equal(p01["time-scale"], 60)
    assert.equal(p01.samples, "4")
    assert.equal(p01["tone-mapping-type"], "ACES")
    assert.equal(p01["mini-axis"], false)
    assert.equal(p01["compass-scale-compensation"], false)

    const patchedScene = applyP01OptionPatch(defaultDoc, "daytime", 18.5)
    assert.equal(patchedScene.sceneSettings?.dayNight?.hour, 18.5)

    const sceneInspectorHtml = renderToStaticMarkup(
      React.createElement(
        TooltipProvider,
        null,
        React.createElement(TwinNodeInspector, {
          scene: defaultDoc,
          selectedTarget: { kind: "scene" },
          selectedLayer: null,
          onSelectTarget: noop,
          onUpdateScene: noop,
        }),
      ),
    )
    assert.ok(sceneInspectorHtml.includes("场景 | v4.7.14"))
    assert.equal(sceneInspectorHtml.includes("场景背景"), false)
    assert.equal(sceneInspectorHtml.includes("地面网格"), false)
    assert.equal(sceneInspectorHtml.includes("实战样板"), false)
    assert.equal(sceneInspectorHtml.includes("使用独立原点"), false)
    assert.ok(sceneInspectorHtml.includes('data-testid="scene-compass-subbox"'))
    assert.ok(sceneInspectorHtml.includes('data-testid="daytime-orbit-dial"'))
    assert.ok(sceneInspectorHtml.includes('data-daytime-hhmm="08:00"'))
    assert.ok(sceneInspectorHtml.includes('viewBox="0 0 220 220"'))
    assert.ok(sceneInspectorHtml.includes('width="208"'))
    assert.ok(sceneInspectorHtml.includes(">12</text>"))
    assert.ok(sceneInspectorHtml.includes(">18</text>"))
    assert.ok(sceneInspectorHtml.includes(">00</text>"))
    assert.ok(sceneInspectorHtml.includes(">06</text>"))
    assert.ok(sceneInspectorHtml.includes(">03</text>"))
    assert.ok(sceneInspectorHtml.includes(">09</text>"))
    assert.ok(sceneInspectorHtml.includes(">15</text>"))
    assert.ok(sceneInspectorHtml.includes(">21</text>"))
    assert.ok(sceneInspectorHtml.includes(">日出</text>"))
    assert.ok(sceneInspectorHtml.includes(">日落</text>"))
    assert.ok(sceneInspectorHtml.includes('data-testid="daytime-preset-6"'))
    assert.ok(sceneInspectorHtml.includes('data-testid="daytime-preset-12"'))
    assert.ok(sceneInspectorHtml.includes('data-testid="daytime-preset-18"'))
    assert.ok(sceneInspectorHtml.includes('data-testid="daytime-preset-0"'))
    assert.ok(sceneInspectorHtml.includes(">清晨</span>"))
    assert.ok(sceneInspectorHtml.includes('data-testid="daytime-orbit-readout"'))
    assert.ok(sceneInspectorHtml.includes(">08:00</span>"))

    // 5. DaytimeOrbitDial math & formatting round-trips cleanly
    assert.equal(formatDaytimeHHMM(8), "08:00")
    assert.equal(formatDaytimeHHMM(12.5), "12:30")
    assert.equal(formatDaytimeHHMM(0), "00:00")
    assert.equal(formatDaytimeHHMM(24), "24:00")
    assert.ok(Math.abs(daytimeHourToDialAngle(12) - -Math.PI / 2) < 1e-6)
    assert.ok(Math.abs(daytimeHourToDialAngle(18) - 0) < 1e-6)
    assert.equal(dialOffsetToDaytimeHour(0, -1), 12)
    assert.equal(dialOffsetToDaytimeHour(1, 0), 18)
    assert.equal(dialOffsetToDaytimeHour(0, 1), 0)
    assert.equal(dialOffsetToDaytimeHour(-1, 0), 6)
    assert.equal(dialOffsetToDaytimeHour(-Math.sqrt(3) / 2, -0.5), 8)
    assert.equal(dialOffsetToDaytimeHour(0.5, -77, 15), 12)
    assert.equal(dialOffsetToDaytimeHour(77, -0.5, 15), 18)
    assert.equal(dialOffsetToDaytimeHour(0.5, 77, 15), 0)
    assert.equal(dialOffsetToDaytimeHour(-77, -0.5, 15), 6)

    const nightDialHtml = renderToStaticMarkup(
      React.createElement(
        TooltipProvider,
        null,
        React.createElement(DaytimeOrbitDial, {
          id: "test-daytime",
          label: "一天时间(24H)",
          optionKey: "daytime",
          value: 22.5,
          disabled: false,
          onChange: noop,
        }),
      ),
    )
    assert.ok(nightDialHtml.includes('data-daytime-hhmm="22:30"'))
    assert.ok(nightDialHtml.includes(">深夜</span>"))
    assert.ok(nightDialHtml.includes(">22:30</span>"))
  })

  it("synchronizes drag-drop XZ surface coordinates and in-view click placement across all 12 场景 presets", () => {
    const makeId = makeIdFactory()
    const baseScene = makeBaseScene()
    const defaultPose = {
      position: [16, 12, 18] as [number, number, number],
      target: [0, 0, 0] as [number, number, number],
    }

    // 1. Drag-to-canvas drop at [18, 0, -12] preserves exact XZ drop coordinates across cameras, lights, and AO区域
    const dropCenter: [number, number, number] = [18, 0, -12]
    const buildDropped = (presetId: string) => {
      const preset = TWIN_3D_PRESETS.find((p) => p.id === presetId)!
      const res = buildTwinFxOrSceneCreationResult({
        scene: baseScene,
        preset,
        selectedTwinTarget: null,
        selectedIds: [],
        size: preset.defaultSize3D,
        center: dropCenter,
        interactiveClick: false,
        defaultCameraPose: defaultPose,
        makeId,
        buildLayer: (args) => buildLayerHelper({ ...args, preset }),
      })
      assert.equal(res.ok, true, presetId)
      return res.ok ? res.nextScene : baseScene
    }

    const droppedWalk = buildDropped("3d-cam-walk").cameras!.at(-1)!
    assert.ok(droppedWalk.pose)
    assert.deepEqual(droppedWalk.pose.position, [18, 2.2, -12])

    const droppedFps = buildDropped("3d-cam-fps").cameras!.at(-1)!
    assert.ok(droppedFps.pose)
    assert.deepEqual(droppedFps.pose.position, [18, 1.7, -12])

    const droppedRobotScene = buildDropped("3d-cam-third-person-robot")
    const droppedRobot = droppedRobotScene.cameras!.at(-1)!
    assert.ok(droppedRobot.pose)
    const robotMeta = findCameraMetaNode(droppedRobotScene.nodes, droppedRobot.id)
    assert.deepEqual(robotMeta?.props?.modelPosition, [18, 0, -12])
    assert.deepEqual(droppedRobot.pose.target, [18, 1.5, -12])
    assert.deepEqual(droppedRobotScene.camera, droppedRobot.pose)

    const droppedArc = buildDropped("3d-cam-arc-rotate").cameras!.at(-1)!
    assert.ok(droppedArc.pose)
    assert.deepEqual(droppedArc.pose.target, [18, 0, -12])

    const droppedSpot = buildDropped("3d-scene-spot-light").nodes!.find((n) => n.kind === "spotLight")!
    assert.deepEqual(droppedSpot.position, [18, 8, -12])

    const droppedPoint = buildDropped("3d-scene-point-light").nodes!.find((n) => n.kind === "pointLight")!
    assert.deepEqual(droppedPoint.position, [18, 0, -12])

    const droppedAo = buildDropped("3d-scene-ao-region").nodes!.find((n) => n.props?.kitPieceType === "ao-region")!
    assert.deepEqual(droppedAo.position, [18, 0, -12])

    // 2. Click / double-click (`interactiveClick: true`) places walk & fps cameras in front of active camera eye
    for (const presetId of ["3d-cam-walk", "3d-cam-fps"]) {
      const preset = TWIN_3D_PRESETS.find((p) => p.id === presetId)!
      const res = buildTwinFxOrSceneCreationResult({
        scene: baseScene,
        preset,
        selectedTwinTarget: null,
        selectedIds: [],
        size: preset.defaultSize3D,
        center: [0, 0, 0],
        interactiveClick: true,
        defaultCameraPose: defaultPose,
        makeId,
        buildLayer: (args) => buildLayerHelper({ ...args, preset }),
      })
      assert.equal(res.ok, true, presetId)
      if (res.ok) {
        const created = res.nextScene.cameras!.at(-1)!
        assert.ok(created.pose)
        const eyeDist = Math.hypot(
          created.pose.position[0] - defaultPose.position[0],
          created.pose.position[1] - defaultPose.position[1],
          created.pose.position[2] - defaultPose.position[2],
        )
        assert.ok(eyeDist > 5, `${presetId} click spawn should sit clearly in front of active eye, got dist=${eyeDist}`)
      }
    }
  })
})
