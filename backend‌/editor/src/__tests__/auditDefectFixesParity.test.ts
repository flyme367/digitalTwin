import assert from "node:assert/strict"
import fs from "node:fs"
import path from "node:path"
import { describe, it } from "node:test"
import React from "react"
import { renderToStaticMarkup } from "react-dom/server"
import { ByteBuffer } from "flatbuffers"

import { TooltipProvider } from "@/components/ui/tooltip"
import { ControlConfigPanel } from "@/components/inspector/ControlConfigPanel"
import { collectAllDataSourceFields } from "@/components/inspector/DynamicDataFieldsSection"
import { encodeControlSnapshot } from "@/controls/wire"
import { ControlSnapshot } from "@/controls/protocol/control"
import { newControl } from "@/controls/catalog"
import { CONTROL_INTERACTION_SPECS } from "@/controls/controlInteractions"
import {
  controlEntryToKitCatalogEntry,
  darkControlEntries,
  lightControlEntries,
  type ControlReferenceEntry,
} from "@/controls/referenceCatalog"
import { evaluateOptionRoleOverrides } from "@/lib/optionRoleRuntime"
import { applyResponsiveBoardLayout } from "@/lib/boardResponsiveLayout"
import type { EditableLayer } from "@/lib/editorTypes"
import type { DataSourceDef } from "@/lib/api"
import {
  applyKitRuntimeToLayers,
  handleKitLayerClick,
  hydrateKitLayerPublicData,
  kitChoiceItems,
} from "@/kits/runtime"
import { importKitToLayers } from "@/kits/importer"
import { encodeKitSnapshot } from "@/kits/wire"
import { KitSnapshot } from "@/kits/protocol/kit-snapshot"
import { defaultKitWeatherSample, kitWeatherCity } from "@/kits/weather"
import type { ReferenceKitWidget } from "@/kits/types"
import { defaultMediaState } from "@/media/catalog"
import { encodeMediaSnapshot } from "@/media/wire"
import { MediaAnim as Anim, MediaSnapshot } from "@/media/protocol/media"
import { serializeCanvasDocument } from "@/lib/twinRenderer"
import { CanvasDocumentSnapshot } from "@/lib/generated/canvas-document/canvas_document"

const KITS_ROOT = path.resolve(process.cwd(), "backend\u200c/kits")

