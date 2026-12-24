import { ByteBuffer } from "flatbuffers"
import { resolvePublishedChartTexture } from "@/charts/bubbleAssets"
import type { DataConditionDef, DataSourceDef, ProjectSettings } from "@/lib/api"
import { isBinaryAssetUrl } from "@/lib/canvasImages"
import type { EditorStateItem, InteractionRule } from "@/lib/editorTypes"
import {
  CloudRenderQuality,
  DeploymentAccessMode,
  DeploymentSettings,
  DeploymentSyncMode,
  DeploymentValidityMode,
  PublishedProject,
  RuntimeKind,
  type RuntimeValue,
} from "@/lib/generated/published-project/published_project"
import type { ProjectBoard, Scene } from "@/lib/projects"
import type { CanvasWire } from "@/lib/twinRenderer"
import { decodeCanvasDocumentToBoard } from "@/lib/twinSceneWire"
import { upgradeProjectTwinScenes } from "@/lib/twinSceneMigration"
import { registerPublishedProjectDecoder } from "@/lib/publishedProjectRegistry"

export const FLATBUFFERS_CONTENT_TYPE = "application/x-flatbuffers"
export const BINARY_ASSET_KEY_PREFIX = "__bin__::"
const MAX_RUNTIME_DEPTH = 56
const MAX_RUNTIME_NODES = 250_000

export type DeploymentSettingsConfig = {
  watermarkEnabled?: boolean
  watermarkText?: string
  expiresAtMs?: number
  oemTitle?: string
  oemNavIcon?: string
  oemLoadingLogo?: string
  oemLoginBg?: string
  showToolbar?: boolean
  syncMode?: "realtime" | "manual"
  accessMode?: "directAndIframe" | "directOnly" | "iframeWhitelist"
  iframeWhitelist?: string[]
  guestMode?: boolean
  guestPasswordRequired?: boolean
  guestPassword?: string
  mobileScale?: boolean
  customSlug?: string
  cloudRenderEnabled?: boolean
  cloudMaxConcurrency?: number
  cloudOverflowUrl?: string
  stunTurnUrls?: string[]
  editLocked?: boolean
  projectCode?: string
  validityMode?: "permanent" | "customExpiry"
  cloudQuality?: "auto" | "high" | "balanced" | "fluency"
  cloudResolution?: string
  cloudAspect?: string
  appControlEnabled?: boolean
}

export type PublishedAssetRefInfo = {
  key: string
  url: string
  mimeType?: string
  byteLen?: number
  sha256?: string
}

export type PublishedProjectPayload = {
  id?: string
  projectId?: string
  publishedSlug?: string | null
  publishedRevision?: string | null
  exportedAtMs?: number
  name: string
  scene?: Scene | null
  boards?: ProjectBoard[]
  wires?: ReadonlyMap<string, CanvasWire>
  activeBoardId?: string
  dataSources?: DataSourceDef[]
  dataConditions?: DataConditionDef[]
  interactions?: InteractionRule[]
  states?: EditorStateItem[]
  projectSettings?: ProjectSettings
  deployment?: DeploymentSettingsConfig
  assets?: PublishedAssetRefInfo[]
}

export function canonicalTextureUrl(url: string): string {
  const trimmed = url.trim()
  if (trimmed.startsWith("./kits/")) return trimmed.slice(1)
  if (trimmed.startsWith("kits/")) return `/${trimmed}`
  return trimmed
}

