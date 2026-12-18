import path from "node:path"
import { fileURLToPath, URL } from "node:url"
import { defineConfig } from "vite"
import { modelLibReferencePlugin } from "./vite.modellib.plugin.ts"

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const KITS_ROOT = path.resolve(__dirname, "../kits")

export default defineConfig({
  base: "./",
  plugins: [modelLibReferencePlugin(KITS_ROOT)],
  resolve: { alias: { "@": fileURLToPath(new URL("./src", import.meta.url)) } },
  build: {
    outDir: "../publish/dist",
    emptyOutDir: false,
    assetsInlineLimit: 0,
    rollupOptions: {
      preserveEntrySignatures: "strict",
      input: fileURLToPath(new URL("./src/charts/publishedBoard.ts", import.meta.url)),
      output: { entryFileNames: "charts.js", assetFileNames: "chart-assets/[name]-[hash][extname]" },
    },
  },
})
