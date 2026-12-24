/**
 * Pure-TS publish-safe helpers for `场景模型` (`gltf`) root detection and `由名称控制` overrides.
 *
 * Extracted from `twinModelAuthoring.ts` so `publish/dist/charts.js` never pulls in
 * `twin3dModelLibCatalog.ts` or `virtual:modellib-reference`.
 */

import { isMap3dAnyNode } from "@/lib/twinMap3dAuthoring"
import { isPlottingNode } from "@/lib/twinPlottingAuthoring"
import type { TwinSceneNode } from "@/lib/twinSceneTypes"

function kitPieceTypeOf(node: TwinSceneNode | undefined): string {
  if (!node?.props) return ""
  const raw = node.props.kitPieceType ?? node.props.pieceType ?? node.props["kit-piece-type"]
  return typeof raw === "string" ? raw.trim() : ""
}

/** True when `node` is a `场景模型` (`gltf`), excluding 3D maps, library pieces & enclosure walls. */
export function isSceneModelRootNode(node: TwinSceneNode | undefined): boolean {
  if (!node || isMap3dAnyNode(node) || isPlottingNode(node)) return false
  const kpt = kitPieceTypeOf(node)
  if (kpt === "model-piece-v2" || kpt === "model-manager-v2" || kpt === "enclosure-wall") {
    return false
  }
  if (node.kind === "gltfModel") return true
  return kpt === "gltf"
}

/**
 * Evaluates `由名称控制` (`控制显示` + `控制颜色`) on a `场景模型` (`gltf`) node against data rows
 * and returns a map of matched descendant node names -> `{ visible?, color? }`.
 */
export function evaluateSceneModelNameOverrides(
  rootNode: TwinSceneNode,
  rows: readonly Record<string, unknown>[],
): Map<string, { visible?: boolean; color?: string }> {
  const map = new Map<string, { visible?: boolean; color?: string }>()
  if (!isSceneModelRootNode(rootNode) || rows.length === 0) return map
  const p = rootNode.props ?? {}
  const visNameField =
    typeof p.controlVisibleNameField === "string" ? p.controlVisibleNameField.trim() : ""
  const visValField =
    typeof p.controlVisibleValueField === "string" ? p.controlVisibleValueField.trim() : ""
  const colNameField =
    typeof p.controlColorNameField === "string" ? p.controlColorNameField.trim() : ""
  const colValField =
    typeof p.controlColorValueField === "string" ? p.controlColorValueField.trim() : ""

  for (const row of rows) {
    if (
      visNameField &&
      visValField &&
      row[visNameField] !== undefined &&
      row[visValField] !== undefined &&
      row[visValField] !== null &&
      String(row[visValField]).trim() !== ""
    ) {
      const targetName = String(row[visNameField]).trim()
      if (targetName) {
        const rawVal = row[visValField]
        const visible =
          typeof rawVal === "boolean"
            ? rawVal
            : rawVal !== 0 &&
              String(rawVal).trim().toLowerCase() !== "false" &&
              String(rawVal).trim() !== "0"
        const prev = map.get(targetName) ?? {}
        map.set(targetName, { ...prev, visible })
      }
    }
    if (colNameField && colValField && row[colNameField] !== undefined) {
      const targetName = String(row[colNameField]).trim()
      const rawCol = row[colValField]
      if (targetName && typeof rawCol === "string" && rawCol.trim()) {
        const prev = map.get(targetName) ?? {}
        map.set(targetName, { ...prev, color: rawCol.trim() })
      }
    }
  }
  return map
}

/**
 * Applies `由名称控制` (`控制显示` + `控制颜色`) from all `场景模型` (`gltf`) roots onto their
 * matching descendant nodes (and root fallback props for unexpanded GLTFs). Pure TS & publish-safe.
 */
