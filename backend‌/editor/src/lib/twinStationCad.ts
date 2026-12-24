/** 2D model-space DXF geometry, always kept in the drawing's original units.
 * px grows right, py grows downwards. The upper edge of a plan faces -Z. */
export type PlanPoint = [number, number]
export type PlanPath = { layer: string; points: PlanPoint[]; text?: string; height?: number }
export type Drawing = {
  kind: "dxf" | "image"
  name: string
  width: number
  height: number
  metres: number
  unit: string
  paths: PlanPath[]
  skipped: number
}

type Pair = [number, string]
type Entity = { type: string; fields: Pair[]; vertices?: Entity[] }
const stringField = (e: Entity, code: number) => e.fields.find((f) => f[0] === code)?.[1] ?? ""
const num = (e: Entity, code: number, fallback = 0) => Number(stringField(e, code) || fallback)
const at = (e: Entity, code = 10): PlanPoint => [num(e, code), num(e, code + 10)]
const deg = Math.PI / 180
const units: Record<number, [number, string]> = {
  1: [0.0254, "英寸"],
  2: [0.3048, "英尺"],
  4: [0.001, "毫米"],
  5: [0.01, "厘米"],
  6: [1, "米"],
  7: [1000, "千米"],
  14: [0.1, "分米"],
}

function arc(center: PlanPoint, radius: number, start: number, sweep: number): PlanPoint[] {
  const steps = Math.max(2, Math.ceil(Math.abs(sweep) / (5 * deg)))
  if (!Number.isFinite(steps) || steps > 180 || radius <= 0) return []
  return Array.from({ length: steps + 1 }, (_, i) => {
    const angle = start + (sweep * i) / steps
    return [center[0] + Math.cos(angle) * radius, center[1] + Math.sin(angle) * radius]
  })
}

function polyline(vertices: { point: PlanPoint; bulge: number }[], closed: boolean) {
  const path: PlanPoint[] = []
  for (let i = 0; i < vertices.length; i++) {
    if (path.length >= 250000) throw Error("多段线超过 25 万个顶点，请先简化图纸。")
    const { point: a, bulge: b } = vertices[i]
    const end = vertices[(i + 1) % vertices.length].point
    path.push(a)
    if (!b || (!closed && i === vertices.length - 1)) continue
    const factor = (1 - b * b) / (4 * b)
    const center: PlanPoint = [
      (a[0] + end[0]) / 2 - (end[1] - a[1]) * factor,
      (a[1] + end[1]) / 2 + (end[0] - a[0]) * factor,
    ]
    const dx = a[0] - center[0],
      dy = a[1] - center[1]
    path.push(...arc(center, Math.hypot(dx, dy), Math.atan2(dy, dx), 4 * Math.atan(b)).slice(1, -1))
  }
  if (closed && path.length) path.push(path[0])
  return path
}

function verticesOf(e: Entity) {
  if (e.vertices) return e.vertices.map((v) => ({ point: at(v), bulge: num(v, 42) }))
  const points: { point: PlanPoint; bulge: number }[] = []
  for (const [code, value] of e.fields) {
    const last = points.at(-1)
    if (code === 10) points.push({ point: [Number(value), 0], bulge: 0 })
    else if (last && code === 20) last.point[1] = Number(value)
    else if (last && code === 42) last.bulge = Number(value)
  }
  return points
}

