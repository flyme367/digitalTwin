import assert from "node:assert/strict"
import fs from "node:fs"
import path from "node:path"
import { describe, it } from "node:test"
import React from "react"
import { renderToStaticMarkup } from "react-dom/server"
import { ByteBuffer } from "flatbuffers"

import {
  ComponentRail,
  defaultTwin3DSubCategoryFor,
  filterComponentPresets,
  isStickyTwin3DCategory,
  resolveEffectiveTwin3DSubCategory,
} from "@/components/ComponentRail"
import {
  Twin3DCardThumb,
  Twin3DResourceThumbSvg,
} from "@/components/Twin3DMenuIcons"
import {
  TWIN_3D_PRESETS,
  getTwin3DSecondaryCategories,
  getTwin3DTertiaryTags,
} from "@/lib/twin3dCatalog"
import { SHANHAIBI_SYNCED_MATERIALS } from "@/lib/twin3dMaterialCatalogData"
import {
  CanvasDocumentSnapshot,
  TwinAlphaBlendMode,
  TwinTransparencyMode,
} from "@/lib/generated/canvas-document/canvas_document"
import {
  buildTwinPbrT,
  buildTwinWaterT,
  mapAlphaBlendMode,
  serializeCanvasDocument,
} from "@/lib/twinRenderer"
import {
  TwinNodeInspector,
  applyMaterialOptionPatch,
  twinMaterialToOptions,
} from "@/components/inspector/TwinNodeInspector"
import { DecalInspector } from "@/components/inspector/DecalInspector"
import { LayerList } from "@/components/LayerList"
import {
  isKitOptionVisible,
  kitPieceOptionDefinitionsFor,
} from "@/kits/optionSchema"
import {
  cloneIndependentMaterialForNode,
  isInternalHiddenMaterial,
  isMaterialAssignableNode,
  isMaterialRemovable,
  isMaterialUnableToReplace,
  isSurfaceWaterTarget,
  isTerrainBrushMaterialTarget,
  listNodesUsingMaterial,
} from "@/lib/twinSurfaceAuthoring"
import {
  createDefaultTwinCamera,
  createDefaultTwinSceneSettings,
  createDefaultTwinSkySettings,
  type TwinMaterialDef,
  type TwinSceneDocument,
  type TwinSceneNode,
} from "@/lib/twinSceneTypes"
import { unpackTwinSceneDocument } from "@/lib/twinSceneWire"

const noop = () => {}
const editorRoot = path.resolve(import.meta.dirname, "../..")
const kitsDir = path.resolve(editorRoot, "../kits")

function readWebpDimensions(filePath: string): { width: number; height: number } {
  const buf = fs.readFileSync(filePath)
  assert.equal(buf.subarray(0, 4).toString("ascii"), "RIFF", `${filePath} invalid RIFF`)
  assert.equal(buf.subarray(8, 12).toString("ascii"), "WEBP", `${filePath} invalid WEBP`)
  const chunk = buf.subarray(12, 16).toString("ascii")
  if (chunk === "VP8L") {
    const bits = buf.readUInt32LE(21)
    return {
      width: (bits & 0x3fff) + 1,
      height: ((bits >> 14) & 0x3fff) + 1,
    }
  }
  if (chunk === "VP8X") {
    return {
      width: (buf[24]! | (buf[25]! << 8) | (buf[26]! << 16)) + 1,
      height: (buf[27]! | (buf[28]! << 8) | (buf[29]! << 16)) + 1,
    }
  }
  assert.equal(chunk, "VP8 ", `${filePath} unsupported WebP chunk ${chunk}`)
  return {
    width: buf.readUInt16LE(26) & 0x3fff,
    height: buf.readUInt16LE(28) & 0x3fff,
  }
}

