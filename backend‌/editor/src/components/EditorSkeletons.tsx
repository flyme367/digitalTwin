import type { ReactNode } from "react"
import { CanvasLoadingOverlay, type CanvasLoadingStage } from "@/components/CanvasLoadingOverlay"
import { Card, CardContent, CardFooter, CardHeader } from "@/components/ui/card"
import { Separator } from "@/components/ui/separator"
import { Skeleton } from "@/components/ui/skeleton"
import { cn } from "@/lib/utils"

const LAYER_ROW_SPECS = [
  { indent: 0, widthClass: "w-20" },
  { indent: 12, widthClass: "w-16" },
  { indent: 12, widthClass: "w-20" },
  { indent: 0, widthClass: "w-24" },
  { indent: 12, widthClass: "w-16" },
  { indent: 0, widthClass: "w-18" },
  { indent: 0, widthClass: "w-22" },
] as const

const INSPECTOR_SECTIONS = [
  {
    titleWidth: "w-16",
    hasPreviewBox: false,
    rows: [
      { labelWidth: "w-14", split: true },
      { labelWidth: "w-16", split: false },
      { labelWidth: "w-14", split: false },
    ],
  },
  {
    titleWidth: "w-20",
    hasPreviewBox: true,
    rows: [
      { labelWidth: "w-16", split: false },
      { labelWidth: "w-14", split: false },
    ],
  },
  {
    titleWidth: "w-14",
    hasPreviewBox: false,
    rows: [
      { labelWidth: "w-16", split: false },
      { labelWidth: "w-12", split: false },
    ],
  },
] as const

const ASSET_CARD_COUNT_DEFAULT = 6
const ASSET_FOLDER_WIDTHS = ["w-20", "w-24", "w-16", "w-28"] as const
const RESPONSE_LINE_WIDTHS = ["w-3/4", "w-full", "w-5/6", "w-2/3", "w-4/5"] as const
const RULER_X_TICKS = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11] as const
const RULER_Y_TICKS = [0, 1, 2, 3, 4, 5, 6, 7] as const

export function EditorToolbarSkeleton({ className }: { className?: string }) {
  return (
    <header
      aria-hidden="true"
      data-slot="editor-toolbar-skeleton"
      className={cn(
        "flex h-9 shrink-0 items-center justify-between border-b border-border bg-card px-3",
        className,
      )}
    >
      <div className="flex h-full items-center gap-2.5">
        {[0, 1, 2, 3, 4, 5].map((index) => (
          <div key={index} className="flex items-center gap-2.5">
            <Skeleton className="h-4 w-11 rounded-[2px]" />
            {index < 5 && <Separator orientation="vertical" className="h-4" />}
          </div>
        ))}
      </div>
      <div className="flex items-center gap-2 pr-1">
        <Skeleton className="size-6 rounded-[2px]" />
        <Skeleton className="size-[25px] rounded-full" />
        <Skeleton className="h-[27px] w-[68px] rounded-[3px]" />
        <Skeleton className="h-[27px] w-[88px] rounded-[3px]" />
      </div>
    </header>
  )
}

export function LayerPanelSkeleton({ className }: { className?: string }) {
  return (
    <aside
      aria-hidden="true"
      data-slot="layer-panel-skeleton"
      className={cn(
        "flex h-full min-h-0 w-[160px] shrink-0 flex-col border-r border-border bg-background",
        className,
      )}
    >
      <div className="flex h-10 shrink-0 items-center justify-between gap-1 border-b border-border bg-card px-2">
        <div className="flex items-center gap-1.5">
          <Skeleton className="size-3.5 rounded-[2px]" />
          <Skeleton className="h-3.5 w-14 rounded-[2px]" />
        </div>
        <div className="flex items-center gap-1">
          <Skeleton className="size-5 rounded-[2px]" />
          <Skeleton className="size-5 rounded-[2px]" />
        </div>
      </div>
      <div className="flex flex-col gap-1.5 px-2 py-2.5">
        {LAYER_ROW_SPECS.map((row, index) => (
          <div
            key={index}
            style={row.indent > 0 ? { paddingLeft: row.indent } : undefined}
            className="flex h-[22px] items-center gap-1.5"
          >
            <Skeleton className="size-3.5 shrink-0 rounded-[2px]" />
            <Skeleton className={cn("h-3 rounded-[2px]", row.widthClass)} />
          </div>
        ))}
      </div>
    </aside>
  )
}

