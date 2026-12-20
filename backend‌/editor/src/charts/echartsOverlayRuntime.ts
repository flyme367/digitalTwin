/**
 * Lazy-loaded ECharts 5 Canvas 2D overlay runtime for ShanHaiBi Extension charts.
 *
 * Uses dynamic `import("echarts")` so the main `charts.js` entry stays compact and
 * ECharts is emitted as a cacheable lazy chunk under `assets/`.
 *
 * ZERO React imports.
 */

import type { ECharts, EChartsCoreOption } from "echarts"

interface PendingCall {
  method: string
  args: unknown[]
}

interface OverlaySlot {
  layerId: string
  container: HTMLDivElement | null
  chart: ECharts | null
  queued: PendingCall[]
  lastOptionArgs: unknown[] | null
  active: boolean
  observer?: ResizeObserver
  initializing: boolean
  disposed: boolean
  generation: number
}

type EChartsModule = typeof import("echarts")

let echartsModulePromise: Promise<EChartsModule> | null = null

function loadEChartsModule(): Promise<EChartsModule> {
  if (!echartsModulePromise) {
    echartsModulePromise = import("echarts")
  }
  return echartsModulePromise
}

export class EChartsOverlayRuntime {
  private readonly slots = new Map<string, OverlaySlot>()
  private disposed = false

  private ensureSlot(layerId: string): OverlaySlot {
    let slot = this.slots.get(layerId)
    if (!slot) {
      slot = {
        layerId,
        container: null,
        chart: null,
        queued: [],
        lastOptionArgs: null,
        active: false,
        initializing: false,
        disposed: false,
        generation: 0,
      }
      this.slots.set(layerId, slot)
    }
    return slot
  }

  public hasActiveChart(layerId: string): boolean {
    const slot = this.slots.get(layerId)
    return Boolean(slot && slot.active)
  }

  public mountContainer(layerId: string, container: HTMLDivElement): void {
    if (this.disposed || !layerId) return
    const slot = this.ensureSlot(layerId)
    if (slot.container === container) return

    this.detachContainer(slot)
    slot.container = container
    if (slot.active) {
      container.style.pointerEvents = container.dataset?.interactive === "true" ? "auto" : "none"
    }

    if (typeof ResizeObserver !== "undefined") {
      slot.observer = new ResizeObserver(() => {
        if (!slot.disposed && slot.chart) {
          try {
            slot.chart.resize()
          } catch {
            // ignore transient resize error
          }
        } else if (!slot.disposed && slot.active && !slot.chart && !slot.initializing) {
          void this.ensureInitialized(slot)
        }
      })
      slot.observer.observe(container)
    }

    if (slot.active || slot.queued.length > 0) {
      void this.ensureInitialized(slot)
    }
  }

  private detachContainer(slot: OverlaySlot): void {
    const container = slot.container
    if (slot.observer) {
      slot.observer.disconnect()
      slot.observer = undefined
    }
    if (slot.chart) {
      try {
        slot.chart.dispose()
      } catch {
        // ignore dispose error
      }
      slot.chart = null
    }
    if (container && (slot.disposed || !slot.active)) {
      if (container.dataset) {
        delete container.dataset.echartsActive
      }
      container.style.pointerEvents = "none"
      container.innerHTML = ""
    }
    if (slot.active && !slot.disposed && slot.lastOptionArgs) {
      if (slot.queued.length === 0 || slot.queued[0]?.method !== "setOption") {
        slot.queued.unshift({ method: "setOption", args: slot.lastOptionArgs })
      }
    }
    slot.initializing = false
    slot.container = null
  }

  public call(layerId: string, method: string, args: unknown[]): void {
    if (this.disposed || !layerId || !method) return
    const slot = this.ensureSlot(layerId)
    slot.active = true
    if (slot.container) {
      if (slot.container.dataset) {
        slot.container.dataset.echartsActive = "true"
      }
      slot.container.style.pointerEvents =
        slot.container.dataset?.interactive === "true" ? "auto" : "none"
    }

    if (method === "setOption") {
      slot.lastOptionArgs = args
    } else if (method === "clear") {
      slot.lastOptionArgs = null
    }
    if (slot.chart) {
      this.applyToChart(slot.chart, method, args)
      return
    }
    slot.queued.push({ method, args })
    if (slot.container && !slot.initializing) {
      void this.ensureInitialized(slot)
    }
  }

