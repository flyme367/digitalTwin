import { Builder } from "flatbuffers"
import type { DataConditionDef, DataSourceDef, ProjectSaveExtras, ProjectSettings } from "@/lib/api"
import { normalizeSceneCharts } from "@/lib/chartDocuments"
import { DEFAULT_BOARD_SETTINGS } from "@/lib/boardRuntimeDefaults"
import type { EditorStateItem, InteractionRule } from "@/lib/editorTypes"
import {
  CloudRenderQuality,
  DeploymentAccessMode,
  DeploymentSettings,
  DeploymentSyncMode,
  DeploymentValidityMode,
  PublishedAssetRef,
  PublishedBoard,
  PublishedProject,
  RuntimeField,
  RuntimeKind,
  RuntimeValue,
  TextureAsset,
} from "@/lib/generated/published-project/published_project"
import type { Cuboid, Project, ProjectBoard, Scene } from "@/lib/projects"
import { sanitizeCssColorOrGradient } from "@/lib/cssPaint"
import { kitFileUrl } from "@/kits/runtime"
import { serializeCanvasDocument, type TwinDocumentInput } from "@/lib/twinRenderer"
import { upgradeProjectTwinScenes } from "@/lib/twinSceneMigration"
import {
  BINARY_ASSET_KEY_PREFIX,
  FLATBUFFERS_CONTENT_TYPE,
  canonicalTextureUrl,
  decodeDeploymentSettings,
  decodePublishedProject,
  type DeploymentSettingsConfig,
  type PublishedAssetRefInfo,
  type PublishedProjectPayload,
} from "@/lib/publishedProjectDecoder"

export {
  FLATBUFFERS_CONTENT_TYPE,
  decodeDeploymentSettings,
  decodePublishedProject,
  type DeploymentSettingsConfig,
  type PublishedAssetRefInfo,
  type PublishedProjectPayload,
}

const MAX_RUNTIME_DEPTH = 56
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

export type PublishedProjectCompileInput = Project &
  Partial<ProjectSaveExtras> & {
    settings?: ProjectSettings | null
    mode?: "editor" | "published"
    exportedAtMs?: number
    publishedRevision?: string | null
    deployment?: DeploymentSettingsConfig
    assets?: PublishedAssetRefInfo[]
  }

function validUuidOrNew(candidate?: string | null): string {
  if (candidate && UUID_PATTERN.test(candidate.trim())) {
    return candidate.trim().toLowerCase()
  }
  return crypto.randomUUID()
}

function sanitizeHexColor(raw: unknown): string | undefined {
  return sanitizeCssColorOrGradient(raw, { allowGradient: true, preserveAlpha: true })
}

function sanitizeHexRgba(raw: unknown): string | undefined {
  return sanitizeCssColorOrGradient(raw, { allowGradient: true, preserveAlpha: true })
}

function nonEmptyString(raw: unknown): string | undefined {
  if (typeof raw !== "string") return undefined
  const trimmed = raw.trim()
  return trimmed.length > 0 ? trimmed : undefined
}

function sanitizeCuboidColors(cuboid: Cuboid): Cuboid {
  const next: Cuboid = { ...cuboid }
  if (typeof cuboid.borderColor === "string") {
    const trimmed = cuboid.borderColor.trim()
    if (!trimmed) {
      delete next.borderColor
    } else {
      next.borderColor = sanitizeHexRgba(trimmed) ?? null
    }
  }
  if (typeof cuboid.panelBackground === "string") {
    const trimmed = cuboid.panelBackground.trim()
    if (!trimmed) {
      delete next.panelBackground
    } else {
      next.panelBackground = sanitizeHexRgba(trimmed) ?? null
    }
  }
  if (cuboid.kit) {
    next.kit = {
      ...cuboid.kit,
      ...(cuboid.kit.bgImage ? { bgImage: kitFileUrl(cuboid.kit.bgImage) || undefined } : {}),
      ...(cuboid.kit.thumbnail ? { thumbnail: kitFileUrl(cuboid.kit.thumbnail) || undefined } : {}),
    }
  }
  if (cuboid.twinScene) {
    next.twinScene = sanitizeSceneColors(cuboid.twinScene)
  }
  return next
}

