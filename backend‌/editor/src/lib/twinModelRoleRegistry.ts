/**
 * Single Source-of-Truth Registry for the 6 Official ShanHaiBi v4.7.14 Model Categories
 * (`场景模型`, `网格模型`, `网格模型实例`, `模型组`, `库模型`, `植被笔刷`) and their 5 derived
 * sub-roles (`源网格组`, `库模型实例`, `内联库高性能模型`, `模型路径`, `植被容器`).
 *
 * Unifies:
 * 1. Right-side default configuration panels, section lists, & 1:1 official default value resets
 * 2. Left-side catalog entry pills & existing 3D preset classification
 * 3. Layer-tree right-click context menu & inspector header quick-action specs
 * 4. 3D viewport floating contextual toolbar routing
 *
 * Pure TypeScript, ZERO React / DOM / JSON-blob dependencies (publish-safe & SSR-safe).
 */

import type { Twin3DPreset } from "@/lib/editorTypes"
import {
  resolveModelInspectorRole,
  type ModelInspectorRole,
} from "@/lib/twinModelAuthoring"
import type { TwinSceneNode, TwinVector3 } from "@/lib/twinSceneTypes"

/** The 6 top-level official manual Model (`模型`) categories in Figure 1 order. */
export type OfficialModelCategoryId =
  | "scene-model"
  | "mesh"
  | "mesh-instance"
  | "model-group"
  | "library-model"
  | "vegetation-brush"

export type ModelInspectorSectionId =
  | "material-bar"
  | "basic"
  | "model-file"
  | "transform"
  | "panel"
  | "physics"
  | "spatial"
  | "differentiation"
  | "data-by-name"

export type ModelContextActionId =
  | "replace-model"
  | "expand-submeshes"
  | "create-linked-instance"
  | "create-model-path"
  | "spray-vegetation"
  | "reset-defaults"

export type ModelViewportToolbarKind =
  | "transform-gizmo"
  | "library-placement"
  | "vegetation-brush"
  | "model-path"
  | "none"

export type ModelSpatialCheckScope = "none" | "distance-only" | "full-3-group"

export type ModelRoleIconKind = "box" | "layers" | "network" | "trees"

export interface OfficialModelCategoryEntry {
  id: OfficialModelCategoryId
  label: string
  shortBadge: string
  docUrl: string
  description: string
  /** Left-rail primary behavior when clicking this official category pill. */
  entryBehavior: "open-import-or-filter" | "filter-presets" | "spawn-preset"
  /** Optional direct preset ID when `entryBehavior === "spawn-preset"`. */
  directPresetId?: string
}

export interface ModelRoleDefaultValues {
  visible: boolean
  nightOnly: boolean
  selectable: boolean
  highlightOnPick: boolean
  allowUnhighlightOnPick: boolean
  highlightColor: string
  childSelectionExclusive: boolean
  followPathRotation: boolean
  faceCameraY: boolean
  showSubElements: boolean
  enableWarmup: boolean
  receiveDecal: boolean
  collision: boolean
  billboard: "0" | "2" | "7"
  castShadows: boolean
  receiveShadows: boolean
  opacity: number
  skipShallowWater: boolean
  useVertexColor: boolean
  vertexColor: string
  alphaIndex: number
  customSsrDepth: boolean
  ssrEnabled: boolean
  ssrDepth: number
  receiveAoArea: boolean
  vrGround: boolean
  heatDistortion: boolean
  alwaysRender: boolean
  position: TwinVector3
  rotationDeg: TwinVector3
  scale: TwinVector3
  lodRadius: readonly number[]
  exceedCulled: boolean
  swayFrequency: number
  standaloneWind: boolean
  windSpeed: number
  windDirectionDeg: number
  differentiation: boolean
}

export interface ModelRoleDefinition {
  role: ModelInspectorRole
  officialCategory: OfficialModelCategoryId
  title: string
  inspectorSubtitle: string
  badgeTag?: string
  iconKind: ModelRoleIconKind
  sections: readonly ModelInspectorSectionId[]
  spatialCheckScope: ModelSpatialCheckScope
  viewportToolbarKind: ModelViewportToolbarKind
  contextActions: readonly ModelContextActionId[]
  allowsAltClone: boolean
  showsInstanceCountBadge: boolean
  supportsIndependentMaterialClone: boolean
  supportsSharedMaterialSync: boolean
  defaults: ModelRoleDefaultValues
}

