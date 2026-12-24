// Build an offline plan ruler and project copy tool alongside the ZIP and orthographic plan.
import fs from 'node:fs'
import path from 'node:path'
import { gzipSync } from 'node:zlib'
import { createRequire } from 'node:module'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { strict as assert } from 'node:assert'

const src = path.dirname(fileURLToPath(import.meta.url))
const editor = path.resolve(src, '../../../backend\u200c/editor')
const dir = process.env.DOCS || path.resolve(src, '../../../test-results/qinglan-v2')
const require = createRequire(path.join(editor, 'package.json'))
const { build } = await import(pathToFileURL(require.resolve('vite')).href)
const { modelLibReferencePlugin } = await import(
  pathToFileURL(path.join(editor, 'vite.modellib.plugin.ts')).href
)
const contents = (name) => fs.readFileSync(path.join(src, name), 'utf8')
const layout = JSON.parse(
  process.env.QINGLAN_LAYOUT ? fs.readFileSync(process.env.QINGLAN_LAYOUT) : contents('layout.json'),
)
const archive = fs.readFileSync(path.join(dir, 'Qinglan-V2-Editable.zip'))
const plan = fs.readFileSync(path.join(dir, 'plan-v2.png'))
assert.equal(plan.readUInt32BE(16), 3840)
assert.equal(plan.readUInt32BE(20), 2160)
const result = await build({
  root: editor,
  configFile: false,
  logLevel: 'warn',
  plugins: [modelLibReferencePlugin(path.resolve(editor, '../kits'))],
  resolve: {
    alias: { '@': path.join(editor, 'src'), fflate: require.resolve('fflate/browser') },
  },
  build: {
    target: 'es2022',
    write: false,
    lib: { entry: path.join(src, 'scale-zip.mjs'), name: 'ScaleZip', formats: ['iife'] },
    rolldownOptions: { output: { codeSplitting: false } },
  },
})
const outputs = [result].flat().flatMap((r) => r.output)
const chunks = outputs.filter((o) => o.type === 'chunk')
assert.equal(chunks.length, 1)
fs.writeFileSync(path.join(dir, 'scale-zip.js'), chunks[0].code)
const data = gzipSync(archive, { level: 6 }).toString('base64')
fs.writeFileSync(path.join(dir, 'scale-base.js'), 'window.stationArchive="' + data + '"\n')
const html = contents('scale.html')
  .replace('/* LAYOUT */', JSON.stringify(layout).replaceAll('<', '\\u003c'))
  .replace('/* RULER */', () => contents('scale-ruler.js'))
fs.writeFileSync(path.join(dir, 'Scale.html'), html)
console.log('Scale.html', 'compiler bytes', chunks[0].code.length, 'archive characters', data.length)
