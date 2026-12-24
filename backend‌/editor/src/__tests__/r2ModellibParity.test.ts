import assert from "node:assert/strict"
import fs from "node:fs"
import path from "node:path"
import { describe, it } from "node:test"
import {
  TWIN_3D_CATEGORY_TREE,
  TWIN_3D_PRESETS,
  getTwin3DSecondaryCategories,
} from "@/lib/twin3dCatalog"

interface RootManifestCategory {
  slug: string
  category: string
  subGroup: string
  manifestPath: string
  itemCount: number
}

interface RootManifestItem {
  id: string
  name: string
  slug: string
  glbUrl: string
  thumbUrl: string
}

interface RootManifest {
  version: string
  totalGlbs: number
  totalCategories: number
  categories: RootManifestCategory[]
  items: RootManifestItem[]
}

interface CategoryManifestItem {
  id: string
  name: string
  thumb?: string
  glbUrl?: string
}

interface CategoryManifest {
  slug: string
  category: string
  items: CategoryManifestItem[]
}

const editorRoot = path.resolve(import.meta.dirname, "../..")
const kitsModelLibDir = path.resolve(editorRoot, "../kits/modellib")
const kitsGlbDir = path.join(kitsModelLibDir, "glb")
const rootManifestPath = path.join(kitsModelLibDir, "manifest.json")

const EXPECTED_20_SLUGS = [
  "ai-samples",
  "vegetation",
  "buildings",
  "vehicles",
  "outdoor",
  "furniture",
  "equipment",
  "traffic",
  "people-animals",
  "environment",
  "samples",
  "sprites",
  "traffic-kit",
  "agri-kit",
  "industrial-kit",
  "interior-kit",
  "datacenter-kit",
  "medical-kit",
  "military-kit",
  "crops-kit",
] as const

function walkGlbFiles(dir: string): string[] {
  const results: string[] = []
  const stack: string[] = [dir]
  while (stack.length > 0) {
    const current = stack.pop()!
    for (const entry of fs.readdirSync(current, { withFileTypes: true })) {
      const fullPath = path.join(current, entry.name)
      if (entry.isDirectory()) {
        stack.push(fullPath)
      } else if (entry.isFile() && entry.name.toLowerCase().endsWith(".glb")) {
        results.push(fullPath)
      }
    }
  }
  return results.sort()
}