function readControlTemplate(entry: ControlReferenceEntry): ReferenceKitWidget {
  const rel = entry.template.replace(/^\/kits\//, "")
  return JSON.parse(fs.readFileSync(path.join(KITS_ROOT, rel), "utf8")) as ReferenceKitWidget
}

describe("Full Component Audit Defect Fixes Regression Suite", () => {
  it("Phase A: scans all tables/sheets, isolates metric title/value bindings, hydrates kit public data, and evaluates persisted fieldMappings/dataBinding", () => {
    const multiSheetSource: DataSourceDef = {
      id: "ds-multi",
      name: "多Sheet数据源",
      type: "excel",
      endpoint: "",
      refreshSec: 0,
      sampleJson: "",
      updatedAt: "",
      tables: [
        {
          id: "t-metrics",
          name: "指标表",
          columns: ["label", "amount"],
          rows: [{ label: "总产量", amount: 9876 }],
        },
        {
          id: "t-regions",
          name: "区域表",
          columns: ["opt_label", "city"],
          rows: [
            { opt_label: "华东区域", city: "宁波市", condition: "大雨", temperature: "19℃" },
            { opt_label: "华北区域", city: "北京市", condition: "晴", temperature: "22℃" },
            { opt_label: "华南区域", city: "广州市", condition: "多云", temperature: "28℃" },
          ],
        },
      ],
    }

    const allFields = collectAllDataSourceFields([multiSheetSource])
    assert.ok(allFields.some((f) => f.tableId === "t-metrics" && f.fieldName === "amount"))
    assert.ok(allFields.some((f) => f.tableId === "t-regions" && f.fieldName === "opt_label"))
    assert.ok(allFields.some((f) => f.tableId === "t-regions" && f.fieldName === "condition"))

    // DEF-METRIC-04: binding title must not overwrite value
    const metricLayer: EditableLayer = {
      id: "l-metric",
      name: "指标卡",
      presetId: "text-metric",
      category: "text",
      center: [0, 0, 0],
      size: [2, 1, 1],
      color: [1, 1, 1],
      widgetConfig: {
        title: "默认标题",
        value: "1234",
        unit: "kWh",
        fieldMappings: [
          {
            id: "m1",
            sourceId: "ds-multi",
            tableId: "t-metrics",
            sourceField: "label",
            targetProp: "title",
          },
          {
            id: "m2",
            sourceId: "ds-multi",
            tableId: "t-metrics",
            sourceField: "amount",
            targetProp: "value",
          },
        ],
      },
    }
    const evaluatedMetric = evaluateOptionRoleOverrides(metricLayer, {
      dataSources: [multiSheetSource],
      conditionContext: { conditions: [], sources: {} },
    })
    assert.equal(evaluatedMetric.widgetConfig?.title, "总产量")
    assert.equal(evaluatedMetric.widgetConfig?.value, "9876")
    assert.equal(evaluatedMetric.widgetConfig?.unit, "kWh")

    // DEF-DROP-02 / kit public data hydration
    const ddEntry = darkControlEntries.find((e) => e.controlKind === "dropdown")!
    const ddLayer = importKitToLayers(
      controlEntryToKitCatalogEntry(ddEntry),
      readControlTemplate(ddEntry),
      { boardWidthPx: 1920, boardHeightPx: 1080 },
    )[0]!
    const boundDd: EditableLayer = {
      ...ddLayer,
      kit: {
        ...ddLayer.kit!,
        source: {
          ...ddLayer.kit!.source,
          options: {
            ...ddLayer.kit!.source.options,
            "dropdown-option-setting": "data",
            "dropdown-item-fields": ["opt_label"],
            __dt_source_mode: "public",
            __dt_public_source_id: "ds-multi",
            __dt_public_table_id: "t-regions",
          },
          privateData: {
            ...(ddLayer.kit!.source.privateData as Record<string, unknown>),
            fields: [{ uid: "opt_label", alias: "opt_label" }],
            relatedFields: { "dropdown-item-fields": ["opt_label"] },
          },
        },
      },
    }
    const hydrated = hydrateKitLayerPublicData(boundDd, [multiSheetSource])
    const items = kitChoiceItems(hydrated.kit!.source)
    assert.deepEqual(
      items.map((item) => item.label),
      ["华东区域", "华北区域", "华南区域"],
    )
  })

  it("Phase B: syncs text fontSize and encodes new native FlatBuffers text fields cleanly", () => {
    const textLayer: EditableLayer = {
      id: "l-txt",
      name: "数据表格",
      presetId: "text-report",
      category: "text",
      center: [0, 0, 0],
      size: [4, 0.1, 3],
      color: [0.9, 0.9, 0.9],
      fontSize: 18,
      widgetConfig: {
        title: "能耗报表",
        fontSize: 28,
        fontSpacing: 2,
        italic: true,
        textColumns: ["项目", "数值"],
        textRows: [
          ["水泵", "100"],
          ["合计", "=SUM(B1:B1)"],
        ],
        reportConfig: {
          mergedCells: [{ row: 0, col: 0, rowSpan: 1, colSpan: 2 }],
          cellStyles: { "1,1": { bold: true, color: "#38bdf8" } },
        },
      },
    }
    const docResult = serializeCanvasDocument({
      activeBoard: {
        id: "b1",
        name: "主看板",
        scene: { view: "board", cuboids: [textLayer] },
      },
      mode: "editor",
    })
    const doc = CanvasDocumentSnapshot.getRootAsCanvasDocumentSnapshot(
      new ByteBuffer(docResult.snapshot),
    )
    const layer = doc.activeBoard()!.layers(0)!
    assert.equal(layer.style()!.fontSize(), 28)
    const wc = layer.widgetConfig()!
    assert.equal(wc.fontSpacing(), 2)
    assert.equal(wc.italic(), true)
    assert.equal(wc.reportMergesLength(), 1)
    assert.equal(wc.reportCellStylesLength(), 1)
  })

  it("Phase C: preserves postProcess 0 values, single-image Slide/Flip, empty monitor defaults, and PDF system default font", () => {
    const imgState = defaultMediaState("image")
    imgState.postProcess = { contrast: 0, saturate: 0, brightness: 0, hue: 0, blur: 0 }
    imgState.playAnimation = true
    imgState.animType = "slide"
    const encodedImg = encodeMediaSnapshot({ id: "m-img", media: imgState })
    const decodedImg = MediaSnapshot.getRootAsMediaSnapshot(new ByteBuffer(encodedImg))
    assert.equal(decodedImg.postProcess()!.saturate(), 0)
    assert.equal(decodedImg.postProcess()!.contrast(), 0)
    assert.equal(decodedImg.postProcess()!.brightness(), 0)
    assert.equal(decodedImg.animType(), Anim.Slide)

    imgState.animType = "flip"
    const decodedFlip = MediaSnapshot.getRootAsMediaSnapshot(
      new ByteBuffer(encodeMediaSnapshot({ id: "m-img", media: imgState })),
    )
    assert.equal(decodedFlip.animType(), Anim.Flip)

    const monitorState = defaultMediaState("monitor")
    assert.deepEqual(monitorState.srcs, [])
    assert.equal(monitorState.flvSrc, "")

    const pdfState = defaultMediaState("pdf")
    assert.equal(pdfState.buttonFont?.family, "系统默认字体")
  })

  it("Phase D1: fixes timing countdown, tree collapse, popup child header, timeSelect format, timeSlider date, weather Ningbo & icon matching, nested group responsive layout, and searchTrigger", () => {
    // Timing countdown
    const timingEntry = darkControlEntries.find((e) => e.controlKind === "timer")!
    const timingLayer = importKitToLayers(
      controlEntryToKitCatalogEntry(timingEntry),
      readControlTemplate(timingEntry),
      { boardWidthPx: 1920, boardHeightPx: 1080 },
    )[0]!
    const countdownLayer: EditableLayer = {
      ...timingLayer,
      kit: {
        ...timingLayer.kit!,
        source: {
          ...timingLayer.kit!.source,
          options: {
            ...timingLayer.kit!.source.options,
            "timing-mode": "anticlockwise",
            "timing-duration": 120,
          },
        },
      },
    }
    const timingSnap = KitSnapshot.getRootAsKitSnapshot(
      new ByteBuffer(encodeKitSnapshot(countdownLayer)!.snapshot),
    )
    assert.equal(timingSnap.subtext(), "anticlockwise")
    assert.equal(timingSnap.controlMax(), 120)

    // Tree collapse persistence via handleKitLayerClick("expand:0")
    const treeEntry = darkControlEntries.find((e) => e.controlKind === "tree")!
    const treeLayers = importKitToLayers(
      controlEntryToKitCatalogEntry(treeEntry),
      readControlTemplate(treeEntry),
      { boardWidthPx: 1920, boardHeightPx: 1080 },
    )
    const treeRoot = treeLayers[0]!
    const collapsedOv = handleKitLayerClick(treeLayers, treeRoot.id, {}, "expand:0")
    assert.ok((collapsedOv.collapsedTreeKeysByLayerId?.[treeRoot.id]?.length ?? 0) === 1)
    const appliedTree = applyKitRuntimeToLayers(treeLayers, collapsedOv)[0]!
    const treeSnap = KitSnapshot.getRootAsKitSnapshot(
      new ByteBuffer(encodeKitSnapshot(appliedTree)!.snapshot),
    )
    assert.ok(treeSnap.items(0)!.value()!.endsWith("|0"))

    // Popup child header suppression & close-btn-color
    const lightPopupEntry = lightControlEntries.find((e) => e.controlKind === "dialog")!
    const popupRoot = importKitToLayers(
      controlEntryToKitCatalogEntry(lightPopupEntry),
      readControlTemplate(lightPopupEntry),
      { boardWidthPx: 1920, boardHeightPx: 1080 },
    )[0]!
    const popupSnap = KitSnapshot.getRootAsKitSnapshot(
      new ByteBuffer(encodeKitSnapshot(popupRoot)!.snapshot),
    )
    assert.equal(popupSnap.text(), "")
    assert.equal((popupSnap.controlFlags() & 8) !== 0, true)
    assert.equal(popupSnap.tableEvenBg() >>> 0, 0x181818ff)

    // TimeSelect custom date-format & time-format
    const tsEntry = darkControlEntries.find((e) => e.controlKind === "timePicker")!
    const tsLayer = importKitToLayers(
      controlEntryToKitCatalogEntry(tsEntry),
      readControlTemplate(tsEntry),
      { boardWidthPx: 1920, boardHeightPx: 1080 },
    )[0]!
    const customTs: EditableLayer = {
      ...tsLayer,
      kit: {
        ...tsLayer.kit!,
        source: {
          ...tsLayer.kit!.source,
          options: {
            ...tsLayer.kit!.source.options,
            "time-default-select": "currentTime",
            "date-format": "YYYY/MM/DD",
            "time-format": "HH:mm:ss",
          },
        },
      },
    }
    const tsSnap = KitSnapshot.getRootAsKitSnapshot(
      new ByteBuffer(encodeKitSnapshot(customTs)!.snapshot),
    )
    assert.match(tsSnap.text() ?? "", /^\d{4}\/\d{2}\/\d{2} \d{2}:\d{2}:\d{2}$/)

    // TimeSlider dynamic date (no hardcoded 2026-06-18 when selected-date unset)
    const sliderEntry = darkControlEntries.find((e) => e.controlKind === "timeProgress")!
    const sliderTpl = readControlTemplate(sliderEntry)
    delete (sliderTpl.options as Record<string, unknown>)["selected-date"]
    delete (sliderTpl.options as Record<string, unknown>)["current-time"]
    const sliderLayer = importKitToLayers(controlEntryToKitCatalogEntry(sliderEntry), sliderTpl, {
      boardWidthPx: 1920,
      boardHeightPx: 1080,
    })[0]!
    const sliderSnap = KitSnapshot.getRootAsKitSnapshot(
      new ByteBuffer(encodeKitSnapshot(sliderLayer)!.snapshot),
    )
    const todayYear = String(new Date().getFullYear())
    assert.ok((sliderSnap.subtext() ?? "").includes(todayYear))

    // Weather Ningbo & 3-day forecast & bound row override
    assert.equal(kitWeatherCity(330200), "宁波市")
    const nbDay0 = defaultKitWeatherSample({ "data-city": 330200, "weather-day": 0 })
    const nbDay1 = defaultKitWeatherSample({ "data-city": 330200, "weather-day": 1 })
    assert.equal(nbDay0.city, "宁波市")
    assert.notEqual(nbDay0.condition, nbDay1.condition)
    const boundWeather = defaultKitWeatherSample({ "data-city": 110000 }, undefined, {
      city: "杭州市",
      condition: "雷阵雨",
      temperature: "27",
    })
    assert.equal(boundWeather.city, "杭州市")
    assert.equal(boundWeather.condition, "雷阵雨")
    assert.equal(boundWeather.temperature, "27℃")

    // Search trigger alias
    const searchTriggers = CONTROL_INTERACTION_SPECS["widget.basic.search"]!.triggers.map(
      (t) => t.value,
    )
    assert.ok(searchTriggers.includes("searchTrigger"))
    assert.ok(searchTriggers.includes("searcjTrigger"))

    // Nested 分组面板 responsive layout
    const groupPanel: EditableLayer = {
      id: "grp-1",
      name: "分组面板",
      presetId: "kit-panel",
      category: "control",
      center: [0, 0, 0],
      size: [8, 0.1, 4.5],
      color: [1, 1, 1],
      kit: {
        templateId: "panel",
        widgetType: "widget.group.panel",
        sourceUid: "grp-uid",
        source: {
          uid: "grp-uid",
          type: "widget.group.panel",
          options: { "responsive-x": "scale", "responsive-y": "scale" },
        },
      },
    }
    const childInGroup: EditableLayer = {
      id: "child-1",
      name: "子组件",
      parentId: "grp-1",
      presetId: "text-title",
      category: "text",
      center: [2, 0, 0],
      size: [2, 0.1, 1],
      color: [1, 1, 1],
      widgetConfig: { fluidWidthType: "right", fluidHeightType: "top" },
    }
    const resized = applyResponsiveBoardLayout([groupPanel, childInGroup], 1920, 1080, 3840, 1080)
    const resizedGroup = resized[0]!
    const resizedChild = resized[1]!
    // Child anchored to right edge of scaled group should move right along with group's expanded right edge
    assert.ok(resizedChild.center[0] > childInGroup.center[0])
    assert.ok(resizedChild.center[0] <= resizedGroup.center[0] + resizedGroup.size[0] / 2)
  })

  it("Phase D2: fixes legacy rgba parsing, universal ControlStyle packing, clock/timer/calendar wire options, and ControlConfigPanel sections", () => {
    const panelCtl = newControl("groupPanel")
    panelCtl.background = "#123"
    panelCtl.boxStyle = { fontSize: 16, textColor: "rgba(255, 128, 0, 0.5)", italic: true }
    const snap = ControlSnapshot.getRootAsControlSnapshot(
      new ByteBuffer(encodeControlSnapshot({ id: "c1", name: "面板", color: "#fff", control: panelCtl })),
    )
    assert.equal(snap.background() >>> 0, 0x112233ff)
    assert.ok(snap.style() !== null, "ControlStyle must be packed for non-dropdown/button/switch/slider controls")
    assert.equal(snap.style()!.fontSize(), 16)

    const clockCtl = newControl("clock")
    clockCtl.timeFormat = "YYYY/MM/DD"
    const clockSnap = ControlSnapshot.getRootAsControlSnapshot(
      new ByteBuffer(
        encodeControlSnapshot(
          { id: "c-clk", name: "时间", color: "#fff", control: clockCtl },
          new Date(2026, 4, 9, 14, 5, 6),
        ),
      ),
    )
    assert.equal(clockSnap.value(), "2026/05/09")

    const calCtl = newControl("calendar")
    calCtl.calendarYear = 2025
    calCtl.calendarMonth = 2
    calCtl.selectedDate = "2025-02-14"
    const calSnap = ControlSnapshot.getRootAsControlSnapshot(
      new ByteBuffer(encodeControlSnapshot({ id: "c-cal", name: "日历", color: "#fff", control: calCtl })),
    )
    assert.equal(calSnap.year(), 2025)
    assert.equal(calSnap.month(), 2)
    assert.equal(calSnap.daysInMonth(), 28)
    assert.equal(calSnap.today(), 14)

    // Legacy ControlConfigPanel renders border/background/options/basic-text sections & italic button
    const btnLayer: EditableLayer = {
      id: "legacy-btn",
      name: "按钮",
      presetId: "control-button",
      category: "control",
      center: [0, 0, 0],
      size: [2, 0.1, 0.5],
      color: [0.3, 0.6, 1],
      control: newControl("button"),
    }
    const html = renderToStaticMarkup(
      React.createElement(
        TooltipProvider,
        null,
        React.createElement(ControlConfigPanel, {
          layer: btnLayer,
          disabled: false,
          onUpdateLayer: () => {},
        }),
      ),
    )
    assert.ok(html.includes("文本与状态"))
    assert.ok(html.includes("边框设置"))
    assert.ok(html.includes("背景设置"))
    assert.ok(html.includes("组件封面"))
  })
})
