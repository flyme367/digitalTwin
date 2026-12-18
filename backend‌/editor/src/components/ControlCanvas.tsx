import { useEffect, useRef, useState } from "react"
import { ControlRenderer } from "@/controls/renderer"
import type { ControlInput } from "@/controls/wire"

type Props = ControlInput & { interactive?: boolean }

export function ControlCanvas({ interactive = false, id, name, color, control }: Props) {
  const canvas = useRef<HTMLCanvasElement>(null)
  const renderer = useRef<ControlRenderer | null>(null)
  const current = useRef<ControlInput | null>(null)
  const [failed, setFailed] = useState("")
  useEffect(() => {
    const input = { id, name, color, control }
    current.current = input
    renderer.current?.update(input)
  }, [id, name, color, control])
  useEffect(() => {
    if (!canvas.current || !current.current) return
    const instance = new ControlRenderer(canvas.current, current.current, interactive, (error) => {
      console.error("控件渲染失败", error)
      setFailed(error instanceof Error ? error.message : "控件加载失败")
    })
    renderer.current = instance
    return () => { instance.dispose(); renderer.current = null }
  }, [interactive])
  return <>
    <canvas ref={canvas} className="block size-full" aria-label={name} />
    {failed && <output className="absolute inset-0 flex items-center justify-center text-xs text-destructive">{failed}</output>}
  </>
}
