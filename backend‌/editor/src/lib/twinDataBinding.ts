/**
 * Pure-TypeScript 3D Twin Data Binding & Plotting E8 Validation Engine.
 *
 * ZERO React, DOM, or JSON-wire dependencies (publish-safe & SSR-safe).
 * Implements:
 * - Shanhaibi `space` (`x,z,y`) vs `lonLatAlt` WGS84 ECEF->ENU parity (`quality.rs:257-287`)
 * - E8 pre-flight diagnostics (`，` Chinese comma normalization & duplicate `mark-key`)
 * - `{:data}` / `{:value}` `microScript` evaluation
 * - `whitelist` / `blacklist` 3D linkage filtering
 * - Marker item generation & `positionTween`, node `position` lerp (`TwinBindingTweenState`),
 *   GLTF `visible-mesh-*` / `color-mesh-*`, and conditional styles (`条件样式`)
 * - `选中传递` (`resolveTwinSelectionPassParams`)
 */

import type { DataSourceDef, ProjectParamItem } from "@/lib/api"
import type { Cuboid } from "@/lib/projects"
import {
  applyMeasurementPanels, applyReadingAlarms, measuredRows, measurementAppearance,
  pointKey, readingEnabled, readingLabel, readSamples, sampleFields, updateAlarms, type AlarmEvent, type MeasurementSet,
} from "@/lib/twinMeasurements"
import { applyUniversalRowFilter, type ActiveLinkageSelection } from "@/lib/dataEngine"
import {
  buildConditionContext,
  evaluateDataCondition,
  sanitizeOutOfBoundsIndexForVendor,
  type ExtendedDataConditionDef,
} from "@/lib/data/operations"
import { filterConditionRows } from "@/vendor/data-wind/data/dataConditions"
import {
  findResolvedTableByIdOrName,
  parseCsvTextLocal,
  parsePayloadToTables,
  resolveStaticSourceTables,
  type ResolvedTable,
  type Row,
} from "@/lib/data/tableParser"
import type { EditableLayer } from "@/lib/editorTypes"
import {
  applyAllMap3dNameControls,
  isMap3dRootNode,
  projectLonLatToMap3dLocalXZ,
} from "@/lib/twinMap3dAuthoring"
import { applyAllSceneModelNameControls, isSceneModelRootNode } from "@/lib/twinModelNameControl"
import { readParticleBodiesFromProps, writeParticleBodiesToProps } from "@/lib/twinFxSceneAuthoring"
import type {
  TwinDataBinding,
  TwinSceneDocumentFields,
  TwinSceneNode,
  TwinVector3,
  TwinWorldOriginSettings,
} from "@/lib/twinSceneTypes"

export type TwinE8DiagnosticCode = "chineseComma" | "duplicateMarkerKey"

export type TwinE8Diagnostic = {
  code: TwinE8DiagnosticCode
  nodeId: string
  field: string
  itemIndex?: number
  message: string
}

export type TwinDataBindingEvalContext = {
  dataSources?: readonly DataSourceDef[]
  resolvedTablesBySourceId?: ReadonlyMap<string, ResolvedTable[]>
  dataConditions?: readonly ExtendedDataConditionDef[]
  projectParams?: readonly ProjectParamItem[]
  linkageSelections?: readonly ActiveLinkageSelection[]
  allLayers?: readonly EditableLayer[]
  alarmEvents?: readonly AlarmEvent[]
  slotId?: string
  nowMs?: number
}

export type TwinBindingTweenEntry = {
  fromPos?: TwinVector3
  toPos: TwinVector3
  startMs: number
  durationMs: number
  /** Accumulated live waypoints for `pathAnimation` (`pathDataKind === "realtimePos"`). */
  realtimeWaypoints?: TwinVector3[]
  /** Coordinate mode (`space` | `lonLatAlt`) under which `realtimeWaypoints` were accumulated. */
  realtimeCoordMode?: string
}

export type TwinBindingTweenState = Map<string, TwinBindingTweenEntry>

export type TwinDataBindingApplyResult = {
  measurements?: MeasurementSet[]
  doc: TwinSceneDocumentFields
  diagnostics: TwinE8Diagnostic[]
  boundRowsByNode: Map<string, Row[]>
  activeTweens: boolean
}

export type TwinSelectionPassParam = {
  key: string
  value: string
}

export type Twin3dEventLike = {
  type: string
  layerId?: string
  nodeId?: string
  markerId?: string
  markerKey?: string
}

const WGS84_SEMI_MAJOR_M = 6378137.0
const WGS84_ECCENTRICITY_SQ = 6.694379990141316e-3

function isPlainRecord(value: unknown): value is Row {
  return value !== null && typeof value === "object" && !Array.isArray(value)
}

function toFiniteNumber(value: unknown): number | null {
  if (typeof value === "number") return Number.isFinite(value) ? value : null
  if (typeof value === "string") {
    const trimmed = value.trim()
    if (!trimmed) return null
    const n = Number(trimmed)
    return Number.isFinite(n) ? n : null
  }
  return null
}

function geodeticToEcef(lonDeg: number, latDeg: number, altM: number): TwinVector3 {
  const latRad = Math.max(-90, Math.min(90, latDeg)) * (Math.PI / 180)
  const lonRad = lonDeg * (Math.PI / 180)
  const sinLat = Math.sin(latRad)
  const cosLat = Math.cos(latRad)
  const sinLon = Math.sin(lonRad)
  const cosLon = Math.cos(lonRad)
  const n = WGS84_SEMI_MAJOR_M / Math.sqrt(1.0 - WGS84_ECCENTRICITY_SQ * sinLat * sinLat)
  const x = (n + altM) * cosLat * cosLon
  const y = (n + altM) * cosLat * sinLon
  const z = (n * (1.0 - WGS84_ECCENTRICITY_SQ) + altM) * sinLat
  return [x, y, z]
}

/**
 * Normalize Chinese full-width commas (`，`, `\uFF0C`) to ASCII `,`.
 */
export function normalizeChineseCommaString(raw: string): {
  text: string
  hadChineseComma: boolean
} {
  const hadChineseComma = raw.includes("\uFF0C")
  return {
    text: hadChineseComma ? raw.replace(/\uFF0C/g, ",") : raw,
    hadChineseComma,
  }
}

/**
 * Parse a 2- or 3-component coordinate tuple from string (`"x,z,y"` / `"x，z，y"`) or array.
 * When `axisOrder === "xzy"` (Shanhaibi `space` input `[x, z, y]`), converts to Bevy Y-up `[x, y, z]`.
 */
export function parseCoordTuple(
  raw: unknown,
  axisOrder: "xyz" | "xzy" = "xyz",
): { vec: TwinVector3 | null; hadChineseComma: boolean } {
  if (Array.isArray(raw)) {
    let hadChineseComma = false
    const nums: number[] = []
    for (let i = 0; i < Math.min(3, raw.length); i += 1) {
      const item = raw[i]
      if (typeof item === "string") {
        const norm = normalizeChineseCommaString(item)
        if (norm.hadChineseComma) hadChineseComma = true
        const n = toFiniteNumber(norm.text)
        if (n === null) return { vec: null, hadChineseComma }
        nums.push(n)
      } else {
        const n = toFiniteNumber(item)
        if (n === null) return { vec: null, hadChineseComma }
        nums.push(n)
      }
    }
    if (nums.length < 2) return { vec: null, hadChineseComma }
    const a = nums[0]!
    const b = nums[1]!
    const c = nums[2] ?? 0
    return {
      vec: axisOrder === "xzy" ? (nums.length === 2 ? [a, 0, b] : [a, c, b]) : [a, b, c],
      hadChineseComma,
    }
  }

  if (typeof raw === "string") {
    const norm = normalizeChineseCommaString(raw.trim())
    const unwrapped = norm.text.replace(/^[[(]\s*/, "").replace(/\s*[)\]]$/, "")
    if (!unwrapped) return { vec: null, hadChineseComma: norm.hadChineseComma }
    const parts = unwrapped.split(",").map((s) => s.trim())
    if (parts.length < 2) return { vec: null, hadChineseComma: norm.hadChineseComma }
    const a = toFiniteNumber(parts[0])
    const b = toFiniteNumber(parts[1])
    const c = parts.length >= 3 ? toFiniteNumber(parts[2]) : 0
    if (a === null || b === null || c === null) {
      return { vec: null, hadChineseComma: norm.hadChineseComma }
    }
    return {
      vec: axisOrder === "xzy" ? (parts.length === 2 ? [a, 0, b] : [a, c, b]) : [a, b, c],
      hadChineseComma: norm.hadChineseComma,
    }
  }

  return { vec: null, hadChineseComma: false }
}

/**
 * Convert `(lon, lat, alt)` relative to `worldOrigin` into Bevy right-handed Y-up ENU
 * coordinates `(East = +X, Up = +Y, South = +Z / North = -Z)`, matching `quality.rs:257-287`.
 */
export function lonLatAltToEnu(
  lon: number,
  lat: number,
  alt: number,
  origin?: TwinWorldOriginSettings,
): TwinVector3 {
  const originLon = origin?.lon ?? 120.0
  const originLat = origin?.lat ?? 30.28
  const originAlt = origin?.alt ?? 0.0
  if (
    !Number.isFinite(lon) ||
    !Number.isFinite(lat) ||
    !Number.isFinite(alt) ||
    !Number.isFinite(originLon) ||
    !Number.isFinite(originLat) ||
    !Number.isFinite(originAlt)
  ) {
    return [0, 0, 0]
  }
  const p = geodeticToEcef(lon, lat, alt)
  const o = geodeticToEcef(originLon, originLat, originAlt)
  const dx = p[0] - o[0]
  const dy = p[1] - o[1]
  const dz = p[2] - o[2]

  const latRad = Math.max(-90, Math.min(90, originLat)) * (Math.PI / 180)
  const lonRad = originLon * (Math.PI / 180)
  const sinLat = Math.sin(latRad)
  const cosLat = Math.cos(latRad)
  const sinLon = Math.sin(lonRad)
  const cosLon = Math.cos(lonRad)

  const east = -sinLon * dx + cosLon * dy
  const north = -sinLat * cosLon * dx - sinLat * sinLon * dy + cosLat * dz
  const up = cosLat * cosLon * dx + cosLat * sinLon * dy + sinLat * dz

  return [east === 0 ? 0 : east, up === 0 ? 0 : up, north === 0 ? 0 : -north]
}

function inspectChineseCommaValue(
  value: unknown,
  nodeId: string,
  field: string,
  diagnostics: TwinE8Diagnostic[],
  itemIndex?: number,
): boolean {
  if (typeof value === "string") {
    if (value.includes("\uFF0C")) {
      diagnostics.push({
        code: "chineseComma",
        nodeId,
        field,
        ...(itemIndex !== undefined ? { itemIndex } : {}),
        message: `节点 "${nodeId}" 字段 "${field}" 包含中文逗号 "，"，已自动规范化为英文 ","。`,
      })
      return true
    }
    return false
  }
  if (Array.isArray(value)) {
    let found = false
    for (let i = 0; i < value.length; i += 1) {
      if (inspectChineseCommaValue(value[i], nodeId, `${field}[${i}]`, diagnostics, itemIndex)) {
        found = true
      }
    }
    return found
  }
  return false
}

const E8_COMMA_PROP_FIELDS = [
  "position",
  "independentOrigin",
  "mark-offset",
  "mark-rotation",
  "mark-size",
  "coordinate-data",
  "mark-location-data",
  "start-coordinate-data",
  "end-coordinate-data",
  "points",
] as const

/**
 * E8 pre-flight diagnostics for 3D plotting:
 * 1. Chinese comma `，` in coordinate / offset / rotation / size fields
 * 2. Duplicate `mark-key` (`item.key`) inside `marker` nodes or bound row sets
 */
