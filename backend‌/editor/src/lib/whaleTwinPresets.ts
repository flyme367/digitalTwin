/**
 * Official ShanHaiBi v4.7.14 `3D > 鲸孪生` preset thumbnails, tutorial metadata,
 * and 1:1 `TwinSceneDocument` builders for Fig 1 Whale Twin presets:
 *   1. `3d-whaletwin` (`3D空场景`)
 *   2. `3d-whaletwin-gis` (`3D GIS底座`)
 *   3. `3d-whaletwin-realistic-map` (`写实风3D地图` — 安徽省 340000)
 *   4. `3d-whaletwin-tech-map` (`科技风3D地图` — 浙江省_科技风 330000)
 *   5. `3d-whaletwin-building-a` (`建筑底座场景A（性能优先）`)
 *   6. `3d-whaletwin-building-b` (`建筑底座场景B(视觉优先)`)
 */

import type { EditableLayer, EditableScene, Twin3DPreset } from "@/lib/editorTypes"
import type { Scene, Vector } from "@/lib/projects"
import { findSyncedMap3DEntry } from "@/lib/twin3dMapCatalogData"
import { buildTwinMap3dCreationResult } from "@/lib/twinMap3dAuthoring"
import {
  createDefaultTwinCamera,
  createDefaultTwinSceneSettings,
  createDefaultTwinSkySettings,
  type TwinMaterialDef,
  type TwinSceneNode,
  type TwinVector3,
} from "@/lib/twinSceneTypes"

export const WHALETWIN_OFFICIAL_TUTORIAL_URL =
  "https://www.shanhaibi.com/docs/v1/afbm67c7pxiv5o4q/"

/**
 * Official 15 `3D > 鲸孪生` WebP thumbnails synced from ShanHaiBi `widget-template` CDN.
 */
export const WHALETWIN_OFFICIAL_THUMBNAILS: Readonly<Record<string, string>> = {
  "3d-whaletwin": "/kits/whaletwin/thumbs/3d-whaletwin.webp",
  "3d-whaletwin-gis": "/kits/whaletwin/thumbs/3d-whaletwin-gis.webp",
  "3d-whaletwin-realistic-map": "/kits/whaletwin/thumbs/3d-whaletwin-realistic-map.webp",
  "3d-whaletwin-tech-map": "/kits/whaletwin/thumbs/3d-whaletwin-tech-map.webp",
  "3d-whaletwin-building-a": "/kits/whaletwin/thumbs/3d-whaletwin-building-a.webp",
  "3d-whaletwin-building-b": "/kits/whaletwin/thumbs/3d-whaletwin-building-b.webp",
  "3d-whaletwin-product": "/kits/whaletwin/thumbs/3d-whaletwin-product.webp",
  "3d-whaletwin-pipeline": "/kits/whaletwin/thumbs/3d-whaletwin-pipeline.webp",
  "3d-whaletwin-city": "/kits/whaletwin/thumbs/3d-whaletwin-city.webp",
  "3d-whaletwin-product-demo": "/kits/whaletwin/thumbs/3d-whaletwin-product-demo.webp",
  "3d-whaletwin-cesium": "/kits/whaletwin/thumbs/3d-whaletwin-cesium.webp",
  "3d-whaletwin-oblique": "/kits/whaletwin/thumbs/3d-whaletwin-oblique.webp",
  "3d-whaletwin-reservoir": "/kits/whaletwin/thumbs/3d-whaletwin-reservoir.webp",
  "3d-whaletwin-undersea": "/kits/whaletwin/thumbs/3d-whaletwin-undersea.webp",
  "3d-whaletwin-pointcloud": "/kits/whaletwin/thumbs/3d-whaletwin-pointcloud.webp",
}

/**
 * Official `地图 > 三维地图` cross-listed Whale Twin preset IDs (`13 + 3 = 16` under `地图`).
 */
export const WHALETWIN_MAP_CROSS_LIST_ORDER: readonly string[] = [
  "3d-whaletwin-gis",
  "3d-whaletwin-tech-map",
  "3d-whaletwin-realistic-map",
]

export const WHALETWIN_MAP_CROSS_LIST_SET: ReadonlySet<string> = new Set(
  WHALETWIN_MAP_CROSS_LIST_ORDER,
)

function makeRoleFolder(
  id: string,
  name: string,
  folderRole: string,
  children: string[],
): TwinSceneNode {
  return {
    id,
    name,
    kind: "transformGroup",
    visible: true,
    selectable: true,
    position: [0, 0, 0],
    rotationDeg: [0, 0, 0],
    scale: [1, 1, 1],
    children,
    props: { folderRole, isBuiltinGroup: true },
  }
}

function makeGltfInstancePair(params: {
  id: string
  name: string
  parentId: string
  modelUrl: string
  position: TwinVector3
  rotationDeg?: TwinVector3
  scale?: TwinVector3
  approxSize?: TwinVector3
  color?: TwinVector3
  selectable?: boolean
}): { node: TwinSceneNode; cuboid: EditableLayer } {
  const rot = params.rotationDeg ?? [0, 0, 0]
  const sc = params.scale ?? [1, 1, 1]
  const sz = params.approxSize ?? [16, 14, 16]
  const col = params.color ?? [0.76, 0.78, 0.82]
  const nodeId = `node-${params.id}`
  const props: Record<string, unknown> = {
    modelUrl: params.modelUrl,
    gltfUrl: params.modelUrl,
    model: params.modelUrl,
    isLibraryModel: true,
    sourceLayerId: params.id,
    "origin-current": 0,
  }
  return {
    node: {
      id: nodeId,
      name: params.name,
      parentId: params.parentId,
      kind: "gltfModel",
      visible: true,
      selectable: params.selectable ?? true,
      highlightOnPick: params.selectable ?? true,
      castShadows: true,
      receiveShadows: true,
      opacity: 1,
      position: [...params.position],
      rotationDeg: [...rot],
      scale: [...sc],
      props,
    },
    cuboid: {
      id: params.id,
      name: params.name,
      category: "3d",
      presetId: "3d-building",
      center: [...params.position],
      size: [...sz],
      color: [...col],
      rotation: rot[1],
      rotateX: rot[0],
      rotateY: rot[2],
      nodeKind: "gltfModel",
      nodeExt: props,
    },
  }
}

/**
 * 1:1 `3D GIS底座` (`wt_1_main.json`):
 * - `daytime: 15.37`, `worldOrigin: [120, 30.28, 5.1]` (Hangzhou), `toneMapping: "aces"`, `showGrid: false`
 * - Dynamic afternoon sky with volumetric cloud layer (`coverage: 0.51`, `sunAzimuth: 28°`)
 * - Low-altitude aerial `鸟瞰相机` looking across Hangzhou satellite GIS imagery & DEM terrain
 * - `GIS层`: `ArcGIS影像` + `Cesium全球地形`
 */
