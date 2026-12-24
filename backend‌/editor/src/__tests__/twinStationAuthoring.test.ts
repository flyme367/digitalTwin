import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import { test } from "node:test"
import type { EditableLayer, EditableScene } from "@/lib/editorTypes"
import { compilePublishedProjectBytes, decodePublishedProject } from "@/lib/publishedProject"
import { collectTwinAsset, instantiateTwinAsset } from "@/lib/twinAssetBundle"
import { createStationAssetNode } from "@/lib/twinStationAssets"
import {
  dot3,
  nodeSpace,
  stationPortProps,
  stationPorts,
  sub3,
  unit3,
  withoutEquipment,
} from "@/lib/twinStationGeometry"
import { parseGltfJsonFromBytes } from "@/lib/glbMaterialExtractor"
import {
  applyEquipment,
  assembleEquipmentGlb,
  defaultBank,
  defaultVessel,
  equipmentAssembly,
  equipmentCamera,
  equipmentPosition,
  identifyBank,
  readEquipment,
} from "@/lib/twinStationEquipment"
import {
  closestPipeJunction,
  newPipeRun,
  pipeNetworkPoints,
  pipePortChoices,
  readPipeNetwork,
  roundedPipe,
  setPipePort,
  syncPipePorts,
  STATION_PIPE_STEEL,
  withPipeNetwork,
  type PipeNetwork,
} from "@/lib/twinStationPipes"
import { applyStationEnvironment, packageDevice, repositionPort } from "@/lib/twinStationScene"
import { sceneViewForRule } from "@/lib/twinSceneViews"
import { commitStationTour, readStationTour, tourChoices, tourTiming } from "@/lib/twinStationTour"
import { resolveSceneWithTwinDataBindings } from "@/lib/twinDataBinding"

function ids() {
  let i = 0
  return () => "n-" + ++i
}

function boardScene(twin: EditableScene): EditableScene {
  const layer: EditableLayer = {
    id: "slot",
    name: "场站",
    category: "3d",
    presetId: "3d-whaletwin",
    center: [0, 0, 0],
    size: [16, 1, 9],
    color: [1, 1, 1],
    twinScene: twin,
  }
  return { view: "board", cuboids: [layer] }
}

function encoded(edited: EditableScene) {
  const data = compilePublishedProjectBytes({
    id: "aaaaaaaa-aaaa-4aaa-aaaa-aaaaaaaaaaaa",
    name: "场站测试",
    kind: "project",
    folderId: null,
    tags: [],
    templateId: null,
    scene: edited,
    boards: [{ id: "board", name: "看板", scene: edited }],
    activeBoardId: "board",
    draftRevision: null,
    publishedHash: null,
    createdAt: "",
    updatedAt: "",
    publishedSlug: null,
    mode: "editor",
  })
  return decodePublishedProject(data.slice().buffer).boards![0].scene as EditableScene
}

function kitBytes(file: string) {
  return readFileSync("backend\u200c/kits/" + file)
}

