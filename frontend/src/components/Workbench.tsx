import {
  MoreHorizontal,
  Play,
  Pencil,
  Share2,
  Clock3,
  Sparkles,
  ArrowRight,
  FolderOpen,
} from "lucide-react";
import type { Project } from "@/data/workspace";
import { widgetCategories } from "@/data/workspace";

type Props = {
  projects: Project[];
  search: string;
  folder: string;
  onOpenProject: (project: Project) => void;
};

/** 用 CSS 画出的项目缩略图（无需外部图片资源） */
function ProjectPreview({ project }: { project: Project }) {
  const accent = project.accent;
  return (
    <div className="relative h-[132px] w-full overflow-hidden rounded-t-lg bg-[#0d1117]">
      <div
        className="absolute inset-0 opacity-40"
        style={{
          backgroundImage: `linear-gradient(${accent}22 1px, transparent 1px), linear-gradient(90deg, ${accent}22 1px, transparent 1px)`,
          backgroundSize: "22px 22px",
        }}
      />
      {project.preview === "city" && (
        <>
          <div className="absolute bottom-0 left-1/2 h-[70px] w-[160px] -translate-x-1/2 rounded-t-sm bg-gradient-to-t from-slate-800 to-slate-700/60" />
          <div className="absolute bottom-[52px] left-[38%] h-12 w-6 rounded-t-sm bg-slate-600/80" />
          <div className="absolute bottom-[60px] left-[52%] h-16 w-5 rounded-t-sm bg-slate-500/80" />
          <div className="absolute bottom-[48px] left-[64%] h-10 w-7 rounded-t-sm bg-slate-600/70" />
        </>
      )}
      {project.preview === "factory" && (
        <>
          <div className="absolute bottom-3 left-4 right-4 flex items-end gap-1.5">
            {[28, 44, 34, 56, 40, 50].map((h, i) => (
              <div key={i} className="flex-1 rounded-t-sm bg-slate-600/70" style={{ height: h }} />
            ))}
          </div>
        </>
      )}
      {project.preview === "chart" && (
        <div className="absolute inset-x-6 bottom-4 flex h-[80px] items-end gap-2">
          {[40, 65, 48, 80, 58, 72, 90].map((h, i) => (
            <div key={i} className="flex-1 rounded-t-sm" style={{ height: `${h}%`, background: `linear-gradient(180deg, ${accent}, ${accent}44)` }} />
          ))}
        </div>
      )}
      {project.preview === "building" && (
        <div className="absolute bottom-0 left-1/2 flex h-[90px] w-[120px] -translate-x-1/2 items-end gap-1">
          <div className="h-full w-1/3 rounded-t bg-slate-600/80" />
          <div className="h-3/4 w-1/3 rounded-t bg-slate-500/80" />
          <div className="h-1/2 w-1/3 rounded-t bg-slate-600/70" />
        </div>
      )}
      {project.preview === "report" && (
        <div className="absolute inset-6 rounded border border-white/5 bg-white/[0.03] p-3">
          <div className="h-2 w-1/2 rounded bg-white/10" />
          <div className="mt-3 space-y-1.5">
            {[80, 65, 90, 55].map((w, i) => (
              <div key={i} className="h-1.5 rounded bg-white/[0.07]" style={{ width: `${w}%` }} />
            ))}
          </div>
        </div>
      )}
      <div
        className="absolute inset-0"
        style={{ background: `radial-gradient(ellipse at 50% 120%, ${accent}30, transparent 70%)` }}
      />
      {project.published && (
        <span className="absolute right-2 top-2 rounded bg-emerald-500/20 px-1.5 py-0.5 text-[10px] font-medium text-emerald-400">
          已发布
        </span>
      )}
    </div>
  );
}

