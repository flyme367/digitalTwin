import { dtMediaId, getBoardMediaBlob, isDtMediaUrl } from "@/media/boardMedia"
import { projectsApi, type Cuboid, type Project, type ProjectBoard, type Scene } from "@/lib/projects"
import type { TwinCameraDef, TwinSceneNode } from "@/lib/twinSceneTypes"

function isTemporaryUrl(url: string) {
  return url.startsWith("blob:") || isDtMediaUrl(url)
}

const V2_NODE_URL_KEYS = [
  "gltfUrl",
  "modelUrl",
  "tilesetUrl",
  "urlTemplate",
  "geojsonUrl",
  "heightmapUrl",
  "terrain-json-path",
  "terrainJsonPath",
  "albedo-texture",
  "bump-texture",
  "textureUrl",
  "hdriUrl",
  "videoUrl",
  "lutUrl",
  "url",
  "src",
  "panorama-texture",
  "panorama-texture-video",
  "cubePx",
  "cubePy",
  "cubePz",
  "cubeNx",
  "cubeNy",
  "cubeNz",
] as const

function mapSceneAssets(scene: Scene, map: (url: string) => string): Scene {
  const settings = scene.settings
  const ss = scene.sceneSettings
  const sky = scene.sky
  return {
    ...scene,
    ...(settings?.backgroundMediaUrl && {
      settings: { ...settings, backgroundMediaUrl: map(settings.backgroundMediaUrl) },
    }),
    ...(ss && {
      sceneSettings: {
        ...ss,
        ...(ss.quality?.warmupFile && {
          quality: { ...ss.quality, warmupFile: map(ss.quality.warmupFile) },
        }),
        ...(ss.postProcess?.colorGrading?.lutUrl && {
          postProcess: {
            ...ss.postProcess,
            colorGrading: {
              ...ss.postProcess.colorGrading,
              lutUrl: map(ss.postProcess.colorGrading.lutUrl),
            },
          },
        }),
        ...(ss.compass && {
          compass: {
            ...ss.compass,
            ...(ss.compass.backgroundImage && { backgroundImage: map(ss.compass.backgroundImage) }),
            ...(ss.compass.needleImage && { needleImage: map(ss.compass.needleImage) }),
          },
        }),
      },
    }),
    ...(sky && {
      sky: {
        ...sky,
        ...(sky.hdriUrl && { hdriUrl: map(sky.hdriUrl) }),
        ...(sky.ibl?.url && { ibl: { ...sky.ibl, url: map(sky.ibl.url) } }),
        ...(sky.clouds?.densityMapUrl && {
          clouds: { ...sky.clouds, densityMapUrl: map(sky.clouds.densityMapUrl) },
        }),
        ...(Array.isArray(sky.skyTexturesCluster) && {
          skyTexturesCluster: sky.skyTexturesCluster.map(map),
        }),
      },
    }),
    ...(scene.cameras && {
      cameras: scene.cameras.map((cam) => ({
        ...cam,
        ...(cam.light3dPrerenderUrl && { light3dPrerenderUrl: map(cam.light3dPrerenderUrl) }),
      })),
    }),
    ...(scene.materials && {
      materials: scene.materials.map((mat) => ({
        ...mat,
        ...(mat.pbr && {
          pbr: {
            ...mat.pbr,
            ...(mat.pbr.albedoTextureUrl && { albedoTextureUrl: map(mat.pbr.albedoTextureUrl) }),
            ...(mat.pbr.roughnessMetallicTextureUrl && {
              roughnessMetallicTextureUrl: map(mat.pbr.roughnessMetallicTextureUrl),
            }),
            ...(mat.pbr.normalTextureUrl && { normalTextureUrl: map(mat.pbr.normalTextureUrl) }),
            ...(mat.pbr.emissiveTextureUrl && { emissiveTextureUrl: map(mat.pbr.emissiveTextureUrl) }),
            ...(mat.pbr.lightmapTextureUrl && { lightmapTextureUrl: map(mat.pbr.lightmapTextureUrl) }),
            ...(mat.pbr.alphaTextureUrl && { alphaTextureUrl: map(mat.pbr.alphaTextureUrl) }),
            ...(mat.pbr.aoTextureUrl && { aoTextureUrl: map(mat.pbr.aoTextureUrl) }),
          },
        }),
        ...(mat.water?.flowMapUrl && {
          water: { ...mat.water, flowMapUrl: map(mat.water.flowMapUrl) },
        }),
      })),
    }),
    ...(scene.nodes && {
      nodes: scene.nodes.map((node) => {
        if (!node.props) return node
        let updatedProps: Record<string, unknown> | null = null
        for (const key of V2_NODE_URL_KEYS) {
          const val = node.props[key]
          if (typeof val === "string" && val.length > 0) {
            updatedProps ??= { ...node.props }
            updatedProps[key] = map(val)
          }
        }
        const panoCluster = node.props["panorama-textures-cluster"]
        if (panoCluster && typeof panoCluster === "object" && !Array.isArray(panoCluster)) {
          const nextCluster: Record<string, unknown> = { ...(panoCluster as Record<string, unknown>) }
          let clusterChanged = false
          for (const face of ["px", "py", "pz", "nx", "ny", "nz"] as const) {
            const entry = nextCluster[face]
            if (typeof entry === "string" && entry.length > 0) {
              nextCluster[face] = map(entry)
              clusterChanged = true
            } else if (entry && typeof entry === "object") {
              const obj = entry as Record<string, unknown>
              const raw = obj["panorama-texture-multi"]
              if (typeof raw === "string" && raw.length > 0) {
                nextCluster[face] = { ...obj, "panorama-texture-multi": map(raw) }
                clusterChanged = true
              }
            }
          }
          if (clusterChanged) {
            updatedProps ??= { ...node.props }
            updatedProps["panorama-textures-cluster"] = nextCluster
          }
        }
        return updatedProps ? { ...node, props: updatedProps } : node
      }),
    }),
    ...(scene.foreboard && { foreboard: mapSceneAssets(scene.foreboard, map) }),
    ...(scene.backboard && { backboard: mapSceneAssets(scene.backboard, map) }),
    cuboids: Array.isArray(scene.cuboids)
      ? scene.cuboids.map((layer) => {
          const { media, twinScene } = layer
          return {
            ...layer,
            ...(layer.panelBackgroundImage && {
              panelBackgroundImage: map(layer.panelBackgroundImage),
            }),
            ...(twinScene && { twinScene: mapSceneAssets(twinScene, map) }),
            ...(media && {
              media: {
                ...media,
                ...(media.srcs && { srcs: media.srcs.map(map) }),
                ...(media.selectedSrc && { selectedSrc: map(media.selectedSrc) }),
                ...(media.prevArrowSrc && { prevArrowSrc: map(media.prevArrowSrc) }),
                ...(media.nextArrowSrc && { nextArrowSrc: map(media.nextArrowSrc) }),
                ...(media.hlsSrc && { hlsSrc: map(media.hlsSrc) }),
                ...(media.rtspSrc && { rtspSrc: map(media.rtspSrc) }),
                ...(media.rtmpSrc && { rtmpSrc: map(media.rtmpSrc) }),
                ...(media.flvSrc && { flvSrc: map(media.flvSrc) }),
              },
            }),
          }
        })
      : [],
  }
}