test("a parametric GLB shares the source mesh across runs and adjusts collectors and access platforms", async () => {
  const template = kitBytes("station-authoring/meter-parts.glb")
  const original = Buffer.from(template)
  const bank = { ...defaultBank(), runs: 8, spacing: 2 }
  const assembly = equipmentAssembly(bank)
  const blob = assembleEquipmentGlb(template, assembly)
  const output = new Uint8Array(await blob.arrayBuffer())
  assert.equal(blob.type, "model/gltf-binary")
  assert.equal(new DataView(output.buffer).getUint32(8, true), output.length)
  assert.deepEqual(template, original)
  const doc = parseGltfJsonFromBytes(output)!
  const nodes = doc.nodes as { name: string; mesh: number; translation: number[] }[]
  const runs = nodes.filter((n) => n.name.includes("_Meter_"))
  assert.deepEqual(
    runs.map((n) => n.translation[0]),
    [-7, -5, -3, -1, 1, 3, 5, 7],
  )
  assert.equal(new Set(runs.map((n) => n.mesh)).size, 1)
  assert.equal(nodes.filter((n) => n.name.includes("SteelWalk")).length, 8)
  assert.equal(assembly.ports.length, 4)
  const reduced = equipmentAssembly({ ...bank, runs: 1, bypass: false, walkway: false })
  assert.equal(
    reduced.parts.some((p) => ["deck", "post", "eastBypass", "stairsLeft", "stairsRight"].includes(p.mesh)),
    false,
  )
  assert(reduced.size[0] < assembly.size[0])
  assert.doesNotThrow(() => assembleEquipmentGlb(template, reduced))
  const wide = equipmentAssembly({ ...defaultBank("west"), runs: 24, spacing: 4, bypass: true })
  assert(wide.size[2] > assembly.size[2])
  assert(wide.parts.every((p) => p.translation.every(Number.isFinite)))
  assert(assembleEquipmentGlb(template, wide).size < template.length * 1.1)
  assert.throws(() => assembleEquipmentGlb(template.subarray(0, -4), assembly), /不完整/)
})

test("the preview frames all eight corners even at the smallest and largest allowed dimensions", () => {
  for (const config of [
    { ...defaultBank(), runs: 1, walkway: false, bypass: false },
    { ...defaultBank("west"), runs: 24, spacing: 4 },
    { ...defaultVessel, diameter: 0.8, height: 12 },
    { ...defaultVessel, diameter: 5, height: 1.2 },
  ]) {
    const assembly = equipmentAssembly(config)
    const camera = equipmentCamera(config.type, assembly)
    const view = unit3(sub3(camera.position, camera.target))
    const right = unit3([view[2], 0, -view[0]])
    const up: [number, number, number] = [
      view[1] * right[2],
      Math.hypot(view[0], view[2]),
      -view[1] * right[0],
    ]
    for (let i = 0; i < 8; i++) {
      const corner = assembly.center.map(
        (v, axis) => v + assembly.size[axis] * (i & (1 << axis) ? 0.5 : -0.5),
      ) as [number, number, number]
      const v = sub3(camera.position, corner)
      const height = Math.tan(Math.PI / 8) * dot3(view, v)
      assert(Math.abs(dot3(v, right)) < ((height * 16) / 9) * 0.9)
      assert(Math.abs(dot3(v, up)) < height * 0.9)
    }
  }
})

test("vessels preserve head shape, instrument scale and connector height across barrel sizes", async () => {
  const template = kitBytes("station-authoring/vessel-parts.glb")
  const assembly = equipmentAssembly({ ...defaultVessel, height: 7, diameter: 3, legs: 6 })
  const output = new Uint8Array(await assembleEquipmentGlb(template, assembly).arrayBuffer())
  const doc = parseGltfJsonFromBytes(output)!
  const nodes = doc.nodes as { name: string; scale?: number[] }[]
  assert.equal(nodes.filter((n) => n.name.startsWith("Leg_")).length, 6)
  assert.deepEqual(nodes.find((n) => n.name === "Shell")?.scale, [3, 7, 3])
  assert.deepEqual(nodes.find((n) => n.name === "Top")?.scale, [3, 3, 3])
  assert.equal(nodes.find((n) => n.name === "Gauge")?.scale, undefined)
  assert.equal(assembly.ports[0].point[0], -assembly.ports[1].point[0])
  assert(assembly.ports[1].point[1] > assembly.ports[0].point[1])
  assert.throws(() => assembleEquipmentGlb(template, equipmentAssembly(defaultBank())), /缺少/)
  assert.throws(() => equipmentAssembly({ ...defaultVessel, legs: 2 }), /支腿/)
  assert.throws(() => equipmentAssembly({ ...defaultVessel, height: NaN }), /高度/)
  assert.throws(() => equipmentAssembly({ ...defaultVessel, diameter: 6 }), /直径/)
  assert.throws(() => equipmentAssembly({ ...defaultBank(), runs: 4.2 }), /路数/)
  assert.throws(() => equipmentAssembly({ ...defaultBank(), spacing: 0 }), /中心距/)
})