export interface ModelResolvedContextAction {
  id: ModelContextActionId
  label: string
}

/**
 * Built-in whole-scene / reference GLB presets that represent standalone `场景模型` (`gltf`) roots
 * rather than repeatable `库模型` (`model-manager-v2`) props.
 */
export const SCENE_MODEL_PRESET_IDS: ReadonlySet<string> = new Set([
  "3d-glb-future-city",
  "3d-glb-party-building",
  "3d-glb-glow-city-red",
  "3d-glb-glow-city-blue",
  "3d-glb-ancient-town",
  "3d-glb-guiyang-ref",
  "3d-glb-ground-base",
  "3d-glb-oblique-sample",
])

/** The 6 official manual Model categories in exact Figure 1 order. */
export const OFFICIAL_MODEL_CATEGORIES: readonly OfficialModelCategoryEntry[] = [
  {
    id: "scene-model",
    label: "场景模型",
    shortBadge: "gltf",
    docUrl: "https://www.shanhaibi.com/docs/v1/fw3skn7osu23gs5p/",
    description: "外部导入或整场景 GLB/GLTF/OBJ/STL/高斯泼溅模型根节点，支持子网格展开与由名称控制",
    entryBehavior: "open-import-or-filter",
  },
  {
    id: "mesh",
    label: "网格模型",
    shortBadge: "mesh",
    docUrl: "https://www.shanhaibi.com/docs/v1/zlefcso0pi3sroov/",
    description: "独立材质与几何网格节点，支持阴影、不透明度、转向相机、标记为房间及视锥检测",
    entryBehavior: "filter-presets",
  },
  {
    id: "mesh-instance",
    label: "网格模型实例",
    shortBadge: "instance",
    docUrl: "https://www.shanhaibi.com/docs/v1/gcocekpizalsxg4c/",
    description: "共享源几何与源材质的硬件 GPU 实例化节点（ThinInstance），大幅压降 DrawCall",
    entryBehavior: "spawn-preset",
    directPresetId: "3d-thin-instance",
  },
  {
    id: "model-group",
    label: "模型组",
    shortBadge: "group",
    docUrl: "https://www.shanhaibi.com/docs/v1/lxpa35e7vftodg3g/",
    description: "层级变换编组容器（TransformNode），支持批量空间变换与子元素选中互斥",
    entryBehavior: "spawn-preset",
    directPresetId: "3d-transform-group",
  },
  {
    id: "library-model",
    label: "库模型",
    shortBadge: "lib",
    docUrl: "https://www.shanhaibi.com/docs/v1/gewaktfaernrm9wb/",
    description: "内置模型库与行业套件构件，支持视口点击放置、沿路径分布与 Alt+拖拽复制",
    entryBehavior: "filter-presets",
  },
  {
    id: "vegetation-brush",
    label: "植被笔刷",
    shortBadge: "tree",
    docUrl: "https://www.shanhaibi.com/docs/v1/hqlfp4wkyyp19poh/",
    description: "统一归入植被容器的高性能多树种分布器，支持添加/圆方笔刷/路径/橡皮、多级 LOD 与风场",
    entryBehavior: "filter-presets",
  },
] as const

const BASE_ROLE_DEFAULTS: ModelRoleDefaultValues = {
  visible: true,
  nightOnly: false,
  selectable: true,
  highlightOnPick: true,
  allowUnhighlightOnPick: true,
  highlightColor: "#FFFF00",
  childSelectionExclusive: false,
  followPathRotation: true,
  faceCameraY: false,
  showSubElements: true,
  enableWarmup: false,
  receiveDecal: true,
  collision: false,
  billboard: "0",
  castShadows: true,
  receiveShadows: true,
  opacity: 1,
  skipShallowWater: false,
  useVertexColor: false,
  vertexColor: "#FFFFFF",
  alphaIndex: 0,
  customSsrDepth: false,
  ssrEnabled: true,
  ssrDepth: 10,
  receiveAoArea: true,
  vrGround: false,
  heatDistortion: false,
  alwaysRender: false,
  position: [0, 0, 0],
  rotationDeg: [0, 0, 0],
  scale: [1, 1, 1],
  lodRadius: [30, 5000],
  exceedCulled: false,
  swayFrequency: 1,
  standaloneWind: false,
  windSpeed: 25,
  windDirectionDeg: 0,
  differentiation: false,
}