export function Workbench({ projects, search, folder, onOpenProject }: Props) {
  const filtered = projects.filter((p) => {
    const matchSearch =
      !search || p.name.toLowerCase().includes(search.toLowerCase());
    const matchFolder =
      folder === "全部项目" || folder === "回收站" || p.folder === folder;
    return matchSearch && matchFolder;
  });

  return (
    <div className="home-workbench min-h-0 flex-1 overflow-y-auto px-8 py-7">
      {/* 页面标题 */}
      <div className="mb-6 flex items-end justify-between">
        <div>
          <h1 className="text-[22px] font-semibold tracking-tight text-foreground">
            {folder === "全部项目" ? "我的项目" : folder}
          </h1>
          <p className="mt-1 text-[12px] text-muted-foreground">
            {folder === "回收站"
              ? "删除的项目会先进入回收站"
              : `共 ${folder === "全部项目" ? projects.length : filtered.length} 个项目`}
          </p>
        </div>
        <button
          type="button"
          className="flex h-9 items-center gap-2 rounded-md bg-primary px-4 text-[13px] font-medium text-primary-foreground transition-colors hover:bg-primary/85"
        >
          <FolderOpen className="size-4" />
          新建项目
        </button>
      </div>

      {/* 项目卡片网格 */}
      {filtered.length > 0 ? (
        <div className="grid grid-cols-[repeat(auto-fill,minmax(230px,1fr))] gap-5">
          {filtered.map((project) => (
            <button
              key={project.id}
              type="button"
              onClick={() => onOpenProject(project)}
              className="group overflow-hidden rounded-lg border border-border bg-card text-left transition-all hover:-translate-y-0.5 hover:border-primary/50 hover:shadow-[0_8px_30px_rgba(0,0,0,0.4)]"
            >
              <div className="relative">
                <ProjectPreview project={project} />
                <div className="absolute inset-0 flex items-center justify-center bg-black/50 opacity-0 transition-opacity group-hover:opacity-100">
                  <span className="flex items-center gap-1.5 rounded-full border border-white/20 bg-white/10 px-3 py-1.5 text-[12px] font-medium text-white backdrop-blur">
                    <Play className="size-3.5 fill-current" />
                    打开项目
                  </span>
                </div>
              </div>
              <div className="p-3.5">
                <div className="flex items-start justify-between gap-2">
                  <h3 className="truncate text-[13px] font-medium text-foreground">
                    {project.name}
                  </h3>
                  <MoreHorizontal className="size-4 shrink-0 text-muted-foreground opacity-0 transition-opacity group-hover:opacity-100" />
                </div>
                <div className="mt-2 flex items-center gap-1.5 text-[11px] text-muted-foreground">
                  <Clock3 className="size-3" />
                  {project.updated}
                </div>
                <div className="mt-3 flex items-center gap-2 border-t border-border/60 pt-2.5 text-[11px] text-muted-foreground">
                  <button type="button" className="flex items-center gap-1 rounded px-1.5 py-1 hover:bg-accent hover:text-foreground">
                    <Pencil className="size-3" />
                    编辑
                  </button>
                  <button type="button" className="flex items-center gap-1 rounded px-1.5 py-1 hover:bg-accent hover:text-foreground">
                    <Share2 className="size-3" />
                    发布
                  </button>
                </div>
              </div>
            </button>
          ))}
        </div>
      ) : (
        <div className="flex flex-col items-center justify-center rounded-lg border border-dashed border-border py-20">
          <FolderOpen className="size-10 text-muted-foreground/40" />
          <p className="mt-3 text-[13px] text-muted-foreground">暂无项目</p>
        </div>
      )}

      {/* 资源中心 / 组件库分类 */}
      <div className="mt-9">
        <div className="mb-4 flex items-center justify-between">
          <div className="flex items-center gap-2">
            <Sparkles className="size-4 text-primary" />
            <h2 className="text-[15px] font-semibold text-foreground">组件库</h2>
            <span className="text-[11px] text-muted-foreground">快速构建你的可视化大屏</span>
          </div>
          <button type="button" className="flex items-center gap-1 text-[12px] text-primary hover:underline">
            查看全部
            <ArrowRight className="size-3.5" />
          </button>
        </div>
        <div className="grid grid-cols-[repeat(auto-fill,minmax(120px,1fr))] gap-3">
          {widgetCategories.map((cat) => (
            <button
              key={cat.key}
              type="button"
              className="flex flex-col items-center gap-2 rounded-lg border border-border bg-card px-2 py-5 transition-all hover:border-primary/50 hover:bg-accent"
            >
              <div className="flex size-10 items-center justify-center rounded-lg bg-primary/10 text-[13px] font-semibold text-primary">
                {cat.label.slice(0, 1)}
              </div>
              <span className="text-[12px] font-medium text-foreground">{cat.label}</span>
              <span className="text-[10px] text-muted-foreground">{cat.count} 个组件</span>
            </button>
          ))}
        </div>
      </div>
    </div>
  );
}
