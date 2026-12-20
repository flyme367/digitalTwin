import {
  configSchemaModules as virtualConfigSchemaModules,
  manifestModules as virtualManifestModules,
} from "virtual:modellib-reference"
import type { Twin3DPreset } from "@/lib/editorTypes"

/** Supported ShanHaiBi 3D model library category slugs owned by the modellib pipeline. */
export type ModelLibSlug = "equipment" | "traffic" | "people-animals" | "environment"

/** Supplemental modellib category slugs that augment existing categories alongside hand-authored presets. */
export type SupplementalModelLibSlug = "industrial-kit" | "vehicles"

/** Expanded modellib category slugs backed by Blender-generated manifests & root index. */
export type ExpandedModelLibSlug =
  | "ai-samples"
  | "vegetation"
  | "buildings"
  | "outdoor"
  | "furniture"
  | "samples"
  | "sprites"
  | "traffic-kit"
  | "agri-kit"
  | "interior-kit"
  | "datacenter-kit"
  | "medical-kit"
  | "military-kit"
  | "crops-kit"

/** Union of all 20 modellib folder slugs. */
export type AnyModelLibSlug = ModelLibSlug | SupplementalModelLibSlug | ExpandedModelLibSlug

/** Maps each modellib folder slug to its Chinese secondary category label in TWIN_3D_CATEGORY_TREE. */
export const MODEL_LIB_CATEGORY_BY_SLUG: Record<ModelLibSlug, string> = {
  equipment: "设备",
  traffic: "交通设施",
  "people-animals": "人和动物",
  environment: "环境",
}

/** Maps supplemental modellib folder slugs to their Chinese secondary category labels. */
export const SUPPLEMENTAL_MODEL_LIB_CATEGORY_BY_SLUG: Record<SupplementalModelLibSlug, string> = {
  "industrial-kit": "工业套件",
  vehicles: "交通工具",
}

const EXPANDED_MODEL_LIB_CATEGORY_BY_SLUG: Record<ExpandedModelLibSlug, string> = {
  "ai-samples": "AI建模",
  vegetation: "植被",
  buildings: "建筑物",
  outdoor: "室外装饰",
  furniture: "家具装饰",
  samples: "商品样品",
  sprites: "精灵图",
  "traffic-kit": "交通套件",
  "agri-kit": "农业基础",
  "interior-kit": "室内家具",
  "datacenter-kit": "机房套件",
  "medical-kit": "医疗设备",
  "military-kit": "军事模型",
  "crops-kit": "农作物",
}

const ALL_MODEL_LIB_CATEGORY_BY_SLUG: Record<AnyModelLibSlug, string> = {
  ...MODEL_LIB_CATEGORY_BY_SLUG,
  ...SUPPLEMENTAL_MODEL_LIB_CATEGORY_BY_SLUG,
  ...EXPANDED_MODEL_LIB_CATEGORY_BY_SLUG,
}

const MODEL_LIB_SUBGROUP_BY_SLUG: Partial<Record<AnyModelLibSlug, string>> = {
  "ai-samples": "基础模型",
  "traffic-kit": "模型套件",
  "agri-kit": "模型套件",
  "industrial-kit": "模型套件",
  "interior-kit": "模型套件",
  "datacenter-kit": "模型套件",
  "medical-kit": "模型套件",
  "military-kit": "模型套件",
  "crops-kit": "模型套件",
  vehicles: "模型库",
}

/** Reverse map from Chinese category label to modellib folder slug. */
export const MODEL_LIB_SLUG_BY_CATEGORY: Record<string, ModelLibSlug> = {
  设备: "equipment",
  交通设施: "traffic",
  人和动物: "people-animals",
  环境: "environment",
}

