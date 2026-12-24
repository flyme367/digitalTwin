import assert from "node:assert/strict"
import { describe, it } from "node:test"
import { unzipSync, zipSync } from "fflate"
import { dispatchEditorViewport3dDtevEvent } from "@/components/EditorViewport"
import { isBinaryAssetUrl } from "@/lib/canvasImages"
import { projectReferenceIssues } from "@/lib/projectDependencies"
import type { DataSourceDef } from "@/lib/api"
import type { EditableLayer, EditableScene, InteractionRule } from "@/lib/editorTypes"
import {
  LayerInteractions, applyTwin3dFxActionToBoardScene, cloneLayerInteractions, twinInteractionRuleToLayerRule,
} from "@/lib/layerInteractions"
import { compilePublishedProjectBytes, decodePublishedProject } from "@/lib/publishedProject"
import {
  createProjectPackage, isProjectPackage, openOfflineProject, projectResources, readProjectPackage, restoreProjectPackage,
} from "@/lib/portableProject"
import { nodeClickRules, viewFromClickRules } from "@/lib/sceneViewCapture"
import {
  assetCandidates, collectTwinAsset, dependencyKey, detachReadingOutputs, instantiateTwinAsset, matchAssetReferences, withMarkerFields, type AssetContext,
} from "@/lib/twinAssetBundle"
import { resolveSceneWithTwinDataBindings } from "@/lib/twinDataBinding"
import {
  acknowledgeAlarms, evaluateReading, measuredRows, measurementLayer, needsReadingClock, readingLabel, saveReadingSettings,
  type AlarmEvent,
} from "@/lib/twinMeasurements"
import type { TwinCanvasHost, TwinDocumentInput } from "@/lib/twinRenderer"
import type { TwinDataBinding, TwinSceneNode } from "@/lib/twinSceneTypes"
import {
  applyViewNodes, captureSceneView, commitSceneView, missingViewTargets, sceneViews, sceneViewUsers, VIEW_ACTION,
} from "@/lib/twinSceneViews"
import { boardLayerLabels, createTargetCatalog, findInteractionNode, resolveInteractionTarget } from "@/lib/twinTargets"

function layer(id: string, extra: Partial<EditableLayer> = {}): EditableLayer {
  return { id, name: id, center: [0, 0, 0], size: [1, 1, 1], color: [1, 1, 1], ...extra }
}

function rule(id: string, action: string, target: string, extra: Partial<InteractionRule> = {}): InteractionRule {
  return { id, trigger: "click", enabled: true, delayMs: 0, action, target, ...extra }
}

function slot(id: string): EditableLayer {
  return layer(id, { name: "设备间", twinScene: {
    view: "scene", cuboids: [],
    nodes: [
      { id: "valve", name: "阀门", kind: "gltfModel", props: { sourceLayerId: "old-valve", pressure: 1 } },
      { id: "sensor", name: "流量计", kind: "marker" },
    ],
    cameras: [{ id: "main", name: "相机", kind: "arcRotate", presets: [
      { id: "meter", name: "仪表", position: [1, 2, 3], target: [0, 0, 0] },
    ] }],
  } })
}

function input(...cuboids: EditableLayer[]): TwinDocumentInput {
  return { mode: "preview", activeBoard: { id: "board", name: "看板", scene: { view: "board", cuboids } } }
}

function snapshot(scene: EditableScene) {
  return compilePublishedProjectBytes({
    id: "d067056d-1384-431b-bec1-097978cbefd6", name: "示例", kind: "project", folderId: null,
    tags: [], templateId: null, scene, boards: [{ id: "board", name: "看板", scene }], activeBoardId: "board",
    draftRevision: null, publishedHash: null, createdAt: "", updatedAt: "", publishedSlug: null, mode: "editor",
  })
}