export function applyAllSceneModelNameControls(
  nodes: readonly TwinSceneNode[],
  publicRowsOrResolver:
    | readonly Record<string, unknown>[]
    | ((sourceId?: string) => readonly Record<string, unknown>[]) = [],
  boundRowsByNode?: ReadonlyMap<string, readonly Record<string, unknown>[]>,
): TwinSceneNode[] {
  const roots = nodes.filter(isSceneModelRootNode)
  if (roots.length === 0) return [...nodes]

  const resolveRows =
    typeof publicRowsOrResolver === "function"
      ? publicRowsOrResolver
      : () => publicRowsOrResolver

  // Build descendant-to-root index once so overrides never leak across separate `场景模型` roots.
  const nodeById = new Map<string, TwinSceneNode>()
  for (const n of nodes) nodeById.set(n.id, n)

  const findSceneModelRootId = (node: TwinSceneNode): string | null => {
    if (typeof node.props?.gltfRootId === "string" && node.props.gltfRootId.trim()) {
      return node.props.gltfRootId.trim()
    }
    let cur = node.parentId ? nodeById.get(node.parentId) : undefined
    let guard = 0
    while (cur && guard < 32) {
      if (isSceneModelRootNode(cur)) return cur.id
      cur = cur.parentId ? nodeById.get(cur.parentId) : undefined
      guard += 1
    }
    return null
  }

  const configuredNameControlRoots = new Set<string>()
  const overridesByRoot = new Map<string, Map<string, { visible?: boolean; color?: string }>>()
  for (const root of roots) {
    const p = root.props ?? {}
    const hasNameControl =
      (typeof p.controlVisibleNameField === "string" && p.controlVisibleNameField.trim()) ||
      (typeof p.controlColorNameField === "string" && p.controlColorNameField.trim())
    if (!hasNameControl) continue
    configuredNameControlRoots.add(root.id)

    const sourceId =
      typeof p.publicDataSourceId === "string" && p.publicDataSourceId.trim()
        ? p.publicDataSourceId.trim()
        : undefined
    const boundRows = boundRowsByNode?.get(root.id)
    const rows = boundRows && boundRows.length > 0 ? boundRows : resolveRows(sourceId)
    if (!rows || rows.length === 0) continue

    const ov = evaluateSceneModelNameOverrides(root, rows)
    if (ov.size > 0) {
      overridesByRoot.set(root.id, ov)
    }
  }

  const stripStaleForwardedRootKeys = (
    props: Record<string, unknown> | undefined,
    clearVisible: boolean,
    clearColor: boolean,
  ): { nextProps: Record<string, unknown>; changed: boolean } => {
    const base = props ?? {}
    const visKeys = [
      "visible-mesh-name",
      "visible-mesh-value",
      "visible-mesh-names",
      "visible-mesh-values",
    ]
    const colKeys = [
      "color-mesh-name",
      "color-mesh-value",
      "color-mesh-names",
      "color-mesh-values",
    ]
    const keysToDrop = [
      ...(clearVisible ? visKeys : []),
      ...(clearColor ? colKeys : []),
    ].filter((k) => k in base)
    if (keysToDrop.length === 0) {
      return { nextProps: base, changed: false }
    }
    const nextProps = { ...base }
    for (const k of keysToDrop) {
      delete nextProps[k]
    }
    return { nextProps, changed: true }
  }

  if (overridesByRoot.size === 0) {
    if (configuredNameControlRoots.size === 0) return [...nodes]
    return nodes.map((node) => {
      if (!configuredNameControlRoots.has(node.id)) return node
      const stripped = stripStaleForwardedRootKeys(node.props, true, true)
      return stripped.changed ? { ...node, props: stripped.nextProps } : node
    })
  }

  const parentIdsWithKids = new Set<string>()
  for (const candidate of nodes) {
    if (candidate.parentId) parentIdsWithKids.add(candidate.parentId)
  }
  const matchedChildTargets = new Map<string, Set<string>>()
  const updated = nodes.map((node) => {
    const rootId = findSceneModelRootId(node)
    if (!rootId) return node
    const rootMap = overridesByRoot.get(rootId)
    if (!rootMap) return node

    let effVisible: boolean | undefined
    let effColor: string | undefined
    let matchedDirect = false
    let cur: TwinSceneNode | undefined = node
    const visited = new Set<string>()
    while (cur && cur.id !== rootId && !visited.has(cur.id)) {
      visited.add(cur.id)
      const curMeshName =
        typeof cur.props?.gltfMeshName === "string" && cur.props.gltfMeshName.trim()
          ? cur.props.gltfMeshName.trim()
          : ""
      const curOv = rootMap.get(cur.name) ?? (curMeshName ? rootMap.get(curMeshName) : undefined)
      if (curOv) {
        if (cur.id === node.id) {
          matchedDirect = true
          if (!parentIdsWithKids.has(node.id) && node.kind !== "transformGroup") {
            const set = matchedChildTargets.get(rootId) ?? new Set<string>()
            set.add(node.name)
            if (curMeshName) set.add(curMeshName)
            matchedChildTargets.set(rootId, set)
          }
        }
        if (effVisible === undefined && curOv.visible !== undefined) {
          effVisible = curOv.visible
        }
        if (effColor === undefined && curOv.color) {
          effColor = curOv.color
        }
      }
      cur = cur.parentId ? nodeById.get(cur.parentId) : undefined
    }

    if (!matchedDirect && effVisible === undefined && effColor === undefined) {
      return node
    }
    const extraProps: Record<string, unknown> = {}
    if (effColor) {
      extraProps.color = effColor
      extraProps.albedoColorOverride = effColor
      extraProps["use-vertex-color"] = true
      extraProps["vertex-color"] = effColor
    }
    return {
      ...node,
      ...(effVisible !== undefined ? { visible: effVisible } : {}),
      ...(Object.keys(extraProps).length > 0
        ? { props: { ...node.props, ...extraProps } }
        : {}),
    }
  })

  return updated.map((node) => {
    if (!configuredNameControlRoots.has(node.id)) return node
    const rootMap = overridesByRoot.get(node.id)
    if (!rootMap) {
      const stripped = stripStaleForwardedRootKeys(node.props, true, true)
      return stripped.changed ? { ...node, props: stripped.nextProps } : node
    }
    const matched = matchedChildTargets.get(node.id)
    const patch: Record<string, unknown> = {}
    const visNames: string[] = []
    const visValues: number[] = []
    const colNames: string[] = []
    const colValues: string[] = []

    for (const [targetName, ov] of rootMap.entries()) {
      if (matched?.has(targetName)) continue
      if (ov.visible !== undefined) {
        if (patch["visible-mesh-name"] === undefined) {
          patch["visible-mesh-name"] = targetName
          patch["visible-mesh-value"] = ov.visible
        }
        visNames.push(targetName)
        visValues.push(ov.visible ? 1 : 0)
      }
      if (ov.color) {
        if (patch["color-mesh-name"] === undefined) {
          patch["color-mesh-name"] = targetName
          patch["color-mesh-value"] = ov.color
        }
        colNames.push(targetName)
        colValues.push(ov.color)
      }
    }
    if (visNames.length > 0) {
      patch["visible-mesh-names"] = visNames
      patch["visible-mesh-values"] = visValues
    }
    if (colNames.length > 0) {
      patch["color-mesh-names"] = colNames
      patch["color-mesh-values"] = colValues
    }
    const stripped = stripStaleForwardedRootKeys(
      node.props,
      visNames.length === 0,
      colNames.length === 0,
    )
    if (!stripped.changed && Object.keys(patch).length === 0) {
      return node
    }
    return { ...node, props: { ...stripped.nextProps, ...patch } }
  })
}
