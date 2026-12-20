import type {
  AssetCategory,
  AssetFolder,
  AssetTemplate,
  CreateAssetTemplateInput,
} from "@/lib/api"
import { validateAssetFileInput } from "@/lib/assetValidator"

const VALIDATED_3D_UPLOAD_EXTENSIONS = new Set([
  "glb",
  "gltf",
  "obj",
  "obj3",
  "stl",
  "ply",
  "splat",
  "hdr",
  "ktx2",
  "dds",
  "geojson",
  "json",
  "fbx",
  "rvt",
  "osgb",
  "glbx",
  "gltfx",
  "dta",
])

export async function prepareAssetFileForUpload(file: File): Promise<{
  blob: Blob
  fileName: string
  templateFile: { name: string; type: string; size: number }
  warnings: string[]
}> {
  const dotIdx = file.name.lastIndexOf(".")
  const ext = dotIdx >= 0 ? file.name.slice(dotIdx + 1).toLowerCase() : ""
  if (!VALIDATED_3D_UPLOAD_EXTENSIONS.has(ext)) {
    return {
      blob: file,
      fileName: file.name,
      templateFile: { name: file.name, type: file.type, size: file.size },
      warnings: [],
    }
  }
  const rawBytes = new Uint8Array(await file.arrayBuffer())
  const validation = validateAssetFileInput({ name: file.name, size: file.size }, rawBytes, {
    allowMultipart: true,
  })
  if (!validation.ok) {
    throw new Error(validation.error ?? `不支持或已损坏的文件：${file.name}`)
  }
  if (validation.normalizedBytes) {
    const normalizedBuf = validation.normalizedBytes.slice().buffer as ArrayBuffer
    const fileName = validation.normalizedFileName ?? file.name
    return {
      blob: new Blob([normalizedBuf], { type: validation.mimeType }),
      fileName,
      templateFile: {
        name: fileName,
        type: validation.mimeType,
        size: validation.normalizedBytes.byteLength,
      },
      warnings: validation.warnings,
    }
  }
  return {
    blob: file,
    fileName: file.name,
    templateFile: { name: file.name, type: file.type || validation.mimeType, size: file.size },
    warnings: validation.warnings,
  }
}

export type AssetFolderTreeRow = {
  folder: AssetFolder
  depth: number
  parentId: string | null
  hasChildren: boolean
  pathLabel: string
  descendantIds: Set<string>
}

export function collectDescendantFolderIds(
  folders: readonly AssetFolder[],
  rootId: string,
): Set<string> {
  const childrenByParent = new Map<string, string[]>()
  for (const folder of folders) {
    if (!folder.parentId) continue
    const list = childrenByParent.get(folder.parentId) ?? []
    list.push(folder.id)
    childrenByParent.set(folder.parentId, list)
  }
  const result = new Set<string>([rootId])
  const queue: string[] = [rootId]
  let cursor = 0
  while (cursor < queue.length) {
    const current = queue[cursor++]!
    const children = childrenByParent.get(current)
    if (!children) continue
    for (const childId of children) {
      if (!result.has(childId)) {
        result.add(childId)
        queue.push(childId)
      }
    }
  }
  return result
}

export function buildAssetFolderTree(folders: readonly AssetFolder[]): AssetFolderTreeRow[] {
  if (folders.length === 0) return []
  const byId = new Map<string, AssetFolder>()
  for (const folder of folders) {
    byId.set(folder.id, folder)
  }
  const childrenByParent = new Map<string | null, AssetFolder[]>()
  for (const folder of folders) {
    const parentKey =
      folder.parentId && folder.parentId !== folder.id && byId.has(folder.parentId)
        ? folder.parentId
        : null
    const list = childrenByParent.get(parentKey) ?? []
    list.push(folder)
    childrenByParent.set(parentKey, list)
  }
  for (const list of childrenByParent.values()) {
    list.sort((a, b) => a.name.localeCompare(b.name, "zh-CN") || a.id.localeCompare(b.id))
  }

  const rows: AssetFolderTreeRow[] = []
  const visited = new Set<string>()
  const visit = (folder: AssetFolder, depth: number, parentId: string | null, prefix: string) => {
    if (visited.has(folder.id)) return
    visited.add(folder.id)
    const pathLabel = prefix ? `${prefix} / ${folder.name}` : folder.name
    const kids = (childrenByParent.get(folder.id) ?? []).filter((k) => !visited.has(k.id))
    const descendantIds = collectDescendantFolderIds(folders, folder.id)
    rows.push({
      folder,
      depth,
      parentId,
      hasChildren: kids.length > 0,
      pathLabel,
      descendantIds,
    })
    for (const child of kids) {
      visit(child, depth + 1, folder.id, pathLabel)
    }
  }

  for (const root of childrenByParent.get(null) ?? []) {
    visit(root, 0, null, "")
  }
  // Break any disconnected cycles deterministically so no folder disappears from UI.
  for (const folder of folders) {
    if (!visited.has(folder.id)) {
      visit(folder, 0, null, "")
    }
  }
  return rows
}

