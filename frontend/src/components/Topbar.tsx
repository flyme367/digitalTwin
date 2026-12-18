import {
  Search,
  Bell,
  Download,
  Minus,
  Square,
  X,
  ChevronDown,
} from "lucide-react";

type Props = {
  search: string;
  onSearchChange: (value: string) => void;
};

export function Topbar({ search, onSearchChange }: Props) {
  return (
    <header className="main-topbar flex h-[60px] shrink-0 items-center justify-between border-b border-border bg-card px-6">
      <div className="topbar-search relative w-[320px]">
        <Search className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" />
        <input
          value={search}
          onChange={(e) => onSearchChange(e.target.value)}
          placeholder="搜索项目、模板、组件..."
          className="h-9 w-full rounded-md border border-input bg-background/60 pl-9 pr-3 text-[13px] text-foreground outline-none transition-colors placeholder:text-muted-foreground/70 focus:border-primary/60 focus:ring-2 focus:ring-primary/15"
        />
      </div>

      <div className="topbar-actions flex items-center gap-4">
        <button
          type="button"
          className="btn-customized-services flex items-center gap-1.5 rounded-md px-2.5 py-1.5 text-[12px] text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
        >
          <Download className="size-4" />
          下载客户端
          <ChevronDown className="size-3" />
        </button>

        <button
          type="button"
          aria-label="通知"
          className="relative flex size-8 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
        >
          <Bell className="size-[18px]" />
          <span className="absolute right-1.5 top-1.5 size-1.5 rounded-full bg-primary" />
        </button>

        <div className="flex items-center gap-2.5 border-l border-border pl-4">
          <div className="flex size-8 items-center justify-center rounded-full bg-gradient-to-br from-primary to-violet-500 text-[12px] font-semibold text-white">
            山
          </div>
          <div className="flex flex-col leading-tight">
            <span className="text-[12px] font-medium text-foreground">山海用户</span>
            <span className="text-[10px] text-muted-foreground">免费套餐</span>
          </div>
          <ChevronDown className="size-3.5 text-muted-foreground" />
        </div>

        {/* 模拟窗口控制按钮 */}
        <div className="ml-2 flex items-center gap-1 border-l border-border pl-4 text-muted-foreground">
          <button type="button" aria-label="最小化" className="flex size-7 items-center justify-center rounded hover:bg-accent hover:text-foreground">
            <Minus className="size-3.5" />
          </button>
          <button type="button" aria-label="最大化" className="flex size-7 items-center justify-center rounded hover:bg-accent hover:text-foreground">
            <Square className="size-3" />
          </button>
          <button type="button" aria-label="关闭" className="flex size-7 items-center justify-center rounded hover:bg-destructive/20 hover:text-destructive">
            <X className="size-3.5" />
          </button>
        </div>
      </div>
    </header>
  );
}
