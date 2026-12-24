import fontUrl from "@/vendor/data-wind/fonts/NotoSansSC-Subset.otf?url"

export type { ChartInput as ChartRenderInput, ChartState } from "./wire"

export const CHART_FONT_URL = fontUrl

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
