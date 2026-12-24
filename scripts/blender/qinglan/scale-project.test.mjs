import assert from 'node:assert/strict'
import test from 'node:test'
import { rescaleAssembly } from './scale-project.mjs'

function sample() {
  const camera = { position: [10, 2, -7], target: [0, 1, -3] }
  const sensor = { key: 'A', position: '2,-1,6', reading: 0.42 }
  const twinScene = {
    camera,
    cameras: [
      {
        pose: camera,
        presets: [{ ...structuredClone(camera), fov: 44, durationSec: 3 }],
        near: 0.125,
        far: 128,
        limits: { minRadius: 2, maxRadius: 16 },
      },
    ],
    sky: { pickDistance: 120, fog: { startDistance: 80, endDistance: 230 } },
    nodes: [
      { id: 'skid', kind: 'gltfModel', position: [1, 0, 5], scale: [1, 3, 1] },
      {
        id: 'tag',
        kind: 'marker',
        position: [0, 0, 0],
        props: {
          items: [{ key: sensor.key, position: [2, -1, 6] }],
          measurementSamples: [sensor],
          'mark-size': [1, 1.5],
          'mark-text-offset': [0, -26],
        },
      },
    ],
    dataBindings: [
      { targetNodeId: 'tag', sourceId: 'readings' },
      { targetNodeId: 'tag', sourceId: 'readings' },
    ],
  }
  return {
    dataSources: [
      { id: 'readings', sampleJson: JSON.stringify([sensor]) },
      { id: 'other', sampleJson: '[]' },
    ],
    boards: [{ scene: { cuboids: [{ twinScene, center: [7, 0, 1], size: [8, 1, 4] }] } }],
  }
}

test('model transforms, shared poses, ranges and repeated bindings are scaled exactly once', () => {
  const original = sample()
  const result = rescaleAssembly(original, 2)
  const layer = result.boards[0].scene.cuboids[0]
  const scene = layer.twinScene
  assert.deepEqual(original, sample())
  assert.deepEqual(layer.center, [7, 0, 1])
  assert.deepEqual(scene.camera.position, [20, 4, -14])
  assert.deepEqual(scene.cameras[0].presets[0], { ...scene.camera, fov: 44, durationSec: 3 })
  assert.equal(scene.cameras[0].far, 256)
  assert.equal(scene.sky.fog.startDistance, 160)
  assert.deepEqual(scene.nodes[0].scale, [2, 6, 2])
  assert.deepEqual(scene.nodes[0].position, [2, 0, 10])
  const markers = scene.nodes[1].props
  assert.deepEqual(markers.items[0].position, [4, -2, 12])
  assert.deepEqual(markers['mark-size'], [2, 3])
  assert.deepEqual(markers['mark-text-offset'], [0, -26])
  assert.deepEqual(markers.measurementSamples, [{ key: 'A', position: '4,-2,12', reading: 0.42 }])
  assert.deepEqual(JSON.parse(result.dataSources[0].sampleJson), markers.measurementSamples)
  assert.deepEqual(rescaleAssembly(result, 0.5), original)
})

test('invalid lengths and unsupported assemblies do not change the input', () => {
  const original = sample()
  for (const value of [0, -1, NaN, Infinity, 1e50]) {
    assert.throws(() => rescaleAssembly(original, value))
  }
  assert.deepEqual(original, sample())
  original.boards.push(structuredClone(original.boards[0]))
  assert.throws(() => rescaleAssembly(original, 1))
})