  public resizeLayer(layerId: string): void {
    const slot = this.slots.get(layerId)
    if (!slot || slot.disposed) return
    if (slot.chart) {
      try {
        slot.chart.resize()
      } catch {
        // ignore resize failure
      }
      return
    }
    if (slot.container && (slot.active || slot.queued.length > 0) && !slot.initializing) {
      void this.ensureInitialized(slot)
    }
  }

  private async ensureInitialized(slot: OverlaySlot): Promise<void> {
    if (this.disposed || slot.disposed || slot.initializing || slot.chart || !slot.container) {
      return
    }
    slot.initializing = true
    const initGeneration = slot.generation
    try {
      const echarts = await loadEChartsModule()
      if (
        this.disposed ||
        slot.disposed ||
        !slot.active ||
        slot.generation !== initGeneration ||
        !slot.container ||
        !slot.container.isConnected
      ) {
        return
      }
      const chart = echarts.init(slot.container, undefined, { renderer: "canvas" })
      slot.chart = chart
      const queued = slot.queued.splice(0, slot.queued.length)
      for (const call of queued) {
        this.applyToChart(chart, call.method, call.args)
      }
      chart.resize()
    } catch {
      // ignore ECharts initialization error in headless/non-DOM environments
    } finally {
      if (slot.generation === initGeneration) {
        slot.initializing = false
      }
    }
  }

  private applyToChart(chart: ECharts, method: string, args: unknown[]): void {
    try {
      switch (method) {
        case "setOption": {
          const option = (args[0] ?? {}) as EChartsCoreOption
          const notMerge = typeof args[1] === "boolean" ? args[1] : undefined
          const lazyUpdate = typeof args[2] === "boolean" ? args[2] : undefined
          chart.setOption(option, {
            ...(notMerge !== undefined ? { notMerge } : {}),
            ...(lazyUpdate !== undefined ? { lazyUpdate } : {}),
          })
          break
        }
        case "clear":
          chart.clear()
          break
        case "resize":
          chart.resize((args[0] as Parameters<ECharts["resize"]>[0]) ?? undefined)
          break
        case "dispatchAction":
          if (args[0] && typeof args[0] === "object") {
            chart.dispatchAction(args[0] as Parameters<ECharts["dispatchAction"]>[0])
          }
          break
        case "showLoading":
          chart.showLoading(
            typeof args[0] === "string" ? args[0] : "default",
            args[1] && typeof args[1] === "object" ? (args[1] as object) : undefined,
          )
          break
        case "hideLoading":
          chart.hideLoading()
          break
        default:
          break
      }
    } catch {
      // ignore invalid ECharts option invocation
    }
  }

  public prune(activeIds: ReadonlySet<string>): void {
    for (const [id, slot] of this.slots.entries()) {
      if (!activeIds.has(id)) {
        slot.disposed = true
        this.detachContainer(slot)
        this.slots.delete(id)
      }
    }
  }

  /**
   * Tears down any active ECharts instance & cached options on `layerId` while keeping
   * the DOM container slot attached so a subsequent `setOption` can re-initialize cleanly.
   */
  public resetLayer(layerId: string): void {
    const slot = this.slots.get(layerId)
    if (!slot) return
    slot.generation += 1
    slot.active = false
    slot.initializing = false
    slot.queued.length = 0
    slot.lastOptionArgs = null
    if (slot.chart) {
      try {
        slot.chart.dispose()
      } catch {
        // ignore dispose error
      }
      slot.chart = null
    }
    if (slot.container) {
      if (slot.container.dataset) {
        delete slot.container.dataset.echartsActive
      }
      slot.container.style.pointerEvents = "none"
      slot.container.innerHTML = ""
    }
  }

  public clearAll(): void {
    for (const id of Array.from(this.slots.keys())) {
      this.resetLayer(id)
    }
  }

  public disposeLayer(layerId: string): void {
    const slot = this.slots.get(layerId)
    if (!slot) return
    slot.generation += 1
    slot.active = false
    slot.disposed = true
    slot.queued.length = 0
    slot.lastOptionArgs = null
    this.detachContainer(slot)
    this.slots.delete(layerId)
  }

  public dispose(): void {
    if (this.disposed) return
    this.disposed = true
    for (const slot of this.slots.values()) {
      slot.disposed = true
      this.detachContainer(slot)
    }
    this.slots.clear()
  }
}