export function ComponentRailSkeleton({ className }: { className?: string }) {
  return (
    <aside
      aria-hidden="true"
      data-slot="component-rail-skeleton"
      className={cn(
        "flex h-full min-h-0 w-[50px] shrink-0 flex-col border-r border-border bg-card",
        className,
      )}
    >
      <div className="flex h-10 w-full shrink-0 items-center justify-center border-b border-border">
        <Skeleton className="size-5 rounded-[2px]" />
      </div>
      <div className="flex flex-col items-center">
        {[0, 1, 2, 3, 4, 5, 6, 7].map((index) => (
          <div
            key={index}
            className="flex h-[52px] w-full flex-col items-center justify-center gap-1.5"
          >
            <Skeleton className="size-4 rounded-[2px]" />
            <Skeleton className="h-2.5 w-7 rounded-[2px]" />
          </div>
        ))}
      </div>
    </aside>
  )
}

export function InspectorPanelSkeleton({ className }: { className?: string }) {
  return (
    <aside
      aria-hidden="true"
      data-slot="inspector-panel-skeleton"
      className={cn(
        "flex h-full min-h-0 w-[288px] shrink-0 flex-col border-l border-border bg-background",
        className,
      )}
    >
      <div className="flex h-10 shrink-0 items-center gap-1.5 border-b border-border px-2.5">
        <Skeleton className="size-3.5 rounded-[2px]" />
        <Skeleton className="h-3.5 w-24 rounded-[2px]" />
      </div>
      <div className="flex h-9 shrink-0 items-center justify-between gap-2 border-b border-border px-2.5">
        <div className="flex h-full items-center gap-3">
          {[0, 1, 2, 3].map((index) => (
            <div
              key={index}
              className={cn(
                "flex h-full items-center border-b-2",
                index === 0 ? "border-primary/60" : "border-transparent",
              )}
            >
              <Skeleton className="h-3.5 w-8 rounded-[2px]" />
            </div>
          ))}
        </div>
        <Skeleton className="h-6 w-16 rounded-[2px]" />
      </div>
      <div className="flex min-h-0 flex-1 flex-col gap-4 overflow-hidden p-3">
        {INSPECTOR_SECTIONS.map((section, sectionIndex) => (
          <div key={sectionIndex} className="flex flex-col gap-2.5">
            {sectionIndex > 0 && <Separator />}
            <Skeleton className={cn("h-3.5 rounded-[2px]", section.titleWidth)} />
            <div className="flex flex-col gap-2">
              {section.rows.map((row, rowIndex) => (
                <div key={rowIndex} className="flex items-center gap-2">
                  <Skeleton className={cn("h-3 shrink-0 rounded-[2px]", row.labelWidth)} />
                  {row.split ? (
                    <div className="flex min-w-0 flex-1 gap-1.5">
                      <Skeleton className="h-6 flex-1 rounded-[2px]" />
                      <Skeleton className="h-6 flex-1 rounded-[2px]" />
                    </div>
                  ) : (
                    <Skeleton className="h-6 flex-1 rounded-[2px]" />
                  )}
                </div>
              ))}
              {section.hasPreviewBox && <Skeleton className="h-16 w-full rounded-[3px]" />}
            </div>
          </div>
        ))}
      </div>
    </aside>
  )
}

export function BoardTabsSkeleton({ className }: { className?: string }) {
  return (
    <div
      aria-hidden="true"
      data-slot="board-tabs-skeleton"
      className={cn(
        "flex h-10 shrink-0 items-center justify-between border-t border-border bg-card px-2.5",
        className,
      )}
    >
      <div className="flex h-full items-center gap-2">
        <Skeleton className="h-5 w-11 rounded-[2px]" />
        <Separator orientation="vertical" className="h-5" />
        <div className="flex h-full items-center border-t-2 border-primary/50 px-2">
          <Skeleton className="h-5 w-24 rounded-[2px]" />
        </div>
        <Skeleton className="size-5 rounded-[2px]" />
        <Separator orientation="vertical" className="h-5" />
        <Skeleton className="h-5 w-11 rounded-[2px]" />
      </div>
      <div className="flex w-[150px] shrink-0 items-center justify-end gap-2">
        <Skeleton className="h-5 w-12 rounded-[2px]" />
        <Skeleton className="size-5 rounded-[2px]" />
        <Skeleton className="size-5 rounded-[2px]" />
        <Skeleton className="size-5 rounded-[2px]" />
      </div>
    </div>
  )
}

export type EditorShellSkeletonProps = {
  stage?: CanvasLoadingStage
  overlay?: ReactNode
  className?: string
}

