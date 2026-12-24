import path from "node:path"
import { fileURLToPath, URL } from "node:url"
import { defineConfig } from "vite"

const __dirname = path.dirname(fileURLToPath(import.meta.url))

export default defineConfig({
  base: "./",
  publicDir: false,
  resolve: { alias: { "@": fileURLToPath(new URL("./src", import.meta.url)) } },
  build: {
    outDir: path.resolve(__dirname, "../publish/dist"),
    emptyOutDir: false,
    assetsInlineLimit: 0,
    rollupOptions: {
      preserveEntrySignatures: "strict",
      input: fileURLToPath(new URL("./src/charts/publishRealtime.ts", import.meta.url)),
      output: { entryFileNames: "realtime.js", assetFileNames: "chart-assets/[name]-[hash][extname]" },
    },
  },
})
