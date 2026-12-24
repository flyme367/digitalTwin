import fs from "node:fs"
import path from "node:path"
import { fileURLToPath, URL } from "node:url"
import { defineConfig, type Plugin } from "vite"
import react from "@vitejs/plugin-react"
import tailwindcss from "@tailwindcss/vite"
import { modelLibReferencePlugin } from "./vite.modellib.plugin.ts"

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const KITS_ROOT = path.resolve(__dirname, "../kits")

const KIT_MIME_TYPES: Record<string, string> = {
  ".webp": "image/webp",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".svg": "image/svg+xml",
  ".json": "application/json; charset=utf-8",
  ".geojson": "application/geo+json; charset=utf-8",
  ".mp4": "video/mp4",
  ".webm": "video/webm",
  ".glb": "model/gltf-binary",
  ".gltf": "model/gltf+json",
  ".bin": "application/octet-stream",
  ".obj": "model/obj",
  ".stl": "model/stl",
  ".ply": "model/ply",
  ".splat": "application/octet-stream",
  ".b3dm": "application/octet-stream",
  ".pnts": "application/octet-stream",
  ".i3dm": "application/octet-stream",
  ".cmpt": "application/octet-stream",
  ".hdr": "image/vnd.radiance",
  ".ktx2": "image/ktx2",
  ".3dl": "text/plain; charset=utf-8",
  ".cube": "text/plain; charset=utf-8",
  ".obj3": "model/gltf-binary",
}

function parseByteRange(
  rangeHeader: string,
  size: number,
): { start: number; end: number } | null {
  const match = /^bytes=(\d*)-(\d*)$/.exec(rangeHeader.trim())
  if (!match) return null
  const [, startText, endText] = match
  if (startText === "" && endText === "") return null
  if (size <= 0) return null

  let start: number
  let end: number
  if (startText === "") {
    const suffix = Number(endText)
    if (!Number.isFinite(suffix) || suffix <= 0) return null
    start = Math.max(0, size - suffix)
    end = size - 1
  } else {
    start = Number(startText)
    end = endText === "" ? size - 1 : Math.min(Number(endText), size - 1)
  }

  if (
    !Number.isFinite(start) ||
    !Number.isFinite(end) ||
    start < 0 ||
    start >= size ||
    start > end
  ) {
    return null
  }
  return { start, end }
}

function serveKitsPlugin(): Plugin {
  return {
    name: "serve-kits",
    configureServer(server) {
      server.middlewares.use((req, res, next) => {
        const rawUrl = req.url ?? ""
        const rawPath = rawUrl.split("?")[0] ?? ""
        if (!rawPath.startsWith("/kits/")) {
          next()
          return
        }
        res.setHeader("Access-Control-Allow-Origin", "*")
        res.setHeader("Access-Control-Allow-Methods", "GET, HEAD, OPTIONS")
        res.setHeader("Access-Control-Allow-Headers", "Range")
        res.setHeader(
          "Access-Control-Expose-Headers",
          "Content-Range, Content-Length, Accept-Ranges",
        )
        if (req.method === "OPTIONS") {
          res.statusCode = 204
          res.end()
          return
        }
        if (req.method !== "GET" && req.method !== "HEAD") {
          next()
          return
        }

        let decodedPath: string
        try {
          decodedPath = decodeURIComponent(rawPath.slice("/kits/".length))
        } catch {
          res.statusCode = 400
          res.end("Bad Request")
          return
        }

        if (!decodedPath || decodedPath.includes("\0") || path.isAbsolute(decodedPath)) {
          res.statusCode = 403
          res.end("Forbidden")
          return
        }

        const resolved = path.resolve(KITS_ROOT, decodedPath)
        const relative = path.relative(KITS_ROOT, resolved)
        if (!relative || relative.startsWith("..") || path.isAbsolute(relative)) {
          res.statusCode = 403
          res.end("Forbidden")
          return
        }

        let realKitsRoot: string
        let realTarget: string
        let stat: fs.Stats
        try {
          realKitsRoot = fs.realpathSync(KITS_ROOT)
          realTarget = fs.realpathSync(resolved)
          const realRel = path.relative(realKitsRoot, realTarget)
          if (!realRel || realRel.startsWith("..") || path.isAbsolute(realRel)) {
            res.statusCode = 403
            res.end("Forbidden")
            return
          }
          stat = fs.statSync(realTarget)
        } catch {
          res.statusCode = 404
          res.end("Not Found")
          return
        }

        if (!stat.isFile()) {
          res.statusCode = 404
          res.end("Not Found")
          return
        }

        const ext = path.extname(realTarget).toLowerCase()
        const contentType = KIT_MIME_TYPES[ext] ?? "application/octet-stream"
        res.setHeader("Content-Type", contentType)
        res.setHeader("Accept-Ranges", "bytes")

        const rangeHeader = req.headers.range
        if (typeof rangeHeader === "string" && rangeHeader.length > 0) {
          const parsed = parseByteRange(rangeHeader, stat.size)
          if (!parsed) {
            res.statusCode = 416
            res.setHeader("Content-Range", `bytes */${stat.size}`)
            res.end()
            return
          }
          res.statusCode = 206
          res.setHeader("Content-Range", `bytes ${parsed.start}-${parsed.end}/${stat.size}`)
          res.setHeader("Content-Length", String(parsed.end - parsed.start + 1))
          if (req.method === "HEAD") {
            res.end()
            return
          }
          const stream = fs.createReadStream(realTarget, {
            start: parsed.start,
            end: parsed.end,
          })
          stream.on("error", () => {
            if (!res.headersSent) {
              res.statusCode = 500
            }
            res.end()
          })
          stream.pipe(res)
          return
        }

        res.statusCode = 200
        res.setHeader("Content-Length", String(stat.size))
        if (req.method === "HEAD") {
          res.end()
          return
        }
        const stream = fs.createReadStream(realTarget)
        stream.on("error", () => {
          if (!res.headersSent) {
            res.statusCode = 500
          }
          res.end()
        })
        stream.pipe(res)
      })
    },
  }
}

