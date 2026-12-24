import { describe, it } from "node:test"
import assert from "node:assert/strict"
import fs from "node:fs"
import path from "node:path"
import { fileURLToPath } from "node:url"
import React from "react"
import { renderToStaticMarkup } from "react-dom/server"
import { TooltipProvider } from "@/components/ui/tooltip"
import { InspectorSection } from "@/components/inspector/primitives"
import {
  ShanhaibiLockOutlinedIcon,
  ShanhaibiMoreVerticalDotsIcon,
  ShanhaibiResetRollbackIcon,
  SHANHAIBI_OPTION_MENU_CONTENT_CLASS,
  SHANHAIBI_OPTION_MENU_ITEM_CLASS,
  SHANHAIBI_ROW_BTN_MENU_CLASS,
  SHANHAIBI_SECTION_BTN_MENU_CLASS,
  ShanhaibiUnlockOutlinedIcon,
} from "@/components/inspector/optionMenuPrimitives"
import { DynamicDataFieldsSection } from "@/components/inspector/DynamicDataFieldsSection"
import { MediaConfigPanel } from "@/components/inspector/MediaConfigPanel"
import { ControlConfigPanel } from "@/components/inspector/ControlConfigPanel"
import { TextConfigPanel } from "@/components/inspector/TextConfigPanel"
import { WhaleMap2dInspectorSection } from "@/components/inspector/WhaleMap2dInspectorSection"
import { ChartDataEditor } from "@/components/ChartDataEditor"
import { KitDataEditor } from "@/components/KitDataEditor"
import { defaultMediaState } from "@/media/catalog"
import { newControl } from "@/controls/catalog"
import type { EditableLayer } from "@/lib/editorTypes"

function withTooltip(node: React.ReactElement) {
  return React.createElement(TooltipProvider, null, node)
}

function makeBaseLayer(overrides: Partial<EditableLayer> = {}): EditableLayer {
  return {
    id: "layer-menu-test",
    name: "测试图层",
    center: [0, 0, 0],
    size: [4, 0.05, 3],
    color: [0.2, 0.5, 0.9],
    ...overrides,
  }
}