function sanitizeSceneColors(scene: Scene): Scene {
  const next: Scene = {
    ...scene,
    cuboids: Array.isArray(scene.cuboids) ? scene.cuboids.map(sanitizeCuboidColors) : [],
  }
  if (typeof scene.background === "string") {
    const trimmed = scene.background.trim()
    if (!trimmed) {
      delete next.background
    } else {
      next.background = sanitizeHexColor(trimmed) ?? "#000000"
    }
  }
  if (scene.settings) {
    const nextSettings = { ...scene.settings }
    if (typeof scene.settings.fillColor === "string") {
      const trimmed = scene.settings.fillColor.trim()
      if (!trimmed) {
        delete nextSettings.fillColor
      } else {
        nextSettings.fillColor = sanitizeHexColor(trimmed) ?? ""
      }
    }
    next.settings = nextSettings
  }
  if (scene.foreboard) {
    next.foreboard = sanitizeSceneColors(scene.foreboard)
  }
  if (scene.backboard) {
    next.backboard = sanitizeSceneColors(scene.backboard)
  }
  return next
}

export function publishedBoards(project: PublishedProjectPayload): ProjectBoard[] {
  const fallbackId = validUuidOrNew(project.id)
  const trimmedProjectName = project.name.trim() || "看板 1"
  const source = project.boards?.length
    ? project.boards
    : [
        {
          id: fallbackId,
          name: trimmedProjectName,
          scene: project.scene ?? { view: "board" as const, cuboids: [] },
        },
      ]
  const usedIds = new Set<string>()
  return source.map((board, index) => {
    let boardId = validUuidOrNew(board.id)
    while (usedIds.has(boardId)) {
      boardId = crypto.randomUUID()
    }
    usedIds.add(boardId)
    const normalizedScene = upgradeProjectTwinScenes(sanitizeSceneColors(normalizeSceneCharts(board.scene)))
    return {
      ...board,
      id: boardId,
      name: board.name.trim() || `看板 ${index + 1}`,
      scene: normalizedScene,
    }
  })
}

export function publishedDocument(
  board: ProjectBoard,
  home: ProjectBoard,
  mode: "editor" | "published" = "published",
) {
  const foreboard = board.scene.foreboard === undefined ? home.scene.foreboard : board.scene.foreboard
  const backboard = board.scene.backboard === undefined ? home.scene.backboard : board.scene.backboard
  return {
    mode,
    activeRole: "board",
    activeBoard: { ...board, settings: { ...DEFAULT_BOARD_SETTINGS, ...board.scene.settings } },
    foreboard: foreboard
      ? { id: "foreboard", name: "前景看板", scene: foreboard, settings: foreboard.settings }
      : null,
    backboard: backboard
      ? { id: "backboard", name: "背景看板", scene: backboard, settings: backboard.settings }
      : null,
    showGrid: mode === "editor",
    showRulers: mode === "editor",
    zoom: "fit",
  } satisfies TwinDocumentInput
}

