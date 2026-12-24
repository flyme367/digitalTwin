/**
 * Pure-TypeScript glTF 2.0 / GLB / ShanHaiBi `.obj3` PBR material & mesh extractor
 * for automatic PBR material registration into `组件图层 -> 材质` (`TwinMaterialDef[]`).
 *
 * ZERO DOM / React / Node dependencies — safe in browser, Vite SSR, and publish builds.
 */

import type { ModelLibMaterialSpec } from "@/lib/twin3dModelLibCatalog"
import type {
  TwinMaterialDef,
  TwinSceneDocument,
  TwinSceneNode,
} from "@/lib/twinSceneTypes"

export interface ExtractedGlbPbrResult {
  materials: ModelLibMaterialSpec[]
  meshNames: string[]
  animationClips: string[]
  /** Optional map of mesh-level name aliases (e.g. glTF mesh.name -> node.name) for lookup. */
  meshNameAliases?: Record<string, string[]>
}

const GLB_MAGIC_GLTF = 0x46546c67 // "glTF"
const GLB_MAGIC_OBJ3 = 0x336a626f // "obj3"
const GLB_CHUNK_JSON = 0x4e4f534a // "JSON"

function clamp(v: number, lo: number, hi: number): number {
  return Math.max(lo, Math.min(hi, v))
}

function linearToSrgbByte(linear: number): number {
  const c = clamp(linear, 0, 1)
  const srgb = c <= 0.0031308 ? c * 12.92 : 1.055 * Math.pow(c, 1 / 2.4) - 0.055
  return Math.round(clamp(srgb, 0, 1) * 255)
}

function linearRgbToHex(rgb: unknown, fallback = "#ffffff"): string {
  if (!Array.isArray(rgb) || rgb.length < 3) return fallback
  const r = Number(rgb[0])
  const g = Number(rgb[1])
  const b = Number(rgb[2])
  if (!Number.isFinite(r) || !Number.isFinite(g) || !Number.isFinite(b)) return fallback
  const hex2 = (n: number) => n.toString(16).padStart(2, "0")
  return `#${hex2(linearToSrgbByte(r))}${hex2(linearToSrgbByte(g))}${hex2(linearToSrgbByte(b))}`
}

export function parseGltfJsonFromBytes(bytes: Uint8Array): Record<string, unknown> | null {
  if (bytes.byteLength < 12) return null
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  const magic = view.getUint32(0, true)

  if (magic === GLB_MAGIC_GLTF || magic === GLB_MAGIC_OBJ3) {
    if (bytes.byteLength < 20) return null
    const chunkLen = view.getUint32(12, true)
    const chunkType = view.getUint32(16, true)
    if (chunkType !== GLB_CHUNK_JSON || 20 + chunkLen > bytes.byteLength) {
      return null
    }
    try {
      const jsonBytes = bytes.subarray(20, 20 + chunkLen)
      const jsonText = new TextDecoder("utf-8").decode(jsonBytes)
      const parsed: unknown = JSON.parse(jsonText)
      return parsed && typeof parsed === "object" ? (parsed as Record<string, unknown>) : null
    } catch {
      return null
    }
  }

  // Raw JSON `.gltf`
  let firstNonWs = 0
  while (firstNonWs < bytes.byteLength && bytes[firstNonWs]! <= 0x20) {
    firstNonWs += 1
  }
  if (bytes[firstNonWs] === 0x7b /* '{' */) {
    try {
      const jsonText = new TextDecoder("utf-8").decode(bytes)
      const parsed: unknown = JSON.parse(jsonText)
      return parsed && typeof parsed === "object" ? (parsed as Record<string, unknown>) : null
    } catch {
      return null
    }
  }

  return null
}

/**
 * Extracts all embedded glTF 2.0 PBR materials, mesh names, and animation clips
 * from binary `.glb` / `.obj3` or JSON `.gltf` bytes.
 */
