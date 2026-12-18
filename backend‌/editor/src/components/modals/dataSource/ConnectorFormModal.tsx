import { useCallback, useEffect, useRef, useState } from "react"
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog"
import type { ConnectionHistoryEntry, DataConnectorType, DataSourceDef, ProjectParamItem } from "@/lib/api"
import { getConnectorMeta, isPlatformConnectorType } from "@/lib/data/connectors"
import { cn } from "@/lib/utils"
import { ApiConnectorForm } from "./ApiConnectorForm"
import { DatabaseConnectorForm } from "./DatabaseConnectorForm"
import { FileConnectorForm } from "./FileConnectorForm"
import { ModalToastBanner } from "./ModalToastBanner"
import { PlatformConnectorForm } from "./PlatformConnectorForm"
import { StreamConnectorForm } from "./StreamConnectorForm"
import {
  normalizeConnectorTypeAlias,
  type ConnectorFormProps,
  type ModalToastState,
  type ModalToastVariant,
} from "./types"

export interface ConnectorFormBodyProps {
  connectorType: DataConnectorType
  initialSource?: DataSourceDef | null
  projectId: string
  projectParams: ProjectParamItem[]
  connectionHistory: ConnectionHistoryEntry[]
  onUpdateConnectionHistory: (next: ConnectionHistoryEntry[]) => void
  onConfirm: (source: DataSourceDef) => void
  onCancel: () => void
  onToast?: (message: string, variant?: ModalToastVariant) => void
}

function isNarrowConnector(type: DataConnectorType): boolean {
  const lower = String(type).toLowerCase()
  return (
    lower === "excel" ||
    lower === "csv" ||
    lower === "json" ||
    lower === "websocket" ||
    lower === "webhook" ||
    lower === "postmessage" ||
    lower === "sqlite"
  )
}

export function ConnectorFormBody({
  connectorType,
  initialSource,
  projectId,
  projectParams,
  connectionHistory,
  onUpdateConnectionHistory,
  onConfirm,
  onCancel,
  onToast,
}: ConnectorFormBodyProps) {
  const normalizedType = normalizeConnectorTypeAlias(connectorType)
  const [toast, setToast] = useState<ModalToastState | null>(null)
  const toastIdRef = useRef(0)
  const timerRef = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)

  useEffect(() => {
    return () => {
      if (timerRef.current) clearTimeout(timerRef.current)
    }
  }, [])

  const handleToast = useCallback(
    (message: string, variant: ModalToastVariant = "info") => {
      toastIdRef.current += 1
      const id = toastIdRef.current
      setToast({ id, message, variant })
      if (timerRef.current) clearTimeout(timerRef.current)
      timerRef.current = setTimeout(() => {
        setToast((prev) => (prev?.id === id ? null : prev))
      }, 3500)
      onToast?.(message, variant)
    },
    [onToast],
  )

  const formProps: ConnectorFormProps = {
    connectorType: normalizedType,
    initialSource,
    projectId,
    projectParams,
    connectionHistory,
    onUpdateConnectionHistory,
    onConfirm,
    onCancel,
    onToast: handleToast,
  }

  const lower = String(normalizedType).toLowerCase()
  const isApi = lower === "api" || lower === "graphql" || lower === "odata"
  const isStream = lower === "websocket" || lower === "webhook" || lower === "postmessage"
  const isFile = lower === "excel" || lower === "csv" || lower === "json"
  const isPlatform = isPlatformConnectorType(lower)

  return (
    <div className="flex flex-col gap-3" data-testid={`connector-form-body-${lower}`}>
      <ModalToastBanner toast={toast} onDismiss={() => setToast(null)} />
      {isApi ? (
        <ApiConnectorForm {...formProps} />
      ) : isStream ? (
        <StreamConnectorForm {...formProps} />
      ) : isFile ? (
        <FileConnectorForm {...formProps} />
      ) : isPlatform ? (
        <PlatformConnectorForm {...formProps} />
      ) : (
        <DatabaseConnectorForm {...formProps} />
      )}
    </div>
  )
}

export interface ConnectorFormModalProps extends ConnectorFormBodyProps {
  open: boolean
  onOpenChange: (open: boolean) => void
}

export function ConnectorFormModal({
  open,
  onOpenChange,
  connectorType,
  initialSource,
  ...rest
}: ConnectorFormModalProps) {
  const normalizedType = normalizeConnectorTypeAlias(connectorType)
  const meta = getConnectorMeta(normalizedType)
  const narrow = isNarrowConnector(normalizedType)

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      {open ? (
        <DialogContent
          className={cn(
            "flex max-h-[88vh] flex-col gap-0 overflow-hidden p-0",
            narrow ? "sm:max-w-[550px]" : "sm:max-w-4xl",
          )}
          onEscapeKeyDown={(e) => {
            if (
              typeof document !== "undefined" &&
              document.activeElement instanceof HTMLElement &&
              document.activeElement.dataset.inlineRenameInput === "true"
            ) {
              e.preventDefault()
            }
          }}
        >
          <DialogHeader className="border-b border-border px-4 py-3">
            <DialogTitle className="text-sm">{meta.dialogTitle}</DialogTitle>
            <DialogDescription className="text-xs">{meta.description}</DialogDescription>
          </DialogHeader>
          <div className="min-h-0 flex-1 overflow-y-auto p-4">
            <ConnectorFormBody
              key={`${normalizedType}:${initialSource?.id ?? "new"}`}
              connectorType={normalizedType}
              initialSource={initialSource}
              {...rest}
              onCancel={() => {
                rest.onCancel()
                onOpenChange(false)
              }}
              onConfirm={(source) => {
                rest.onConfirm(source)
                onOpenChange(false)
              }}
            />
          </div>
        </DialogContent>
      ) : null}
    </Dialog>
  )
}