describe("交互对象与三维视图", () => {
  it("预览中点击标牌和模型只向所在三维组件派发共享视图动作", () => {
    const a = slot("a"), b = slot("b")
    for (const owner of [a, b]) {
      owner.twinScene!.interactions = ["sensor", "valve"].map(targetNodeId => ({
        ...rule(targetNodeId, VIEW_ACTION, "__self__", {
          trigger: "objectClick", targetStateId: owner.id + "-" + targetNodeId,
        }),
        targetNodeId,
      }))
    }
    const calls: unknown[] = []
    const ctx = {
      scene: { view: "board" as const, cuboids: [a, b] }, isBoard: true,
      host: { testLayerInteraction: (source: string, action: InteractionRule) => {
        calls.push([source, action.target, action.targetStateId])
      } } as unknown as TwinCanvasHost,
      dispatchWindowEvent: () => {},
    }
    dispatchEditorViewport3dDtevEvent({
      type: "markerClicked", layerId: "a", nodeId: "sensor", markerKey: "pin", markerId: "pin",
    }, ctx)
    dispatchEditorViewport3dDtevEvent({ type: "objectClicked", layerId: "b", nodeId: "valve" }, ctx)
    assert.deepEqual(calls, [["a", "a", "a-sensor"], ["b", "b", "b-valve"]])
  })

  it("distinguishes identical names and only promotes unambiguous legacy aliases", () => {
    const a = slot("a")
    const b = slot("b")
    const one = createTargetCatalog([a, layer("text")])
    assert.equal(one.resolve("old-valve")?.value, "a::valve")
    assert.equal(one.resolve("a::old-valve")?.value, "a::valve")
    assert.equal(resolveInteractionTarget(one, rule("1", "highlight-node", "text")), undefined)
    assert.equal(resolveInteractionTarget(one, rule("2", "control-popup", "text")), "text")
    assert.equal(resolveInteractionTarget(one, rule("3", "control-popup", "valve")), undefined)
    const both = createTargetCatalog([a, b])
    assert.notEqual(both.display("a::valve"), both.display("b::valve"))
    assert.equal(both.resolve("old-valve"), null)
    assert.equal(findInteractionNode([a, b], "valve"), null)
    assert.equal(findInteractionNode([a, b], "b::old-valve")?.target, "b::valve")
    assert.equal(resolveInteractionTarget(both, rule("4", "hide-layer", "valve")), undefined)
    assert.equal(createTargetCatalog([a, layer("valve")]).resolve("valve")?.node, undefined)
    const labels = boardLayerLabels([
      layer("left", { name: "12  kPa", center: [-3, 0, 3] }),
      layer("right", { name: "12 kPa", center: [3, 0, 3] }),
    ])
    assert.match(labels.get("left")!, /左下/)
    assert.match(labels.get("right")!, /右下/)
    assert.equal(cloneLayerInteractions([rule("a", "hide-layer", "a::valve")], new Map([["a", "b"]]))?.[0]?.target, "b::valve")
  })

  it("does not broadcast legacy visibility and opacity changes into two matching slots", () => {
    const a = slot("a")
    const b = slot("b")
    const doc = input(a, b, layer("btn"))
    const runtime = new LayerInteractions()
    assert.equal(runtime.run(doc, "btn", "click", rule("1", "hide-layer", "valve")).changed, false)
    assert.equal(runtime.run(doc, "btn", "click", rule("2", "hide-layer", "b::valve")).changed, true)
    const layers = runtime.apply(doc).activeBoard.scene.cuboids!
    assert.notEqual(layers[0].twinScene!.nodes![0].visible, false)
    assert.equal(layers[1].twinScene!.nodes![0].visible, false)
    const opaque = (target: string) => applyTwin3dFxActionToBoardScene(
      { cuboids: [a, b] }, "set-node-opacity", { target, actionPayload: "12" })
    assert.equal(opaque("old-valve").changed, false)
    const res = opaque("b::valve")
    assert.equal(res.scene.cuboids[0], a)
    assert.equal(res.scene.cuboids[1].twinScene!.nodes![0].opacity, 0.12)
    assert.equal(b.twinScene!.nodes![0].opacity, undefined)
  })

  it("shares one view between a scoped model click and a board button without altering other nodes", () => {
    const source = slot("one")
    const click = { ...rule("show", "show-layer", "__self__"), trigger: "objectClicked" }
    const unrelated = { ...click, id: "another", targetNodeId: "sensor" }
    const hover = { ...click, id: "hover", trigger: "objectHover" }
    source.twinScene!.interactions = [
      { ...click, targetNodeId: "valve" }, unrelated, { ...hover, targetNodeId: "valve" },
    ]
    const original: EditableScene = { cuboids: [source, slot("two"), layer("btn")] }
    const scoped = nodeClickRules(source, "valve", [click, hover])
    assert.deepEqual(scoped.map(r => [r.trigger, r.target]), [["click", "one::valve"]])
    const { ruleIds, view } = viewFromClickRules(original.cuboids, source, scoped, "定位阀门", "v1")
    const edit = { slotId: "one", view, sourceId: "valve", fromNode: true, replaceRuleIds: ruleIds }
    const first = commitSceneView(original, edit, "bind-node")
    const second = commitSceneView(first, { ...edit, sourceId: "btn", fromNode: false, replaceRuleIds: [] }, "bind-btn")
    assert.deepEqual(sceneViewUsers(second.cuboids, second.cuboids[0], "v1"), ["btn", "阀门"])
    assert.equal(commitSceneView(second, { ...edit, remove: true }, "id"), second)
    assert.equal(second.cuboids[0].twinScene!.interactions![1], unrelated)
    const layers = decodePublishedProject(snapshot(second).slice().buffer).boards![0].scene.cuboids!
    const rules = layers[0].twinScene!.interactions!
    assert.deepEqual(rules.map(r => r.id), ["bind-node", "another", "hover"])
    const mapped = twinInteractionRuleToLayerRule(rules[0], "one", layers[0].twinScene!.nodes)
    assert.equal(mapped.target, "one")
    assert.equal(mapped.targetStateId, layers[2].interactions![0].targetStateId)
    assert.equal(mapped.targetStateId, "v1")
    assert.equal(sceneViews(layers[1]).length, 0)
    const valve = { ...source.twinScene!.nodes![0], highlightOnPick: true }
    const clear = { ...view, nodes: [{ id: "valve", highlighted: false }] }
    assert.equal(applyViewNodes([valve], clear)[0].highlightOnPick, true)
  })

  it("keeps ghost models visible and lets clicks reach pipes, then restores selection on return", () => {
    const owner = slot("station")
    const nodes = owner.twinScene!.nodes!
    nodes[1].selectable = false
    const home = captureSceneView(owner, "地面", "home")
    const under = { ...home, id: "under", name: "地下", nodes: [
      { id: "valve", selectable: false, visible: true, opacity: 12 },
      { id: "sensor", selectable: true },
    ] }
    owner.widgetConfig = { sceneViews: [home, under] }
    const buttons = [home, under].map(view => layer(view.id, {
      interactions: [rule(view.id, VIEW_ACTION, owner.id, { targetStateId: view.id })],
    }))
    const [saved, back, enter] = decodePublishedProject(snapshot({
      view: "board", cuboids: [owner, ...buttons],
    }).slice().buffer).boards![0].scene.cuboids!
    const [above, below] = sceneViews(saved)
    const faded = applyViewNodes(nodes, below)
    assert.deepEqual(faded.map(n => n.selectable), [false, true])
    assert.equal(faded[0].visible, true)
    assert.equal(faded[0].opacity, 0.12)
    const old = { ...below, nodes: [{ id: "valve", opacity: 25 }] }
    assert.equal(applyViewNodes(faded, old)[0].selectable, false)
    assert.deepEqual(applyViewNodes(faded, above).map(n => n.selectable), [true, false])
    const runtime = new LayerInteractions()
    const doc = input(owner, ...buttons)
    for (const [button, expected] of [[enter, [false, true]], [back, [true, false]]] as const) {
      runtime.run(doc, button.id!, "click", button.interactions![0])
      const current = runtime.apply(doc).activeBoard.scene.cuboids![0].twinScene!.nodes!
      assert.deepEqual(current.map(n => n.selectable), expected)
    }
    assert.deepEqual(nodes.map(n => n.selectable), [undefined, false])
  })

  it("only collapses eligible actions, preserves unrelated data, and survives a project round trip", () => {
    const sceneA = slot("a")
    const keep = [
      rule("conditional", "show-layer", "panel", { dataConditionId: "active" }),
      rule("sequential", "show-layer", "panel", { order: "sequential" }),
      rule("delayed", "show-layer", "panel", { delayMs: 30 }),
      rule("other", "hide-layer", "b::sensor"),
      rule("missing", "show-layer", "no-such-node"),
      rule("element", "show-layer", "panel", { chartClickObject: "element" }),
      rule("off", "show-layer", "panel", { enabled: false }),
    ]
    const actions = [
      rule("hide", "hide-layer", "a::sensor"), rule("panel", "hide-layer", "panel"),
      rule("fade", "set-node-opacity", "a::valve", { actionPayload: "15" }),
      rule("camera", "camera-preset-flyto", "main::meter"),
      ...keep,
    ]
    const original: EditableScene = {
      view: "board", cuboids: [sceneA, slot("b"), layer("btn", { interactions: actions }), layer("panel")],
    }
    const { view, ruleIds } = viewFromClickRules(original.cuboids, sceneA, actions, "检查", "v1")
    assert.deepEqual(ruleIds, ["hide", "panel", "fade", "camera"])
    assert.deepEqual(missingViewTargets(original.cuboids, "a", view), [])
    assert.equal(missingViewTargets([], "a", view).length, 4)
    const updated = commitSceneView(original, {
      sourceId: "btn", slotId: "a", view, replaceRuleIds: ruleIds,
    }, "apply")
    assert.equal(sceneViews(original.cuboids[0]).length, 0)
    assert.deepEqual(updated.cuboids[2].interactions!.slice(1), keep)
    const saved = decodePublishedProject(snapshot(updated).slice().buffer).boards![0].scene.cuboids!
    assert.equal(sceneViews(saved[0])[0].camera?.presetId, "meter")
    assert.equal(saved[2].interactions![0].action, VIEW_ACTION)
    const runtime = new LayerInteractions()
    const doc = input(...updated.cuboids)
    const run = runtime.run(doc, "btn", "click", updated.cuboids[2].interactions![0])
    assert.ok(run.effects.some(e => e.type === "switchCamera" && e.presetId === "meter"))
    const fresh = slot("a")
    fresh.twinScene!.nodes![0].props!.pressure = 5
    const after = runtime.apply(input(fresh, ...updated.cuboids.slice(1))).activeBoard.scene.cuboids!
    assert.equal(after[0].twinScene!.nodes![0].props!.pressure, 5)
    assert.equal(after[0].twinScene!.nodes![0].opacity, 0.15)
    assert.equal(after[0].twinScene!.nodes![1].visible, false)
    assert.equal(after[3].hidden, true)
    const reset = applyViewNodes(after[0].twinScene!.nodes!, captureSceneView(sceneA, "全览", "v2"))
    assert.equal(reset[0].opacity, 1)
    assert.equal(reset[1].visible, true)
  })
})

