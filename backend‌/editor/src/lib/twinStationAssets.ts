import type { Twin3DPreset } from "@/lib/editorTypes"
import { stationPortProps, type StationPort } from "@/lib/twinStationGeometry"
import type { TwinSceneNode, TwinVector3 } from "@/lib/twinSceneTypes"

const authoring = "/kits/station-authoring/"
const qinglan = "/kits/gas-station-demo/v2/"
const models = "/kits/modellib/"
const port = (name: string, x: number, y: number, z: number): StationPort => ({ name, point: [x, y, z] })

type StationAsset = {
  id: string
  name: string
  kind: "管件" | "仪表" | "阀门" | "工艺设备" | "站房与设施"
  path: string
  size: TwinVector3
  ports?: StationPort[]
  thumbnail?: string
}

const stationAssets: StationAsset[] = [
  {
    id: "straight",
    name: "法兰直管",
    kind: "管件",
    path: authoring + "straight.glb",
    size: [2.13, 0.45, 0.45],
    ports: [port("左端", -1.034, 0.24, 0), port("右端", 1.034, 0.24, 0)],
  },
  {
    id: "elbow",
    name: "90° 法兰弯头",
    kind: "管件",
    path: authoring + "elbow.glb",
    size: [1.1, 0.45, 1.09],
    ports: [port("进口", -0.834, 0.24, 0), port("出口", 0, 0.24, -0.834)],
  },
  {
    id: "tee",
    name: "法兰三通",
    kind: "管件",
    path: authoring + "tee.glb",
    size: [1.83, 0.45, 0.94],
    ports: [port("左端", -0.884, 0.24, 0), port("右端", 0.884, 0.24, 0), port("支口", 0, 0.24, -0.684)],
  },
  {
    id: "flange",
    name: "连接法兰",
    kind: "管件",
    path: authoring + "flange.glb",
    size: [0.44, 0.45, 0.45],
    ports: [port("左端", -0.22, 0.24, 0), port("右端", 0.22, 0.24, 0)],
  },
  {
    id: "gauge",
    name: "圆盘压力表",
    kind: "仪表",
    path: authoring + "gauge.glb",
    size: [0.308, 0.544, 0.16],
    ports: [port("安装口", 0, 0, 0)],
  },
  { id: "branch", name: "进口阀组", kind: "阀门", path: qinglan + "branch.glb", size: [2.2, 2.5, 1.9] },
  {
    id: "hand-valve",
    name: "手轮阀门",
    kind: "阀门",
    path: models + "glb/industrial-kit/valve-1.glb",
    thumbnail: models + "thumbs/industrial-kit/valve-1.webp",
    size: [2.0, 2.0, 2.0],
  },
  {
    id: "eastBank",
    name: "五路计量撬",
    kind: "工艺设备",
    path: qinglan + "eastBank.glb",
    size: [10, 2.1, 15.5],
  },
  {
    id: "auxiliary",
    name: "双路辅助计量撬",
    kind: "工艺设备",
    path: qinglan + "auxiliary.glb",
    size: [4.6, 2.2, 3.1],
  },
  { id: "east", name: "过滤调压装置", kind: "工艺设备", path: qinglan + "east.glb", size: [16.5, 3.4, 19.5] },
  { id: "west", name: "立式分离装置", kind: "工艺设备", path: qinglan + "west.glb", size: [14.5, 4.3, 22] },
  { id: "office", name: "两层站房", kind: "站房与设施", path: qinglan + "office.glb", size: [25, 8, 11] },
  { id: "annex", name: "附属设备房", kind: "站房与设施", path: qinglan + "annex.glb", size: [8.5, 5.9, 8.2] },
  { id: "tower", name: "通信塔", kind: "站房与设施", path: qinglan + "tower.glb", size: [3, 22, 3] },
]

export const STATION_ASSET_CATEGORY = "燃气场站"
export const STATION_ASSET_FILTERS = ["全部", "管件", "仪表", "阀门", "工艺设备", "站房与设施"]
const presetId = (asset: StationAsset) => "3d-station-" + asset.id

export const STATION_ASSET_PRESETS: Twin3DPreset[] = stationAssets.map((asset) => ({
  id: presetId(asset),
  name: asset.name,
  category: "3d",
  twinCategory: "model",
  itemKind: "node",
  nodeKind: "gltfModel",
  subGroup: "模型库",
  subCategory: STATION_ASSET_CATEGORY,
  tertiaryTag: asset.kind,
  themes: ["dark", "light", "asset"],
  description: asset.id === "eastBank" ? "在「场站工具 → 参数化设备」调整路数、间距和走台"
    : asset.ports?.length ? "米制 GLB，包含可对齐的接口" : "米制 GLB，可独立摆放和复用",
  assetUrl: asset.path,
  thumbnailUrl: asset.thumbnail ?? authoring + asset.id + ".webp",
  defaultSize2D: [160, 100, 1],
  defaultSize3D: asset.size,
  defaultColor: [0.65, 0.53, 0.3],
  tags: [asset.name, STATION_ASSET_CATEGORY, asset.kind],
}))

export function createStationAssetNode(
  id: string,
  preset: string,
  position: TwinVector3,
  name?: string,
): TwinSceneNode | undefined {
  const asset = stationAssets.find((item) => presetId(item) === preset)
  if (!asset) return
  return {
    id,
    kind: "gltfModel",
    name: name ?? asset.name,
    position,
    scale: [1, 1, 1],
    visible: true,
    selectable: true,
    castShadows: true,
    receiveShadows: true,
    props: {
      modelUrl: asset.path,
      kitPieceType: "gltf",
      presetId: preset,
      ...(asset.ports ? stationPortProps(asset.ports) : {}),
    },
  }
}