describe("一级配置菜单右侧隐性三个点 & 山海鲸 1:1 复刻", () => {
  it("InspectorSection renders ShanHaiBi 1:1 hover-hidden 3-dots trigger even with default props", () => {
    const html = renderToStaticMarkup(
      withTooltip(
        React.createElement(
          InspectorSection,
          {
            title: "基本设置",
            open: true,
            onOpenChange: () => {},
          },
          React.createElement("input", { type: "text", defaultValue: "abc" }),
        ),
      ),
    )

    assert.ok(html.includes("group/section"), "Header row must expose group/section for hover reveal")
    const triggerMatch = html.match(/<button[^>]*aria-label="基本设置菜单"[^>]*>/)
    assert.ok(triggerMatch, "Missing section trigger aria-label='基本设置菜单'")
    const triggerTag = triggerMatch[0]
    assert.ok(triggerTag.includes("btn-menu"), "Trigger must use .btn-menu class")
    assert.ok(triggerTag.includes('title="扩展设置"'), "Trigger must use ShanHaiBi tooltip '扩展设置'")
    assert.ok(triggerTag.includes("opacity-55"), "3-dots button must render unobtrusive muted gray at rest (1:1 ShanHaiBi)")
    assert.ok(
      triggerTag.includes("hover:opacity-100"),
      "3-dots button must brighten on hover",
    )
    assert.ok(
      triggerTag.includes("data-[state=open]:opacity-100"),
      "3-dots button must remain bright when menu is open",
    )
    // Uses official 13px rotated ep-more-filled SVG rather than lucide MoreVertical
    assert.ok(html.includes("M176 416a112 112"))
    assert.equal(html.includes("lucide-more-vertical"), false)
  })

  it("InspectorSection enforces lockable=false opt-out and lock state body disabling", () => {
    const noMenuHtml = renderToStaticMarkup(
      withTooltip(
        React.createElement(
          InspectorSection,
          {
            title: "只读区",
            open: true,
            onOpenChange: () => {},
            lockable: false,
          },
          React.createElement("div", null, "content"),
        ),
      ),
    )
    assert.equal(noMenuHtml.includes('aria-label="只读区菜单"'), false)

    const lockedHtml = renderToStaticMarkup(
      withTooltip(
        React.createElement(
          InspectorSection,
          {
            title: "锁定区",
            open: true,
            onOpenChange: () => {},
            locked: true,
            onToggleLock: () => {},
            onReset: () => {},
            switchControl: {
              checked: true,
              ariaLabel: "分区开关",
              onCheckedChange: () => {},
            },
          },
          React.createElement("input", { type: "number", defaultValue: 10 }),
        ),
      ),
    )
    assert.ok(lockedHtml.includes('aria-label="已锁定"'))
    assert.ok(lockedHtml.includes("<fieldset disabled"))
    assert.ok(lockedHtml.includes('aria-disabled="true"'))
    assert.ok(lockedHtml.includes("pointer-events-none opacity-60"))
    // Header switchControl should also be disabled when section is locked
    const switchMatch = lockedHtml.match(/<button[^>]*aria-label="分区开关"[^>]*>/)
    assert.ok(switchMatch?.[0].includes("disabled"))

    const disabledMenuHtml = renderToStaticMarkup(
      withTooltip(
        React.createElement(
          InspectorSection,
          {
            title: "禁用菜单区",
            open: true,
            onOpenChange: () => {},
            menuDisabled: true,
          },
          React.createElement("div", null, "content"),
        ),
      ),
    )
    const disabledTriggerMatch = disabledMenuHtml.match(/<button[^>]*aria-label="禁用菜单区菜单"[^>]*>/)
    assert.ok(disabledTriggerMatch?.[0].includes("disabled"))
    assert.ok(disabledTriggerMatch?.[0].includes("disabled:opacity-25"))
    assert.ok(disabledTriggerMatch?.[0].includes("group-hover/section:disabled:opacity-40"))

    const dimmedHtml = renderToStaticMarkup(
      withTooltip(
        React.createElement(
          InspectorSection,
          {
            title: "面板",
            open: false,
            dimmed: true,
            onOpenChange: () => {},
          },
          React.createElement("div", null, "content"),
        ),
      ),
    )
    const dimmedTriggerMatch = dimmedHtml.match(/<button[^>]*aria-label="面板菜单"[^>]*>/)
    assert.ok(dimmedTriggerMatch?.[0].includes("opacity-35"))
  })

  it("shared optionMenuPrimitives icons and classes match ShanHaiBi 1:1 tokens", () => {
    const dotsHtml = renderToStaticMarkup(React.createElement(ShanhaibiMoreVerticalDotsIcon))
    const rollbackHtml = renderToStaticMarkup(React.createElement(ShanhaibiResetRollbackIcon))
    const lockHtml = renderToStaticMarkup(React.createElement(ShanhaibiLockOutlinedIcon))
    const unlockHtml = renderToStaticMarkup(React.createElement(ShanhaibiUnlockOutlinedIcon))
    assert.ok(dotsHtml.includes("rotate-90"))
    assert.ok(rollbackHtml.includes("M793 242H366"))
    assert.ok(lockHtml.includes("M484 701v53"))
    assert.ok(unlockHtml.includes("M484 701v53"))
    assert.ok(SHANHAIBI_SECTION_BTN_MENU_CLASS.includes("btn-menu"))
    assert.ok(SHANHAIBI_ROW_BTN_MENU_CLASS.includes("btn-menu"))
    assert.ok(SHANHAIBI_OPTION_MENU_CONTENT_CLASS.includes("option-menu"))
    assert.ok(SHANHAIBI_OPTION_MENU_ITEM_CLASS.includes("h-[26px]"))
  })

  it("DynamicDataFieldsSection uses unified InspectorSection with menu trigger", () => {
    const html = renderToStaticMarkup(
      withTooltip(
        React.createElement(DynamicDataFieldsSection, {
          meta: {
            relatedFields: {
              opacity: {
                key: "opacity",
                label: "不透明度",
                boundField: "ds.alpha",
              },
            },
          },
          dataSources: [],
          onUpdateMeta: () => {},
        }),
      ),
    )
    assert.ok(html.includes("动态数据字段"))
    assert.ok(html.includes('aria-label="动态数据字段菜单"'))
    assert.ok(html.includes("btn-menu"))
  })

  it("MediaConfigPanel converts every top-level group to unified InspectorSection", () => {
    const carouselLayer = makeBaseLayer({
      name: "轮播媒体",
      category: "media",
      presetId: "media-carousel",
      media: defaultMediaState("carousel", ["https://example.com/a.png"]),
    })
    const html = renderToStaticMarkup(
      withTooltip(
        React.createElement(MediaConfigPanel, {
          layer: carouselLayer,
          disabled: false,
          onUpdateLayer: () => {},
        }),
      ),
    )

    for (const expectedMenu of [
      "基本设置菜单",
      "轮播图设置菜单",
      "切换按钮菜单",
      "展示设置菜单",
      "大小&amp;位置菜单",
      "响应式布局菜单",
      "边框设置菜单",
      "背景设置菜单",
      "组件封面菜单",
    ]) {
      assert.ok(html.includes(`aria-label="${expectedMenu}"`), `Missing menu ${expectedMenu}`)
    }
    assert.equal(html.includes("二次开发示例菜单"), false)
    assert.equal(html.includes("后期菜单"), false)
    assert.ok(html.includes('id="media-layer-opacity"'))
    assert.equal(html.includes("基本属性"), false)
    assert.equal(html.includes("位置与尺寸"), false)
    assert.equal(html.includes("外观样式"), false)
  })

  it("ControlConfigPanel, TextConfigPanel & WhaleMap2dInspectorSection expose unified level-1 section menus", () => {
    const controlHtml = renderToStaticMarkup(
      withTooltip(
        React.createElement(ControlConfigPanel, {
          layer: makeBaseLayer({
            category: "control",
            presetId: "control-select",
            control: newControl("dropdown"),
          }),
          disabled: false,
          onUpdateLayer: () => {},
        }),
      ),
    )
    for (const expectedMenu of [
      "基本设置菜单",
      "选项设置菜单",
      "字体设置菜单",
      "大小&amp;位置菜单",
      "响应式布局菜单",
      "组件封面菜单",
    ]) {
      assert.ok(controlHtml.includes(`aria-label="${expectedMenu}"`), `Control missing ${expectedMenu}`)
    }

    const textHtml = renderToStaticMarkup(
      withTooltip(
        React.createElement(TextConfigPanel, {
          layer: makeBaseLayer({
            category: "text",
            presetId: "text-single",
          }),
          disabled: false,
          onUpdateLayer: () => {},
        }),
      ),
    )
    for (const expectedMenu of [
      "基本设置菜单",
      "字体设置菜单",
      "展示设置菜单",
      "大小&amp;位置菜单",
      "响应式布局菜单",
      "边框设置菜单",
      "背景设置菜单",
      "组件封面菜单",
    ]) {
      assert.ok(textHtml.includes(`aria-label="${expectedMenu}"`), `Text missing ${expectedMenu}`)
    }

    const map2dLayer = makeBaseLayer({
      presetId: "map-gis-vector",
      category: "map",
    })
    const map2dHtml = renderToStaticMarkup(
      withTooltip(
        React.createElement(WhaleMap2dInspectorSection, {
          layer: map2dLayer,
          boardLayers: [map2dLayer],
          onUpdateWidgetConfig: () => {},
        }),
      ),
    )
    for (const expectedMenu of [
      "鲸地图 · 地图服务层菜单",
      "鲸地图 · 标绘与搜索定位联动菜单",
      "鲸地图 · 空间测绘 (距离 / 面积 / 坐标)菜单",
    ]) {
      assert.ok(map2dHtml.includes(`aria-label="${expectedMenu}"`), `WhaleMap2d missing ${expectedMenu}`)
    }
  })

  it("ChartDataEditor and KitDataEditor use InspectorSection menus instead of inline lock buttons", () => {
    const chartHtml = renderToStaticMarkup(
      withTooltip(
        React.createElement(ChartDataEditor, {
          layer: makeBaseLayer({
            category: "chart",
            presetId: "bar-basic",
            chart: {
              kind: "bar",
              data: {
                columns: ["name", "value"],
                rows: [{ name: "A", value: 10 }],
              },
            },
          }),
          disabled: false,
          onUpdateLayer: () => {},
        }),
      ),
    )
    assert.ok(chartHtml.includes('aria-label="数据联动菜单"'))
    assert.ok(chartHtml.includes('aria-label="数据筛选菜单"'))
    assert.ok(chartHtml.includes('aria-label="数据条件字段菜单"'))
    assert.equal(chartHtml.includes('aria-label="锁定数据联动"'), false)
    assert.equal(chartHtml.includes('aria-label="解锁数据联动"'), false)
    assert.equal(chartHtml.includes('aria-label="锁定数据条件字段"'), false)
    assert.equal(chartHtml.includes('aria-label="解锁数据条件字段"'), false)

    const kitHtml = renderToStaticMarkup(
      withTooltip(
        React.createElement(KitDataEditor, {
          layer: makeBaseLayer({
            kit: {
              templateId: "test-template",
              widgetType: "widget.chart.bar",
              source: {
                type: "widget.chart.bar",
                options: {},
              },
            },
          }),
          disabled: false,
          onUpdateLayer: () => {},
        }),
      ),
    )
    assert.ok(kitHtml.includes('aria-label="数据联动菜单"'))
    assert.ok(kitHtml.includes('aria-label="数据筛选菜单"'))
    assert.ok(kitHtml.includes('aria-label="数据条件字段菜单"'))
    assert.equal(kitHtml.includes('aria-label="锁定数据联动"'), false)
    assert.equal(kitHtml.includes('aria-label="解锁数据联动"'), false)
  })

  it("source codebase contains zero stray MoreVertical icons or raw OptionRoleMenu collapsibles", () => {
    const componentsDir = fileURLToPath(new URL("../components", import.meta.url))
    const walk = (dir: string): string[] =>
      fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
        const full = path.join(dir, entry.name)
        return entry.isDirectory() ? walk(full) : entry.name.endsWith(".tsx") ? [full] : []
      })

    for (const file of walk(componentsDir)) {
      const src = fs.readFileSync(file, "utf8")
      assert.equal(/\bMoreVertical\b/.test(src), false, `Unexpected MoreVertical in ${file}`)
    }

    const optionRoleMenuSrc = fs.readFileSync(
      path.join(componentsDir, "inspector/OptionRoleMenu.tsx"),
      "utf8",
    )
    assert.equal(optionRoleMenuSrc.includes("<Collapsible"), false)
  })
})
