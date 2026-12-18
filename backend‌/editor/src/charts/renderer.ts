import fontUrl from "@/vendor/data-wind/fonts/NotoSansSC-Regular.otf?url"
import { syncCanvasImages } from "@/lib/canvasImages"
import { encodeChartSnapshot, type ChartInput } from "./wire"

export type { ChartInput as ChartRenderInput, ChartState } from "./wire"

export type ChartSurface = {
  update(snapshot: Uint8Array): void
  update_control(snapshot: Uint8Array): void
  register_image(key: string, rgba: Uint8Array, width: number, height: number): void
  pointer(x: number, y: number, click: boolean): void
  drag_pointer(x: number, y: number, pressed: boolean, held: boolean): void
  free(): void
}
type ChartModule = {
  default(input: { module_or_path: URL }): Promise<unknown>
  ChartCanvas: {
    register_font(font: Uint8Array): void
    create(canvas: HTMLCanvasElement, snapshot: Uint8Array): Promise<ChartSurface>
    create_control(canvas: HTMLCanvasElement, snapshot: Uint8Array): Promise<ChartSurface>
  }
}

let moduleReady: Promise<ChartModule["ChartCanvas"]> | undefined
export function loadRenderer() {
  if (!moduleReady) {
    const entry = "/publish/pkg/digitaltwin_charts.js?chart=14"
    const binary = new URL("/publish/pkg/digitaltwin_charts_bg.wasm?chart=14", location.origin)
    moduleReady = Promise.all([
      import(/* @vite-ignore */ entry) as Promise<ChartModule>,
      fetch(fontUrl).then(async (response) => {
        if (!response.ok) throw new Error(`图表字体无法加载（${response.status}）`)
        return new Uint8Array(await response.arrayBuffer())
      }),
    ]).then(async ([module, font]) => {
      await module.default({ module_or_path: binary })
      module.ChartCanvas.register_font(font)
      return module.ChartCanvas
    }).catch((error: unknown) => { moduleReady = undefined; throw error })
  }
  return moduleReady
}

type ProbeGpuDevice = { destroy?: () => void }
type ProbeGpuAdapter = { requestDevice?: () => Promise<ProbeGpuDevice | null> }

let gpuReady: Promise<void> | undefined
export function requireWebGpu() {
  gpuReady ??= (async () => {
    const gpu = (navigator as Navigator & { gpu?: { requestAdapter(): Promise<ProbeGpuAdapter | null> } }).gpu
    if (!gpu?.requestAdapter) {
      gpuReady = undefined
      throw new Error("当前浏览器需要可用的 WebGPU")
    }
    let timer: ReturnType<typeof setTimeout> | undefined
    let expired = false
    let ok = false
    try {
      const probe = (async () => {
        const adapter = await gpu.requestAdapter()
        if (!adapter || expired || typeof adapter.requestDevice !== "function") return false
        const device = await adapter.requestDevice()
        if (!device) return false
        try {
          device.destroy?.()
        } catch {
          // ignore device destroy errors
        }
        return !expired
      })().catch(() => false)
      ok = await Promise.race([
        probe,
        new Promise<boolean>((resolve) => {
          timer = setTimeout(() => {
            expired = true
            resolve(false)
          }, 2500)
        }),
      ])
    } finally {
      if (timer !== undefined) clearTimeout(timer)
    }
    if (!ok) {
      gpuReady = undefined
      throw new Error("当前浏览器需要可用的 WebGPU")
    }
  })()
  return gpuReady
}

export async function withStartupTimeout(create: Promise<ChartSurface>) {
  let timer = 0
  let expired = false
  const deadline = new Promise<never>((_, reject) => {
    timer = window.setTimeout(() => {
      expired = true
      reject(new Error("图表画布初始化超时"))
    }, 10_000)
  })
  try {
    return await Promise.race([create.then((surface) => {
      if (expired) surface.free()
      return surface
    }), deadline])
  } finally {
    window.clearTimeout(timer)
  }
}

/** Retains one Bevy surface per layer while the project data changes. */
export class ChartRenderer {
  private surface?: ChartSurface
  private gpu?: HTMLCanvasElement
  private disposed = false
  private readonly uploadedImages = new Set<string>()
  private readonly target: HTMLCanvasElement
  private input: ChartInput
  private readonly interactive: boolean
  private readonly onError?: (error: unknown) => void

  constructor(
    target: HTMLCanvasElement,
    input: ChartInput,
    interactive = false,
    onError?: (error: unknown) => void,
  ) {
    this.target = target
    this.input = input
    this.interactive = interactive
    this.onError = onError
    if (interactive) {
      target.addEventListener("pointermove", this.pointer)
      target.addEventListener("pointerleave", this.pointer)
      target.addEventListener("pointerdown", this.pointer)
      target.addEventListener("pointerup", this.pointer)
      target.addEventListener("pointercancel", this.pointer)
    }
    void this.start()
  }

  private async start() {
    try {
      await requireWebGpu()
      if (this.disposed) return
      const module = await loadRenderer()
      if (this.disposed) return
      const canvas = document.createElement("canvas")
      canvas.setAttribute("aria-hidden", "true")
      canvas.tabIndex = -1
      Object.assign(canvas.style, {
        position: "absolute", inset: "0", width: "100%", height: "100%", pointerEvents: "none",
      })
      this.target.after(canvas)
      this.gpu = canvas
      const initial = this.input
      const images = new Map<string, string>()
      const surface = await withStartupTimeout(module.create(canvas, encodeChartSnapshot(initial, images)))
      if (this.disposed) {
        surface.free()
        return
      }
      this.surface = surface
      this.syncImages(images)
      this.target.dataset.chartRenderer = "bevy-webgpu"
      if (initial !== this.input) this.update(this.input)
    } catch (error) {
      this.gpu?.remove()
      if (!this.disposed) this.onError?.(error)
    }
  }

  update(input: ChartInput) {
    this.input = input
    if (!this.surface || this.disposed) return
    try {
      const images = new Map<string, string>()
      this.surface.update(encodeChartSnapshot(input, images))
      this.syncImages(images)
    } catch (error) {
      this.onError?.(error)
    }
  }

  private syncImages(images: Map<string, string>) {
    syncCanvasImages(images, this.uploadedImages, () => this.disposed ? undefined : this.surface)
  }

  private pointer = (event: PointerEvent) => {
    if (!this.surface) return
    if (event.type === "pointerleave" || event.type === "pointercancel") {
      this.surface.drag_pointer(NaN, NaN, false, false)
    } else {
      const rect = this.target.getBoundingClientRect()
      if (!rect.width || !rect.height) return
      const pressed = event.type === "pointerdown" && event.button === 0
      if (pressed) this.target.setPointerCapture(event.pointerId)
      this.surface.drag_pointer((event.clientX - rect.left) / rect.width, (event.clientY - rect.top) / rect.height,
        pressed, (event.buttons & 1) !== 0)
    }
  }

  dispose() {
    this.disposed = true
    if (this.interactive) {
      this.target.removeEventListener("pointermove", this.pointer)
      this.target.removeEventListener("pointerleave", this.pointer)
      this.target.removeEventListener("pointerdown", this.pointer)
      this.target.removeEventListener("pointerup", this.pointer)
      this.target.removeEventListener("pointercancel", this.pointer)
    }
    this.gpu?.remove()
    this.surface?.free()
    this.surface = undefined
    delete this.target.dataset.chartRenderer
  }
}