export default defineConfig({
  plugins: [react(), tailwindcss(), serveKitsPlugin(), modelLibReferencePlugin(KITS_ROOT)],
  resolve: {
    alias: {
      "@": fileURLToPath(new URL("./src", import.meta.url)),
    },
    dedupe: ["react", "react-dom"],
  },
  build: {
    rolldownOptions: {
      output: {
        codeSplitting: {
          includeDependenciesRecursively: false,
          groups: [
            {
              name: "vendor-react",
              priority: 40,
              test: /node_modules[\\/](react|react-dom|scheduler)[\\/]/,
            },
            {
              name: "vendor-radix",
              priority: 35,
              test: /node_modules[\\/](radix-ui|@radix-ui|@floating-ui|aria-hidden|react-remove-scroll|react-remove-scroll-bar|react-style-singleton|use-callback-ref|use-sidecar|detect-node-es|get-nonce|tslib)[\\/]/,
            },
            {
              name: "vendor-lucide",
              priority: 30,
              test: /node_modules[\\/]lucide-react[\\/]/,
            },
            {
              name: "vendor-codemirror",
              priority: 30,
              test: /node_modules[\\/](@codemirror|@lezer|@marijn|crelt|style-mod|w3c-keyname)[\\/]/,
            },
            {
              name: "vendor-flatbuffers",
              priority: 25,
              test: /(src[\\/]lib[\\/]generated[\\/](canvas-document|canvas-event|published-project|workspace-scene)[\\/]|src[\\/](charts|controls|media|kits)[\\/]protocol[\\/])/,
            },
            {
              name: "vendor-flatbuffers-catalog",
              priority: 26,
              test: /(node_modules[\\/]flatbuffers[\\/]|src[\\/]lib[\\/]generated[\\/](project-catalog|data-feed)[\\/])/,
            },
            {
              name: "data-modellib-reference",
              priority: 28,
              test: /virtual:modellib-reference/,
            },
            {
              name: "data-twin3d-catalogs",
              priority: 25,
              test: /src[\\/]lib[\\/](twin3dMaterialCatalogData|twin3dModelLibCatalog|twin3dPlottingCatalogData|twin3dCatalog|twinStationAssets|twinStationGeometry)\.ts/,
            },
          ],
        },
      },
    },
  },
  server: {
    host: "127.0.0.1",
    fs: {
      allow: [__dirname, KITS_ROOT, path.resolve(__dirname, "..")],
    },
    proxy: {
      "/api": "http://127.0.0.1:8080",
      "/publish": "http://127.0.0.1:8080",
    },
  },
})
