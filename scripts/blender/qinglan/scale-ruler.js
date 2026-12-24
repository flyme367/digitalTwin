// Coordinates are stored in the model's horizontal plane. The orthographic
// plan in compare.py is centred on the perimeter, with 96 m across the image.
;(() => {
  const byId = (id) => document.getElementById(id)
  const plane = byId('plane')
  const buttons = [...document.querySelectorAll('[data-base]')]
  const [west, east, south, north] = layout.perimeter
  const [cx, cy] = [(west + east) / 2, (north + south) / 2]
  const unit = layout.metersPerUnit
  const field = (96 * unit) / 1.25
  const scaleTick = 10 ** Math.floor(Math.log10(field / 6))
  byId('scaleBar').style.width = (scaleTick / field) * 100 + '%'
  byId('scaleBar').textContent = scaleTick + ' m'
  const width = (east - west) * unit
  const depth = (north - south) * unit
  const gap = (layout.decks.east[0] - layout.decks.west[1]) * unit
  const presets = {
    ew: [
      [west, north],
      [east, north],
    ],
    ns: [
      [west, north],
      [west, south],
    ],
    gap: [
      [layout.decks.west[1], 3],
      [layout.decks.east[0], 3],
    ],
    roof: [
      [10.49, -3.15],
      [30.44, -3.15],
    ],
    free: [],
  }
  const instructions = {
    ew: '沿北墙从西北角量到东北角，图上方为北。',
    ns: '沿西墙从西北角量到西南角。',
    gap: '两块主设备基础的最近水平净距，含中央道路与两条绿化带。',
    roof: '站房屋顶南沿两端的水平距离，含屋檐。',
    free: '在图上依次选择两点，可拖动圆点微调。',
  }
  const fmt = (n, digits = 2) =>
    Number(n.toPrecision(14)).toLocaleString('zh-CN', {
      minimumFractionDigits: digits,
      maximumFractionDigits: digits,
    })
  const clamp = (n, a, b) => Math.min(b, Math.max(a, n))
  const real = byId('real')
  let pair = [],
    active,
    drag = null,
    ratio = null,
    busy = false
  function status(text, warn = false) {
    byId('status').textContent = text
    byId('status').classList.toggle('warn', warn)
  }
  function update() {
    const d = pair.length === 2 ? Math.hypot(pair[0][0] - pair[1][0], pair[0][1] - pair[1][1]) : 0
    const span = d * unit
    const actual = real.valueAsNumber
    const factor = actual / span
    const valid =
      span > 0 &&
      factor > 0 &&
      Number.isFinite(Math.fround(factor)) &&
      Math.fround(factor) > 0 &&
      Number.isFinite(Math.fround(factor * 1000))
    ratio = valid ? factor : null
    const k = ratio ?? 1
    const measure = span > 0 ? fmt(span, span < 0.1 ? 4 : 2) + ' m' : '—'
    byId('span').textContent = measure
    byId('measure').textContent = measure
    byId('basis').textContent = valid ? '按实测值推算' : '初始模型'
    byId('factor').textContent = fmt(k, 4) + ' ×'
    byId('width').textContent = fmt(width * k) + ' m'
    byId('depth').textContent = fmt(depth * k) + ' m'
    byId('area').textContent = fmt(width * depth * k * k) + ' m²'
    byId('gap').textContent = fmt(gap * k) + ' m'
    byId('export').disabled = byId('parameter').disabled = !valid || busy
    real.disabled = busy || !span
    for (const btn of [...buttons, byId('reset')]) btn.disabled = busy
    if (busy) return
    if (pair.length === 2 && !span) status('两点重合，请重新选取端点。', true)
    else if (!valid && (real.value || real.validity.badInput)) status('请填写有效的正数，单位为米。', true)
    else status('')
  }
  function plot() {
    const { width: w, height: h } = plane.getBoundingClientRect()
    const pixels = pair.map(([x, y]) => [
      w * (0.5 + ((x - cx) * unit) / field),
      h * (0.5 - ((y - cy) * unit) / ((field * 9) / 16)),
    ])
    const complete = pair.length === 2
    byId('ruler').style.display = byId('flag').style.display = complete ? '' : 'none'
    for (const el of plane.querySelectorAll('[data-h]')) {
      const point = pixels[+el.dataset.h]
      el.style.display = point ? '' : 'none'
      if (point) el.setAttribute('transform', 'translate(' + point.join(' ') + ')')
    }
    if (!complete) return
    const [[x1, y1], [x2, y2]] = pixels
    for (const shape of plane.querySelectorAll('line')) {
      for (const [attr, value] of Object.entries({ x1, y1, x2, y2 })) shape.setAttribute(attr, value)
    }
    const x = (x1 + x2) / 2,
      y = (y1 + y2) / 2
    const nearY = y < h / 2 ? 30 : -30
    const tall = Math.abs(y1 - y2) > Math.abs(x1 - x2)
    const lx = clamp(x + (tall ? (x < w / 2 ? 73 : -73) : 0), 58, w - 58)
    const ly = clamp(y + (tall ? 0 : nearY), 18, h - 18)
    byId('flag').setAttribute('transform', 'translate(' + lx + ' ' + ly + ')')
  }
  function select(mode, points = presets[mode]) {
    if (busy) return
    active = mode
    pair = points.map((p) => [...p])
    for (const b of buttons) b.setAttribute('aria-pressed', String(b.dataset.base === active))
    real.value = ''
    byId('guide').textContent = pair.length === 1 ? '已选起点。请再选择一个端点。' : instructions[active]
    update()
    plot()
  }
  for (const b of buttons) b.onclick = () => select(b.dataset.base)
  byId('reset').onclick = () => select('ew')
  real.addEventListener('input', update)
  new ResizeObserver(plot).observe(plane)
  function local(e) {
    const r = plane.getBoundingClientRect()
    const u = clamp((e.clientX - r.left) / r.width, 0, 1)
    const v = clamp((e.clientY - r.top) / r.height, 0, 1)
    return [cx + ((u - 0.5) * field) / unit, cy - ((v - 0.5) * ((field * 9) / 16)) / unit]
  }
  plane.addEventListener('pointerdown', (e) => {
    if (busy || !e.isPrimary || e.button !== 0) return
    const handle = e.target.closest('[data-h]')
    if (handle) {
      drag = { id: e.pointerId, index: +handle.dataset.h, x: e.clientX, y: e.clientY }
      plane.setPointerCapture(e.pointerId)
    } else {
      select('free', active === 'free' && pair.length === 1 ? [pair[0], local(e)] : [local(e)])
    }
  })
  plane.addEventListener('pointermove', (e) => {
    if (busy || !drag || drag.id !== e.pointerId || Math.hypot(e.clientX - drag.x, e.clientY - drag.y) < 2)
      return
    const next = pair.slice()
    next[drag.index] = local(e)
    select('free', next)
  })
  plane.addEventListener('lostpointercapture', () => {
    drag = null
  })
  plane.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && !busy) select('ew')
  })
  function save(name, data, type) {
    const link = document.createElement('a')
    link.href = URL.createObjectURL(new Blob([data], { type }))
    link.download = name
    link.click()
    setTimeout(() => URL.revokeObjectURL(link.href), 30000)
  }
  function load(src) {
    return new Promise((resolve, reject) => {
      const script = document.createElement('script')
      script.onload = resolve
      script.onerror = () => reject(Error('请确认 ' + src + ' 与本页保存在同一目录。'))
      script.src = src
      document.head.appendChild(script)
    })
  }
  byId('parameter').onclick = () => {
    if (ratio == null || busy) return
    const copy = { ...layout, metersPerUnit: unit * ratio }
    save('layout.json', JSON.stringify(copy, null, 2) + '\n', 'application/json')
    status('已生成 layout.json。它只供建模脚本使用，工作台请导入 ZIP。')
  }
  byId('export').onclick = async () => {
    if (ratio == null || busy) return
    const k = ratio
    busy = true
    update()
    status('正在本机打包模型、相机与标牌…')
    try {
      if (!window.ScaleZip) await load('scale-zip.js')
      if (!window.stationArchive) await load('scale-base.js')
      const label = (width * k).toFixed(2) + ' × ' + (depth * k).toFixed(2) + ' m'
      const bytes = await window.ScaleZip.createCopy(window.stationArchive, k, label)
      save('Qinglan-' + (width * k).toFixed(2) + 'm-Editable.zip', bytes, 'application/zip')
      busy = false
      update()
      status('已生成 ' + label + ' 的工程副本。将 ZIP 直接导入工作台即可编辑。')
    } catch (error) {
      busy = false
      update()
      status('导出失败。' + error.message, true)
    }
  }
  select('ew')
})()