export const MODEL_ROLE_DEFINITIONS: Readonly<Record<ModelInspectorRole, ModelRoleDefinition>> = {
  "scene-model": {
    role: "scene-model",
    officialCategory: "scene-model",
    title: "场景模型",
    inspectorSubtitle: "场景模型",
    badgeTag: "gltf",
    iconKind: "box",
    sections: ["basic", "model-file", "transform", "panel", "physics", "spatial", "data-by-name"],
    spatialCheckScope: "distance-only",
    viewportToolbarKind: "transform-gizmo",
    contextActions: ["replace-model", "reset-defaults"],
    allowsAltClone: false,
    showsInstanceCountBadge: false,
    supportsIndependentMaterialClone: false,
    supportsSharedMaterialSync: false,
    defaults: {
      ...BASE_ROLE_DEFAULTS,
      selectable: false,
      childSelectionExclusive: true,
    },
  },
  mesh: {
    role: "mesh",
    officialCategory: "mesh",
    title: "网格模型",
    inspectorSubtitle: "网格模型(Mesh)",
    iconKind: "box",
    sections: ["material-bar", "basic", "transform", "panel", "physics", "spatial"],
    spatialCheckScope: "full-3-group",
    viewportToolbarKind: "transform-gizmo",
    contextActions: ["create-linked-instance", "reset-defaults"],
    allowsAltClone: true,
    showsInstanceCountBadge: false,
    supportsIndependentMaterialClone: true,
    supportsSharedMaterialSync: false,
    defaults: {
      ...BASE_ROLE_DEFAULTS,
      selectable: false,
    },
  },
  "mesh-instance": {
    role: "mesh-instance",
    officialCategory: "mesh-instance",
    title: "网格模型实例",
    inspectorSubtitle: "网格模型实例",
    iconKind: "box",
    sections: ["material-bar", "basic", "transform", "panel", "physics", "spatial"],
    spatialCheckScope: "distance-only",
    viewportToolbarKind: "transform-gizmo",
    contextActions: ["create-linked-instance", "reset-defaults"],
    allowsAltClone: true,
    showsInstanceCountBadge: false,
    supportsIndependentMaterialClone: false,
    supportsSharedMaterialSync: true,
    defaults: {
      ...BASE_ROLE_DEFAULTS,
      selectable: false,
    },
  },
  "source-mesh-group": {
    role: "source-mesh-group",
    officialCategory: "mesh-instance",
    title: "源网格组",
    inspectorSubtitle: "源网格组",
    iconKind: "layers",
    sections: ["basic"],
    spatialCheckScope: "none",
    viewportToolbarKind: "none",
    contextActions: ["reset-defaults"],
    allowsAltClone: false,
    showsInstanceCountBadge: true,
    supportsIndependentMaterialClone: false,
    supportsSharedMaterialSync: false,
    defaults: {
      ...BASE_ROLE_DEFAULTS,
      childSelectionExclusive: false,
    },
  },
  "model-group": {
    role: "model-group",
    officialCategory: "model-group",
    title: "模型组",
    inspectorSubtitle: "模型组",
    iconKind: "layers",
    sections: ["basic", "transform", "panel", "physics", "spatial"],
    spatialCheckScope: "distance-only",
    viewportToolbarKind: "transform-gizmo",
    contextActions: ["reset-defaults"],
    allowsAltClone: false,
    showsInstanceCountBadge: false,
    supportsIndependentMaterialClone: false,
    supportsSharedMaterialSync: false,
    defaults: {
      ...BASE_ROLE_DEFAULTS,
      selectable: true,
      childSelectionExclusive: false,
    },
  },
  "library-manager": {
    role: "library-manager",
    officialCategory: "library-model",
    title: "库模型",
    inspectorSubtitle: "库模型",
    iconKind: "box",
    sections: ["basic"],
    spatialCheckScope: "none",
    viewportToolbarKind: "library-placement",
    contextActions: ["create-model-path", "reset-defaults"],
    allowsAltClone: false,
    showsInstanceCountBadge: true,
    supportsIndependentMaterialClone: false,
    supportsSharedMaterialSync: false,
    defaults: {
      ...BASE_ROLE_DEFAULTS,
      ssrEnabled: true,
      ssrDepth: 10,
      receiveAoArea: true,
    },
  },
  "library-piece": {
    role: "library-piece",
    officialCategory: "library-model",
    title: "库模型实例",
    inspectorSubtitle: "库模型",
    iconKind: "box",
    sections: ["basic", "transform", "panel", "physics", "spatial"],
    spatialCheckScope: "distance-only",
    viewportToolbarKind: "transform-gizmo",
    contextActions: ["reset-defaults"],
    allowsAltClone: true,
    showsInstanceCountBadge: false,
    supportsIndependentMaterialClone: false,
    supportsSharedMaterialSync: false,
    defaults: {
      ...BASE_ROLE_DEFAULTS,
      selectable: false,
      childSelectionExclusive: false,
    },
  },
  "library-inline-mesh": {
    role: "library-inline-mesh",
    officialCategory: "library-model",
    title: "内联库高性能模型",
    inspectorSubtitle: "内联库高性能模型",
    iconKind: "layers",
    sections: ["basic"],
    spatialCheckScope: "none",
    viewportToolbarKind: "none",
    contextActions: [],
    allowsAltClone: false,
    showsInstanceCountBadge: false,
    supportsIndependentMaterialClone: false,
    supportsSharedMaterialSync: false,
    defaults: BASE_ROLE_DEFAULTS,
  },
  "model-path": {
    role: "model-path",
    officialCategory: "library-model",
    title: "模型路径",
    inspectorSubtitle: "模型路径",
    iconKind: "network",
    sections: ["basic", "transform"],
    spatialCheckScope: "none",
    viewportToolbarKind: "model-path",
    contextActions: ["reset-defaults"],
    allowsAltClone: false,
    showsInstanceCountBadge: false,
    supportsIndependentMaterialClone: false,
    supportsSharedMaterialSync: false,
    defaults: BASE_ROLE_DEFAULTS,
  },
  enclosure: {
    role: "enclosure",
    officialCategory: "library-model",
    title: "圈地",
    inspectorSubtitle: "圈地",
    iconKind: "network",
    sections: ["basic"],
    spatialCheckScope: "none",
    viewportToolbarKind: "none",
    contextActions: ["reset-defaults"],
    allowsAltClone: false,
    showsInstanceCountBadge: false,
    supportsIndependentMaterialClone: false,
    supportsSharedMaterialSync: false,
    defaults: BASE_ROLE_DEFAULTS,
  },
  "enclosure-wall": {
    role: "enclosure-wall",
    officialCategory: "library-model",
    title: "围墙",
    inspectorSubtitle: "围墙",
    iconKind: "layers",
    sections: ["basic"],
    spatialCheckScope: "none",
    viewportToolbarKind: "none",
    contextActions: ["reset-defaults"],
    allowsAltClone: false,
    showsInstanceCountBadge: false,
    supportsIndependentMaterialClone: false,
    supportsSharedMaterialSync: false,
    defaults: BASE_ROLE_DEFAULTS,
  },
  "vegetation-container": {
    role: "vegetation-container",
    officialCategory: "vegetation-brush",
    title: "植被",
    inspectorSubtitle: "子组件组",
    iconKind: "trees",
    sections: ["basic"],
    spatialCheckScope: "none",
    viewportToolbarKind: "none",
    contextActions: ["reset-defaults"],
    allowsAltClone: false,
    showsInstanceCountBadge: false,
    supportsIndependentMaterialClone: false,
    supportsSharedMaterialSync: false,
    defaults: BASE_ROLE_DEFAULTS,
  },
  "vegetation-brush": {
    role: "vegetation-brush",
    officialCategory: "vegetation-brush",
    title: "植被笔刷",
    inspectorSubtitle: "植被笔刷",
    iconKind: "trees",
    sections: ["basic", "differentiation"],
    spatialCheckScope: "none",
    viewportToolbarKind: "vegetation-brush",
    contextActions: ["create-model-path", "spray-vegetation", "reset-defaults"],
    allowsAltClone: false,
    showsInstanceCountBadge: true,
    supportsIndependentMaterialClone: false,
    supportsSharedMaterialSync: false,
    defaults: {
      ...BASE_ROLE_DEFAULTS,
      differentiation: true,
    },
  },
}