function buildWhaleTwinGisBaseScene(): Scene {
  const bg = "#89a8cf"
  const pose = {
    position: [0, 95, 340] as Vector,
    target: [0, 0, -260] as Vector,
  }
  const ss = createDefaultTwinSceneSettings(bg)
  ss.axisHelper = false
  ss.grid = { enabled: false, size: 100, step: 5 }
  ss.dayNight = { mode: "manual", hour: 15.37, cycleMinutes: 60, timezone: 8 }
  ss.worldOrigin = {
    adaptive: false,
    lon: 120.0,
    lat: 30.28,
    alt: 5.1,
    presets: [{ name: "位置1", lon: 120.0, lat: 30.28, alt: 5.1 }],
  }
  ss.quality = {
    aa: "msaa",
    msaaSamples: 4,
    resolutionMode: "component",
    resolutionScale: 1.0,
  }
  ss.postProcess = {
    toneMapping: "aces",
    contrast: 1.04,
    saturation: 4,
    hue: 0,
    brightness: 0,
    exposure: { mode: "manual", value: 1.05 },
    bloom: { enabled: false, weight: 0.2 },
  }

  const sky = createDefaultTwinSkySettings(bg)
  sky.type = "dynamic"
  sky.sun = {
    intensity: 2.6,
    color: "#fff8ec",
    affectSky: true,
    atmosphereTint: true,
    azimuthDeg: 28,
    shadowsEnabled: true,
    shadowType: "standard",
    cascades: 3,
    shadowResolution: 2048,
    shadowStrength: 0.85,
  }
  sky.ambient = {
    intensity: 0.35,
    topColor: "#dce9f8",
    bottomColor: "#5c6756",
  }
  sky.clouds = {
    enabled: true,
    quality: "medium",
    altitudeM: 1600,
    thicknessM: 3600,
    density: 0.38,
    coverage: 0.51,
    repeat: 3,
    erosionStrength: 1,
    erosionRepeat: 75,
  }
  sky.fog = {
    enabled: true,
    color: "#c7d7ea",
    density: 0.00045,
    heightFalloff: 12,
    heightOffset: 0,
    maxOpacity: 0.82,
  }

  const cam = createDefaultTwinCamera(pose)
  cam.name = "鸟瞰相机"
  cam.fov = 45
  cam.near = 1
  cam.far = 20_000
  cam.zDistance = [1, 20_000]
  cam.limits = {
    minRadius: 10,
    maxRadius: 10_000_000,
    minBetaDeg: 2,
    maxBetaDeg: 86,
  }

  const imageryId = "gis-imagery-arcgis"
  const terrainId = "gis-terrain-cesium"

  const nodes: TwinSceneNode[] = [
    makeRoleFolder("group-models", "模型层", "models", []),
    makeRoleFolder("group-shapes", "形状", "shapes", []),
    makeRoleFolder("group-gis", "GIS层", "gis", [imageryId, terrainId]),
    {
      id: imageryId,
      name: "ArcGIS影像",
      parentId: "group-gis",
      kind: "gisImagery",
      visible: true,
      selectable: true,
      position: [0, 0, 0],
      rotationDeg: [0, 0, 0],
      scale: [12, 1, 12],
      opacity: 1,
      props: {
        provider: "arcgis",
        projection: "webMercator",
        imageAddress: "/kits/whaletwin/assets/gis-base-arcgis-120-30.webp",
        url: "/kits/whaletwin/assets/gis-base-arcgis-120-30.webp",
        urlTemplate: "/kits/whaletwin/assets/gis-base-arcgis-120-30.webp",
        imageSize: [3200, 3200],
        imagePosition: [0, 0, -320],
        uvRepeat: 1,
        maxLod: 18,
        opacity: 1,
        brightness: 1.04,
        contrast: 1.06,
        saturation: 1.05,
        sourceLayerId: "gis-imagery-layer",
      },
    },
    {
      id: terrainId,
      name: "Cesium全球地形",
      parentId: "group-gis",
      kind: "gisTerrain",
      visible: true,
      selectable: true,
      position: [0, -2.5, -320],
      rotationDeg: [0, 0, 0],
      scale: [1, 1, 1],
      props: {
        provider: "cesiumTerrain",
        width: 3200,
        depth: 3200,
        subdivisions: 64,
        exaggeration: 0.35,
        heightScale: 4.0,
      },
    },
    makeRoleFolder("group-plotting", "标绘层", "plotting", []),
  ]

  const gisDefaultMat: TwinMaterialDef = {
    id: "mat-gis-default",
    name: "默认地形材质",
    kind: "pbr",
    pbr: {
      ior: 1.5,
      albedoColor: "#4a6b53",
      roughness: 0.9,
      metallic: 0.0,
      alpha: 1.0,
    },
  }

  return {
    view: "scene",
    background: bg,
    camera: pose,
    cuboids: [
      {
        id: "gis-imagery-layer",
        name: "ArcGIS影像",
        category: "3d",
        presetId: "3d-ground",
        center: [0, 0, -320],
        size: [3200, 0.2, 3200],
        color: [0.28, 0.44, 0.34],
      },
    ],
    schemaVersion: 2,
    sceneSettings: ss,
    sky,
    cameras: [cam],
    materials: [gisDefaultMat],
    nodes,
    interactions: [],
    dataBindings: [],
    extensions: [],
  }
}

/**
 * 1:1 `写实风3D地图` (`ywyc1i0vymgpsmuofyjuzwtggpvay9r0.zip` — 安徽省 `340000` 16地市写实地形图 + 暗色中国卫星地形圆盘底图 + 动态透明刻度圆环):
 * - World origin `[117.261, 32.0632, 0]` (Hefei / Anhui), `daytime: 14.09`, `axisHelper: false`, static sky `#374438` (`rgb(15, 21, 21)` post-ACES horizon)
 * - Post-processing: `ACES`, `contrast: 1.0`, `saturation: -12`, `brightness: 0`, `exposure: 0.44`
 * - `形状`:
 *   1. `平面` (`46.0 × 46.0`, `alphaIndex: 1`) — `写实风通用地面.p_1699530097235.di` (`map-realistic-ground.webp`) with radial alpha vignette fade into curved horizon
 *   2. `平面` (`12.3 × 12.3`, `alphaIndex: 2`, `opacity: 0.48`) — `1(1).w.dv` (`map-realistic-hud.webm`) looping HUD compass ring (`#fff6da`, `albedoStrength: 3.5`, `emissive: #fff790 @ 0.12`)
 * - `模型层`: `安徽省` (`3d-map-01`, `adcode: 340000`) with 4K satellite orthophoto, 2K DEM normal map, and 16-bit DEM heightmap
 */
