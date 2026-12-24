import type { ReactNode } from "react"
import { CanvasLoadingOverlay, type CanvasLoadingStage } from "@/components/CanvasLoadingOverlay"
import { Card, CardContent, CardFooter } from "@/components/ui/card"
import { Separator } from "@/components/ui/separator"
import { Skeleton } from "@/components/ui/skeleton"
import { cn } from "@/lib/utils"

const TOOLBAR_MENU_WIDTHS = ["w-9", "w-9", "w-9", "w-10", "w-10", "w-9"] as const

const LAYER_PILL_SPECS = [
  { heightClass: "h-5", strong: true },
  { heightClass: "h-5", strong: false },
  { heightClass: "h-5", strong: false },
  { heightClass: "h-5", strong: false },
  { heightClass: "h-5", strong: false },
  { heightClass: "h-5", strong: false },
  { heightClass: "h-12", strong: false },
  { heightClass: "h-12", strong: false },
] as const

const COMPONENT_RAIL_ITEM_COUNT = 7

const INSPECTOR_SECTIONS = [
  {
    titleWidth: "w-16",
    hasPreviewBox: false,
    rows: [
      { labelWidth: "w-12", kind: "split" as const },
      { labelWidth: "w-14", kind: "input" as const },
      { labelWidth: "w-12", kind: "toggle" as const },
    ],
  },
  {
    titleWidth: "w-18",
    hasPreviewBox: true,
    rows: [
      { labelWidth: "w-14", kind: "input" as const },
      { labelWidth: "w-12", kind: "split" as const },
    ],
  },
  {
    titleWidth: "w-14",
    hasPreviewBox: false,
    rows: [
      { labelWidth: "w-14", kind: "input" as const },
      { labelWidth: "w-10", kind: "toggle" as const },
    ],
  },
] as const

const ASSET_CARD_COUNT_DEFAULT = 6
const ASSET_FOLDER_WIDTHS = ["w-20", "w-24", "w-16", "w-28"] as const
const RESPONSE_LINE_SPECS = [
  { indentClass: "ml-0", widthClass: "w-3/4" },
  { indentClass: "ml-3", widthClass: "w-5/6" },
  { indentClass: "ml-3", widthClass: "w-2/3" },
  { indentClass: "ml-6", widthClass: "w-3/5" },
  { indentClass: "ml-0", widthClass: "w-4/5" },
] as const
const TABLE_LIST_WIDTHS = ["w-24", "w-28", "w-20", "w-26", "w-22", "w-24"] as const