export function encodeRuntimeValue(
  builder: Builder,
  value: unknown,
  depth = 0,
  seen?: Set<object>,
): number {
  if (depth >= MAX_RUNTIME_DEPTH || value === null || value === undefined) {
    return RuntimeValue.createRuntimeValue(builder, RuntimeKind.Null, false, 0, 0, 0, 0)
  }
  if (typeof value === "boolean") {
    return RuntimeValue.createRuntimeValue(builder, RuntimeKind.Boolean, value, 0, 0, 0, 0)
  }
  if (typeof value === "number") {
    if (!Number.isFinite(value)) {
      return RuntimeValue.createRuntimeValue(builder, RuntimeKind.Null, false, 0, 0, 0, 0)
    }
    return RuntimeValue.createRuntimeValue(builder, RuntimeKind.Number, false, value, 0, 0, 0)
  }
  if (typeof value === "string") {
    const textOffset = builder.createString(value)
    return RuntimeValue.createRuntimeValue(builder, RuntimeKind.Text, false, 0, textOffset, 0, 0)
  }
  if (typeof value === "object") {
    const obj = value as object
    if (seen?.has(obj)) {
      return RuntimeValue.createRuntimeValue(builder, RuntimeKind.Null, false, 0, 0, 0, 0)
    }
    const activeSeen = seen ?? new Set<object>()
    activeSeen.add(obj)
    try {
      if (value instanceof Uint8Array) {
        const itemOffsets = Array.from(value, (byte) =>
          RuntimeValue.createRuntimeValue(builder, RuntimeKind.Number, false, byte, 0, 0, 0),
        )
        const itemsOffset = RuntimeValue.createItemsVector(builder, itemOffsets)
        return RuntimeValue.createRuntimeValue(builder, RuntimeKind.List, false, 0, 0, itemsOffset, 0)
      }
      if (Array.isArray(value)) {
        const itemOffsets = value.map((item) =>
          encodeRuntimeValue(builder, item, depth + 1, activeSeen),
        )
        const itemsOffset = RuntimeValue.createItemsVector(builder, itemOffsets)
        return RuntimeValue.createRuntimeValue(builder, RuntimeKind.List, false, 0, 0, itemsOffset, 0)
      }
      const fieldOffsets: number[] = []
      for (const [key, entryValue] of Object.entries(value as Record<string, unknown>)) {
        if (
          entryValue === undefined ||
          typeof entryValue === "function" ||
          typeof entryValue === "symbol"
        ) {
          continue
        }
        const nameOffset = builder.createString(key)
        const valOffset = encodeRuntimeValue(builder, entryValue, depth + 1, activeSeen)
        RuntimeField.startRuntimeField(builder)
        RuntimeField.addName(builder, nameOffset)
        RuntimeField.addValue(builder, valOffset)
        fieldOffsets.push(RuntimeField.endRuntimeField(builder))
      }
      const fieldsOffset = RuntimeValue.createFieldsVector(builder, fieldOffsets)
      return RuntimeValue.createRuntimeValue(builder, RuntimeKind.Fields, false, 0, 0, 0, fieldsOffset)
    } finally {
      activeSeen.delete(obj)
    }
  }
  return RuntimeValue.createRuntimeValue(builder, RuntimeKind.Null, false, 0, 0, 0, 0)
}