export function validateTwinPlottingE8(
  doc: TwinSceneDocumentFields,
  extraRowsByNode?: ReadonlyMap<string, Row[]>,
): TwinE8Diagnostic[] {
  const diagnostics: TwinE8Diagnostic[] = []
  const nodes = doc.nodes ?? []

  for (const node of nodes) {
    inspectChineseCommaValue(node.position, node.id, "position", diagnostics)
    inspectChineseCommaValue(node.independentOrigin, node.id, "independentOrigin", diagnostics)

    const reportedDuplicateItemKeys = new Set<string>()
    const props = isPlainRecord(node.props) ? node.props : undefined
    if (props) {
      for (const field of E8_COMMA_PROP_FIELDS) {
        if (props[field] !== undefined) {
          inspectChineseCommaValue(props[field], node.id, field, diagnostics)
        }
      }

      if (Array.isArray(props.items)) {
        const seenKeys = new Map<string, number>()
        for (let i = 0; i < props.items.length; i += 1) {
          const item = props.items[i]
          if (!isPlainRecord(item)) continue
          inspectChineseCommaValue(item.position, node.id, "items.position", diagnostics, i)
          inspectChineseCommaValue(item.lonLatAlt, node.id, "items.lonLatAlt", diagnostics, i)
          inspectChineseCommaValue(
            item["coordinate-data"],
            node.id,
            "items.coordinate-data",
            diagnostics,
            i,
          )
          const rawItemKey = item.key ?? item["mark-key"]
          const key =
            typeof rawItemKey === "string" || typeof rawItemKey === "number"
              ? String(rawItemKey).trim()
              : ""
          if (key) {
            const prevIdx = seenKeys.get(key)
            if (prevIdx !== undefined) {
              reportedDuplicateItemKeys.add(key)
              diagnostics.push({
                code: "duplicateMarkerKey",
                nodeId: node.id,
                field: "mark-key",
                itemIndex: i,
                message: `标记节点 "${node.id}" 存在重复 mark-key "${key}"（索引 ${prevIdx} 与 ${i}）。`,
              })
            } else {
              seenKeys.set(key, i)
            }
          }
        }
      }
    }

    const extraRows = extraRowsByNode?.get(node.id)
    if (extraRows && extraRows.length > 0) {
      const binding = (doc.dataBindings ?? []).find((b) => b.targetNodeId === node.id)
      const coordKey =
        binding?.fieldMap?.coord ||
        binding?.fieldMap?.["mark-location-data"] ||
        binding?.fieldMap?.["coordinate-data"] ||
        binding?.fieldMap?.position
      const explicitKeyField = binding?.fieldMap?.key || binding?.fieldMap?.["mark-key"]
      const keyField = explicitKeyField || "mark-key"
      const seenRowKeys = new Map<string, number>()
      for (let i = 0; i < extraRows.length; i += 1) {
        const row = extraRows[i]!
        if (coordKey && row[coordKey] !== undefined) {
          inspectChineseCommaValue(row[coordKey], node.id, coordKey, diagnostics, i)
        } else {
          for (const fallbackCoordKey of [
            "coordinate-data",
            "mark-location-data",
            "coord",
            "position",
            "位置",
            "start-coordinate-data",
            "end-coordinate-data",
            "起始点",
            "结束点",
          ] as const) {
            if (row[fallbackCoordKey] !== undefined) {
              inspectChineseCommaValue(row[fallbackCoordKey], node.id, fallbackCoordKey, diagnostics, i)
            }
          }
        }
        if (node.kind === "marker") {
          const rk =
            (explicitKeyField ? row[explicitKeyField] : undefined) ??
            row["mark-key"] ??
            row.key ??
            row.id
          const keyStr = typeof rk === "string" || typeof rk === "number" ? String(rk).trim() : ""
          if (keyStr) {
            const prevIdx = seenRowKeys.get(keyStr)
            if (prevIdx !== undefined) {
              if (!reportedDuplicateItemKeys.has(keyStr)) {
                diagnostics.push({
                  code: "duplicateMarkerKey",
                  nodeId: node.id,
                  field: keyField,
                  itemIndex: i,
                  message: `标记节点 "${node.id}" 绑定数据存在重复 ${keyField} "${keyStr}"（行 ${prevIdx} 与 ${i}）。`,
                })
              }
            } else {
              seenRowKeys.set(keyStr, i)
            }
          }
        }
      }
    }
  }

  return diagnostics
}

type MicroToken =
  | { kind: "num"; value: number }
  | { kind: "str"; value: string }
  | { kind: "ident"; value: string }
  | { kind: "op"; value: string }

function tokenizeMicroScript(src: string): MicroToken[] {
  const tokens: MicroToken[] = []
  let i = 0
  const n = src.length
  while (i < n) {
    const ch = src[i]!
    if (/\s/.test(ch)) {
      i += 1
      continue
    }
    if (ch === "/" && src[i + 1] === "/") {
      while (i < n && src[i] !== "\n") i += 1
      continue
    }
    if (ch === "-" && src[i + 1] === "-") {
      while (i < n && src[i] !== "\n") i += 1
      continue
    }
    if (ch === '"' || ch === "'") {
      const quote = ch
      i += 1
      let out = ""
      while (i < n && src[i] !== quote) {
        if (src[i] === "\\" && i + 1 < n) {
          const esc = src[i + 1]!
          if (esc === "n") out += "\n"
          else if (esc === "r") out += "\r"
          else if (esc === "t") out += "\t"
          else out += esc
          i += 2
        } else {
          out += src[i]!
          i += 1
        }
      }
      if (src[i] !== quote) throw new Error("unterminated string")
      i += 1
      tokens.push({ kind: "str", value: out })
      continue
    }
    if (/\d/.test(ch) || (ch === "." && i + 1 < n && /\d/.test(src[i + 1]!))) {
      let end = i
      while (end < n && /[\d.]/.test(src[end]!)) end += 1
      if (end < n && (src[end] === "e" || src[end] === "E")) {
        end += 1
        if (src[end] === "+" || src[end] === "-") end += 1
        while (end < n && /\d/.test(src[end]!)) end += 1
      }
      const num = Number(src.slice(i, end))
      if (!Number.isFinite(num)) throw new Error("invalid number")
      tokens.push({ kind: "num", value: num })
      i = end
      continue
    }
    if (/[A-Za-z_$]/.test(ch)) {
      let end = i + 1
      while (end < n && /[A-Za-z0-9_$]/.test(src[end]!)) end += 1
      tokens.push({ kind: "ident", value: src.slice(i, end) })
      i = end
      continue
    }
    const three = src.slice(i, i + 3)
    if (three === "===" || three === "!==") {
      tokens.push({ kind: "op", value: three })
      i += 3
      continue
    }
    const two = src.slice(i, i + 2)
    if (
      two === "==" ||
      two === "!=" ||
      two === "~=" ||
      two === "<=" ||
      two === ">=" ||
      two === "&&" ||
      two === "||" ||
      two === ".." ||
      two === "//"
    ) {
      tokens.push({ kind: "op", value: two })
      i += 2
      continue
    }
    if ("+-*/%<>!?:.[](),;{}".includes(ch)) {
      tokens.push({ kind: "op", value: ch })
      i += 1
      continue
    }
    throw new Error(`unexpected token: ${ch}`)
  }
  return tokens
}

function evalMicroTokens(
  tokens: MicroToken[],
  scope: Record<string, unknown>,
): { returned: boolean; value: unknown } {
  let idx = 0
  const peek = () => tokens[idx]
  const consume = () => tokens[idx++]
  const matchOp = (op: string): boolean => {
    const t = peek()
    if (t?.kind === "op" && t.value === op) {
      idx += 1
      return true
    }
    return false
  }
  const matchIdent = (kw: string): boolean => {
    const t = peek()
    if (t?.kind === "ident" && t.value === kw) {
      idx += 1
      return true
    }
    return false
  }

  const SAFE_FUNCS: Record<string, (...args: unknown[]) => unknown> = {
    Number: (v) => Number(v),
    String: (v) => (v === undefined || v === null ? "" : String(v)),
    Boolean: (v) => Boolean(v),
    Math_abs: (v) => Math.abs(Number(v)),
    Math_round: (v) => Math.round(Number(v)),
    Math_floor: (v) => Math.floor(Number(v)),
    Math_ceil: (v) => Math.ceil(Number(v)),
    Math_min: (...args) => Math.min(...args.map(Number)),
    Math_max: (...args) => Math.max(...args.map(Number)),
  }

  const parseExpr = (): unknown => parseTernary()

  const parseTernary = (): unknown => {
    const cond = parseOr()
    if (matchOp("?")) {
      const tVal = parseExpr()
      if (!matchOp(":")) throw new Error("expected ':' in ternary")
      const fVal = parseExpr()
      return cond ? tVal : fVal
    }
    return cond
  }

  const parseOr = (): unknown => {
    let left = parseAnd()
    while (matchOp("||") || matchIdent("or")) {
      const right = parseAnd()
      left = left || right
    }
    return left
  }

  const parseAnd = (): unknown => {
    let left = parseEquality()
    while (matchOp("&&") || matchIdent("and")) {
      const right = parseEquality()
      left = left && right
    }
    return left
  }

  const parseEquality = (): unknown => {
    let left = parseRelational()
    while (true) {
      if (matchOp("===") || matchOp("==")) {
        const right = parseRelational()
        left = left === right || (left == null && right == null)
      } else if (matchOp("!==") || matchOp("!=") || matchOp("~=")) {
        const right = parseRelational()
        left = !(left === right || (left == null && right == null))
      } else {
        break
      }
    }
    return left
  }

  const parseRelational = (): unknown => {
    let left = parseConcat()
    while (true) {
      if (matchOp("<")) left = Number(left) < Number(parseConcat())
      else if (matchOp("<=")) left = Number(left) <= Number(parseConcat())
      else if (matchOp(">")) left = Number(left) > Number(parseConcat())
      else if (matchOp(">=")) left = Number(left) >= Number(parseConcat())
      else break
    }
    return left
  }

  const parseConcat = (): unknown => {
    let left = parseAdditive()
    while (matchOp("..")) {
      const right = parseAdditive()
      left = `${left ?? ""}${right ?? ""}`
    }
    return left
  }

  const parseAdditive = (): unknown => {
    let left = parseMultiplicative()
    while (true) {
      if (matchOp("+")) {
        const right = parseMultiplicative()
        left =
          typeof left === "string" || typeof right === "string"
            ? `${left ?? ""}${right ?? ""}`
            : Number(left) + Number(right)
      } else if (matchOp("-")) {
        left = Number(left) - Number(parseMultiplicative())
      } else {
        break
      }
    }
    return left
  }

  const parseMultiplicative = (): unknown => {
    let left = parseUnary()
    while (true) {
      if (matchOp("*")) left = Number(left) * Number(parseUnary())
      else if (matchOp("/")) left = Number(left) / Number(parseUnary())
      else if (matchOp("//")) left = Math.floor(Number(left) / Number(parseUnary()))
      else if (matchOp("%")) left = Number(left) % Number(parseUnary())
      else break
    }
    return left
  }

  const parseUnary = (): unknown => {
    if (matchOp("!") || matchIdent("not")) return !parseUnary()
    if (matchOp("-")) return -Number(parseUnary())
    if (matchOp("+")) return +Number(parseUnary())
    return parsePostfix()
  }

  const parsePostfix = (): unknown => {
    let cur = parsePrimary()
    let safeFnKey: string | null =
      typeof cur === "string" && (cur === "Number" || cur === "String" || cur === "Boolean")
        ? cur
        : null
    if (cur === "__MATH__") safeFnKey = "Math"
    while (true) {
      if (matchOp(".")) {
        const next = consume()
        if (next?.kind !== "ident") throw new Error("expected property name")
        const prop = next.value
        if (safeFnKey === "Math" && `Math_${prop}` in SAFE_FUNCS) {
          safeFnKey = `Math_${prop}`
          cur = SAFE_FUNCS[safeFnKey]
          continue
        }
        safeFnKey = null
        if (prop === "__proto__" || prop === "constructor" || prop === "prototype") {
          cur = undefined
        } else if (cur !== null && cur !== undefined && typeof cur === "object") {
          cur = (cur as Record<string, unknown>)[prop]
        } else {
          cur = undefined
        }
      } else if (matchOp("[")) {
        const key = parseExpr()
        if (!matchOp("]")) throw new Error("expected ']'")
        safeFnKey = null
        const kStr = String(key)
        if (kStr === "__proto__" || kStr === "constructor" || kStr === "prototype") {
          cur = undefined
        } else if (cur !== null && cur !== undefined && typeof cur === "object") {
          cur = (cur as Record<string, unknown>)[kStr]
        } else {
          cur = undefined
        }
      } else if (matchOp("(")) {
        const args: unknown[] = []
        if (!matchOp(")")) {
          do {
            args.push(parseExpr())
          } while (matchOp(","))
          if (!matchOp(")")) throw new Error("expected ')'")
        }
        if (typeof cur === "function") {
          cur = (cur as (...a: unknown[]) => unknown)(...args)
        } else if (safeFnKey && safeFnKey in SAFE_FUNCS) {
          cur = SAFE_FUNCS[safeFnKey]!(...args)
        } else {
          throw new Error("unsupported function call")
        }
        safeFnKey = null
      } else {
        break
      }
    }
    return cur
  }

  const parsePrimary = (): unknown => {
    const t = consume()
    if (!t) throw new Error("unexpected end of expression")
    if (t.kind === "num" || t.kind === "str") return t.value
    if (t.kind === "ident") {
      if (t.value === "true") return true
      if (t.value === "false") return false
      if (t.value === "null" || t.value === "undefined" || t.value === "nil") return undefined
      if (t.value === "Math") return "__MATH__"
      if (t.value in SAFE_FUNCS && peek()?.kind === "op" && peek()?.value === "(") {
        return SAFE_FUNCS[t.value]
      }
      if (Object.hasOwn(scope, t.value)) return scope[t.value]
      return undefined
    }
    if (t.kind === "op" && t.value === "(") {
      const inner = parseExpr()
      if (!matchOp(")")) throw new Error("expected ')'")
      return inner
    }
    throw new Error(`unexpected token in expression: ${t.value}`)
  }

  const skipSemi = () => {
    while (matchOp(";")) {
      // consume optional semicolons
    }
  }

  const evalBlock = (stopTokens: string[]): { returned: boolean; value: unknown } => {
    let last: unknown = undefined
    while (idx < tokens.length) {
      skipSemi()
      const t = peek()
      if (!t) break
      if (t.kind === "op" && stopTokens.includes(t.value)) break
      if (t.kind === "ident" && stopTokens.includes(t.value)) break
      const res = evalStmt()
      if (res.returned) return res
      last = res.value
    }
    return { returned: false, value: last }
  }

  const evalStmt = (): { returned: boolean; value: unknown } => {
    skipSemi()
    if (matchIdent("return")) {
      if (idx >= tokens.length || peek()?.kind === "op" && peek()?.value === ";") {
        return { returned: true, value: undefined }
      }
      const v = parseExpr()
      skipSemi()
      return { returned: true, value: v }
    }
    if (matchIdent("if")) {
      const hasParen = matchOp("(")
      const cond = parseExpr()
      if (hasParen && !matchOp(")")) throw new Error("expected ')' after if condition")
      const isLuaIf = matchIdent("then")
      const runBranch = (): { returned: boolean; value: unknown } => {
        if (!isLuaIf && matchOp("{")) {
          const out = evalBlock(["}"])
          if (!matchOp("}")) throw new Error("expected '}'")
          return out
        }
        if (isLuaIf) {
          return evalBlock(["elseif", "else", "end"])
        }
        return evalStmt()
      }
      const skipBranch = () => {
        if (!isLuaIf && matchOp("{")) {
          let depth = 1
          while (idx < tokens.length && depth > 0) {
            const tok = consume()
            if (tok?.kind === "op" && tok.value === "{") depth += 1
            else if (tok?.kind === "op" && tok.value === "}") depth -= 1
          }
          return
        }
        if (isLuaIf) {
          let depth = 1
          while (idx < tokens.length && depth > 0) {
            const tok = peek()
            if (!tok) break
            if (tok.kind === "ident" && tok.value === "if") {
              depth += 1
            } else if (depth === 1 && tok.kind === "ident" && (tok.value === "elseif" || tok.value === "else")) {
              break
            } else if (tok.kind === "ident" && tok.value === "end") {
              depth -= 1
              if (depth === 0) break
            }
            idx += 1
          }
          return
        }
        // single statement skip
        let parenDepth = 0
        while (idx < tokens.length) {
          const tok = consume()
          if (tok?.kind === "op" && tok.value === "(") parenDepth += 1
          else if (tok?.kind === "op" && tok.value === ")") parenDepth -= 1
          else if (parenDepth <= 0 && tok?.kind === "op" && tok.value === ";") break
        }
      }

      if (cond) {
        const res = runBranch()
        while (matchIdent("elseif") || (matchIdent("else") && peek()?.kind === "ident" && peek()?.value === "if")) {
          if (peek()?.kind === "ident" && peek()?.value === "if") idx += 1
          const hp = matchOp("(")
          parseExpr()
          if (hp && !matchOp(")")) throw new Error("expected ')'")
          if (isLuaIf) matchIdent("then")
          skipBranch()
        }
        if (matchIdent("else")) skipBranch()
        if (isLuaIf) matchIdent("end")
        return res
      }
      skipBranch()
      while (matchIdent("elseif")) {
        const c = parseExpr()
        matchIdent("then")
        if (c) {
          const res = evalBlock(["elseif", "else", "end"])
          while (matchIdent("elseif")) {
            parseExpr()
            matchIdent("then")
            skipBranch()
          }
          if (matchIdent("else")) skipBranch()
          matchIdent("end")
          return res
        }
        skipBranch()
      }
      if (matchIdent("else")) {
        if (peek()?.kind === "ident" && peek()?.value === "if") {
          const res = evalStmt()
          if (isLuaIf) matchIdent("end")
          return res
        }
        const res = runBranch()
        if (isLuaIf) matchIdent("end")
        return res
      }
      if (isLuaIf) matchIdent("end")
      return { returned: false, value: undefined }
    }
    const v = parseExpr()
    skipSemi()
    return { returned: false, value: v }
  }

  return evalBlock([])
}

