import { useEffect, useRef, useState } from "react"
import { ChartRenderer, type ChartRenderInput } from "@/charts/renderer"

type Props = ChartRenderInput & { interactive?: boolean }

export function ChartCanvas({ interactive = false, id, name, color, chart }: Props) {
  const canvas = useRef<HTMLCanvasElement>(null)
  const renderer = useRef<ChartRenderer | null>(null)
  const currentInput = useRef<ChartRenderInput | null>(null)
  const [failed, setFailed] = useState("")

  useEffect(() => {
    const input = { id, name, color, chart }
    currentInput.current = input
    renderer.current?.update(input)
  }, [id, name, color, chart])

  useEffect(() => {
    if (!canvas.current || !currentInput.current) return
    const instance = new ChartRenderer(canvas.current, currentInput.current, interactive, (error) => {
      console.error("图表渲染失败", error)
      setFailed(error instanceof Error ? error.message : "图表加载失败")
    })
    renderer.current = instance
    return () => { instance.dispose(); renderer.current = null }
  }, [interactive])

  return <>
    <canvas ref={canvas} className="block size-full" aria-label={name} />
    {failed && <output className="absolute inset-0 flex items-center justify-center text-xs text-destructive">{failed}</output>}
  </>
}