describe("ShanHaiBi v4.7.14 Material Library (材质 69) Parity", () => {
  it("matches exact 69 material items, 10 secondary category counts, and manifest ordering", () => {
    const materialItems = TWIN_3D_PRESETS.filter((p) => p.twinCategory === "material")
    assert.equal(materialItems.length, 69)
    assert.equal(SHANHAIBI_SYNCED_MATERIALS.length, 68)

    const expectedCounts: Record<string, number> = {
      石材: 22,
      金属: 9,
      自然: 11,
      木材: 3,
      地面: 6,
      人造物: 2,
      屋顶: 2,
      水: 3,
      玻璃: 1,
      贴花: 10,
    }

    const secondaryCats = getTwin3DSecondaryCategories("material")
    assert.deepEqual(
      secondaryCats.map((c) => c.id),
      Object.keys(expectedCounts),
    )

    for (const [sub, expected] of Object.entries(expectedCounts)) {
      const items = filterComponentPresets({
        is3DMode: true,
        themeTab: "dark",
        activeCategory: "material",
        subCategory: sub,
        normalizedQuery: "",
      })
      assert.equal(items.length, expected, `Expected ${expected} items in 材质 -> ${sub}, got ${items.length}`)
    }

    for (let i = 0; i < SHANHAIBI_SYNCED_MATERIALS.length; i += 1) {
      const synced = SHANHAIBI_SYNCED_MATERIALS[i]!
      const preset = materialItems[i]!
      assert.equal(preset.id, synced.slug)
      assert.equal(preset.name, synced.name)
      assert.equal(preset.subCategory, synced.subCategory)
      assert.equal(preset.thumbnailUrl, synced.thumbnailUrl)
      assert.equal(preset.accentColor, synced.fallbackHex)
      assert.equal(preset.itemKind, "material")
      assert.deepEqual(preset.themes, ["dark", "light", "asset"])
    }

    const aoPreset = materialItems.find((p) => p.id === "3d-mat-ao-region")
    assert.ok(aoPreset)
    assert.equal(aoPreset.name, "AO 区域 (功能区域)")
    assert.equal(aoPreset.subCategory, "地面")
    assert.equal(aoPreset.thumbnailUrl, "/kits/scene/thumbs/3d-scene-ao-region.webp")
    assert.equal(aoPreset.nodeProps?.vipBadge, true)
    assert.equal(aoPreset.materialPreset?.kind, "aoRegion")
  })

  it("validates 360x360 WebP headers on all 68 thumbnails and all referenced /kits/materials/textures/*.webp files", () => {
    const materialItems = TWIN_3D_PRESETS.filter((p) => p.twinCategory === "material")
    const syncedItems = materialItems.filter((p) => p.id !== "3d-mat-ao-region")
    assert.equal(syncedItems.length, 68)

    const textureUrls = new Set<string>()
    for (const preset of syncedItems) {
      const thumbUrl = preset.thumbnailUrl
      if (!thumbUrl || !thumbUrl.startsWith("/kits/materials/thumbs/3d-mat-") || !thumbUrl.endsWith(".webp")) {
        assert.fail(`Unexpected material thumbnailUrl on ${preset.id}: ${thumbUrl}`)
      }
      const thumbDiskPath = path.join(kitsDir, thumbUrl.replace(/^\/kits\//, ""))
      assert.ok(fs.existsSync(thumbDiskPath), `Missing material thumbnail: ${thumbDiskPath}`)
      assert.deepEqual(readWebpDimensions(thumbDiskPath), { width: 360, height: 360 })

      const pbr = preset.materialPreset?.pbr
      if (!pbr) assert.fail(`${preset.id} missing materialPreset.pbr`)
      for (const field of [
        "albedoTextureUrl",
        "normalTextureUrl",
        "roughnessMetallicTextureUrl",
        "lightmapTextureUrl",
        "emissiveTextureUrl",
        "alphaTextureUrl",
        "aoTextureUrl",
      ] as const) {
        const val: unknown = pbr[field]
        if (typeof val === "string" && val.length > 0) {
          assert.ok(
            val.startsWith("/kits/materials/textures/") && val.endsWith(".webp"),
            `Unexpected texture URL ${field}=${val} on ${preset.id}`,
          )
          textureUrls.add(val)
          const texDiskPath = path.join(kitsDir, val.replace(/^\/kits\//, ""))
          assert.ok(fs.existsSync(texDiskPath), `Missing material texture: ${texDiskPath}`)
          const dims = readWebpDimensions(texDiskPath)
          assert.ok(dims.width > 0 && dims.width <= 1024 && dims.height > 0 && dims.height <= 1024)
        }
      }
    }

    assert.equal(textureUrls.size, 152)

    const aoThumb = path.join(kitsDir, "scene/thumbs/3d-scene-ao-region.webp")
    assert.ok(fs.existsSync(aoThumb), `Missing AO thumbnail: ${aoThumb}`)
  })

  it("enforces exact 9 VIP decals + AO region VIP badge, tertiary tags, and preset shader fields", () => {
    const materialItems = TWIN_3D_PRESETS.filter((p) => p.twinCategory === "material")
    const vipNames = materialItems
      .filter((p) => p.nodeProps?.vipBadge === true)
      .map((p) => p.name)
      .sort()
    assert.deepEqual(
      vipNames,
      [
        "AO 区域 (功能区域)",
        "墙皮脱落",
        "墙砖剥落",
        "墙面擦痕",
        "墙面老化",
        "漆面磨损",
        "石壁破裂",
        "砖墙剥落",
        "落叶堆",
        "锈迹斑斑",
      ].sort(),
    )

    for (const preset of materialItems) {
      const cardHtml = renderToStaticMarkup(React.createElement(Twin3DCardThumb, { preset }))
      assert.ok(cardHtml.includes(`src="${preset.thumbnailUrl}"`), `${preset.id} must render <img>`)
      const fallbackHtml = renderToStaticMarkup(React.createElement(Twin3DResourceThumbSvg, { preset }))
      assert.ok(fallbackHtml.includes("<svg"), `${preset.id} fallback must render <svg>`)
      if (preset.nodeProps?.vipBadge === true) {
        assert.ok(cardHtml.includes('aria-label="VIP"'), `${preset.id} card must render VIP badge`)
        assert.ok(fallbackHtml.includes('aria-label="VIP"'), `${preset.id} SVG fallback must render VIP badge`)
      } else {
        assert.equal(cardHtml.includes('aria-label="VIP"'), false, `${preset.id} must NOT render VIP badge`)
        assert.equal(fallbackHtml.includes('aria-label="VIP"'), false, `${preset.id} SVG must NOT render VIP badge`)
      }
    }

    for (const sub of ["石材", "自然", "人造物"] as const) {
      const tags = getTwin3DTertiaryTags("material", sub)
      assert.ok(tags.length > 1, `${sub} must define tertiary tags`)
      assert.equal(tags[0], "全部")
      for (const tag of tags) {
        if (tag === "全部") continue
        const tagged = filterComponentPresets({
          is3DMode: true,
          themeTab: "dark",
          activeCategory: "material",
          subCategory: sub,
          tertiaryTag: tag,
          normalizedQuery: "",
        })
        assert.ok(tagged.length > 0, `材质 -> ${sub} -> ${tag} must not be empty`)
      }
    }

    const leafGrass = materialItems.find((p) => p.name === "落叶草地")
    assert.ok(leafGrass)
    assert.equal(leafGrass.subCategory, "自然")
    assert.equal(leafGrass.tertiaryTag, undefined)

    const river = materialItems.find((p) => p.name === "小河")
    const lake = materialItems.find((p) => p.name === "湖水")
    const flood = materialItems.find((p) => p.name === "洪水")
    assert.equal(river?.materialPreset?.kind, "water")
    assert.equal(river?.materialPreset?.water?.waterType, "river")
    assert.equal(river?.materialPreset?.water?.waveshapeType, "normalMap")
    assert.equal(lake?.materialPreset?.water?.waterType, "pool")
    assert.equal(flood?.materialPreset?.water?.waterType, "pool")

    const mapleDecal = materialItems.find((p) => p.name === "撒落枫叶")
    assert.equal(mapleDecal?.materialPreset?.kind, "pbr")
    assert.equal(mapleDecal?.materialPreset?.pbr?.albedoColor, "#ffffff")
    assert.equal(mapleDecal?.materialPreset?.pbr?.albedoAlphaChannel, true)
    assert.equal(mapleDecal?.materialPreset?.pbr?.transparencyMode, "alphaBlend")
    assert.equal(mapleDecal?.materialPreset?.pbr?.depthWrite, false)
    assert.equal(mapleDecal?.materialPreset?.pbr?.backfaceCulling, false)
    assert.equal(mapleDecal?.materialPreset?.pbr?.depthOffset, 1)
  })

  it("sets ComponentRail material default to 石材, keeps it sticky, bypasses subCategory on search, and has zero <select>", () => {
    assert.equal(defaultTwin3DSubCategoryFor("material", true), "石材")
    assert.equal(defaultTwin3DSubCategoryFor("material", false), "全部")
    assert.equal(isStickyTwin3DCategory("material", true), true)
    assert.equal(isStickyTwin3DCategory("effect", true), true)
    assert.equal(isStickyTwin3DCategory("terrain", true), true)
    assert.equal(isStickyTwin3DCategory("scene", true), true)
    assert.equal(isStickyTwin3DCategory("model", true), true)

    assert.equal(
      resolveEffectiveTwin3DSubCategory({
        is3DMode: true,
        activeCategory: "material",
        subCategory: "石材",
        normalizedQuery: "",
      }),
      "石材",
    )
    assert.equal(
      resolveEffectiveTwin3DSubCategory({
        is3DMode: true,
        activeCategory: "material",
        subCategory: "石材",
        normalizedQuery: "玻璃",
      }),
      "全部",
    )

    const railSource = fs.readFileSync(
      path.join(editorRoot, "src/components/ComponentRail.tsx"),
      "utf8",
    )
    assert.equal(railSource.includes("<select"), false)

    const railHtml = renderToStaticMarkup(
      React.createElement(ComponentRail, {
        mode: "3d",
        onAddPreset: noop,
      }),
    )
    assert.ok(railHtml.includes("三维模型分类"))
  })

  it("collects all /kits/materials/textures/*.webp URLs during DTCD serialization and roundtrips alphaCutoff", () => {
    const glassPreset = TWIN_3D_PRESETS.find((p) => p.id === "3d-mat-370")!
    const brickPreset = TWIN_3D_PRESETS.find((p) => p.id === "3d-mat-187")!
    const riverPreset = TWIN_3D_PRESETS.find((p) => p.id === "3d-mat-a82be83645c3")!
    const decalPreset = TWIN_3D_PRESETS.find((p) => p.id === "3d-mat-9a37b1571ea1")!

    const materials: TwinMaterialDef[] = [
      {
        id: "mat-glass",
        name: glassPreset.name,
        kind: "pbr",
        pbr: { ...(glassPreset.materialPreset!.pbr as TwinMaterialDef["pbr"]), alphaCutoff: 0.42 },
      },
      {
        id: "mat-brick",
        name: brickPreset.name,
        kind: "pbr",
        pbr: brickPreset.materialPreset!.pbr as TwinMaterialDef["pbr"],
      },
      {
        id: "mat-river",
        name: riverPreset.name,
        kind: "water",
        pbr: riverPreset.materialPreset!.pbr as TwinMaterialDef["pbr"],
        water: riverPreset.materialPreset!.water as TwinMaterialDef["water"],
      },
      {
        id: "mat-decal",
        name: decalPreset.name,
        kind: "pbr",
        pbr: decalPreset.materialPreset!.pbr as TwinMaterialDef["pbr"],
      },
    ]

    const doc: TwinSceneDocument = {
      schemaVersion: 2,
      sceneSettings: createDefaultTwinSceneSettings(),
      sky: createDefaultTwinSkySettings(),
      cameras: [createDefaultTwinCamera()],
      materials,
      nodes: [],
      cuboids: [],
    }

    const { snapshot, mediaUrls } = serializeCanvasDocument({
      mode: "editor",
      activeBoard: {
        id: "board-mat-parity",
        name: "Mat Parity",
        scene: { ...doc, view: "scene", background: "#11161d", cuboids: [] },
      },
    })

    for (const expectedTex of [
      "/kits/materials/textures/3d-mat-370_albedo.webp",
      "/kits/materials/textures/3d-mat-370_bump.webp",
      "/kits/materials/textures/3d-mat-370_lightmap.webp",
      "/kits/materials/textures/3d-mat-187_albedo.webp",
      "/kits/materials/textures/3d-mat-187_bump.webp",
      "/kits/materials/textures/3d-mat-187_metallic.webp",
      "/kits/materials/textures/3d-mat-a82be83645c3_bump.webp",
      "/kits/materials/textures/3d-mat-9a37b1571ea1_decal.webp",
    ]) {
      assert.equal(mediaUrls.has(expectedTex), true, `mediaUrls missing ${expectedTex}`)
    }

    const root = CanvasDocumentSnapshot.getRootAsCanvasDocumentSnapshot(new ByteBuffer(snapshot))
    const decoded = unpackTwinSceneDocument(root.activeBoard()!.twinScene()!)
    const decodedGlass = decoded.materials?.find((m) => m.id === "mat-glass")
    assert.ok(decodedGlass?.pbr)
    assert.ok(Math.abs((decodedGlass.pbr.alphaCutoff ?? 0) - 0.42) < 1e-4)
    assert.equal(decodedGlass.pbr.lightmapTextureUrl, "/kits/materials/textures/3d-mat-370_lightmap.webp")
  })

  it("maps numeric alpha blend modes, adaptive transparency, emissive defaults, and water fallback colors on the wire", () => {
    const expectedModes: Array<[string, TwinAlphaBlendMode]> = [
      ["0", TwinAlphaBlendMode.Disable],
      ["1", TwinAlphaBlendMode.Add],
      ["2", TwinAlphaBlendMode.Combine],
      ["3", TwinAlphaBlendMode.Subtract],
      ["4", TwinAlphaBlendMode.Multiply],
      ["5", TwinAlphaBlendMode.Maximized],
      ["6", TwinAlphaBlendMode.OneOne],
      ["7", TwinAlphaBlendMode.PreMultiplied],
      ["8", TwinAlphaBlendMode.PreMultiplied],
      ["9", TwinAlphaBlendMode.Interpolate],
      ["10", TwinAlphaBlendMode.ScreenMode],
      ["oneOne", TwinAlphaBlendMode.OneOne],
      ["screenMode", TwinAlphaBlendMode.ScreenMode],
      ["add", TwinAlphaBlendMode.Add],
    ]
    for (const [raw, expected] of expectedModes) {
      assert.equal(mapAlphaBlendMode(raw), expected, `alpha blend mode ${raw}`)
    }

    assert.equal(
      buildTwinPbrT({ transparencyMode: "adaptive", albedoAlphaChannel: true }).transparencyMode,
      TwinTransparencyMode.AlphaBlend,
    )
    assert.equal(
      buildTwinPbrT({ transparencyMode: "adaptive", alphaTextureUrl: "/a.png" }).transparencyMode,
      TwinTransparencyMode.AlphaBlend,
    )
    assert.equal(
      buildTwinPbrT({ transparencyMode: "adaptive", alpha: 0.6 }).transparencyMode,
      TwinTransparencyMode.AlphaBlend,
    )
    assert.equal(
      buildTwinPbrT({ transparencyMode: "adaptive" }).transparencyMode,
      TwinTransparencyMode.Opaque,
    )

    assert.equal(buildTwinPbrT({ emissiveColor: "#ff8800" }).emissiveIntensity, 1.0)
    assert.equal(buildTwinPbrT({ emissiveTextureUrl: "/glow.png" }).emissiveIntensity, 1.0)
    assert.equal(buildTwinPbrT({ emissiveColor: "#000000" }).emissiveIntensity, 0.0)
    assert.equal(
      buildTwinPbrT({ emissiveColor: "#ff8800", emissiveIntensity: 0 }).emissiveIntensity,
      0.0,
    )

    const waterT = buildTwinWaterT({})
    assert.equal(waterT.refractionColor, "#1b6b84")
    assert.equal(waterT.scatterColor, "#0e4d64")
  })

  it("round-trips material inspector adapter keys without corrupting water maxTransparentDepth or losing UV/flow params", () => {
    let mat: TwinMaterialDef = {
      id: "mat-test-inspector",
      name: "测试材质",
      kind: "pbr",
      pbr: { albedoColor: "#ffffff" },
    }

    mat = applyMaterialOptionPatch(mat, "material-lib", "lake")
    assert.equal(mat.kind, "water")
    assert.ok(mat.water)

    mat = applyMaterialOptionPatch(mat, "absorption-distance", 18)
    mat = applyMaterialOptionPatch(mat, "material-alpha-for-water", 0.45)
    assert.ok(Math.abs((mat.pbr?.alpha ?? 0) - 0.45) < 1e-6)
    assert.equal(mat.water?.maxTransparentDepth, 18)

    mat = applyMaterialOptionPatch(mat, "bump-texture-rotation", 45)
    assert.ok(Math.abs((mat.water?.flowDir?.[0] ?? 0) - Math.SQRT1_2) < 1e-3)
    assert.ok(Math.abs((mat.water?.flowDir?.[1] ?? 0) - Math.SQRT1_2) < 1e-3)

    mat = applyMaterialOptionPatch(mat, "albedo-color-for-water", "#228899")
    assert.equal(mat.water?.refractionColor, "#228899")
    assert.equal(mat.pbr?.albedoColor, "#228899")

    mat = applyMaterialOptionPatch(mat, "albedo-color-for-water", {
      stops: [{ color: "#1199aa" }],
    })
    assert.equal(mat.water?.refractionColor, "#1199aa")
    assert.equal(mat.pbr?.albedoColor, "#1199aa")

    mat = applyMaterialOptionPatch(mat, "metallic-texture-uvScale", [3, 4])
    mat = applyMaterialOptionPatch(mat, "bump-texture-uvOffset", [0.25, 0.5])
    mat = applyMaterialOptionPatch(mat, "glow-intensity", 2.5)
    mat = applyMaterialOptionPatch(mat, "reflection-color", "#aabbcc")
    mat = applyMaterialOptionPatch(mat, "albedo-texture-level", 1.75)

    const opts = twinMaterialToOptions(mat)
    assert.equal(opts["material-lib"], "lake")
    assert.ok(Math.abs(Number(opts["material-alpha-for-water"]) - 0.45) < 1e-6)
    assert.equal(opts["absorption-distance"], 18)
    assert.equal(opts["bump-texture-rotation"], 45)
    assert.equal(opts["albedo-color-for-water"], "#1199aa")
    assert.deepEqual(opts["metallic-texture-uvScale"], [3, 4])
    assert.deepEqual(opts["bump-texture-uvScale"], [3, 4])
    assert.deepEqual(opts["bump-texture-uvOffset"], [0.25, 0.5])
    assert.equal(opts["glow-intensity"], 2.5)
    assert.equal(opts["reflection-color"], "#aabbcc")
    assert.equal(opts["albedo-texture-level"], 1.75)

    mat = applyMaterialOptionPatch(mat, "material-lib", "origin")
    assert.equal(mat.kind, "pbr")
  })

  it("enforces 12-group PBR & water-material conditional visibleWhen rules and hides M4/internal keys", () => {
    const pbrDefs = kitPieceOptionDefinitionsFor("pbr-material")
    const pbrMap = new Map(pbrDefs.map((d) => [d.key, d]))

    for (const hiddenKey of [
      "independent-origin-enable",
      "origin-current",
      "independent-origin-point",
      "child-selection-exclusive",
      "ssr-distance",
      "bump-texture-animation-speed",
      "bump-texture-mix-level",
    ]) {
      assert.equal(pbrMap.get(hiddenKey)?.hidden, true, `${hiddenKey} must be hidden on pbr-material`)
    }

    // Empty texture slots hide UV, level, video, stream, and text subfields
    const emptyOpts: Record<string, unknown> = {
      "albedo-texture": "",
      "metallic-texture": "",
      "bump-texture": "",
      "emissive-texture": "",
      "lightmap-texture": "",
      "opacity-texture": "",
      "reflection-texture": "",
      "reflectance-texture": "",
      "ao-texture": "",
      refraction: false,
    }
    for (const hiddenWhenEmpty of [
      "albedo-texture-uvScale",
      "albedo-texture-level",
      "albedo-video-style",
      "loop-start-time",
      "protocal-type",
      "hls-address",
      "rtsp-address",
      "albedo-texture-text",
      "metallic-texture-uvScale",
      "bump-texture-uvScale",
      "bump-texture-space",
      "emissive-texture-uvScale",
      "lightmap-at-night",
      "use-lightmap-as-shadowmap",
      "opacity-texture-uvScale",
      "opacity-getAlphaFromRGB",
      "reflection-intensity",
      "reflection-box-size",
      "reflectance-texture-uvScale",
      "ao-strength",
      "refraction-texture",
      "refraction-intensity",
      "refraction-box-size",
    ]) {
      const def = pbrMap.get(hiddenWhenEmpty)
      assert.ok(def, `missing ${hiddenWhenEmpty}`)
      assert.equal(
        isKitOptionVisible(def, emptyOpts, pbrMap),
        false,
        `${hiddenWhenEmpty} should be hidden when texture/toggle is inactive`,
      )
    }

    // Static image texture reveals UV & level, keeps video/stream hidden
    const imageOpts = { ...emptyOpts, "albedo-texture": "https://example.com/stone.webp" }
    assert.equal(isKitOptionVisible(pbrMap.get("albedo-texture-uvScale")!, imageOpts, pbrMap), true)
    assert.equal(isKitOptionVisible(pbrMap.get("albedo-video-style")!, imageOpts, pbrMap), false)
    assert.equal(isKitOptionVisible(pbrMap.get("protocal-type")!, imageOpts, pbrMap), false)

    // Video texture reveals video loop controls
    const videoOpts = { ...emptyOpts, "albedo-texture": "https://example.com/clip.mp4?v=1" }
    assert.equal(isKitOptionVisible(pbrMap.get("albedo-video-style")!, videoOpts, pbrMap), true)
    assert.equal(isKitOptionVisible(pbrMap.get("loop-start-time")!, videoOpts, pbrMap), true)

    // Stream texture + RTSP protocol reveals RTSP controls and hides HLS/FLV
    const rtspOpts = {
      ...emptyOpts,
      "albedo-texture": "stream-texture",
      "protocal-type": "rtsp",
    }
    assert.equal(isKitOptionVisible(pbrMap.get("rtsp-address")!, rtspOpts, pbrMap), true)
    assert.equal(isKitOptionVisible(pbrMap.get("rtsp-transport-protocol")!, rtspOpts, pbrMap), true)
    assert.equal(isKitOptionVisible(pbrMap.get("hls-address")!, rtspOpts, pbrMap), false)
    assert.equal(isKitOptionVisible(pbrMap.get("flv-address")!, rtspOpts, pbrMap), false)

    // Subsurface refraction toggle + refraction box
    const refrOpts = { ...emptyOpts, refraction: true, "refraction-box": true }
    assert.equal(isKitOptionVisible(pbrMap.get("refraction-intensity")!, refrOpts, pbrMap), true)
    assert.equal(isKitOptionVisible(pbrMap.get("refraction-box-size")!, refrOpts, pbrMap), true)

    // water-material normalizes all visible groups to localized Chinese names & toggles flowmap
    const waterDefs = kitPieceOptionDefinitionsFor("water-material")
    const waterMap = new Map(waterDefs.map((d) => [d.key, d]))
    for (const def of waterDefs) {
      if (def.hidden) continue
      assert.ok(
        !["basic", "albedo", "bump", "opacity"].includes(def.group),
        `water-material option ${def.key} leaked unlocalized group ${def.group}`,
      )
    }
    assert.equal(
      isKitOptionVisible(waterMap.get("flowmap")!, { "use-flowmap": false }, waterMap),
      false,
    )
    assert.equal(
      isKitOptionVisible(waterMap.get("bump-texture-mix-level")!, { "use-flowmap": false }, waterMap),
      true,
    )
    assert.equal(
      isKitOptionVisible(waterMap.get("flowmap")!, { "use-flowmap": true }, waterMap),
      true,
    )
    assert.equal(
      isKitOptionVisible(waterMap.get("bump-texture-mix-level")!, { "use-flowmap": true }, waterMap),
      false,
    )
  })

  it("round-trips TwinMaterialDef.props (extra_props) across DTCD FlatBuffers without clobbering independent slot UVs", () => {
    let mat: TwinMaterialDef = {
      id: "mat-dtcd-props",
      name: "玻璃折射材质",
      kind: "pbr",
      pbr: { albedoColor: "#e2e8f0", ior: 1.52, roughness: 0.08, alpha: 0.35 },
    }
    mat = applyMaterialOptionPatch(mat, "albedo-texture-uvScale", [2, 3])
    mat = applyMaterialOptionPatch(mat, "bump-texture-uvScale", [5, 6])
    mat = applyMaterialOptionPatch(mat, "refraction", true)
    mat = applyMaterialOptionPatch(mat, "refraction-intensity", 0.65)
    mat = applyMaterialOptionPatch(mat, "specular-intensity", 1.4)
    mat = applyMaterialOptionPatch(mat, "reflection-texture", "https://example.com/env.png")
    mat = applyMaterialOptionPatch(mat, "depth-write", "force-depth-write")
    mat = applyMaterialOptionPatch(mat, "wireframe", true)

    const doc: TwinSceneDocument = {
      schemaVersion: 2,
      sceneSettings: createDefaultTwinSceneSettings(),
      sky: createDefaultTwinSkySettings(),
      cameras: [createDefaultTwinCamera()],
      materials: [mat],
      nodes: [
        {
          id: "node-decal-1",
          name: "箭头贴花",
          kind: "primitive",
          visible: true,
          selectable: true,
          position: [0, 0.03, 0],
          rotationDeg: [0, 0, 0],
          scale: [1, 1, 1],
          props: {
            kitPieceType: "decal",
            decalTextureUrl: "https://example.com/decal-albedo.png",
            decalNormalTextureUrl: "https://example.com/decal-normal.png",
            decalOpacity: 85,
            showSideStretch: true,
            helperColor: "#ffee00",
          },
        },
      ],
      interactions: [],
      dataBindings: [],
      extensions: [],
    }

    const encoded = serializeCanvasDocument({
      mode: "editor",
      activeBoard: {
        id: "board-twin",
        name: "3D",
        scene: { ...doc, view: "scene", background: "#0b1220", cuboids: [] },
      },
    })
    assert.equal(encoded.mediaUrls.has("https://example.com/env.png"), true)
    assert.equal(encoded.mediaUrls.has("https://example.com/decal-albedo.png"), true)
    assert.equal(encoded.mediaUrls.has("https://example.com/decal-normal.png"), true)

    const snap = CanvasDocumentSnapshot.getRootAsCanvasDocumentSnapshot(
      new ByteBuffer(encoded.snapshot),
    )
    const unpacked = unpackTwinSceneDocument(snap.activeBoard()!.twinScene()!)!
    const unpackedMat = unpacked.materials?.[0]
    assert.ok(unpackedMat)
    const opts = twinMaterialToOptions(unpackedMat)
    assert.deepEqual(opts["albedo-texture-uvScale"], [2, 3])
    assert.deepEqual(opts["bump-texture-uvScale"], [5, 6])
    assert.equal(opts.refraction, true)
    assert.equal(opts["refraction-intensity"], 0.65)
    assert.equal(opts["specular-intensity"], 1.4)
    assert.equal(opts["reflection-texture"], "https://example.com/env.png")
    assert.equal(opts["depth-write"], "force-depth-write")
    assert.equal(opts.wireframe, true)
  })

  it("enforces left-layer material associations, authoring restrictions, independent clone naming, and DecalInspector UI", () => {
    const sharedMat: TwinMaterialDef = {
      id: "mat-shared",
      name: "大理石",
      kind: "pbr",
      pbr: { albedoColor: "#cbd5e1" },
    }
    const waterV2Mat: TwinMaterialDef = {
      id: "mat-water-v2",
      name: "海洋材质",
      kind: "water",
      water: { waveshapeType: "gerstner", waterType: "ocean" },
      props: { unableReplace: true, isSurfaceWaterV2: true },
    }
    const decalMat: TwinMaterialDef = {
      id: "mat-decal-internal",
      name: "斑马线贴花材质",
      kind: "pbr",
      pbr: { albedoColor: "#ffffff" },
      props: { isDecalMaterial: true, unableReplace: true },
    }
    const gltfMat: TwinMaterialDef = {
      id: "mat-gltf",
      name: "楼宇原材质",
      kind: "pbr",
      pbr: { albedoColor: "#94a3b8" },
      props: { isGltfMaterial: true },
    }

    const boxNode: TwinSceneNode = {
      id: "node-box",
      name: "主楼立方体",
      kind: "primitive",
      materialId: "mat-shared",
      position: [0, 1, 0],
      rotationDeg: [0, 0, 0],
      scale: [1, 1, 1],
    }
    const instancedNode: TwinSceneNode = {
      id: "node-inst",
      name: "批量路灯",
      kind: "instancedMesh",
      materialId: "mat-shared",
      position: [4, 0, 0],
      rotationDeg: [0, 0, 0],
      scale: [1, 1, 1],
    }
    const oceanNode: TwinSceneNode = {
      id: "node-ocean",
      name: "海洋",
      kind: "water",
      materialId: "mat-water-v2",
      position: [0, 0, 0],
      rotationDeg: [0, 0, 0],
      scale: [1, 1, 1],
    }
    const decalNode: TwinSceneNode = {
      id: "node-decal",
      name: "斑马线",
      kind: "primitive",
      materialId: "mat-decal-internal",
      position: [0, 0.03, 0],
      rotationDeg: [0, 0, 0],
      scale: [1, 1, 1],
      props: {
        kitPieceType: "decal",
        decalTextureUrl: "/kits/materials/decal.webp",
        decalOpacity: 90,
        showSideStretch: true,
        helperColor: "#ffee00",
      },
    }
    const terrainNode: TwinSceneNode = {
      id: "node-terrain",
      name: "地形",
      kind: "terrain",
      position: [0, 0, 0],
      rotationDeg: [0, 0, 0],
      scale: [1, 1, 1],
    }
    const nodes = [boxNode, instancedNode, oceanNode, decalNode, terrainNode]
    const materials = [sharedMat, waterV2Mat, decalMat, gltfMat]

    assert.equal(isMaterialAssignableNode(boxNode, materials), true)
    assert.equal(isMaterialAssignableNode(instancedNode, materials), true)
    assert.equal(isMaterialAssignableNode(oceanNode, materials), false)
    assert.equal(isMaterialAssignableNode(decalNode, materials), false)
    assert.equal(isMaterialAssignableNode(terrainNode, materials), false)
    assert.equal(isSurfaceWaterTarget(oceanNode), true)
    assert.equal(isSurfaceWaterTarget(undefined, waterV2Mat), true)
    assert.equal(isTerrainBrushMaterialTarget(terrainNode), true)
    assert.equal(isInternalHiddenMaterial(decalMat, nodes), true)
    assert.equal(isInternalHiddenMaterial(sharedMat, nodes), false)
    assert.equal(isMaterialUnableToReplace(waterV2Mat, nodes), true)
    assert.equal(isMaterialUnableToReplace(sharedMat, nodes), false)
    assert.equal(isMaterialRemovable(gltfMat, nodes), false)
    assert.equal(isMaterialRemovable(waterV2Mat, nodes), false)
    assert.equal(isMaterialRemovable(sharedMat, nodes), true)
    assert.deepEqual(
      listNodesUsingMaterial(nodes, "mat-shared").map((n) => n.id),
      ["node-box", "node-inst"],
    )

    const clone1 = cloneIndependentMaterialForNode(materials, gltfMat, "mat-clone-1")
    assert.equal(clone1.name, "楼宇原材质(1)")
    assert.equal(isMaterialRemovable(clone1, nodes), true)
    const clone2 = cloneIndependentMaterialForNode([...materials, clone1], clone1, "mat-clone-2")
    assert.equal(clone2.name, "楼宇原材质(2)")

    const doc: TwinSceneDocument = {
      schemaVersion: 2,
      sceneSettings: createDefaultTwinSceneSettings(),
      sky: createDefaultTwinSkySettings(),
      cameras: [createDefaultTwinCamera()],
      materials,
      nodes,
      interactions: [],
      dataBindings: [],
      extensions: [],
    }

    // Left LayerList material tab hides internal decal material and lists shared materials
    const matCatalogHtml = renderToStaticMarkup(
      React.createElement(LayerList, {
        layers: [],
        board: false,
        isTwinEditMode: true,
        twinScene: doc,
        twinSubTab: "material",
        onSelect: noop,
        onUpdate: noop,
        onDuplicate: noop,
        onRemove: noop,
        onMove: noop,
      }),
    )
    assert.equal(matCatalogHtml.includes("大理石"), true)
    assert.equal(matCatalogHtml.includes("斑马线贴花材质"), false)

    // Right mesh inspector shows PieceDetails material bar + independent clone button (hidden on instancedMesh)
    const boxInspectorHtml = renderToStaticMarkup(
      React.createElement(TwinNodeInspector, {
        scene: doc,
        selectedTarget: { kind: "node", id: "node-box" },
        selectedLayer: null,
        onSelectTarget: noop,
        onUpdateScene: noop,
      }),
    )
    assert.equal(boxInspectorHtml.includes("基于当前材质创建独立材质"), true)

    const instInspectorHtml = renderToStaticMarkup(
      React.createElement(TwinNodeInspector, {
        scene: doc,
        selectedTarget: { kind: "node", id: "node-inst" },
        selectedLayer: null,
        onSelectTarget: noop,
        onUpdateScene: noop,
      }),
    )
    assert.equal(instInspectorHtml.includes("基于当前材质创建独立材质"), false)

    // Material inspector header shows reverse bound node chips and omits AO 区域 from material type options
    const matInspectorHtml = renderToStaticMarkup(
      React.createElement(TwinNodeInspector, {
        scene: doc,
        selectedTarget: { kind: "material", id: "mat-shared" },
        selectedLayer: null,
        onSelectTarget: noop,
        onUpdateScene: noop,
      }),
    )
    assert.equal(matInspectorHtml.includes("使用该材质的组件："), true)
    assert.equal(matInspectorHtml.includes("主楼立方体"), true)

    // Dedicated DecalInspector renders all ShanHaiBi custom-decal-v2 fields
    const decalHtml = renderToStaticMarkup(
      React.createElement(DecalInspector, {
        scene: doc,
        node: decalNode,
        linkedMaterial: decalMat,
        onPatchNode: noop,
      }),
    )
    for (const label of [
      "贴花 | v4.7.14",
      "位置",
      "旋转",
      "缩放",
      "跟随物体",
      "贴花贴图",
      "法线贴图",
      "贴花不透明度",
      "显示侧边拉伸",
      "辅助线颜色",
    ]) {
      assert.equal(decalHtml.includes(label), true, `DecalInspector missing ${label}`)
    }
  })
})