const fields = {
  readingMode: "source", key: "tag", name: "name", readingField: "v", unit: "kPa", precision: "2",
  upperLimit: "8", lowerLimit: "2", timestampField: "time", staleSeconds: "60", alarmColor: "#ee3212",
  coord: "xyz", axisOrder: "xyz", monitorKey: "B", valueLayerId: "value", tableLayerId: "table",
  alarmPanelId: "panel", alarmTargetId: "valve", alarmMesh: "Pipe", alarmAckId: "ack", alarmLogId: "log",
}
const binding: TwinDataBinding = {
  id: "pressure", targetNodeId: "sensor", sourceId: "feed", mode: "space", fieldMap: fields,
}
const now = 1_800_000_000_000

function feed(rows: unknown[]): DataSourceDef {
  return { id: "feed", name: "读数", type: "json", sampleJson: JSON.stringify(rows), endpoint: "", refreshSec: 0, updatedAt: "" }
}

function monitored(): EditableLayer {
  const s = slot("a")
  s.twinScene!.nodes![1].props = { items: [
    { key: "A", name: "点一", position: [1, 2, 3] }, { key: "B", name: "点二", position: [4, 5, 6] },
  ] }
  s.twinScene!.dataBindings = [structuredClone(binding)]
  return s
}

describe("读数与会话报警", () => {
  it("distinguishes thresholds, blank, invalid, overdue and duplicate readings", () => {
    const read = (v: unknown, time: unknown = now) => evaluateReading({ tag: "A", v, time }, fields, now)
    assert.equal(read("2").status, "normal")
    assert.equal(read("8").status, "normal")
    assert.equal(read("2.515", now / 1000).display, "2.52 kPa")
    assert.equal(read(0).status, "low")
    assert.equal(read(8.01).status, "high")
    assert.equal(read(10, now - 61000).status, "stale")
    assert.equal(read(7, now + 62000).status, "stale")
    assert.equal(read(7, "").status, "missing")
    for (const bad of [null, "", true, NaN, "1 kg", "0x10", "Infinity", []]) {
      assert.equal(read(bad).display, "—")
      assert.equal(read(bad).alarm, false)
    }
    const rows = [{ tag: "A", time: now, v: 12 }, { tag: " A ", time: now, v: 3 }]
    assert.deepEqual(measuredRows(rows, fields, now).map(r => r.status), ["duplicate", "duplicate"])
    assert.equal(needsReadingClock({ cuboids: [monitored()] }), true)
    assert.equal(needsReadingClock({ cuboids: [slot("a")] }), false)
  })

  it("formats additional numeric fields without leaking stale values or using them as alarm triggers", () => {
    const fm = { ...fields,
      readingCaption: "压力", detailField1: "temp", detailCaption1: "温度", detailPrecision1: "1",
      detailUnit1: "℃", detailField2: "delta", detailPrecision2: "3", detailField3: "empty",
      normalColor: "#abdef0",
    }
    const row = { tag: "B", v: 5, temp: 23, delta: 0.0676, empty: " ", time: now }
    const read = evaluateReading(row, fm, now)
    assert.equal(read.color, fm.normalColor)
    assert.equal(read.alarm, false)
    assert.equal(readingLabel(read, false, row, fm), "B\n压力 5.00 kPa\n温度 23.0 ℃\ndelta 0.068\nempty —")
    const stale = evaluateReading(row, fm, now + 61_000)
    assert.equal(readingLabel(stale, false, row, fm), "B\n压力 — · 已过期")
    assert.doesNotMatch(readingLabel(read, true, row, fm), /温度/)
  })

  it("isolates the same sensor and confirmation IDs on separate boards", () => {
    const scene = { cuboids: [monitored(), layer("ack"), layer("log")] }
    const { alarmEvents } = resolveSceneWithTwinDataBindings(
      scene, { dataSources: [feed([{ tag: "B", time: now, v: 10 }])], nowMs: now })
    const current = new Map([["a", alarmEvents], ["b", alarmEvents]])
    const after = acknowledgeAlarms(current, "ack", now + 5, "a")
    assert.equal(after.get("a")![0].acknowledged, now + 5)
    assert.equal(after.get("b"), alarmEvents)
    const other = { ...monitored(), id: "other" }
    const empty = resolveSceneWithTwinDataBindings(
      { cuboids: [other, layer("ack")] }, { dataSources: [feed([])], alarmEvents, nowMs: now + 9 })
    assert.equal(empty.scene.cuboids[1].hidden, true)
    assert.equal(empty.scene.cuboids[0].twinScene!.nodes![0].props!["color-mesh-value"], undefined)
  })

  it("matches by key and preserves configured positions when rows move or a point disconnects", () => {
    const scene = { cuboids: [monitored(), layer("value"), layer("table"), layer("panel")] }
    const resolve = (rows: unknown[]) => resolveSceneWithTwinDataBindings(scene, {
      dataSources: [feed(rows)], nowMs: now,
    }).scene.cuboids
    const high = resolve([{ tag: "B", v: 9, time: now }, { tag: "A", v: 4, time: now }])
    const items = high[0].twinScene!.nodes![1].props!.items as { name: string; position: number[]; stateId: string }[]
    assert.equal(items[0].stateId, "high")
    assert.deepEqual(items[0].position, [4, 5, 6])
    assert.deepEqual(items[1].position, [1, 2, 3])
    assert.equal(high[0].twinScene!.nodes![0].props!["color-mesh-name"], "Pipe")
    assert.equal(high[1].widgetConfig?.content, "9.00 kPa")
    assert.equal(high[3].hidden, false)
    const missing = resolve([{ tag: "A", v: 9, time: now }])
    assert.equal(missing[1].widgetConfig?.content, "无数据")
    assert.equal(missing[3].hidden, true)
    assert.equal(missing[0].twinScene!.nodes![0].props!["color-mesh-value"], undefined)
    assert.equal(missing[2].widgetConfig?.textRows?.[1]?.[2], "无数据")
    assert.equal(resolve([])[2].widgetConfig?.textRows?.length, 2)
    assert.equal(scene.cuboids[1].widgetConfig, undefined)
  })

  it("deduplicates alarms and keeps the alarm active after a local acknowledgement", () => {
    const scene = { cuboids: [monitored(), layer("ack"), layer("log"), layer("table")] }
    const run = (v: unknown, t: number, alarmEvents?: readonly AlarmEvent[]) =>
      resolveSceneWithTwinDataBindings(scene, { dataSources: [feed([{ tag: "B", v, time: now }])], nowMs: now + t, alarmEvents })
    const first = run(9, 0)
    assert.equal(first.scene.cuboids[1].hidden, false)
    assert.equal(first.alarmEvents.length, 1)
    const repeated = run(10, 1, first.alarmEvents)
    assert.equal(repeated.alarmEvents, first.alarmEvents)
    const book = new Map([["main", first.alarmEvents]])
    assert.equal(acknowledgeAlarms(book, "ack", now, "other"), book)
    const next = acknowledgeAlarms(book, "ack", now + 2)
    assert.equal(acknowledgeAlarms(next, "ack", now + 3), next)
    const confirmed = run(9, 4, next.get("main"))
    assert.equal(confirmed.scene.cuboids[1].hidden, true)
    assert.match(String(confirmed.scene.cuboids[3].widgetConfig?.textRows?.[0]?.[2]), /超上限.*已确认/)
    assert.equal(confirmed.scene.cuboids[0].twinScene!.nodes![0].props!["color-mesh-value"], fields.alarmColor)
    const lost = run(null, 5, confirmed.alarmEvents)
    assert.equal(lost.alarmEvents[0].end, undefined)
    assert.equal(lost.scene.cuboids[0].twinScene!.nodes![0].props!["color-mesh-value"], fields.alarmColor)
    assert.match(String(lost.scene.cuboids[3].widgetConfig?.textRows?.[0]?.[2]), /无数据.*报警待恢复/)
    assert.equal(lost.scene.cuboids[1].hidden, true)
    assert.equal(run(null, 5, first.alarmEvents).scene.cuboids[1].hidden, false)
    const recovered = run(4, 6, confirmed.alarmEvents)
    assert.equal(recovered.alarmEvents[0].acknowledged, now + 2)
    assert.equal(recovered.alarmEvents[0].end, now + 6)
    assert.equal(recovered.scene.cuboids[0].twinScene!.nodes![0].props!["color-mesh-value"], undefined)
    const again = run(1, 7, recovered.alarmEvents)
    assert.equal(again.scene.cuboids[1].hidden, false)
    assert.equal(again.alarmEvents.length, 2)
    assert.equal(again.scene.cuboids[2].widgetConfig?.textRows?.length, 2)
  })

  it("does not write simulation rows into the source and removes them when disabled", () => {
    const scene = monitored().twinScene!
    const simulated = saveReadingSettings(scene, {
      binding: { ...binding, fieldMap: { ...fields, readingMode: "sample" } },
      samples: [{ key: "B", name: "点二", position: "5,6,7", reading: "10", timestamp: String(now) }],
    })
    const source = feed([{ tag: "B", v: 4, time: now }])
    const output = resolveSceneWithTwinDataBindings({
      cuboids: [layer("a", { twinScene: simulated }), measurementLayer("tableLayerId", "table", "仪表")],
    }, { dataSources: [source], nowMs: now }).scene.cuboids
    assert.match(String(output[1].widgetConfig?.textRows?.[0]?.[2]), /模拟.*超上限/)
    assert.equal(JSON.parse(source.sampleJson)[0].v, 4)
    assert.equal(saveReadingSettings(simulated, { binding }).nodes![1].props!.measurementSamples, undefined)
    assert.equal(scene.nodes![1].props!.measurementSamples, undefined)
  })
})

