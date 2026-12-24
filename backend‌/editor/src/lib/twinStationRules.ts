import type { MeasurementSet, Reading } from "@/lib/twinMeasurements"
import type { TwinSceneNode } from "@/lib/twinSceneTypes"

export const ruleConditions = {
  alarm: "超出上下限",
  high: "超上限",
  low: "低于下限",
  normal: "数值正常",
  unavailable: "数据不可用",
  missing: "无数据",
  stale: "已过期",
  duplicate: "编号重复",
}
export const ruleEffects = { highlight: "高亮物体", show: "显示物体", hide: "隐藏物体" }
export type StationRule = {
  condition: keyof typeof ruleConditions
  effect: keyof typeof ruleEffects
  targetId: string
  color: string
}

export function readStationRules(fields?: Record<string, string>): StationRule[] {
  if (!fields?.stationRules) return []
  try {
    const list = JSON.parse(fields.stationRules)
    if (!Array.isArray(list)) return []
    return list
      .filter(
        (item) =>
          item &&
          Object.hasOwn(ruleConditions, item.condition) &&
          Object.hasOwn(ruleEffects, item.effect) &&
          typeof item.targetId === "string" &&
          item.targetId &&
          /^#[0-9a-f]{6}$/i.test(item.color),
      )
      .slice(0, 32)
  } catch {
    return []
  }
}
export function setStationRules(fields: Record<string, string>, rules: StationRule[]) {
  if (rules.length) fields.stationRules = JSON.stringify(rules)
  else delete fields.stationRules
}

export function matchesStationRule(rule: StationRule, reading: Reading) {
  if (rule.condition === "alarm") return reading.alarm
  if (rule.condition === "unavailable") return ["stale", "duplicate", "missing"].includes(reading.status)
  return reading.status === rule.condition
}

// Evaluate from the base scene on every refresh. When conditions clear, the original style returns.
export function applyStationRules(nodes: TwinSceneNode[], sets: MeasurementSet[]) {
  const targets = new Map<string, StationRule[]>()
  for (const set of sets) {
    const rules = readStationRules(set.fields)
    if (!rules.length) continue
    const monitored = set.fields.monitorKey
    for (const rule of rules) {
      if (!set.readings.some((r) => (!monitored || r.key === monitored) && matchesStationRule(rule, r)))
        continue
      const list = targets.get(rule.targetId) ?? []
      list.push(rule)
      targets.set(rule.targetId, list)
    }
  }
  if (!targets.size) return nodes
  return nodes.map((node) => {
    const matched = targets.get(node.id)
    if (!matched) return node
    let next = node
    for (const rule of matched) {
      if (rule.effect === "highlight") {
        next = {
          ...next,
          highlightOnPick: true,
          highlightColor: rule.color,
          props: {
            ...next.props,
            highlighted: true,
            highlightColor: rule.color,
            "highlight-color": rule.color,
          },
        }
      } else next = { ...next, visible: rule.effect === "show" }
    }
    return next
  })
}
