import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'

// Only read the uncompressed, baked meshes produced by station.py. Check the
// binary POSITION data, not the bounding boxes recorded by the exporter.
function vertices(file, name) {
  const bytes = fs.readFileSync(file)
  assert.equal(bytes.toString('ascii', 0, 4), 'glTF')
  assert.equal(bytes.readUInt32LE(4), 2)
  const end = 20 + bytes.readUInt32LE(12)
  const doc = JSON.parse(bytes.subarray(20, end))
  assert.equal(bytes.readUInt32LE(end + 4), 0x004e4942)
  const i = doc.nodes.findIndex((n) => n.name === name)
  assert(doc.scenes[doc.scene].nodes.includes(i), 'Missing root mesh ' + name)
  const n = doc.nodes[i]
  assert(!(n.matrix || n.translation || n.rotation || n.scale), 'Unexpected transform on ' + name)
  const result = []
  for (const primitive of doc.meshes[n.mesh].primitives) {
    const a = doc.accessors[primitive.attributes.POSITION]
    const view = doc.bufferViews[a.bufferView]
    assert(a.componentType === 5126 && a.type === 'VEC3' && !a.sparse && view.buffer === 0)
    const start = end + 8 + (view.byteOffset || 0) + (a.byteOffset || 0)
    for (let j = 0; j < a.count; j++) {
      const offset = start + j * (view.byteStride || 12)
      result.push([0, 4, 8].map((delta) => bytes.readFloatLE(offset + delta)))
    }
  }
  return result
}

// Coordinates in the compiled DTPJ use metres and a Y-up basis. The tolerance
// here measures serialization and assembly only, not agreement with a survey.
export function checkAssembly(twin, layout, stage) {
  const world = ([x, y, z]) => [x, z, -y].map((v) => v * layout.metersPerUnit)
  const distance = (a, b) => Math.hypot(...a.map((v, k) => v - b[k]))
  const parts = new Map(twin.nodes.map((n) => [n.id, n]))
  const modelFile = (id) => layout.partFiles?.[id] ?? id + '.glb'
  for (const [id, [, pivot]] of Object.entries(layout.parts)) {
    const part = parts.get(id)
    assert.equal(path.basename(part.props.modelUrl), modelFile(id))
    assert.deepEqual(part.scale, [1, 1, 1], id + ' scale')
    assert(
      part.rotationDeg.every((v) => v === 0),
      id + ' rotation',
    )
    const parentId = layout.signParents?.[id]
    assert.equal(part.parentId || undefined, parentId)
    const position = parentId
      ? part.position.map((value, i) => value + parts.get(parentId).position[i])
      : part.position
    assert(distance(position, world(pivot)) < 0.0001, id + ' placement')
    if (parentId) {
      assert(part.selectable, id + ' must be individually selectable')
      const mesh = 'SM_Sign_' + id.slice(4)
      assert(vertices(path.join(stage, modelFile(id)), mesh).length > 0)
    }
  }
  const camera = twin.cameras[0]
  const poses = new Map(camera.presets.map((v) => [v.id, v]))
  const expected = { ...layout.cameras }
  for (const [id, [, [x, y], target]] of Object.entries(layout.posts)) {
    expected[id] = [[x + Math.sign(target[0] - x) * layout.cameraArm, y, layout.lensHeight], target, 46.2]
  }
  assert.equal(poses.size, Object.keys(expected).length)
  for (const [id, [eye, target, fov]] of Object.entries(expected)) {
    const preset = poses.get(id)
    assert(preset, 'Missing camera: ' + id)
    assert(distance(preset.position, world(eye)) < 0.0001, id + ' position')
    assert(distance(preset.target, world(target)) < 0.0001, id + ' target')
    assert(Math.abs(preset.fov - fov) < 0.0001, id + ' FOV')
  }
  assert(distance(camera.pose.position, poses.get('home').position) < 0.0001)
  assert(distance(camera.pose.target, poses.get('home').target) < 0.0001)
  const checks = []
  function corners(id, mesh, label, [x1, x2, y1, y2], z, roundedNE = false) {
    const origin = parts.get(id).position
    const pts = vertices(path.join(stage, modelFile(id)), mesh)
    for (const x of [x1, x2]) {
      for (const y of [y1, y2]) {
        if (roundedNE && x === x2 && y === y2) continue
        const xyz = world([x, y, z])
        const local = xyz.map((v, k) => v - origin[k])
        const error = pts.reduce((d, p) => Math.min(d, distance(p, local)), Infinity)
        assert(error < 0.0001, `${label} corner ${xyz} missed by ${error} m`)
        checks.push({ label, xyz, errorM: Number(error.toFixed(8)) })
      }
    }
  }
  corners('site', 'SM_PavedCourts', '围墙内地坪', layout.perimeter, 0)
  corners('site', 'SM_PavedCourts', '西区设备基础', layout.decks.west, 0.094)
  corners('site', 'SM_PavedCourts', '东区设备基础', layout.decks.east, 0.094, true)
  corners('office', 'SM_Office_Wings', '站房屋面', [10.49, 30.44, -3.15, 5.32], 6.352)
  return { partCount: Object.keys(layout.parts).length, cameraCount: poses.size, toleranceM: 0.0001, checks }
}