/**
 * Evaluate a Shanhaibi data micro-processing expression (`{:data}` / `{:value}`) without `new Function`.
 */
export function evaluateMicroScript(
  script: string | undefined,
  data: unknown,
  value: unknown,
  row?: Row,
  params?: Record<string, string>,
): unknown {
  if (!script || !script.trim()) return value
  const trimmed = script.trim()
  const rewritten = trimmed
    .replace(/\{:data\}/g, "__data")
    .replace(/\{:value\}/g, "__value")
  try {
    const tokens = tokenizeMicroScript(rewritten)
    if (tokens.length === 0) return value
    const scope: Record<string, unknown> = {
      __data: data,
      __value: value,
      data,
      value,
      row: row ?? data,
      params: params ?? {},
    }
    const result = evalMicroTokens(tokens, scope)
    return result.value === undefined ? value : result.value
  } catch {
    if (trimmed.includes("{:value}") || trimmed.includes("{:data}")) {
      try {
        return trimmed
          .replace(/\{:value\}/g, value === undefined || value === null ? "" : String(value))
          .replace(/\{:data\}/g, data === undefined || data === null ? "" : String(data))
      } catch {
        return value
      }
    }
    return value
  }
}

/**
 * Filter bound rows against active linkage selections (`whitelist` / `blacklist`).
 */
export function filterRowsByLinkage(
  rows: Row[],
  binding: TwinDataBinding,
  selections: readonly ActiveLinkageSelection[],
): Row[] {
  if (!selections || selections.length === 0 || rows.length === 0) return rows
  const fm = binding.fieldMap ?? {}
  const mode = fm.linkageMode
  if (mode !== "whitelist" && mode !== "blacklist") return rows
  const sourceFilter = fm.linkageSourceId?.trim()
  const relevant = sourceFilter
    ? selections.filter((s) => s.sourceLayerId === sourceFilter)
    : selections
  if (relevant.length === 0) return rows

  return rows.filter((row) => {
    const matched = relevant.some((sel) => {
      const field = fm.linkageField?.trim() || sel.categoryField || "name"
      const cell = row[field] ?? row.name ?? row.category
      return cell !== undefined && cell !== null && String(cell) === sel.categoryValue
    })
    return mode === "whitelist" ? matched : !matched
  })
}

/**
 * Advance / evaluate smoothstep position interpolation for non-marker 3D nodes (`tweenMs > 0`).
 */
export function stepTwinBindingTweens(
  nodeId: string,
  targetPos: TwinVector3,
  tweenMs: number,
  tweenState?: TwinBindingTweenState,
  nowMs = Date.now(),
): { position: TwinVector3; active: boolean } {
  if (!tweenState || !Number.isFinite(tweenMs) || tweenMs <= 0) {
    return { position: targetPos, active: false }
  }
  const existing = tweenState.get(nodeId)
  if (!existing) {
    tweenState.set(nodeId, {
      fromPos: targetPos,
      toPos: targetPos,
      startMs: nowMs,
      durationMs: tweenMs,
    })
    return { position: targetPos, active: false }
  }

  const evalCurrent = (entry: TwinBindingTweenEntry): { pos: TwinVector3; done: boolean } => {
    const from = entry.fromPos ?? entry.toPos
    const dur = Math.max(1, entry.durationMs)
    const t = Math.max(0, Math.min(1, (nowMs - entry.startMs) / dur))
    if (t >= 1) return { pos: entry.toPos, done: true }
    const s = t * t * (3 - 2 * t)
    return {
      pos: [
        from[0] + (entry.toPos[0] - from[0]) * s,
        from[1] + (entry.toPos[1] - from[1]) * s,
        from[2] + (entry.toPos[2] - from[2]) * s,
      ],
      done: false,
    }
  }

  const targetChanged =
    existing.toPos[0] !== targetPos[0] ||
    existing.toPos[1] !== targetPos[1] ||
    existing.toPos[2] !== targetPos[2]

  if (targetChanged) {
    const cur = evalCurrent(existing).pos
    const nextEntry: TwinBindingTweenEntry = {
      fromPos: cur,
      toPos: targetPos,
      startMs: nowMs,
      durationMs: tweenMs,
    }
    tweenState.set(nodeId, nextEntry)
    const nextEval = evalCurrent(nextEntry)
    return { position: nextEval.pos, active: !nextEval.done }
  }

  const res = evalCurrent(existing)
  return { position: res.pos, active: !res.done }
}

export function resolveBindingSourceRows(
  binding: TwinDataBinding,
  ctx: TwinDataBindingEvalContext,
): Row[] {
  const sourceId = binding.sourceId?.trim()
  if (!sourceId) return []
  const tableId = binding.fieldMap?.tableId?.trim()
  const ds = ctx.dataSources?.find((s) => s.id === sourceId || s.name === sourceId)
  const tables = resolveBindingSourceTables(sourceId, ctx)
  const picked = findResolvedTableByIdOrName(tables, tableId, ds)
  if (picked) return picked.rows
  if (tableId && ds) {
    const staticMatch = findResolvedTableByIdOrName(resolveStaticSourceTables(ds), tableId, ds)
    if (staticMatch) return staticMatch.rows
  }
  return []
}

export function resolveBindingSourceTables(sourceId: string, ctx: TwinDataBindingEvalContext): ResolvedTable[] {
  if (!sourceId) return []
  const cachedTables = ctx.resolvedTablesBySourceId?.get(sourceId)
  if (cachedTables && cachedTables.length > 0) return cachedTables

  const ds = ctx.dataSources?.find((s) => s.id === sourceId || s.name === sourceId)
  if (!ds) return []
  return resolveStaticSourceTables(ds)
}

function normalizeNodeCommaProps(node: TwinSceneNode): TwinSceneNode {
  if (!isPlainRecord(node.props)) return node
  let changed = false
  const nextProps: Record<string, unknown> = { ...node.props }
  for (const field of E8_COMMA_PROP_FIELDS) {
    const val = nextProps[field]
    if (typeof val === "string" && val.includes("\uFF0C")) {
      nextProps[field] = val.replace(/\uFF0C/g, ",")
      changed = true
    }
  }
  return changed ? { ...node, props: nextProps } : node
}

export function resolveCoordFromRow(
  row: Row,
  binding: TwinDataBinding,
  fm: Record<string, string>,
): { vec: TwinVector3 | null; isExplicitXyz: boolean } {
  const axisOrder =
    binding.mode === "lonLatAlt" || fm.axisOrder === "xyz" ? "xyz" : "xzy"
  const coordField =
    fm.coord || fm["mark-location-data"] || fm["coordinate-data"] || fm.position
  if (coordField && row[coordField] !== undefined) {
    const parsed = parseCoordTuple(row[coordField], axisOrder)
    return { vec: parsed.vec, isExplicitXyz: false }
  }

  if (binding.mode === "lonLatAlt") {
    const lonKey = fm.lon || "lon"
    const latKey = fm.lat || "lat"
    const altKey = fm.alt || "alt"
    const lon = toFiniteNumber(row[lonKey] ?? row.lng ?? row.longitude ?? row["经度"])
    const lat = toFiniteNumber(row[latKey] ?? row.latitude ?? row["纬度"])
    const alt = toFiniteNumber(row[altKey] ?? row.altitude ?? row["海拔"]) ?? 0
    if (lon !== null && lat !== null) {
      return { vec: [lon, lat, alt], isExplicitXyz: true }
    }
  } else {
    const xKey = fm.x || "x"
    const yKey = fm.y || "y"
    const zKey = fm.z || "z"
    const hasAnyAxis =
      row[xKey] !== undefined || row[yKey] !== undefined || row[zKey] !== undefined
    if (hasAnyAxis) {
      const x = toFiniteNumber(row[xKey]) ?? 0
      const y = toFiniteNumber(row[yKey]) ?? 0
      const z = toFiniteNumber(row[zKey]) ?? 0
      return { vec: [x, y, z], isExplicitXyz: true }
    }
  }

  for (const fallbackKey of [
    "位置",
    "coordinate-data",
    "mark-location-data",
    "coord",
    "position",
  ] as const) {
    if (row[fallbackKey] !== undefined) {
      const parsed = parseCoordTuple(row[fallbackKey], axisOrder)
      if (parsed.vec) {
        return { vec: parsed.vec, isExplicitXyz: false }
      }
    }
  }

  return { vec: null, isExplicitXyz: true }
}

function resolveEndpointCoordFromRow(
  row: Row,
  binding: TwinDataBinding,
  fm: Record<string, string>,
  endpoint: "start" | "end",
): TwinVector3 | null {
  const axisOrder =
    binding.mode === "lonLatAlt" || fm.axisOrder === "xyz" ? "xyz" : "xzy"
  const explicitKey =
    endpoint === "start"
      ? fm.startCoord || fm["start-coordinate-data"]
      : fm.endCoord || fm["end-coordinate-data"]
  if (explicitKey && row[explicitKey] !== undefined) {
    return parseCoordTuple(row[explicitKey], axisOrder).vec
  }

  if (binding.mode === "lonLatAlt") {
    const lon = toFiniteNumber(
      endpoint === "start"
        ? (row[fm.startLon || "startLon"] ?? row.fromLon ?? row["起点经度"])
        : (row[fm.endLon || "endLon"] ?? row.toLon ?? row["终点经度"]),
    )
    const lat = toFiniteNumber(
      endpoint === "start"
        ? (row[fm.startLat || "startLat"] ?? row.fromLat ?? row["起点纬度"])
        : (row[fm.endLat || "endLat"] ?? row.toLat ?? row["终点纬度"]),
    )
    const alt =
      toFiniteNumber(
        endpoint === "start"
          ? (row[fm.startAlt || "startAlt"] ?? row.fromAlt ?? row["起点海拔"])
          : (row[fm.endAlt || "endAlt"] ?? row.toAlt ?? row["终点海拔"]),
      ) ?? 0
    if (lon !== null && lat !== null) return [lon, lat, alt]
  } else {
    const xKey = endpoint === "start" ? fm.startX || "startX" : fm.endX || "endX"
    const yKey = endpoint === "start" ? fm.startY || "startY" : fm.endY || "endY"
    const zKey = endpoint === "start" ? fm.startZ || "startZ" : fm.endZ || "endZ"
    if (row[xKey] !== undefined || row[yKey] !== undefined || row[zKey] !== undefined) {
      return [
        toFiniteNumber(row[xKey]) ?? 0,
        toFiniteNumber(row[yKey]) ?? 0,
        toFiniteNumber(row[zKey]) ?? 0,
      ]
    }
  }

  const fallbacks =
    endpoint === "start"
      ? (["start-coordinate-data", "起始点", "起点", "startCoord", "start", "from"] as const)
      : (["end-coordinate-data", "结束点", "终点", "endCoord", "end", "to"] as const)
  for (const key of fallbacks) {
    if (row[key] !== undefined) {
      const parsed = parseCoordTuple(row[key], axisOrder)
      if (parsed.vec) return parsed.vec
    }
  }
  return null
}

function normalizeBoundOpacity(raw: unknown): number | null {
  const op = toFiniteNumber(raw)
  if (op === null) return null
  const normalized = op > 1 && op <= 100 ? op / 100 : op
  return Math.max(0, Math.min(1, normalized))
}