export function EditorShellSkeleton({
  stage = "opening",
  overlay,
  className,
}: EditorShellSkeletonProps) {
  const renderedOverlay =
    overlay !== undefined ? overlay : <CanvasLoadingOverlay stage={stage} />

  return (
    <main
      data-slot="editor-shell-skeleton"
      aria-busy="true"
      aria-label="正在加载编辑器"
      className={cn(
        "editor-shell fixed inset-0 z-40 flex h-dvh w-screen flex-col overflow-hidden border-l-4 border-border bg-background text-foreground",
        className,
      )}
    >
      <EditorToolbarSkeleton />
      <div className="flex min-h-0 flex-1 overflow-hidden">
        <LayerPanelSkeleton />
        <div aria-hidden="true" className="w-[6px] shrink-0 bg-background" />
        <ComponentRailSkeleton />
        <div className="flex min-w-0 flex-1 flex-col overflow-hidden">
          <div className="flex min-h-0 flex-1 flex-col overflow-hidden bg-[var(--canvas-bg)]">
            <div
              aria-hidden="true"
              data-slot="viewport-ruler-x-skeleton"
              className="flex h-[25px] shrink-0 border-b border-border bg-[var(--ruler-bg)]"
            >
              <div className="w-[24px] shrink-0 border-r border-border" />
              <div className="flex flex-1 items-end justify-between px-4 pb-1">
                {RULER_X_TICKS.map((tick) => (
                  <Skeleton key={tick} className="h-2 w-4 rounded-[1px] opacity-55" />
                ))}
              </div>
            </div>
            <div className="flex min-h-0 flex-1 overflow-hidden">
              <div
                aria-hidden="true"
                data-slot="viewport-ruler-y-skeleton"
                className="flex w-[24px] shrink-0 flex-col items-end justify-between border-r border-border bg-[var(--ruler-bg)] py-4 pr-1"
              >
                {RULER_Y_TICKS.map((tick) => (
                  <Skeleton key={tick} className="h-4 w-2 rounded-[1px] opacity-55" />
                ))}
              </div>
              <div className="relative flex min-h-0 min-w-0 flex-1 items-center justify-center overflow-hidden bg-[var(--canvas-bg)] p-6">
                <div
                  aria-hidden="true"
                  data-slot="viewport-board-skeleton"
                  className="flex aspect-video w-full max-w-4xl flex-col gap-3 rounded-[4px] border border-border bg-[var(--sheet-bg)]/75 p-4 shadow-lg"
                >
                  <div className="flex items-center justify-between gap-3">
                    <Skeleton className="h-4 w-24 rounded-[2px]" />
                    <Skeleton className="h-5 w-56 rounded-[2px]" />
                    <Skeleton className="h-4 w-24 rounded-[2px]" />
                  </div>
                  <div className="grid min-h-0 flex-1 grid-cols-12 gap-3">
                    <div className="col-span-3 flex min-h-0 flex-col gap-3">
                      <Skeleton className="flex-1 rounded-[3px]" />
                      <Skeleton className="flex-1 rounded-[3px]" />
                    </div>
                    <div className="col-span-6 flex min-h-0 flex-col gap-3">
                      <div className="grid grid-cols-3 gap-2.5">
                        <Skeleton className="h-10 rounded-[3px]" />
                        <Skeleton className="h-10 rounded-[3px]" />
                        <Skeleton className="h-10 rounded-[3px]" />
                      </div>
                      <Skeleton className="flex-1 rounded-[3px]" />
                    </div>
                    <div className="col-span-3 flex min-h-0 flex-col gap-3">
                      <Skeleton className="flex-1 rounded-[3px]" />
                      <Skeleton className="flex-1 rounded-[3px]" />
                    </div>
                  </div>
                </div>
                {renderedOverlay}
              </div>
            </div>
          </div>
          <BoardTabsSkeleton />
        </div>
        <div aria-hidden="true" className="w-[6px] shrink-0 bg-background" />
        <InspectorPanelSkeleton />
      </div>
    </main>
  )
}

export function WorkspaceGridSkeleton({
  count = 6,
  className,
}: {
  count?: number
  className?: string
}) {
  return (
    <div data-slot="workspace-grid-skeleton" aria-busy="true">
      <output className="sr-only">正在加载项目</output>
      <div className={cn("workspace-grid", className)} aria-hidden="true">
        {Array.from({ length: count }, (_, index) => (
          <Card key={index} className="project-card overflow-hidden">
            <CardContent className="p-0">
              <Skeleton className="aspect-video w-full rounded-none" />
            </CardContent>
            <CardHeader className="gap-2">
              <Skeleton className="h-4 w-2/3 rounded-[2px]" />
              <Skeleton className="h-3 w-1/2 rounded-[2px]" />
            </CardHeader>
            <CardFooter className="justify-between gap-2">
              <div className="flex items-center gap-1.5">
                <Skeleton className="h-5 w-12 rounded-[2px]" />
                <Skeleton className="h-5 w-10 rounded-[2px]" />
              </div>
              <Skeleton className="h-6 w-14 rounded-[2px]" />
            </CardFooter>
          </Card>
        ))}
      </div>
    </div>
  )
}