export function hasTemporaryProjectAssets(project: Project) {
  let found = false
  const scenes = project.boards?.map(({ scene }) => scene) ?? (project.scene ? [project.scene] : [])
  for (const scene of scenes) {
    mapSceneAssets(scene, (url) => {
      found ||= isTemporaryUrl(url)
      return url
    })
    if (found) break
  }
  return found
}

export async function persistProjectAssets(boards: ProjectBoard[], uploaded: Map<string, string>) {
  const sources = new Set<string>()
  for (const { scene } of boards) {
    mapSceneAssets(scene, (url) => {
      if (isTemporaryUrl(url) && !uploaded.has(url)) sources.add(url)
      return url
    })
  }
  for (const source of sources) {
    const blob = isDtMediaUrl(source)
      ? await getBoardMediaBlob(dtMediaId(source)).catch(() => null)
      : await fetch(source).then((response) => response.ok ? response.blob() : null).catch(() => null)
    if (!blob) throw new Error("无法读取本机素材，请重新选择文件后再保存项目。")
    const { url } = await projectsApi.uploadAsset(blob)
    uploaded.set(source, url)
  }
  return boards.map((board) => ({
    ...board,
    scene: mapSceneAssets(board.scene, (url) => uploaded.get(url) ?? url),
  }))
}

