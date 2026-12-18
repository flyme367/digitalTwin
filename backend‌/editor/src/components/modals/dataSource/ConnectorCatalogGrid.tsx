import { useState } from "react"
import { Lock, X } from "lucide-react"
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert"
import { Button } from "@/components/ui/button"
import type { DataConnectorType, ProjectPlanTier } from "@/lib/api"
import {
  CONNECTOR_CATALOG,
  CONNECTOR_CATEGORIES,
  checkConnectorPlanAccess,
  getConnectorThumbnailUrl,
} from "@/lib/dataEngine"
import { cn } from "@/lib/utils"
import { renderConnectorIcon } from "./DataSourceSidebar"

export interface ConnectorCatalogGridProps {
  planTier?: ProjectPlanTier
  onSelectConnector: (connectorType: DataConnectorType) => void
  onOpenPlanSettings?: () => void
}

export function ConnectorCatalogGrid({
  planTier = "basic",
  onSelectConnector,
  onOpenPlanSettings,
}: ConnectorCatalogGridProps) {
  const [gatingNotice, setGatingNotice] = useState<{
    label: string
    message: string
  } | null>(null)
  const [failedThumbs, setFailedThumbs] = useState<ReadonlySet<string>>(() => new Set())

  const handleThumbError = (connectorType: string) => {
    setFailedThumbs((prev) => {
      if (prev.has(connectorType)) return prev
      const next = new Set(prev)
      next.add(connectorType)
      return next
    })
  }

  const handleCardClick = (connectorType: DataConnectorType, label: string) => {
    const access = checkConnectorPlanAccess(connectorType, planTier)
    if (!access.allowed) {
      setGatingNotice({
        label,
        message:
          access.promptMessage ??
          `「${label}」属于基础套餐及以上功能，当前为免费版，请升级套餐后使用。`,
      })
      return
    }
    setGatingNotice(null)
    onSelectConnector(connectorType)
  }

  return (
    <div
      data-testid="ds-catalog"
      className="data-layer flex h-full min-h-0 flex-col gap-4 overflow-y-auto p-4"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h3 className="text-sm font-medium text-foreground">添加新数据</h3>
          <p className="text-xs text-muted-foreground">
            选择数据源类型进行连接配置；部分高级数据源需要基础套餐及以上版本。
          </p>
        </div>
        <span className="rounded border border-border bg-secondary/40 px-2 py-0.5 text-[11px] text-muted-foreground">
          当前套餐：{planTier === "free" ? "免费版" : planTier === "pro" ? "专业版" : planTier === "enterprise" ? "尊享版" : "基础版"}
        </span>
      </div>

      {gatingNotice ? (
        <Alert
          variant="destructive"
          data-testid="plan-gating-alert"
          className="border-amber-500/50 bg-amber-500/10 text-foreground"
        >
          <Lock className="size-4 text-amber-400" aria-hidden="true" />
          <div className="flex flex-1 flex-col gap-1.5">
            <div className="flex items-center justify-between gap-2">
              <AlertTitle className="text-xs font-semibold text-amber-300">
                基础套餐功能提示
              </AlertTitle>
              <button
                type="button"
                aria-label="关闭套餐提示"
                onClick={() => setGatingNotice(null)}
                className="rounded p-0.5 text-muted-foreground hover:text-foreground"
              >
                <X className="size-3.5" aria-hidden="true" />
              </button>
            </div>
            <AlertDescription className="text-xs text-muted-foreground">
              {gatingNotice.message}
              <span className="ml-1">
                此类数据源需在「项目设置 → 其他设置 → 套餐版本」中选择基础版及以上。
              </span>
            </AlertDescription>
            <div className="flex items-center gap-2 pt-0.5">
              <Button
                type="button"
                size="xs"
                variant="outline"
                onClick={() => setGatingNotice(null)}
              >
                我知道了
              </Button>
              {onOpenPlanSettings ? (
                <Button
                  type="button"
                  size="xs"
                  onClick={() => {
                    setGatingNotice(null)
                    onOpenPlanSettings()
                  }}
                >
                  前往套餐设置
                </Button>
              ) : null}
            </div>
          </div>
        </Alert>
      ) : null}

      <div className="flex flex-col gap-5">
        {CONNECTOR_CATEGORIES.map((category) => {
          const items = CONNECTOR_CATALOG.filter((item) => item.category === category.id)
          if (items.length === 0) return null
          return (
            <section key={category.id} aria-label={category.label} className="flex flex-col gap-2.5">
              <div className="flex items-center gap-2">
                <h4 className="text-xs font-semibold text-foreground">{category.label}</h4>
                <span className="h-px flex-1 bg-border/60" aria-hidden="true" />
              </div>

              <div className="grid grid-cols-2 gap-3 sm:grid-cols-4 md:grid-cols-5 lg:grid-cols-6">
                {items.map((meta) => {
                  const access = checkConnectorPlanAccess(meta.type, planTier)
                  const thumbUrl = getConnectorThumbnailUrl(meta.type)
                  const showThumb = Boolean(thumbUrl) && !failedThumbs.has(meta.type)
                  return (
                    <button
                      key={meta.type}
                      type="button"
                      data-connector-type={meta.type}
                      onClick={() => handleCardClick(meta.type, meta.label)}
                      className={cn(
                        "specie connector-btn group relative flex flex-col gap-1.5 overflow-hidden rounded-lg border border-border/80 bg-card/85 p-1.5 text-left transition-colors hover:border-primary/70 hover:bg-primary/5 focus-visible:border-ring focus-visible:ring-2 focus-visible:ring-ring/50 focus-visible:outline-none",
                        !access.allowed && "opacity-80",
                      )}
                    >
                      <span className="connector-image relative flex aspect-[3/2] w-full items-center justify-center overflow-hidden rounded-[5px] bg-[#1b1d23]">
                        {showThumb && thumbUrl ? (
                          <img
                            src={thumbUrl}
                            alt={meta.label}
                            width={90}
                            height={60}
                            loading="lazy"
                            decoding="async"
                            draggable={false}
                            onError={() => handleThumbError(meta.type)}
                            className="h-full w-full object-cover transition-transform duration-200 group-hover:scale-[1.03]"
                          />
                        ) : (
                          renderConnectorIcon(meta.type, "size-5 text-primary")
                        )}
                      </span>
                      <span className="connector-name w-full truncate px-0.5 text-[11px] font-medium text-foreground">
                        {meta.label}
                      </span>
                    </button>
                  )
                })}
              </div>
            </section>
          )
        })}
      </div>
    </div>
  )
}