test("recognizes legacy banks by the original asset or GLB structure, not a user-entered name", () => {
  for (const variant of ["east", "west"] as const) {
    const bytes = kitBytes("gas-station-demo/v2/" + variant + "Bank.glb")
    assert.deepEqual(identifyBank(bytes.subarray(0, 65536)), defaultBank(variant))
  }
  assert.equal(identifyBank(kitBytes("station-authoring/meter-parts.glb")), undefined)
  const node = createStationAssetNode("model", "3d-station-eastBank", [0, 0, 0])!
  assert.deepEqual(readEquipment(node), defaultBank())
  const plain = {
    ...node,
    props: {
      modelUrl: "/other.glb",
      stationEquipment: '{"type":"vessel","height":3,"legs":4,"diameter":"1"}',
    },
  }
  assert.equal(readEquipment(plain), undefined)
})

test("editing a bank keeps links and user ports across wire round trips, copies and model replacement", () => {
  const model = createStationAssetNode("bank", "3d-station-eastBank", [3, 0, -7])!
  model.rotationDeg = [0, 45, 0]
  model.scale = [1.2, 1, 1.2]
  const custom = { name: "仪表接口", point: [1, 1, 2] as [number, number, number] }
  model.props = { ...model.props, ...stationPortProps([custom]), sourceLayerId: "paired" }
  const scene: EditableScene = {
    view: "scene",
    cuboids: [{ ...boardScene({ cuboids: [] }).cuboids[0], id: "paired", twinScene: undefined }],
    nodes: [model],
    dataBindings: [{ id: "pt", targetNodeId: model.id, mode: "space" }],
    interactions: [
      {
        id: "detail",
        targetNodeId: model.id,
        trigger: "click",
        action: "focus",
        enabled: true,
        delayMs: 0,
        target: model.id,
      },
    ],
  }
  const edit = {
    name: "计量 A",
    config: { ...defaultBank(), runs: 8 },
    modelUrl: "/generated.glb",
    target: model,
  }
  const next = applyEquipment(scene, model.id, edit)
  assert.equal(next.cuboids[0].nodeExt?.modelUrl, edit.modelUrl)
  assert.deepEqual(next.nodes![0].position, model.position)
  assert.deepEqual(next.nodes![0].rotationDeg, model.rotationDeg)
  assert.deepEqual(next.nodes![0].scale, model.scale)
  assert.deepEqual(next.interactions, scene.interactions)
  assert.deepEqual(next.dataBindings, scene.dataBindings)
  assert.deepEqual(stationPorts(model), [custom])
  assert.deepEqual(stationPorts(next.nodes![0]).at(-1), custom)
  const restored = encoded(boardScene(next)).cuboids[0].twinScene!
  const target = restored.nodes!.find((n) => n.id === model.id)!
  assert.deepEqual(readEquipment(target), edit.config)
  const edited = applyEquipment(restored, target.id, { ...edit, target, config: { ...edit.config, runs: 3 } })
  const updated = edited.nodes!.find((n) => n.id === model.id)!
  assert.equal(stationPorts(updated).length, 5)
  assert.deepEqual(stationPorts(updated).at(-1), custom)
  const detached = { ...updated, props: withoutEquipment(updated.props) }
  assert.deepEqual(stationPorts(detached), [custom])
  assert.equal(readEquipment(detached), undefined)
  assert.throws(() => applyEquipment(next, model.id, edit), /已发生变化/)
  assert.throws(() => applyEquipment(next, model.id, { ...edit, target: undefined }), /已发生变化/)
  const bundle = collectTwinAsset(model.id, { scene: edited, hostLayers: [], sources: [], conditions: [] })
  const copied = instantiateTwinAsset(bundle, {
    name: "副本",
    center: [1, 0, 1],
    includeLogic: true,
    links: new Map(),
    nextId: ids(),
  }).append(edited)
  const copy = copied.nodes!.find((n) => n.id !== model.id && readEquipment(n))
  assert(copy)
  assert.deepEqual(readEquipment(copy), { ...edit.config, runs: 3 })
  assert.deepEqual(stationPorts(copy), stationPorts(updated))
})