const ALL_MODEL_LIB_SLUG_BY_CATEGORY: Record<string, AnyModelLibSlug> = {
  ...MODEL_LIB_SLUG_BY_CATEGORY,
  工业套件: "industrial-kit",
  交通工具: "vehicles",
  AI建模: "ai-samples",
  植被: "vegetation",
  建筑物: "buildings",
  室外装饰: "outdoor",
  家具装饰: "furniture",
  商品样品: "samples",
  精灵图: "sprites",
  交通套件: "traffic-kit",
  农业基础: "agri-kit",
  室内家具: "interior-kit",
  机房套件: "datacenter-kit",
  医疗设备: "medical-kit",
  军事模型: "military-kit",
  农作物: "crops-kit",
}

export interface ModelLibLayerTreeNode {
  name: string
  type?: string
  children?: ModelLibLayerTreeNode[]
}

export interface ModelLibMaterialSpec {
  name: string
  gltfMaterialName?: string
  albedoColor: string
  metallic: number
  roughness: number
  emissiveColor?: string
  emissiveIntensity?: number
  alpha?: number
  transparencyMode?: "opaque" | "alphaTest" | "alphaBlend" | "alphaTestAndBlend"
  alphaCutoff?: number
  ior?: number
  doubleSided?: boolean
  meshNames?: string[]
}

export interface ModelLibManifestItem {
  id: string
  name: string
  tertiaryTag: string
  tertiaryTags?: string[]
  premium: boolean
  thumb: string
  thumbUrl?: string
  glbUrl?: string
  approxSizeMeters: [number, number, number]
  description: string
  configSchema?: string
  layerTree: ModelLibLayerTreeNode[]
  materials?: ModelLibMaterialSpec[]
  visualEffects: string[]
  notes?: string
  tags: string[]
}

export interface ModelLibManifest {
  category: string
  subGroup?: string
  slug: AnyModelLibSlug
  tertiaryTags: string[]
  items: ModelLibManifestItem[]
}

export type ModelLibFieldOption =
  | string
  | number
  | boolean
  | { label: string; value: string | number | boolean }

export interface ModelLibFieldDependency {
  key?: string
  field?: string
  equals?: unknown
  value?: unknown
  notEquals?: unknown
}

export interface ModelLibConfigField {
  key: string
  label: string
  control: string
  default?: unknown
  min?: number
  max?: number
  step?: number
  unit?: string
  options?: ModelLibFieldOption[]
  dependsOn?: ModelLibFieldDependency | Record<string, unknown>
  description?: string
}

export interface ModelLibConfigSection {
  title: string
  fields: ModelLibConfigField[]
}

export interface ModelLibVisualEffectDef {
  key: string
  label: string
  fields: ModelLibConfigField[]
  defaultEnabled?: boolean
}

export type ModelLibLayerAssociation = Record<string, unknown>

export interface ModelLibConfigSchema {
  id: string
  appliesTo: string[]
  sections: ModelLibConfigSection[]
  layerAssociation?: ModelLibLayerAssociation
  visualEffects: ModelLibVisualEffectDef[]
  screenshots: string[]
}

export interface ModelLibItemMeta {
  presetId: string
  slug: AnyModelLibSlug
  category: string
  item: ModelLibManifestItem
  schema?: ModelLibConfigSchema
}

function asString(value: unknown, fallback = ""): string {
  return typeof value === "string" ? value.trim() : fallback
}

function asStringArray(value: unknown): string[] {
  if (!Array.isArray(value)) return []
  return value.map((v) => asString(v)).filter(Boolean)
}

function asSizeTuple(value: unknown, fallback: [number, number, number] = [1.6, 1.6, 1.6]): [number, number, number] {
  if (!Array.isArray(value) || value.length < 3) return [...fallback]
  const out: [number, number, number] = [...fallback]
  for (let i = 0; i < 3; i += 1) {
    const n = Number(value[i])
    if (Number.isFinite(n) && n > 0) {
      out[i] = Number(n.toFixed(3))
    }
  }
  return out
}

