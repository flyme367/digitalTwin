import { useEffect, useRef } from "react"
import { ControlRenderer } from "@/controls/renderer"
import type { ControlInput } from "@/controls/wire"

type Props = ControlInput & {
  onSnapshot: (id: string, snapshot: Uint8Array) => void
  onError?: (error: unknown) => void
}

/** Native input targets for a control already drawn by the enclosing Bevy canvas. */
export function ControlTargets({ id, name, color, control, onSnapshot, onError }: Props) {
  const canvas = useRef<HTMLCanvasElement>(null)
  const renderer = useRef<ControlRenderer | null>(null)
  const currentInput = useRef<ControlInput | null>(null)
  const callbacks = useRef({ onSnapshot, onError })

  useEffect(() => { callbacks.current = { onSnapshot, onError } }, [onSnapshot, onError])
  useEffect(() => {
    const input = { id, name, color, control }
    currentInput.current = input
    renderer.current?.update(input)
  }, [id, name, color, control])
  useEffect(() => {
    if (!canvas.current || !currentInput.current) return
    const instance = new ControlRenderer(canvas.current, currentInput.current, true,
      (error) => callbacks.current.onError?.(error), {
        nativeTargetsOnly: true,
        onRuntimeSnapshot: (layerId, bytes) => callbacks.current.onSnapshot(layerId, bytes),
      })
    renderer.current = instance
    return () => { instance.dispose(); renderer.current = null }
  }, [id])

  return <canvas ref={canvas} className="block size-full" aria-hidden="true" />
}
