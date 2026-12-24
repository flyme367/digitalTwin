import { fileURLToPath, URL } from "node:url"
import { defineConfig } from "vite"

export default defineConfig({
  base: "./",
  publicDir: false,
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