function parseMaterialSpecs(raw: unknown): ModelLibMaterialSpec[] {
  if (!Array.isArray(raw)) return []
  const result: ModelLibMaterialSpec[] = []
  for (const entry of raw) {
    if (!entry || typeof entry !== "object") continue
    const rec = entry as Record<string, unknown>
    const name = asString(rec.name)
    if (!name) continue
    const gltfMaterialName = asString(rec.gltfMaterialName)
    const albedoColor = asString(rec.albedoColor, "#cbd5e1")
    const metallic =
      typeof rec.metallic === "number" && Number.isFinite(rec.metallic)
        ? Math.max(0, Math.min(1, rec.metallic))
        : 0.25
    const roughness =
      typeof rec.roughness === "number" && Number.isFinite(rec.roughness)
        ? Math.max(0.04, Math.min(1, rec.roughness))
        : 0.52
    const emissiveColor = asString(rec.emissiveColor)
    const emissiveIntensity =
      typeof rec.emissiveIntensity === "number" && Number.isFinite(rec.emissiveIntensity)
        ? Math.max(0, Math.min(16, rec.emissiveIntensity))
        : undefined
    const alpha =
      typeof rec.alpha === "number" && Number.isFinite(rec.alpha)
        ? Math.max(0, Math.min(1, rec.alpha))
        : undefined
    const rawTransparency = asString(rec.transparencyMode)
    const transparencyMode =
      rawTransparency === "opaque" ||
      rawTransparency === "alphaTest" ||
      rawTransparency === "alphaBlend" ||
      rawTransparency === "alphaTestAndBlend"
        ? rawTransparency
        : undefined
    const alphaCutoff =
      typeof rec.alphaCutoff === "number" && Number.isFinite(rec.alphaCutoff)
        ? Math.max(0, Math.min(1, rec.alphaCutoff))
        : undefined
    const ior =
      typeof rec.ior === "number" && Number.isFinite(rec.ior)
        ? Math.max(1, Math.min(3, rec.ior))
        : undefined
    const doubleSided = typeof rec.doubleSided === "boolean" ? rec.doubleSided : undefined
    const meshNames = asStringArray(rec.meshNames)
    result.push({
      name,
      ...(gltfMaterialName ? { gltfMaterialName } : {}),
      albedoColor,
      metallic,
      roughness,
      ...(emissiveColor ? { emissiveColor } : {}),
      ...(emissiveIntensity !== undefined ? { emissiveIntensity } : {}),
      ...(alpha !== undefined ? { alpha } : {}),
      ...(transparencyMode ? { transparencyMode } : {}),
      ...(alphaCutoff !== undefined ? { alphaCutoff } : {}),
      ...(ior !== undefined ? { ior } : {}),
      ...(doubleSided !== undefined ? { doubleSided } : {}),
      ...(meshNames.length > 0 ? { meshNames } : {}),
    })
  }
  return result
}

function parseLayerTreeNodes(raw: unknown): ModelLibLayerTreeNode[] {
  if (!Array.isArray(raw)) return []
  const result: ModelLibLayerTreeNode[] = []
  for (const entry of raw) {
    if (!entry || typeof entry !== "object") continue
    const rec = entry as Record<string, unknown>
    const name = asString(rec.name)
    if (!name) continue
    const nodeType = asString(rec.type)
    const children = parseLayerTreeNodes(rec.children)
    result.push({
      name,
      ...(nodeType ? { type: nodeType } : {}),
      ...(children.length > 0 ? { children } : {}),
    })
  }
  return result
}

function parseConfigFields(raw: unknown): ModelLibConfigField[] {
  if (!Array.isArray(raw)) return []
  const fields: ModelLibConfigField[] = []
  for (const entry of raw) {
    if (!entry || typeof entry !== "object") continue
    const rec = entry as Record<string, unknown>
    const key = asString(rec.key)
    if (!key) continue
    const label = asString(rec.label, key)
    const control = asString(rec.control, "input")
    const field: ModelLibConfigField = {
      key,
      label,
      control,
    }
    if ("default" in rec) field.default = rec.default
    if (typeof rec.min === "number" && Number.isFinite(rec.min)) field.min = rec.min
    if (typeof rec.max === "number" && Number.isFinite(rec.max)) field.max = rec.max
    if (typeof rec.step === "number" && Number.isFinite(rec.step)) field.step = rec.step
    const unit = asString(rec.unit)
    if (unit) field.unit = unit
    if (Array.isArray(rec.options)) field.options = rec.options as ModelLibFieldOption[]
    if (rec.dependsOn && typeof rec.dependsOn === "object") {
      field.dependsOn = rec.dependsOn as ModelLibFieldDependency
    }
    const description = asString(rec.description)
    if (description) field.description = description
    fields.push(field)
  }
  return fields
}