export type AssetLibraryGridSkeletonProps = {
  count?: number
  variant?: "2d" | "3d"
  label?: string
  className?: string
}

export function AssetLibraryGridSkeleton({
  count = ASSET_CARD_COUNT_DEFAULT,
  variant = "2d",
  label = "正在加载资产库…",
  className,
}: AssetLibraryGridSkeletonProps) {
  return (
    <div data-slot="asset-library-skeleton" aria-busy="true">
      <output className="sr-only">{label}</output>
      <div
        aria-hidden="true"
        className={cn(
          "grid grid-cols-3",
          variant === "3d" ? "gap-[14px] p-2" : "gap-x-[13px] gap-y-4 p-3.5",
          className,
        )}
      >
        {Array.from({ length: count }, (_, index) => (
          <div key={index} className="flex flex-col gap-1.5">
            <Skeleton className="aspect-[4/3] w-full rounded-[3px]" />
            <Skeleton className="mx-auto h-3 w-3/4 rounded-[2px]" />
          </div>
        ))}
      </div>
    </div>
  )
}

export function AssetFolderListSkeleton({
  count = 4,
  className,
}: {
  count?: number
  className?: string
}) {
  return (
    <div
      aria-hidden="true"
      data-slot="asset-folder-list-skeleton"
      className={cn("flex flex-col gap-1 px-2.5 py-1.5", className)}
    >
      {Array.from({ length: count }, (_, index) => (
        <div key={index} className="flex h-6 items-center gap-1.5">
          <Skeleton className="size-3.5 shrink-0 rounded-[2px]" />
          <Skeleton
            className={cn(
              "h-3 rounded-[2px]",
              ASSET_FOLDER_WIDTHS[index % ASSET_FOLDER_WIDTHS.length],
            )}
          />
        </div>
      ))}
    </div>
  )
}

export function ResponsePreviewSkeleton({
  lines = 4,
  label = "正在请求接口数据…",
  className,
}: {
  lines?: number
  label?: string
  className?: string
}) {
  return (
    <div data-slot="response-preview-skeleton" aria-busy="true" className={cn("p-2.5", className)}>
      <output className="sr-only">{label}</output>
      <div aria-hidden="true" className="flex flex-col gap-2">
        {Array.from({ length: lines }, (_, index) => (
          <Skeleton
            key={index}
            className={cn("h-3 rounded-[2px]", RESPONSE_LINE_WIDTHS[index % RESPONSE_LINE_WIDTHS.length])}
          />
        ))}
      </div>
    </div>
  )
}

export function DataTableListSkeleton({
  count = 6,
  label = "正在获取数据表列表…",
  className,
}: {
  count?: number
  label?: string
  className?: string
}) {
  return (
    <div data-slot="data-table-list-skeleton" aria-busy="true" className={cn("p-1.5", className)}>
      <output className="sr-only">{label}</output>
      <div aria-hidden="true" className="grid grid-cols-1 gap-1.5 sm:grid-cols-2">
        {Array.from({ length: count }, (_, index) => (
          <div key={index} className="flex items-center justify-between gap-2 px-2 py-1">
            <div className="flex min-w-0 flex-1 items-center gap-2">
              <Skeleton className="size-3.5 shrink-0 rounded-[2px]" />
              <Skeleton className="h-3.5 w-24 rounded-[2px]" />
            </div>
            <Skeleton className="h-3 w-8 shrink-0 rounded-[2px]" />
          </div>
        ))}
      </div>
    </div>
  )
}

export function DataTableSkeleton({
  columns = 4,
  rows = 4,
  label = "正在加载数据预览…",
  className,
}: {
  columns?: number
  rows?: number
  label?: string
  className?: string
}) {
  return (
    <div
      data-slot="data-table-skeleton"
      aria-busy="true"
      className={cn("rounded-[2px] border border-border p-2.5", className)}
    >
      <output className="sr-only">{label}</output>
      <div aria-hidden="true" className="flex flex-col gap-2">
        <div className="flex gap-3">
          {Array.from({ length: columns }, (_, colIdx) => (
            <Skeleton key={colIdx} className="h-4 flex-1 rounded-[2px]" />
          ))}
        </div>
        <Separator />
        {Array.from({ length: rows }, (_, rowIdx) => (
          <div key={rowIdx} className="flex gap-3">
            {Array.from({ length: columns }, (_, colIdx) => (
              <Skeleton key={colIdx} className="h-3.5 flex-1 rounded-[2px]" />
            ))}
          </div>
        ))}
      </div>
    </div>
  )
}