test("automatic equipment placement clears rotated and grouped machinery while allowing a manual override", () => {
  const base: EditableScene = {
    view: "scene",
    cuboids: [],
    camera: { position: [5, 7, 10], target: [4, 2, -2] },
  }
  assert.deepEqual(equipmentPosition(base, defaultBank()), [4, 0, -2])
  const station = applyEquipment(base, "bank", { name: "A", config: defaultBank(), modelUrl: "/meter.glb" })
  const bank = station.nodes![0]
  bank.parentId = "rack"
  bank.position = [0, 0, 0]
  station.nodes!.push({
    id: "rack",
    kind: "transformGroup",
    name: "设备组",
    position: [4, 0, -2],
    rotationDeg: [0, 90, 0],
    scale: [1, 1, 2],
    children: ["bank"],
  })
  const at = equipmentPosition(station, defaultVessel)
  assert(Math.abs(at[0] - 4) > 19)
  const withVessel = applyEquipment(station, "tank", {
    name: "B",
    config: defaultVessel,
    modelUrl: "/vessel.glb",
    position: [-6, 0, -4],
  })
  assert.deepEqual(withVessel.nodes!.at(-1)?.position, [-6, 0, -4])
  assert.throws(
    () =>
      applyEquipment(station, "invalid", {
        name: "C",
        config: defaultVessel,
        modelUrl: "/tank.glb",
        position: [0, 0, NaN],
      }),
    /坐标/,
  )
})