function attachRuntimeMetadata(
  boards: ProjectBoard[],
  project: PublishedProjectCompileInput,
): ProjectBoard[] {
  if (!boards.length) return boards
  const firstScene = boards[0].scene as Record<string, unknown>
  const hasExplicitSettings =
    project.projectSettings !== undefined ||
    project.settings !== undefined ||
    (firstScene.projectSettings !== undefined && firstScene.projectSettings !== null)
  const rawProjectSettings =
    project.projectSettings ??
    project.settings ??
    (firstScene.projectSettings &&
    typeof firstScene.projectSettings === "object" &&
    !Array.isArray(firstScene.projectSettings)
      ? (firstScene.projectSettings as ProjectSettings)
      : undefined)
  let normalizedProjectSettings: ProjectSettings | undefined
  if (rawProjectSettings) {
    const copy: ProjectSettings = { ...rawProjectSettings }
    const cleanedBoardId = nonEmptyString(copy.activeBoardId)
    if (cleanedBoardId) {
      copy.activeBoardId = cleanedBoardId
    } else {
      delete copy.activeBoardId
    }
    normalizedProjectSettings = copy
  } else if (hasExplicitSettings) {
    normalizedProjectSettings = {}
  }

  const dataSources =
    project.dataSources !== undefined
      ? project.dataSources
      : project.settings?.dataSources !== undefined
        ? project.settings.dataSources
        : Array.isArray(firstScene.dataSources)
          ? (firstScene.dataSources as DataSourceDef[])
          : undefined
  const dataConditions =
    project.dataConditions !== undefined
      ? project.dataConditions
      : project.settings?.dataConditions !== undefined
        ? project.settings.dataConditions
        : Array.isArray(firstScene.dataConditions)
          ? (firstScene.dataConditions as DataConditionDef[])
          : undefined
  const interactions =
    project.interactions !== undefined
      ? project.interactions
      : project.settings?.interactions !== undefined
        ? project.settings.interactions
        : Array.isArray(firstScene.interactions)
          ? (firstScene.interactions as InteractionRule[])
          : undefined
  const states =
    project.states !== undefined
      ? project.states
      : project.settings?.states !== undefined
        ? project.settings.states
        : Array.isArray(firstScene.states)
          ? (firstScene.states as EditorStateItem[])
          : undefined
  const activeBoardId =
    nonEmptyString(project.activeBoardId) ??
    normalizedProjectSettings?.activeBoardId ??
    nonEmptyString(firstScene.activeBoardId)

  const enrichedHomeScene: Scene & Record<string, unknown> = {
    ...boards[0].scene,
    ...(normalizedProjectSettings !== undefined
      ? { projectSettings: normalizedProjectSettings }
      : {}),
  }
  if (dataSources !== undefined) {
    if (dataSources.length > 0) enrichedHomeScene.dataSources = dataSources
    else delete enrichedHomeScene.dataSources
  }
  if (dataConditions !== undefined) {
    if (dataConditions.length > 0) enrichedHomeScene.dataConditions = dataConditions
    else {
      delete enrichedHomeScene.dataConditions
      if (normalizedProjectSettings) delete normalizedProjectSettings.dataConditions
    }
  }
  if (interactions !== undefined) {
    if (interactions.length > 0) enrichedHomeScene.interactions = interactions
    else delete enrichedHomeScene.interactions
  }
  if (states !== undefined) {
    if (states.length > 0) enrichedHomeScene.states = states
    else delete enrichedHomeScene.states
  }
  if (activeBoardId) {
    enrichedHomeScene.activeBoardId = activeBoardId
  } else {
    delete enrichedHomeScene.activeBoardId
  }

  return [{ ...boards[0], scene: enrichedHomeScene }, ...boards.slice(1)]
}

