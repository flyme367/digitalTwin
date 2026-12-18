import assert from "node:assert/strict"
import test from "node:test"
import { ByteBuffer } from "flatbuffers"

import { ChartSnapshot, ColorConditionOp } from "../charts/protocol/chart"
import { encodeChartSnapshot } from "../charts/wire"
import type { KitConditionContext } from "../vendor/data-wind/data/dataConditions"

const conditionContext: KitConditionContext = {
  conditions: [{
    id: "alarm",
    name: "Alarm",
    groups: [[{
      sourceId: "$current",
      field: "status",
      operator: "=",
      value: "alarm",
      selector: "each",
      index: 1,
    }]],
  }],
  sources: {},
}

const projectRule = {
  mode: "project",
  conditionId: "alarm",
  series: 1,
  op: ">=",
  value: 800,
  color: "#f02030",
}

function snapshot(
  kind: "barGrouped" | "line",
  variant: string | undefined,
  statuses: string[],
  rules: Record<string, unknown>[],
) {
  const bytes = encodeChartSnapshot({
    id: "condition-chart",
    name: "Condition chart",
    color: "#1087e4",
    chart: {
      kind,
      data: {
        rows: statuses.map((status, index) => ({ name: `row${index}`, value: 900, value2: 1000, status })),
        tBarFields: { category: "name", values: ["value", "value2"] },
        chart: { variant, seriesCount: 2, colorConditionsEnabled: true, colorConditions: rules },
      },
    },
    conditionContext,
  })
  return ChartSnapshot.getRootAsChartSnapshot(new ByteBuffer(bytes))
}

test("T grouped bars do not apply a project condition when no rows match", () => {
  const style = snapshot("barGrouped", "tBar", ["normal", "normal"], [
    projectRule,
    { mode: "value", series: 0, op: ">", value: 500, color: "#10a0ff" },
  ]).style()!

  assert.equal(style.colorConditionsLength(), 1)
  const remaining = style.colorConditions(0)!
  assert.equal(remaining.series(), 0)
  assert.equal(remaining.op(), ColorConditionOp.Gt)
  assert.equal(remaining.value(), 500)
  assert.equal(remaining.color(), 0x10a0ffff)
})

test("T grouped bars preserve the selected series and matching row", () => {
  const style = snapshot("barGrouped", "tBar", ["normal", "alarm"], [projectRule]).style()!
  assert.equal(style.colorConditionsLength(), 1)
  const rule = style.colorConditions(0)!
  assert.equal(rule.series(), 1)
  assert.deepEqual(Array.from(rule.matchedRowsArray()!), [1])
})

test("project conditions apply only to the selected series for grouped bars and lines", () => {
  for (const kind of ["barGrouped", "line"] as const) {
    const style = snapshot(kind, undefined, ["alarm", "normal"], [projectRule]).style()!
    assert.equal(style.colorConditionsLength(), 1, kind)
    const rule = style.colorConditions(0)!
    assert.equal(rule.series(), 1, kind)
    assert.deepEqual(Array.from(rule.matchedRowsArray()!), [0], kind)

    const all = snapshot(kind, undefined, ["alarm", "normal"], [{ ...projectRule, series: -1 }]).style()!
    assert.equal(all.colorConditionsLength(), 2, kind)
    assert.deepEqual([all.colorConditions(0)!.series(), all.colorConditions(1)!.series()], [0, 1], kind)
  }
})
