import { DEFAULT_BOARD_SETTINGS } from "@/lib/boardRuntimeDefaults"
import type { ProjectTemplate } from "@/lib/projects"

// A fresh import per project keeps board layers, sample feeds and asset references editable.
const kits = "/kits/station-authoring/"
const catalog = [
  {
    id: "station-qinglan-v2",
    name: "青岚燃气站",
    description: "完整场站，包含地上设施、地下管网、计量标牌、看板、视角切换和巡航。使用示例数据。",
    source: "/kits/gas-station-demo/v2/editable.dtpj",
    cover: kits + "station-cover.jpg",
    dtpjByteLength: 527104,
  },
  {
    id: "station-parameter-kit",
    name: "计量撬与储罐",
    description: "从八路计量撬、立式储罐和连接管线开始。可调整设备参数、接口位置和模拟测点。",
    source: kits + "parametric-equipment.zip",
    cover: kits + "equipment-cover.jpg",
    dtpjByteLength: 1010368,
  },
]

export const stationTemplates: ProjectTemplate[] = catalog.map(
  ({ id, name, description, cover, dtpjByteLength }) => ({
    id,
    category: "twin",
    name,
    description,
    suggestedName: name,
    dtpjByteLength,
    scene: { view: "board", cuboids: [], settings: { ...DEFAULT_BOARD_SETTINGS, coverDataUrl: cover } },
  }),
)

export async function createFromTemplate(name: string, templateId: string, folderId: string | null) {
  const { projectsApi } = await import("@/lib/api")
  const local = catalog.find((t) => t.id === templateId)
  if (!local) return projectsApi.create({ kind: "project", folderId, name, templateId })
  const response = await fetch(local.source)
  if (!response.ok) throw Error("无法读取「" + local.name + "」工程，请检查场站素材是否齐全。")
  let snapshot: Uint8Array = new Uint8Array(await response.arrayBuffer())
  if (local.source.endsWith(".zip")) {
    const { readProjectPackage, restoreProjectPackage } = await import("@/lib/portableProject")
    snapshot = await restoreProjectPackage(readProjectPackage(snapshot), projectsApi.uploadAsset)
  }
  return projectsApi.importDtpj(snapshot, { name, folderId, restoreDynamicSources: false })
}