function buildWhaleTwinRealisticMapScene(): Scene {
  const bg = "#374438"
  const pose = {
    position: [6.82, 11.08, -12.54] as Vector,
    target: [0.01, 0.25, -0.75] as Vector,
  }
  const ss = createDefaultTwinSceneSettings(bg)
  ss.axisHelper = false
  ss.grid = { enabled: false, size: 40, step: 2 }
  ss.dayNight = { mode: "manual", hour: 14.09, cycleMinutes: 60, timezone: 8 }
  ss.worldOrigin = {
    adaptive: false,
    lon: 117.261,
    lat: 32.0632,
    alt: 0,
    activePresetIndex: 0,
    presets: [{ name: "位置1", lon: 117.261, lat: 32.0632, alt: 0 }],
  }
  ss.quality = {
    aa: "msaa",
    msaaSamples: 4,
    resolutionMode: "component",
    resolutionScale: 1.0,
    warmupFile: "resources/warmup-l3ecgku4vpq4.bin",
  }
  ss.postProcess = {
    toneMapping: "aces",
    contrast: 1.0,
    saturation: -12,
    hue: 0,
    brightness: 0,
    exposure: { mode: "manual", value: 0.44 },
    bloom: { enabled: false, weight: 1.0 },
  }

  const sky = createDefaultTwinSkySettings(bg)
  sky.type = "static"
  sky.skyColor = bg
  sky.sun = {
    intensity: 1.66,
    color: "#f3fffd",
    affectSky: true,
    atmosphereTint: false,
    azimuthDeg: 37,
    shadowsEnabled: true,
    shadowType: "cascaded",
    cascades: 3,
    shadowResolution: 2048,
    shadowStrength: 0.76,
  }
  sky.ambient = {
    intensity: 0.16,
    topColor: "#f7fffc",
    bottomColor: "#144a4c",
  }
  sky.clouds = { enabled: false }
  sky.fog = {
    enabled: false,
    color: "#6a87a8",
    density: 0,
    heightFalloff: 10,
    heightOffset: 0,
    maxOpacity: 1,
  }

  const cam = createDefaultTwinCamera(pose)
  cam.name = "鸟瞰相机"
  cam.fov = 45
  cam.near = 0.2
  cam.far = 5000
  cam.zDistance = [0.2, 5000]
  cam.limits = {
    minRadius: 2,
    maxRadius: 5000,
    minBetaDeg: 1,
    maxBetaDeg: 90,
  }

  const terrainGroundMat: TwinMaterialDef = {
    id: "mat-realistic-map-ground",
    name: "平面材质",
    kind: "pbr",
    pbr: {
      ior: 1.51,
      unlit: false,
      backfaceCulling: true,
      albedoColor: "#e6c5c6",
      albedoTextureUrl: "/kits/whaletwin/assets/map-realistic-ground.webp",
      albedoUvScale: [1, 1],
      albedoUvOffset: [0, 0],
      albedoStrength: 0.72,
      albedoAlphaChannel: true,
      roughness: 0.72,
      metallic: 0.0,
      f0Coeff: 0.03,
      transparencyMode: "alphaBlend",
      alphaMode: "combine",
      depthWrite: false,
      alpha: 1.0,
    },
    props: {
      "albedo-strength": 1,
      "albedo-texture-level": 0.72,
      "depth-write": "disable-depth-write",
    },
  }

  const hudRingMat: TwinMaterialDef = {
    id: "mat-realistic-map-hud",
    name: "平面材质",
    kind: "pbr",
    pbr: {
      ior: 1.5,
      unlit: true,
      backfaceCulling: false,
      albedoColor: "#fff6da",
      albedoTextureUrl: "/kits/whaletwin/assets/map-realistic-hud.webm",
      albedoUvScale: [1, 1],
      albedoUvOffset: [0, 0],
      albedoStrength: 3.5,
      albedoAlphaChannel: true,
      emissiveColor: "#fff790",
      emissiveIntensity: 0.12,
      emissiveNightOnly: false,
      depthOffset: -2.6,
      roughness: 0.85,
      metallic: 0.0,
      transparencyMode: "alphaBlend",
      alphaMode: "combine",
      depthWrite: false,
      alpha: 1.0,
    },
    props: {
      "albedo-video-style": "loop",
      "loop-start-time": 0,
      "albedo-strength": 1,
      "albedo-texture-level": 3.5,
      "depth-write": "disable-depth-write",
    },
  }

  const terrainGroundNode: TwinSceneNode = {
    id: "node-realistic-map-ground",
    name: "平面",
    parentId: "group-shapes",
    kind: "primitive",
    visible: true,
    selectable: false,
    highlightOnPick: false,
    castShadows: false,
    receiveShadows: true,
    opacity: 1,
    materialId: terrainGroundMat.id,
    position: [0, 0.192, 0],
    rotationDeg: [0, 180, 0],
    scale: [1, 1, 1],
    props: {
      shape: "ground",
      width: 46.0,
      height: 0.01,
      depth: 46.0,
      "ground-size": [46.0, 46.0],
      alphaIndex: 1,
      lockUvScale: true,
    },
  }

  const hudRingNode: TwinSceneNode = {
    id: "node-realistic-map-hud",
    name: "平面",
    parentId: "group-shapes",
    kind: "primitive",
    visible: true,
    selectable: false,
    highlightOnPick: false,
    castShadows: false,
    receiveShadows: false,
    opacity: 0.48,
    materialId: hudRingMat.id,
    position: [0, 0.196, 0],
    rotationDeg: [0, 180, 0],
    scale: [1, 1, 1],
    props: {
      shape: "ground",
      width: 12.3,
      height: 0.01,
      depth: 12.3,
      "ground-size": [12.3, 12.3],
      alphaIndex: 2,
      lockUvScale: true,
    },
  }

  const baseScene: EditableScene = {
    view: "scene",
    background: bg,
    camera: pose,
    cuboids: [],
    schemaVersion: 2,
    sceneSettings: ss,
    sky,
    cameras: [cam],
    materials: [terrainGroundMat, hudRingMat],
    nodes: [
      makeRoleFolder("group-models", "模型层", "models", []),
      makeRoleFolder("group-shapes", "形状", "shapes", [
        terrainGroundNode.id,
        hudRingNode.id,
      ]),
      terrainGroundNode,
      hudRingNode,
      makeRoleFolder("group-plotting", "标绘层", "plotting", []),
    ],
    interactions: [],
    dataBindings: [],
    extensions: [],
  }

  const anhuiEntry = findSyncedMap3DEntry("3d-map-01")
  const anhuiPreset: Twin3DPreset = {
    id: "3d-map-01",
    name: "安徽省",
    category: "3d",
    twinCategory: "model",
    subCategory: "3D地图",
    tertiaryTag: "写实风",
    description: "安徽省写实风 3D 地图",
    defaultSize2D: [360, 240, 1],
    defaultSize3D: [4.8, 0.45, 4.8],
    defaultColor: anhuiEntry ? [...anhuiEntry.defaultColor] : [0.34, 0.56, 0.32],
    thumbnailUrl: anhuiEntry?.thumbnailUrl,
    nodeKind: "gltfModel",
    nodeProps: {
      isMap3d: true,
      map3dStyle: "realistic",
      map3dRegionKey: "安徽省",
      map3dAdcode: 340000,
    },
  }

  let seq = 0
  const built = buildTwinMap3dCreationResult({
    scene: baseScene,
    preset: anhuiPreset,
    makeId: () => `wt-realistic-anhui-${++seq}`,
    explicitCenter: [0, 0, 0],
  })
  const anhuiRootId = built.rootNode.id
  built.nextScene.nodes = (built.nextScene.nodes ?? []).map((n) =>
    n.id === anhuiRootId
      ? {
          ...n,
          props: {
            ...n.props,
            map3dBboxLonLat: [114.883371, 29.395253, 119.649144, 34.650809],
            map3dBboxMercator: [12780800.51, 3415692.54, 13327239.64, 4126885.33],
            map3dLocalBounds: [-4.418, -5.75, 4.418, 5.75],
          },
        }
      : n,
  )

  return built.nextScene as unknown as Scene
}