/** Validates and normalizes a raw `config/<schemaId>.json` payload. */
export function parseModelLibConfigSchema(
  raw: unknown,
  fallbackId = "",
): ModelLibConfigSchema | null {
  if (!raw || typeof raw !== "object") return null
  const rec = raw as Record<string, unknown>
  const id = asString(rec.id, fallbackId)
  if (!id) return null

  const sections: ModelLibConfigSection[] = []
  if (Array.isArray(rec.sections)) {
    for (const sec of rec.sections) {
      if (!sec || typeof sec !== "object") continue
      const secRec = sec as Record<string, unknown>
      const title = asString(secRec.title, "基础设置")
      const fields = parseConfigFields(secRec.fields)
      sections.push({ title, fields })
    }
  }

  const visualEffects: ModelLibVisualEffectDef[] = []
  if (Array.isArray(rec.visualEffects)) {
    for (const fx of rec.visualEffects) {
      if (!fx || typeof fx !== "object") continue
      const fxRec = fx as Record<string, unknown>
      const key = asString(fxRec.key)
      if (!key) continue
      const label = asString(fxRec.label, key)
      const fields = parseConfigFields(fxRec.fields)
      visualEffects.push({
        key,
        label,
        fields,
        ...(typeof fxRec.defaultEnabled === "boolean"
          ? { defaultEnabled: fxRec.defaultEnabled }
          : {}),
      })
    }
  }

  const layerAssociation =
    rec.layerAssociation && typeof rec.layerAssociation === "object" && !Array.isArray(rec.layerAssociation)
      ? (rec.layerAssociation as ModelLibLayerAssociation)
      : undefined

  return {
    id,
    appliesTo: asStringArray(rec.appliesTo),
    sections,
    ...(layerAssociation ? { layerAssociation } : {}),
    visualEffects,
    screenshots: asStringArray(rec.screenshots),
  }
}

/** Validates and normalizes a raw `reference/<slug>/manifest.json` payload. */
export function parseModelLibManifest(
  raw: unknown,
  expectedSlug?: AnyModelLibSlug,
): ModelLibManifest | null {
  if (!raw || typeof raw !== "object") return null
  const rec = raw as Record<string, unknown>
  const rawSlug = asString(rec.slug, expectedSlug ?? "")
  if (!(rawSlug in ALL_MODEL_LIB_CATEGORY_BY_SLUG)) return null
  const slug = rawSlug as AnyModelLibSlug
  const category = asString(rec.category, ALL_MODEL_LIB_CATEGORY_BY_SLUG[slug])
  const subGroup = asString(rec.subGroup, MODEL_LIB_SUBGROUP_BY_SLUG[slug] ?? "")

  const items: ModelLibManifestItem[] = []
  if (Array.isArray(rec.items)) {
    for (const entry of rec.items) {
      if (!entry || typeof entry !== "object") continue
      const itemRec = entry as Record<string, unknown>
      const id = asString(itemRec.id)
      const name = asString(itemRec.name)
      if (!id || !name) continue
      const tertiaryTag = asString(itemRec.tertiaryTag)
      const tertiaryTags = asStringArray(itemRec.tertiaryTags)
      const configSchema = asString(itemRec.configSchema)
      const notes = asString(itemRec.notes)
      const thumbUrl = asString(itemRec.thumbUrl)
      const glbUrl = asString(itemRec.glbUrl) || asString(itemRec.glb)
      const materials = parseMaterialSpecs(itemRec.materials)
      items.push({
        id,
        name,
        tertiaryTag,
        ...(tertiaryTags.length > 0 ? { tertiaryTags } : {}),
        premium: itemRec.premium === true,
        thumb: asString(itemRec.thumb),
        ...(thumbUrl ? { thumbUrl } : {}),
        ...(glbUrl ? { glbUrl } : {}),
        approxSizeMeters: asSizeTuple(itemRec.approxSizeMeters),
        description: asString(itemRec.description),
        ...(configSchema ? { configSchema } : {}),
        layerTree: parseLayerTreeNodes(itemRec.layerTree),
        ...(materials.length > 0 ? { materials } : {}),
        visualEffects: asStringArray(itemRec.visualEffects),
        ...(notes ? { notes } : {}),
        tags: asStringArray(itemRec.tags),
      })
    }
  }

  return {
    category,
    ...(subGroup ? { subGroup } : {}),
    slug,
    tertiaryTags: asStringArray(rec.tertiaryTags),
    items,
  }
}