export function decodeDeploymentSettings(raw: DeploymentSettings): DeploymentSettingsConfig {
  const whitelist: string[] = []
  for (let i = 0; i < raw.iframeWhitelistLength(); i += 1) {
    const s = raw.iframeWhitelist(i)
    if (s !== null) whitelist.push(s)
  }
  const iceUrls: string[] = []
  for (let i = 0; i < raw.stunTurnUrlsLength(); i += 1) {
    const s = raw.stunTurnUrls(i)
    if (s !== null) iceUrls.push(s)
  }
  const expiresAtMs = Number(raw.expiresAtMs())
  const cloudQuality =
    raw.cloudQuality() === CloudRenderQuality.High
      ? "high"
      : raw.cloudQuality() === CloudRenderQuality.Balanced
        ? "balanced"
        : raw.cloudQuality() === CloudRenderQuality.Fluency
          ? "fluency"
          : "auto"
  const validityMode =
    raw.validityMode() === DeploymentValidityMode.CustomExpiry || expiresAtMs > 0
      ? "customExpiry"
      : "permanent"
  return {
    watermarkEnabled: raw.watermarkEnabled(),
    ...(raw.watermarkText() ? { watermarkText: raw.watermarkText()! } : {}),
    ...(expiresAtMs > 0 ? { expiresAtMs } : {}),
    ...(raw.oemTitle() ? { oemTitle: raw.oemTitle()! } : {}),
    ...(raw.oemNavIcon() ? { oemNavIcon: raw.oemNavIcon()! } : {}),
    ...(raw.oemLoadingLogo() ? { oemLoadingLogo: raw.oemLoadingLogo()! } : {}),
    ...(raw.oemLoginBg() ? { oemLoginBg: raw.oemLoginBg()! } : {}),
    showToolbar: raw.showToolbar(),
    syncMode: raw.syncMode() === DeploymentSyncMode.Manual ? "manual" : "realtime",
    accessMode:
      raw.accessMode() === DeploymentAccessMode.DirectOnly
        ? "directOnly"
        : raw.accessMode() === DeploymentAccessMode.IframeWhitelist
          ? "iframeWhitelist"
          : "directAndIframe",
    ...(whitelist.length > 0 ? { iframeWhitelist: whitelist } : {}),
    guestMode: raw.guestMode(),
    guestPasswordRequired: raw.guestPasswordRequired(),
    ...(raw.guestPassword() ? { guestPassword: raw.guestPassword()! } : {}),
    mobileScale: raw.mobileScale(),
    ...(raw.customSlug() ? { customSlug: raw.customSlug()! } : {}),
    cloudRenderEnabled: raw.cloudRenderEnabled(),
    cloudMaxConcurrency: raw.cloudMaxConcurrency(),
    ...(raw.cloudOverflowUrl() ? { cloudOverflowUrl: raw.cloudOverflowUrl()! } : {}),
    ...(iceUrls.length > 0 ? { stunTurnUrls: iceUrls } : {}),
    editLocked: raw.editLocked(),
    ...(raw.projectCode() ? { projectCode: raw.projectCode()! } : {}),
    validityMode,
    cloudQuality,
    ...(raw.cloudResolution() ? { cloudResolution: raw.cloudResolution()! } : {}),
    ...(raw.cloudAspect() ? { cloudAspect: raw.cloudAspect()! } : {}),
  }
}

function assertDtpjFraming(bytes: Uint8Array): ByteBuffer {
  if (bytes.byteLength < 12) {
    throw new Error("发布快照格式不正确。")
  }
  const buffer = new ByteBuffer(bytes)
  if (!PublishedProject.bufferHasIdentifier(buffer)) {
    throw new Error("发布快照格式不正确。")
  }
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  const rootOffset = view.getUint32(0, true)
  if (rootOffset < 8 || rootOffset + 4 > bytes.byteLength) {
    throw new Error("发布快照 FlatBuffers 数据已截断或损坏。")
  }
  const vtableRel = view.getInt32(rootOffset, true)
  const vtablePos = rootOffset - vtableRel
  if (vtablePos < 8 || vtablePos + 4 > bytes.byteLength) {
    throw new Error("发布快照 FlatBuffers 数据已截断或损坏。")
  }
  const vtableByteLen = view.getUint16(vtablePos, true)
  const tableByteLen = view.getUint16(vtablePos + 2, true)
  if (
    vtableByteLen < 4 ||
    vtableByteLen % 2 !== 0 ||
    vtablePos + vtableByteLen > bytes.byteLength ||
    tableByteLen < 4 ||
    rootOffset + tableByteLen > bytes.byteLength
  ) {
    throw new Error("发布快照 FlatBuffers 数据已截断或损坏。")
  }
  return buffer
}