function encodeDeploymentSettings(builder: Builder, dep: DeploymentSettingsConfig): number {
  const watermarkText = dep.watermarkText ? builder.createString(dep.watermarkText) : 0
  const oemTitle = dep.oemTitle ? builder.createString(dep.oemTitle) : 0
  const oemNavIcon = dep.oemNavIcon ? builder.createString(dep.oemNavIcon) : 0
  const oemLoadingLogo = dep.oemLoadingLogo ? builder.createString(dep.oemLoadingLogo) : 0
  const oemLoginBg = dep.oemLoginBg ? builder.createString(dep.oemLoginBg) : 0
  const guestPassword = dep.guestPassword ? builder.createString(dep.guestPassword) : 0
  const customSlug = dep.customSlug ? builder.createString(dep.customSlug) : 0
  const cloudOverflowUrl = dep.cloudOverflowUrl ? builder.createString(dep.cloudOverflowUrl) : 0
  const projectCode = dep.projectCode ? builder.createString(dep.projectCode) : 0
  const cloudResolution = dep.cloudResolution ? builder.createString(dep.cloudResolution) : 0
  const cloudAspect = dep.cloudAspect ? builder.createString(dep.cloudAspect) : 0
  const iframeWhitelist = dep.iframeWhitelist?.length
    ? DeploymentSettings.createIframeWhitelistVector(
        builder,
        dep.iframeWhitelist.map((s) => builder.createString(s)),
      )
    : 0
  const stunTurnUrls = dep.stunTurnUrls?.length
    ? DeploymentSettings.createStunTurnUrlsVector(
        builder,
        dep.stunTurnUrls.map((s) => builder.createString(s)),
      )
    : 0

  const syncMode =
    dep.syncMode === "manual" ? DeploymentSyncMode.Manual : DeploymentSyncMode.Realtime
  const accessMode =
    dep.accessMode === "directOnly"
      ? DeploymentAccessMode.DirectOnly
      : dep.accessMode === "iframeWhitelist"
        ? DeploymentAccessMode.IframeWhitelist
        : DeploymentAccessMode.DirectAndIframe
  const validityMode =
    dep.validityMode === "customExpiry" ||
    (dep.validityMode === undefined && typeof dep.expiresAtMs === "number" && dep.expiresAtMs > 0)
      ? DeploymentValidityMode.CustomExpiry
      : DeploymentValidityMode.Permanent
  const cloudQuality =
    dep.cloudQuality === "high"
      ? CloudRenderQuality.High
      : dep.cloudQuality === "balanced"
        ? CloudRenderQuality.Balanced
        : dep.cloudQuality === "fluency"
          ? CloudRenderQuality.Fluency
          : CloudRenderQuality.Auto

  DeploymentSettings.startDeploymentSettings(builder)
  DeploymentSettings.addWatermarkEnabled(builder, Boolean(dep.watermarkEnabled))
  if (watermarkText) DeploymentSettings.addWatermarkText(builder, watermarkText)
  const effectiveExpiresAtMs =
    validityMode === DeploymentValidityMode.CustomExpiry &&
    typeof dep.expiresAtMs === "number" &&
    Number.isFinite(dep.expiresAtMs) &&
    dep.expiresAtMs > 0
      ? BigInt(Math.trunc(dep.expiresAtMs))
      : 0n
  DeploymentSettings.addExpiresAtMs(builder, effectiveExpiresAtMs)
  if (oemTitle) DeploymentSettings.addOemTitle(builder, oemTitle)
  if (oemNavIcon) DeploymentSettings.addOemNavIcon(builder, oemNavIcon)
  if (oemLoadingLogo) DeploymentSettings.addOemLoadingLogo(builder, oemLoadingLogo)
  if (oemLoginBg) DeploymentSettings.addOemLoginBg(builder, oemLoginBg)
  DeploymentSettings.addShowToolbar(builder, dep.showToolbar !== false)
  DeploymentSettings.addSyncMode(builder, syncMode)
  DeploymentSettings.addAccessMode(builder, accessMode)
  if (iframeWhitelist) DeploymentSettings.addIframeWhitelist(builder, iframeWhitelist)
  DeploymentSettings.addGuestMode(builder, Boolean(dep.guestMode))
  DeploymentSettings.addGuestPasswordRequired(builder, Boolean(dep.guestPasswordRequired))
  if (guestPassword) DeploymentSettings.addGuestPassword(builder, guestPassword)
  DeploymentSettings.addMobileScale(builder, dep.mobileScale !== false)
  if (customSlug) DeploymentSettings.addCustomSlug(builder, customSlug)
  DeploymentSettings.addCloudRenderEnabled(builder, Boolean(dep.cloudRenderEnabled))
  DeploymentSettings.addCloudMaxConcurrency(builder, Math.max(0, Math.trunc(dep.cloudMaxConcurrency ?? 4)))
  if (cloudOverflowUrl) DeploymentSettings.addCloudOverflowUrl(builder, cloudOverflowUrl)
  if (stunTurnUrls) DeploymentSettings.addStunTurnUrls(builder, stunTurnUrls)
  DeploymentSettings.addEditLocked(builder, Boolean(dep.editLocked))
  if (projectCode) DeploymentSettings.addProjectCode(builder, projectCode)
  DeploymentSettings.addValidityMode(builder, validityMode)
  DeploymentSettings.addCloudQuality(builder, cloudQuality)
  if (cloudResolution) DeploymentSettings.addCloudResolution(builder, cloudResolution)
  if (cloudAspect) DeploymentSettings.addCloudAspect(builder, cloudAspect)
  return DeploymentSettings.endDeploymentSettings(builder)
}