/** Resolves a manifest item's thumbnail to a local `/kits/modellib/thumbs/...` static path. */
export function resolveModelLibThumbUrl(slug: AnyModelLibSlug, item: ModelLibManifestItem): string {
  const candidate = item.thumb
  if (candidate.startsWith("/kits/")) return candidate
  if (candidate.startsWith("thumbs/")) return `/kits/modellib/${candidate}`
  if (candidate && !candidate.includes("://")) {
    return `/kits/modellib/thumbs/${slug}/${candidate.replace(/^\/+/, "")}`
  }
  if (item.thumbUrl?.startsWith("/kits/")) return item.thumbUrl
  return `/kits/modellib/thumbs/${slug}/${item.id}.webp`
}

/** Resolves a manifest item's GLB model asset to a local `/kits/modellib/glb/...` static path. */
export function resolveModelLibGlbUrl(slug: AnyModelLibSlug, item: ModelLibManifestItem): string {
  const candidate = item.glbUrl ?? ""
  if (candidate.startsWith("/kits/")) return candidate
  if (candidate.startsWith("glb/")) return `/kits/modellib/${candidate}`
  if (candidate && !candidate.includes("://")) {
    return `/kits/modellib/glb/${slug}/${candidate.replace(/^\/+/, "")}`
  }
  return `/kits/modellib/glb/${slug}/${item.id}.glb`
}

/** Builds the canonical preset ID for a manifest item without double-prefixing. */
export function buildModelLibPresetId(slug: AnyModelLibSlug, itemId: string): string {
  if (itemId.startsWith("3d-modellib-")) return itemId
  if (itemId.startsWith(`${slug}-`)) return `3d-modellib-${itemId}`
  return `3d-modellib-${slug}-${itemId}`
}

/** Derives deduplicated tertiary filter pills (always prefixed with `全部`) for a manifest. */
export function buildModelLibTertiaryTags(manifest: ModelLibManifest): string[] {
  const populated = new Set<string>()
  for (const item of manifest.items) {
    if (item.tertiaryTag) populated.add(item.tertiaryTag)
    for (const extraTag of item.tertiaryTags ?? []) {
      if (extraTag) populated.add(extraTag)
    }
  }
  const ordered: string[] = ["全部"]
  const seen = new Set<string>(["全部"])

  for (const rawTag of manifest.tertiaryTags) {
    const tag = rawTag.trim()
    if (!tag || seen.has(tag)) continue
    if (populated.size === 0 || populated.has(tag)) {
      seen.add(tag)
      ordered.push(tag)
    }
  }
  for (const tag of populated) {
    if (seen.has(tag)) continue
    seen.add(tag)
    ordered.push(tag)
  }
  return ordered
}