/**
 * 1:1 `科技风3D地图` (`fr9vrnlawsgtpi8mrsie2h00pjhj5dau.zip` & live ShanHaiBi editor — 浙江省_科技风 `330000` + 40×40 科技风暗色地面网格 + 动态全息圆环 + 免费标记1 [0]):
 * - World origin `[120.484, 29.1336, 0]` (`idx-0u5zlftvqlgg`), `daytime: 13.51` (`13:31`), `axisHelper: false`, static sky `#141826`
 * - Post-processing: `ACES`, `contrast: 1.0`, `saturation: 0`, `brightness: 0`, `exposure: 1.0`, `bloom: { enabled: true, weight: 0.42, kernel: 64 }`
 * - `形状`:
 *   1. `平面` (`41.69 × 41.69`, `alphaIndex: 1`) — `地面网格.p.di` (`map-tech-grid.webp`, `40×40`) masked by `科技实风通用地面.p_1699578634476.di` (`map-tech-rings.webp`, `1×1` radial opacity vignette)
 *   2. `平面` (`14.59 × 14.59`, `alphaIndex: 2`) — `map-tech-hud.webp` (`1024×1024` 8x anisotropic static HUD ring driven at native 60/120 FPS on GPU via `hudSpinDegPerSec: 12`, zero CPU video readback)
 * - `模型层`: `浙江省_科技风` (`3d-map-64`, `adcode: 330000`) with `表面贴图.di` (`1×1` radial azure glow), `表面法线贴图.di` (`3×3` crystalline facets), `#0021ff` bottom `发光` halo, and `#005eff` glowing boundaries
 * - `标绘层`: `免费标记1` (`拾取坐标11.glb` / `拾取坐标12.glb`, `autoSelect: "carousel"`, `3s`, `create-from-data: []`)
 */