export async function persistCuboidAssets(
  cuboid: Cuboid,
  uploaded: Map<string, string>,
): Promise<Cuboid> {
  const [persisted] = await persistProjectAssets(
    [{ id: "__asset__", name: "__asset__", scene: { cuboids: [cuboid] } }],
    uploaded,
  )
  return persisted?.scene.cuboids?.[0] ?? cuboid
}

export async function persistTwinNodeAssets(
  node: TwinSceneNode,
  uploaded: Map<string, string>,
): Promise<TwinSceneNode> {
  const [persisted] = await persistProjectAssets(
    [{ id: "__asset__", name: "__asset__", scene: { cuboids: [], nodes: [node] } }],
    uploaded,
  )
  return persisted?.scene.nodes?.[0] ?? node
}

export async function persistTwinCameraAssets(
  camera: TwinCameraDef,
  uploaded: Map<string, string>,
): Promise<TwinCameraDef> {
  const [persisted] = await persistProjectAssets(
    [{ id: "__asset__", name: "__asset__", scene: { cuboids: [], cameras: [camera] } }],
    uploaded,
  )
  return persisted?.scene.cameras?.[0] ?? camera
}

function isValidTerrainHeightfieldJson(parsed: unknown): boolean {
  if (Array.isArray(parsed)) {
    if (parsed.length < 2) return false
    if (Array.isArray(parsed[0])) {
      return parsed[0].length >= 2
    }
    return parsed.length >= 4
  }
  if (parsed && typeof parsed === "object") {
    const rec = parsed as Record<string, unknown>
    const arr = rec.heights ?? rec.data ?? rec.elevation
    if (!Array.isArray(arr) || arr.length < 2) return false
    if (Array.isArray(arr[0])) return arr[0].length >= 2
    return arr.length >= 4
  }
  return false
}

export async function uploadJsonAssetFile(
  file: File,
  opts?: { validateTerrainHeightfield?: boolean; wrapTopLevelArrayKey?: string },
): Promise<string> {
  const rawText = (await file.text()).replace(/^\uFEFF/, "").trim()
  let parsed: unknown
  try {
    parsed = JSON.parse(rawText)
  } catch {
    throw new Error("JSON 文件解析失败，请检查文件格式")
  }
  if (opts?.validateTerrainHeightfield && !isValidTerrainHeightfieldJson(parsed)) {
    throw new Error("JSON 高度文件格式无效，需包含二维/一维高度数组或 heights 字段")
  }
  const canonicalPayload =
    Array.isArray(parsed) && opts?.wrapTopLevelArrayKey
      ? JSON.stringify({ [opts.wrapTopLevelArrayKey]: parsed })
      : rawText
  const blob = new Blob([canonicalPayload], { type: "application/json" })
  try {
    const { url } = await projectsApi.uploadAsset(blob, file.name)
    if (url) return url
  } catch {
    // Offline/unit-test fallback: retain blob URL so BinaryAssetHub can still fetch it locally
  }
  return URL.createObjectURL(blob)
}
