import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { fileURLToPath } from "node:url"
import { createServer } from "vite"

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const editorRoot = path.resolve(__dirname, "..")
const repoRoot = path.resolve(editorRoot, "../..")
const testsDir = path.join(editorRoot, "src", "__tests__")

const rawFilters = process.argv.slice(2).filter((arg) => arg !== "--")
const allTestFiles = fs
  .readdirSync(testsDir)
  .filter((name) => name.endsWith(".test.ts"))
  .sort()

const selectedFiles =
  rawFilters.length > 0
    ? allTestFiles.filter((file) => rawFilters.some((filter) => file.includes(filter)))
    : allTestFiles

if (selectedFiles.length === 0) {
  console.error(`No matching test files found for filters: ${rawFilters.join(", ")}`)
  process.exit(1)
}

process.chdir(repoRoot)

const tempCacheDir = fs.mkdtempSync(path.join(os.tmpdir(), "digitaltwin-editor-vite-test-"))

// Keep tests isolated from node_modules/.vite so running `npm test` does not
// wipe or overwrite the running Vite dev server's pre-bundled deps cache.
const server = await createServer({
  root: editorRoot,
  configFile: path.join(editorRoot, "vite.config.ts"),
  cacheDir: tempCacheDir,
  server: { middlewareMode: true, hmr: false },
  appType: "custom",
  optimizeDeps: { noDiscovery: true },
  plugins: [
    {
      name: "disable-test-deps-optimizer",
      enforce: "post",
      configResolved(config) {
        config.optimizeDeps.noDiscovery = true
        config.optimizeDeps.include = []
        for (const env of Object.values(config.environments ?? {})) {
          env.optimizeDeps.noDiscovery = true
          env.optimizeDeps.include = []
        }
      },
    },
  ],
  logLevel: "error",
})

try {
  for (const file of selectedFiles) {
    await server.ssrLoadModule(`/src/__tests__/${file}`)
  }
} finally {
  await server.close()
  fs.rmSync(tempCacheDir, { recursive: true, force: true })
}
