// Marker icons and clipping distances are in world units. Text, label offsets
// and the surrounding dashboard are in screen pixels and remain untouched.
export function scaleViewDistances(twin, factor) {
  for (const camera of twin.cameras) {
    camera.near *= factor
    camera.far *= factor
    camera.limits.minRadius *= factor
    camera.limits.maxRadius *= factor
  }
  twin.sky.pickDistance *= factor
  twin.sky.fog.startDistance *= factor
  twin.sky.fog.endDistance *= factor
  for (const node of twin.nodes) {
    if (node.kind === 'marker') {
      node.props['mark-size'] = node.props['mark-size'].map((v) => v * factor)
    }
  }
}

// Scale the exported station as one local, metric assembly. The model coordinates
// inside GLBs stay intact so the same asset can still be reused at its original size.
// Only used for this template's package, never applied to a user's open project.
export function rescaleAssembly(original, factor) {
  if (!(Number.isFinite(factor) && factor > 0)) throw Error('请填写大于零的实测长度。')
  const scaled = structuredClone(original)
  const length = (value) => {
    const result = value * factor
    if (!Number.isFinite(Math.fround(result)) || (value !== 0 && Math.fround(result) === 0)) {
      throw Error('超出场景坐标范围，请核对输入单位。')
    }
    return result
  }
  const point = (v) => {
    if (!Array.isArray(v) || v.length !== 3 || !v.every(Number.isFinite)) throw Error('场景坐标无效。')
    return v.map(length)
  }
  const pointText = (v) => point(v.split(',').map(Number)).join(',')
  const pose = (p) => {
    p.position = point(p.position)
    p.target = point(p.target)
  }
  const layers = scaled.boards.flatMap((b) => b.scene.cuboids.filter((l) => l.twinScene))
  if (layers.length !== 1) throw Error('此工具需要一个独立三维场景。')
  const twin = layers[0].twinScene
  scaleViewDistances(twin, factor)
  const poses = new Set([twin.camera])
  for (const cam of twin.cameras) {
    poses.add(cam.pose)
    for (const preset of cam.presets) poses.add(preset)
  }
  poses.forEach(pose)
  const sources = new Set()
  for (const node of twin.nodes) {
    if (node.children?.length) throw Error('仅支持平铺的模型和标牌。')
    node.position = point(node.position)
    if (node.kind === 'gltfModel') {
      node.scale = point(node.scale)
      continue
    }
    if (node.kind !== 'marker') throw Error('出现未识别的场景物体。')
    const props = node.props
    for (const item of props.items) item.position = point(item.position)
    for (const row of props.measurementSamples ?? []) row.position = pointText(row.position)
    for (const binding of twin.dataBindings) {
      if (binding.targetNodeId === node.id) sources.add(binding.sourceId)
    }
  }
  // Runtime bindings override item positions when the board opens.
  for (const source of scaled.dataSources) {
    if (!sources.has(source.id)) continue
    const rows = JSON.parse(source.sampleJson)
    for (const row of rows) row.position = pointText(row.position)
    source.sampleJson = JSON.stringify(rows)
  }
  return scaled
}
