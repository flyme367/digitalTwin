import * as React from "react"
import { cn } from "cn"
import { Switch as SwitchPrimitive } from "radix-ui"

/**
 * 山海鲸滑轨开关（1:1）：24×16 轨道区，内含 22×7 细轨道线
 * （关 #414242 / 开 var(--primary)）+ 14px 圆形滑块（var(--card) 底、var(--input) 描边），
 * 关态滑块靠左、开态平移 12px，过渡 0.2s。
 */
function Switch({
  className,
  size = "default",
  ...props
}: React.ComponentProps<typeof SwitchPrimitive.Root> & {
  size?: "sm" | "default"
}) {
  return (
    <SwitchPrimitive.Root
      data-slot="switch"
      data-size={size}
      className={cn(
        "peer group/switch relative inline-flex h-4 w-6 shrink-0 outline-none focus-visible:ring-2 focus-visible:ring-ring data-disabled:cursor-not-allowed data-disabled:opacity-50",
        className
      )}
      {...props}
    >
      {/* 细轨道线 */}
      <span
        aria-hidden="true"
        className={cn(
          "pointer-events-none absolute inset-x-0.5 top-1/2 h-[7px] -translate-y-1/2 rounded-full transition-colors duration-200",
          "bg-[var(--switch-off-bg,#414242)] group-data-[state=checked]/switch:bg-primary"
        )}
      />
      <SwitchPrimitive.Thumb
        data-slot="switch-thumb"
        className="pointer-events-none absolute left-0 top-[1px] block size-3.5 rounded-full border border-input bg-card transition-transform duration-200 group-data-[state=checked]/switch:translate-x-3"
      />
    </SwitchPrimitive.Root>
  )
}

export { Switch }