export function EditorToolbarSkeleton({ className }: { className?: string }) {
  return (
    <header
      aria-hidden="true"
      data-slot="editor-toolbar-skeleton"
      className={cn(
        "dt-skeleton-wave-1 flex h-9 shrink-0 items-center justify-between border-b border-border bg-card px-3",
        className,
      )}
    >
      <div className="flex h-full items-center gap-2.5">
        {TOOLBAR_MENU_WIDTHS.map((widthClass, index) => (
          <div key={index} className="flex items-center gap-2.5">
            <Skeleton
              className={cn(
                "h-4 rounded-[5px]",
                widthClass,
                index === 0 ? "dt-skeleton-strong" : "dt-skeleton-subtle",
              )}
            />
            {(index === 1 || index === 3) && (
              <Separator orientation="vertical" className="h-3.5 opacity-45" />
            )}
          </div>
        ))}
      </div>
      <div className="flex items-center gap-2 pr-1">
        <Skeleton className="dt-skeleton-subtle size-6 rounded-[5px]" />
        <Skeleton className="dt-skeleton-strong size-6 rounded-full" />
        <Skeleton className="dt-skeleton-strong h-[26px] w-[66px] rounded-[5px]" />
        <Skeleton className="h-[26px] w-[82px] rounded-[5px]" />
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
        "dt-skeleton-wave-2 flex h-full min-h-0 w-[160px] shrink-0 flex-col border-r border-border bg-background",
        className,
      )}
    >
      <div className="flex h-10 shrink-0 items-center justify-between gap-2 border-b border-border bg-card px-2.5">
        <Skeleton className="dt-skeleton-strong h-3.5 w-16 rounded-[5px]" />
        <div className="flex items-center gap-1">
          <Skeleton className="dt-skeleton-subtle size-5 rounded-[5px]" />
          <Skeleton className="dt-skeleton-subtle size-5 rounded-[5px]" />
        </div>
      </div>
      <div className="flex min-h-0 flex-1 flex-col overflow-hidden p-2">
        <div className="dt-skeleton-inspector-card flex min-h-0 flex-1 flex-col gap-2.5 overflow-hidden rounded-[8px] p-2.5">
          {LAYER_PILL_SPECS.map((spec, index) => (
            <Skeleton
              key={index}
              className={cn(
                "w-full shrink-0 rounded-[6px]",
                spec.heightClass,
                spec.strong && "dt-skeleton-strong",
              )}
            />
          ))}
        </div>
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
        "dt-skeleton-wave-3 flex h-full min-h-0 w-[50px] shrink-0 flex-col border-r border-border bg-card",
        className,
      )}
    >
      <div className="flex h-10 w-full shrink-0 items-center justify-center border-b border-border">
        <Skeleton className="dt-skeleton-subtle size-6 rounded-[6px]" />
      </div>
      <div className="flex flex-col items-center py-1">
        {Array.from({ length: COMPONENT_RAIL_ITEM_COUNT }, (_, index) => (
          <div
            key={index}
            className="flex h-[52px] w-full flex-col items-center justify-center gap-1.5"
          >
            <Skeleton
              className={cn(
                "size-5 rounded-[6px]",
                index === 0 ? "dt-skeleton-strong" : "dt-skeleton-subtle",
              )}
            />
            <Skeleton className="dt-skeleton-subtle h-1.5 w-6 rounded-full" />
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
        "dt-skeleton-wave-6 flex h-full min-h-0 w-[288px] shrink-0 flex-col border-l border-border bg-background",
        className,
      )}
    >
      <div className="flex h-10 shrink-0 items-center gap-2 border-b border-border bg-card px-3">
        <Skeleton className="dt-skeleton-strong size-4 rounded-[4px]" />
        <Skeleton className="dt-skeleton-strong h-3.5 w-28 rounded-[5px]" />
      </div>
      <div className="flex h-9 shrink-0 items-center justify-between gap-2 border-b border-border bg-card/60 px-2.5">
        <div className="flex items-center gap-1.5">
          {[0, 1, 2, 3].map((index) => (
            <Skeleton
              key={index}
              className={cn(
                "h-4 w-9 rounded-[4px]",
                index === 0 ? "dt-skeleton-strong" : "dt-skeleton-subtle",
              )}
            />
          ))}
        </div>
        <Skeleton className="dt-skeleton-subtle h-5 w-14 rounded-[5px]" />
      </div>
      <div className="flex min-h-0 flex-1 flex-col gap-2.5 overflow-hidden p-2.5">
        {INSPECTOR_SECTIONS.map((section, sectionIndex) => (
          <div
            key={sectionIndex}
            className="dt-skeleton-inspector-card flex flex-col gap-2.5 overflow-hidden rounded-[8px] p-3"
          >
            <Skeleton className={cn("dt-skeleton-strong h-3.5 rounded-[4px]", section.titleWidth)} />
            <div className="flex flex-col gap-2">
              {section.rows.map((row, rowIndex) => (
                <div key={rowIndex} className="flex items-center justify-between gap-3">
                  <Skeleton className={cn("dt-skeleton-subtle h-3 shrink-0 rounded-[4px]", row.labelWidth)} />
                  {row.kind === "split" ? (
                    <div className="flex min-w-0 flex-1 gap-1.5">
                      <Skeleton className="h-6 flex-1 rounded-[5px]" />
                      <Skeleton className="h-6 flex-1 rounded-[5px]" />
                    </div>
                  ) : row.kind === "toggle" ? (
                    <Skeleton className="h-4 w-8 rounded-full" />
                  ) : (
                    <Skeleton className="h-6 flex-1 rounded-[5px]" />
                  )}
                </div>
              ))}
              {section.hasPreviewBox && (
                <Skeleton className="dt-skeleton-subtle h-16 w-full rounded-[6px]" />
              )}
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
        "dt-skeleton-wave-5 flex h-10 shrink-0 items-center justify-between border-t border-border bg-card",
        className,
      )}
    >
      <div className="flex h-full items-center">
        <div className="flex h-full w-16 items-center justify-center border-r border-border">
          <Skeleton className="dt-skeleton-subtle h-3 w-8 rounded-[4px]" />
        </div>
        <div className="flex h-full items-center gap-1.5 border-r border-border bg-background/70 px-3">
          <Skeleton className="dt-skeleton-strong size-3 rounded-[3px]" />
          <Skeleton className="dt-skeleton-strong h-3 w-20 rounded-[4px]" />
        </div>
        <div className="flex h-full items-center border-r border-border/70 px-3">
          <Skeleton className="dt-skeleton-subtle h-3 w-14 rounded-[4px]" />
        </div>
        <div className="flex h-full w-9 items-center justify-center border-r border-border">
          <Skeleton className="dt-skeleton-subtle size-3.5 rounded-[4px]" />
        </div>
      </div>
      <div className="flex w-[168px] shrink-0 items-center justify-end gap-1.5 pr-2.5">
        <Skeleton className="dt-skeleton-subtle h-6 w-14 rounded-[5px]" />
        <Separator orientation="vertical" className="h-4 opacity-45" />
        <Skeleton className="dt-skeleton-subtle size-5 rounded-[5px]" />
        <Skeleton className="dt-skeleton-subtle size-5 rounded-[5px]" />
        <Skeleton className="dt-skeleton-subtle size-5 rounded-[5px]" />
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
        <div aria-hidden="true" className="dt-skeleton-resizer" />
        <ComponentRailSkeleton />
        <div className="flex min-w-0 flex-1 flex-col overflow-hidden">
          <div className="flex min-h-0 flex-1 flex-col overflow-hidden bg-[var(--canvas-bg)]">
            <div
              aria-hidden="true"
              data-slot="viewport-ruler-x-skeleton"
              className="flex h-[25px] shrink-0 border-b border-border bg-[var(--ruler-bg)]"
            >
              <div className="w-[24px] shrink-0 border-r border-border" />
              <div className="dt-skeleton-ruler-x-ticks flex-1" />
            </div>
            <div className="flex min-h-0 flex-1 overflow-hidden">
              <div
                aria-hidden="true"
                data-slot="viewport-ruler-y-skeleton"
                className="dt-skeleton-ruler-y-ticks w-[24px] shrink-0 border-r border-border bg-[var(--ruler-bg)]"
              />
              <div className="dt-skeleton-canvas-stage relative flex min-h-0 min-w-0 flex-1 overflow-hidden p-3">
                <div
                  aria-hidden="true"
                  data-slot="viewport-board-skeleton"
                  className="dt-skeleton-board-frame dt-skeleton-wave-4 flex size-full flex-1 overflow-hidden rounded-[10px] p-3"
                >
                  <Skeleton className="dt-skeleton-canvas-surface size-full rounded-[8px]" />
                </div>
                {renderedOverlay}
              </div>
            </div>
          </div>
          <BoardTabsSkeleton />
        </div>
        <div aria-hidden="true" className="dt-skeleton-resizer" />
        <InspectorPanelSkeleton />
      </div>
    </main>
  )
}

