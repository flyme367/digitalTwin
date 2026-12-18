import { AlertCircle, CheckCircle2, Info, X } from "lucide-react"
import { Alert, AlertDescription } from "@/components/ui/alert"
import type { ModalToastState } from "./types"

type ModalToastBannerProps = {
  toast: ModalToastState | null
  onDismiss: () => void
  className?: string
}

export function ModalToastBanner({ toast, onDismiss, className }: ModalToastBannerProps) {
  if (!toast) return null

  const variant = toast.variant === "error" ? "destructive" : "default"
  const Icon =
    toast.variant === "error"
      ? AlertCircle
      : toast.variant === "success"
        ? CheckCircle2
        : Info

  const toneClass =
    toast.variant === "error"
      ? "border-destructive/60 bg-destructive/15 text-destructive"
      : toast.variant === "success"
        ? "border-emerald-500/50 bg-emerald-500/15 text-emerald-400"
        : "border-primary/50 bg-primary/15 text-foreground"

  return (
    <output
      aria-live="polite"
      className={className ?? "block w-full"}
      data-testid="modal-toast-banner"
    >
      <Alert variant={variant} className={`flex items-center justify-between gap-2 py-2 ${toneClass}`}>
        <div className="flex items-center gap-2 text-xs">
          <Icon className="size-3.5 shrink-0" />
          <AlertDescription className="text-xs text-current">{toast.message}</AlertDescription>
        </div>
        <button
          type="button"
          aria-label="关闭提示"
          onClick={onDismiss}
          className="rounded p-0.5 opacity-80 transition-opacity hover:opacity-100"
        >
          <X className="size-3.5" />
        </button>
      </Alert>
    </output>
  )
}