describe("跨场景三维资产", () => {
  it("requires an explicit replacement when a view is missing and resolves it on the destination slot", () => {
    const a = slot("a")
    const b = slot("b")
    const ctx = (owner: EditableLayer): AssetContext => ({
      slotId: owner.id, scene: owner.twinScene!, sources: [], conditions: [], hostLayers: [owner],
    })
    a.widgetConfig = { sceneViews: [captureSceneView(a, "检查", "original")] }
    a.twinScene!.interactions = [{
      ...rule("focus", VIEW_ACTION, "__self__", { targetStateId: "original" }), targetNodeId: "sensor",
    }]
    const bundle = collectTwinAsset("sensor", ctx(a))
    assert.deepEqual(bundle.references, [{ kind: "sceneView", id: "original", name: "检查" }])
    assert.equal(matchAssetReferences(bundle, assetCandidates(ctx(b))).size, 0)
    b.widgetConfig = { sceneViews: [captureSceneView(b, "检查", "local")] }
    const links = matchAssetReferences(bundle, assetCandidates(ctx(b)))
    const copy = instantiateTwinAsset(bundle, { name: "新设备", nextId: () => "copy", includeLogic: true, links })
    const action = copy.append(b.twinScene!).interactions![0]
    assert.equal(action.targetStateId, "local")
    assert.equal(action.targetNodeId, copy.root.id)
    assert.equal(twinInteractionRuleToLayerRule(action, "b").target, "b")
  })

  it("filters a reused sensor by its new key, including when that row disappears", () => {
    const owner = monitored()
    const ctx: AssetContext = { slotId: "a", scene: owner.twinScene!, sources: [feed([])], conditions: [], hostLayers: [] }
    const previous = collectTwinAsset("sensor", ctx)
    const patched = withMarkerFields(previous, new Map([[binding.id, { markerKeyFilter: " A " }]]))
    assert.equal(patched.dataBindings[0].fieldMap!.monitorKey, "A")
    assert.equal(previous.dataBindings[0].fieldMap!.monitorKey, "B")
    owner.twinScene!.dataBindings = patched.dataBindings
    const run = (rows: unknown[]) => resolveSceneWithTwinDataBindings(
      { cuboids: [owner, layer("table")] }, { dataSources: [feed(rows)], nowMs: now },
    )
    const rowA = { tag: "A", v: 9, time: now }
    const rowB = { tag: "B", v: 3, time: now }
    const high = run([rowB, rowA])
    assert.deepEqual(high.alarmEvents.map(e => e.key), ["A"])
    const items = high.scene.cuboids[0].twinScene!.nodes![1].props!.items as { key: string }[]
    assert.deepEqual(items.map(i => i.key), ["A"])
    const missing = run([rowB])
    assert.equal(missing.alarmEvents.length, 0)
    assert.deepEqual(missing.scene.cuboids[1].widgetConfig?.textRows?.[0]?.slice(0, 3), ["A", "—", "无数据"])
  })

  it("可移除外部测点联动，同时保留共享面板的点击动作和点位字段", () => {
    const scene = monitored().twinScene!
    scene.interactions = [{ ...rule("show", "control-popup", "panel"), targetNodeId: "sensor" }]
    const bundle = collectTwinAsset("sensor", {
      slotId: "a", scene, conditions: [], sources: [feed([])], hostLayers: [layer("panel")],
    })
    const edited = withMarkerFields(bundle, new Map([["pressure", { markerKeyFilter: "A" }]]))
    const detached = detachReadingOutputs(edited)
    const fm = detached.dataBindings[0].fieldMap!
    assert.equal(fm.alarmTargetId, undefined)
    assert.equal(fm.alarmMesh, undefined)
    assert.equal(fm.alarmPanelId, undefined)
    assert.equal(fm.tableLayerId, undefined)
    assert.equal(fm.readingField, "v")
    assert.equal(fm.monitorKey, "A")
    assert.equal(fm.upperLimit, "8")
    assert.deepEqual(detached.references.map(ref => ref.id).sort(), ["feed", "panel"])
    assert.equal(detached.interactions[0].target, "panel")
    assert.equal(detachReadingOutputs(detached), detached)
    assert.deepEqual(bundle.dataBindings[0].fieldMap, fields)
  })

  it("复制时过滤不兼容的报警物体、表格、文本与确认按钮", () => {
    const scene = monitored().twinScene!
    const bundle = collectTwinAsset("sensor", { scene, conditions: [], sources: [feed([])], hostLayers: [] })
    const choices = assetCandidates({ scene: { cuboids: [] }, conditions: [], sources: [feed([])], hostLayers: [
      layer("valve"), layer("table", { presetId: "text-single" }), layer("log", { presetId: "text-table" }),
      layer("value", { presetId: "text-table" }), layer("ack", { widgetConfig: { mouseThrough: true } }),
    ] })
    const links = matchAssetReferences(bundle, choices)
    assert.equal(links.has(dependencyKey("object", "valve")), false)
    assert.equal(links.has(dependencyKey("layer", "table")), false)
    assert.equal(links.has(dependencyKey("layer", "value")), false)
    assert.equal(links.has(dependencyKey("layer", "ack")), false)
    assert.equal(links.get(dependencyKey("layer", "log")), "log")
  })

  it("clones descendants, rewrites local and external references and leaves the source untouched", () => {
    const root: TwinSceneNode = { id: "root", kind: "transformGroup", name: "仪表组", children: ["sensor", "valve"] }
    const scene = monitored().twinScene!
    scene.nodes!.unshift(root)
    scene.nodes![2].parentId = root.id
    scene.nodes![1].materialId = "metal"
    scene.materials = [{ id: "metal", name: "金属", kind: "pbr" }]
    scene.interactions = [
      { ...rule("hide", "hide-layer", "a::valve"), targetNodeId: "sensor" },
      { ...rule("show", "show-layer", "panel"), targetNodeId: "valve" },
    ]
    const original = structuredClone(scene)
    const panels = ["panel", "log", "value", "table", "ack"].map(id =>
      layer(id, { presetId: id === "log" || id === "table" ? "text-table" : "text-single" }))
    const ctx: AssetContext = { slotId: "a", scene, conditions: [], sources: [feed([])], hostLayers: panels }
    const bundle = collectTwinAsset("root", ctx)
    assert.equal(bundle.nodes.length, 3)
    assert.equal(bundle.materials.length, 1)
    assert.equal(detachReadingOutputs(bundle).dataBindings[0].fieldMap!.alarmTargetId, "valve")
    assert.ok(!JSON.stringify(bundle).includes("sampleJson"))
    assert.ok(!bundle.references.some(r => r.id === "valve"))
    const destination: AssetContext = {
      slotId: "b", scene: { cuboids: [] }, conditions: [],
      sources: [{ id: "new-source", name: "读数" }], hostLayers: panels.map(p => ({ ...p, id: "new-" + p.id })),
    }
    const links = matchAssetReferences(bundle, assetCandidates(destination))
    assert.equal(links.get(dependencyKey("source", "feed")), "new-source")
    let n = 0
    const opts = { includeLogic: true, links, name: "仪表组二", nextId: () => String(++n) }
    assert.throws(() => instantiateTwinAsset(bundle, { ...opts, links: new Map() }), /缺失/)
    const copied = instantiateTwinAsset(bundle, opts).append(destination.scene)
    const [group, valve, sensor] = copied.nodes!
    assert.equal(sensor.parentId, group.id)
    assert.deepEqual(group.children, [sensor.id, valve.id])
    assert.notEqual(valve.materialId, "metal")
    assert.equal(valve.materialId, copied.materials![0].id)
    assert.equal(copied.dataBindings![0].sourceId, "new-source")
    assert.equal(copied.dataBindings![0].fieldMap!.alarmTargetId, valve.id)
    assert.equal(copied.dataBindings![0].fieldMap!.alarmAckId, "new-ack")
    assert.equal(copied.dataBindings![0].fieldMap!.alarmLogId, "new-log")
    assert.equal(copied.interactions![0].targetNodeId, sensor.id)
    assert.equal(copied.interactions![0].target, valve.id)
    assert.equal(twinInteractionRuleToLayerRule(copied.interactions![0], "b", copied.nodes).target, "b::" + valve.id)
    assert.equal(copied.interactions![1].target, "new-panel")
    assert.deepEqual(original, scene)
    const appearance = instantiateTwinAsset(bundle, { ...opts, links: new Map(), includeLogic: false }).append(destination.scene)
    assert.equal(appearance.interactions, undefined)
    assert.equal(appearance.dataBindings, undefined)
    assert.equal(appearance.nodes!.length, 3)
  })
})

