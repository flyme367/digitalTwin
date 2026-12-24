import fs from 'node:fs'
import assert from 'node:assert/strict'

// These are approximate locations read by hand in the 1280 × 720 player.
// Several views show the same physical item from the reverse direction. Resolve
// the names back to the same model coordinates before evaluating each camera.
const observations = JSON.parse(fs.readFileSync(new URL('./observations.json', import.meta.url)))
export function summarizeErrors(checks) {
  assert(checks.length > 0, 'No landmarks to compare')
  const errors = checks.map((p) => p.errorPx).sort((a, b) => a - b)
  const middle = Math.floor(errors.length / 2)
  const medianPx = +(0.5 * (errors[middle] + errors[errors.length - 1 - middle])).toFixed(2)
  return { medianPx, maxPx: errors.at(-1) }
}

export function checkAngles(site, project, resolution) {
  const { parts, decks, separators, posts, eastLines, westLines, westIntake, perimeter } = site
  const [e1, e2, w] = separators
  const rear = (u) => u.front + u.span
  const post = (id) => {
    const [, [x, y], aim] = posts[id]
    return [x + Math.sign(aim[0] - x) * site.cameraArm, y, site.lensHeight + 0.79]
  }
  const points = {
    西北围墙: [perimeter[0], perimeter[3], 1.93],
    东区西北角: [decks.east[0], decks.east[3], 0.094],
    西区东北角: [decks.west[1], decks.west[3], 0.094],
    东区西南角: [decks.east[0], decks.east[2], 0.094],
    附楼墙脚: [3.6, 12.43, 0.094],
    附楼屋角: [3.6, 12.43, 4.73],
    屋面西南: [10.49, -3.15, 6.352],
    屋面东南: [30.44, -3.15, 6.352],
    屋面西北: [10.49, 5.32, 6.352],
    屋面东北: [30.44, 5.32, 6.352],
    站房左墙脚: [10.68, -2.96, 0.2],
    站房右墙脚: [30.25, -2.96, 0.2],
    东总管西端: [eastLines[0] - 1.29, -5.4, 0.83],
    东总管东端: [eastLines.at(-1) + 1.98, -5.4, 0.83],
    东南总管西端: [-5.77, -14.06, 0.83],
    东南总管东端: [3.49, -14.06, 0.83],
    东总管手轮: [-5.06, -5.4, 1.7],
    北辅管西端: [-17.69, 17.36, 0.8],
    J11平台: [-17.69, 17.36, 1.18],
    J12平台: [-16.46, 17.36, 1.18],
    机位4: post('cam04'),
    机位5: post('cam05'),
    机位4柱脚: [...posts.cam04[1], 0.11],
    西阀: parts.branch[1],
    西旁通阀: [w.x + w.offset, rear(w) - 1.049, 0.648],
    西进口弯: [-21.9, w.front + 2.595, -1.56],
    东1排放: [e1.x - 0.41, e1.front - e1.lead - 1.05, -0.98],
    东管南端: [-8.2, -14.943, -1.24],
    东2下接: [e2.x, rear(e2) + 1.62, -1.98],
    东1下接: [e1.x, rear(e1) + 1.62, -1.33],
    西下接: [w.x, rear(w) + 1.62, -1.78],
    西北转角1: [w.x, 11.89, -1.78],
    西北转角2: [-25.49, 11.89, -1.78],
    西北转角3: [-25.49, 19.366, -1.78],
  }
  for (const [i, u] of separators.entries()) {
    const name = ['东1', '东2', '西'][i]
    points[name + '端盖'] = [u.x, u.front - u.lead - 0.174, 0.824]
    points[name + '前弯'] = [u.x + u.offset / 2, u.front, u.top]
    points[name + '后弯'] = [u.x + u.offset / 2, rear(u), u.top]
  }
  eastLines.forEach((x, i) => {
    const name = 'J' + [1, 2, 3, 4, 10][i]
    points[name + '接管'] = [x, -5.4, 0.83]
    points[name + '平台'] = [x, 1.47, 1.18]
  })
  westLines.forEach((x, i) => {
    points['J' + (9 - i) + '平台'] = [x, parts.westBank[1][1], 1.18]
  })
  const { lines, vesselY, elbowY, crown, top } = westIntake
  lines.forEach((x, i) => {
    const name = '立罐' + (1 + i)
    points[name + '肩'] = [x, vesselY, crown]
    points[name + '弯'] = [x, elbowY, top]
    points[name + '顶'] = [x, (elbowY + vesselY) / 2, top]
  })
  return Object.entries(observations).map(([view, obs]) => {
    assert(Object.hasOwn(site.cameras, view), 'Unknown camera ' + view)
    assert(Number.isFinite(obs.seconds) && obs.seconds >= 0, 'Invalid timestamp for ' + view)
    const checks = Object.entries(obs.points).map(([name, observed]) => {
      const xyz = points[name]
      assert(xyz, 'Unknown landmark ' + name)
      assert(
        Array.isArray(observed) &&
          observed.length === 2 &&
          observed.every((v, i) => Number.isFinite(v) && v >= 0 && v < resolution[i]),
        'Invalid observation at ' + view + ' / ' + name,
      )
      const xy = project(view, xyz)
      const errorPx = Math.hypot(xy[0] - observed[0], xy[1] - observed[1])
      assert(Number.isFinite(errorPx), 'Invalid projection at ' + view + ' / ' + name)
      return { name, xyz, observed, projected: xy.map((n) => +n.toFixed(1)), errorPx: +errorPx.toFixed(2) }
    })
    return { view, seconds: obs.seconds, ...summarizeErrors(checks), checks }
  })
}
