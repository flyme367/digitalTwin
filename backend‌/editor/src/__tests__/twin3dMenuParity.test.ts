import assert from "node:assert/strict"
import fs from "node:fs"
import path from "node:path"
import { describe, it } from "node:test"
import React from "react"
import { renderToStaticMarkup } from "react-dom/server"

import {
  ComponentRail,
  computeCategoryCounts,
  filterComponentPresets,
  presetMatchesQuery,
} from "@/components/ComponentRail"
import {
  Twin3DCategoryIcon,
  Twin3DResourceThumbSvg,
} from "@/components/Twin3DMenuIcons"
import { type Twin3DCategoryId } from "@/lib/editorTypes"
import {
  TWIN_3D_CATEGORIES,
  TWIN_3D_CATEGORY_TREE,
  TWIN_3D_PRESETS,
  getTwin3DSecondaryCategories,
  getTwin3DTertiaryTags,
} from "@/lib/twin3dCatalog"

const noop = () => {}
const editorRoot = path.resolve(import.meta.dirname, "../..")
const kitsAssetsDir = path.resolve(editorRoot, "../kits/assets")
const kitsModelLibDir = path.resolve(editorRoot, "../kits/modellib")

describe("Shanhaibi 3D Editor Menu Styling, Content & Multi-Level Categories Parity", () => {
  it("defines 8 primary categories and 57 secondary categories including the station library", () => {
    assert.deepEqual(
      TWIN_3D_CATEGORIES.map((c) => c.label),
      ["全部", "模型", "GIS", "地表", "标绘", "材质", "动效", "场景"],
    )

    const expectedCounts: Record<Exclude<Twin3DCategoryId, "all">, number> = {
      model: 26,
      gis: 4,
      terrain: 2,
      marker: 9,
      material: 10,
      effect: 3,
      scene: 3,
    }

    let totalSecondary = 0
    for (const [catId, expected] of Object.entries(expectedCounts)) {
      const list = getTwin3DSecondaryCategories(catId)
      assert.equal(list.length, expected, `Expected ${expected} secondary categories under ${catId}`)
      totalSecondary += list.length
    }
    assert.equal(totalSecondary, 57)

    const modelSubs = TWIN_3D_CATEGORY_TREE.model
    assert.equal(modelSubs[0]?.label, "导入模型")
    assert.equal(modelSubs[0]?.group, undefined)
    assert.deepEqual(
      modelSubs.filter((s) => s.group === "基础模型").map((s) => s.label),
      ["AI建模", "形状", "参数化模型"],
    )
    assert.deepEqual(
      modelSubs.filter((s) => s.group === "模型库").map((s) => s.label),
      [
        "植被",
        "建筑物",
        "交通工具",
        "室外装饰",
        "家具装饰",
        "设备",
        "交通设施",
        "人和动物",
        "环境",
        "3D地图",
        "燃气场站",
        "商品样品",
        "精灵图",
        "全景天空",
      ],
    )
    assert.deepEqual(
      modelSubs.filter((s) => s.group === "模型套件").map((s) => s.label),
      [
        "交通套件",
        "农业基础",
        "工业套件",
        "室内家具",
        "机房套件",
        "医疗设备",
        "军事模型",
        "农作物",
      ],
    )
  })

  it("populates every secondary category and all 19 tertiary-tagged subcategories with insertable presets", () => {
    let taggedSubCount = 0
    for (const cat of TWIN_3D_CATEGORIES) {
      if (cat.id === "all") continue
      const subs = getTwin3DSecondaryCategories(cat.id)
      for (const sub of subs) {
        const items = filterComponentPresets({
          is3DMode: true,
          themeTab: "dark",
          activeCategory: cat.id,
          subCategory: sub.id,
          normalizedQuery: "",
        })
        if (sub.id === "导入模型") {
          assert.equal(sub.addAction?.label, "导入模型")
        } else {
          assert.ok(
            items.length > 0,
            `Secondary category ${cat.id} -> ${sub.id} must have >= 1 preset`,
          )
        }

        const tags = getTwin3DTertiaryTags(cat.id, sub.id)
        if (tags.length > 0) {
          taggedSubCount += 1
          assert.equal(tags[0], "全部")
          for (const tag of tags) {
            if (tag === "全部") continue
            const taggedItems = filterComponentPresets({
              is3DMode: true,
              themeTab: "dark",
              activeCategory: cat.id,
              subCategory: sub.id,
              tertiaryTag: tag,
              normalizedQuery: "",
            })
            assert.ok(
              taggedItems.length > 0,
              `Tertiary tag ${cat.id} -> ${sub.id} -> ${tag} must have >= 1 preset`,
            )
          }
        }
      }
    }
    assert.equal(taggedSubCount, 19)
  })

  it("matches all 7 add-mold dashed action labels, unique preset IDs, and disk existence for all /kits/assets and /kits/modellib files", () => {
    const addActions = Object.values(TWIN_3D_CATEGORY_TREE)
      .flat()
      .map((s) => s.addAction)
      .filter((a): a is NonNullable<typeof a> => Boolean(a))

    assert.deepEqual(
      addActions.map((a) => a.label),
      ["导入模型", "AI生成", "导入geojson", "导入影像", "导入地形", "导入3dtiles", "导入矢量"],
    )

    const ids = new Set<string>()
    const assetUrls = new Set<string>()
    const modelLibUrls = new Set<string>()
    const collectUrl = (val: unknown) => {
      if (typeof val !== "string") return
      if (val.startsWith("/kits/assets/")) assetUrls.add(val)
      if (val.startsWith("/kits/modellib/")) modelLibUrls.add(val)
    }
    for (const preset of TWIN_3D_PRESETS) {
      assert.equal(ids.has(preset.id), false, `Duplicate preset id: ${preset.id}`)
      ids.add(preset.id)
      assert.deepEqual(preset.themes, ["dark", "light", "asset"])

      collectUrl(preset.assetUrl)
      collectUrl(preset.thumbnailUrl)
      if (preset.nodeProps) {
        for (const val of Object.values(preset.nodeProps)) {
          collectUrl(val)
        }
      }
      const pbr = preset.materialPreset?.pbr as Record<string, unknown> | undefined
      if (pbr) {
        collectUrl(pbr.albedoTextureUrl)
      }
    }
    assert.ok(assetUrls.size >= 24, `expected >= 24 /kits/assets disk refs, got ${assetUrls.size}`)
    assert.ok(modelLibUrls.size >= 38, `expected >= 38 /kits/modellib disk refs, got ${modelLibUrls.size}`)
    for (const url of assetUrls) {
      const fullPath = path.join(kitsAssetsDir, url.replace(/^\/kits\/assets\//, ""))
      assert.ok(fs.existsSync(fullPath), `Missing disk asset: ${url}`)
    }
    for (const url of modelLibUrls) {
      const fullPath = path.join(kitsModelLibDir, url.replace(/^\/kits\/modellib\//, ""))
      assert.ok(fs.existsSync(fullPath), `Missing modellib disk asset: ${url}`)
    }
  })

  it("preserves exact v4.7.14 shapes/parametric/vegetation/building catalog names and dynamic search filtering", () => {
    const shapesItems = filterComponentPresets({
      is3DMode: true,
      themeTab: "dark",
      activeCategory: "model",
      subCategory: "形状",
      normalizedQuery: "",
    })
    assert.deepEqual(
      shapesItems.map((p) => p.name),
      ["正方体", "球体", "平面", "圆柱体", "圆锥体", "多边形平面", "曲线面片"],
    )

    const paramItems = filterComponentPresets({
      is3DMode: true,
      themeTab: "dark",
      activeCategory: "model",
      subCategory: "参数化模型",
      normalizedQuery: "",
    })
    assert.deepEqual(
      paramItems.map((p) => p.name),
      ["实线", "虚线", "线段组"],
    )

    const vegItems = filterComponentPresets({
      is3DMode: true,
      themeTab: "dark",
      activeCategory: "model",
      subCategory: "植被",
      normalizedQuery: "",
    })
    assert.deepEqual(
      vegItems.slice(0, 3).map((p) => ({ name: p.name, vip: "vipBadge" in p && Boolean(p.vipBadge) })),
      [
        { name: "鸟瞰松", vip: false },
        { name: "鸟瞰树", vip: false },
        { name: "鸟瞰树矮", vip: false },
      ],
    )

    const expectedByCategory: Record<Exclude<Twin3DCategoryId, "all">, readonly string[]> = {
      model: [
        "正方体",
        "平面",
        "球体",
        "圆柱体",
        "圆锥体",
        "多边形平面",
        "曲线面片",
        "实线",
        "虚线",
        "线段组",
        "晴空",
        "天空6",
        "鸟瞰松",
        "鸟瞰树",
        "鸟瞰树矮",
        "高层建筑",
        "工业厂房",
      ],
      gis: [
        "URL 模板影像",
        "WMTS 标准影像",
        "Cesium 地形",
        "倾斜摄影 3D Tiles",
        "矢量 GIS (GeoJSON/WFS/MVT)",
      ],
      terrain: [
        "海洋",
        "湖泊",
        "泳池",
        "河流",
        "浅水模拟",
        "材质笔刷",
        "地形",
      ],
      marker: [
        "定位-A",
        "点位-A",
        "人员-B",
        "曳光箭头",
        "电子光墙",
        "红色管道",
        "蓝色流光",
        "黄色多边形",
        "热力图-网格",
        "热力图-立住",
        "投影视频融合",
        "攻击箭头",
        "集结地",
      ],
      material: ["AO 区域 (功能区域)"],
      effect: [
        "路径动画",
        "分层动画",
        "爆炸动画",
        "轮播动画",
        "扬尘尾流",
        "发射尾流",
        "扩散火焰",
        "化学爆炸",
        "焚烧烟雾",
        "白炽燃烧",
        "火焰",
        "烟雾",
        "烟花（视觉优先）",
        "烟花（性能优先）",
        "白色烟雾",
        "林间烟雾",
        "喷射火焰",
        "喷泉",
        "火山喷发",
        "水花",
        "音爆粒子",
        "发射台粒子",
        "铰链约束",
        "球和套接约束",
        "距离约束",
        "棱柱约束",
        "滑动约束",
      ],
      scene: [
        "鸟瞰相机",
        "跟随相机",
        "漫游相机",
        "第一人称相机",
        "机器人(第3人称)",
        "救护车(第3人称)",
        "黑色轿车(第3人称)",
        "热气球(第3人称)",
        "工作人员(第3人称)",
        "聚光灯",
        "点光源",
        "AO区域",
      ],
    }

    for (const [catId, names] of Object.entries(expectedByCategory)) {
      const catNames = new Set(
        TWIN_3D_PRESETS.filter((p) => p.twinCategory === catId).map((p) => p.name),
      )
      for (const expectedName of names) {
        assert.ok(catNames.has(expectedName), `Missing "${expectedName}" in category "${catId}"`)
      }
    }

    const allCounts = computeCategoryCounts(TWIN_3D_PRESETS, "dark", "", true)
    assert.equal(allCounts.get("terrain"), 7)
    assert.equal(allCounts.get("marker"), 261)

    const smokeCounts = computeCategoryCounts(TWIN_3D_PRESETS, "dark", "烟雾", true)
    assert.ok((smokeCounts.get("effect") ?? 0) >= 4)
    assert.equal(
      presetMatchesQuery(
        TWIN_3D_PRESETS.find((p) => p.name === "焚烧烟雾")!,
        "烟雾",
      ),
      true,
    )
  })

  it("renders dual-tone 3D category SVG icons, 90x90 thumbnails, and preserves 2D rail SSR", () => {
    const rail3dHtml = renderToStaticMarkup(
      React.createElement(ComponentRail, {
        mode: "3d",
        onAddPreset: noop,
      }),
    )
    assert.ok(rail3dHtml.includes("三维模型分类"))
    assert.ok(rail3dHtml.includes("#F79845"))
    assert.ok(rail3dHtml.includes("#ED9242"))

    const rail2dHtml = renderToStaticMarkup(
      React.createElement(ComponentRail, {
        mode: "2d",
        onAddPreset: noop,
      }),
    )
    assert.ok(rail2dHtml.includes("组件分类"))
    assert.equal(rail2dHtml.includes("三维模型分类"), false)

    for (const cat of TWIN_3D_CATEGORIES) {
      const iconHtml = renderToStaticMarkup(
        React.createElement(Twin3DCategoryIcon, { categoryId: cat.id }),
      )
      assert.ok(iconHtml.includes('viewBox="0 0 20 20"'))
    }

    const thumbHtml = renderToStaticMarkup(
      React.createElement(Twin3DResourceThumbSvg, {
        preset: TWIN_3D_PRESETS.find((p) => p.name === "AO区域")!,
      }),
    )
    assert.ok(thumbHtml.includes('viewBox="0 0 90 90"'))
  })

  it("expands vegetation to 52 real GLB varieties and ships real Sculta GLB + WebP thumbnails for every modellib/kit preset", () => {
    const vegPresets = TWIN_3D_PRESETS.filter(
      (p) => p.twinCategory === "model" && p.subCategory === "植被",
    )
    assert.equal(vegPresets.length, 52, "Expected exact 52 ShanHaiBi v4.7.14 vegetation varieties")
    assert.equal(
      vegPresets.filter((p) => p.nodeProps?.vipBadge !== true).length,
      3,
      "First 3 bird's-eye trees should remain free",
    )
    assert.equal(
      vegPresets.filter((p) => p.nodeProps?.vipBadge === true).length,
      49,
      "Remaining 49 varieties should be VIP",
    )

    const nonGlbAllowedSubs = new Set(["导入模型", "AI建模", "形状", "参数化模型", "3D地图", "全景天空"])
    for (const p of TWIN_3D_PRESETS) {
      if (p.twinCategory !== "model") continue
      if (nonGlbAllowedSubs.has(p.subCategory ?? "")) continue
      assert.ok(
        typeof p.assetUrl === "string" && p.assetUrl.endsWith(".glb"),
        `Model preset ${p.id} (${p.subCategory}/${p.name}) must use a real .glb asset, got ${String(p.assetUrl)}`,
      )
      assert.notEqual(
        p.nodeKind,
        "primitive",
        `Model preset ${p.id} (${p.subCategory}/${p.name}) must not be a primitive placeholder`,
      )
    }

    let checkedModelLibUrls = 0
    for (const p of TWIN_3D_PRESETS) {
      for (const url of [p.assetUrl, p.thumbnailUrl]) {
        if (typeof url === "string" && url.startsWith("/kits/modellib/")) {
          const rel = url.slice("/kits/modellib/".length)
          const abs = path.join(kitsModelLibDir, rel)
          assert.ok(fs.existsSync(abs), `Missing Sculta asset on disk: ${abs} (from ${p.id})`)
          assert.ok(fs.statSync(abs).size > 256, `Sculta asset looks empty: ${abs}`)
          checkedModelLibUrls += 1
        }
      }
    }
    assert.ok(checkedModelLibUrls >= 300, `Expected >= 300 verified modellib GLB+thumb files, got ${checkedModelLibUrls}`)
  })
})
