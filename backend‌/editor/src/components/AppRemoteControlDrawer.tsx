import { useState } from "react"
import {
  ChevronLeft,
  ChevronRight,
  Copy,
  MousePointer2,
  Pause,
  Play,
  QrCode,
  Smartphone,
  X,
  ZoomIn,
  ZoomOut,
} from "lucide-react"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Switch } from "@/components/ui/switch"
import {
  buildAppRemotePairingUrl,
  buildRemotePairingMatrixSvg,
  type RemoteControlCommand,
  type RemoteScreenStateSync,
} from "@/lib/shanhaibiRemoteControlBridge"
import { cn } from "@/lib/utils"

export type AppRemoteControlDrawerProps = {
  open: boolean
  onClose: () => void
  roomId: string
  screenState: RemoteScreenStateSync
  onDispatchCommand: (cmd: RemoteControlCommand) => void
}

export function AppRemoteControlDrawer({
  open,
  onClose,
  roomId,
  screenState,
  onDispatchCommand,
}: AppRemoteControlDrawerProps) {
  const [cursorEnabled, setCursorEnabled] = useState(false)
  const [cursorUv, setCursorUv] = useState<[number, number]>([0.5, 0.5])
  const [copied, setCopied] = useState(false)

  if (!open) return null

  const baseHref =
    typeof window !== "undefined" && window.location?.href
      ? window.location.href
      : "http://127.0.0.1:5173"
  const pairingUrl = buildAppRemotePairingUrl(baseHref, roomId)
  const qrSvg = buildRemotePairingMatrixSvg(pairingUrl, 132)
  const qrDataUri = `data:image/svg+xml;utf8,${encodeURIComponent(qrSvg)}`

  return (
    <div
      data-testid="app-remote-control-drawer"
      onPointerDown={(e) => e.stopPropagation()}
      className="pointer-events-auto fixed right-4 bottom-16 z-[88] flex w-84 max-w-[calc(100vw-32px)] flex-col gap-2.5 rounded-md border border-white/15 bg-[#12161f]/95 p-3 text-xs text-slate-100 shadow-2xl backdrop-blur-md"
    >
      <div className="flex items-center justify-between gap-2 border-b border-white/10 pb-2">
        <div className="flex items-center gap-1.5">
          <Smartphone className="size-4 text-sky-400" aria-hidden="true" />
          <span className="font-medium text-white">APP 控制 · 大小屏互动演示</span>
          <Badge variant="outline" className="h-4 border-emerald-400/40 px-1 text-[10px] text-emerald-300">
            在线
          </Badge>
        </div>
        <button
          type="button"
          aria-label="关闭APP控制面板"
          onClick={onClose}
          className="text-slate-400 hover:text-white"
        >
          <X className="size-3.5" aria-hidden="true" />
        </button>
      </div>

      {/* 1. 扫码配对区 (`mwynbm` Section 3 & 4) */}
      <div className="flex items-center gap-3 rounded border border-white/10 bg-black/30 p-2">
        <img
          src={qrDataUri}
          alt="山海鲸APP扫码控制二维码"
          width={88}
          height={88}
          className="size-[88px] shrink-0 rounded bg-white p-1"
        />
        <div className="flex min-w-0 flex-1 flex-col gap-1.5">
          <div className="flex items-center gap-1 text-[11px] font-medium text-sky-300">
            <QrCode className="size-3.5 shrink-0" aria-hidden="true" />
            <span>扫码或跨标签页远程控制</span>
          </div>
          <p className="text-[10px] leading-snug text-slate-400">
            同一网络下扫码或复制遥控端链接，即可同步操作大屏翻页、浮动鼠标、缩放与 3D 视角。
          </p>
          <div className="flex items-center gap-1">
            <Button
              type="button"
              size="xs"
              variant="outline"
              className="h-6 flex-1 rounded-[2px] border-white/15 bg-white/5 text-[10px] text-slate-200 hover:bg-white/10"
              onClick={() => {
                void navigator.clipboard?.writeText(pairingUrl)
                setCopied(true)
                setTimeout(() => setCopied(false), 1800)
              }}
            >
              <Copy className="mr-1 size-3" aria-hidden="true" />
              {copied ? "已复制链接" : "复制遥控链接"}
            </Button>
          </div>
        </div>
      </div>

      {/* 2. APP菜单：浮动鼠标控制 + 双指/加减号缩放 (`iiuw7g`) */}
      <div className="flex flex-col gap-1.5 rounded border border-white/10 bg-white/[0.03] p-2">
        <div className="flex items-center justify-between">
          <span className="flex items-center gap-1 text-[11px] font-medium text-slate-200">
            <MousePointer2 className="size-3.5 text-rose-400" aria-hidden="true" />
            鼠标控制（大屏浮动激光指针）
          </span>
          <Switch
            size="sm"
            checked={cursorEnabled}
            aria-label="开启浮动鼠标控制"
            onCheckedChange={(enabled) => {
              setCursorEnabled(enabled)
              onDispatchCommand({
                type: "virtualCursor",
                enabled,
                u: cursorUv[0],
                v: cursorUv[1],
              })
            }}
          />
        </div>

        {cursorEnabled && (
          <button
            type="button"
            data-testid="app-remote-touchpad"
            aria-label="浮动鼠标触控板"
            onPointerMove={(e) => {
              if (e.buttons === 0 && e.pointerType === "mouse") return
              const rect = e.currentTarget.getBoundingClientRect()
              const u = Math.max(0, Math.min(1, (e.clientX - rect.left) / Math.max(1, rect.width)))
              const v = Math.max(0, Math.min(1, (e.clientY - rect.top) / Math.max(1, rect.height)))
              setCursorUv([u, v])
              onDispatchCommand({ type: "virtualCursor", enabled: true, u, v })
            }}
            onClick={(e) => {
              const rect = e.currentTarget.getBoundingClientRect()
              const u = Math.max(0, Math.min(1, (e.clientX - rect.left) / Math.max(1, rect.width)))
              const v = Math.max(0, Math.min(1, (e.clientY - rect.top) / Math.max(1, rect.height)))
              setCursorUv([u, v])
              onDispatchCommand({ type: "virtualCursor", enabled: true, u, v, click: true })
            }}
            className="relative block h-20 w-full cursor-crosshair rounded border border-dashed border-rose-400/40 bg-slate-950/70 p-0"
          >
            <span className="pointer-events-none absolute inset-0 flex items-center justify-center text-[10px] text-slate-500">
              滑动/点击触控板操控大屏浮动鼠标
            </span>
            <span
              style={{
                left: `${(cursorUv[0] * 100).toFixed(1)}%`,
                top: `${(cursorUv[1] * 100).toFixed(1)}%`,
              }}
              className="pointer-events-none absolute size-2.5 -translate-x-1/2 -translate-y-1/2 rounded-full bg-rose-500 ring-2 ring-white"
            />
          </button>
        )}

        <div className="flex items-center justify-between pt-0.5">
          <span className="text-[11px] text-slate-300">大屏页面缩放</span>
          <div className="flex items-center gap-1">
            <Button
              type="button"
              size="icon-xs"
              variant="outline"
              aria-label="远程缩小大屏"
              className="size-6 border-white/15 bg-white/5"
              onClick={() =>
                onDispatchCommand({
                  type: "setZoom",
                  scale: Math.max(0.5, Number((screenState.zoomScale - 0.1).toFixed(2))),
                })
              }
            >
              <ZoomOut className="size-3" aria-hidden="true" />
            </Button>
            <button
              type="button"
              onClick={() => onDispatchCommand({ type: "setZoom", scale: 1 })}
              className="min-w-12 rounded bg-black/40 px-1.5 py-0.5 text-center font-mono text-[11px] text-sky-300"
            >
              {`${Math.round(screenState.zoomScale * 100)}%`}
            </button>
            <Button
              type="button"
              size="icon-xs"
              variant="outline"
              aria-label="远程放大大屏"
              className="size-6 border-white/15 bg-white/5"
              onClick={() =>
                onDispatchCommand({
                  type: "setZoom",
                  scale: Math.min(2.2, Number((screenState.zoomScale + 0.1).toFixed(2))),
                })
              }
            >
              <ZoomIn className="size-3" aria-hidden="true" />
            </Button>
          </div>
        </div>
      </div>

      {/* 3. 左下导览面板：子看板翻页、轮播、3D相机视角与电梯分层控制 */}
      <div className="flex flex-col gap-1.5 rounded border border-white/10 bg-white/[0.03] p-2">
        <div className="flex items-center justify-between">
          <span className="text-[11px] font-medium text-slate-200">导览控制 (支持激光笔翻页)</span>
          <div className="flex items-center gap-1">
            <Button
              type="button"
              size="icon-xs"
              variant="outline"
              aria-label="遥控上一页"
              className="size-6 border-white/15 bg-white/5"
              onClick={() => onDispatchCommand({ type: "stepBoard", delta: -1 })}
            >
              <ChevronLeft className="size-3" aria-hidden="true" />
            </Button>
            <Button
              type="button"
              size="icon-xs"
              variant="outline"
              aria-label="遥控轮播启停"
              className="size-6 border-white/15 bg-white/5"
              onClick={() => onDispatchCommand({ type: "toggleCarousel" })}
            >
              {screenState.carouselPlaying ? (
                <Pause className="size-3" aria-hidden="true" />
              ) : (
                <Play className="size-3" aria-hidden="true" />
              )}
            </Button>
            <Button
              type="button"
              size="icon-xs"
              variant="outline"
              aria-label="遥控下一页"
              className="size-6 border-white/15 bg-white/5"
              onClick={() => onDispatchCommand({ type: "stepBoard", delta: 1 })}
            >
              <ChevronRight className="size-3" aria-hidden="true" />
            </Button>
          </div>
        </div>

        {screenState.boards.length > 1 && (
          <div className="flex flex-wrap gap-1">
            {screenState.boards.map((b) => (
              <button
                key={b.id}
                type="button"
                onClick={() => onDispatchCommand({ type: "switchBoard", boardId: b.id })}
                className={cn(
                  "rounded-[2px] border px-2 py-0.5 text-[10px]",
                  b.id === screenState.activeBoardId
                    ? "border-sky-400 bg-sky-500/25 text-sky-200"
                    : "border-white/10 bg-black/30 text-slate-300 hover:text-white",
                )}
              >
                {b.name}
              </button>
            ))}
          </div>
        )}

        {screenState.cameras.length > 0 && (
          <div className="flex flex-wrap items-center gap-1 pt-0.5">
            <span className="text-[10px] text-slate-400">3D视角:</span>
            {screenState.cameras.slice(0, 4).map((cam) => (
              <button
                key={cam.id}
                type="button"
                onClick={() => onDispatchCommand({ type: "switchCamera", cameraId: cam.id })}
                className="rounded-[2px] border border-white/15 bg-black/30 px-1.5 py-0.5 text-[10px] text-slate-200 hover:border-sky-400/50 hover:text-sky-200"
              >
                {cam.name}
              </button>
            ))}
          </div>
        )}

        {screenState.hasElevatorPractice && (
          <div className="flex items-center justify-between gap-1 border-t border-white/10 pt-1.5">
            <span className="text-[10px] text-slate-400">楼宇电梯:</span>
            <div className="flex items-center gap-1">
              {["01F", "02F", "03F", "04F", "分层展开"].map((cmd) => (
                <button
                  key={cmd}
                  type="button"
                  onClick={() => onDispatchCommand({ type: "elevatorCommand", command: cmd })}
                  className="rounded-[2px] border border-purple-400/35 bg-purple-500/15 px-1.5 py-0.5 text-[10px] text-purple-200 hover:bg-purple-500/30"
                >
                  {cmd}
                </button>
              ))}
            </div>
          </div>
        )}
      </div>
    </div>
  )
}