function buildWhaleTwinTechMapScene(): Scene {
  const bg = "#23283d"
  const pose = {
    position: [-2.454, 20.883, 12.736] as Vector,
    target: [-1.091, 0.0, 1.588] as Vector,
  }
  const ss = createDefaultTwinSceneSettings(bg)
  ss.axisHelper = false
  ss.grid = { enabled: false, size: 40, step: 2 }
  ss.dayNight = { mode: "manual", hour: 13.51, cycleMinutes: 60, timezone: 8 }
  ss.worldOrigin = {
    adaptive: false,
    lon: 120.484,
    lat: 29.1336,
    alt: 0,
    activePresetIndex: 0,
    presets: [{ name: "位置1", lon: 120.484, lat: 29.1336, alt: 0 }],
  }
  ss.quality = {
    aa: "msaa",
    msaaSamples: 4,
    resolutionMode: "component",
    resolutionScale: 1.0,
    warmupFile: "resources/warmup-mw9pvmh1q57d.bin",
  }
  ss.postProcess = {
    toneMapping: "aces",
    contrast: 1.0,
    saturation: 0,
    hue: 0,
    brightness: 0,
    exposure: { mode: "manual", value: 1.0 },
    bloom: { enabled: true, weight: 0.48, kernel: 64 },
  }

  const sky = createDefaultTwinSkySettings(bg)
  sky.type = "static"
  sky.skyColor = bg
  sky.sun = {
    intensity: 2.05,
    color: "#8fbbff",
    affectSky: false,
    atmosphereTint: false,
    azimuthDeg: -90,
    shadowsEnabled: true,
    shadowType: "cascaded",
    cascades: 4,
    shadowResolution: 2048,
    shadowStrength: 0.5,
  }
  sky.ambient = {
    intensity: 0.16,
    topColor: "#d6e0ff",
    bottomColor: "#0c1c54",
  }
  sky.clouds = { enabled: false }
  sky.fog = {
    enabled: false,
    color: "#6a87a8",
    density: 0,
    heightFalloff: 100,
    heightOffset: 0,
    maxOpacity: 1,
  }

  const cam = createDefaultTwinCamera(pose)
  cam.name = "鸟瞰相机"
  cam.fov = 57.3
  cam.near = 0.2
  cam.far = 5000
  cam.zDistance = [0.2, 5000]
  cam.limits = {
    minRadius: 2,
    maxRadius: 5000,
    minBetaDeg: 1,
    maxBetaDeg: 85,
  }

  const gridMat: TwinMaterialDef = {
    id: "mat-tech-map-grid",
    name: "平面材质",
    kind: "pbr",
    pbr: {
      ior: 1.51,
      unlit: false,
      backfaceCulling: true,
      albedoColor: "#8fb2ea",
      albedoTextureUrl: "/kits/whaletwin/assets/map-tech-grid.webp",
      albedoUvScale: [40, 40],
      albedoUvOffset: [0, 0],
      albedoStrength: 0.42,
      albedoAlphaChannel: false,
      emissiveColor: "#141b2c",
      emissiveIntensity: 0.88,
      emissiveNightOnly: false,
      alphaTextureUrl: "/kits/whaletwin/assets/map-tech-rings.webp",
      transparencyMode: "alphaBlend",
      alphaMode: "combine",
      depthWrite: false,
      roughness: 1.0,
      metallic: 0.0,
      alpha: 1.0,
    },
    props: {
      "albedo-strength": 1,
      "albedo-texture-level": 0.42,
      "opacity-texture-uvScale": [1, 1],
      "opacity-texture-level": 1,
      "opacity-getAlphaFromRGB": false,
      "depth-write": "disable-depth-write",
    },
  }

  const ringsMat: TwinMaterialDef = {
    id: "mat-tech-map-rings",
    name: "平面材质",
    kind: "pbr",
    pbr: {
      ior: 1.51,
      unlit: true,
      backfaceCulling: false,
      albedoColor: "#a6c8ff",
      albedoTextureUrl: "/kits/whaletwin/assets/map-tech-hud.webp",
      albedoUvScale: [1, 1],
      albedoUvOffset: [0, 0],
      albedoStrength: 5.2,
      albedoAlphaChannel: true,
      emissiveColor: "#205eff",
      emissiveIntensity: 0.2,
      emissiveNightOnly: false,
      transparencyMode: "alphaBlend",
      alphaMode: "add",
      depthWrite: false,
      alpha: 1.0,
      roughness: 1.0,
      metallic: 0.0,
    },
    props: {
      "albedo-video-style": "loop",
      "loop-start-time": 0,
      "albedo-strength": 1,
      "albedo-texture-level": 5.2,
      "depth-write": "disable-depth-write",
      hudSpinDegPerSec: 12,
    },
  }

  const gridGroundNode: TwinSceneNode = {
    id: "node-tech-map-grid",
    name: "平面",
    parentId: "group-shapes",
    kind: "primitive",
    visible: true,
    selectable: false,
    highlightOnPick: false,
    castShadows: false,
    receiveShadows: true,
    opacity: 1,
    materialId: gridMat.id,
    position: [0.116, 0.0, 0.116],
    rotationDeg: [0, 180, 0],
    scale: [1, 1, 1],
    props: {
      shape: "ground",
      width: 41.69,
      height: 0.01,
      depth: 41.69,
      "ground-size": [41.69, 41.69],
      alphaIndex: 1,
      lockUvScale: true,
      alphaUvScale: [1, 1],
    },
  }

  const ringsGroundNode: TwinSceneNode = {
    id: "node-tech-map-rings",
    name: "平面",
    parentId: "group-shapes",
    kind: "primitive",
    visible: true,
    selectable: false,
    highlightOnPick: false,
    castShadows: false,
    receiveShadows: false,
    opacity: 0.72,
    materialId: ringsMat.id,
    position: [-0.389, 0.0015, 0.716],
    rotationDeg: [0, 180, 0],
    scale: [1, 1, 1],
    props: {
      shape: "ground",
      width: 14.59,
      height: 0.01,
      depth: 14.59,
      "ground-size": [14.59, 14.59],
      alphaIndex: 2,
      lockUvScale: true,
      hudSpinDegPerSec: 12,
    },
  }

  const markerNode: TwinSceneNode = {
    id: "node-tech-map-marker-1",
    name: "免费标记1",
    parentId: "group-plotting",
    kind: "marker",
    visible: true,
    selectable: true,
    position: [0, 0.12, 0],
    rotationDeg: [0, 0, 0],
    scale: [6, 6, 6],
    props: {
      kitPieceType: "marker-manager-v2",
      shanhaibiMarkerGroup: true,
      bodyType: "model3d",
      "mark-texture": "/kits/whaletwin/assets/map-tech-pin-11.glb",
      modelUrl: "/kits/whaletwin/assets/map-tech-pin-11.glb",
      "children-scaling": [6, 6, 6],
      "mark-scaling": [1, 1, 1],
      "mark-state-way": "default",
      "click-style-state": "click",
      "hover-style-state": "hover",
      "mark-location-type": "geo",
      "mark-face-mode": "face-camera",
      "mark-size": [4, 5],
      "mark-offset": [0, 0, 0],
      markText: true,
      markPanel: false,
      "mark-text-offset": [0, 1.2, 0],
      "mark-text-font-size": 48,
      "mark-text-color": "#dbdbdb",
      "mark-text-unlit": true,
      "mark-text-fog": true,
      "mark-text-arrangement": "horizontal",
      "mark-text-face-mode": "face-camera-all",
      "mark-lod-check": false,
      "cancel-click-enable": true,
      clickToDeselect: true,
      autoSelect: "carousel",
      "auto-select-way": "carousel",
      "carousel-display": true,
      carouselPlaying: true,
      "carousel-loop": true,
      carouselLoop: true,
      "carousel-duration": 3,
      carouselIntervalSec: 3,
      textVisible: true,
      emptyMarkerCluster: true,
      states: [
        {
          stateId: "default",
          label: "默认状态",
          bodyKind: 1,
          bodyUrl: "/kits/whaletwin/assets/map-tech-pin-11.glb",
          textColor: "#dbdbdb",
          textSize: 48,
          markPanel: false,
        },
        {
          stateId: "click",
          label: "选中",
          bodyKind: 1,
          bodyUrl: "/kits/whaletwin/assets/map-tech-pin-11.glb",
          textColor: "#ffffff",
          textSize: 48,
          markPanel: false,
        },
        {
          stateId: "hover",
          label: "悬停",
          bodyKind: 1,
          bodyUrl: "/kits/whaletwin/assets/map-tech-pin-12.glb",
          textColor: "#e8fcff",
          textSize: 48,
          markPanel: true,
        },
      ],
      items: [],
    },
  }

  const baseScene: EditableScene = {
    view: "scene",
    background: bg,
    camera: pose,
    cuboids: [],
    schemaVersion: 2,
    sceneSettings: ss,
    sky,
    cameras: [cam],
    materials: [gridMat, ringsMat],
    nodes: [
      makeRoleFolder("group-models", "模型层", "models", []),
      makeRoleFolder("group-shapes", "形状", "shapes", [gridGroundNode.id, ringsGroundNode.id]),
      gridGroundNode,
      ringsGroundNode,
      makeRoleFolder("group-plotting", "标绘层", "plotting", [markerNode.id]),
      markerNode,
    ],
    interactions: [
      {
        id: "interact-tech-map-marker-angle",
        name: "visual angle",
        enabled: true,
        trigger: "markerSelect",
        targetNodeId: markerNode.id,
        action: "switch-marker-view",
        target: markerNode.id,
        actionPayload: JSON.stringify({
          markerId: markerNode.id,
          durationSec: 1,
          distance: 100,
          alpha: 0,
          beta: 75,
          switchMode: "fly",
        }),
        delayMs: 0,
        order: "parallel",
      },
    ],
    dataBindings: [],
    extensions: [],
  }

  const zjEntry = findSyncedMap3DEntry("3d-map-64")
  const zjPreset: Twin3DPreset = {
    id: "3d-map-64",
    name: "浙江省_科技风",
    category: "3d",
    twinCategory: "model",
    subCategory: "3D地图",
    tertiaryTag: "科技风",
    description: "浙江省科技风 3D 地图",
    defaultSize2D: [360, 240, 1],
    defaultSize3D: [4.8, 0.35, 4.8],
    defaultColor: zjEntry ? [...zjEntry.defaultColor] : [0.12, 0.55, 0.98],
    thumbnailUrl: zjEntry?.thumbnailUrl,
    nodeKind: "gltfModel",
    nodeProps: {
      isMap3d: true,
      map3dStyle: "tech",
      map3dWhaleTwinTech: true,
      map3dRegionKey: "浙江省",
      map3dAdcode: 330000,
    },
  }

  let seq = 0
  const built = buildTwinMap3dCreationResult({
    scene: baseScene,
    preset: zjPreset,
    makeId: () => `wt-tech-zhejiang-${++seq}`,
    explicitCenter: [0, 0, 0],
  })

  const rootMapId = built.rootNode.id
  built.nextScene.nodes = (built.nextScene.nodes ?? []).map((n) =>
    n.id === rootMapId
      ? {
          ...n,
          props: {
            ...n.props,
            map3dWhaleTwinTech: true,
            map3dBboxLonLat: [118.028378, 27.136168, 122.839911, 31.178782],
            map3dBboxMercator: [13130824.68, 3132762.04, 13682510.6, 3663721.64],
            map3dLocalBounds: [-5.75, -5.534, 5.75, 5.534],
          },
        }
      : n,
  )
  built.nextScene.materials = (built.nextScene.materials ?? []).map((m) => {
    if (m.props?.ownerMapId !== rootMapId) return m
    const role = m.props?.map3dRole
    if (role === "glow") {
      return {
        ...m,
        name: "发光",
        pbr: {
          ...m.pbr,
          ior: 1.51,
          unlit: false,
          backfaceCulling: false,
          albedoColor: "#2468ff",
          albedoStrength: 0.85,
          albedoAlphaChannel: true,
          emissiveColor: "#0021ff",
          emissiveIntensity: 5.8,
          emissiveNightOnly: false,
          roughness: 0.85,
          metallic: 0.0,
          alpha: 0.96,
          transparencyMode: "alphaBlend",
          alphaMode: "add",
          depthWrite: false,
        },
      }
    }
    if (role === "surface") {
      return {
        ...m,
        name: "表面",
        pbr: {
          ...m.pbr,
          ior: 1.51,
          unlit: false,
          backfaceCulling: false,
          twoSidedLighting: true,
          albedoColor: "#97a5c8",
          albedoTextureUrl: "/kits/whaletwin/assets/map-tech-surface.webp",
          albedoUvScale: [1, 1],
          albedoUvOffset: [0, 0],
          albedoStrength: 0.86,
          normalTextureUrl: "/kits/whaletwin/assets/map-tech-normal.webp",
          normalStrength: 1.85,
          emissiveColor: "#000000",
          emissiveIntensity: 0,
          emissiveNightOnly: true,
          roughness: 0.92,
          metallic: 0.0,
          alpha: 1.0,
        },
        props: {
          ...m.props,
          "albedo-strength": 1,
          "albedo-texture-level": 0.86,
          "bump-texture-uvScale": [3, 3],
        },
      }
    }
    if (role === "side") {
      return {
        ...m,
        name: "侧边",
        pbr: {
          ...m.pbr,
          ior: 1.51,
          unlit: false,
          backfaceCulling: false,
          twoSidedLighting: true,
          albedoColor: "#78abef",
          albedoTextureUrl: "builtin://map3d-tech-side",
          albedoStrength: 0.95,
          emissiveColor: "#12347a",
          emissiveTextureUrl: "builtin://map3d-tech-side",
          emissiveIntensity: 0.32,
          emissiveNightOnly: false,
          roughness: 0.9,
          metallic: 0.0,
          alpha: 1.0,
        },
      }
    }
    if (role === "border") {
      return {
        ...m,
        name: "边界",
        pbr: {
          ...m.pbr,
          ior: 1.51,
          unlit: false,
          backfaceCulling: false,
          albedoColor: "#eef8ff",
          albedoStrength: 1.05,
          albedoAlphaChannel: true,
          emissiveColor: "#005eff",
          emissiveIntensity: 7.4,
          emissiveNightOnly: false,
          depthOffset: -2.0,
          roughness: 0.65,
          metallic: 0.0,
          alpha: 1.0,
          transparencyMode: "alphaBlend",
          alphaMode: "add",
          depthWrite: false,
        },
      }
    }
    return m
  })

  return built.nextScene as unknown as Scene
}

