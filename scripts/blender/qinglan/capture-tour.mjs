// Offline recording of the example's real 3D canvas. All presentation clock
// changes are scoped to a disposable local browser. The workbench and other tabs
// continue using their normal clocks. No frames are repeated or interpolated.
import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'
import fs from 'node:fs'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import assert from 'node:assert/strict'
const root = fileURLToPath(new URL('../../../', import.meta.url))
const { chromium } = createRequire(path.join(root, 'tests/e2e/package.json'))('playwright')
const docs = process.env.DOCS || path.join(root, 'test-results/qinglan-v2')
const { launchButtons, steps } = JSON.parse(fs.readFileSync(path.join(docs, 'assembly.json')))
const origin = new URL(process.env.ORIGIN || 'http://127.0.0.1:8080')
assert(['127.0.0.1', 'localhost', '[::1]'].includes(origin.hostname), 'Start a local workbench first.')
const ORIGIN = origin.origin
const seconds = Number(process.env.DURATION || Math.ceil(steps.at(-1).seconds + 2))
assert(Number.isFinite(seconds) && seconds > 0)
const width = 3840,
  height = 2160,
  fps = 30
const name = 'Qinglan-V2-4K'
const output = path.join(docs, name + '.h264')
async function record() {
  const browser = await chromium.launch({
    channel: 'chrome',
    headless: true,
    args: [
      '--no-first-run',
      '--no-default-browser-check',
      '--use-mock-keychain',
      '--enable-unsafe-webgpu',
      '--disable-background-timer-throttling',
      '--disable-renderer-backgrounding',
    ],
  })
  try {
    const ctx = await browser.newContext({
      viewport: { width: 1280, height: 720 },
      deviceScaleFactor: 1,
      acceptDownloads: true,
    })
    const page = await ctx.newPage()
    const errors = []
    page.on('pageerror', (err) => {
      console.error(err.message)
      errors.push(err.message)
    })
    page.on('console', (e) => {
      if (e.text().startsWith('pass') || e.type() === 'error') console.log(e.text().slice(0, 340))
    })
    await ctx.route('**/*', (r) => {
      const u = new URL(r.request().url())
      if (
        (u.origin === ORIGIN || u.protocol === 'blob:' || u.protocol === 'data:') &&
        ['GET', 'HEAD'].includes(r.request().method())
      )
        return r.continue()
      errors.push('external request ' + u.pathname)
      return r.abort()
    })
    await page.goto(ORIGIN + '/kits/gas-station-demo/hd.html?version=2&quality=4k', {
      waitUntil: 'domcontentloaded',
    })
    const scene = page.frameLocator('iframe')
    const readyCanvas = scene.locator('canvas.scene[data-engine]')
    await readyCanvas.waitFor({ timeout: 45000 })
    await scene.locator('.status-wrap[data-state=loading]').waitFor({ state: 'hidden', timeout: 42000 })
    await page.waitForTimeout(2350)
    const target = await readyCanvas.boundingBox()
    const click = async (x, y) => {
      await page.mouse.click(target.x + target.width * x, target.y + target.height * y)
      await page.mouse.move(50, 95)
    }
    console.log(
      'initialized',
      await readyCanvas.evaluate((c) => [c.width, c.height, c.dataset.engine]),
      target,
    )
    await click(...launchButtons[0])
    await page.waitForTimeout(500)
    const config = await readyCanvas.evaluate(
      async (c, { width, height, fps }) => {
        if (c.width !== width || c.height !== height) throw Error('Resolution mismatch')
        const coding = {
          width,
          height,
          codec: 'avc1.640033',
          avc: { format: 'annexb' },
          bitrate: 39800000,
          framerate: fps,
          latencyMode: 'realtime',
          hardwareAcceleration: 'prefer-hardware',
        }
        const support = await VideoEncoder.isConfigSupported(coding)
        if (!support.supported) throw Error('Unsupported encoder')
        // Rust reads Date.now() to advance camera poses. Timed board actions
        // schedule the next stop via setTimeout(). Move both clocks only after
        // the previous sample has been handed to the encoder.
        const origin = Date.now()
        let offset = 0,
          id = 0,
          stamp = 0
        const realSet = window.setTimeout.bind(window),
          realClear = window.clearTimeout.bind(window)
        const timers = new Map(),
          schedule = []
        Date.now = () => origin + Math.round(offset)
        window.setTimeout = (fn, delay, ...args) => {
          if (typeof fn !== 'function' || !(delay > 0)) return realSet(fn, delay, ...args)
          const token = --id
          timers.set(token, { task: () => fn(...args), due: stamp + delay })
          if (delay > 400) schedule.push([delay, Math.round(stamp + delay)])
          return token
        }
        window.clearTimeout = (t) => {
          if (!timers.delete(t)) realClear(t)
        }
        const raf = () => new Promise((resolve) => requestAnimationFrame(resolve))
        const advance = async (ms) => {
          offset = ms
          const pending = Array.from(timers)
            .filter(([t, x]) => x.due <= ms + 0.00001)
            .sort((a, b) => a[1].due - b[1].due)
          for (const [t, { task, due }] of pending) {
            if (!timers.delete(t)) continue
            stamp = due
            task()
            await Promise.resolve()
            await Promise.resolve()
          }
          stamp = ms
        }
        // Manual frame requests keep backpressure on the renderer. In particular
        // the translucent underground view can take several refreshes to submit.
        const track = c.captureStream(0).getVideoTracks()[0]
        const reader = new MediaStreamTrackProcessor({ track, maxBufferSize: 1 }).readable.getReader()
        const take = async () => {
          let timer
          try {
            const result = reader.read()
            track.requestFrame()
            const r = await Promise.race([
              result,
              new Promise((_, fail) => {
                timer = realSet(() => fail(Error('No submitted frame')), 6000)
              }),
            ])
            if (!r.value) throw Error('Stream ended')
            return r.value
          } finally {
            realClear(timer)
          }
        }
        const parts = []
        let fault,
          chunks = 0,
          bytes = 0
        const encoder = new VideoEncoder({
          output(chunk) {
            const buf = new Uint8Array(chunk.byteLength)
            chunk.copyTo(buf)
            parts.push(buf)
            bytes += buf.length
            chunks++
          },
          error(e) {
            fault = e
          },
        })
        encoder.configure(coding)
        window.runOutput = async (frames) => {
          try {
            const start = performance.now()
            for (let i = 0; i < 3; i++) {
              await raf()
              const f = await take()
              f.close()
            }
            for (let i = 0; i < frames; i++) {
              if (fault) throw fault
              await advance((i * 1000) / fps)
              const frame = await take()
              if (frame.displayWidth !== width || frame.displayHeight !== height)
                throw Error('Unexpected resolution')
              const ts = (i) => Math.round((i * 1e6) / fps)
              const copy = new VideoFrame(frame, { timestamp: ts(i), duration: ts(i + 1) - ts(i) })
              frame.close()
              encoder.encode(copy, { keyFrame: i % (fps * 2) === 0 })
              copy.close()
              if (encoder.encodeQueueSize > 4) await encoder.flush()
              if (i % (fps * 2) === 0)
                console.log(
                  'pass ' +
                    [
                      i,
                      chunks,
                      Math.round(bytes / 1000),
                      ((performance.now() - start) / 1000).toFixed(2),
                      JSON.stringify(schedule.at(-1)),
                    ].join(' '),
                )
            }
            await encoder.flush()
            if (fault) throw fault
            if (chunks !== frames) throw Error('Missing encoder output ' + chunks + '/' + frames)
            const href = URL.createObjectURL(new Blob(parts, { type: 'video/h264' }))
            const link = document.createElement('a')
            link.href = href
            link.download = 'tour.h264'
            link.click()
            return { schedule, chunks, bytes, elapsed: (performance.now() - start) / 1000 }
          } finally {
            reader.cancel().catch(() => {})
            track.stop()
            if (encoder.state !== 'closed') encoder.close()
          }
        }
        return support.config
      },
      { width, height, fps },
    )
    console.log('encoder', config)
    await click(...launchButtons[1])
    await page.waitForTimeout(390)
    const [dl, report] = await Promise.all([
      page.waitForEvent('download', { timeout: 1800000 }),
      readyCanvas.evaluate((c, n) => window.runOutput(n), Math.round(fps * seconds)),
    ])
    await dl.saveAs(output)
    assert.equal(report.bytes, fs.statSync(output).size)
    assert.deepEqual(errors, [])
    fs.writeFileSync(path.join(docs, 'capture.json'), JSON.stringify(report, null, 2))
    const actual = new Set(report.schedule.map((p) => p[1]))
    for (const step of steps.slice(1)) {
      if (step.seconds < seconds) assert(actual.has(Math.round(1000 * step.seconds)), 'Missed ' + step.view)
    }
    console.log(report)
  } finally {
    await browser.close()
  }
}

await record()
// Mux into a seekable MP4. The submitted H.264 stream is left intact.
const result = spawnSync(
  process.env.FFMPEG || 'ffmpeg',
  [
    '-hide_banner',
    '-loglevel',
    'error',
    '-y',
    '-fflags',
    '+genpts',
    '-r',
    String(fps),
    '-f',
    'h264',
    '-i',
    output,
    '-map',
    '0:v',
    '-c:v',
    'copy',
    '-movflags',
    '+faststart',
    '-metadata',
    'title=青岚燃气站 · 4K 视频巡航',
    path.join(docs, name + '.mp4'),
  ],
  { stdio: 'inherit' },
)
if (result.error) throw result.error
assert.equal(result.status, 0)
fs.unlinkSync(output)