export function parsePlanDxf(source: string, name: string): Drawing {
  if (source.startsWith("AutoCAD Binary DXF") || source.startsWith("AC10"))
    throw Error("请先在 CAD 中另存为 ASCII DXF。")
  const lines = source.replace(/^\uFEFF/, "").split(/\r\n|\n|\r/)
  if (lines.length > 1_000_000) throw Error("图纸内容过多，请只导出场站平面图层。")
  const entities: Entity[] = []
  const blocks = new Map<string, { origin: PlanPoint; entities: Entity[] }>()
  let section = "",
    unit = 0,
    current: Entity | undefined,
    list = entities,
    poly: Entity | undefined
  function finish(e: Entity) {
    if (e.type === "SECTION") {
      section = stringField(e, 2)
      return
    }
    if (e.type === "ENDSEC") {
      section = ""
      list = entities
      poly = undefined
      return
    }
    if (section === "BLOCKS" && e.type === "BLOCK") {
      list = []
      blocks.set(stringField(e, 2), { origin: at(e), entities: list })
      return
    }
    if (e.type === "ENDBLK") {
      list = entities
      poly = undefined
      return
    }
    if (section !== "ENTITIES" && section !== "BLOCKS") return
    if (e.type === "VERTEX" && poly) {
      poly.vertices!.push(e)
      return
    }
    if (e.type === "SEQEND") {
      poly = undefined
      return
    }
    if (e.type === "POLYLINE") {
      poly = e
      e.vertices = []
    }
    list.push(e)
  }
  let getUnit = false
  let index = 0
  while (index < lines.length && !lines[index].trim()) index++
  for (let i = index; i + 1 < lines.length; i += 2) {
    const code = Number(lines[i].trim()),
      value = lines[i + 1].trim()
    if (!Number.isInteger(code)) throw Error("无法识别 DXF 组码，请检查图纸格式。")
    if (getUnit && code === 70) unit = Number(value)
    getUnit = code === 9 && value === "$INSUNITS"
    if (code === 0) {
      if (current) finish(current)
      current = { type: value.toUpperCase(), fields: [] }
    } else current?.fields.push([code, value])
  }
  if (current) finish(current)
  const paths: PlanPath[] = []
  let skipped = 0,
    count = 0,
    expanded = 0
  let left = Infinity,
    right = -Infinity,
    bottom = Infinity,
    top = -Infinity
  function add(entity: Entity, transform: (p: PlanPoint) => PlanPoint, parentLayer: string, stack: string[]) {
    if (++expanded > 100000) throw Error("图块数量过多，请先精简图纸。")
    if (num(entity, 67) === 1 || num(entity, 60) === 1) return
    const ownLayer = stringField(entity, 8)
    const layer = ownLayer && ownLayer !== "0" ? ownLayer : parentLayer
    const base = at(entity)
    let points: PlanPoint[] = []
    let text: string | undefined
    let height: number | undefined
    switch (entity.type) {
      case "LINE":
        points = [base, at(entity, 11)]
        break
      case "LWPOLYLINE":
      case "POLYLINE":
        points = polyline(verticesOf(entity), !!(num(entity, 70) & 1))
        break
      case "CIRCLE":
        points = arc(base, num(entity, 40), 0, Math.PI * 2)
        break
      case "ARC": {
        const start = num(entity, 50)
        const sweep = (num(entity, 51) - start + 360) % 360
        points = arc(base, num(entity, 40), start * deg, (sweep || 360) * deg)
        break
      }
      case "TEXT":
      case "MTEXT": {
        text = entity.fields
          .filter((f) => f[0] === 1 || f[0] === 3)
          .map((f) => f[1])
          .join("")
          .replaceAll("\\P", " ")
          .slice(0, 256)
        height = num(entity, 40)
        if (!Number.isFinite(height)) height = undefined
        points = [base]
        break
      }
      case "INSERT": {
        const key = stringField(entity, 2),
          block = blocks.get(key)
        if (!block || stack.includes(key) || stack.length >= 12) {
          skipped++
          return
        }
        const a = num(entity, 50) * deg,
          sx = num(entity, 41, 1),
          sy = num(entity, 42, 1)
        const columns = Math.max(1, num(entity, 70, 1)),
          rows = Math.max(1, num(entity, 71, 1))
        if (!Number.isSafeInteger(columns * rows) || columns * rows > 10000 || !block.entities.length) {
          skipped++
          return
        }
        for (let c = 0; c < columns; c++)
          for (let r = 0; r < rows; r++) {
            const tx = (p: PlanPoint): PlanPoint => {
              const x = (p[0] - block.origin[0]) * sx + c * num(entity, 44),
                y = (p[1] - block.origin[1]) * sy + r * num(entity, 45)
              return transform([
                base[0] + x * Math.cos(a) - y * Math.sin(a),
                base[1] + x * Math.sin(a) + y * Math.cos(a),
              ])
            }
            for (const child of block.entities) add(child, tx, layer, [...stack, key])
          }
        return
      }
      default:
        skipped++
        return
    }
    if (!text && points.length < 2) {
      skipped++
      return
    }
    count += points.length
    if (count > 250000 || paths.length >= 30000)
      throw Error("超过 25 万个顶点或 3 万个图元，请只保留需要的图层。")
    points = points.map(transform)
    for (const [x, y] of points) {
      if (!Number.isFinite(x) || !Number.isFinite(y)) throw Error("图纸含无效坐标。")
      left = Math.min(left, x)
      right = Math.max(right, x)
      bottom = Math.min(bottom, y)
      top = Math.max(top, y)
    }
    paths.push({ layer, points, text, height })
  }
  for (const entity of entities) add(entity, (p) => p, "0", [])
  if (!paths.some((p) => p.points.length > 1) || !Number.isFinite(right - left + top - bottom))
    throw Error("未找到可用的模型空间线段、圆弧或多段线。")
  const edge = Math.max(right - left, top - bottom)
  if (edge <= 0) throw Error("图纸没有有效尺寸。")
  const width = Math.max(right - left, edge * 0.025),
    height = Math.max(top - bottom, edge * 0.025)
  for (const path of paths)
    path.points = path.points.map(([x, y]) => [
      x - left + (width - right + left) / 2,
      top - y + (height - top + bottom) / 2,
    ])
  const [metres, label] = units[unit] ?? [1, "未标明单位，默认米"]
  return { name, kind: "dxf", width, height, metres, unit: label, paths, skipped }
}
