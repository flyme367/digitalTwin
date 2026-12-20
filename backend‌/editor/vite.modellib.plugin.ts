import fs from "node:fs"
import path from "node:path"
import type { Plugin } from "vite"

const VIRTUAL_MODELLIB_REFERENCE_ID = "virtual:modellib-reference"
const RESOLVED_VIRTUAL_MODELLIB_REFERENCE_ID = `\0${VIRTUAL_MODELLIB_REFERENCE_ID}`

function readModelLibReferenceSnapshot(
  referenceDir: string,
  watchFile?: (file: string) => void,
): {
  manifestModules: Record<string, unknown>
  configSchemaModules: Record<string, unknown>
} {
  const manifestModules: Record<string, unknown> = {}
  const configSchemaModules: Record<string, unknown> = {}
  if (!fs.existsSync(referenceDir)) {
    return { manifestModules, configSchemaModules }
  }

  for (const entry of fs.readdirSync(referenceDir, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue
    if (entry.name === "config") {
      const configDir = path.join(referenceDir, "config")
      for (const fileEntry of fs.readdirSync(configDir, { withFileTypes: true })) {
        if (!fileEntry.isFile() || !fileEntry.name.endsWith(".json")) continue
        const absFile = path.join(configDir, fileEntry.name)
        watchFile?.(absFile)
        try {
          configSchemaModules[`../../../kits/modellib/reference/config/${fileEntry.name}`] =
            JSON.parse(fs.readFileSync(absFile, "utf8"))
        } catch (err) {
          console.error(`[model-lib-reference] 解析配置文件失败: ${absFile}`, err)
        }
      }
      continue
    }

    const manifestPath = path.join(referenceDir, entry.name, "manifest.json")
    if (!fs.existsSync(manifestPath)) continue
    watchFile?.(manifestPath)
    try {
      manifestModules[`../../../kits/modellib/reference/${entry.name}/manifest.json`] =
        JSON.parse(fs.readFileSync(manifestPath, "utf8"))
    } catch (err) {
      console.error(`[model-lib-reference] 解析 manifest 失败: ${manifestPath}`, err)
    }
  }

  return { manifestModules, configSchemaModules }
}

export function modelLibReferencePlugin(kitsRoot: string): Plugin {
  const modelLibDir = path.join(kitsRoot, "modellib")
  const referenceDir = path.join(modelLibDir, "reference")

  return {
    name: "model-lib-reference",
    resolveId(id) {
      if (id === VIRTUAL_MODELLIB_REFERENCE_ID) {
        return RESOLVED_VIRTUAL_MODELLIB_REFERENCE_ID
      }
      return null
    },
    load(id) {
      if (id !== RESOLVED_VIRTUAL_MODELLIB_REFERENCE_ID) return null
      const { manifestModules, configSchemaModules } = readModelLibReferenceSnapshot(
        referenceDir,
        (file) => {
          this.addWatchFile(file)
        },
      )
      const rootManifestPath = path.join(modelLibDir, "manifest.json")
      if (fs.existsSync(rootManifestPath)) {
        this.addWatchFile(rootManifestPath)
        try {
          manifestModules["../../../kits/modellib/manifest.json"] = JSON.parse(
            fs.readFileSync(rootManifestPath, "utf8"),
          )
        } catch (err) {
          console.error(`[model-lib-reference] 解析根 manifest 失败: ${rootManifestPath}`, err)
        }
      }
      return [
        `export const manifestModules = ${JSON.stringify(manifestModules)};`,
        `export const configSchemaModules = ${JSON.stringify(configSchemaModules)};`,
      ].join("\n")
    },
    configureServer(server) {
      const watchTarget = fs.existsSync(modelLibDir)
        ? modelLibDir
        : referenceDir
      if (fs.existsSync(watchTarget)) {
        server.watcher.add(watchTarget)
      }
      const normalizedRefDir = path.resolve(referenceDir)
      const rootManifestResolved = path.resolve(modelLibDir, "manifest.json")
      const handleFsEvent = (changedPath: string) => {
        const resolved = path.resolve(changedPath)
        const rel = path.relative(normalizedRefDir, resolved)
        const isRootManifest = resolved === rootManifestResolved
        if (!isRootManifest && (rel.startsWith("..") || path.isAbsolute(rel))) return
        if (!resolved.endsWith(".json")) return

        const virtualMod = server.moduleGraph.getModuleById(
          RESOLVED_VIRTUAL_MODELLIB_REFERENCE_ID,
        )
        if (virtualMod) {
          server.moduleGraph.invalidateModule(virtualMod)
          for (const importer of virtualMod.importers) {
            server.moduleGraph.invalidateModule(importer)
          }
        }
        server.ws.send({ type: "full-reload", path: "*" })
      }
      server.watcher.on("add", handleFsEvent)
      server.watcher.on("change", handleFsEvent)
      server.watcher.on("unlink", handleFsEvent)
    },
  }
}