/** Converts a parsed `manifest.json` + schema map into editor `Twin3DPreset` items. */
export function buildModelLibPresetsFromManifest(
  manifest: ModelLibManifest,
  schemas?: ReadonlyMap<string, ModelLibConfigSchema>,
): Twin3DPreset[] {
  const categoryLabel = ALL_MODEL_LIB_CATEGORY_BY_SLUG[manifest.slug] ?? manifest.category
  const subGroup = manifest.subGroup || MODEL_LIB_SUBGROUP_BY_SLUG[manifest.slug] || "模型库"
  const presets: Twin3DPreset[] = []

  for (const item of manifest.items) {
    const presetId = buildModelLibPresetId(manifest.slug, item.id)
    const glbUrl = resolveModelLibGlbUrl(manifest.slug, item)
    const thumbnailUrl = resolveModelLibThumbUrl(manifest.slug, item)
    const schema = item.configSchema ? schemas?.get(item.configSchema) : undefined
    const mergedFxKeys = Array.from(
      new Set([
        ...item.visualEffects,
        ...(schema?.visualEffects.map((fx) => fx.key) ?? []),
      ]),
    )
    const tagSet = new Set<string>([
      subGroup,
      categoryLabel,
      manifest.slug,
      ...(item.tertiaryTag ? [item.tertiaryTag] : []),
      ...(item.tertiaryTags ?? []),
      item.name,
      item.id,
      ...(item.configSchema ? [item.configSchema] : []),
      ...item.tags,
      ".glb",
    ])

    const nodeProps: Record<string, unknown> = {
      gltfUrl: glbUrl,
      modelUrl: glbUrl,
      catalogSubCategory: categoryLabel,
      ...(item.tertiaryTag ? { catalogTag: item.tertiaryTag } : {}),
      isLibraryModel: true,
      originAtBase: true,
      modellibSlug: manifest.slug,
      modellibItemId: item.id,
      ...(item.premium ? { vipBadge: true } : {}),
      ...(item.configSchema ? { configSchema: item.configSchema } : {}),
      ...(mergedFxKeys.length > 0 ? { visualEffectKeys: mergedFxKeys } : {}),
    }

    presets.push({
      id: presetId,
      name: item.name,
      category: "3d",
      twinCategory: "model",
      subGroup,
      subCategory: categoryLabel,
      ...(item.tertiaryTag ? { tertiaryTag: item.tertiaryTag } : {}),
      ...(item.tertiaryTags && item.tertiaryTags.length > 0
        ? { tertiaryTags: [...item.tertiaryTags] }
        : {}),
      themes: ["dark", "light", "asset"],
      description:
        item.description ||
        `${subGroup} · ${categoryLabel}${item.tertiaryTag ? ` · ${item.tertiaryTag}` : ""}（${item.name}）`,
      thumbnailUrl,
      defaultSize2D: [220, 200, 1],
      defaultSize3D: [...item.approxSizeMeters],
      defaultColor: [0.85, 0.88, 0.92],
      itemKind: "node",
      nodeKind: "gltfModel",
      assetUrl: glbUrl,
      nodeProps,
      tags: Array.from(tagSet),
    })
  }

  return presets
}

// Auto-discover reference manifests & config schemas from backend‌/kits/modellib/reference/ via virtual module.
const manifestGlobModules = virtualManifestModules
const configSchemaGlobModules = virtualConfigSchemaModules

const LOADED_CONFIG_SCHEMAS = new Map<string, ModelLibConfigSchema>()
for (const [modulePath, raw] of Object.entries(configSchemaGlobModules)) {
  const filename = modulePath.split("/").pop()?.replace(/\.json$/i, "") ?? ""
  const parsed = parseModelLibConfigSchema(raw, filename)
  if (parsed) {
    LOADED_CONFIG_SCHEMAS.set(parsed.id, parsed)
  }
}

const LOADED_MANIFESTS = new Map<AnyModelLibSlug, ModelLibManifest>()
for (const [modulePath, raw] of Object.entries(manifestGlobModules)) {
  const match = /\/reference\/([^/]+)\/manifest\.json$/i.exec(modulePath)
  const slugHint = match?.[1] as AnyModelLibSlug | undefined
  const parsed = parseModelLibManifest(raw, slugHint)
  if (parsed && parsed.items.length > 0) {
    LOADED_MANIFESTS.set(parsed.slug, parsed)
  }
}

