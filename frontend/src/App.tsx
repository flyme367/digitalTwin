import { useState } from "react";
import { Sidebar } from "@/components/Sidebar";
import { Topbar } from "@/components/Topbar";
import { Workbench } from "@/components/Workbench";
import { projects as allProjects, type Project } from "@/data/workspace";

export default function App() {
  const [activeNav, setActiveNav] = useState("home");
  const [activeFolder, setActiveFolder] = useState("全部项目");
  const [search, setSearch] = useState("");
  const [opened, setOpened] = useState<Project | null>(null);

  const handleNavChange = (key: string) => {
    setActiveNav(key);
    if (key === "home") setActiveFolder("全部项目");
  };

  const handleFolderChange = (name: string) => {
    setActiveFolder(name);
    setActiveNav("home");
  };

  if (opened) {
    return (
      <div className="flex h-screen w-screen flex-col bg-background">
        <div className="flex h-12 shrink-0 items-center justify-between border-b border-border bg-card px-5">
          <button
            type="button"
            onClick={() => setOpened(null)}
            className="text-[13px] text-muted-foreground hover:text-foreground"
          >
            ← 返回项目列表
          </button>
          <span className="text-[13px] font-medium text-foreground">{opened.name}</span>
          <span className="text-[11px] text-muted-foreground">编辑器演示</span>
        </div>
        <div className="flex min-h-0 flex-1">
          <aside className="flex w-[200px] shrink-0 flex-col border-r border-border bg-card p-3">
            <p className="mb-2 px-2 text-[11px] font-medium tracking-wider text-muted-foreground">图层</p>
            {["背景", "主视觉", "数据图表", "标题文本"].map((layer) => (
              <div key={layer} className="rounded px-2 py-2 text-[12px] text-foreground/80 hover:bg-accent">
                {layer}
              </div>
            ))}
          </aside>
          <main
            className="relative min-w-0 flex-1"
            style={{
              background: `radial-gradient(ellipse at 50% 100%, ${opened.accent}25, transparent 65%), #0d1117`,
            }}
          >
            <div className="absolute inset-0 flex items-center justify-center">
              <div className="text-center">
                <div className="mx-auto mb-4 size-16 rounded-2xl border border-white/10 bg-white/5" />
                <p className="text-lg font-semibold text-white/90">{opened.name}</p>
                <p className="mt-2 text-[12px] text-white/40">项目画布预览</p>
              </div>
            </div>
          </main>
          <aside className="flex w-[240px] shrink-0 flex-col border-l border-border bg-card p-3">
            <p className="mb-2 px-2 text-[11px] font-medium tracking-wider text-muted-foreground">属性</p>
            {["位置", "尺寸", "旋转", "透明度"].map((prop) => (
              <div key={prop} className="mb-2 flex items-center justify-between rounded px-2 py-2 text-[12px] text-foreground/80 hover:bg-accent">
                <span>{prop}</span>
                <span className="text-muted-foreground">0</span>
              </div>
            ))}
          </aside>
        </div>
      </div>
    );
  }

  return (
    <div className="main-view flex h-screen w-screen overflow-hidden bg-background">
      <Sidebar
        activeNav={activeNav}
        onNavChange={handleNavChange}
        activeFolder={activeFolder}
        onFolderChange={handleFolderChange}
      />
      <div className="main-panel flex min-w-0 flex-1 flex-col">
        <Topbar search={search} onSearchChange={setSearch} />
        <div className="main-panel-body flex min-h-0 flex-1 flex-col">
          {activeNav === "home" ? (
            <Workbench
              projects={allProjects}
              search={search}
              folder={activeFolder}
              onOpenProject={setOpened}
            />
          ) : (
            <div className="flex min-h-0 flex-1 items-center justify-center">
              <div className="text-center">
                <p className="text-[15px] text-muted-foreground">
                  {activeNav === "market"
                    ? "资源中心"
                    : activeNav === "data"
                      ? "数据管理"
                      : "设置中心"}
                </p>
                <p className="mt-2 text-[12px] text-muted-foreground/60">该模块正在建设中</p>
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
