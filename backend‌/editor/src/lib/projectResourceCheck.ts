import { DEFAULT_BOARD_SETTINGS } from "@/lib/boardRuntimeDefaults"
import type { EditableBoard, EditableLayer } from "@/lib/editorTypes"
import type { TwinSceneDocumentFields } from "@/lib/twinSceneTypes"

export type ProjectResourceTab = "image" | "video" | "twin"
export type ProjectResourceBoardRole = "board" | "fore" | "back"
export type ProjectResourceSortProp = "resolution" | "resourceSize" | "bitRate"
export type ProjectResourceSortOrder = "descending" | "ascending" | null

export type ProjectResourceLocator =
  | { kind: "board-background"; role: ProjectResourceBoardRole; boardId: string }
  | { kind: "board-cover"; role: ProjectResourceBoardRole; boardId: string }
  | { kind: "layer-media-src"; role: ProjectResourceBoardRole; boardId: string; layerId: string; srcIndex: number }
  | { kind: "layer-media-field"; role: ProjectResourceBoardRole; boardId: string; layerId: string; field: "selectedSrc" | "backgroundSrc" }
  | { kind: "layer-cover"; role: ProjectResourceBoardRole; boardId: string; layerId: string }
  | { kind: "layer-panel-bg"; role: ProjectResourceBoardRole; boardId: string; layerId: string }
  | { kind: "chart-cover"; role: ProjectResourceBoardRole; boardId: string; layerId: string }
  | { kind: "kit-bg-image"; role: ProjectResourceBoardRole; boardId: string; layerId: string }
  | { kind: "kit-option-path"; role: ProjectResourceBoardRole; boardId: string; layerId: string; optionPath: string[]; pieceIndex?: number }
  | { kind: "twin-resource"; role: ProjectResourceBoardRole; boardId: string; layerId?: string }

export type ProjectResourceEntry = {
  id: string
  tab: ProjectResourceTab
  boardId: string
  boardName: string
  role: ProjectResourceBoardRole
  layerId?: string
  widgetName: string
  resourceName: string
  resourceUrl: string
  resolution: [number, number]
  resourceSize: number
  bitRate: number
  locator: ProjectResourceLocator
}

const IMAGE_EXTENSIONS = [".jpg", ".png", ".gif", ".jpeg", ".bmp", ".svg", ".webp", ".di", ".hdr", ".exr"]
const VIDEO_EXTENSIONS = [".mp4", ".webm", ".dv", ".mov", ".m3u8"]
const TWIN_MATERIAL_MAP_KEYS = [
  "albedoMap",
  "normalMap",
  "roughnessMap",
  "metallicMap",
  "emissiveMap",
  "aoMap",
  "opacityMap",
] as const
const TWIN_NODE_URL_KEYS = [
  "modelUrl",
  "glbUrl",
  "textureUrl",
  "imageUrl",
  "videoUrl",
  "spriteUrl",
  "iconUrl",
  "coverUrl",
] as const

export const IMAGE_REPLACE_ACCEPT = ".jpg,.png,.gif,.jpeg,.bmp,.svg,.webp,.di"
export const VIDEO_REPLACE_ACCEPT = ".mp4,.webm,.dv"