const ITEM_META_BY_ID = new Map<string, ModelLibItemMeta>()
for (const manifest of LOADED_MANIFESTS.values()) {
  const category = ALL_MODEL_LIB_CATEGORY_BY_SLUG[manifest.slug] ?? manifest.category
  for (const item of manifest.items) {
    const presetId = buildModelLibPresetId(manifest.slug, item.id)
    const schema = item.configSchema ? LOADED_CONFIG_SCHEMAS.get(item.configSchema) : undefined
    const meta: ModelLibItemMeta = {
      presetId,
      slug: manifest.slug,
      category,
      item,
      ...(schema ? { schema } : {}),
    }
    ITEM_META_BY_ID.set(presetId, meta)
    ITEM_META_BY_ID.set(`${manifest.slug}:${item.id}`, meta)
    if (!ITEM_META_BY_ID.has(item.id)) {
      ITEM_META_BY_ID.set(item.id, meta)
    }
  }
}

function resolveSlug(slugOrCategory: string): AnyModelLibSlug | null {
  if (slugOrCategory in ALL_MODEL_LIB_CATEGORY_BY_SLUG) {
    return slugOrCategory as AnyModelLibSlug
  }
  return ALL_MODEL_LIB_SLUG_BY_CATEGORY[slugOrCategory] ?? null
}

/** Returns true if a non-empty `manifest.json` is loaded on disk for the given slug or category label. */
export function hasLoadedModelLibManifest(slugOrCategory: string): boolean {
  const slug = resolveSlug(slugOrCategory)
  return slug ? LOADED_MANIFESTS.has(slug) : false
}

/** Returns the parsed manifest for a slug or Chinese category label, if loaded from disk. */
export function getLoadedModelLibManifest(slugOrCategory: string): ModelLibManifest | undefined {
  const slug = resolveSlug(slugOrCategory)
  return slug ? LOADED_MANIFESTS.get(slug) : undefined
}

/** Returns a parsed config schema by `<schemaId>`, if loaded from disk. */
export function getModelLibConfigSchema(schemaId?: string): ModelLibConfigSchema | undefined {
  if (!schemaId) return undefined
  return LOADED_CONFIG_SCHEMAS.get(schemaId)
}

/** Returns all loaded config schemas indexed by schema ID. */
export function getAllLoadedModelLibConfigSchemas(): ReadonlyMap<string, ModelLibConfigSchema> {
  return LOADED_CONFIG_SCHEMAS
}

/** Looks up manifest item metadata & associated config schema by presetId, itemId, or `slug:itemId`. */
export function getModelLibItemMeta(
  presetOrItemId?: string,
  slugHint?: string,
): ModelLibItemMeta | undefined {
  if (!presetOrItemId && !slugHint) return undefined
  if (slugHint && presetOrItemId) {
    const scoped = ITEM_META_BY_ID.get(`${slugHint}:${presetOrItemId}`)
    if (scoped) return scoped
  }
  if (presetOrItemId) {
    return ITEM_META_BY_ID.get(presetOrItemId)
  }
  return undefined
}

/** Resolves the `ModelLibLayerTreeNode[]` template for a preset or library item, if declared in its manifest. */
export function getModelLibLayerTreeTemplate(
  presetOrItemId?: string,
  slugHint?: string,
): readonly ModelLibLayerTreeNode[] {
  return getModelLibItemMeta(presetOrItemId, slugHint)?.item.layerTree ?? []
}

/** Resolves the `ModelLibConfigSchema` associated with a preset or node's props. */
export function getModelLibConfigSchemaForNode(
  props?: Readonly<Record<string, unknown>>,
  presetIdFallback?: string,
): ModelLibConfigSchema | undefined {
  const directSchemaId = typeof props?.configSchema === "string" ? props.configSchema.trim() : ""
  if (directSchemaId) {
    const found = LOADED_CONFIG_SCHEMAS.get(directSchemaId)
    if (found) return found
  }
  const slug = typeof props?.modellibSlug === "string" ? props.modellibSlug : undefined
  const itemId = typeof props?.modellibItemId === "string" ? props.modellibItemId : undefined
  const presetId =
    typeof props?.presetId === "string" && props.presetId.trim()
      ? props.presetId
      : presetIdFallback
  return (
    getModelLibItemMeta(itemId, slug)?.schema ??
    getModelLibItemMeta(presetId, slug)?.schema
  )
}