describe("工程素材包", () => {
  const url = "/kits/fixture/valve.glb"
  const target = "/api/project-assets/" + "a".repeat(64) + "/model/gltf-binary"
  function source() {
    const layer = monitored()
    layer.twinScene!.nodes![0].props!.modelUrl = url
    return snapshot({ view: "board", cuboids: [layer] })
  }
  const options = { replacements: new Map([[url, new File(["glTFdata"], "valve.glb")]]) }

  it("deduplicates local references, counts external dependencies and avoids interpreting text as a path", () => {
    const pic = "/kits/icon.png"
    const payload = { name: "示例", scene: { cuboids: [
      layer("a", { name: pic }), layer("b", { name: "./kits/icon.png" }),
      layer("c", { name: "/kits/../file.png" }), layer("d", { name: "https://example.invalid/logo.png" }),
      layer("e", { name: "文字 " + pic }), layer("f", { name: target }),
    ] } }
    const deps = projectResources(payload)
    assert.deepEqual(deps.resources.map(r => r.url).sort(), [target, pic])
    assert.equal(deps.remoteCount, 2)
  })

  it("restores local URLs through the destination asset store and keeps bindings editable", async () => {
    const bytes = await createProjectPackage(source(), "editor", options)
    assert.equal(isProjectPackage(bytes), true)
    const archive = readProjectPackage(bytes)
    assert.equal(archive.name, "示例")
    assert.equal(archive.entries.length, 1)
    const restored = await restoreProjectPackage(archive, async (blob, name) => {
      assert.equal(name, "0001.glb")
      assert.equal(await blob.text(), "glTFdata")
      return { url: target }
    })
    const project = decodePublishedProject(restored.slice().buffer)
    assert.deepEqual(projectResources(project).resources, [{ url: target, ext: "glb" }])
    const scene = project.boards![0].scene.cuboids![0].twinScene!
    assert.equal(scene.nodes![0].props!.modelUrl, target)
    assert.equal(scene.dataBindings![0].fieldMap!.alarmAckId, "ack")
  })

  it("opens local assets with their MIME and releases temporary object URLs on close", async () => {
    const bytes = await createProjectPackage(source(), "published", options)
    const { project, dispose } = await openOfflineProject(new File([bytes.slice()], "assembly.zip"))
    const model = String(project.boards![0].scene.cuboids![0].twinScene!.nodes![0].props!.modelUrl)
    assert.match(model, /^blob:/)
    assert.equal(isBinaryAssetUrl(model), true)
    assert.equal(await (await fetch(model)).text(), "glTFdata")
    dispose()
    dispose()
    assert.equal(isBinaryAssetUrl(model), false)
  })

  it("reports broken panel, view, binding and action references without modifying the project", () => {
    const scene = monitored()
    scene.widgetConfig = { sceneViews: [{
      ...captureSceneView(scene, "联动", "link"), panels: [{ id: "gone", visible: true }],
    }] }
    const button = layer("act", { interactions: [
      rule("view", VIEW_ACTION, "a", { targetStateId: "gone" }),
      rule("node", "hide-layer", "a::removed"),
    ] })
    const payload = { name: "设备间", scene: { cuboids: [scene, button] }, dataSources: [] }
    const before = structuredClone(payload)
    const warnings = projectReferenceIssues(payload).join(" ")
    assert.match(warnings, /缺少场景视图 gone/)
    assert.match(warnings, /缺少目标 a::removed/)
    assert.match(warnings, /联动.*缺少组件 gone/)
    assert.match(warnings, /缺少联动组件 table/)
    assert.match(warnings, /缺少读数数据源 feed/)
    assert.deepEqual(payload, before)
  })

  it("rejects corrupt archives and extra entries before upload, and reports missing replacements", async () => {
    const bytes = await createProjectPackage(source(), "editor", options)
    const files = unzipSync(bytes)
    const damaged = { ...files, "assets/0001.glb": new TextEncoder().encode("glTFoops") }
    assert.throws(() => readProjectPackage(zipSync(damaged, { level: 0 })), /损坏/)
    assert.throws(() => readProjectPackage(zipSync({ ...files, "extra.txt": new Uint8Array() }, { level: 0 })), /目录/)
    assert.throws(() => readProjectPackage(zipSync(files, { level: 6 })), /目录/)
    let missing: string[] = []
    await assert.rejects(createProjectPackage(source(), "editor", {
      replacements: new Map([[url, new File(["bad"], "wrong.png")]]), onMissing: list => { missing = list },
    }), /读取失败/)
    assert.deepEqual(missing, [url])
  })
})
