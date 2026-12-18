import type { WidgetConfig } from "@/lib/editorTypes"

export type TextKind = "metric" | "table" | "report" | "tableIndex" | "change" | "single" | "multiline" | "wordCloud" | "flip"
export type TextWord = { label: string; weight: number }
export type TextPreset = {
  id: string
  name: string
  category: string
  kind: TextKind
  size: [number, number]
  fontSize: number
  config: WidgetConfig
}

const columns = ["姓名", "年龄", "性别"]
const rows = [["小刘", "36", "男"], ["小张", "18", "女"], ["小李", "25", "男"], ["小徐", "20", "女"]]
const words: TextWord[] = [
  ["India", 96], ["China", 88], ["United States", 82], ["Indonesia", 64], ["Brazil", 70],
  ["Nigeria", 58], ["Pakistan", 48], ["Bangladesh", 44], ["Russia", 52], ["Mexico", 46],
  ["Japan", 42], ["Ethiopia", 38], ["Philippines", 40], ["Egypt", 36], ["Vietnam", 34],
  ["Germany", 30], ["Turkey", 32], ["Iran", 28], ["Thailand", 26], ["France", 24],
  ["Kenya", 22], ["Colombia", 20], ["Spain", 18], ["Argentina", 16], ["Algeria", 14], ["Canada", 12],
].map(([label, weight]) => ({ label: String(label), weight: Number(weight) }))

/** The 11 text entries in the reference component catalog. */
export const textCatalog: TextPreset[] = [
  { id: "text-metric", name: "基础普通指标卡", category: "指标卡", kind: "metric", size: [220, 110], fontSize: 36, config: { value: "12345", textAlign: "left" } },
  { id: "text-table", name: "基础数据表格", category: "数据表格", kind: "table", size: [420, 240], fontSize: 18, config: { title: "基础数据表格", textAlign: "left", textColumns: columns, textRows: rows } },
  { id: "text-report", name: "中国式报表", category: "数据表格", kind: "report", size: [520, 300], fontSize: 16, config: { textColumns: Array.from({ length: 12 }, (_, index) => String.fromCharCode(65 + index)), textRows: Array.from({ length: 10 }, () => Array(12).fill("")) } },
  { id: "text-table-index", name: "基础表格（含序号列）", category: "数据表格", kind: "tableIndex", size: [420, 240], fontSize: 18, config: { title: "基础表格", textAlign: "left", textColumns: columns, textRows: rows } },
  { id: "text-change-flat", name: "数据变化-保持不变", category: "数据变化", kind: "change", size: [200, 100], fontSize: 30, config: { trend: "0%", textShowValue: false } },
  { id: "text-change-up", name: "数据变化-上升", category: "数据变化", kind: "change", size: [200, 100], fontSize: 30, config: { trend: "+50%", textShowValue: false } },
  { id: "text-change-down", name: "数据变化-下降", category: "数据变化", kind: "change", size: [200, 100], fontSize: 30, config: { trend: "-50%", textShowValue: false } },
  { id: "text-single", name: "基础单行文本", category: "单行文本", kind: "single", size: [300, 64], fontSize: 24, config: { content: "双击修改文字", textAlign: "left" } },
  { id: "text-multiline", name: "基础多行文本", category: "多行文本", kind: "multiline", size: [300, 130], fontSize: 24, config: { content: "基础多行文本\n基础多行文本\n基础多行文本", textAlign: "left" } },
  { id: "text-word-cloud", name: "基础词云", category: "词云", kind: "wordCloud", size: [420, 260], fontSize: 24, config: { title: "基础词云", textAlign: "left", textWords: words } },
  { id: "text-flip-counter", name: "翻牌器", category: "翻牌器", kind: "flip", size: [260, 90], fontSize: 36, config: { value: "123.45", textAlign: "left" } },
]

const byId = new Map(textCatalog.map((entry) => [entry.id, entry]))
export function textPresetForLayer(layer: { presetId?: string }): TextPreset | undefined {
  return layer.presetId ? byId.get(layer.presetId) : undefined
}

export function textDefaults(entry: TextPreset): WidgetConfig {
  return structuredClone(entry.config)
}