test("linked pipes follow modified equipment, including a transformed parent, and survive wire round trips", () => {
  const makeId = ids()
  const bank = applyEquipment({ view: "scene", cuboids: [] }, "meter", {
    name: "计量",
    config: defaultBank(),
    modelUrl: "/five.glb",
    position: [0, 0, 0],
  })
  const monitored = packageDevice(bank, {
    id: "meter-set",
    name: "计量监测",
    modelId: "meter",
    markerId: "pt-101",
    bindingId: "sensor",
    existingMarker: false,
    code: "PT-101",
    offset: [0, 3.2, -6.2],
    unit: "MPa",
    reading: "0.42",
    upperLimit: "0.4",
  })
  const twin = applyEquipment(monitored, "tank", {
    name: "储罐",
    config: defaultVessel,
    modelUrl: "/vessel.glb",
    position: [-12, 0, 0],
  })
  const choices = pipePortChoices(twin.nodes!, "network")
  const run = newPipeRun("main", "主管")
  Object.assign(run, setPipePort(run, "startPort", choices[0]))
  Object.assign(
    run,
    setPipePort(
      run,
      "endPort",
      choices.find((c) => c.label === "储罐 · 出料口"),
    ),
  )
  run.orthogonal = "X"
  const network = { name: "连接", runs: [run] }
  const line = pipeNetworkPoints(network).get("main")!
  assert.equal(line.length, 5)
  for (let i = 1; i < line.length; i++) assert.equal(line[i].filter((v, j) => v !== line[i - 1][j]).length, 1)
  const nodes = withPipeNetwork(twin.nodes!, "network", network, makeId)
  const restored = encoded(boardScene({ ...twin, nodes })).cuboids[0].twinScene!
  const meter = restored.nodes!.find((n) => n.id === "meter")!
  const wider = applyEquipment(restored, meter.id, {
    target: meter,
    name: "计量",
    config: { ...defaultBank(), runs: 8 },
    modelUrl: "/eight.glb",
  })
  const tank = wider.nodes!.find((n) => n.id === "tank")!
  tank.parentId = "rack"
  wider.nodes!.push({
    id: "rack",
    kind: "transformGroup",
    name: "设备组",
    position: [-18, 0, 1],
    rotationDeg: [0, 90, 0],
    children: ["tank"],
  })
  const linked = syncPipePorts(restored, wider, makeId)
  const fieldMap = linked.dataBindings?.find((binding) => binding.targetNodeId === "pt-101")?.fieldMap
  assert.equal(fieldMap?.alarmTargetId, meter.id)
  const readings = resolveSceneWithTwinDataBindings(linked, { dataSources: [] })
  const items = readings.scene.nodes?.find((n) => n.id === "pt-101")?.props?.items as { name: string }[]
  assert.match(items[0].name, /模拟.*0.42 MPa.*超上限/)
  const group = linked.nodes!.find((n) => n.id === "network")!
  const updated = readPipeNetwork(group)!.runs[0]
  assert.equal(updated.orthogonal, "X")
  assert.equal(updated.startPort?.nodeId, "meter")
  assert.notDeepEqual(updated.points[0], run.points[0])
  assert.deepEqual(updated.points[1], nodeSpace(linked.nodes!, "tank").toWorld(stationPorts(tank)[1].point))
  assert.deepEqual(group.children, nodes.find((n) => n.id === "network")?.children)
  assert.deepEqual(
    stationPorts(group).map((p) => p.point),
    updated.points,
  )
  assert.equal(syncPipePorts(restored, linked, makeId), linked)
  const missing = syncPipePorts(
    linked,
    { ...linked, nodes: linked.nodes!.filter((n) => n.id !== "meter") },
    makeId,
  )
  const broken = missing.nodes!.find((n) => n.id === "network")!
  assert.match(String(broken.props?.stationPipeIssue), /接口已失效/)
  assert.deepEqual(stationPorts(broken), stationPorts(group))
  const repaired = syncPipePorts(
    missing,
    { ...missing, nodes: [...missing.nodes!, wider.nodes!.find((n) => n.id === "meter")!] },
    makeId,
  )
  assert.equal(repaired.nodes!.find((n) => n.id === "network")?.props?.stationPipeIssue, undefined)
})

test("an inserted asset remaps included device ports and releases external links at their saved position", () => {
  const gauge = createStationAssetNode("g", "3d-station-gauge", [0, 1, 3])!
  const peer = createStationAssetNode("peer", "3d-station-gauge", [4, 1, 3])!
  const [first, last] = pipePortChoices([gauge, peer], "run")
  const run = newPipeRun("a", "A")
  Object.assign(run, setPipePort(run, "startPort", first))
  Object.assign(run, setPipePort(run, "endPort", last))
  const nodes = withPipeNetwork([gauge, peer], "run", { name: "管网", runs: [run] }, ids())
  const scene: EditableScene = {
    view: "scene",
    cuboids: [],
    nodes: [...nodes, { id: "assembly", name: "A", kind: "transformGroup", children: ["g", "run"] }],
  }
  const bundle = collectTwinAsset("assembly", { scene, hostLayers: [], sources: [], conditions: [] })
  const copy = instantiateTwinAsset(bundle, {
    name: "副本",
    center: [10, 0, 0],
    includeLogic: true,
    links: new Map(),
    nextId: ids(),
  }).append({ view: "scene", cuboids: [] })
  const root = copy.nodes!.find((n) => readPipeNetwork(n))!
  const cloned = readPipeNetwork(root)!.runs[0]
  assert.equal(cloned.startPort?.nodeId, copy.nodes!.find((n) => n.kind === "gltfModel")!.id)
  assert.notEqual(cloned.startPort?.nodeId, gauge.id)
  assert.equal(cloned.endPort, undefined)
  assert.deepEqual(cloned.points, run.points)
})