/** Returns tertiary filter pills for one of the 4 target categories, backed by manifest when present. */
export function getModelLibTertiaryTags(
  subCategory: string,
  fallbackTags: readonly string[],
): string[] {
  const manifest = getLoadedModelLibManifest(subCategory)
  if (!manifest) return [...fallbackTags]
  return buildModelLibTertiaryTags(manifest)
}

/**
 * Builds presets for all 4 target ShanHaiBi model categories (`设备`, `交通设施`, `人和动物`, `环境`).
 * Strictly sourced from `backend‌/kits/modellib/reference/<slug>/manifest.json`; never falls back to primitive boxes/cylinders.
 */
export function buildModelLibPresetsForAllTargetCategories(): Twin3DPreset[] {
  const presets: Twin3DPreset[] = []
  for (const slug of Object.keys(MODEL_LIB_CATEGORY_BY_SLUG) as ModelLibSlug[]) {
    const categoryLabel = MODEL_LIB_CATEGORY_BY_SLUG[slug]
    const manifest = LOADED_MANIFESTS.get(slug)
    if (!manifest || manifest.items.length === 0) {
      console.error(
        `[twin3dModelLibCatalog] 缺失或空模型库 manifest (${slug} / ${categoryLabel})，已禁止回退至几何体占位模型`,
      )
      continue
    }
    presets.push(...buildModelLibPresetsFromManifest(manifest, LOADED_CONFIG_SCHEMAS))
  }
  return presets
}

const GAP_EXPANSION_SLUGS: readonly AnyModelLibSlug[] = [
  "buildings",
  "vehicles",
  "outdoor",
  "furniture",
  "samples",
  "traffic-kit",
  "agri-kit",
  "interior-kit",
  "datacenter-kit",
  "medical-kit",
  "military-kit",
  "crops-kit",
]

/** Builds presets for supplemental manifest-backed categories (e.g. `工业套件`, `交通工具` baseline). */
export function buildSupplementalModelLibPresets(): Twin3DPreset[] {
  const presets: Twin3DPreset[] = []
  for (const slug of Object.keys(SUPPLEMENTAL_MODEL_LIB_CATEGORY_BY_SLUG) as SupplementalModelLibSlug[]) {
    const manifest = LOADED_MANIFESTS.get(slug)
    if (!manifest || manifest.items.length === 0) {
      continue
    }
    const built = buildModelLibPresetsFromManifest(manifest, LOADED_CONFIG_SCHEMAS)
    if (slug === "vehicles") {
      // Keep baseline supplemental preset (`hatchback-white`); newly generated vehicles are appended in buildGapModelLibPresets().
      const baseline = built.filter((p) => p.id === "3d-modellib-vehicles-hatchback-white")
      presets.push(...baseline)
    } else {
      presets.push(...built)
    }
  }
  return presets
}

/**
 * Builds presets for all 523 Blender-generated gap models across the 12 expansion categories,
 * skipping any GLB URL already registered by legacy/baseline presets so every GLB on disk is indexed once.
 */
export function buildGapModelLibPresets(existingAssetUrls: ReadonlySet<string>): Twin3DPreset[] {
  const presets: Twin3DPreset[] = []
  for (const slug of GAP_EXPANSION_SLUGS) {
    const manifest = LOADED_MANIFESTS.get(slug)
    if (!manifest || manifest.items.length === 0) {
      continue
    }
    for (const preset of buildModelLibPresetsFromManifest(manifest, LOADED_CONFIG_SCHEMAS)) {
      if (preset.assetUrl && existingAssetUrls.has(preset.assetUrl)) {
        continue
      }
      presets.push(preset)
    }
  }
  return presets
}