export function compilePublishedProjectBytes(project: PublishedProjectCompileInput): Uint8Array {
  const builder = new Builder(4096)
  const trimmedName = project.name.trim() || "未命名项目"
  const boards = attachRuntimeMetadata(publishedBoards(project), project)
  const mode = project.mode ?? "published"
  const offsets = boards.map((board) => {
    const { snapshot, mediaUrls, binaryAssetUrls } = serializeCanvasDocument(
      publishedDocument(board, boards[0], mode),
    )
    const textures = [
      ...[...mediaUrls].map(([key, url]) => {
        const keyOffset = builder.createString(key)
        const urlOffset = builder.createString(canonicalTextureUrl(url))
        return TextureAsset.createTextureAsset(builder, keyOffset, urlOffset)
      }),
      ...[...binaryAssetUrls].map(([key, url]) => {
        const keyOffset = builder.createString(`${BINARY_ASSET_KEY_PREFIX}${key}`)
        const urlOffset = builder.createString(canonicalTextureUrl(url))
        return TextureAsset.createTextureAsset(builder, keyOffset, urlOffset)
      }),
    ]
    const id = builder.createString(board.id)
    const name = builder.createString(board.name)
    const canvas = PublishedBoard.createCanvasSnapshotVector(builder, snapshot)
    const textureVector = textures.length
      ? PublishedBoard.createTexturesVector(builder, textures)
      : 0
    return PublishedBoard.createPublishedBoard(builder, id, name, canvas, textureVector)
  })
  const runtimeOffsets = boards.map((board) => encodeRuntimeValue(builder, board.scene, 0))
  const runtimeVector = PublishedProject.createRuntimeVector(builder, runtimeOffsets)
  const name = builder.createString(trimmedName)
  const boardVector = PublishedProject.createBoardsVector(builder, offsets)
  const revision = project.draftRevision ? builder.createString(project.draftRevision) : 0
  const projectId = project.id ? builder.createString(project.id) : 0
  const publishedSlug = project.publishedSlug ? builder.createString(project.publishedSlug) : 0
  const publishedRevision = project.publishedRevision ? builder.createString(project.publishedRevision) : 0
  const effectiveDeployment =
    project.deployment ?? project.projectSettings?.deployment ?? project.settings?.deployment
  const deploymentOffset = effectiveDeployment
    ? encodeDeploymentSettings(builder, effectiveDeployment)
    : 0
  const assetsOffset = project.assets?.length
    ? PublishedProject.createAssetsVector(
        builder,
        project.assets.map((asset) =>
          PublishedAssetRef.createPublishedAssetRef(
            builder,
            builder.createString(asset.key),
            builder.createString(asset.url),
            asset.mimeType ? builder.createString(asset.mimeType) : 0,
            BigInt(Math.max(0, Math.trunc(asset.byteLen ?? 0))),
            asset.sha256 ? builder.createString(asset.sha256) : 0,
          ),
        ),
      )
    : 0

  PublishedProject.startPublishedProject(builder)
  PublishedProject.addName(builder, name)
  PublishedProject.addBoards(builder, boardVector)
  if (revision) PublishedProject.addDraftRevision(builder, revision)
  PublishedProject.addRuntime(builder, runtimeVector)
  if (projectId) PublishedProject.addProjectId(builder, projectId)
  if (publishedSlug) PublishedProject.addPublishedSlug(builder, publishedSlug)
  if (publishedRevision) PublishedProject.addPublishedRevision(builder, publishedRevision)
  if (project.exportedAtMs && project.exportedAtMs > 0) {
    PublishedProject.addExportedAtMs(builder, BigInt(Math.trunc(project.exportedAtMs)))
  }
  if (deploymentOffset) PublishedProject.addDeployment(builder, deploymentOffset)
  if (assetsOffset) PublishedProject.addAssets(builder, assetsOffset)
  PublishedProject.finishPublishedProjectBuffer(
    builder,
    PublishedProject.endPublishedProject(builder),
  )
  return builder.asUint8Array()
}

export function compilePublishedProject(project: PublishedProjectCompileInput) {
  return new Blob([compilePublishedProjectBytes(project) as Uint8Array<ArrayBuffer>], {
    type: FLATBUFFERS_CONTENT_TYPE,
  })
}