test("rounds the pipe, connects a branch and keeps attachment and role IDs on editing and reload", () => {
  const main = {
    ...newPipeRun("main", "主管"),
    points: [
      [0, 0.45, 0],
      [5, 0.45, 0],
      [5, 0.45, 6],
    ] as PipeNetwork["runs"][number]["points"],
  }
  const hit = closestPipeJunction(main.points, main, [2.5, 0.45, 0.5])!
  assert.deepEqual(hit.point, [2.5, 0.45, 0])
  const branch = {
    ...newPipeRun("branch", "支线"),
    points: [hit.point, [2.5, 0.45, 3] as [number, number, number]],
    junction: hit.junction,
  }
  const network = { name: "站内管网", runs: [main, branch] }
  const makeId = ids()
  const nodes = withPipeNetwork([], "root", network, makeId)
  assert.equal(nodes.filter((n) => n.kind === "pipeline").length, 2)
  assert.equal(nodes.filter((n) => n.kind === "primitive").length, 5)
  assert.equal(stationPorts(nodes.find((n) => n.id === "root")).length, 3)
  assert(roundedPipe(main.points, main.bend).length > main.points.length)
  const wire = encoded(boardScene({ view: "scene", cuboids: [], nodes, materials: [STATION_PIPE_STEEL] }))
  const restored = wire.cuboids[0].twinScene!
  const definition = readPipeNetwork(restored.nodes?.find((n) => n.id === "root"))!
  assert.deepEqual(definition, network)
  definition.runs[0].points[1][0] = 6
  const expected = pipeNetworkPoints(definition).get("branch")![0]
  assert.deepEqual(expected, [3, 0.45, 0])
  const edited = withPipeNetwork(restored.nodes!, "root", definition, makeId)
  assert.equal(
    edited.find((n) => n.props?.stationPipePart === "branch")?.id,
    nodes.find((n) => n.props?.stationPipePart === "branch")?.id,
  )
  const editedPath = edited.find((n) => n.props?.stationPipePart === "branch")?.props?.points
  assert(Array.isArray(editedPath))
  assert.deepEqual(editedPath[0], expected)
  assert.throws(() => withPipeNetwork(nodes, "root", { ...definition, runs: [branch] }, makeId), /接点/)
})

test("packs a port, simulated marker and internal alarm as a reusable device assembly", () => {
  const model = createStationAssetNode("gauge", "3d-station-gauge", [3, 0, 2])!
  const base: EditableScene = { view: "scene", cuboids: [], nodes: [model] }
  const packaged = packageDevice(base, {
    id: "device",
    modelId: model.id,
    markerId: "tag",
    bindingId: "reading",
    existingMarker: false,
    name: "近端计量",
    code: "PT-1",
    offset: [0, 0.7, 0],
    unit: "MPa",
    upperLimit: "1",
    reading: "1.6",
  })
  assert.deepEqual(nodeSpace(packaged.nodes!, "tag").toWorld([0, 0.7, 0]), [3, 0.7, 2])
  const read = resolveSceneWithTwinDataBindings(packaged, { dataSources: [] })
  const items = read.scene.nodes?.find((n) => n.id === "tag")?.props?.items as { name: string }[] | undefined
  assert(items?.[0])
  assert.match(items[0].name, /模拟.*1.60 MPa.*超上限/)
  const bundle = collectTwinAsset("device", { scene: packaged, hostLayers: [], sources: [], conditions: [] })
  const copied = instantiateTwinAsset(bundle, {
    name: "副本",
    center: [12, 0, 2],
    includeLogic: true,
    links: new Map(),
    nextId: ids(),
  }).append(packaged)
  const duplicate = copied.nodes?.find((n) => n.kind === "marker" && n.id !== "tag")
  assert(duplicate)
  assert.equal(duplicate.props?.markerKey, duplicate.id)
  assert.deepEqual(nodeSpace(copied.nodes!, duplicate.id).toWorld([0, 0.7, 0]), [12, 0.7, 2])
  const child = copied.dataBindings?.find((b) => b.targetNodeId === duplicate.id)
  assert(child)
  assert.equal(
    copied.nodes?.find((n) => n.id === child.fieldMap?.alarmTargetId)?.parentId,
    duplicate.parentId,
  )
  const pipe = createStationAssetNode("pipe", "3d-station-straight", [0, 0, 0])!
  const aligned = repositionPort([...copied.nodes!, pipe], "gauge", 0, "pipe", 1)
  assert.equal(aligned.id, "device")
  assert.deepEqual(
    aligned.position.map((n) => Number(n.toFixed(5))),
    [1.034, 0.24, 0],
  )
})