/** Looks up the canonical role definition for a `ModelInspectorRole`. */
export function getModelRoleDefinition(role: ModelInspectorRole): ModelRoleDefinition {
  return MODEL_ROLE_DEFINITIONS[role]
}

/** Looks up the canonical role definition for an arbitrary `TwinSceneNode`, or `null` if non-model. */
export function resolveNodeModelRoleDefinition(
  node: TwinSceneNode | undefined,
): ModelRoleDefinition | null {
  const role = resolveModelInspectorRole(node)
  return role ? MODEL_ROLE_DEFINITIONS[role] : null
}

/** Resolves the context-menu / quick-action list for `node` from the shared role registry. */
export function resolveModelContextMenuSpec(
  node: TwinSceneNode | undefined,
  options?: { canExpandSubmeshes?: boolean },
): readonly ModelResolvedContextAction[] {
  const kpt = typeof node?.props?.kitPieceType === "string" ? node.props.kitPieceType : ""
  if (kpt === "piece-group" || kpt === "inline-primitive-leaf") {
    return []
  }
  const def = resolveNodeModelRoleDefinition(node)
  if (!def) return []
  const labels: Record<ModelContextActionId, string> = {
    "replace-model": "替换模型文件",
    "expand-submeshes": "解析子网格层级",
    "create-linked-instance": "创建关联实例",
    "create-model-path": def.role === "vegetation-brush" ? "添加植被路径" : "添加模型路径",
    "spray-vegetation": "喷洒植被簇",
    "reset-defaults": "恢复默认配置",
  }
  const ids: ModelContextActionId[] = []
  for (const id of def.contextActions) {
    ids.push(id)
    if (id === "replace-model" && options?.canExpandSubmeshes) {
      ids.push("expand-submeshes")
    }
  }
  return ids.map((id) => ({ id, label: labels[id] }))
}

