import {
  LayoutGrid,
  Store,
  Database,
  Settings,
  FilePlus2,
  FolderPlus,
  Import,
  ChevronDown,
  ChevronRight,
  Folder,
  Trash2,
  CircleHelp,
  Headphones,
  MessageSquareWarning,
} from "lucide-react";
import { folders, primaryNav, quickActions } from "@/data/workspace";

const iconMap: Record<string, typeof LayoutGrid> = {
  LayoutGrid,
  Store,
  Database,
  Settings,
  FilePlus2,
  FolderPlus,
  Import,
};

type Props = {
  activeNav: string;
  onNavChange: (key: string) => void;
  activeFolder: string;
  onFolderChange: (name: string) => void;
};

export function Sidebar({
  activeNav,
  onNavChange,
  activeFolder,
  onFolderChange,
}: Props) {
  return (
    <aside className="sidebar-logo flex w-[220px] shrink-0 flex-col border-r border-sidebar-border bg-sidebar">
      {/* 品牌区 */}
      <div className="flex h-[60px] shrink-0 items-center gap-2.5 border-b border-sidebar-border px-5">
        <div className="flex size-8 items-center justify-center rounded-lg bg-primary shadow-[0_0_16px_rgba(0,137,255,0.35)]">
          <svg viewBox="0 0 24 24" className="size-5 text-white" fill="currentColor">
            <path d="M12 2 3 7v10l9 5 9-5V7l-9-5Zm0 2.3 6.5 3.6L12 11.5 5.5 7.9 12 4.3ZM5 9.4l6 3.3v6.6l-6-3.3V9.4Zm8 9.9v-6.6l6-3.3v6.6l-6 3.3Z" />
          </svg>
        </div>
        <div className="flex flex-col leading-tight">
          <span className="text-[15px] font-semibold tracking-wide text-sidebar-foreground">
            山海鲸可视化
          </span>
          <span className="text-[10px] tracking-[0.18em] text-muted-foreground">
            CETUSVIEW
          </span>
        </div>
      </div>

      {/* 主导航 */}
      <nav className="sidebar-menu flex flex-col gap-0.5 px-2.5 py-3">
        {primaryNav.map((item) => {
          const Icon = iconMap[item.icon] ?? LayoutGrid;
          const active = activeNav === item.key;
          return (
            <button
              key={item.key}
              type="button"
              onClick={() => onNavChange(item.key)}
              className={`flex h-9 items-center gap-3 rounded-md px-3 text-[13px] transition-colors ${
                active
                  ? "bg-primary/15 font-medium text-primary"
                  : "text-sidebar-foreground/70 hover:bg-sidebar-accent hover:text-sidebar-foreground"
              }`}
            >
              <Icon className="size-[17px]" strokeWidth={1.8} />
              <span>{item.label}</span>
            </button>
          );
        })}
      </nav>

      <div className="mx-5 my-1 border-t border-sidebar-border" />

      {/* 快捷操作 */}
      <div className="px-2.5 py-3">
        <p className="mb-2 px-3 text-[11px] font-medium tracking-wider text-muted-foreground/70">
          快捷操作
        </p>
        <div className="flex flex-col gap-0.5">
          {quickActions.map((item) => {
            const Icon = iconMap[item.icon] ?? FilePlus2;
            return (
              <button
                key={item.key}
                type="button"
                title={item.desc}
                className="flex h-9 items-center gap-3 rounded-md px-3 text-[13px] text-sidebar-foreground/70 transition-colors hover:bg-sidebar-accent hover:text-sidebar-foreground"
              >
                <Icon className="size-[17px]" strokeWidth={1.8} />
                <span>{item.label}</span>
              </button>
            );
          })}
        </div>
      </div>

      {/* 文件夹树 */}
      <div className="min-h-0 flex-1 overflow-y-auto px-2.5 pb-2">
        <div className="mb-2 flex items-center justify-between px-3">
          <span className="text-[11px] font-medium tracking-wider text-muted-foreground/70">
            我的文件夹
          </span>
          <ChevronDown className="size-3.5 text-muted-foreground" />
        </div>
        <div className="flex flex-col gap-0.5">
          {folders.map((folder) => {
            const active = activeFolder === folder.name;
            const isTrash = folder.name === "回收站";
            return (
              <button
                key={folder.name}
                type="button"
                onClick={() => onFolderChange(folder.name)}
                className={`flex h-8 items-center gap-2.5 rounded-md px-3 text-[12px] transition-colors ${
                  active
                    ? "bg-sidebar-accent text-sidebar-foreground"
                    : "text-sidebar-foreground/60 hover:bg-sidebar-accent/60 hover:text-sidebar-foreground"
                }`}
              >
                {isTrash ? (
                  <Trash2 className="size-[15px]" strokeWidth={1.8} />
                ) : (
                  <Folder className="size-[15px] text-primary/70" strokeWidth={1.8} />
                )}
                <span className="flex-1 text-left">{folder.name}</span>
                {folder.count > 0 && (
                  <span className="text-[11px] text-muted-foreground">{folder.count}</span>
                )}
              </button>
            );
          })}
        </div>
      </div>

      {/* 底部：广告位 + 版本 + 帮助 */}
      <div className="sidebar-footer shrink-0 border-t border-sidebar-border px-3 py-3">
        <div className="mb-3 rounded-lg border border-primary/20 bg-gradient-to-br from-primary/15 to-transparent p-3">
          <p className="text-[12px] font-medium text-foreground">升级旗舰套餐</p>
          <p className="mt-1 text-[11px] leading-relaxed text-muted-foreground">
            解锁 3D 场景、云渲染与更多组件
          </p>
          <button
            type="button"
            className="mt-2 rounded bg-primary px-2.5 py-1 text-[11px] font-medium text-primary-foreground hover:bg-primary/85"
          >
            立即升级
          </button>
        </div>
        <div className="flex items-center justify-between text-[11px] text-muted-foreground">
          <span className="version-info">v4.3.5</span>
          <div className="flex items-center gap-2.5">
            <CircleHelp className="size-3.5 cursor-pointer hover:text-foreground" />
            <Headphones className="size-3.5 cursor-pointer hover:text-foreground" />
            <MessageSquareWarning className="size-3.5 cursor-pointer hover:text-foreground" />
          </div>
        </div>
      </div>
    </aside>
  );
}

export { ChevronRight };