test("preserves legacy timing and persists new timeline rules and per-step override", () => {
  const board = boardScene({
    view: "scene",
    cuboids: [],
    cameras: [
      {
        id: "cam",
        name: "相机",
        kind: "arcRotate",
        presets: [{ id: "home", name: "全景", position: [10, 5, 6], target: [0, 0, 0] }],
      },
    ],
  })
  const choice = tourChoices(board.cuboids[0])[0]
  const initial = commitStationTour(
    board,
    {
      slotId: "slot",
      sourceId: "",
      title: "播放巡航",
      startDelay: 0.25,
      captures: [],
      steps: [
        { id: "first", target: choice.id, travel: 0.75, hold: 2.25 },
        { id: "next", target: choice.id, travel: 0.35, hold: 1.2 },
      ],
    },
    () => "play",
  )
  const wire = encoded(initial)
  const rules = wire.cuboids[1].interactions!
  assert.deepEqual(
    rules.map((r) => r.delayMs),
    [250, 3000],
  )
  assert.equal(sceneViewForRule(wire.cuboids, rules[0])?.camera?.durationSec, 0.75)
  assert.equal(sceneViewForRule(wire.cuboids, rules[1])?.camera?.durationSec, 0.35)
  const tour = readStationTour(wire.cuboids, "slot", "play")
  assert.deepEqual(
    tourTiming(tour).map((t) => t.start),
    [0.25, 3.25],
  )
  rules[1].delayMs = 250
  delete rules[1].actionPayload
  const legacy = readStationTour(wire.cuboids, "slot", "play")
  assert.equal(legacy.steps[0].legacyGap, 0.25)
  const updated = commitStationTour(wire, legacy, ids())
  assert.deepEqual(
    updated.cuboids[1].interactions?.map((r) => r.delayMs),
    [250, 250],
  )
})

test("applying another site preset replaces its landscape while leaving user models and coordinates in place", () => {
  const model = createStationAssetNode("gauge", "3d-station-gauge", [0, 0, 2])!
  const scene: EditableScene = { view: "scene", cuboids: [], nodes: [model] }
  const first = applyStationEnvironment(scene, {
    mode: "clear",
    landscape: "replace",
    width: 100,
    depth: 60,
    height: 0,
  })
  const second = applyStationEnvironment(first, {
    mode: "overcast",
    landscape: "replace",
    width: 110,
    depth: 77,
    height: -0.4,
  })
  assert.equal(first.nodes?.length, second.nodes?.length)
  assert.equal(second.nodes?.[0], model)
  assert.equal(first.sky?.sun?.intensity, 4.6)
  assert.equal(second.sky?.sun?.intensity, 1.25)
  const lightingOnly = applyStationEnvironment(second, {
    mode: "night",
    landscape: "keep",
    width: 110,
    depth: 77,
    height: -0.4,
  })
  assert.equal(lightingOnly.nodes, second.nodes)
  assert.equal(lightingOnly.sceneSettings?.dayNight?.hour, 22)
})