const LIBRARY_SUBCATEGORIES_SET: ReadonlySet<string> = new Set([
  "建筑物",
  "交通工具",
  "室外装饰",
  "家具装饰",
  "设备",
  "交通设施",
  "人和动物",
  "环境",
  "商品样品",
  "交通套件",
  "农业基础",
  "工业套件",
  "室内家具",
  "机房套件",
  "医疗设备",
  "军事模型",
  "农作物",
])

/**
 * Classifies an existing 3D catalog preset into one of the 6 official Model categories,
 * or returns `null` for non-model / specialized sub-kinds (`3D地图`, `全景天空`, `精灵图`, etc.).
 */
export function classifyOfficialModelPreset(
  preset: Partial<Twin3DPreset>,
): OfficialModelCategoryId | null {
  if (preset.twinCategory !== "model") return null
  if (
    preset.subCategory === "3D地图" ||
    preset.subCategory === "全景天空" ||
    preset.subCategory === "精灵图" ||
    preset.nodeKind === "panorama" ||
    preset.nodeKind === "marker" ||
    preset.nodeKind === "water"
  ) {
    return null
  }
  if (
    preset.nodeKind === "vegetationBrush" ||
    preset.subCategory === "植被" ||
    preset.id === "3d-green-belt" ||
    preset.id === "3d-vegetation-willow-brush" ||
    preset.id === "tree-manager"
  ) {
    return "vegetation-brush"
  }
  if (preset.id === "3d-thin-instance" || preset.nodeKind === "instancedMesh") {
    return "mesh-instance"
  }
  if (preset.id === "3d-transform-group" || preset.nodeKind === "transformGroup") {
    return "model-group"
  }
  if (
    (preset.id && SCENE_MODEL_PRESET_IDS.has(preset.id)) ||
    preset.subCategory === "AI建模" ||
    preset.nodeProps?.kitPieceType === "gltf"
  ) {
    return "scene-model"
  }
  if (
    preset.subGroup === "模型库" ||
    preset.subGroup === "模型套件"
  ) {
    if (preset.subCategory && LIBRARY_SUBCATEGORIES_SET.has(preset.subCategory)) {
      return "library-model"
    }
  }
  if (preset.subCategory === "形状" || preset.nodeProps?.kitPieceType === "mesh") {
    return "mesh"
  }
  return null
}

/** Counts how many presets in `presets` belong to each of the 6 official Model categories. */
export function countPresetsByOfficialModelCategory(
  presets: readonly Partial<Twin3DPreset>[],
): ReadonlyMap<OfficialModelCategoryId, number> {
  const counts = new Map<OfficialModelCategoryId, number>([
    ["scene-model", 0],
    ["mesh", 0],
    ["mesh-instance", 0],
    ["model-group", 0],
    ["library-model", 0],
    ["vegetation-brush", 0],
  ])
  for (const p of presets) {
    const cat = classifyOfficialModelPreset(p)
    if (cat) {
      counts.set(cat, (counts.get(cat) ?? 0) + 1)
    }
  }
  return counts
}

