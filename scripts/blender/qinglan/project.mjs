// Run with node from the digitalTwin root. Uses the existing editor compiler.
import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import { createRequire } from 'node:module'
import { pathToFileURL } from 'node:url'
import assert from 'node:assert/strict'
import { checkAssembly } from './check-export.mjs'
import { scaleViewDistances } from './scale-project.mjs'
const backend = path.resolve('backend\u200c'),
  root = path.join(backend, 'editor')
const out = path.join(backend, 'kits', 'gas-station-demo')
fs.mkdirSync(out, { recursive: true })
const require = createRequire(path.join(root, 'package.json'))
const { createServer } = await import(pathToFileURL(require.resolve('vite')).href)
const cacheDir = fs.mkdtempSync(path.join(os.tmpdir(), 'gs-vite-'))
const vite = await createServer({
  root,
  configFile: path.join(root, 'vite.config.ts'),
  cacheDir,
  logLevel: 'error',
  server: { middlewareMode: true, hmr: false },
  appType: 'custom',
  optimizeDeps: { noDiscovery: true },
  plugins: [
    {
      name: 'no-optimizer',
      enforce: 'post',
      configResolved(c) {
        for (const env of Object.values(c.environments ?? {})) {
          env.optimizeDeps.noDiscovery = true
          env.optimizeDeps.include = []
        }
      },
    },
  ],
})
try {
  const load = (m) => vite.ssrLoadModule('/src/' + m + '.ts')
  const { compilePublishedProjectBytes, decodePublishedProject } = await load('lib/publishedProject')
  const { projectReferenceIssues } = await load('lib/projectDependencies')
  const { projectResources, createProjectPackage, readProjectPackage } = await load('lib/portableProject')
  const kit = '/kits/gas-station-demo/v2/',
    dir = path.join(out, 'v2')
  const docs = process.env.DOCS || path.resolve('test-results', 'qinglan-v2')
  const defaultLayout = JSON.parse(fs.readFileSync(new URL('./layout.json', import.meta.url)))
  const layout = process.env.QINGLAN_LAYOUT
    ? JSON.parse(fs.readFileSync(process.env.QINGLAN_LAYOUT))
    : defaultLayout
  for (const key of ['parts', 'partFiles', 'signParents']) {
    layout[key] = { ...defaultLayout[key], ...layout[key] }
  }
  const stage = process.env.OUTPUT || dir
  const original = fs.readFileSync(path.join(out, 'editable.dtpj'))
  const project = decodePublishedProject(Uint8Array.from(original).buffer)
  const board = project.boards[0],
    scene = board.scene
  const layer = (id) => scene.cuboids.find((l) => l.id === id),
    owner = layer('station'),
    twin = owner.twinScene
  const node = (id) => twin.nodes.find((n) => n.id === id),
    views = owner.widgetConfig.sceneViews
  const view = (key) => views.find((v) => v.camera?.presetId === key)
  const underground = new Set(['buried', 'outlet', 'services', 'ugpin', 'ugpin2'])
  const rect = ([x, y, w, h]) => ({
    center: [(x + w / 2) / 120 - 8, 0, (y + h / 2) / 120 - 4.5],
    size: [w / 120, 0.1, h / 120],
  })
  const point = ([x, y, z], dz = 0) =>
    [x, z + dz, -y].map((v) => Number((v * layout.metersPerUnit).toFixed(6)))
  const titles = {
    home: '场景全览',
    flyIn: '东南鸟瞰',
    front: '正面鸟瞰',
    meter: '东区计量',
    meterClose: '计量近景',
    meterWalk: '计量台前',
    sideMeter: '侧看总管',
    reg: '调压区',
    regClose: '调压近景',
    returnReg: '通道俯视',
    under: '地下管网',
    underLow: '管网侧视',
    pipeClose: '管网近景',
    network: '管网总图',
    wide: '西南鸟瞰',
    oblique: '西侧斜视',
    alert: '报警视角',
    west: '西区计量',
    westClose: '西区近景',
    westReturn: '西区回望',
    avenue: '沿路回望',
    reverse: '东北回望',
    overview: '俯视总图',
    patrol: '跨区巡检',
    north: '北区设备',
    video: '视频监控',
  }

  board.name = '青岚调压站 · 全站'
  const cam = twin.cameras[0]
  cam.presets = Object.entries(layout.cameras).map(([id, [p, t, fov]]) => ({
    id,
    name: titles[id],
    position: point(p),
    target: point(t),
    fov,
    durationSec: 1.5,
  }))
  for (const preset of cam.presets) assert(preset.name, 'Missing view name for ' + preset.id)
  const postViews = {}
  for (const [key, [place, [x, y], aim]] of Object.entries(layout.posts)) {
    const label = 'CAM-' + key.slice(-2) + ' · ' + place
    const lens = [x + Math.sign(aim[0] - x) * layout.cameraArm, y, layout.lensHeight]
    titles[key] = label
    cam.presets.push({
      id: key,
      name: label,
      position: point(lens),
      target: point(aim),
      fov: 46.2,
      durationSec: 1.45,
    })
    const id = key === 'cam01' ? 'camPin' : key + 'Pin'
    if (!node(id)) twin.nodes.push({ ...structuredClone(node('camPin')), id })
    node(id).name = label
    const props = node(id).props
    props.markerKey = id
    props['mark-size'] = [1.34, 1.46]
    props.items = [{ name: label, key, position: point(lens, 0.79), stateId: 'camera' }]
    postViews[id] = key
  }
  const { position, target, fov } = cam.presets.find((c) => c.id === 'home')
  Object.assign(cam, {
    pose: { position, target },
    fov,
    far: 900,
    limits: { minRadius: 2, maxRadius: 230, minBetaDeg: 2, maxBetaDeg: 87 },
  })
  twin.camera = cam.pose
  twin.sky.pickDistance = 300
  Object.assign(twin.sky.fog, { startDistance: 142, endDistance: 445, color: '#aec9dd' })
  Object.assign(twin.sky.ambient, { intensity: 0.97, bottomColor: '#f4e1cf', topColor: '#fff8f4' })
  Object.assign(twin.sky.sun, { intensity: 2.68, azimuthDeg: -24 })

  // GLB coordinates are local to each pivot. All assembly transforms remain editable.
  for (const [id, [name, pivot]] of Object.entries(layout.parts)) {
    if (!node(id)) twin.nodes.push({ ...structuredClone(node('site')), id })
    const part = node(id)
    const parentId = layout.signParents?.[id]
    const parentPivot = parentId ? layout.parts[parentId][1] : [0, 0, 0]
    Object.assign(part, {
      name,
      position: point(pivot.map((value, axis) => value - parentPivot[axis])),
      visible: !underground.has(id),
      selectable: !['site', 'green', 'canopy', 'services', 'tower', 'east', 'west'].includes(id),
    })
    if (parentId) part.parentId = parentId
    if (underground.has(id)) Object.assign(part, { receiveShadows: false, castShadows: false })
    part.props.modelUrl = kit + (layout.partFiles?.[id] ?? id + '.glb')
  }
  function updateRows(id, rows) {
    const source = project.dataSources.find((s) => s.id === id)
    const props = node(id).props
    props.items = rows.map(({ key, name, position, state }) => ({ key, name, position, stateId: state }))
    const values = rows.map((r) => ({ ...r, position: r.position.join(',') }))
    source.sampleJson = JSON.stringify(values)
    if (props.measurementSamples) {
      props.measurementSamples = values.map(({ key, name, position, reading }) => ({
        key,
        name,
        position,
        reading: String(reading),
        timestamp: '',
      }))
    }
  }
  const data = (id) => project.dataSources.find((s) => s.id === id)
  const mapRows = JSON.parse(data('meters').sampleJson)
  // Additional demonstration samples for the seven new, independently bound meters.
  for (const [pressure, temperature, delta, flow] of [
    [3.78, 22.3, 0.059, 37.3],
    [3.96, 23.1, 0.06, 39.2],
    [4.06, 22.6, 0.063, 41.3],
    [4.15, 23.8, 0.066, 43.1],
    [4.13, 22.9, 0.061, 41.1],
    [3.92, 22.3, 0.058, 37.9],
    [3.74, 22.1, 0.054, 35.8],
  ])
    mapRows.push({ state: 'base', pressure, temperature, delta, flow })
  twin.dataBindings.find((b) => b.targetNodeId === 'meters').fieldMap.readingTextSize = '16'
  twin.dataBindings.find((b) => b.targetNodeId === 'gauge').fieldMap.readingTextSize = '15'
  function meters(id, name, points, numbers) {
    assert.equal(points.length, numbers.length)
    if (id !== 'meters') {
      const n = structuredClone(node('meters'))
      n.props.markerKey = id
      twin.nodes.push({ ...n, id })
      twin.dataBindings.push({
        ...structuredClone(twin.dataBindings.find((d) => d.targetNodeId === 'meters')),
        id: 'ds-' + id,
        sourceId: id,
        targetNodeId: id,
      })
      project.dataSources.push({ ...data('meters'), id })
    }
    node(id).name = name
    data(id).name = name + ' · 示例数据'
    updateRows(
      id,
      points.map((p, i) => {
        const key = 'J' + numbers[i]
        return { ...mapRows[numbers[i] - 1], key, name: key, position: point(p) }
      }),
    )
  }
  meters(
    'meters',
    '东区计量牌',
    layout.eastLines.map((x) => [x, 1.47, 1.72]),
    [1, 2, 3, 4, 10],
  )
  meters(
    'westMarkers',
    '西区计量牌',
    layout.westLines.map((x) => [x, layout.parts.westBank[1][1], 1.72]),
    [9, 8, 7, 6, 5],
  )
  meters(
    'northMarkers',
    '北区计量牌',
    [-17.69, -16.46].map((x) => [x, 17.36, 1.94]),
    [11, 12],
  )
  twin.dataBindings.find((b) => b.targetNodeId === 'meters').fieldMap.readingTextSize = '17'
  twin.dataBindings.find((b) => b.targetNodeId === 'northMarkers').fieldMap.readingTextSize = '14'
  const readings = node('gauge').props.measurementSamples
  const [valveX, valveY] = layout.parts.branch[1]
  const locations = [
    ...layout.separators
      .slice(0, 2)
      .map(({ x, offset, front, span, top }) => [x + offset / 2, front + span, top + 0.46]),
    [valveX, valveY, 1.98],
    [-5.06, -5.4, 1.91],
  ]
  assert.equal(readings.length, locations.length)
  updateRows(
    'gauge',
    readings.map(({ name, key, reading }, i) => ({
      name,
      key,
      reading: Number(reading),
      state: 'base',
      position: point(locations[i]),
    })),
  )
  for (const [id, p, key, name] of [
    ['ugpin', layout.pinWest, 'UG-01', '进口主管'],
    ['ugpin2', layout.pinEast, 'UG-02', '出口主管'],
  ]) {
    Object.assign(node(id).props.items[0], { position: point(p, 0.58), key, name })
  }

  const markerViews = {
    meters: ['meter', 'meterClose', 'meterWalk', 'sideMeter', 'reg', 'regClose', 'returnReg', 'patrol'],
    gauge: [
      'alert',
      'reg',
      'regClose',
      'patrol',
      'sideMeter',
      'returnReg',
      'meterWalk',
      'meterClose',
      'westClose',
      'avenue',
    ],
    westMarkers: ['west', 'alert', 'westClose', 'avenue', 'westReturn'],
    northMarkers: ['north', 'avenue', 'alert'],
  }
  views.find((v) => v.name === '工艺巡航').camera = { cameraId: cam.id, presetId: 'flyIn', durationSec: 2.35 }
  for (const { id } of cam.presets) {
    if (view(id)) continue
    const v = structuredClone(view('meter'))
    v.id = 'view-' + id
    v.camera.presetId = id
    views.push(v)
  }
  function state(id, key) {
    const below = ['under', 'underLow', 'pipeClose', 'network'].includes(key)
    if (id in markerViews) return { id, visible: markerViews[id].includes(key) }
    if (underground.has(id)) return { id, visible: below }
    if (layout.signParents?.[id]) return { id, visible: true, selectable: !below, opacity: 100 }
    if (id in postViews) return { id, visible: ['overview', 'home', 'wide', 'front'].includes(key) }
    if (['green', 'canopy', 'branch', 'tower'].includes(id)) return { id, visible: !below }
    return {
      id,
      visible: true,
      selectable: !below && node(id).selectable,
      opacity: below ? (id === 'site' ? 6 : 13) : 100,
    }
  }
  for (const n of twin.nodes) n.visible = state(n.id, 'home').visible
  for (const v of views) {
    if (!v.camera) continue
    const key = v.camera.presetId
    v.name = titles[key]
    if (key !== 'flyIn') v.camera.durationSec = 1.55
    v.camera.easing = 'ease-in-out'
    v.nodes = twin.nodes.map((n) => state(n.id, key))
  }
  // The first post offers the rendered sweep; the other six use the navigable 3D view.
  const { camPin, ...lookouts } = postViews
  for (const [part, key] of Object.entries({
    ...lookouts,
    eastBank: 'meter',
    westBank: 'west',
    north: 'north',
    northWest: 'west',
    auxiliary: 'north',
    annex: 'north',
    westMarkers: 'west',
    northMarkers: 'north',
    office: 'overview',
  })) {
    twin.interactions.push({
      ...twin.interactions.find((a) => a.targetNodeId === 'meters'),
      id: 'open-' + part,
      targetNodeId: part,
      targetStateId: view(key).id,
    })
  }
  layer('frame').media.srcs = [kit + 'hud.png']
  layer('inspection').media.srcs = [kit + 'inspection.webm']
  layer('inspection-title').widgetConfig.content =
    'CAM-01     东区东北角   /   模拟录像          进入三维机位   ›'
  layer('inspection-title').widgetConfig.mouseThrough = false
  layer('inspection-title').interactions = [
    { ...layer('home').interactions[0], id: 'enter-cam01', targetStateId: view('cam01').id },
  ]
  layer('pipeout').widgetConfig.content = layer('pipeout').widgetConfig.content.replace('470 mm', '390 mm')
  layer('code').widgetConfig.content = 'QL  /  02     区域调压站    ·    模拟数据'
  Object.assign(layer('readings'), rect([96, 846, 934, 184]), { panelBackground: '#03283896' })
  layer('banner').widgetConfig.content = '西区进口越限'
  Object.assign(layer('banner'), rect([1357, 854, 143, 69]), { fontSize: 21, panelBackground: '#7f3027df' })
  Object.assign(layer('reset'), rect([1357, 928, 143, 80]), { fontSize: 22, panelBackground: '#663524ec' })
  layer('reset').color = [1, 0.95, 0.86]
  const closeups = ['underLow', 'flyIn', 'patrol', 'regClose', 'meterClose', 'oblique']
  const otherViews = [
    'pipeClose',
    'meterWalk',
    'sideMeter',
    'returnReg',
    'westClose',
    'avenue',
    'reverse',
    'westReturn',
  ]
  const standard = ['network', 'front', 'wide', 'reg', 'meter', 'west', 'north', 'video']
  const extra = [...otherViews, ...closeups, ...standard]
  function cameraButton(id, x, y) {
    if (!layer(id)) {
      const l = structuredClone(layer('meter'))
      l.id = id
      Object.assign(l.interactions[0], { id: 'select-' + id, targetStateId: view(id).id })
      scene.cuboids.splice(scene.cuboids.indexOf(layer('video')), 0, l)
    }
    const label = layer(id)
    const more = extra.includes(id)
    Object.assign(label, rect([x, y, 123, 44]), {
      name: titles[id],
      fontSize: 20,
      hidden: more,
    })
    if (more) label.panelBackground = '#032e47db'
    label.widgetConfig.content = label.name
  }
  for (const [keys, x, y] of [
    [otherViews, 1491, 99],
    [closeups, 1625, 99],
    [standard, 1758, 99],
    [['home', 'under', 'overview'], 1758, 596],
  ])
    keys.forEach((id, index) => cameraButton(id, x, y + 55 * index))
  // A layer, a model and a marker item can all be event targets. Keep their IDs distinct.
  for (const id of extra)
    if (node(id)) {
      layer(id).id = 'button-' + id
      extra[extra.indexOf(id)] = 'button-' + id
    }
  // A panel-only view leaves the camera and the model unchanged. The two alarm
  // controls stay under the measurement binding, including in the reduced UI.
  for (const [id, name, y] of [
    ['hidePanels', '收起面板', 484],
    ['showPanels', '显示面板', 32],
  ]) {
    const button = structuredClone(layer('meter'))
    Object.assign(button, rect([id === 'hidePanels' ? 1625 : 1758, y, 123, 44]), {
      id,
      name,
      hidden: true,
      panelBackground: '#05566ddb',
    })
    button.widgetConfig.content = name
    Object.assign(button.interactions[0], { id: 'toggle-' + id, targetStateId: 'views-' + id })
    scene.cuboids.push(button)
  }
  extra.push('hidePanels')
  // Each timed step is an ordinary editable scene-view action, including the
  // underground visibility change. Closing the menu doesn't stop the sequence.
  const film = structuredClone(layer('meter'))
  Object.assign(film, rect([1491, 539, 123, 44]), {
    id: 'filmRoute',
    name: '视频巡航',
    hidden: true,
    panelBackground: '#05566ddb',
  })
  film.widgetConfig.content = film.name
  film.interactions = layout.filmRoute.map(([seconds, key], i, route) => {
    const delayMs = Math.round((seconds - (i ? route[i - 1][0] : 0)) * 1000)
    const targetStateId =
      view(key)?.id ?? twin.interactions.find((a) => a.targetNodeId === key)?.targetStateId
    assert(
      views.some((v) => v.id === targetStateId) && (i ? delayMs > 0 : delayMs === 0),
      'Invalid cruise step ' + key,
    )
    return {
      ...layer('home').interactions[0],
      id: 'film-step-' + i,
      targetStateId,
      order: 'sequential',
      delayMs,
    }
  })
  scene.cuboids.push(film)
  extra.push(film.id)
  // The flyout itself uses panel-only views. It does not change the camera.
  for (const expand of [false, true]) {
    const id = expand ? 'expand' : 'collapse'
    const title = expand ? '更多视角' : '收起视角'
    const l = structuredClone(layer('meter'))
    Object.assign(l, rect([1758, 539, 123, 44]), {
      id,
      name: title,
      hidden: !expand,
      panelBackground: '#05566dd3',
    })
    l.widgetConfig.content = title
    const panels = [...extra, 'expand', 'collapse'].map((key) => ({
      id: key,
      visible: key === 'expand' ? !expand : expand,
    }))
    const v = { id: 'views-' + id, name: title, nodes: [], panels }
    views.push(v)
    Object.assign(l.interactions[0], { id: 'open-' + id, targetStateId: v.id })
    scene.cuboids.push(l)
    if (!expand) for (const existing of views) if (existing !== v) existing.panels.push(...panels)
  }
  for (const id of ['hidePanels', 'showPanels']) {
    const panels = scene.cuboids
      .filter((l) => !['station', 'reset', 'banner'].includes(l.id))
      .map((l) => ({
        id: l.id,
        visible: id === 'hidePanels' ? l.id === 'showPanels' : !l.hidden,
      }))
    views.push({ id: 'views-' + id, name: layer(id).name, nodes: [], panels })
  }
  // Use the same editable views for the tour, so each stop includes its own readings.
  const route = [
    'flyIn',
    'front',
    'meter',
    'meterClose',
    'regClose',
    'reg',
    'alert',
    'wide',
    'west',
    'patrol',
    'overview',
    'home',
  ]
  layer('tour').interactions = route.map((key, i) => ({
    ...layer('home').interactions[0],
    id: 'tour-' + key,
    targetStateId: view(key).id,
    order: 'sequential',
    delayMs: i ? 3650 : 0,
  }))
  // Vertex positions and camera poses were already converted at creation.
  // The original template's view distances use 1.25 metres per reference unit.
  scaleViewDistances(twin, layout.metersPerUnit / 1.25)
  const ids = [...scene.cuboids, ...twin.nodes].map((n) => n.id)
  for (const n of twin.nodes) for (const item of n.props.items ?? []) if (item.key) ids.push(item.key)
  assert.equal(ids.length, new Set(ids).size, 'Ambiguous event target in station')

  // Run both dependency and package validation through the same paths as the workbench.
  const definition = {
    ...project,
    id: 'e62b077d-84b7-43bf-bcd4-a5d67d92b263',
    name: '青岚燃气站 · 全站空间版',
    kind: 'project',
    scene,
    folderId: null,
    tags: [],
    templateId: null,
    draftRevision: null,
    publishedHash: null,
    createdAt: '',
    updatedAt: '',
    publishedSlug: null,
    settings: project.projectSettings,
    mode: 'editor',
  }
  assert.deepEqual(projectReferenceIssues(definition), [])
  const bin = compilePublishedProjectBytes(definition)
  const ready = decodePublishedProject(Uint8Array.from(bin).buffer)
  assert.deepEqual(projectReferenceIssues(ready), [])
  const exported = ready.boards[0].scene.cuboids
  const slot = exported.find((l) => l.id === owner.id)
  const assembly = checkAssembly(slot.twinScene, layout, stage)
  // Let the optional offline exporter press the actual buttons in this board.
  // Coordinates are fractions of the design canvas, not browser pixels.
  assembly.launchButtons = ['expand', film.id].map((id) => {
    const { center } = exported.find((layer) => layer.id === id)
    return [(center[0] + 8) / 16, (center[2] + 4.5) / 9]
  })
  const steps = exported.find((l) => l.id === film.id).interactions
  assert.equal(steps.length, layout.filmRoute.length)
  let elapsed = 0
  assembly.steps = steps.map((rule, i) => {
    const [seconds, key] = layout.filmRoute[i]
    const target = slot.widgetConfig.sceneViews.find((v) => v.id === rule.targetStateId)
    elapsed += rule.delayMs
    assert.equal(elapsed, Math.round(1000 * seconds))
    assert.equal(rule.order, 'sequential')
    assert.equal(rule.action, 'apply-scene-view')
    if (layout.cameras[key]) assert.equal(target.camera.presetId, key)
    else assert(target.panels.some((p) => p.id === (key === 'ugpin' ? 'pipeinfo' : 'pipeout') && p.visible))
    return { seconds, view: target.name }
  })
  const { resources, remoteCount } = projectResources(ready)
  assert.equal(remoteCount, 0)
  assert.equal(resources.length, Object.keys(layout.parts).length + 4)
  const replacements = new Map(
    resources.map(({ url }) => {
      assert(url.startsWith('/kits/gas-station-demo/'))
      return [
        url,
        new File(
          [
            fs.readFileSync(
              url.startsWith(kit) ? path.join(stage, path.basename(url)) : path.join(backend, url),
            ),
          ],
          path.basename(url),
        ),
      ]
    }),
  )
  const zip = await createProjectPackage(bin, 'editor', { replacements })
  const check = readProjectPackage(zip)
  assert.equal(check.entries.length, resources.length)
  assert.equal(check.mode, 'editor')
  fs.mkdirSync(docs, { recursive: true })
  fs.writeFileSync(path.join(docs, 'assembly.json'), JSON.stringify(assembly, null, 2) + '\n')
  fs.writeFileSync(path.join(stage, 'editable.dtpj'), bin)
  fs.writeFileSync(path.join(docs, 'Qinglan-V2-Editable.zip'), zip)
  console.log({
    name: check.name,
    assets: resources.length,
    bytes: zip.length,
    nodes: twin.nodes.length,
    views: views.length,
    presets: cam.presets.length,
  })
} finally {
  await vite.close()
  fs.rmSync(cacheDir, { recursive: true, force: true })
}