/**
 * 1:1 `建筑底座场景A（性能优先）` (`wt_4_main.json` & Fig 1 card 5):
 * - `daytime: 15.41`, `worldOrigin: [120, 30.28, 5.1]`, `light3d: autoByPerformance` (`minGpuScore: 60`)
 * - Campus base `模板` + 10 `宿舍楼` instances + central courtyard `医药厂房`
 * - `植被 > 鸟瞰树` (`tree-aerial-v7.glb` + 121-tree official 5-tuple matrix `building-a-trees.json`)
 * - `标绘层 > 电子围栏` (`#4ffe61` green perimeter) + `基础标记组` (`mark-base-v1.glb`)
 */
function buildWhaleTwinBuildingAScene(): Scene {
  const bg = "#5b6b84"
  const pose = {
    position: [-235, 195, 255] as Vector,
    target: [26, 6, -8] as Vector,
  }
  const ss = createDefaultTwinSceneSettings(bg)
  ss.axisHelper = false
  ss.grid = { enabled: false, size: 200, step: 10 }
  ss.dayNight = { mode: "manual", hour: 15.41, cycleMinutes: 60, timezone: 8 }
  ss.light3d = { mode: "autoByPerformance", minGpuScore: 60, cacheBytes: 512 * 1024 * 1024 }
  ss.worldOrigin = {
    adaptive: false,
    lon: 120.0,
    lat: 30.28,
    alt: 5.1,
    presets: [{ name: "位置1", lon: 120.0, lat: 30.28, alt: 5.1 }],
  }
  ss.quality = {
    aa: "msaa",
    msaaSamples: 4,
    resolutionMode: "component",
    resolutionScale: 1.0,
  }
  ss.postProcess = {
    toneMapping: "aces",
    contrast: 1.03,
    saturation: 4,
    hue: 0,
    brightness: 0,
    exposure: { mode: "manual", value: 1.02 },
    bloom: { enabled: false, weight: 0.2 },
  }

  const sky = createDefaultTwinSkySettings(bg)
  sky.type = "static"
  sky.skyColor = bg
  sky.sun = {
    intensity: 2.3,
    color: "#fff8eb",
    affectSky: false,
    atmosphereTint: false,
    azimuthDeg: 90,
    shadowsEnabled: true,
    shadowType: "standard",
    cascades: 3,
    shadowResolution: 1024,
    shadowStrength: 0.72,
  }
  sky.ambient = {
    intensity: 0.45,
    topColor: "#dbe6f5",
    bottomColor: "#6d6859",
  }
  sky.clouds = { enabled: false }
  sky.fog = {
    enabled: true,
    color: "#61728c",
    density: 0.0005,
    heightFalloff: 18,
    heightOffset: 0,
    maxOpacity: 0.75,
  }

  const cam = createDefaultTwinCamera(pose)
  cam.name = "鸟瞰相机"
  cam.fov = 42
  cam.near = 1
  cam.far = 5000
  cam.zDistance = [1, 5000]
  cam.limits = {
    minRadius: 20,
    maxRadius: 3000,
    minBetaDeg: 5,
    maxBetaDeg: 85,
  }
  cam.presets = [
    {
      id: "preset-campus-overview",
      name: "园区全景视角",
      position: [...pose.position],
      target: [...pose.target],
      durationSec: 1.2,
    },
    {
      id: "preset-campus-courtyard",
      name: "中心院落视角",
      position: [-88, 78, 92],
      target: [26, 8, -10],
      durationSec: 1.2,
    },
  ]

  const modelPairs: { node: TwinSceneNode; cuboid: EditableLayer }[] = []

  modelPairs.push(
    makeGltfInstancePair({
      id: "bldg-a-base",
      name: "模板",
      parentId: "group-models",
      modelUrl: "/kits/whaletwin/assets/building-a-campus-base.glb",
      position: [0, 0, 0],
      approxSize: [360, 2, 296],
      color: [0.25, 0.36, 0.16],
      selectable: false,
    }),
  )

  const dormPositions: readonly TwinVector3[] = [
    [164.83, 0, 7.88],
    [165.04, 0, -18.69],
    [107.34, 0, -20.4],
    [107.95, 0, 7.19],
    [164.85, 0, -75.42],
    [167.52, 0, -104.33],
    [106.15, 0.16, -74.92],
    [-5.37, 0, -91.89],
    [107.33, 0, -104.73],
    [36.59, 0, -91.89],
  ]
  dormPositions.forEach((pos, idx) => {
    modelPairs.push(
      makeGltfInstancePair({
        id: `bldg-a-dorm-${idx + 1}`,
        name: idx === 0 ? "宿舍楼" : `宿舍楼${idx + 1}`,
        parentId: "group-models",
        modelUrl: "/kits/whaletwin/assets/building-a-dormitory.glb",
        position: pos,
        approxSize: [32, 20, 14],
        color: [0.86, 0.81, 0.73],
      }),
    )
  })

  modelPairs.push(
    makeGltfInstancePair({
      id: "bldg-a-pharma",
      name: "医药厂房",
      parentId: "group-models",
      modelUrl: "/kits/whaletwin/assets/building-a-pharma.glb",
      position: [27.66, 0.09, -10.6],
      scale: [0.7, 0.7, 0.7],
      approxSize: [48, 10, 40],
      color: [0.9, 0.88, 0.84],
    }),
  )

  const vegNode: TwinSceneNode = {
    id: "node-bldg-a-trees",
    name: "鸟瞰树",
    parentId: "group-vegetation",
    kind: "vegetationBrush",
    visible: true,
    selectable: true,
    position: [0, 0, 0],
    rotationDeg: [0, 0, 0],
    scale: [1, 1, 1],
    props: {
      "brush-radius": 5,
      "paint-density": 1,
      "lod-radius": [4000, 5000],
      modelUrl: "/kits/whaletwin/assets/tree-aerial-v7.glb",
      gltfUrl: "/kits/whaletwin/assets/tree-aerial-v7.glb",
      matricesJsonUrl: "/kits/whaletwin/assets/building-a-trees.json",
    },
  }

  const fenceNode: TwinSceneNode = {
    id: "node-bldg-a-fence",
    name: "电子围栏",
    parentId: "group-plotting",
    kind: "fence",
    visible: true,
    selectable: true,
    position: [0, 0, 0],
    rotationDeg: [0, 0, 0],
    scale: [1, 1, 1],
    props: {
      points: [
        [63.89, 0.05, 22.66],
        [-12.94, 0.05, 22.66],
        [-12.9, 0.05, -41.13],
        [64.04, 0.05, -41.05],
      ],
      closed: true,
      close: true,
      height: 5,
      "fence-height": 5,
      color: "#4ffe61",
      "albedo-color": "#4ffe61",
    },
  }

  const markerNode: TwinSceneNode = {
    id: "node-bldg-a-marker",
    name: "基础标记组",
    parentId: "group-plotting",
    kind: "marker",
    visible: true,
    selectable: true,
    position: [25.48, 9.78, -10.55],
    rotationDeg: [0, 0, 0],
    scale: [1, 1, 1],
    props: {
      bodyType: "model3d",
      "mark-texture": "/kits/whaletwin/assets/mark-base-v1.glb",
      modelUrl: "/kits/whaletwin/assets/mark-base-v1.glb",
      labelText: "研发综合楼",
      textVisible: true,
      color: "#38bdf8",
    },
  }

  const campusDefaultMat: TwinMaterialDef = {
    id: "mat-campus-a-default",
    name: "园区默认材质",
    kind: "pbr",
    pbr: {
      ior: 1.5,
      albedoColor: "#d8dce3",
      roughness: 0.72,
      metallic: 0.08,
      alpha: 1.0,
    },
  }

  return {
    view: "scene",
    background: bg,
    camera: pose,
    cuboids: modelPairs.map((p) => p.cuboid),
    schemaVersion: 2,
    sceneSettings: ss,
    sky,
    cameras: [cam],
    materials: [campusDefaultMat],
    nodes: [
      makeRoleFolder(
        "group-models",
        "模型层",
        "models",
        modelPairs.map((p) => p.node.id),
      ),
      ...modelPairs.map((p) => p.node),
      makeRoleFolder("group-shapes", "形状", "shapes", []),
      makeRoleFolder("group-vegetation", "植被", "vegetation", [vegNode.id]),
      vegNode,
      makeRoleFolder("group-plotting", "标绘层", "plotting", [fenceNode.id, markerNode.id]),
      fenceNode,
      markerNode,
    ],
    interactions: [],
    dataBindings: [],
    extensions: [],
  }
}