export function WorkspaceGridSkeleton({
  count = 5,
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
          <Card key={index} className="project-card project-card-v2">
            <div className="project-card-head-v2">
              <Skeleton className="dt-skeleton-strong h-3.5 w-2/3 rounded-[3px]" />
              <div className="flex items-center gap-1.5">
                <Skeleton className="dt-skeleton-subtle size-3.5 rounded-[2px]" />
                <Skeleton className="dt-skeleton-subtle size-3.5 rounded-[2px]" />
                <Skeleton className="dt-skeleton-subtle size-3.5 rounded-[2px]" />
              </div>
            </div>
            <CardContent className="p-0">
              <Skeleton className="dt-skeleton-subtle aspect-video w-full rounded-[6px]" />
            </CardContent>
            <div className="project-card-meta-row">
              <Skeleton className="dt-skeleton-subtle h-2.5 w-16 rounded-full" />
              <Skeleton className="dt-skeleton-subtle h-2.5 w-9 rounded-full" />
            </div>
            <CardFooter className="project-card-footer-v2">
              <Skeleton className="h-4 w-16 rounded-[3px]" />
              <Skeleton className="dt-skeleton-strong h-4 w-12 rounded-[3px]" />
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
          <div
            key={index}
            className="flex flex-col gap-1.5 rounded-[4px] border border-border/70 bg-card/40 p-1.5"
          >
            <Skeleton className="dt-skeleton-subtle aspect-[4/3] w-full rounded-[3px]" />
            <Skeleton className="mx-auto h-2.5 w-3/4 rounded-[2px]" />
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
      className={cn("flex flex-col gap-1 px-2 py-1.5", className)}
    >
      {Array.from({ length: count }, (_, index) => (
        <div
          key={index}
          className={cn(
            "flex h-6 items-center gap-1.5 rounded-[3px] px-1.5",
            index === 0 && "bg-card/65",
          )}
        >
          <Skeleton
            className={cn(
              "size-3.5 shrink-0 rounded-[2px]",
              index === 0 ? "dt-skeleton-strong" : "dt-skeleton-subtle",
            )}
          />
          <Skeleton
            className={cn(
              "h-2.5 rounded-[2px]",
              ASSET_FOLDER_WIDTHS[index % ASSET_FOLDER_WIDTHS.length],
              index > 0 && "dt-skeleton-subtle",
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
        {Array.from({ length: lines }, (_, index) => {
          const spec = RESPONSE_LINE_SPECS[index % RESPONSE_LINE_SPECS.length]
          return (
            <div key={index} className="flex items-center gap-2">
              <span className="h-2 w-3 shrink-0 rounded-[1px] bg-border/70" />
              <Skeleton
                className={cn("dt-skeleton-subtle h-2.5 rounded-[2px]", spec.indentClass, spec.widthClass)}
              />
            </div>
          )
        })}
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
          <div
            key={index}
            className="flex items-center justify-between gap-2 rounded-[3px] border border-border/65 bg-card/45 px-2.5 py-1.5"
          >
            <div className="flex min-w-0 flex-1 items-center gap-2">
              <Skeleton className="dt-skeleton-subtle size-3.5 shrink-0 rounded-[2px]" />
              <Skeleton
                className={cn(
                  "h-3 rounded-[2px]",
                  TABLE_LIST_WIDTHS[index % TABLE_LIST_WIDTHS.length],
                )}
              />
            </div>
            <Skeleton className="dt-skeleton-subtle h-3 w-8 shrink-0 rounded-[2px]" />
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
      className={cn("overflow-hidden rounded-[4px] border border-border/85 bg-background/50", className)}
    >
      <output className="sr-only">{label}</output>
      <div aria-hidden="true" className="flex flex-col">
        <div className="flex gap-3 bg-card/65 px-2.5 py-2">
          {Array.from({ length: columns }, (_, colIdx) => (
            <Skeleton key={colIdx} className="dt-skeleton-strong h-3.5 flex-1 rounded-[2px]" />
          ))}
        </div>
        <Separator />
        <div className="flex flex-col gap-2 p-2.5">
          {Array.from({ length: rows }, (_, rowIdx) => (
            <div key={rowIdx} className="flex gap-3">
              {Array.from({ length: columns }, (_, colIdx) => (
                <Skeleton key={colIdx} className="dt-skeleton-subtle h-3 flex-1 rounded-[2px]" />
              ))}
            </div>
          ))}
        </div>
      </div>
    </div>
  )
}
