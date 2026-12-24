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
      output: {
        entryFileNames: "charts.js",
        assetFileNames: "chart-assets/[name]-[hash][extname]",
        codeSplitting: {
          groups: [
            {
              name: "vendor-flatbuffers-catalog",
              priority: 30,
              test: /(node_modules[\\/]flatbuffers[\\/]|src[\\/]lib[\\/]generated[\\/](project-catalog|data-feed)[\\/])/,
            },
            {
              name: "vendor-flatbuffers-runtime",
              priority: 29,
              test: /(src[\\/]lib[\\/]generated[\\/](canvas-document|canvas-event|published-project|workspace-scene)[\\/]|src[\\/](charts|controls|media|kits)[\\/]protocol[\\/])/,
            },
            {
              name: "runtime-map3d",
              priority: 25,
              test: /src[\\/]lib[\\/](twinMap3dAuthoring|twin3dMapCatalogData)\.ts/,
            },
            {
              name: "runtime-data",
              priority: 24,
              test: /(src[\\/]lib[\\/]data[\\/]|src[\\/]lib[\\/](dataEngine|dataFeedWire|optionRoleRuntime)\.ts)/,
            },
            {
              name: "runtime-media",
              priority: 23,
              test: /src[\\/]media[\\/]/,
            },
            {
              name: "runtime-kits",
              priority: 22,
              test: /src[\\/]kits[\\/]/,
            },
            {
              name: "runtime-charts-wire",
              priority: 21,
              test: /(src[\\/]charts[\\/]wire\.ts|src[\\/]vendor[\\/]data-wind[\\/]data[\\/])/,
            },
            {
              name: "runtime-twin3d",
              priority: 20,
              test: /src[\\/]lib[\\/](twinRenderer|twinSceneWire|twinDataBinding|twinSceneMigration|twinFxSceneAuthoring|twinModelAuthoring|twinSurfaceAuthoring)\.ts/,
            },
          ],
        },
      },
    },
  },
})