/**
 * 1:1 `建筑底座场景B(视觉优先)` (`wt_5_main.json` & Fig 1 card 6):
 * - `daytime: 16.5`, `worldOrigin: [120, 30.28, 5.1]`, dynamic sky with clouds & warm golden-hour shadows
 * - Urban island base `建筑底座B` + twin high-rise `办公楼C` + `办公楼a` + `酒店` + `公寓A` + `宿舍楼`
 *   + 7 `矮房子A` + 2 `公共卫生间` + 2 `公园椅（大）` (`park-bench-large-v1.glb`) + 11 `户外太阳伞`
 * - `植被 > 鸟瞰树` (`tree-aerial-v8.glb` + 468-tree official 5-tuple matrix `building-b-trees.json`)
 */
function buildWhaleTwinBuildingBScene(): Scene {
  const bg = "#344a6a"
  const pose = {
    position: [-340, 290, 360] as Vector,
    target: [-12, 10, -8] as Vector,
  }
  const ss = createDefaultTwinSceneSettings(bg)
  ss.axisHelper = false
  ss.grid = { enabled: false, size: 240, step: 10 }
  ss.dayNight = { mode: "manual", hour: 16.5, cycleMinutes: 60, timezone: 8 }
  ss.worldOrigin = {
    adaptive: false,
    lon: 120.0,
    lat: 30.28,
    alt: 5.1,
    presets: [{ name: "位置1", lon: 120.0, lat: 30.28, alt: 5.1 }],
  }
  ss.quality = {
    aa: "msaa",
    msaaSamples: 4,
    resolutionMode: "component",
    resolutionScale: 1.0,
  }
  ss.postProcess = {
    toneMapping: "aces",
    contrast: 1.06,
    saturation: 6,
    hue: 0,
    brightness: 1,
    exposure: { mode: "manual", value: 1.06 },
    bloom: { enabled: false, weight: 0.22 },
  }

  const sky = createDefaultTwinSkySettings(bg)
  sky.type = "static"
  sky.skyColor = bg
  sky.sun = {
    intensity: 2.75,
    color: "#ffe8c8",
    affectSky: false,
    atmosphereTint: false,
    azimuthDeg: -24,
    shadowsEnabled: true,
    shadowType: "cascaded",
    cascades: 3,
    shadowResolution: 2048,
    shadowStrength: 0.85,
  }
  sky.ambient = {
    intensity: 0.4,
    topColor: "#cfe1f7",
    bottomColor: "#324152",
  }
  sky.clouds = {
    enabled: true,
    quality: "medium",
    altitudeM: 1800,
    thicknessM: 3500,
    density: 0.34,
    coverage: 0.48,
    repeat: 3,
    erosionStrength: 1,
    erosionRepeat: 75,
  }
  sky.fog = {
    enabled: true,
    color: "#4b7ba4",
    density: 0.00042,
    heightFalloff: 16,
    heightOffset: 0,
    maxOpacity: 0.72,
  }

  const cam = createDefaultTwinCamera(pose)
  cam.name = "鸟瞰相机"
  cam.fov = 42
  cam.near = 3
  cam.far = 4000
  cam.zDistance = [3, 4000]
  cam.limits = {
    minRadius: 60,
    maxRadius: 2000,
    minBetaDeg: 5,
    maxBetaDeg: 85,
  }
  cam.presets = [
    {
      id: "preset-bldg-b-default",
      name: "默认视角",
      position: [...pose.position],
      target: [...pose.target],
      durationSec: 1.2,
    },
  ]

  const modelPairs: { node: TwinSceneNode; cuboid: EditableLayer }[] = []

  modelPairs.push(
    makeGltfInstancePair({
      id: "bldg-b-island-base",
      name: "建筑底座B",
      parentId: "group-models",
      modelUrl: "/kits/whaletwin/assets/building-b-island-base.glb",
      position: [0, 0, 0],
      approxSize: [476, 2, 420],
      color: [0.36, 0.46, 0.32],
      selectable: false,
    }),
  )

  // High-rise twin towers `办公楼C`
  const officeCPos: readonly [TwinVector3, TwinVector3][] = [
    [[-30.94, 1.35, 118.94], [0, 179.18, 0]],
    [[30.97, 1.35, 122.88], [0, 179.18, 0]],
  ]
  officeCPos.forEach(([pos, rot], idx) => {
    modelPairs.push(
      makeGltfInstancePair({
        id: `bldg-b-office-c-${idx + 1}`,
        name: idx === 0 ? "办公楼C" : `办公楼C-${idx + 1}`,
        parentId: "group-models",
        modelUrl: "/kits/whaletwin/assets/building-b-office-c.glb",
        position: pos,
        rotationDeg: rot,
        approxSize: [30, 68, 24],
        color: [0.76, 0.82, 0.88],
      }),
    )
  })

  // Corporate towers `办公楼a`
  const officeAPos: readonly TwinVector3[] = [
    [-118.82, 1.55, 106.77],
    [-118.82, 1.55, 130.84],
  ]
  officeAPos.forEach((pos, idx) => {
    modelPairs.push(
      makeGltfInstancePair({
        id: `bldg-b-office-a-${idx + 1}`,
        name: idx === 0 ? "办公楼a" : `办公楼a-${idx + 1}`,
        parentId: "group-models",
        modelUrl: "/kits/whaletwin/assets/building-b-office-a.glb",
        position: pos,
        approxSize: [22, 42, 18],
        color: [0.84, 0.84, 0.82],
      }),
    )
  })

  // `酒店`, `公寓A`, `宿舍楼`
  modelPairs.push(
    makeGltfInstancePair({
      id: "bldg-b-hotel",
      name: "酒店",
      parentId: "group-models",
      modelUrl: "/kits/whaletwin/assets/building-b-hotel.glb",
      position: [98.13, 1.43, 10.96],
      rotationDeg: [0, -88.55, 0],
      approxSize: [38, 35, 22],
      color: [0.78, 0.75, 0.71],
    }),
    makeGltfInstancePair({
      id: "bldg-b-apt-a",
      name: "公寓A",
      parentId: "group-models",
      modelUrl: "/kits/whaletwin/assets/building-b-apartment-a.glb",
      position: [71.27, 1.54, -108.96],
      rotationDeg: [0, -176.19, 0],
      approxSize: [34, 29, 16],
      color: [0.84, 0.82, 0.78],
    }),
    makeGltfInstancePair({
      id: "bldg-b-dorm",
      name: "宿舍楼",
      parentId: "group-models",
      modelUrl: "/kits/whaletwin/assets/building-a-dormitory.glb",
      position: [103.24, 1.51, -81.58],
      rotationDeg: [0, -86.36, 0],
      approxSize: [32, 20, 14],
      color: [0.86, 0.81, 0.73],
    }),
  )

  // 7 `矮房子A` row buildings
  const lowriseXs = [-66.85, -12.19, -21.01, -29.92, -39.21, -85.47, -76.07]
  lowriseXs.forEach((lx, idx) => {
    modelPairs.push(
      makeGltfInstancePair({
        id: `bldg-b-lowrise-${idx + 1}`,
        name: idx === 0 ? "矮房子A" : `矮房子A-${idx + 1}`,
        parentId: "group-models",
        modelUrl: "/kits/whaletwin/assets/building-b-lowrise.glb",
        position: [lx, 1.55, -105.31],
        approxSize: [7.5, 10, 11.5],
        color: [0.88, 0.87, 0.84],
      }),
    )
  })

  // 2 `公共卫生间`, 2 `公园椅（大）` (real synced GLB), and sample `户外太阳伞`
  const restroomPos: readonly TwinVector3[] = [
    [-118.83, 1.5, -15.42],
    [-73.28, 1.5, 49.01],
  ]
  restroomPos.forEach((pos, idx) => {
    modelPairs.push(
      makeGltfInstancePair({
        id: `bldg-b-restroom-${idx + 1}`,
        name: idx === 0 ? "公共卫生间" : `公共卫生间-${idx + 1}`,
        parentId: "group-models",
        modelUrl: "/kits/whaletwin/assets/building-b-restroom.glb",
        position: pos,
        scale: [2.2, 2.2, 2.2],
        approxSize: [7, 7, 6],
        color: [0.62, 0.48, 0.34],
      }),
    )
  })

  modelPairs.push(
    makeGltfInstancePair({
      id: "bldg-b-bench-1",
      name: "公园椅（大）",
      parentId: "group-models",
      modelUrl: "/kits/whaletwin/assets/park-bench-large-v1.glb",
      position: [-62.75, 1.45, -26.37],
      approxSize: [3, 1.5, 1.5],
      color: [0.55, 0.44, 0.34],
    }),
    makeGltfInstancePair({
      id: "bldg-b-bench-2",
      name: "公园椅（大）2",
      parentId: "group-models",
      modelUrl: "/kits/whaletwin/assets/park-bench-large-v1.glb",
      position: [-74.53, 1.45, -20.96],
      rotationDeg: [0, -126.01, 0],
      approxSize: [3, 1.5, 1.5],
      color: [0.55, 0.44, 0.34],
    }),
  )

  const parasolPositions: readonly TwinVector3[] = [
    [-59.86, 1.45, 49.3],
    [-103.04, 1.45, -17.91],
    [-71.7, 1.45, 37.65],
    [-43.88, 1.45, 51.8],
    [-48.8, 1.45, 52.36],
    [-84.15, 1.45, 37.65],
  ]
  parasolPositions.forEach((pos, idx) => {
    modelPairs.push(
      makeGltfInstancePair({
        id: `bldg-b-parasol-${idx + 1}`,
        name: idx === 0 ? "户外太阳伞" : `户外太阳伞${idx + 1}`,
        parentId: "group-models",
        modelUrl: "/kits/whaletwin/assets/building-b-parasol.glb",
        position: pos,
        scale: [2, 2, 2],
        approxSize: [3.2, 5, 3.2],
        color: [0.95, 0.93, 0.88],
      }),
    )
  })

  const vegNode: TwinSceneNode = {
    id: "node-bldg-b-trees",
    name: "鸟瞰树",
    parentId: "group-vegetation",
    kind: "vegetationBrush",
    visible: true,
    selectable: true,
    position: [0, 0, 0],
    rotationDeg: [0, 0, 0],
    scale: [0.68, 0.68, 0.68],
    props: {
      "brush-radius": 5,
      "paint-density": 1,
      "lod-radius": [4000, 5000],
      modelUrl: "/kits/whaletwin/assets/tree-aerial-v8.glb",
      gltfUrl: "/kits/whaletwin/assets/tree-aerial-v8.glb",
      matricesJsonUrl: "/kits/whaletwin/assets/building-b-trees.json",
    },
  }

  const campusDefaultMat: TwinMaterialDef = {
    id: "mat-campus-a-default",
    name: "园区默认材质",
    kind: "pbr",
    pbr: {
      ior: 1.5,
      albedoColor: "#d8dce3",
      roughness: 0.72,
      metallic: 0.08,
      alpha: 1.0,
    },
  }

  return {
    view: "scene",
    background: bg,
    camera: pose,
    cuboids: modelPairs.map((p) => p.cuboid),
    schemaVersion: 2,
    sceneSettings: ss,
    sky,
    cameras: [cam],
    materials: [campusDefaultMat],
    nodes: [
      makeRoleFolder(
        "group-models",
        "模型层",
        "models",
        modelPairs.map((p) => p.node.id),
      ),
      ...modelPairs.map((p) => p.node),
      makeRoleFolder("group-shapes", "形状", "shapes", []),
      makeRoleFolder("group-vegetation", "植被", "vegetation", [vegNode.id]),
      vegNode,
      makeRoleFolder("group-plotting", "标绘层", "plotting", []),
    ],
    interactions: [],
    dataBindings: [],
    extensions: [],
  }
}

export function buildOfficialWhaleTwinScene(presetId?: string): Scene | undefined {
  switch (presetId) {
    case "3d-whaletwin-gis":
      return buildWhaleTwinGisBaseScene()
    case "3d-whaletwin-realistic-map":
      return buildWhaleTwinRealisticMapScene()
    case "3d-whaletwin-tech-map":
      return buildWhaleTwinTechMapScene()
    case "3d-whaletwin-building-a":
      return buildWhaleTwinBuildingAScene()
    case "3d-whaletwin-building-b":
      return buildWhaleTwinBuildingBScene()
    default:
      return undefined
  }
}