/** Filters `presets` down to items matching a chosen `OfficialModelCategoryId`. */
export function filterPresetsByOfficialModelCategory<T extends Partial<Twin3DPreset>>(
  presets: readonly T[],
  category: OfficialModelCategoryId,
): T[] {
  return presets.filter((p) => classifyOfficialModelPreset(p) === category)
}

/**
 * Resets a single inspector section on `node` back to its official ShanHaiBi v4.7.14 defaults
 * while preserving node identity, name, asset URLs, hierarchy links, and placed instances.
 */
export function resetModelNodeSectionDefaults(
  node: TwinSceneNode,
  sectionId: ModelInspectorSectionId,
): TwinSceneNode {
  const def = resolveNodeModelRoleDefinition(node)
  if (!def) return node
  const d = def.defaults
  const prevProps = node.props ?? {}

  switch (sectionId) {
    case "material-bar": {
      const { materialId: _omit, ...rest } = node
      return rest
    }
    case "basic": {
      const nextProps: Record<string, unknown> = {
        ...prevProps,
        enable: d.visible,
        "show-at-night": d.nightOnly,
        pickable: d.selectable,
        "highlight-on-pick": d.highlightOnPick,
        "allow-unhighlight-on-pick": d.allowUnhighlightOnPick,
        "highlight-color": d.highlightColor,
        "child-selection-exclusive": d.childSelectionExclusive,
        "sync-rotation": d.followPathRotation,
        "face-camera-y": d.faceCameraY,
        "independent-origin-enable": false,
      }
      if (def.role === "mesh" || def.role === "mesh-instance") {
        nextProps["receive-decal"] = d.receiveDecal
        nextProps.billboard = d.billboard
        nextProps["skip-shallow-water"] = d.skipShallowWater
        nextProps["use-vertex-color"] = d.useVertexColor
        nextProps["vertex-color"] = d.vertexColor
        nextProps["alpha-index"] = d.alphaIndex
        nextProps.alphaIndex = d.alphaIndex
        nextProps["custom-SSR-depth"] = d.customSsrDepth
        nextProps["SSR-depth"] = d.ssrDepth
        nextProps["vr-ground"] = d.vrGround
        nextProps["heat-distortion"] = d.heatDistortion
      }
      if (def.role === "library-piece") {
        nextProps["receive-decal"] = d.receiveDecal
        nextProps.receiveDecals = d.receiveDecal
        nextProps["follow-mesh"] = ""
      }
      if (def.role === "library-inline-mesh") {
        nextProps["use-vertex-color"] = false
        nextProps.useVertexColors = false
        nextProps["vertex-color"] = "#ffffff"
      }
      if (def.role === "library-manager") {
        nextProps["ssr-enabled"] = d.ssrEnabled
        nextProps["ssr-depth"] = d.ssrDepth
        nextProps["receive-ao-area"] = d.receiveAoArea
      }
      if (def.role === "vegetation-brush") {
        nextProps["lod-radius"] = [...d.lodRadius]
        nextProps.lodDistance = d.lodRadius[0]
        nextProps.cullDistance = d.lodRadius[d.lodRadius.length - 1]
        nextProps["exceed-culled"] = d.exceedCulled
        nextProps.exceedCulled = d.exceedCulled
        nextProps["tree-sway-frequency"] = d.swayFrequency
        nextProps.swayFrequency = d.swayFrequency
        nextProps["tree-standalone-wind-control"] = d.standaloneWind
        nextProps.standaloneWind = d.standaloneWind
        nextProps["tree-wind-speed"] = d.windSpeed
        nextProps.windSpeed = d.windSpeed
        nextProps["tree-wind-direction"] = d.windDirectionDeg
        nextProps.windDirectionDeg = d.windDirectionDeg
      }
      if (def.role === "model-path") {
        nextProps.pathClosed = false
        nextProps.closed = false
        nextProps.pathOffset = [0, 0, 0]
        nextProps.offset = [0, 0, 0]
        nextProps.pathLineType = "straight"
        nextProps.pathArrangeMode = "count"
        nextProps.pathCount = 10
        nextProps.pathSpacing = 10
        nextProps.pathRandomSpacing = 0
        nextProps.pathFollowDirection = true
        nextProps.pathDirectionDeg = 0
        nextProps.pathDirectionVec3 = [0, 0, 0]
        nextProps.pathRandomDirection = 0
        nextProps.pathRandomScale = 0
      }
      const { independentOrigin: _omitOrigin, ...restNode } = node
      return {
        ...restNode,
        visible: d.visible,
        nightOnly: d.nightOnly,
        selectable: d.selectable,
        highlightOnPick: d.highlightOnPick,
        highlightColor: d.highlightColor,
        castShadows: d.castShadows,
        receiveShadows: d.receiveShadows,
        opacity: d.opacity,
        collision: d.collision,
        props: nextProps,
      }
    }
    case "model-file":
      return {
        ...node,
        props: {
          ...prevProps,
          "show-children": d.showSubElements,
          showSubElements: d.showSubElements,
          "enable-warmup": d.enableWarmup,
          "warmup-enabled": d.enableWarmup,
        },
      }
    case "transform":
      return {
        ...node,
        position: [...d.position] as TwinVector3,
        rotationDeg: [...d.rotationDeg] as TwinVector3,
        scale: [...d.scale] as TwinVector3,
      }
    case "panel": {
      const { popup: _omitPopup, ...rest } = node
      return {
        ...rest,
        props: {
          ...prevProps,
          panel: false,
          "panel-uid": "",
          "panel-detail-view": false,
          "panel-way": "3D",
          "panel-size-2D": [280, 160],
          "panel-size-3D": [4, 2.4],
          "panel-offset-2D": [0, 20],
          "panel-offset-3D": [0, 20, 0],
          "panel-face-mode": "y",
          "panel-show-mode": "default-show",
          "panel-rotation-3D": [0, 0, 0],
          "panel-use-ancestor-rotation": false,
          "panel-select-state": "",
          "panel-hover-state": "",
          "panel-click-enabled": false,
        },
      }
    }
    case "physics": {
      const { physics: _omitPhysics, ...rest } = node
      return {
        ...rest,
        props: {
          ...prevProps,
          enablePhysics: false,
          "enable-physics": false,
          dynamic: true,
          disableSync: false,
          "disable-sync": true,
          mass: 0,
          physicsShape: "box",
        },
      }
    }
    case "spatial": {
      const { distanceCheck: _omitDist, frustumCheck: _omitFrust, ...rest } = node
      return {
        ...rest,
        props: {
          ...prevProps,
          "camera-distance-check": false,
          "check-camera": "activeCamera",
          "always-render": false,
          "camera-frustum-check": false,
          "check-frustum-camera": "activeCamera",
          "camera-enter-check": false,
          "check-enter-camera": "activeCamera",
          room: false,
          isRoom: false,
          "room-inside-culling": true,
          "room-outside-culling": true,
          "room-sky-culling": true,
          "room-foliage-culling": true,
        },
      }
    }
    case "differentiation":
      return {
        ...node,
        props: {
          ...prevProps,
          "tree-differentiation": true,
          "main-freq": 0.012,
          "interval-color-A": "#ffffff",
          "interval-color-B": "#ffffff",
          "moisture-strength": 0.15,
          "warm-strength": 0.18,
          "elevation-strength": 0.07,
          "detail-amount": 0.08,
        },
      }
    case "data-by-name": {
      const {
        "visible-mesh-names": _vn,
        "visible-mesh-values": _vv,
        "color-mesh-names": _cn,
        "color-mesh-values": _cv,
        ...restProps
      } = prevProps
      return {
        ...node,
        props: {
          ...restProps,
          controlVisibleNameField: "",
          "visible-mesh-name": "",
          controlVisibleValueField: "",
          "visible-mesh-value": "",
          controlColorNameField: "",
          "color-mesh-name": "",
          controlColorValueField: "",
          "color-mesh-value": "",
        },
      }
    }
  }
}

/** Resets all sections supported by `node`'s official Model role back to 1:1 defaults. */
export function resetModelNodeAllDefaults(node: TwinSceneNode): TwinSceneNode {
  const def = resolveNodeModelRoleDefinition(node)
  if (!def) return node
  let working = node
  for (const sec of def.sections) {
    if (sec === "material-bar") continue
    working = resetModelNodeSectionDefaults(working, sec)
  }
  return working
}
