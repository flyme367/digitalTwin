// Ratios and image-plane registration checks. No video frame or survey data is bundled.
import { checkAngles, summarizeErrors } from './check-points.mjs'
import assert from 'node:assert/strict'
import fs from 'node:fs'
const site = JSON.parse(
  fs.readFileSync(process.env.QINGLAN_LAYOUT || new URL('./layout.json', import.meta.url)),
)
const { metersPerUnit: scale, decks, perimeter, cameras } = site
const [west, east, south, north] = perimeter
const width = (east - west) * scale,
  depth = (north - south) * scale
const gap = Number(((decks.east[0] - decks.west[1]) * scale).toFixed(6))
assert(Number.isFinite(scale) && scale > 0 && width > 0 && depth > 0 && gap > 0)
for (const key of ['west', 'east']) {
  const [x0, x1, y0, y1] = decks[key]
  const lines = site[key + 'Lines']
  assert.equal(lines.length, 5)
  assert(x0 >= west && x1 <= east && y0 >= south && y1 <= north)
  assert(lines.every((x, i) => x > x0 && x < x1 && (!i || x > lines[i - 1])))
}
const report = { width, depth, area: width * depth, gap, referenceResolution: [1280, 720] }
// Project in Blender's Z-up reference units. Applying the same scale to camera and subject
// changes their metric dimensions, but cannot recover the scale from the image alone.
function imagePoint(camera, [x, y, z]) {
  const [[ox, oy, oz], [tx, ty, tz], vfov] = cameras[camera]
  const yaw = Math.atan2(ox - tx, ty - oy),
    pitch = Math.atan2(oz - tz, Math.hypot(ox - tx, oy - ty))
  const u = (x - ox) * Math.cos(yaw) + (y - oy) * Math.sin(yaw)
  const d = (y - oy) * Math.cos(yaw) - (x - ox) * Math.sin(yaw)
  const w = d * Math.cos(pitch) - (z - oz) * Math.sin(pitch)
  const v = d * Math.sin(pitch) + (z - oz) * Math.cos(pitch)
  assert(w > 0)
  const [sx, sy] = report.referenceResolution
  const f = sy / 2 / Math.tan((vfov * Math.PI) / 360)
  return [sx / 2 + (f * u) / w, sy / 2 - (f * v) / w]
}
// The landmarks also guided reconstruction. These checks catch drift, but
// cannot independently establish agreement with the station or the whole film.
const views = checkAngles(site, imagePoint, report.referenceResolution)
const opening = views.find((v) => v.view === 'home')
assert(opening, 'Missing opening composition')
for (const check of opening.checks) {
  assert(check.errorPx < 14, check.name + ' projection changed. Recheck opening composition.')
}
Object.assign(report, opening)
report.angles = views.filter((v) => v !== opening)
const all = views.flatMap(({ view, checks }) => checks.map(({ name, errorPx }) => ({ view, name, errorPx })))
const worst = all.reduce((a, b) => (a.errorPx > b.errorPx ? a : b))
report.summary = { views: views.length, observations: all.length, ...summarizeErrors(all), worst }
// Both plans need space above the reading table and below the heading.
for (const [view, limits, z] of [
  ['overview', perimeter, 0],
  ['network', [-34.15, 6.31, -17.86, 21], -1.9],
]) {
  const [left, right, front, back] = limits
  for (const u of [left, right])
    for (const v of [front, back]) {
      const [x, y] = imagePoint(view, [u, v, z])
      assert(x > 55 && x < 1170 && y > 58 && y < 552, view + ' clipped at ' + [x, y])
    }
}
if (process.env.DOCS) {
  fs.mkdirSync(process.env.DOCS, { recursive: true })
  fs.writeFileSync(process.env.DOCS + '/projection.json', JSON.stringify(report, null, 2) + '\n')
}
console.log('Model (m)', width, depth, 'aisle incl. planting', gap)
console.log('Opening', report.checks.length, 'median/max (px)', report.medianPx, report.maxPx)
console.log('All views (px)', report.summary)