function blendHexColor(fromHex: string, toHex: string, ratio: number): string {
  const parseRgb = (hex: string): [number, number, number] | null => {
    const clean = hex.trim().replace(/^#/, "")
    if (clean.length === 3) {
      const r = Number.parseInt(clean[0]! + clean[0]!, 16)
      const g = Number.parseInt(clean[1]! + clean[1]!, 16)
      const b = Number.parseInt(clean[2]! + clean[2]!, 16)
      return [r, g, b].every(Number.isFinite) ? [r, g, b] : null
    }
    if (clean.length >= 6) {
      const r = Number.parseInt(clean.slice(0, 2), 16)
      const g = Number.parseInt(clean.slice(2, 4), 16)
      const b = Number.parseInt(clean.slice(4, 6), 16)
      return [r, g, b].every(Number.isFinite) ? [r, g, b] : null
    }
    return null
  }
  const a = parseRgb(fromHex)
  const b = parseRgb(toHex)
  if (!a || !b) return toHex
  const t = Math.max(0, Math.min(1, ratio))
  const toByte = (v: number) => Math.round(v).toString(16).padStart(2, "0")
  return `#${toByte(a[0] + (b[0] - a[0]) * t)}${toByte(a[1] + (b[1] - a[1]) * t)}${toByte(a[2] + (b[2] - a[2]) * t)}`
}

function findRelationshipMatchedRow(
  rows: Row[],
  node: TwinSceneNode,
  fm: Record<string, string>,
): Row | undefined {
  if (rows.length === 0) return undefined
  const props = isPlainRecord(node.props) ? node.props : undefined
  const relField =
    typeof props?.["relationship-field"] === "string" ? props["relationship-field"].trim() : ""
  const relValue =
    typeof props?.["relationship-value"] === "string" ? props["relationship-value"].trim() : ""
  if (relField && relValue) {
    const matched = rows.find(
      (r) => r[relField] !== undefined && r[relField] !== null && String(r[relField]).trim() === relValue,
    )
    if (matched) return matched
  }
  if (node.kind === "polygon") {
    const nameKey = fm.name || "name"
    const byName = rows.find(
      (r) =>
        (r[nameKey] !== undefined && String(r[nameKey]).trim() === node.name) ||
        (r["区域"] !== undefined && String(r["区域"]).trim() === node.name),
    )
    if (byName) return byName
  }
  return rows[0]
}

function coerceMicroVec3(
  value: unknown,
  fallback: TwinVector3,
  mode: TwinDataBinding["mode"],
  axisOrder?: string,
): TwinVector3 {
  const order = mode === "lonLatAlt" || axisOrder === "xyz" ? "xyz" : "xzy"
  const parsed = parseCoordTuple(value, order)
  return parsed.vec ?? fallback
}

/**
 * Evaluate all `twinDoc.dataBindings` against live data tables, linkage selections,
 * conditions, `microScript`, conditional styles, GLTF `by-name` props, and tweens.
 */
export function applyTwinDataBindings(
  twinDoc: TwinSceneDocumentFields,
  ctx: TwinDataBindingEvalContext,
  tweenState?: TwinBindingTweenState,
): TwinDataBindingApplyResult {
  const bindings = twinDoc.dataBindings ?? []
  const rawNodes = twinDoc.nodes ?? []
  const boundRowsByNode = new Map<string, Row[]>()
  const worldOrigin = twinDoc.sceneSettings?.worldOrigin
  const paramsMap: Record<string, string> = Object.fromEntries(
    (ctx.projectParams ?? []).map((p) => [p.key, p.value]),
  )
  const conditionContext = buildConditionContext({
    dataSources: ctx.dataSources,
    resolvedTablesBySourceId: ctx.resolvedTablesBySourceId,
    dataConditions: ctx.dataConditions,
    projectParams: ctx.projectParams,
  })
  const nowMs = ctx.nowMs ?? Date.now()
  const resolvePublicRowsForMap3d = (sourceId?: string, tableId?: string): Record<string, unknown>[] => {
    const targetDs =
      (sourceId ? ctx.dataSources?.find((ds) => ds.id === sourceId) : undefined) ??
      ctx.dataSources?.[0]
    if (!targetDs) return []
    return resolveBindingSourceRows(
      {
        id: "__map3d_public__",
        targetNodeId: "",
        mode: "space",
        sourceId: targetDs.id,
        fieldMap: tableId ? { tableId } : {},
      },
      ctx,
    )
  }

  if (bindings.length === 0) {
    const mapControlled = applyAllMap3dNameControls(
      rawNodes.map(normalizeNodeCommaProps),
      resolvePublicRowsForMap3d,
      paramsMap,
    )
    const modelControlled = applyAllSceneModelNameControls(
      mapControlled,
      resolvePublicRowsForMap3d,
      boundRowsByNode,
    )
    const controlledNodes = applyAllParticleDataLayerControls(
      applyAllPathAnimationDataLayerControls(
        applyAllMarkerDataLayerControls(
          modelControlled,
          resolvePublicRowsForMap3d,
          worldOrigin,
          boundRowsByNode,
          ctx,
          conditionContext,
        ),
        resolvePublicRowsForMap3d,
        worldOrigin,
        boundRowsByNode,
        tweenState,
        nowMs,
        ctx,
        conditionContext,
      ),
      resolvePublicRowsForMap3d,
      worldOrigin,
      boundRowsByNode,
      ctx,
      conditionContext,
    )
    const nextDoc: TwinSceneDocumentFields = { ...twinDoc, nodes: controlledNodes }
    const diagnostics = validateTwinPlottingE8(twinDoc, boundRowsByNode)
    return { doc: nextDoc, diagnostics, boundRowsByNode, activeTweens: false }
  }

  const measurements: MeasurementSet[] = []
  const byNodeId = new Map<string, TwinDataBinding[]>()
  for (const b of bindings) {
    if (!b.targetNodeId) continue
    const list = byNodeId.get(b.targetNodeId) ?? []
    list.push(b)
    byNodeId.set(b.targetNodeId, list)
  }

  // A ledger can bind many stationary devices to one feed. Index it once for this
  // evaluation only, keeping all duplicate keys so the quality check still runs.
  const stationFeeds = new Map<string, Map<string, Row[]>>()
  function stationRows(binding: TwinDataBinding, fm: Record<string, string>, code: string) {
    const id = JSON.stringify([binding.sourceId, fm.tableId, fm.key])
    let index = stationFeeds.get(id)
    if (!index) {
      index = new Map<string, Row[]>()
      for (const row of resolveBindingSourceRows(binding, ctx)) {
        const k = pointKey(row, fm)
        const existing = index.get(k)
        if (existing) existing.push(row)
        else index.set(k, [row])
      }
      stationFeeds.set(id, index)
    }
    return index.get(code) ?? []
  }
  let activeTweens = false
  const nextNodes: TwinSceneNode[] = rawNodes.map((origNode) => {
    const node = normalizeNodeCommaProps(origNode)
    const nodeBindings = byNodeId.get(node.id)
    if (!nodeBindings || nodeBindings.length === 0) return node

    let updated: TwinSceneNode = node
    for (const binding of nodeBindings) {
      const simulated = updated.kind === "marker" && binding.fieldMap?.readingMode === "sample"
      const fm = simulated ? sampleFields(binding.fieldMap!) : binding.fieldMap ?? {}
      const markerKey = updated.kind === "marker" ? fm.markerKeyFilter?.trim() : ""
      const indexed = !simulated && markerKey && fm.stationAnchor && fm.key && !ctx.linkageSelections?.length && !fm.filterConditionId
      const rawRows: Row[] = simulated ? readSamples(updated)
        : indexed ? stationRows(binding, fm, markerKey!) : resolveBindingSourceRows(binding, ctx)
      let rows = simulated ? rawRows : filterRowsByLinkage(rawRows, binding, ctx.linkageSelections ?? [])

      if (!simulated && fm.filterConditionId && ctx.dataConditions?.length) {
        const cond = ctx.dataConditions.find((c) => c.id === fm.filterConditionId)
        if (cond) {
          rows = rows.filter((r) => evaluateDataCondition(cond, [r], conditionContext).matched)
        }
      }

      if (markerKey && !indexed) rows = rows.filter(row => pointKey(row, fm) === markerKey)
      if (!simulated && !markerKey && updated.kind === "marker" && fm.stationKeyScope === "items") {
        const items = Array.isArray(updated.props?.items) ? updated.props.items : []
        const allowed = new Set(items.map(item => String(item?.key ?? "").trim()))
        rows = rows.filter(row => allowed.has(pointKey(row, fm)))
      }
      boundRowsByNode.set(node.id, rows)
      const tweenMs = binding.tweenMs ?? 300

      if (updated.kind === "marker") {
        const prevProps = isPlainRecord(updated.props) ? updated.props : {}
        const prevItems = Array.isArray(prevProps.items) ? prevProps.items : []
        const byKey = new Map(prevItems.filter(isPlainRecord).map(item => [String(item.key ?? ""), item]))
        const monitoring = readingEnabled(fm)
        // Keep configured positions when a feed loses a row. Never show yesterday's
        // number as a current value just because the latest result set is empty.
        if (monitoring && !simulated) {
          const received = new Set(rows.map(row => pointKey(row, fm)))
          const keyField = fm.key || fm["mark-key"] || "key"
          const missingKeys = markerKey ? [markerKey] : [...byKey.keys()]
          const missing = missingKeys.flatMap(key => key && !received.has(key)
            ? [{ [fm.name || "name"]: byKey.get(key)?.name ?? key, [keyField]: key }] : [])
          if (missing.length) rows = [...rows, ...missing]
        }
        const readings = monitoring ? measuredRows(rows, fm, nowMs) : undefined
        if (readings) measurements.push({ slotId: ctx.slotId, bindingId: binding.id, fields: fm, readings })
        const explicitKeyField = fm.key || fm["mark-key"]
        const nameField = fm.name || fm["mark-name"] || "name"
        const stateField = fm.state || fm["style-state"] || "state"
        const styleCond = fm.styleConditionId
          ? ctx.dataConditions?.find((c) => c.id === fm.styleConditionId)
          : undefined

        const nextItems =
          rows.length > 0
            ? rows.map((row, idx) => {
                const rawKey =
                  (explicitKeyField ? row[explicitKeyField] : undefined) ??
                  row["mark-key"] ??
                  row.key ??
                  row.id ??
                  row[nameField] ??
                  row["mark-name"] ??
                  `${node.id}-item-${idx + 1}`
                const key = String(rawKey).trim()
                const prevItem = byKey.get(key) ?? (!monitoring && !markerKey && isPlainRecord(prevItems[idx]) ? prevItems[idx] : {})
                const rawName = row[nameField] ?? row.name ?? key
                const name = String(rawName)

                const positionAnchor = !simulated && binding.mode === "space" && fm.stationKeyScope === "items" && Array.isArray(prevItem.position)
                  ? prevItem.position as TwinVector3
                  : !simulated && binding.mode === "space" && fm.stationAnchor
                    ? parseCoordTuple(fm.stationAnchor, "xyz").vec
                    : null
                const { vec: parsedCoord } = resolveCoordFromRow(row, binding, fm)
                const previousPosition = binding.mode === "lonLatAlt" ? prevItem.lonLatAlt : prevItem.position
                const basePos = positionAnchor ?? parsedCoord ?? (monitoring && Array.isArray(previousPosition)
                  ? previousPosition as TwinVector3 : [0, 0, 0] as TwinVector3)
                const hasMicro = !simulated && Boolean(binding.microScript && binding.microScript.trim())
                const scripted = hasMicro
                  ? evaluateMicroScript(binding.microScript, row, basePos, row, paramsMap)
                  : basePos
                const resolvedVec = hasMicro
                  ? coerceMicroVec3(
                      scripted,
                      basePos,
                      binding.mode,
                      typeof scripted === "string" ? fm.axisOrder : "xyz",
                    )
                  : basePos

                const useGeo = binding.mode === "lonLatAlt"
                const lonLatAlt: TwinVector3 = useGeo ? resolvedVec : [0, 0, 0]
                const position: TwinVector3 = useGeo
                  ? lonLatAltToEnu(resolvedVec[0], resolvedVec[1], resolvedVec[2], worldOrigin)
                  : resolvedVec

                let stateId =
                  row[stateField] !== undefined
                    ? String(row[stateField])
                    : typeof prevItem.stateId === "string"
                      ? prevItem.stateId
                      : "default"
                if (styleCond && evaluateDataCondition(styleCond, [row], conditionContext).matched) {
                  stateId = fm.styleState || "alarm"
                }

                const popupPanelUid =
                  fm.popupPanelUid && row[fm.popupPanelUid] !== undefined
                    ? String(row[fm.popupPanelUid])
                    : prevItem.popupPanelUid

                return {
                  ...prevItem,
                  key,
                  name: readings?.[idx] ? readingLabel(readings[idx]!, simulated, row, fm) : name,
                  position,
                  lonLatAlt,
                  useGeo,
                  stateId: readings?.[idx]?.status ?? stateId,
                  ...(popupPanelUid ? { popupPanelUid } : {}),
                }
              })
            : prevItems

        updated = {
          ...updated,
          props: {
            ...prevProps,
            ...(monitoring ? measurementAppearance(fm) : {}),
            items: (monitoring || markerKey) && !rows.length ? [] : nextItems,
            positionTween: tweenMs > 0,
          },
        }
        continue
      }

      if (updated.kind === "heatmap") {
        const prevProps = isPlainRecord(updated.props) ? updated.props : {}
        const prevPoints = Array.isArray(prevProps.points) ? prevProps.points : []
        const valueKey = fm.value || fm.heat || "value"
        const useGeo = binding.mode === "lonLatAlt"
        const nextPoints =
          rows.length > 0
            ? rows
                .map((row) => {
                  const { vec: parsedCoord } = resolveCoordFromRow(row, binding, fm)
                  if (!parsedCoord && !binding.microScript) return null
                  const baseCoord = parsedCoord ?? ([0, 0, 0] as TwinVector3)
                  const rawHeat =
                    toFiniteNumber(
                      row[valueKey] ?? row["热度"] ?? row.value ?? row.heat ?? row.count,
                    ) ?? 0
                  let resolvedCoord = baseCoord
                  let resolvedHeat = rawHeat
                  if (binding.microScript) {
                    const scripted = evaluateMicroScript(
                      binding.microScript,
                      row,
                      rawHeat,
                      row,
                      paramsMap,
                    )
                    const numOut = toFiniteNumber(scripted)
                    if (numOut !== null) {
                      resolvedHeat = numOut
                    } else {
                      resolvedCoord = coerceMicroVec3(
                        scripted,
                        baseCoord,
                        binding.mode,
                        fm.axisOrder,
                      )
                    }
                  }
                  const lonLatAlt: TwinVector3 = useGeo ? resolvedCoord : [0, 0, 0]
                  const position: TwinVector3 = useGeo
                    ? lonLatAltToEnu(
                        resolvedCoord[0],
                        resolvedCoord[1],
                        resolvedCoord[2],
                        worldOrigin,
                      )
                    : resolvedCoord
                  return {
                    position,
                    lonLatAlt,
                    useGeo,
                    value: resolvedHeat,
                  }
                })
                .filter((pt): pt is NonNullable<typeof pt> => pt !== null)
            : prevPoints
        updated = {
          ...updated,
          props: {
            ...prevProps,
            points: nextPoints.length > 0 ? nextPoints : prevPoints,
          },
        }
        continue
      }

      if (updated.kind === "flyline") {
        const prevProps = isPlainRecord(updated.props) ? updated.props : {}
        const prevPairs = Array.isArray(prevProps.pairs) ? prevProps.pairs : []
        const useGeo = binding.mode === "lonLatAlt"
        const defaultSpeed = toFiniteNumber(prevProps.speed ?? prevProps["animation-speed"]) ?? 1
        const defaultCurvature = toFiniteNumber(prevProps.curvature) ?? 0.35
        const nextPairs =
          rows.length > 0
            ? rows
                .map((row, idx) => {
                  const sVec = resolveEndpointCoordFromRow(row, binding, fm, "start")
                  const eVec = resolveEndpointCoordFromRow(row, binding, fm, "end")
                  if (!sVec || !eVec) return null
                  const pairId = String(
                    (fm.key ? row[fm.key] : undefined) ??
                      row.id ??
                      row.key ??
                      `${node.id}-pair-${idx + 1}`,
                  )
                  const speed =
                    toFiniteNumber((fm.speed ? row[fm.speed] : undefined) ?? row.speed) ??
                    defaultSpeed
                  const curvature =
                    toFiniteNumber(
                      (fm.curvature ? row[fm.curvature] : undefined) ?? row.curvature,
                    ) ?? defaultCurvature
                  const startEnu = useGeo
                    ? lonLatAltToEnu(sVec[0], sVec[1], sVec[2], worldOrigin)
                    : sVec
                  const endEnu = useGeo
                    ? lonLatAltToEnu(eVec[0], eVec[1], eVec[2], worldOrigin)
                    : eVec
                  return {
                    id: pairId,
                    start: startEnu,
                    end: endEnu,
                    startGeo: useGeo ? sVec : ([0, 0, 0] as TwinVector3),
                    endGeo: useGeo ? eVec : ([0, 0, 0] as TwinVector3),
                    useGeo,
                    speed,
                    curvature,
                  }
                })
                .filter((pair): pair is NonNullable<typeof pair> => pair !== null)
            : prevPairs
        updated = {
          ...updated,
          props: {
            ...prevProps,
            ...(nextPairs.length > 0 ? { pairs: nextPairs } : {}),
          },
        }
        continue
      }

      // Path/Region plotting, trajectory playback (`pathAnimation`), & general 3D nodes (`fence`, `pipeline`, `streamer`, `polygon`, `gltfModel`, `primitive`, `transformGroup`, etc.)
      const prevProps = isPlainRecord(updated.props) ? updated.props : {}
      const nextProps: Record<string, unknown> = { ...prevProps }
      const isPathAnim = updated.kind === "pathAnimation"
      const isRealtimePathAnim = isPathAnim && prevProps.pathDataKind === "realtimePos"
      const isPolylineOrPolygon =
        isPathAnim ||
        updated.kind === "fence" ||
        updated.kind === "pipeline" ||
        updated.kind === "streamer" ||
        updated.kind === "polygon"

      let boundPathVerticesApplied = false
      if (isPolylineOrPolygon && (rows.length >= 2 || (isRealtimePathAnim && rows.length >= 1))) {
        const pathMode =
          isPathAnim && prevProps.dataCoordType === "lonLat"
            ? "lonLatAlt"
            : isPathAnim && prevProps.dataCoordType === "space"
              ? "space"
              : binding.mode
        const dataPosField =
          isPathAnim && typeof prevProps.dataPosField === "string" && prevProps.dataPosField.trim()
            ? prevProps.dataPosField.trim()
            : undefined
        const effBinding = pathMode === binding.mode ? binding : { ...binding, mode: pathMode }
        const effFm = dataPosField ? { ...fm, coord: dataPosField } : fm
        const pathPts: TwinVector3[] = []
        const hasMicro = Boolean(binding.microScript && binding.microScript.trim())
        for (const r of rows) {
          const { vec: cVec } = resolveCoordFromRow(r, effBinding, effFm)
          if (!cVec) continue
          const scripted = hasMicro
            ? evaluateMicroScript(binding.microScript, r, cVec, r, paramsMap)
            : cVec
          const resolved = hasMicro
            ? coerceMicroVec3(
                scripted,
                cVec,
                pathMode,
                typeof scripted === "string" ? effFm.axisOrder : "xyz",
              )
            : cVec
          pathPts.push(
            pathMode === "lonLatAlt"
              ? lonLatAltToEnu(resolved[0], resolved[1], resolved[2], worldOrigin)
              : resolved,
          )
        }
        if (isRealtimePathAnim && pathPts.length >= 1) {
          applyRealtimePathProps(
            updated.id,
            pathPts,
            pathMode,
            prevProps,
            nextProps,
            tweenState,
            nowMs,
          )
          boundPathVerticesApplied = true
        } else if (pathPts.length >= 2) {
          if (isPathAnim) {
            tweenState?.delete(`realtimeTrail:${updated.id}`)
            applyHistoryPathProps(pathPts, rows, prevProps, nextProps)
          } else {
            nextProps.points = pathPts
          }
          boundPathVerticesApplied = true
        }
      }

      const targetRow = findRelationshipMatchedRow(rows, updated, fm)

      if (targetRow) {
        const { vec: parsedCoord } = resolveCoordFromRow(targetRow, binding, fm)
        const hasMicro = Boolean(binding.microScript && binding.microScript.trim())
        if (!boundPathVerticesApplied && (parsedCoord || (hasMicro && !isPolylineOrPolygon))) {
          const fallbackPos = updated.position ?? ([0, 0, 0] as TwinVector3)
          const rawTarget = parsedCoord ?? fallbackPos
          const scripted = hasMicro
            ? evaluateMicroScript(binding.microScript, targetRow, rawTarget, targetRow, paramsMap)
            : rawTarget
          const resolvedVec = hasMicro
            ? coerceMicroVec3(
                scripted,
                rawTarget,
                binding.mode,
                typeof scripted === "string" ? fm.axisOrder : "xyz",
              )
            : rawTarget
          const targetEnu: TwinVector3 =
            binding.mode === "lonLatAlt"
              ? lonLatAltToEnu(resolvedVec[0], resolvedVec[1], resolvedVec[2], worldOrigin)
              : resolvedVec
          const tweenRes = stepTwinBindingTweens(node.id, targetEnu, tweenMs, tweenState, nowMs)
          if (tweenRes.active) activeTweens = true
          updated = { ...updated, position: tweenRes.position }
        }

        if (updated.kind === "polygon") {
          const valKey = fm.value || fm.dataValue || "value"
          const rawVal = targetRow[valKey] ?? targetRow["数值"] ?? targetRow.value
          const scriptedVal =
            binding.microScript && rawVal !== undefined
              ? evaluateMicroScript(binding.microScript, targetRow, rawVal, targetRow, paramsMap)
              : rawVal
          const numVal = toFiniteNumber(scriptedVal)
          if (numVal !== null) {
            const labelKey = fm.name || "name"
            const regionLabel = String(targetRow[labelKey] ?? targetRow["区域"] ?? updated.name ?? "")
            nextProps.boundDataValue = numVal
            nextProps.boundDataLabel = regionLabel ? `${regionLabel}: ${numVal}` : String(numVal)
            if (prevProps.dataStyleEnabled === true) {
              const maxMode = prevProps.dataMaxMode === "custom" ? "custom" : "infinite"
              const maxVal = toFiniteNumber(prevProps.dataMaxValue) ?? 100
              const ratio =
                maxMode === "custom" && maxVal > 0
                  ? Math.max(0, Math.min(1, numVal / maxVal))
                  : numVal > 0
                    ? Math.min(1, Math.log10(numVal + 1) / 3)
                    : 0
              const baseFill =
                typeof prevProps.color === "string" && prevProps.color.trim()
                  ? prevProps.color
                  : "#1e3a5f"
              const targetFill =
                typeof prevProps.dataFillColor === "string" && prevProps.dataFillColor.trim()
                  ? prevProps.dataFillColor
                  : "#38bdf8"
              nextProps.color =
                maxMode === "custom" ? blendHexColor(baseFill, targetFill, ratio) : targetFill
              if (typeof prevProps.dataLineColor === "string" && prevProps.dataLineColor.trim()) {
                nextProps.outlineColor = prevProps.dataLineColor
                nextProps["outline-color"] = prevProps.dataLineColor
              }
              const lineWidth = toFiniteNumber(prevProps.dataLineWidth)
              if (lineWidth !== null && lineWidth > 0) {
                nextProps.outlineWidth = lineWidth
              }
              if (prevProps.dataExtrudeByValue === true) {
                const baseThick =
                  toFiniteNumber(prevProps.thickness ?? prevProps["polygon-thickness"]) ?? 0.2
                const maxLift = toFiniteNumber(prevProps.dataMaxThickness) ?? Math.max(2, baseThick * 6)
                nextProps.thickness = Number((baseThick + (maxLift - baseThick) * ratio).toFixed(3))
              }
            }
          }
        }

        const resolveMappedFieldOrLiteral = (mapKey: string): unknown => {
          const spec = fm[mapKey]
          if (!spec) return undefined
          if (Object.hasOwn(targetRow, spec)) return targetRow[spec]
          if (spec.includes("{:data}") || spec.includes("{:value}")) {
            return evaluateMicroScript(spec, targetRow, targetRow[mapKey], targetRow, paramsMap)
          }
          return spec
        }

        const visMeshName = resolveMappedFieldOrLiteral("visible-mesh-name")
        const visMeshValue = resolveMappedFieldOrLiteral("visible-mesh-value")
        if (visMeshName !== undefined) nextProps["visible-mesh-name"] = String(visMeshName)
        if (visMeshValue !== undefined) {
          nextProps["visible-mesh-value"] =
            typeof visMeshValue === "boolean"
              ? visMeshValue
              : String(visMeshValue).toLowerCase() !== "false" && visMeshValue !== 0
        }

        const colMeshName = resolveMappedFieldOrLiteral("color-mesh-name")
        const colMeshValue = resolveMappedFieldOrLiteral("color-mesh-value")
        if (colMeshName !== undefined) nextProps["color-mesh-name"] = String(colMeshName)
        if (colMeshValue !== undefined) nextProps["color-mesh-value"] = String(colMeshValue)

        if (fm.rotation && Object.hasOwn(targetRow, fm.rotation)) {
          const parsedRot = parseCoordTuple(targetRow[fm.rotation], "xyz")
          if (parsedRot.vec) updated = { ...updated, rotationDeg: parsedRot.vec }
        } else if (
          (fm.rotX && Object.hasOwn(targetRow, fm.rotX)) ||
          (fm.rotY && Object.hasOwn(targetRow, fm.rotY)) ||
          (fm.rotZ && Object.hasOwn(targetRow, fm.rotZ))
        ) {
          const curRot = updated.rotationDeg ?? [0, 0, 0]
          updated = {
            ...updated,
            rotationDeg: [
              fm.rotX ? (toFiniteNumber(targetRow[fm.rotX]) ?? curRot[0]) : curRot[0],
              fm.rotY ? (toFiniteNumber(targetRow[fm.rotY]) ?? curRot[1]) : curRot[1],
              fm.rotZ ? (toFiniteNumber(targetRow[fm.rotZ]) ?? curRot[2]) : curRot[2],
            ],
          }
        }

        if (fm.scale && Object.hasOwn(targetRow, fm.scale)) {
          const rawScale = targetRow[fm.scale]
          const scalar = toFiniteNumber(rawScale)
          if (scalar !== null && scalar > 0) {
            updated = { ...updated, scale: [scalar, scalar, scalar] }
          } else {
            const parsedScale = parseCoordTuple(rawScale, "xyz")
            if (parsedScale.vec) updated = { ...updated, scale: parsedScale.vec }
          }
        } else if (
          (fm.scaleX && Object.hasOwn(targetRow, fm.scaleX)) ||
          (fm.scaleY && Object.hasOwn(targetRow, fm.scaleY)) ||
          (fm.scaleZ && Object.hasOwn(targetRow, fm.scaleZ))
        ) {
          const curScale = updated.scale ?? [1, 1, 1]
          updated = {
            ...updated,
            scale: [
              fm.scaleX ? (toFiniteNumber(targetRow[fm.scaleX]) ?? curScale[0]) : curScale[0],
              fm.scaleY ? (toFiniteNumber(targetRow[fm.scaleY]) ?? curScale[1]) : curScale[1],
              fm.scaleZ ? (toFiniteNumber(targetRow[fm.scaleZ]) ?? curScale[2]) : curScale[2],
            ],
          }
        }

        if (fm.visible && Object.hasOwn(targetRow, fm.visible)) {
          const rawVis = targetRow[fm.visible]
          const nextVis =
            typeof rawVis === "boolean"
              ? rawVis
              : rawVis !== 0 &&
                String(rawVis).trim().toLowerCase() !== "false" &&
                String(rawVis).trim() !== "0"
          updated = { ...updated, visible: nextVis }
        }
        if (fm.opacity && Object.hasOwn(targetRow, fm.opacity)) {
          const op = normalizeBoundOpacity(targetRow[fm.opacity])
          if (op !== null) updated = { ...updated, opacity: op }
        }
        if (fm.materialId && Object.hasOwn(targetRow, fm.materialId)) {
          updated = { ...updated, materialId: String(targetRow[fm.materialId]) }
        }
        if (fm.color && Object.hasOwn(targetRow, fm.color)) {
          nextProps.color = String(targetRow[fm.color])
        }

        for (const [fmKey, colSpec] of Object.entries(fm)) {
          if (!fmKey.startsWith("prop:") || !colSpec) continue
          const propName = fmKey.slice("prop:".length).trim()
          if (propName && Object.hasOwn(targetRow, colSpec)) {
            nextProps[propName] = targetRow[colSpec]
          }
        }
      }

      // Conditional style (`条件样式`)
      if (fm.styleConditionId && ctx.dataConditions?.length) {
        const cond = ctx.dataConditions.find((c) => c.id === fm.styleConditionId)
        const evalRows = targetRow ? [targetRow] : rows
        if (cond && evaluateDataCondition(cond, evalRows, conditionContext).matched) {
          if (fm.styleState) nextProps.activeState = fm.styleState
          if (fm.styleColor) nextProps.color = fm.styleColor
          if (fm.styleMaterialId) updated = { ...updated, materialId: fm.styleMaterialId }
          if (fm.styleVisible === "false") updated = { ...updated, visible: false }
          else if (fm.styleVisible === "true") updated = { ...updated, visible: true }
          if (fm.styleOpacity !== undefined) {
            const op = normalizeBoundOpacity(fm.styleOpacity)
            if (op !== null) updated = { ...updated, opacity: op }
          }
        }
      }

      updated = { ...updated, props: nextProps }
    }

    return updated
  })

  const mapControlledNodes = applyAllMap3dNameControls(
    nextNodes,
    resolvePublicRowsForMap3d,
    paramsMap,
  )
  const modelControlledNodes = applyAllSceneModelNameControls(
    mapControlledNodes,
    resolvePublicRowsForMap3d,
    boundRowsByNode,
  )
  const controlledNodes = applyAllParticleDataLayerControls(
    applyAllPathAnimationDataLayerControls(
      applyAllMarkerDataLayerControls(
        modelControlledNodes,
        resolvePublicRowsForMap3d,
        worldOrigin,
        boundRowsByNode,
        ctx,
        conditionContext,
      ),
      resolvePublicRowsForMap3d,
      worldOrigin,
      boundRowsByNode,
      tweenState,
      nowMs,
      ctx,
      conditionContext,
    ),
    resolvePublicRowsForMap3d,
    worldOrigin,
    boundRowsByNode,
    ctx,
    conditionContext,
  )
  const nextDoc: TwinSceneDocumentFields = { ...twinDoc, nodes: applyReadingAlarms(controlledNodes, measurements, ctx.alarmEvents) }
  const rawDocForDiagnostics: TwinSceneDocumentFields = {
    ...twinDoc,
    nodes: rawNodes.map((n, idx) => {
      const nextN = nextNodes[idx]!
      return {
        ...nextN,
        position: n.position,
        independentOrigin: n.independentOrigin,
        props: {
          ...(isPlainRecord(nextN.props) ? nextN.props : undefined),
          ...(isPlainRecord(n.props)
            ? Object.fromEntries(
                E8_COMMA_PROP_FIELDS.filter((f) => n.props![f] !== undefined).map((f) => [
                  f,
                  n.props![f],
                ]),
              )
            : undefined),
        },
      }
    }),
  }
  const diagnostics = validateTwinPlottingE8(rawDocForDiagnostics, boundRowsByNode)

  return {
    doc: nextDoc,
    diagnostics,
    boundRowsByNode,
    ...(measurements.length ? { measurements } : {}),
    activeTweens,
  }
}

/**
 * Resolve `选中传递` project parameter updates when a 3D node or marker is clicked/selected.
 */
export function resolveTwinSelectionPassParams(
  twinDoc: TwinSceneDocumentFields | null | undefined,
  event: Twin3dEventLike,
  boundRowsByNode: ReadonlyMap<string, Row[]>,
): TwinSelectionPassParam[] {
  if (!twinDoc) return []
  if (
    event.type !== "markerClicked" &&
    event.type !== "markerSelected" &&
    event.type !== "objectClicked" &&
    event.type !== "layerSelected"
  ) {
    return []
  }

  const targetNodeId = event.nodeId?.trim() || event.layerId?.trim() || ""
  const out: TwinSelectionPassParam[] = []
  const markerKey = event.markerKey?.trim() || event.markerId?.trim() || ""

  const targetNodeObj = (twinDoc.nodes ?? []).find((n) => n.id === targetNodeId)

  const findMatchedRow = (nodeId: string, keyField = "key", fm?: Record<string, string>): Row | undefined => {
    const rows = boundRowsByNode.get(nodeId)
    if (!rows || rows.length === 0) return undefined
    if (markerKey) {
      const hit = rows.find(
        (r) =>
          String(r[keyField] ?? r["mark-key"] ?? r.key ?? r.id ?? r.name ?? "") === markerKey,
      )
      if (hit) return hit
    }
    const nodeForMatch =
      nodeId === targetNodeId
        ? targetNodeObj
        : (twinDoc.nodes ?? []).find((n) => n.id === nodeId)
    if (nodeForMatch) {
      return findRelationshipMatchedRow(rows, nodeForMatch, fm ?? {})
    }
    return rows[0]
  }

  for (const b of twinDoc.dataBindings ?? []) {
    if (targetNodeId && b.targetNodeId !== targetNodeId) continue
    const fm = b.fieldMap ?? {}
    const paramName = fm.selectionParam?.trim()
    if (!paramName) continue
    const keyField = fm.key || fm["mark-key"] || "key"
    const field = fm.selectionField?.trim() || fm.name || keyField
    const row = findMatchedRow(b.targetNodeId, keyField, fm)
    const rawVal = row?.[field] ?? (markerKey || b.targetNodeId)
    out.push({ key: paramName, value: rawVal === undefined || rawVal === null ? "" : String(rawVal) })
  }

  const node = targetNodeObj
  const selPass = isPlainRecord(node?.props) && isPlainRecord(node.props.selectionPass)
    ? node.props.selectionPass
    : undefined
  if (selPass?.enabled === true && typeof selPass.paramName === "string" && selPass.paramName.trim()) {
    const paramName = selPass.paramName.trim()
    const field = typeof selPass.field === "string" && selPass.field.trim() ? selPass.field.trim() : "name"
    const row = findMatchedRow(targetNodeId)
    const rawVal = row?.[field] ?? (markerKey || targetNodeId)
    if (!out.some((p) => p.key === paramName)) {
      out.push({ key: paramName, value: rawVal === undefined || rawVal === null ? "" : String(rawVal) })
    }
  }

  return out
}

function parseOwnDataJsonRows(raw: unknown): Row[] {
  if (Array.isArray(raw)) {
    return raw.filter((r): r is Row => isPlainRecord(r))
  }
  if (typeof raw !== "string" || !raw.trim()) return []
  const trimmed = raw.trim()
  try {
    const parsed = JSON.parse(trimmed) as unknown
    if (Array.isArray(parsed)) {
      return parsed.filter((r): r is Row => isPlainRecord(r))
    }
    const tables = parsePayloadToTables(parsed, {
      id: "own-data",
      name: "own-data",
      parseMode: "auto",
    })
    return tables[0]?.rows ?? []
  } catch {
    return parseCsvTextLocal(trimmed).rows
  }
}

function applyAllMarkerDataLayerControls(
  nodes: readonly TwinSceneNode[],
  resolvePublicRows: (sourceId?: string, tableId?: string) => Row[],
  worldOrigin: TwinWorldOriginSettings | undefined,
  boundRowsByNode: Map<string, Row[]>,
  ctx: TwinDataBindingEvalContext,
  conditionContext: ReturnType<typeof buildConditionContext>,
): TwinSceneNode[] {
  const mapRoot = nodes.find((n) => isMap3dRootNode(n))
  const mapTopY =
    mapRoot && typeof mapRoot.props?.map3dExtrudeHeight === "number"
      ? (mapRoot.position?.[1] ?? 0) + mapRoot.props.map3dExtrudeHeight
      : (mapRoot?.position?.[1] ?? 0) + 0.35

  return nodes.map((node) => {
    if (node.kind !== "marker" || !isPlainRecord(node.props)) return node
    const p = node.props
    if (p.kitPieceType === "marker-v2" || p.kitPieceType === "data-marker-v2") return node
    const hasOwnJson = typeof p.ownDataJson === "string" && p.ownDataJson.trim().length > 0
    const locField = typeof p["mark-location-data"] === "string" ? p["mark-location-data"].trim() : ""
    const scope = typeof p.dataSourceScope === "string" ? p.dataSourceScope : "own"
    if (!hasOwnJson && !locField) return node
    if (boundRowsByNode.has(node.id)) return node

    const rawRows =
      scope === "public"
        ? resolvePublicRows(
            typeof p.publicDataSourceId === "string" ? p.publicDataSourceId : undefined,
            typeof p.publicDataTableId === "string" ? p.publicDataTableId : typeof p.tableId === "string" ? p.tableId : undefined,
          )
        : parseOwnDataJsonRows(p.ownDataJson)
    if (rawRows.length === 0) return node

    const rows = filterTwinDataLayerRows(rawRows, p, ctx, conditionContext)
    const freeItems = Array.isArray(p.items)
      ? (p.items as Record<string, unknown>[]).filter((it) => !it?.fromDataLayer)
      : []
    if (rows.length === 0) {
      boundRowsByNode.set(node.id, [])
      if (Array.isArray(p.items) && freeItems.length !== p.items.length) {
        return { ...node, props: { ...p, items: freeItems } }
      }
      return node
    }

    const isGeo = (p["mark-location-type"] ?? "space") === "geo"
    const keyField = typeof p["mark-key"] === "string" && p["mark-key"].trim() ? p["mark-key"].trim() : ""
    const nameField =
      typeof p["mark-name"] === "string" && p["mark-name"].trim() ? p["mark-name"].trim() : "name"
    const rotField =
      typeof p["mark-location-rotation"] === "string" ? p["mark-location-rotation"].trim() : ""
    const scaleField =
      typeof p["mark-location-scaling"] === "string" ? p["mark-location-scaling"].trim() : ""

    const dataItems: Record<string, unknown>[] = []
    rows.forEach((row, idx) => {
      const rawCoord =
        (locField ? row[locField] : undefined) ??
        row["位置"] ??
        row.pos ??
        row.coord ??
        row.position ??
        (row.lon !== undefined && row.lat !== undefined
          ? [row.lon, row.lat, row.alt ?? 0]
          : row.x !== undefined && row.z !== undefined
            ? [row.x, row.y ?? 0, row.z]
            : undefined)
      if (rawCoord === undefined) return
      const parsed = parseCoordTuple(rawCoord, isGeo ? "xyz" : "xzy")
      if (!parsed.vec) return
      const vec = parsed.vec
      let position: TwinVector3
      let lonLatAlt: TwinVector3 = [0, 0, 0]
      if (isGeo) {
        lonLatAlt = vec
        const projected = mapRoot ? projectLonLatToMap3dLocalXZ(vec[0], vec[1], mapRoot) : null
        if (projected && mapRoot) {
          position = [
            Number(((mapRoot.position?.[0] ?? 0) + projected[0]).toFixed(4)),
            Number((mapTopY + vec[2] * 0.01).toFixed(4)),
            Number(((mapRoot.position?.[2] ?? 0) + projected[1]).toFixed(4)),
          ]
        } else {
          position = lonLatAltToEnu(vec[0], vec[1], vec[2], worldOrigin)
        }
      } else {
        position = vec
      }
      const rawKey =
        (keyField ? row[keyField] : undefined) ??
        row.id ??
        row.key ??
        row["mark-key"] ??
        `${node.id}-data-${idx + 1}`
      const rawName = row[nameField] ?? row.name ?? row["名称"] ?? String(rawKey)
      const parsedRot = rotField && row[rotField] !== undefined ? parseCoordTuple(row[rotField], "xyz").vec : null
      const parsedScale =
        scaleField && row[scaleField] !== undefined ? parseCoordTuple(row[scaleField], "xyz").vec : null

      dataItems.push({
        key: String(rawKey),
        name: String(rawName),
        position,
        lonLatAlt,
        useGeo: isGeo,
        stateId: typeof row.state === "string" && row.state.trim() ? row.state.trim() : "default",
        fromDataLayer: true,
        ...(parsedRot ? { rotationDeg: parsedRot } : {}),
        ...(parsedScale ? { scale: parsedScale } : {}),
      })
    })

    if (dataItems.length === 0) return node
    boundRowsByNode.set(node.id, rows)
    return {
      ...node,
      props: {
        ...p,
        emptyMarkerCluster: false,
        items: [...freeItems, ...dataItems],
      },
    }
  })
}

function parseValidWaypoints(raw: unknown): TwinVector3[] {
  if (!Array.isArray(raw)) return []
  return raw
    .filter(
      (pt): pt is [number, number, number] =>
        Array.isArray(pt) &&
        pt.length >= 3 &&
        Number.isFinite(Number(pt[0])) &&
        Number.isFinite(Number(pt[1])) &&
        Number.isFinite(Number(pt[2])),
    )
    .map((pt) => [Number(pt[0]), Number(pt[1]), Number(pt[2])])
}

function applyRealtimePathProps(
  nodeId: string,
  pathPts: readonly TwinVector3[],
  coordMode: string,
  prevProps: Record<string, unknown>,
  nextProps: Record<string, unknown>,
  tweenState: TwinBindingTweenState | undefined,
  nowMs: number,
): void {
  nextProps.movementTracksType = "realtime"
  nextProps.closed = false
  nextProps.closedLoop = false
  nextProps["closed-loop"] = false
  nextProps["path-close-data"] = false

  const rtKey = `realtimeTrail:${nodeId}`
  let resolvedRealtimePts: TwinVector3[]
  if (pathPts.length >= 2) {
    resolvedRealtimePts = pathPts.slice(-256)
  } else {
    const latest = pathPts[0]!
    const cachedEntry = tweenState?.get(rtKey)
    const priorPts =
      cachedEntry?.realtimeWaypoints && cachedEntry.realtimeCoordMode === coordMode
        ? cachedEntry.realtimeWaypoints
        : parseValidWaypoints(prevProps.waypoints)
    const lastPrior = priorPts[priorPts.length - 1]
    const movedEnough =
      !lastPrior ||
      Math.hypot(latest[0] - lastPrior[0], latest[1] - lastPrior[1], latest[2] - lastPrior[2]) >
        1e-4
    resolvedRealtimePts = movedEnough
      ? [...priorPts, latest].slice(-256)
      : priorPts.length > 0
        ? priorPts
        : [latest]
  }
  if (tweenState && resolvedRealtimePts.length > 0) {
    tweenState.set(rtKey, {
      toPos: resolvedRealtimePts[resolvedRealtimePts.length - 1]!,
      startMs: nowMs,
      durationMs: 0,
      realtimeWaypoints: resolvedRealtimePts,
      realtimeCoordMode: coordMode,
    })
  }
  nextProps.waypoints = resolvedRealtimePts
  nextProps.points = resolvedRealtimePts
}

function applyHistoryPathProps(
  pathPts: TwinVector3[],
  rows: readonly Row[],
  prevProps: Record<string, unknown>,
  nextProps: Record<string, unknown>,
): void {
  nextProps.waypoints = pathPts
  nextProps.points = pathPts
  if (prevProps.pathDataKind === "historyTrail") {
    nextProps.movementTracksType = "trail"
    if (prevProps.showTrail === undefined && prevProps.travel === undefined) {
      nextProps.showTrail = true
    }
  } else if (prevProps.pathDataKind === "historyPos" || !prevProps.pathDataKind) {
    nextProps.movementTracksType = "history"
  }
  const closedField =
    typeof prevProps.dataClosedField === "string" ? prevProps.dataClosedField.trim() : ""
  if (closedField && rows[0] && closedField in rows[0]) {
    const rawClosed = rows[0][closedField]
    const isClosed =
      rawClosed === true ||
      rawClosed === 1 ||
      rawClosed === "1" ||
      rawClosed === "true" ||
      rawClosed === "是"
    nextProps.closed = isClosed
    nextProps.closedLoop = isClosed
    nextProps["closed-loop"] = isClosed
  }
}

function applyAllPathAnimationDataLayerControls(
  nodes: readonly TwinSceneNode[],
  resolvePublicRows: (sourceId?: string, tableId?: string) => Row[],
  worldOrigin: TwinWorldOriginSettings | undefined,
  boundRowsByNode: Map<string, Row[]>,
  tweenState: TwinBindingTweenState | undefined,
  nowMs: number,
  ctx: TwinDataBindingEvalContext,
  conditionContext: ReturnType<typeof buildConditionContext>,
): TwinSceneNode[] {
  return nodes.map((node) => {
    if (node.kind !== "pathAnimation" || !isPlainRecord(node.props)) return node
    if (boundRowsByNode.has(node.id)) return node
    const p = node.props
    const hasOwnJson = typeof p.ownDataJson === "string" && p.ownDataJson.trim().length > 0
    const posField = typeof p.dataPosField === "string" ? p.dataPosField.trim() : ""
    const hasPublicSource =
      typeof p.publicDataSourceId === "string" && p.publicDataSourceId.trim().length > 0
    if (!hasOwnJson && !posField && !hasPublicSource) return node

    const useOwn = p.dataSourceScope === "own" || (p.dataSourceScope !== "public" && hasOwnJson)
    const rawRows = useOwn
      ? parseOwnDataJsonRows(p.ownDataJson)
      : resolvePublicRows(
          typeof p.publicDataSourceId === "string" ? p.publicDataSourceId : undefined,
          typeof p.publicDataTableId === "string" ? p.publicDataTableId : typeof p.tableId === "string" ? p.tableId : undefined,
        )
    if (rawRows.length === 0) return node

    const rows = filterTwinDataLayerRows(rawRows, p, ctx, conditionContext)
    const isRealtime = p.pathDataKind === "realtimePos"
    if (rows.length === 0) {
      boundRowsByNode.set(node.id, [])
      if (!isRealtime && Array.isArray(p.points) && p.points.length > 0) {
        return { ...node, props: { ...p, points: [] } }
      }
      return node
    }
    const pathMode: "lonLatAlt" | "space" = p.dataCoordType === "space" ? "space" : "lonLatAlt"
    const fieldMap: Record<string, string> = posField ? { coord: posField } : {}
    const syntheticBinding: TwinDataBinding = {
      id: `__path_inline_${node.id}`,
      targetNodeId: node.id,
      mode: pathMode,
      sourceId: "",
      fieldMap,
    }
    const pathPts: TwinVector3[] = []
    for (const r of rows) {
      const { vec } = resolveCoordFromRow(r, syntheticBinding, fieldMap)
      if (!vec) continue
      pathPts.push(
        pathMode === "lonLatAlt" ? lonLatAltToEnu(vec[0], vec[1], vec[2], worldOrigin) : vec,
      )
    }

    const nextProps: Record<string, unknown> = { ...p }
    if (isRealtime && pathPts.length >= 1) {
      applyRealtimePathProps(node.id, pathPts, pathMode, p, nextProps, tweenState, nowMs)
      boundRowsByNode.set(node.id, rows)
      return { ...node, props: nextProps }
    }
    if (!isRealtime && pathPts.length >= 2) {
      tweenState?.delete(`realtimeTrail:${node.id}`)
      applyHistoryPathProps(pathPts, rows, p, nextProps)
      boundRowsByNode.set(node.id, rows)
      return { ...node, props: nextProps }
    }
    return node
  })
}

function isParticleManagerCandidate(n: TwinSceneNode): boolean {
  return (
    n.kind === "particleSystem" &&
    n.props?.particleRole !== "particle" &&
    n.props?.particleRole !== "particle-data"
  )
}

function particleManagerHasDataConfig(n: TwinSceneNode): boolean {
  if (!isParticleManagerCandidate(n) || !isPlainRecord(n.props)) return false
  const p = n.props
  return Boolean(
    (typeof p.ownDataJson === "string" && p.ownDataJson.trim()) ||
      (typeof p.dataPosField === "string" && p.dataPosField.trim()) ||
      (typeof p.publicDataSourceId === "string" && p.publicDataSourceId.trim()),
  )
}

function filterTwinDataLayerRows(
  rawRows: readonly Row[],
  p: Record<string, unknown>,
  ctx: TwinDataBindingEvalContext,
  conditionContext: ReturnType<typeof buildConditionContext>,
): Row[] {
  const rows = [...rawRows]
  const filterEnabled =
    p.dataFilterEnabled !== undefined
      ? Boolean(p.dataFilterEnabled)
      : typeof p.dataFilterMode === "string" && p.dataFilterMode !== "no-condition"
  if (!filterEnabled || typeof p.dataFilterMode !== "string") return rows
  if (p.dataFilterMode === "data-row") {
    const rowNum = Math.max(
      1,
      Math.trunc(Number(p["filter-data-row-num"] ?? p.dataFilterValue ?? 1) || 1),
    )
    const picked = rows[rowNum - 1]
    return picked ? [picked] : []
  }
  if (p.dataFilterMode === "data-rows") {
    const startRow = Math.max(
      1,
      Math.trunc(Number(p["filter-data-start-rows-num"] ?? 1) || 1),
    )
    const rowCount = Math.max(
      1,
      Math.trunc(Number(p["filter-data-rows"] ?? p.dataFilterValue ?? 1) || 1),
    )
    return rows.slice(startRow - 1, startRow - 1 + rowCount)
  }
  if (p.dataFilterMode === "data-condition") {
    const condId =
      typeof p.dataFilterConditionId === "string" && p.dataFilterConditionId.trim()
        ? p.dataFilterConditionId.trim()
        : typeof p["filter-condition-select"] === "string"
          ? p["filter-condition-select"].trim()
          : ""
    if (condId && conditionContext) {
      const cond = conditionContext.conditions.find((c) => c.id === condId)
      if (cond) {
        return filterConditionRows(
          rows.map((r) => ({ ...r })),
          sanitizeOutOfBoundsIndexForVendor(cond),
          conditionContext,
        )
      }
    }
    return rows
  }
  if (p.dataFilterMode === "direct-judgment") {
    const rawTbl = typeof p["filter-table"] === "string" ? p["filter-table"].trim() : ""
    const sep = rawTbl.includes("::") ? "::" : rawTbl.includes(":") ? ":" : ""
    const sepIdx = sep ? rawTbl.indexOf(sep) : -1
    const directSourceId =
      sepIdx > 0
        ? rawTbl.slice(0, sepIdx).trim()
        : rawTbl && rawTbl !== "$current"
          ? rawTbl
          : undefined
    const directTableId = sepIdx > 0 ? rawTbl.slice(sepIdx + sep.length).trim() : undefined
    const field =
      typeof p["filter-table-field"] === "string" ? p["filter-table-field"].trim() : ""
    const op =
      typeof p["filter-table-field-condition"] === "string"
        ? p["filter-table-field-condition"]
        : "="
    const targetStr =
      p["filter-table-field-value"] !== undefined ? String(p["filter-table-field-value"]) : ""
    if (field) {
      return applyUniversalRowFilter(
        rows,
        {
          enabled: true,
          mode: "direct",
          directSourceId,
          directTableId,
          directField: field,
          directOperator: op,
          directValue: targetStr,
        },
        conditionContext,
        undefined,
        {
          primarySourceId:
            typeof p.publicDataSourceId === "string" ? p.publicDataSourceId : undefined,
          primaryTableId:
            typeof p.publicDataTableId === "string"
              ? p.publicDataTableId
              : typeof p.tableId === "string"
                ? p.tableId
                : undefined,
          dataSources: ctx.dataSources,
          resolvedTablesBySourceId: ctx.resolvedTablesBySourceId,
        },
      )
    }
  }
  return rows
}

function filterParticleDataRows(
  rawRows: readonly Row[],
  p: Record<string, unknown>,
  ctx: TwinDataBindingEvalContext,
  conditionContext: ReturnType<typeof buildConditionContext>,
): Row[] {
  return filterTwinDataLayerRows(rawRows, p, ctx, conditionContext)
}

function sanitizeDataParticleKey(rawKey: string): string {
  const cleaned = rawKey.trim().replace(/[^\w.-]+/g, "_")
  return cleaned || "row"
}

export function applyAllParticleDataLayerControls(
  nodes: readonly TwinSceneNode[],
  resolvePublicRows: (sourceId?: string, tableId?: string) => Row[],
  worldOrigin: TwinWorldOriginSettings | undefined,
  boundRowsByNode: Map<string, Row[]>,
  ctx: TwinDataBindingEvalContext,
  conditionContext: ReturnType<typeof buildConditionContext>,
): TwinSceneNode[] {
  const hasAny = nodes.some(
    (n) => particleManagerHasDataConfig(n) || (isParticleManagerCandidate(n) && boundRowsByNode.has(n.id)),
  )
  if (!hasAny) return [...nodes]

  const mapRoot = nodes.find((n) => isMap3dRootNode(n))
  const mapTopY =
    mapRoot && typeof mapRoot.props?.map3dExtrudeHeight === "number"
      ? (mapRoot.position?.[1] ?? 0) + mapRoot.props.map3dExtrudeHeight
      : (mapRoot?.position?.[1] ?? 0) + 0.35

  const existingById = new Map<string, TwinSceneNode>()
  for (const n of nodes) {
    existingById.set(n.id, n)
  }

  const activeManagedIds = new Set<string>()
  const generatedByManager = new Map<string, TwinSceneNode[]>()

  for (const mgr of nodes) {
    if (!isParticleManagerCandidate(mgr) || !isPlainRecord(mgr.props)) continue
    const p = mgr.props
    const bindingRows = boundRowsByNode.get(mgr.id)
    const hasInlineConfig = particleManagerHasDataConfig(mgr)
    if (!hasInlineConfig && !bindingRows) continue

    const hasOwnJson = typeof p.ownDataJson === "string" && p.ownDataJson.trim().length > 0
    const scope =
      p.dataSourceScope === "own"
        ? "own"
        : p.dataSourceScope === "public"
          ? "public"
          : hasOwnJson
            ? "own"
            : "public"
    const rawRows =
      scope === "own"
        ? parseOwnDataJsonRows(p.ownDataJson)
        : resolvePublicRows(
          typeof p.publicDataSourceId === "string" ? p.publicDataSourceId : undefined,
          typeof p.publicDataTableId === "string" ? p.publicDataTableId : typeof p.tableId === "string" ? p.tableId : undefined,
        )
    const effectiveRawRows = rawRows.length > 0 ? rawRows : (bindingRows ?? [])
    const rows = filterParticleDataRows(effectiveRawRows, p, ctx, conditionContext)

    activeManagedIds.add(mgr.id)
    boundRowsByNode.set(mgr.id, rows)

    const isGeo = String(p.dataCoordType ?? "lonLat") !== "space"
    const posField = typeof p.dataPosField === "string" ? p.dataPosField.trim() : ""
    const nameField = typeof p.dataNameField === "string" ? p.dataNameField.trim() : ""
    const keyField = typeof p.dataKeyField === "string" ? p.dataKeyField.trim() : ""
    const mgrBodies = readParticleBodiesFromProps(p)
    const rawChildOverrides = isPlainRecord(p.dataChildOverrides) ? p.dataChildOverrides : {}
    const seenKeys = new Map<string, number>()
    const generated: TwinSceneNode[] = []

    rows.forEach((row, idx) => {
      const rawCoord =
        (posField ? row[posField] : undefined) ??
        row["位置"] ??
        row.pos ??
        row.coord ??
        row.position ??
        (row.lon !== undefined && row.lat !== undefined
          ? [row.lon, row.lat, row.alt ?? 0]
          : row.x !== undefined && row.z !== undefined
            ? [row.x, row.y ?? 0, row.z]
            : undefined)
      if (rawCoord === undefined) return
      const parsed = parseCoordTuple(rawCoord, isGeo ? "xyz" : "xzy")
      if (!parsed.vec) return
      const vec = parsed.vec
      let position: TwinVector3
      if (isGeo) {
        const projected = mapRoot ? projectLonLatToMap3dLocalXZ(vec[0], vec[1], mapRoot) : null
        if (projected && mapRoot) {
          position = [
            Number(((mapRoot.position?.[0] ?? 0) + projected[0]).toFixed(4)),
            Number((mapTopY + vec[2] * 0.01).toFixed(4)),
            Number(((mapRoot.position?.[2] ?? 0) + projected[1]).toFixed(4)),
          ]
        } else {
          position = lonLatAltToEnu(vec[0], vec[1], vec[2], worldOrigin)
        }
      } else {
        position = vec
      }

      const baseRawKey =
        (keyField ? row[keyField] : undefined) ??
        row.key ??
        row.id ??
        `${mgr.id}-pdata-${idx + 1}`
      const baseKeyStr = String(baseRawKey)
      const dupCount = (seenKeys.get(baseKeyStr) ?? 0) + 1
      seenKeys.set(baseKeyStr, dupCount)
      const uniqueKey = dupCount > 1 ? `${baseKeyStr}#${dupCount}` : baseKeyStr
      const childId = `${mgr.id}__data__${sanitizeDataParticleKey(uniqueKey)}`

      const rawName =
        (nameField ? row[nameField] : undefined) ??
        row.name ??
        row["名称"] ??
        `数据粒子${idx + 1}`
      const childName = String(rawName)

      const existingChild = existingById.get(childId)
      const keyOverride = isPlainRecord(rawChildOverrides[uniqueKey])
        ? rawChildOverrides[uniqueKey]
        : isPlainRecord(rawChildOverrides[childId])
          ? rawChildOverrides[childId]
          : undefined
      const followMeshId =
        typeof keyOverride?.followMeshId === "string"
          ? keyOverride.followMeshId
          : typeof existingChild?.props?.followMeshId === "string"
            ? existingChild.props.followMeshId
            : ""
      const existingProps = isPlainRecord(existingChild?.props) ? existingChild.props : undefined
      const mgrResetRev = Number(p.particleResetRevision ?? 0) || 0
      const childResetRev = Number(existingProps?.particleResetRevision ?? 0) || 0
      const childTriggerRev = Number(existingProps?.fxTriggerRevision ?? 0) || 0
      const preserveChildReset =
        existingProps?.fxTriggerAction === "reset-particle" &&
        childTriggerRev > 0 &&
        childResetRev >= mgrResetRev

      const emitting = preserveChildReset
        ? existingProps.emitting !== false
        : typeof keyOverride?.emitting === "boolean"
          ? keyOverride.emitting
          : typeof existingChild?.props?.emitting === "boolean"
            ? existingChild.props.emitting
            : p.emitting !== false
      const visible = preserveChildReset
        ? existingChild?.visible !== false
        : typeof keyOverride?.visible === "boolean"
          ? keyOverride.visible
          : typeof existingChild?.visible === "boolean"
            ? existingChild.visible
            : mgr.visible
      const rotationDeg: TwinVector3 = Array.isArray(keyOverride?.rotationDeg) &&
        keyOverride.rotationDeg.length >= 3
        ? [
            Number(keyOverride.rotationDeg[0]) || 0,
            Number(keyOverride.rotationDeg[1]) || 0,
            Number(keyOverride.rotationDeg[2]) || 0,
          ]
        : existingChild?.rotationDeg
          ? [...existingChild.rotationDeg]
          : [0, 0, 0]

      const childProps = writeParticleBodiesToProps(
        {
          ...p,
          kitPieceType: "particle-data",
          particleRole: "particle-data",
          canRemove: false,
          fromDataLayer: true,
          dataParticleKey: uniqueKey,
          particleManagerId: mgr.id,
          emitting,
          enable: true,
          followMeshId,
          "follow-mesh": followMeshId,
          ...(preserveChildReset
            ? {
                particleResetRevision: childResetRev,
                ...(existingProps.fxResetRevision !== undefined
                  ? { fxResetRevision: existingProps.fxResetRevision }
                  : {}),
                fxTriggerAction: "reset-particle",
                fxTriggerRevision: childTriggerRev,
              }
            : {}),
        },
        mgrBodies,
      )

      generated.push({
        id: childId,
        name: childName,
        parentId: mgr.id,
        kind: "particleSystem",
        visible,
        selectable: true,
        highlightOnPick: false,
        position,
        rotationDeg,
        scale: [1, 1, 1],
        props: childProps,
      })
    })

    generatedByManager.set(mgr.id, generated)
  }

  const out: TwinSceneNode[] = []
  for (const n of nodes) {
    if (
      n.kind === "particleSystem" &&
      n.props?.particleRole === "particle-data" &&
      n.parentId &&
      activeManagedIds.has(n.parentId)
    ) {
      continue
    }
    if (activeManagedIds.has(n.id)) {
      const gen = generatedByManager.get(n.id) ?? []
      const manualChildIds = (n.children ?? []).filter((cid) => {
        const cn = existingById.get(cid)
        return cn && cn.props?.particleRole !== "particle-data"
      })
      const existingDataNotPresent = gen
        .filter((g) => !manualChildIds.includes(g.id))
        .map((g) => g.id)
      out.push({
        ...n,
        children: [...manualChildIds, ...existingDataNotPresent],
      })
      for (const g of gen) {
        out.push(g)
      }
      continue
    }
    out.push(n)
  }
  return out
}

function hasPathDataLayerInNodes(nodes?: readonly TwinSceneNode[]): boolean {
  if (!Array.isArray(nodes)) return false
  return nodes.some(
    (n) =>
      n.kind === "pathAnimation" &&
      Boolean(
        (typeof n.props?.ownDataJson === "string" && n.props.ownDataJson.trim()) ||
          (typeof n.props?.dataPosField === "string" && n.props.dataPosField.trim()) ||
          (typeof n.props?.publicDataSourceId === "string" && n.props.publicDataSourceId.trim()),
      ),
  )
}

function hasParticleDataLayerInNodes(nodes?: readonly TwinSceneNode[]): boolean {
  if (!Array.isArray(nodes)) return false
  return nodes.some((n) => particleManagerHasDataConfig(n))
}

function hasMarkerDataLayerInNodes(nodes?: readonly TwinSceneNode[]): boolean {
  if (!Array.isArray(nodes)) return false
  return nodes.some(
    (n) =>
      n.kind === "marker" &&
      Boolean(
        (typeof n.props?.ownDataJson === "string" && n.props.ownDataJson.trim()) ||
          (typeof n.props?.["mark-location-data"] === "string" &&
            n.props["mark-location-data"].trim()),
      ),
  )
}

function hasMap3dNameControlsInNodes(nodes?: readonly TwinSceneNode[]): boolean {
  if (!Array.isArray(nodes)) return false
  return nodes.some(
    (n) =>
      (isMap3dRootNode(n) || isSceneModelRootNode(n)) &&
      Boolean(
        (typeof n.props?.controlVisibleNameField === "string" &&
          n.props.controlVisibleNameField.trim()) ||
          (typeof n.props?.controlColorNameField === "string" &&
            n.props.controlColorNameField.trim()),
      ),
  )
}

export function boardHasTwinBindings(
  scene?:
    | (TwinSceneDocumentFields & {
        cuboids?: readonly unknown[]
      })
    | null,
): boolean {
  if (!scene) return false
  if (Array.isArray(scene.dataBindings) && scene.dataBindings.length > 0) return true
  if (
    hasMap3dNameControlsInNodes(scene.nodes) ||
    hasMarkerDataLayerInNodes(scene.nodes) ||
    hasPathDataLayerInNodes(scene.nodes) ||
    hasParticleDataLayerInNodes(scene.nodes)
  ) {
    return true
  }
  return Boolean(
    scene.cuboids?.some((raw) => {
      if (!isPlainRecord(raw) || raw.hidden === true) return false
      const sub = isPlainRecord(raw.twinScene) ? raw.twinScene : undefined
      const subNodes = sub?.nodes as readonly TwinSceneNode[] | undefined
      return (
        (Array.isArray(sub?.dataBindings) && sub.dataBindings.length > 0) ||
        hasMap3dNameControlsInNodes(subNodes) ||
        hasMarkerDataLayerInNodes(subNodes) ||
        hasPathDataLayerInNodes(subNodes) ||
        hasParticleDataLayerInNodes(subNodes)
      )
    }),
  )
}

/**
 * Convenience helper to apply `applyTwinDataBindings` across a scene (`view === "scene"` and
 * embedded `layer.twinScene` cuboids) and collect combined diagnostics & bound rows.
 */
export function resolveSceneWithTwinDataBindings<
  TScene extends TwinSceneDocumentFields & {
    cuboids?: readonly unknown[]
  },
>(
  scene: TScene,
  ctx: TwinDataBindingEvalContext,
  tweenState?: TwinBindingTweenState,
): {
  scene: TScene
  alarmEvents: readonly AlarmEvent[]
  diagnostics: TwinE8Diagnostic[]
  boundRowsByNode: Map<string, Row[]>
  activeTweens: boolean
} {
  const diagnostics: TwinE8Diagnostic[] = []
  const boundRowsByNode = new Map<string, Row[]>()
  let activeTweens = false

  const measurements: MeasurementSet[] = []
  let nextScene: TScene = scene
  let alarmEvents = ctx.alarmEvents ?? []
  if ((scene.dataBindings?.length ?? 0) > 0 || (scene.nodes?.length ?? 0) > 0) {
    const res = applyTwinDataBindings(scene, ctx, tweenState)
    if (res.measurements) measurements.push(...res.measurements)
    diagnostics.push(...res.diagnostics)
    for (const [k, v] of res.boundRowsByNode) boundRowsByNode.set(k, v)
    if (res.activeTweens) activeTweens = true
    nextScene = { ...scene, ...res.doc }
  }

  if (Array.isArray(nextScene.cuboids) && nextScene.cuboids.length > 0) {
    let layersChanged = false
    const nextCuboids = nextScene.cuboids.map((raw) => {
      if (!isPlainRecord(raw) || !isPlainRecord(raw.twinScene)) return raw
      const subScene = raw.twinScene as unknown as TwinSceneDocumentFields
      const subRes = applyTwinDataBindings(subScene, { ...ctx, slotId: String(raw.id ?? "") }, tweenState)
      if (subRes.measurements) measurements.push(...subRes.measurements)
      diagnostics.push(...subRes.diagnostics)
      for (const [k, v] of subRes.boundRowsByNode) boundRowsByNode.set(k, v)
      if (subRes.activeTweens) activeTweens = true
      layersChanged = true
      return {
        ...raw,
        twinScene: { ...subScene, ...subRes.doc },
      }
    })
    if (layersChanged || measurements.length) {
      alarmEvents = updateAlarms(measurements, ctx.alarmEvents, ctx.nowMs)
      nextScene = { ...nextScene, cuboids: applyMeasurementPanels(nextCuboids as Cuboid[], measurements, alarmEvents) }
    }
  }

  return { scene: nextScene, alarmEvents, diagnostics, boundRowsByNode, activeTweens }
}

const TWIN_BINDING_TWEEN_SESSIONS = new Map<string, TwinBindingTweenState>()

export function resolveSceneWithTwinDataBindingsForSession<
  TScene extends TwinSceneDocumentFields & {
    cuboids?: readonly unknown[]
  },
>(
  scene: TScene,
  ctx: TwinDataBindingEvalContext,
  sessionId: string,
  _tick?: number,
): ReturnType<typeof resolveSceneWithTwinDataBindings<TScene>> {
  let state = TWIN_BINDING_TWEEN_SESSIONS.get(sessionId)
  if (!state) {
    state = new Map()
    TWIN_BINDING_TWEEN_SESSIONS.set(sessionId, state)
  }
  return resolveSceneWithTwinDataBindings(scene, ctx, state)
}

export function disposeTwinBindingTweenSession(sessionId: string): void {
  TWIN_BINDING_TWEEN_SESSIONS.delete(sessionId)
}