function classifyUrlMediaKind(url: string): "image" | "video" | null {
  const trimmed = url.trim().toLowerCase()
  if (!trimmed) return null
  if (trimmed.startsWith("data:video/")) return "video"
  if (trimmed.startsWith("data:image/")) return "image"
  const clean = trimmed.split(/[?#]/, 1)[0] ?? trimmed
  if (VIDEO_EXTENSIONS.some((ext) => clean.endsWith(ext))) return "video"
  if (IMAGE_EXTENSIONS.some((ext) => clean.endsWith(ext))) return "image"
  return null
}

function isResourceUrlCandidate(value: unknown): value is string {
  if (typeof value !== "string") return false
  const trimmed = value.trim()
  if (!trimmed) return false
  return (
    trimmed.startsWith("/api/project-assets/") ||
    trimmed.startsWith("/kits/") ||
    trimmed.startsWith("./kits/") ||
    trimmed.startsWith("kits/") ||
    trimmed.startsWith("http://") ||
    trimmed.startsWith("https://") ||
    trimmed.startsWith("data:image/") ||
    trimmed.startsWith("data:video/") ||
    trimmed.startsWith("blob:") ||
    classifyUrlMediaKind(trimmed) !== null
  )
}

export function extractResourceDisplayName(url: string, fallback = "未命名素材"): string {
  const trimmed = url.trim()
  if (!trimmed) return fallback
  if (trimmed.startsWith("data:")) {
    const semi = trimmed.indexOf(";")
    const mime = semi > 5 ? trimmed.slice(5, semi) : "inline"
    return fallback !== "未命名素材" ? fallback : `data:${mime}`
  }
  const withoutQuery = trimmed.split(/[?#]/, 1)[0] ?? trimmed
  const slashIdx = withoutQuery.lastIndexOf("/")
  const base = slashIdx >= 0 ? withoutQuery.slice(slashIdx + 1) : withoutQuery
  if (!base) return fallback
  const dotIdx = base.indexOf(".")
  if (dotIdx > 0 && base.toLowerCase().endsWith(".di")) {
    return base.slice(0, dotIdx)
  }
  if (dotIdx > 0 && base.toLowerCase().endsWith(".dv")) {
    return base.slice(0, dotIdx)
  }
  const lastDot = base.lastIndexOf(".")
  return lastDot > 0 ? base.slice(0, lastDot) : base
}

export function formatResourceResolution(resolution: readonly [number, number]): string {
  const w = Number.isFinite(resolution[0]) ? Math.max(0, Math.round(resolution[0])) : 0
  const h = Number.isFinite(resolution[1]) ? Math.max(0, Math.round(resolution[1])) : 0
  return `${w}*${h}`
}

export function formatResourceBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return "0B"
  const units = ["B", "KB", "MB", "GB", "TB"]
  let value = bytes
  let idx = 0
  while (value >= 1024 && idx < units.length - 1) {
    value /= 1024
    idx += 1
  }
  if (idx === 0) return `${Math.round(value)}B`
  if (idx === 1) return `${Math.round(value)}KB`
  return `${value >= 100 ? Math.round(value) : Number(value.toFixed(1))}${units[idx]}`
}

export function formatVideoBitRate(bitRate: number): string {
  if (!Number.isFinite(bitRate) || bitRate <= 0) return "0bps"
  const k = 1000
  const units = ["", "K", "M", "G", "T", "P", "E", "Z", "Y"]
  let i = 0
  while (i < units.length - 1 && bitRate / Math.pow(k, i) >= k) {
    i += 1
  }
  return `${(bitRate / Math.pow(k, i)).toFixed(0)}${units[i]}bps`
}

export function sortProjectResources(
  entries: readonly ProjectResourceEntry[],
  prop: ProjectResourceSortProp,
  order: ProjectResourceSortOrder,
): ProjectResourceEntry[] {
  if (!order) return entries.slice()
  const dir = order === "ascending" ? 1 : -1
  return entries.slice().sort((a, b) => {
    let diff = 0
    if (prop === "resolution") {
      diff = a.resolution[0] === b.resolution[0]
        ? a.resolution[1] - b.resolution[1]
        : a.resolution[0] - b.resolution[0]
    } else if (prop === "resourceSize") {
      diff = a.resourceSize - b.resourceSize
    } else {
      diff = a.bitRate - b.bitRate
    }
    return diff * dir
  })
}

export function collectProjectResources(
  boards: readonly EditableBoard[],
  foreboard?: EditableBoard | null,
  backboard?: EditableBoard | null,
): ProjectResourceEntry[] {
  const entries: ProjectResourceEntry[] = []
  let seq = 0
  const nextId = () => `proj-res-${++seq}`

  const pushEntry = (
    tab: ProjectResourceTab,
    board: EditableBoard,
    role: ProjectResourceBoardRole,
    widgetName: string,
    resourceUrl: string,
    locator: ProjectResourceLocator,
    layerId?: string,
    fallbackName?: string,
  ) => {
    const url = resourceUrl.trim()
    if (!url) return
    entries.push({
      id: nextId(),
      tab,
      boardId: board.id,
      boardName: board.name,
      role,
      ...(layerId ? { layerId } : {}),
      widgetName,
      resourceName: extractResourceDisplayName(url, fallbackName),
      resourceUrl: url,
      resolution: [0, 0],
      resourceSize: 0,
      bitRate: 0,
      locator,
    })
  }

  const scanOptionRecord = (
    node: unknown,
    board: EditableBoard,
    role: ProjectResourceBoardRole,
    layer: EditableLayer,
    path: string[],
    pieceIndex: number | undefined,
    visited: Set<string>,
  ) => {
    if (!node || typeof node !== "object") return
    if (Array.isArray(node)) {
      node.forEach((item, idx) => {
        scanOptionRecord(item, board, role, layer, [...path, String(idx)], pieceIndex, visited)
      })
      return
    }
    const rec = node as Record<string, unknown>
    const widgetName = layer.name?.trim() || layer.id
    if (rec.__opt_type === "file" && typeof rec.relativePath === "string" && rec.relativePath.trim()) {
      const rel = rec.relativePath.trim()
      const kind = classifyUrlMediaKind(rel)
      if (kind) {
        const key = `${layer.id}:opt:${pieceIndex ?? "root"}:${rel}`
        if (!visited.has(key)) {
          visited.add(key)
          pushEntry(
            kind,
            board,
            role,
            widgetName,
            rel,
            {
              kind: "kit-option-path",
              role,
              boardId: board.id,
              layerId: layer.id,
              optionPath: path,
              ...(pieceIndex !== undefined ? { pieceIndex } : {}),
            },
            layer.id,
          )
        }
      }
      return
    }
    for (const [k, v] of Object.entries(rec)) {
      if (typeof v === "string") {
        const kind = classifyUrlMediaKind(v)
        if (kind && isResourceUrlCandidate(v)) {
          const key = `${layer.id}:opt:${pieceIndex ?? "root"}:${path.join(".")}.${k}:${v}`
          if (!visited.has(key)) {
            visited.add(key)
            pushEntry(
              kind,
              board,
              role,
              widgetName,
              v,
              {
                kind: "kit-option-path",
                role,
                boardId: board.id,
                layerId: layer.id,
                optionPath: [...path, k],
                ...(pieceIndex !== undefined ? { pieceIndex } : {}),
              },
              layer.id,
            )
          }
        }
      } else if (v && typeof v === "object") {
        scanOptionRecord(v, board, role, layer, [...path, k], pieceIndex, visited)
      }
    }
  }

  const scanTwinDoc = (
    twinDoc: TwinSceneDocumentFields | null | undefined,
    board: EditableBoard,
    role: ProjectResourceBoardRole,
    ownerLayerId: string | undefined,
    visited: Set<string>,
  ) => {
    if (!twinDoc) return
    const pushTwin = (widgetName: string, url: unknown, fallback?: string) => {
      if (typeof url !== "string" || !url.trim()) return
      const trimmed = url.trim()
      const key = `${board.id}:${ownerLayerId ?? "board"}:twin:${widgetName}:${trimmed}`
      if (visited.has(key)) return
      visited.add(key)
      pushEntry(
        "twin",
        board,
        role,
        widgetName,
        trimmed,
        {
          kind: "twin-resource",
          role,
          boardId: board.id,
          ...(ownerLayerId ? { layerId: ownerLayerId } : {}),
        },
        ownerLayerId,
        fallback,
      )
    }

    const sky = twinDoc.sky as Record<string, unknown> | undefined
    if (sky) {
      for (const k of ["panoramaUrl", "textureUrl", "hdrUrl", "iblUrl", "envMapUrl", "customSkyUrl"]) {
        pushTwin("场景", sky[k])
      }
    }
    const sceneSettings = twinDoc.sceneSettings as Record<string, unknown> | undefined
    if (sceneSettings) {
      for (const k of ["iblUrl", "envMapUrl", "backgroundUrl", "skyboxUrl"]) {
        pushTwin("场景", sceneSettings[k])
      }
    }
    for (const mat of twinDoc.materials ?? []) {
      const matRec = mat as unknown as Record<string, unknown>
      const matName = (typeof matRec.name === "string" && matRec.name.trim()) ? matRec.name.trim() : "材质"
      for (const key of TWIN_MATERIAL_MAP_KEYS) {
        pushTwin(matName, matRec[key], `${matName}-${key}`)
      }
    }
    for (const node of twinDoc.nodes ?? []) {
      const props = node.props ?? {}
      const nodeLabel = node.name?.trim() || node.id
      for (const key of TWIN_NODE_URL_KEYS) {
        pushTwin(nodeLabel, props[key], nodeLabel)
      }
      if (typeof props.assetUrl === "string") {
        pushTwin(nodeLabel, props.assetUrl, nodeLabel)
      }
    }
  }

  const boardItems: Array<{ board: EditableBoard; role: ProjectResourceBoardRole }> = [
    ...boards.map((b) => ({ board: b, role: "board" as const })),
    ...(foreboard ? [{ board: foreboard, role: "fore" as const }] : []),
    ...(backboard ? [{ board: backboard, role: "back" as const }] : []),
  ]

  for (const { board, role } of boardItems) {
    const visited = new Set<string>()
    const bgUrl = board.settings?.backgroundMediaUrl?.trim() ?? ""
    if (bgUrl) {
      const bgKind = classifyUrlMediaKind(bgUrl) === "video" ? "video" : "image"
      pushEntry(
        bgKind,
        board,
        role,
        "-",
        bgUrl,
        { kind: "board-background", role, boardId: board.id },
        undefined,
        "看板背景",
      )
    }

    const coverUrl = board.settings?.coverDataUrl?.trim() ?? ""
    if (coverUrl) {
      pushEntry(
        "image",
        board,
        role,
        "-",
        coverUrl,
        { kind: "board-cover", role, boardId: board.id },
        undefined,
        "看板封面",
      )
    }

    if (board.scene.view === "scene") {
      scanTwinDoc(board.scene, board, role, undefined, visited)
    }

    for (const layer of board.scene.cuboids) {
      const widgetName = layer.name?.trim() || layer.id
      if (layer.media) {
        const isVideoKind = layer.media.kind === "video" || layer.media.kind === "carouselVideo"
        const srcs = Array.isArray(layer.media.srcs) ? layer.media.srcs : []
        srcs.forEach((raw, idx) => {
          if (typeof raw !== "string" || !raw.trim()) return
          const kind = isVideoKind || classifyUrlMediaKind(raw) === "video" ? "video" : "image"
          pushEntry(
            kind,
            board,
            role,
            widgetName,
            raw,
            { kind: "layer-media-src", role, boardId: board.id, layerId: layer.id, srcIndex: idx },
            layer.id,
          )
        })
        if (layer.media.selectedSrc && layer.media.selectedSrc.trim() && !srcs.includes(layer.media.selectedSrc)) {
          const kind = isVideoKind || classifyUrlMediaKind(layer.media.selectedSrc) === "video" ? "video" : "image"
          pushEntry(
            kind,
            board,
            role,
            widgetName,
            layer.media.selectedSrc,
            { kind: "layer-media-field", role, boardId: board.id, layerId: layer.id, field: "selectedSrc" },
            layer.id,
          )
        }
        if (layer.media.backgroundSrc && layer.media.backgroundSrc.trim()) {
          const kind = classifyUrlMediaKind(layer.media.backgroundSrc) === "video" ? "video" : "image"
          pushEntry(
            kind,
            board,
            role,
            widgetName,
            layer.media.backgroundSrc,
            { kind: "layer-media-field", role, boardId: board.id, layerId: layer.id, field: "backgroundSrc" },
            layer.id,
          )
        }
      }

      const layerCover = (layer.widgetConfig?.coverDataUrl ?? layer.coverDataUrl ?? "").trim()
      if (layerCover) {
        pushEntry(
          "image",
          board,
          role,
          widgetName,
          layerCover,
          { kind: "layer-cover", role, boardId: board.id, layerId: layer.id },
          layer.id,
          "组件封面",
        )
      }

      const panelBg = typeof layer.panelBackgroundImage === "string"
        ? layer.panelBackgroundImage.trim()
        : ""
      if (panelBg) {
        pushEntry(
          "image",
          board,
          role,
          widgetName,
          panelBg,
          { kind: "layer-panel-bg", role, boardId: board.id, layerId: layer.id },
          layer.id,
          "面板背景",
        )
      }

      const chartData = layer.chart?.data as Record<string, unknown> | undefined
      const chartOpts = chartData?.chart as Record<string, unknown> | undefined
      const chartCover = typeof chartOpts?.coverDataUrl === "string" ? chartOpts.coverDataUrl.trim() : ""
      if (chartCover && chartCover !== layerCover) {
        pushEntry(
          "image",
          board,
          role,
          widgetName,
          chartCover,
          { kind: "chart-cover", role, boardId: board.id, layerId: layer.id },
          layer.id,
          "图表封面",
        )
      }

      if (layer.kit) {
        if (typeof layer.kit.bgImage === "string" && layer.kit.bgImage.trim()) {
          pushEntry(
            "image",
            board,
            role,
            widgetName,
            layer.kit.bgImage,
            { kind: "kit-bg-image", role, boardId: board.id, layerId: layer.id },
            layer.id,
          )
        }
        if (layer.kit.source?.options) {
          scanOptionRecord(layer.kit.source.options, board, role, layer, [], undefined, visited)
        }
        if (Array.isArray(layer.kit.source?.pieces)) {
          layer.kit.source.pieces.forEach((piece, pIdx) => {
            if (piece?.options) {
              scanOptionRecord(piece.options, board, role, layer, [], pIdx, visited)
            }
          })
        }
      }

      if (layer.twinScene) {
        scanTwinDoc(layer.twinScene, board, role, layer.id, visited)
        for (const nested of layer.twinScene.cuboids ?? []) {
          if (nested.twinScene) {
            scanTwinDoc(nested.twinScene, board, role, layer.id, visited)
          }
          const nestedCover = (nested.widgetConfig?.coverDataUrl ?? nested.coverDataUrl ?? "").trim()
          if (nestedCover) {
            pushEntry(
              "twin",
              board,
              role,
              nested.name?.trim() || nested.id,
              nestedCover,
              { kind: "twin-resource", role, boardId: board.id, layerId: layer.id },
              layer.id,
              "组件封面",
            )
          }
        }
      }
    }
  }

  return entries
}

function setNestedValue(target: unknown, path: readonly string[], nextUrl: string): boolean {
  if (!target || typeof target !== "object" || path.length === 0) return false
  let cursor = target as Record<string, unknown>
  for (let i = 0; i < path.length - 1; i += 1) {
    const key = path[i]!
    const next = cursor[key]
    if (!next || typeof next !== "object") return false
    cursor = next as Record<string, unknown>
  }
  const leafKey = path[path.length - 1]!
  const prev = cursor[leafKey]
  if (prev && typeof prev === "object" && (prev as Record<string, unknown>).__opt_type === "file") {
    cursor[leafKey] = { ...(prev as Record<string, unknown>), relativePath: nextUrl }
    return true
  }
  if (typeof prev === "string") {
    cursor[leafKey] = nextUrl
    return true
  }
  return false
}

export function replaceProjectResourceInBoards(
  boards: readonly EditableBoard[],
  foreboard: EditableBoard | null | undefined,
  backboard: EditableBoard | null | undefined,
  locator: ProjectResourceLocator,
  nextUrl: string,
): {
  boards: EditableBoard[]
  foreboard: EditableBoard | null
  backboard: EditableBoard | null
  replaced: boolean
} {
  let replaced = false
  const patchBoard = (board: EditableBoard): EditableBoard => {
    if (board.id !== locator.boardId) return board
    if (locator.kind === "board-background") {
      replaced = true
      return {
        ...board,
        settings: { ...DEFAULT_BOARD_SETTINGS, ...board.settings, backgroundMediaUrl: nextUrl },
      }
    }
    if (locator.kind === "board-cover") {
      replaced = true
      return {
        ...board,
        settings: { ...DEFAULT_BOARD_SETTINGS, ...board.settings, coverDataUrl: nextUrl },
      }
    }
    if (!("layerId" in locator) || !locator.layerId) return board
    const nextCuboids = board.scene.cuboids.map((layer) => {
      if (layer.id !== locator.layerId) return layer
      switch (locator.kind) {
        case "layer-media-src": {
          if (!layer.media || !Array.isArray(layer.media.srcs)) return layer
          const oldUrl = layer.media.srcs[locator.srcIndex]
          if (oldUrl === undefined) return layer
          const nextSrcs = layer.media.srcs.slice()
          nextSrcs[locator.srcIndex] = nextUrl
          replaced = true
          return {
            ...layer,
            media: {
              ...layer.media,
              srcs: nextSrcs,
              ...(layer.media.selectedSrc === oldUrl ? { selectedSrc: nextUrl } : {}),
            },
          }
        }
        case "layer-media-field": {
          if (!layer.media) return layer
          replaced = true
          return {
            ...layer,
            media: {
              ...layer.media,
              [locator.field]: nextUrl,
            },
          }
        }
        case "layer-cover": {
          replaced = true
          return {
            ...layer,
            coverDataUrl: nextUrl,
            widgetConfig: { ...layer.widgetConfig, coverDataUrl: nextUrl },
          }
        }
        case "layer-panel-bg": {
          replaced = true
          return {
            ...layer,
            panelBackgroundImage: nextUrl,
          }
        }
        case "chart-cover": {
          if (!layer.chart) return layer
          replaced = true
          const chartData = (layer.chart.data ?? {}) as Record<string, unknown>
          const prevChart = (chartData.chart ?? {}) as Record<string, unknown>
          return {
            ...layer,
            chart: {
              ...layer.chart,
              data: {
                ...chartData,
                chart: { ...prevChart, coverDataUrl: nextUrl },
              },
            },
          }
        }
        case "kit-bg-image": {
          if (!layer.kit) return layer
          replaced = true
          return { ...layer, kit: { ...layer.kit, bgImage: nextUrl } }
        }
        case "kit-option-path": {
          if (!layer.kit?.source) return layer
          const clonedSource = structuredClone(layer.kit.source)
          const targetObj =
            locator.pieceIndex !== undefined
              ? clonedSource.pieces?.[locator.pieceIndex]?.options
              : clonedSource.options
          if (setNestedValue(targetObj, locator.optionPath, nextUrl)) {
            replaced = true
            return { ...layer, kit: { ...layer.kit, source: clonedSource } }
          }
          return layer
        }
        default:
          return layer
      }
    })
    return replaced ? { ...board, scene: { ...board.scene, cuboids: nextCuboids } } : board
  }

  return {
    boards: locator.role === "board" ? boards.map(patchBoard) : boards.slice(),
    foreboard: foreboard ? (locator.role === "fore" ? patchBoard(foreboard) : foreboard) : null,
    backboard: backboard ? (locator.role === "back" ? patchBoard(backboard) : backboard) : null,
    replaced,
  }
}

function estimateDataUrlBytes(url: string): number {
  const comma = url.indexOf(",")
  if (comma < 0) return 0
  const meta = url.slice(0, comma).toLowerCase()
  const payload = url.slice(comma + 1)
  if (meta.includes(";base64")) {
    const padding = payload.endsWith("==") ? 2 : payload.endsWith("=") ? 1 : 0
    return Math.max(0, Math.floor((payload.length * 3) / 4) - padding)
  }
  return new TextEncoder().encode(payload).length
}

async function readResourceByteSize(url: string, signal?: AbortSignal): Promise<number> {
  if (url.startsWith("data:")) return estimateDataUrlBytes(url)
  if (typeof fetch !== "function") return 0
  try {
    const resp = await fetch(url, { method: "HEAD", signal })
    const rawLen = resp.headers.get("content-length")
    const parsed = rawLen ? Number.parseInt(rawLen, 10) : 0
    return Number.isFinite(parsed) && parsed > 0 ? parsed : 0
  } catch {
    return 0
  }
}

function probeImageDimensions(url: string): Promise<[number, number]> {
  if (typeof Image === "undefined") return Promise.resolve([0, 0])
  return new Promise((resolve) => {
    const img = new Image()
    let settled = false
    const done = (dims: [number, number]) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      resolve(dims)
    }
    const timer = setTimeout(() => done([0, 0]), 4000)
    img.onload = () => done([img.naturalWidth || 0, img.naturalHeight || 0])
    img.onerror = () => done([0, 0])
    img.src = url
  })
}

function probeVideoMetadata(url: string, size: number): Promise<{ resolution: [number, number]; bitRate: number }> {
  if (typeof document === "undefined") return Promise.resolve({ resolution: [0, 0], bitRate: 0 })
  return new Promise((resolve) => {
    const video = document.createElement("video")
    video.preload = "metadata"
    let settled = false
    const done = (result: { resolution: [number, number]; bitRate: number }) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      video.removeAttribute("src")
      resolve(result)
    }
    const timer = setTimeout(() => done({ resolution: [0, 0], bitRate: 0 }), 5000)
    video.onloadedmetadata = () => {
      const bitRate =
        size > 0 && Number.isFinite(video.duration) && video.duration > 0
          ? Math.round((size * 8) / video.duration)
          : 0
      done({ resolution: [video.videoWidth || 0, video.videoHeight || 0], bitRate })
    }
    video.onerror = () => done({ resolution: [0, 0], bitRate: 0 })
    video.src = url
  })
}

export async function probeProjectResourceMetadata(
  entry: ProjectResourceEntry,
  signal?: AbortSignal,
): Promise<{ resolution: [number, number]; resourceSize: number; bitRate: number }> {
  const url = entry.resourceUrl
  const size = await readResourceByteSize(url, signal)
  if (signal?.aborted) return { resolution: [0, 0], resourceSize: size, bitRate: 0 }
  const kind = entry.tab === "video" ? "video" : entry.tab === "image" ? "image" : classifyUrlMediaKind(url)
  if (kind === "video") {
    const meta = await probeVideoMetadata(url, size)
    return { resolution: meta.resolution, resourceSize: size, bitRate: meta.bitRate }
  }
  if (kind === "image") {
    const resolution = await probeImageDimensions(url)
    return { resolution, resourceSize: size, bitRate: 0 }
  }
  return { resolution: [0, 0], resourceSize: size, bitRate: 0 }
}
