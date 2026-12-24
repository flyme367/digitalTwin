import { useMemo, useRef, useState } from "react"
import { ArrowDownToLine, ArrowUpFromLine, ListOrdered } from "lucide-react"
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogDescription,
  DialogFooter,
} from "@/components/ui/dialog"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { StationSelect } from "@/components/TwinStationTools"
import type { EditableScene } from "@/lib/editorTypes"
import { resolveBindingSourceTables, type TwinDataBindingEvalContext } from "@/lib/twinDataBinding"
import {
  applyLedger,
  defaultLedgerFeed,
  exportLedger,
  importLedger,
  ledgerColumns,
  ledgerLabels,
  ledgerRows,
  ledgerIssues,
  type LedgerFeed,
  type LedgerColumn,
  type LedgerRow,
  downloadStationCsv,
} from "@/lib/twinStationLedger"

type Props = Pick<TwinDataBindingEvalContext, "dataSources" | "resolvedTablesBySourceId"> & {
  scene: EditableScene
  selectedId?: string
  newId: () => string
  onClose: () => void
  onSave: (next: EditableScene, count: number) => void
}

export default function StationLedgerDialog({
  dataSources = [],
  resolvedTablesBySourceId,
  scene,
  selectedId,
  newId,
  onSave,
  onClose,
}: Props) {
  const [rows, setRows] = useState(() => ledgerRows(scene, selectedId))
  const [filter, setFilter] = useState("")
  const [feed, setFeed] = useState(defaultLedgerFeed)
  const [prefix, setPrefix] = useState("PT-")
  const [error, setError] = useState("")
  const [loading, setLoading] = useState(false)
  const file = useRef<HTMLInputElement>(null)
  const tables = useMemo(
    () => resolveBindingSourceTables(feed.sourceId, { dataSources, resolvedTablesBySourceId }),
    [feed.sourceId, dataSources, resolvedTablesBySourceId],
  )
  const table = tables.find((t) => t.id === feed.tableId) ?? tables[0]
  const columns = table?.columns ?? []
  const validation = ledgerIssues(rows, feed, columns, table?.rows)
  const shown = rows.filter((row) =>
    [row.name, row.code, row.id].some((s) => s.toLowerCase().includes(filter.trim().toLowerCase())),
  )
  const groups = new Set(shown.map((row) => row.group))
  const sourceMode = feed.mode === "source"
  const setMode = (mode: string) => {
    setFeed({ ...feed, mode: mode as LedgerFeed["mode"] })
    setError("")
  }
  function pickSource(sourceId: string, tableId?: string) {
    const options = resolveBindingSourceTables(sourceId, { dataSources, resolvedTablesBySourceId })
    const picked = options.find((t) => t.id === tableId) ?? options[0]
    const guess = (choices: string[]) => picked?.columns.find((c) => choices.includes(c.toLowerCase())) ?? ""
    setFeed({
      ...feed,
      sourceId,
      tableId: picked?.id ?? "",
      key: guess(["key", "id", "code", "设备编号", "测点编号", "点号", "tag"]),
      readingField: guess(["reading", "value", "数值", "读数", "测量值"]),
      timestampField: guess(["time", "timestamp", "时间", "更新时间"]),
      staleSeconds: "",
    })
    setError("")
  }
  function select(id: string, selected: boolean) {
    setRows(rows.map((row) => (row.group === id ? { ...row, selected } : row)))
    setError("")
  }
  function edit(item: LedgerRow, field: LedgerColumn, value: string) {
    const shared = field !== "code" && field !== "reading"
    setRows(
      rows.map((row) =>
        row.group !== item.group
          ? row
          : { ...row, selected: true, ...(row === item || shared ? { [field]: value } : {}) },
      ),
    )
    setError("")
  }
  function numberRows() {
    const selected = rows.some((row) => row.selected && groups.has(row.group))
    const used = new Set(rows.map((row) => row.code.trim()))
    let i = 1
    setRows(
      rows.map((row) => {
        if (!groups.has(row.group) || row.code.trim() || row.multi || (selected && !row.selected)) return row
        let code
        do {
          code = prefix.trim() + String(i++).padStart(3, "0")
        } while (used.has(code))
        used.add(code)
        return { ...row, selected: true, code }
      }),
    )
    setError("")
  }
  async function upload(input: File) {
    setLoading(true)
    setError("")
    try {
      if (input.size > 2 * 1024 * 1024) throw Error("台账文件请控制在 2 MB 内。")
      const bytes = await input.arrayBuffer()
      let text = new TextDecoder().decode(bytes)
      if (text.includes("�")) text = new TextDecoder("gb18030").decode(bytes)
      const result = importLedger(rows, text)
      setRows(result)
      setFilter("")
    } catch (e) {
      setError(e instanceof Error ? e.message : "读取失败，请检查表头。")
    } finally {
      setLoading(false)
    }
  }
  function submit() {
    if (validation.message || loading) return
    try {
      onSave(applyLedger(scene, rows, feed, newId), validation.count)
    } catch (e) {
      setError(e instanceof Error ? e.message : "应用台账失败。")
    }
  }
  const sourceField = (key: "key" | "readingField" | "timestampField", label: string) =>
    columns.length ? (
      <StationSelect
        label={label}
        value={feed[key]}
        options={[
          { id: "", label: key === "timestampField" ? "不使用" : "请选择" },
          ...columns.map((c) => ({ id: c, label: c })),
        ]}
        onValue={(v) => setFeed({ ...feed, [key]: v })}
      />
    ) : (
      <Input
        aria-label={label}
        placeholder={label}
        value={feed[key]}
        onChange={(e) => setFeed({ ...feed, [key]: e.target.value })}
        className="h-8 self-end"
      />
    )
  function status(row: LedgerRow) {
    if (!row.selected)
      return row.binding ? (row.binding.fieldMap?.readingMode === "source" ? "数据源" : "模拟") : "未绑定"
    const problem = validation.report.get(row.id)
    if (problem) return <span className="text-destructive">{problem}</span>
    if (sourceMode)
      return validation.source.has(row.code.trim()) ? (
        <span className="text-emerald-500">已匹配</span>
      ) : (
        <span className="text-amber-500">暂无匹配</span>
      )
    return feed.mode === "sample" || row.binding?.fieldMap?.readingMode !== "source" ? "模拟" : "数据源"
  }
  return (
    <Dialog
      open
      onOpenChange={(v) => {
        if (!v) onClose()
      }}
    >
      <DialogContent className="max-h-[94vh] gap-4 overflow-auto sm:max-w-[min(1130px,96vw)]">
        <DialogHeader>
          <DialogTitle>设备台账</DialogTitle>
          <DialogDescription>
            勾选设备，核对测点编号和阈值，再批量关联数据。首次绑定会把独立模型与测点封装为设备。
          </DialogDescription>
        </DialogHeader>
        <div className="flex min-w-0 flex-wrap items-center gap-2">
          <Input
            aria-label="筛选设备"
            placeholder="搜索设备名称或编号"
            className="h-8 w-52"
            value={filter}
            onChange={(e) => setFilter(e.target.value)}
          />
          <Input
            aria-label="编号前缀"
            className="ml-auto h-8 w-24"
            value={prefix}
            onChange={(e) => setPrefix(e.target.value)}
          />
          <Button
            size="sm"
            variant="outline"
            disabled={!shown.some((r) => !r.code.trim())}
            title="只给选中行的空编号赋值，未勾选时填充筛选结果"
            onClick={numberRows}
          >
            <ListOrdered />
            补齐编号
          </Button>
          <Button
            size="sm"
            variant="outline"
            disabled={loading || !rows.length}
            onClick={() => file.current?.click()}
          >
            <ArrowUpFromLine />
            导入 CSV
          </Button>
          <input
            type="file"
            accept=".csv"
            ref={file}
            aria-label="台账 CSV 文件"
            className="hidden"
            onChange={(e) => {
              const f = e.target.files?.[0]
              e.target.value = ""
              if (f) void upload(f)
            }}
          />
          <Button
            size="sm"
            variant="outline"
            disabled={!rows.length}
            onClick={() => downloadStationCsv("设备台账.csv", exportLedger(rows))}
          >
            <ArrowDownToLine />
            导出台账
          </Button>
        </div>
        <div className="max-h-[42vh] min-h-40 min-w-0 overflow-auto rounded-md border">
          <table className="w-full min-w-[880px] text-left text-xs">
            <thead className="sticky top-0 z-10 bg-muted text-muted-foreground">
              <tr>
                <th className="w-9 p-2 text-center">
                  <input
                    type="checkbox"
                    aria-label="全选可见设备"
                    checked={shown.length > 0 && shown.every((r) => r.selected)}
                    disabled={!shown.length}
                    onChange={(e) => {
                      setError("")
                      setRows(
                        rows.map((r) => (groups.has(r.group) ? { ...r, selected: e.target.checked } : r)),
                      )
                    }}
                  />
                </th>
                <th className="w-56 py-2">设备名称</th>
                {ledgerColumns.map((key) => (
                  <th key={key} className={key === "code" ? "w-40 p-2" : "w-24 p-2"}>
                    {ledgerLabels[key]}
                  </th>
                ))}
                <th className="w-28 p-2">状态</th>
              </tr>
            </thead>
            <tbody>
              {shown.map((row) => (
                <tr key={row.id} className={"border-t " + (row.selected ? "bg-primary/5" : "")}>
                  <td className="p-2 text-center">
                    <input
                      type="checkbox"
                      aria-label={"选择 " + row.name}
                      checked={row.selected}
                      onChange={(e) => select(row.group, e.target.checked)}
                    />
                  </td>
                  <td className="max-w-56 py-2 pr-1">
                    <div className="truncate" title={row.name}>
                      {row.name}
                    </div>
                    <div className="mt-1 truncate text-[11px] text-muted-foreground" title={row.id}>
                      {row.multi ? "同组 · " : ""}
                      {row.binding?.sourceId
                        ? (dataSources.find((d) => d.id === row.binding?.sourceId)?.name ??
                          row.binding.sourceId)
                        : row.binding
                          ? "已封装"
                          : "独立模型"}
                    </div>
                  </td>
                  {ledgerColumns.map((key) => (
                    <td className="px-1 py-1.5" key={key}>
                      <Input
                        className="h-8 w-full px-2 text-xs"
                        aria-label={row.name + " " + ledgerLabels[key]}
                        value={row[key]}
                        onChange={(e) => edit(row, key, e.target.value)}
                        readOnly={key === "code" && row.multi}
                        disabled={loading}
                      />
                    </td>
                  ))}
                  <td className="px-2">{status(row)}</td>
                </tr>
              ))}
            </tbody>
          </table>
          {!shown.length && (
            <p className="p-6 text-center text-sm text-muted-foreground">
              {rows.length
                ? "未找到匹配项。"
                : "请先从模型库或「底图与布局」放置独立设备，或添加本地坐标测点。"}
            </p>
          )}
        </div>

        <div className="grid min-w-0 gap-3 rounded-md bg-muted/40 p-3 text-xs">
          <div className="grid min-w-0 items-end gap-3 md:grid-cols-3">
            <StationSelect
              label="批量绑定方式"
              value={feed.mode}
              options={[
                { id: "keep", label: "保留原绑定，新设备用模拟" },
                { id: "sample", label: "使用模拟读数" },
                { id: "source", label: "使用项目数据源" },
              ]}
              onValue={setMode}
            />
            {sourceMode ? (
              <>
                <StationSelect
                  label="项目数据源"
                  value={feed.sourceId}
                  options={[
                    { id: "", label: "请选择数据源" },
                    ...dataSources.map((d) => ({ id: d.id, label: d.name })),
                  ]}
                  onValue={(id) => pickSource(id)}
                />
                <StationSelect
                  label="数据表"
                  value={feed.tableId}
                  options={
                    tables.length
                      ? tables.map((t) => ({ id: t.id, label: t.name }))
                      : [{ id: "", label: "默认表" }]
                  }
                  onValue={(id) => pickSource(feed.sourceId, id)}
                />
              </>
            ) : (
              <div className="pb-1 text-muted-foreground md:col-span-2">
                导出的 CSV 可直接修改后导回。按设备ID匹配，留空时按唯一设备名称匹配。
              </div>
            )}
          </div>
          {sourceMode && (
            <>
              <div className="grid min-w-0 grid-cols-2 gap-3 md:grid-cols-4">
                {sourceField("key", "编号列")}
                {sourceField("readingField", "读数列")}
                {sourceField("timestampField", "时间列")}
                <label className="grid gap-1.5" htmlFor="station-ledger-ttl">
                  过期秒数
                  <Input
                    id="station-ledger-ttl"
                    type="number"
                    className="h-8"
                    min="0"
                    value={feed.staleSeconds}
                    placeholder="0 表示不判断"
                    onChange={(e) => setFeed({ ...feed, staleSeconds: e.target.value })}
                  />
                </label>
              </div>
              <p className="text-muted-foreground">
                {!dataSources.length
                  ? "先在「数据」中连接数据源，再返回台账。"
                  : !table?.rows.length
                    ? "数据源暂无样本，运行时将按填写的字段匹配。"
                    : "按当前数据表预览，暂无匹配的测点将显示为无数据。"}
              </p>
            </>
          )}
          {rows.some((r) => r.multi) && (
            <p className="text-muted-foreground">
              同一标牌上的测点会一起选中，共用数据源、单位和阈值。原有分组编号保留。
            </p>
          )}
        </div>
        <DialogFooter className="items-center">
          <div className="mr-auto flex min-w-0 flex-wrap items-center gap-3 text-xs">
            <span>
              已选 {validation.count} / {rows.length} 个测点
            </span>
            {(error || validation.message) && (
              <span
                role="alert"
                className={error || validation.count ? "text-destructive" : "text-muted-foreground"}
              >
                {error || validation.message}
              </span>
            )}
          </div>
          <Button variant="outline" onClick={onClose}>
            取消
          </Button>
          <Button disabled={loading || !!validation.message} onClick={submit}>
            应用台账
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