export function decodePublishedProject(bytes: ArrayBuffer): PublishedProjectPayload {
  const rawBytes = new Uint8Array(bytes)
  const buffer = assertDtpjFraming(rawBytes)
  try {
    const project = PublishedProject.getRootAsPublishedProject(buffer)
    const name = project.name()
    const boardCount = project.boardsLength()
    if (!name || !boardCount) {
      throw new Error("发布快照缺少看板数据。")
    }
    const hasRuntime = project.runtimeLength() === boardCount
    const runtimeBudget = { nodes: 0 }

    const wires = new Map<string, CanvasWire>()
    const boards: ProjectBoard[] = Array.from({ length: boardCount }, (_, index) => {
      const board = project.boards(index)
      const id = board?.id()
      const boardName = board?.name()
      const snapshot = board?.canvasSnapshotArray()
      if (!board || !id || !boardName || !snapshot) {
        throw new Error("发布快照中的看板不完整。")
      }

      const decodedBoard = decodeCanvasDocumentToBoard(snapshot)
      let scene: Scene
      if (hasRuntime) {
        const rawScene = decodeRuntimeValue(project.runtime(index), 0, runtimeBudget) as
          | (Scene & Record<string, unknown>)
          | null
        if (
          !rawScene ||
          typeof rawScene !== "object" ||
          (!Array.isArray(rawScene.cuboids) && !Array.isArray(rawScene.nodes))
        ) {
          throw new Error("发布快照中的看板不完整。")
        }
        let mergedScene: Scene
        if (rawScene.__dtcdRuntimeStub === true) {
          if (!decodedBoard) {
            throw new Error("发布快照中的 DTCD 画布数据无效。")
          }
          const {
            __dtcdRuntimeStub: _stub,
            cuboids: stubCuboids,
            view: _stubView,
            layerInteractions: stubLayerInteractions,
            ...overlay
          } = rawScene
          void _stub
          void _stubView
          const baseScene = decodedBoard.scene as Scene & Record<string, unknown>
          const baseSettings =
            baseScene.projectSettings &&
            typeof baseScene.projectSettings === "object" &&
            !Array.isArray(baseScene.projectSettings)
              ? (baseScene.projectSettings as Record<string, unknown>)
              : undefined
          const overlaySettings =
            overlay.projectSettings &&
            typeof overlay.projectSettings === "object" &&
            !Array.isArray(overlay.projectSettings)
              ? (overlay.projectSettings as Record<string, unknown>)
              : undefined
          const resolvedCuboids =
            Array.isArray(stubCuboids) && stubCuboids.length > 0
              ? stubCuboids
              : decodedBoard.scene.cuboids
          const interactionsMap =
            stubLayerInteractions &&
            typeof stubLayerInteractions === "object" &&
            !Array.isArray(stubLayerInteractions)
              ? (stubLayerInteractions as Record<string, unknown>)
              : undefined
          const mergedCuboids =
            interactionsMap && Array.isArray(resolvedCuboids)
              ? resolvedCuboids.map((cuboid) => {
                  const id = cuboid && typeof cuboid === "object" ? (cuboid as { id?: unknown }).id : undefined
                  const extra = typeof id === "string" ? interactionsMap[id] : undefined
                  if (!Array.isArray(extra) || extra.length === 0) return cuboid
                  const existing = Array.isArray((cuboid as { interactions?: unknown }).interactions)
                    ? ((cuboid as { interactions: unknown[] }).interactions)
                    : []
                  return {
                    ...cuboid,
                    interactions: existing.length > 0 ? existing : extra,
                  }
                })
              : resolvedCuboids
          mergedScene = {
            ...decodedBoard.scene,
            ...overlay,
            ...(Array.isArray(mergedCuboids) ? { cuboids: mergedCuboids } : {}),
            ...(baseSettings || overlaySettings
              ? { projectSettings: { ...baseSettings, ...overlaySettings } }
              : {}),
          } as Scene
        } else {
          mergedScene = Array.isArray(rawScene.cuboids) ? rawScene : { ...rawScene, cuboids: [] }
        }
        scene = upgradeProjectTwinScenes(mergedScene, decodedBoard?.scene)
      } else {
        if (!decodedBoard) {
          throw new Error("发布快照中的 DTCD 画布数据无效。")
        }
        scene = decodedBoard.scene
      }

      const mediaUrls = new Map<string, string>()
      const binaryAssetUrls = new Map<string, string>()
      for (let i = 0; i < board.texturesLength(); i++) {
        const texture = board.textures(i)
        const key = texture?.key()
        const url = texture?.url()
        if (!key || !url) continue
        if (key.startsWith(BINARY_ASSET_KEY_PREFIX)) {
          const origKey = key.slice(BINARY_ASSET_KEY_PREFIX.length)
          if (origKey) binaryAssetUrls.set(origKey, canonicalTextureUrl(url))
        } else {
          const resolved = canonicalTextureUrl(resolvePublishedChartTexture(key, url))
          if (isBinaryAssetUrl(resolved, { allowOctetStream: true })) {
            binaryAssetUrls.set(key, resolved)
          } else {
            mediaUrls.set(key, resolved)
          }
        }
      }
      wires.set(id, {
        snapshot,
        mediaUrls,
        ...(binaryAssetUrls.size > 0 ? { binaryAssetUrls } : {}),
      })
      return { id, name: boardName, scene }
    })

    const rawDeployment = project.deployment()
    const deployment = rawDeployment ? decodeDeploymentSettings(rawDeployment) : undefined
    const assets: PublishedAssetRefInfo[] = []
    for (let i = 0; i < project.assetsLength(); i += 1) {
      const a = project.assets(i)
      if (!a) continue
      assets.push({
        key: a.key() ?? "",
        url: a.url() ?? "",
        ...(a.mimeType() ? { mimeType: a.mimeType()! } : {}),
        byteLen: Number(a.byteLen()),
        ...(a.sha256() ? { sha256: a.sha256()! } : {}),
      })
    }

    const homeScene = boards[0]?.scene as (Scene & Record<string, unknown>) | undefined
    const exportedAtMs = Number(project.exportedAtMs())
    return {
      name,
      ...(project.projectId() ? { projectId: project.projectId()! } : {}),
      ...(project.publishedSlug() ? { publishedSlug: project.publishedSlug() } : {}),
      ...(project.publishedRevision() ? { publishedRevision: project.publishedRevision() } : {}),
      ...(exportedAtMs > 0 ? { exportedAtMs } : {}),
      boards,
      wires,
      ...(deployment ? { deployment } : {}),
      ...(assets.length > 0 ? { assets } : {}),
      ...(typeof homeScene?.activeBoardId === "string" && {
        activeBoardId: homeScene.activeBoardId,
      }),
      ...(Array.isArray(homeScene?.dataSources) && {
        dataSources: homeScene.dataSources as DataSourceDef[],
      }),
      ...(Array.isArray(homeScene?.dataConditions) && {
        dataConditions: homeScene.dataConditions as DataConditionDef[],
      }),
      ...(Array.isArray(homeScene?.interactions) && {
        interactions: homeScene.interactions as InteractionRule[],
      }),
      ...(Array.isArray(homeScene?.states) && {
        states: homeScene.states as EditorStateItem[],
      }),
      ...(homeScene?.projectSettings &&
      typeof homeScene.projectSettings === "object" &&
      !Array.isArray(homeScene.projectSettings)
        ? { projectSettings: homeScene.projectSettings as ProjectSettings }
        : {}),
    }
  } catch (err) {
    if (err instanceof RangeError) {
      throw new Error("发布快照 FlatBuffers 数据已截断或损坏。")
    }
    throw err
  }
}