export function extractGlbPbrMaterials(bytes: Uint8Array): ExtractedGlbPbrResult | null {
  const doc = parseGltfJsonFromBytes(bytes)
  if (!doc) return null

  const rawMeshes = Array.isArray(doc.meshes) ? doc.meshes : []
  const rawNodes = Array.isArray(doc.nodes) ? doc.nodes : []
  const rawMaterials = Array.isArray(doc.materials) ? doc.materials : []
  const rawAnimations = Array.isArray(doc.animations) ? doc.animations : []

  // Map glTF meshIndex -> canonical display names referencing that mesh, plus mesh.name aliases
  const meshIndexToNodeNames = new Map<number, string[]>()
  const meshNameAliases: Record<string, string[]> = {}
  const meshNamesSet = new Set<string>()
  const pushPrimaryMeshName = (meshIndex: number, name: string) => {
    const trimmed = name.trim()
    if (!trimmed) return
    meshNamesSet.add(trimmed)
    const list = meshIndexToNodeNames.get(meshIndex)
    if (list) {
      if (!list.includes(trimmed)) list.push(trimmed)
    } else {
      meshIndexToNodeNames.set(meshIndex, [trimmed])
    }
  }
  for (let ni = 0; ni < rawNodes.length; ni += 1) {
    const nodeRec = rawNodes[ni]
    if (!nodeRec || typeof nodeRec !== "object") continue
    const rec = nodeRec as Record<string, unknown>
    if (typeof rec.mesh === "number" && Number.isInteger(rec.mesh)) {
      const meshRec = rawMeshes[rec.mesh] as Record<string, unknown> | undefined
      const nodeLabel = typeof rec.name === "string" ? rec.name.trim() : ""
      const meshLabel = typeof meshRec?.name === "string" ? meshRec.name.trim() : ""
      const primary = nodeLabel || meshLabel || `Mesh_${ni}`
      pushPrimaryMeshName(rec.mesh, primary)
      if (nodeLabel && meshLabel && meshLabel !== nodeLabel) {
        const list = meshNameAliases[primary] ?? []
        if (!list.includes(meshLabel)) list.push(meshLabel)
        meshNameAliases[primary] = list
      }
    }
  }
  for (let mi = 0; mi < rawMeshes.length; mi += 1) {
    if (meshIndexToNodeNames.has(mi)) continue
    const meshRec = rawMeshes[mi] as Record<string, unknown> | undefined
    const label = (typeof meshRec?.name === "string" && meshRec.name.trim()) || `Mesh_${mi}`
    pushPrimaryMeshName(mi, label)
  }

  // Map glTF materialIndex -> mesh names using it; track meshes without explicit material
  const matIndexToMeshNames = new Map<number, string[]>()
  const defaultMatMeshNames: string[] = []
  for (let mi = 0; mi < rawMeshes.length; mi += 1) {
    const meshRec = rawMeshes[mi] as Record<string, unknown> | undefined
    const prims = Array.isArray(meshRec?.primitives) ? meshRec.primitives : []
    const namesForMesh = meshIndexToNodeNames.get(mi) ?? []
    for (let pi = 0; pi < prims.length; pi += 1) {
      const prim = prims[pi]
      if (!prim || typeof prim !== "object") continue
      const primNames =
        prims.length > 1
          ? [
              ...namesForMesh.map((nm) => `${nm}_primitive${pi}`),
              ...namesForMesh,
            ]
          : namesForMesh
      const matIdx = (prim as Record<string, unknown>).material
      if (typeof matIdx === "number" && Number.isInteger(matIdx) && matIdx >= 0) {
        const list = matIndexToMeshNames.get(matIdx) ?? []
        for (const nm of primNames) {
          if (!list.includes(nm)) list.push(nm)
        }
        matIndexToMeshNames.set(matIdx, list)
      } else {
        for (const nm of primNames) {
          if (!defaultMatMeshNames.includes(nm)) defaultMatMeshNames.push(nm)
        }
      }
    }
  }

  const materials: ModelLibMaterialSpec[] = []
  for (let idx = 0; idx < rawMaterials.length; idx += 1) {
    const m = rawMaterials[idx]
    if (!m || typeof m !== "object") continue
    const rec = m as Record<string, unknown>
    const rawName = typeof rec.name === "string" ? rec.name.trim() : ""
    const name = rawName || `材质.${String(idx + 1).padStart(3, "0")}`
    const pbr =
      rec.pbrMetallicRoughness && typeof rec.pbrMetallicRoughness === "object"
        ? (rec.pbrMetallicRoughness as Record<string, unknown>)
        : undefined
    const baseFactor = Array.isArray(pbr?.baseColorFactor) ? pbr.baseColorFactor : undefined
    const albedoColor = baseFactor ? linearRgbToHex(baseFactor, "#ffffff") : "#ffffff"
    const alpha =
      baseFactor && baseFactor.length >= 4 && Number.isFinite(Number(baseFactor[3]))
        ? clamp(Number(baseFactor[3]), 0, 1)
        : 1
    const hasMrTex = Boolean(pbr?.metallicRoughnessTexture)
    const metallic =
      typeof pbr?.metallicFactor === "number" && Number.isFinite(pbr.metallicFactor)
        ? clamp(pbr.metallicFactor, 0, 1)
        : hasMrTex
          ? 1
          : 0
    const roughness =
      typeof pbr?.roughnessFactor === "number" && Number.isFinite(pbr.roughnessFactor)
        ? clamp(pbr.roughnessFactor, 0.04, 1)
        : 0.85

    const emissiveFactor = Array.isArray(rec.emissiveFactor) ? rec.emissiveFactor : undefined
    const emissiveColor = emissiveFactor ? linearRgbToHex(emissiveFactor, "#000000") : "#000000"
    const hasEmissive = emissiveColor.toLowerCase() !== "#000000"
    const exts =
      rec.extensions && typeof rec.extensions === "object"
        ? (rec.extensions as Record<string, unknown>)
        : undefined
    const emissiveExt =
      exts?.KHR_materials_emissive_strength &&
      typeof exts.KHR_materials_emissive_strength === "object"
        ? (exts.KHR_materials_emissive_strength as Record<string, unknown>)
        : undefined
    const emissiveStrength =
      typeof emissiveExt?.emissiveStrength === "number" &&
      Number.isFinite(emissiveExt.emissiveStrength)
        ? clamp(emissiveExt.emissiveStrength, 0, 16)
        : hasEmissive
          ? 1
          : 0

    const iorExt =
      exts?.KHR_materials_ior && typeof exts.KHR_materials_ior === "object"
        ? (exts.KHR_materials_ior as Record<string, unknown>)
        : undefined
    const ior =
      typeof iorExt?.ior === "number" && Number.isFinite(iorExt.ior)
        ? clamp(iorExt.ior, 1, 3)
        : 1.51

    const alphaModeRaw = typeof rec.alphaMode === "string" ? rec.alphaMode.toUpperCase() : "OPAQUE"
    const transparencyMode: NonNullable<ModelLibMaterialSpec["transparencyMode"]> =
      alphaModeRaw === "MASK"
        ? "alphaTest"
        : alphaModeRaw === "BLEND" || alpha < 0.999
          ? "alphaBlend"
          : "opaque"
    const alphaCutoff =
      alphaModeRaw === "MASK"
        ? typeof rec.alphaCutoff === "number" && Number.isFinite(rec.alphaCutoff)
          ? clamp(rec.alphaCutoff, 0, 1)
          : 0.5
        : undefined

    const doubleSided = rec.doubleSided === true
    const meshNames = matIndexToMeshNames.get(idx)

    materials.push({
      name,
      gltfMaterialName: rawName || name,
      albedoColor,
      metallic,
      roughness,
      emissiveColor,
      emissiveIntensity: emissiveStrength,
      alpha,
      transparencyMode,
      ...(alphaCutoff !== undefined ? { alphaCutoff } : {}),
      ior,
      doubleSided,
      ...(meshNames && meshNames.length > 0 ? { meshNames } : {}),
    })
  }

  // ShanHaiBi 1:1 parity: models containing meshes with no explicit glTF material register `__GLTFLoader._default`.
  if (defaultMatMeshNames.length > 0 || (materials.length === 0 && rawMeshes.length > 0)) {
    materials.push({
      name: "__GLTFLoader._default",
      gltfMaterialName: "__GLTFLoader._default",
      albedoColor: "#ffffff",
      metallic: 0,
      roughness: 0.85,
      emissiveColor: "#000000",
      emissiveIntensity: 0,
      alpha: 1,
      transparencyMode: "opaque",
      ior: 1.51,
      doubleSided: false,
      ...(defaultMatMeshNames.length > 0 ? { meshNames: defaultMatMeshNames } : {}),
    })
  }

  const animationClips = rawAnimations
    .map((a, idx) => {
      if (!a || typeof a !== "object") return `Animation_${idx + 1}`
      const n = (a as Record<string, unknown>).name
      return typeof n === "string" && n.trim() ? n.trim() : `Animation_${idx + 1}`
    })
    .filter(Boolean)

  return {
    materials,
    meshNames: Array.from(meshNamesSet),
    animationClips,
    ...(Object.keys(meshNameAliases).length > 0 ? { meshNameAliases } : {}),
  }
}