function resolveModelLibUrl(url: string, slugHint?: string): string {
  const trimmed = url.trim()
  if (trimmed.startsWith("/kits/modellib/")) {
    return path.join(kitsModelLibDir, trimmed.slice("/kits/modellib/".length))
  }
  if (trimmed.startsWith("/")) {
    return path.resolve(editorRoot, "../kits", trimmed.replace(/^\/kits\//, ""))
  }
  if (slugHint && !trimmed.includes("/")) {
    if (trimmed.toLowerCase().endsWith(".glb")) {
      return path.join(kitsGlbDir, slugHint, trimmed)
    }
    if (/\.(webp|png|jpg|jpeg)$/i.test(trimmed)) {
      return path.join(kitsModelLibDir, "thumbs", slugHint, trimmed)
    }
  }
  return path.join(kitsModelLibDir, trimmed)
}

describe("R2 3D ModelLib Manifest, 100% GLB Coverage & TWIN_3D_PRESETS Parity", () => {
  it("ships root manifest.json indexing 100% of GLB files under kits/modellib/glb with zero missing or orphaned assets", () => {
    assert.ok(fs.existsSync(rootManifestPath), `Missing root manifest: ${rootManifestPath}`)
    const rootManifest = JSON.parse(fs.readFileSync(rootManifestPath, "utf8")) as RootManifest

    assert.equal(rootManifest.totalCategories, 20, "Root manifest must cover all 20 modellib slugs")
    assert.equal(rootManifest.categories.length, 20)
    assert.deepEqual(
      rootManifest.categories.map((c) => c.slug).sort(),
      [...EXPECTED_20_SLUGS].sort(),
    )

    const diskGlbs = walkGlbFiles(kitsGlbDir).map((abs) =>
      path.relative(kitsModelLibDir, abs).split(path.sep).join("/"),
    )
    assert.ok(diskGlbs.length >= 881, `Expected >= 881 GLB files on disk, found ${diskGlbs.length}`)

    const manifestGlbs = rootManifest.items.map((item) =>
      item.glbUrl.replace(/^\/kits\/modellib\//, ""),
    )
    const diskSet = new Set(diskGlbs)
    const manifestSet = new Set(manifestGlbs)

    const missingFromManifest = diskGlbs.filter((rel) => !manifestSet.has(rel))
    const orphanedInManifest = manifestGlbs.filter((rel) => !diskSet.has(rel))

    assert.deepEqual(
      missingFromManifest,
      [],
      `Disk GLBs missing from root manifest.json: ${missingFromManifest.slice(0, 10).join(", ")}`,
    )
    assert.deepEqual(
      orphanedInManifest,
      [],
      `Root manifest.json references missing GLBs: ${orphanedInManifest.slice(0, 10).join(", ")}`,
    )
    assert.equal(rootManifest.totalGlbs, diskGlbs.length)

    for (const item of rootManifest.items) {
      const thumbAbs = resolveModelLibUrl(item.thumbUrl)
      assert.ok(
        fs.existsSync(thumbAbs),
        `Root manifest thumb missing on disk for ${item.slug}/${item.id}: ${thumbAbs}`,
      )
      assert.ok(fs.statSync(thumbAbs).size > 0, `Thumb is 0 bytes: ${thumbAbs}`)
    }
  })

  it("provides valid reference/<slug>/manifest.json files for all 20 modellib slugs", () => {
    for (const slug of EXPECTED_20_SLUGS) {
      const refManifestPath = path.join(kitsModelLibDir, "reference", slug, "manifest.json")
      assert.ok(fs.existsSync(refManifestPath), `Missing reference manifest: ${refManifestPath}`)
      const parsed = JSON.parse(fs.readFileSync(refManifestPath, "utf8")) as CategoryManifest
      assert.equal(parsed.slug, slug)
      assert.ok(Array.isArray(parsed.items) && parsed.items.length > 0, `${slug} manifest has no items`)
      for (const item of parsed.items) {
        if (item.glbUrl) {
          const glbAbs = resolveModelLibUrl(item.glbUrl, slug)
          assert.ok(fs.existsSync(glbAbs), `Missing GLB for ${slug}/${item.id}: ${glbAbs}`)
        }
        if (item.thumb) {
          const thumbAbs = resolveModelLibUrl(item.thumb, slug)
          assert.ok(fs.existsSync(thumbAbs), `Missing thumb for ${slug}/${item.id}: ${thumbAbs}`)
        }
      }
    }
  })

  it("maintains TWIN_3D_PRESETS model >= 969, vegetation === 52 (3 free + 49 VIP), 26 model subcategories, and valid GLB + thumb files", () => {
    const modelPresets = TWIN_3D_PRESETS.filter((p) => p.twinCategory === "model")
    assert.ok(
      modelPresets.length >= 969,
      `Expected TWIN_3D_PRESETS model count >= 969, got ${modelPresets.length}`,
    )

    const modelSubcategories = getTwin3DSecondaryCategories("model")
    assert.equal(modelSubcategories.length, 26, "Expected 26 model secondary categories with the station library")
    assert.equal(TWIN_3D_CATEGORY_TREE.model.length, 26)

    const vegPresets = modelPresets.filter((p) => p.subCategory === "植被")
    assert.equal(vegPresets.length, 52, "Expected exact 52 vegetation presets")
    assert.equal(
      vegPresets.filter((p) => p.nodeProps?.vipBadge !== true).length,
      3,
      "Expected 3 free vegetation presets",
    )
    assert.equal(
      vegPresets.filter((p) => p.nodeProps?.vipBadge === true).length,
      49,
      "Expected 49 VIP vegetation presets",
    )

    const presetGlbSet = new Set<string>()
    for (const preset of modelPresets) {
      if (typeof preset.assetUrl === "string" && preset.assetUrl.startsWith("/kits/modellib/glb/")) {
        const glbAbs = resolveModelLibUrl(preset.assetUrl)
        assert.ok(fs.existsSync(glbAbs), `Missing preset GLB on disk for ${preset.id}: ${glbAbs}`)
        assert.ok(fs.statSync(glbAbs).size > 256, `Preset GLB too small: ${glbAbs}`)
        presetGlbSet.add(preset.assetUrl.slice("/kits/modellib/".length))
      }
      if (typeof preset.thumbnailUrl === "string" && preset.thumbnailUrl.startsWith("/kits/")) {
        const thumbAbs = resolveModelLibUrl(preset.thumbnailUrl)
        assert.ok(
          fs.existsSync(thumbAbs),
          `Missing preset thumb on disk for ${preset.id}: ${thumbAbs}`,
        )
        assert.ok(fs.statSync(thumbAbs).size > 0, `Preset thumb empty: ${thumbAbs}`)
      }
    }

    const diskGlbs = walkGlbFiles(kitsGlbDir).map((abs) =>
      path.relative(kitsModelLibDir, abs).split(path.sep).join("/"),
    )
    const unreferencedGlbs = diskGlbs.filter((rel) => !presetGlbSet.has(rel))
    assert.deepEqual(
      unreferencedGlbs,
      [],
      `Disk GLBs not referenced by TWIN_3D_PRESETS: ${unreferencedGlbs.slice(0, 10).join(", ")}`,
    )
  })
})