function decodeRuntimeValue(
  value: RuntimeValue | null,
  depth = 0,
  budget: { nodes: number } = { nodes: 0 },
): unknown {
  if (depth > MAX_RUNTIME_DEPTH) {
    throw new Error(`发布快照运行时数据嵌套深度超过上限 (${MAX_RUNTIME_DEPTH})。`)
  }
  budget.nodes += 1
  if (budget.nodes > MAX_RUNTIME_NODES) {
    throw new Error(`发布快照运行时数据节点数量超过上限 (${MAX_RUNTIME_NODES})。`)
  }
  if (!value) throw new Error("发布快照缺少运行时数据。")
  switch (value.kind()) {
    case RuntimeKind.Null:
      return null
    case RuntimeKind.Boolean:
      return value.boolean()
    case RuntimeKind.Number:
      return value.number()
    case RuntimeKind.Text:
      return value.text() ?? ""
    case RuntimeKind.List:
      return Array.from({ length: value.itemsLength() }, (_, index) =>
        decodeRuntimeValue(value.items(index), depth + 1, budget),
      )
    case RuntimeKind.Fields:
      return Object.fromEntries(
        Array.from({ length: value.fieldsLength() }, (_, index) => {
          const field = value.fields(index)
          const name = field?.name()
          if (!field || name === null || name === undefined) {
            throw new Error("发布快照中的字段不完整。")
          }
          return [name, decodeRuntimeValue(field.value(), depth + 1, budget)]
        }),
      )
    default:
      throw new Error("发布快照的数据类型不正确。")
  }
}

registerPublishedProjectDecoder(decodePublishedProject)