function uniqueMaterialName(existing: ReadonlySet<string>, desired: string): string {
  const base = desired.trim() || "PBR材质"
  if (!existing.has(base)) return base
  let suffix = 2
  while (existing.has(`${base} ${suffix}`)) {
    suffix += 1
  }
  return `${base} ${suffix}`
}

/**
 * Registers extracted PBR materials into `scene.materials` (deduplicating by source URL/preset
 * + material index/name) and binds `materialId` & `boundMaterialIds` onto the target model node
 * and its descendant sub-mesh / inline-mesh nodes.
 */
export function registerGlbPbrMaterialsOnScene<
  TScene extends Pick<TwinSceneDocument, "nodes" | "materials">,
>(params: {
  scene: TScene
  targetNodeId: string
  modelUrl?: string
  presetId?: string
  extracted: ExtractedGlbPbrResult
  makeId: () => string
}): {
  nextScene: TScene
  registeredMaterialIds: string[]
  createdCount: number
} {
  const { scene, targetNodeId, modelUrl, presetId, extracted, makeId } = params
  if (extracted.materials.length === 0) {
    return { nextScene: scene, registeredMaterialIds: [], createdCount: 0 }
  }

  const nodes = scene.nodes ?? []
  const targetNode = nodes.find((n) => n.id === targetNodeId)
  if (!targetNode) {
    return { nextScene: scene, registeredMaterialIds: [], createdCount: 0 }
  }

  const nextMaterials: TwinMaterialDef[] = [...(scene.materials ?? [])]
  const existingNames = new Set(nextMaterials.map((m) => m.name))
  const registeredMaterialIds: string[] = []
  const materialIdByMeshName = new Map<string, string>()
  const materialIdsByMeshName = new Map<string, string[]>()
  let createdCount = 0

  const appendMeshMat = (key: string, matId: string) => {
    const list = materialIdsByMeshName.get(key)
    if (list) {
      if (!list.includes(matId)) list.push(matId)
    } else {
      materialIdsByMeshName.set(key, [matId])
    }
  }

  const normalizedUrl = (modelUrl ?? "").trim()
  const normalizedPresetId = (presetId ?? "").trim()

  for (const [specIdx, spec] of extracted.materials.entries()) {
    const gltfMatKey = spec.gltfMaterialName || spec.name
    const existing = nextMaterials.find((m) => {
      const p = m.props
      if (!p) return false
      const sameSource =
        (normalizedPresetId && p.sourceLibraryPresetId === normalizedPresetId) ||
        (normalizedUrl && p.sourceModelUrl === normalizedUrl) ||
        p.sourceModelRootId === targetNodeId
      if (!sameSource) return false
      return (
        p.gltfMaterialName === gltfMatKey &&
        (p.gltfMaterialIndex === undefined || p.gltfMaterialIndex === specIdx)
      )
    })

    let resolved: TwinMaterialDef
    if (existing) {
      resolved = existing
    } else {
      const matId = `mat-${makeId()}`
      const matName = uniqueMaterialName(existingNames, spec.name)
      existingNames.add(matName)
      const doubleSided = spec.doubleSided === true
      const alpha =
        typeof spec.alpha === "number" && Number.isFinite(spec.alpha)
          ? clamp(spec.alpha, 0, 1)
          : 1
      resolved = {
        id: matId,
        name: matName,
        kind: "pbr",
        pbr: {
          lit: true,
          unlit: false,
          disableLighting: false,
          ior:
            typeof spec.ior === "number" && Number.isFinite(spec.ior)
              ? clamp(spec.ior, 1, 3)
              : 1.51,
          backfaceCulling: !doubleSided,
          twoSidedLighting: doubleSided,
          receiveVideoFusion: true,
          receiveSnow: true,
          receiveWater: true,
          receiveAoRegion: true,
          albedoColor: spec.albedoColor || "#ffffff",
          metallic: clamp(spec.metallic, 0, 1),
          roughness: clamp(spec.roughness, 0.04, 1),
          emissiveColor: spec.emissiveColor || "#000000",
          emissiveIntensity:
            typeof spec.emissiveIntensity === "number" && Number.isFinite(spec.emissiveIntensity)
              ? clamp(spec.emissiveIntensity, 0, 16)
              : 0,
          alpha,
          transparencyMode:
            spec.transparencyMode ?? (alpha < 0.999 ? "alphaBlend" : "opaque"),
          ...(spec.alphaCutoff !== undefined ? { alphaCutoff: clamp(spec.alphaCutoff, 0, 1) } : {}),
        },
        props: {
          ...(normalizedUrl ? { sourceModelUrl: normalizedUrl } : {}),
          ...(normalizedPresetId ? { sourceLibraryPresetId: normalizedPresetId } : {}),
          sourceModelRootId: targetNodeId,
          gltfMaterialName: gltfMatKey,
          gltfMaterialIndex: specIdx,
          ...(spec.meshNames && spec.meshNames.length > 0
            ? { gltfMeshNames: spec.meshNames }
            : {}),
        },
      }
      nextMaterials.push(resolved)
      createdCount += 1
    }

    registeredMaterialIds.push(resolved.id)
    if (spec.meshNames && spec.meshNames.length > 0) {
      for (const mn of spec.meshNames) {
        if (!materialIdByMeshName.has(mn)) {
          materialIdByMeshName.set(mn, resolved.id)
        }
        appendMeshMat(mn, resolved.id)
        for (const alias of extracted.meshNameAliases?.[mn] ?? []) {
          if (!materialIdByMeshName.has(alias)) {
            materialIdByMeshName.set(alias, resolved.id)
          }
          appendMeshMat(alias, resolved.id)
        }
      }
    }
    if (extracted.materials.length === 1 || !spec.meshNames || spec.meshNames.length === 0) {
      if (!materialIdByMeshName.has("*")) {
        materialIdByMeshName.set("*", resolved.id)
      }
      appendMeshMat("*", resolved.id)
    }
  }

  // Collect target subtree IDs (target node + all descendants)
  const subtreeIds = new Set<string>([targetNodeId])
  const queue = [targetNodeId]
  while (queue.length > 0) {
    const parentId = queue.shift()!
    for (const candidate of nodes) {
      if (candidate.parentId === parentId && !subtreeIds.has(candidate.id)) {
        subtreeIds.add(candidate.id)
        queue.push(candidate.id)
      }
    }
  }

  const isDescendantMeshNode = (node: TwinSceneNode): boolean => {
    if (node.id === targetNodeId || !subtreeIds.has(node.id)) return false
    const kpt = typeof node.props?.kitPieceType === "string" ? node.props.kitPieceType : ""
    if (
      kpt === "model-manager-v2" ||
      kpt === "piece-group" ||
      kpt === "animation" ||
      kpt === "model-path" ||
      node.props?.gltfSubGroup === true
    ) {
      return false
    }
    return (
      node.kind === "gltfModel" ||
      kpt === "mesh" ||
      kpt === "inline-library-mesh" ||
      kpt === "inline-primitive-leaf" ||
      node.props?.gltfSubMesh === true
    )
  }

  // Identify true leaf meshes in the subtree so intermediate containers (e.g. hull / center /
  // turbine grab) and the model-piece-v2 root do NOT double-bind materials or inflate ref counts.
  const descendantMeshNodes = nodes.filter(isDescendantMeshNode)
  const parentIdsWithMeshChildren = new Set<string>()
  for (const desc of descendantMeshNodes) {
    if (desc.parentId) parentIdsWithMeshChildren.add(desc.parentId)
  }
  const leafMeshIds = new Set<string>()
  for (const desc of descendantMeshNodes) {
    if (!parentIdsWithMeshChildren.has(desc.id)) {
      leafMeshIds.add(desc.id)
    }
  }

  const boundRegisteredIds = new Set<string>()
  let nodesChanged = false
  let nextNodes: TwinSceneNode[] = nodes.map((node) => {
    if (!subtreeIds.has(node.id)) return node
    const kpt = typeof node.props?.kitPieceType === "string" ? node.props.kitPieceType : ""
    if (kpt === "model-manager-v2" || kpt === "piece-group" || kpt === "animation") {
      return node
    }

    if (leafMeshIds.size > 0) {
      // Sub-mesh hierarchy exists: bind ONLY onto leaf mesh nodes.
      if (!leafMeshIds.has(node.id)) return node
      const lookupKeys = [
        typeof node.props?.gltfMeshName === "string" ? node.props.gltfMeshName.trim() : "",
        typeof node.props?.gltfNodeName === "string" ? node.props.gltfNodeName.trim() : "",
        node.name.trim(),
      ].filter(Boolean)

      let matchedMatIds: string[] | undefined
      let matchedPrimary: string | undefined
      for (const key of lookupKeys) {
        const list = materialIdsByMeshName.get(key)
        if (list && list.length > 0) {
          matchedMatIds = list
          matchedPrimary = materialIdByMeshName.get(key) ?? list[0]
          break
        }
      }
      if (!matchedMatIds) {
        matchedMatIds = materialIdsByMeshName.get("*")
        matchedPrimary = materialIdByMeshName.get("*") ?? matchedMatIds?.[0]
      }
      if (!matchedPrimary && (!matchedMatIds || matchedMatIds.length === 0)) {
        return node
      }
      if (matchedPrimary) boundRegisteredIds.add(matchedPrimary)
      for (const mid of matchedMatIds ?? []) boundRegisteredIds.add(mid)

      const prevBound = Array.isArray(node.props?.boundMaterialIds)
        ? (node.props.boundMaterialIds as string[])
        : []
      const nextBound =
        matchedMatIds && matchedMatIds.length > 0
          ? Array.from(new Set([...prevBound, ...matchedMatIds]))
          : prevBound
      const nextMaterialId = node.materialId ?? matchedPrimary

      if (nextMaterialId === node.materialId && nextBound.length === prevBound.length) {
        return node
      }
      nodesChanged = true
      return {
        ...node,
        ...(nextMaterialId ? { materialId: nextMaterialId } : {}),
        props: {
          ...node.props,
          ...(nextBound.length > 0 ? { boundMaterialIds: nextBound } : {}),
        },
      }
    }

    // Unexpanded single root gltfModel (e.g. direct file upload without manifest sub-meshes):
    // Track all extracted PBR materials in `boundMaterialIds`, and only assign root `materialId`
    // for single-material models so multi-material GLBs keep per-mesh material fidelity in engine-rs.
    if (node.id !== targetNodeId) return node
    for (const mid of registeredMaterialIds) boundRegisteredIds.add(mid)
    const prevBound = Array.isArray(node.props?.boundMaterialIds)
      ? (node.props.boundMaterialIds as string[])
      : []
    const nextBound = Array.from(new Set([...prevBound, ...registeredMaterialIds]))
    const nextMaterialId =
      node.materialId ?? (registeredMaterialIds.length === 1 ? registeredMaterialIds[0] : undefined)

    if (nextMaterialId === node.materialId && nextBound.length === prevBound.length) {
      return node
    }
    nodesChanged = true
    return {
      ...node,
      ...(nextMaterialId ? { materialId: nextMaterialId } : {}),
      props: {
        ...node.props,
        ...(nextBound.length > 0 ? { boundMaterialIds: nextBound } : {}),
      },
    }
  })

  // Fallback for library models whose manifest layerTree node names differ from internal GLB mesh
  // names: bind any remaining unmatched materials to `boundMaterialIds` on the sole leaf (or root)
  // without assigning root `materialId` on multi-material models.
  const unboundRegisteredIds = registeredMaterialIds.filter((id) => !boundRegisteredIds.has(id))
  if (leafMeshIds.size > 0 && unboundRegisteredIds.length > 0) {
    const fallbackHolderId =
      leafMeshIds.size === 1 ? Array.from(leafMeshIds)[0]! : targetNodeId
    nextNodes = nextNodes.map((node) => {
      if (node.id !== fallbackHolderId) return node
      const prevBound = Array.isArray(node.props?.boundMaterialIds)
        ? (node.props.boundMaterialIds as string[])
        : []
      const nextBound = Array.from(new Set([...prevBound, ...unboundRegisteredIds]))
      const nextMaterialId =
        node.materialId ??
        (fallbackHolderId !== targetNodeId && registeredMaterialIds.length === 1
          ? registeredMaterialIds[0]
          : undefined)
      if (nextMaterialId === node.materialId && nextBound.length === prevBound.length) {
        return node
      }
      nodesChanged = true
      return {
        ...node,
        ...(nextMaterialId ? { materialId: nextMaterialId } : {}),
        props: {
          ...node.props,
          boundMaterialIds: nextBound,
        },
      }
    })
  }

  if (createdCount === 0 && !nodesChanged) {
    return { nextScene: scene, registeredMaterialIds, createdCount: 0 }
  }

  return {
    nextScene: {
      ...scene,
      materials: nextMaterials,
      nodes: nextNodes,
    },
    registeredMaterialIds,
    createdCount,
  }
}