export function filterAssetTemplatesByFolder(
  templates: readonly AssetTemplate[],
  folders: readonly AssetFolder[],
  selectedFolderId: "all" | "root" | string,
  includeDescendants = true,
): AssetTemplate[] {
  if (selectedFolderId === "all") return [...templates]
  if (selectedFolderId === "root") {
    return templates.filter((tpl) => tpl.folderId === null)
  }
  const allowedIds = includeDescendants
    ? collectDescendantFolderIds(folders, selectedFolderId)
    : new Set([selectedFolderId])
  return templates.filter((tpl) => tpl.folderId !== null && allowedIds.has(tpl.folderId))
}

export function formatAssetByteSize(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return "0 B"
  if (bytes < 1024) return `${Math.round(bytes)} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`
  return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`
}

export const ASSET_CATEGORY_LABELS: Record<AssetCategory, string> = {
  "3d": "3D 模型/场景",
  media: "媒体素材",
  chart: "图表组件",
  text: "文本组件",
  control: "交互控件",
  map: "地图组件",
  topology: "拓扑组件",
  suite: "组件套件",
  shape: "形状图元",
}

export function buildUploadedAssetTemplateInput(
  file: { name: string; type?: string; size?: number },
  uploadedUrl: string,
  folderId: string | null,
  thumbnailUrl?: string,
): CreateAssetTemplateInput {
  const cleanName = file.name.replace(/\.[^.]+$/, "").trim() || file.name.trim() || "未命名资产"
  const dotIdx = file.name.lastIndexOf(".")
  const ext = dotIdx >= 0 ? file.name.slice(dotIdx + 1).toLowerCase() : ""
  const mime = (file.type || "").toLowerCase()
  const resolvedFolder = folderId && folderId !== "all" && folderId !== "root" ? folderId : undefined
  const sizeLabel = file.size ? formatAssetByteSize(file.size) : ""

  if (["glb", "gltf", "obj", "obj3", "stl", "ply", "splat"].includes(ext)) {
    return {
      name: cleanName,
      folderId: resolvedFolder,
      category: "3d",
      subCategory: "导入模型",
      description: `3D 模型 · ${ext.toUpperCase()}${sizeLabel ? ` · ${sizeLabel}` : ""}`,
      ...(thumbnailUrl ? { thumbnailUrl } : {}),
      payload: {
        __twinNode: {
          id: "template-model",
          kind: "model",
          name: cleanName,
          visible: true,
          selectable: true,
          position: [0, 0, 0],
          rotationDeg: [0, 0, 0],
          scale: [1, 1, 1],
          props: {
            gltfUrl: uploadedUrl,
            modelUrl: uploadedUrl,
            format: ext,
          },
        },
      },
    }
  }

  if (["hdr", "dds", "ktx2"].includes(ext)) {
    return {
      name: cleanName,
      folderId: resolvedFolder,
      category: "3d",
      subCategory: ext === "hdr" ? "全景天空" : "材质贴图",
      description: `3D 环境/贴图 · ${ext.toUpperCase()}${sizeLabel ? ` · ${sizeLabel}` : ""}`,
      ...(thumbnailUrl ? { thumbnailUrl } : {}),
      payload:
        ext === "hdr"
          ? {
              __twinNode: {
                id: "template-hdr",
                kind: "panorama",
                name: cleanName,
                visible: true,
                selectable: true,
                props: { hdriUrl: uploadedUrl, "panorama-texture": uploadedUrl },
              },
            }
          : {
              textureUrl: uploadedUrl,
              format: ext,
            },
    }
  }

  if (ext === "geojson" || ext === "json") {
    return {
      name: cleanName,
      folderId: resolvedFolder,
      category: "3d",
      subCategory: "GIS 矢量",
      description: `GIS 数据 · ${ext.toUpperCase()}${sizeLabel ? ` · ${sizeLabel}` : ""}`,
      ...(thumbnailUrl ? { thumbnailUrl } : {}),
      payload: {
        __twinNode: {
          id: "template-geojson",
          kind: "gisVector",
          name: cleanName,
          visible: true,
          selectable: true,
          props: { geojsonUrl: uploadedUrl },
        },
      },
    }
  }

  const isVideo = mime.startsWith("video/") || ["mp4", "webm", "mov"].includes(ext)
  const isImage =
    mime.startsWith("image/") || ["png", "jpg", "jpeg", "webp", "gif", "svg", "avif"].includes(ext)
  const mediaKind = isVideo ? "video" : isImage ? "image" : "file"
  return {
    name: cleanName,
    folderId: resolvedFolder,
    category: "media",
    subCategory: isVideo ? "视频" : isImage ? "图片" : "媒体",
    description: `媒体素材 · ${ext ? ext.toUpperCase() : mediaKind}${sizeLabel ? ` · ${sizeLabel}` : ""}`,
    ...(thumbnailUrl || isImage ? { thumbnailUrl: thumbnailUrl ?? uploadedUrl } : {}),
    payload: {
      name: cleanName,
      category: "media",
      center: [0, 0, 0],
      size: [4.8, 1, 2.7],
      color: [0.16, 0.2, 0.26],
      media: {
        kind: mediaKind,
        srcs: [uploadedUrl],
        selectedSrc: uploadedUrl,
      },
    },
  }
}
