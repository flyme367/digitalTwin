import { useState } from "react"
import {
  BookOpen,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  ChevronUp,
  Clock,
  Compass,
  Database,
  Download,
  ExternalLink,
  FolderPlus,
  Globe2,
  Layers,
  Monitor,
  Palette,
  Play,
  Rocket,
  Server,
  Sparkles,
  Terminal,
  Video,
} from "lucide-react"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Collapsible, CollapsibleContent } from "@/components/ui/collapsible"
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog"
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
} from "@/components/ui/sheet"
import { loadQuickStartCollapsed, saveQuickStartCollapsed } from "@/lib/workspaceSettings"

export type QuickStartVideoTutorial = {
  id: string
  title: string
  duration: string
  category: string
  summary: string
  docUrl: string
  videoUrl: string
  accent: string
}

export const QUICK_START_VIDEO_TUTORIALS: QuickStartVideoTutorial[] = [
  {
    id: "2d-dashboard-intro",
    title: "二维可视化大屏制作入门",
    duration: "21分50秒",
    category: "入门必看",
    summary: "从零构建二维可视化大屏，掌握看板尺寸、图表排版、样式调整与交互预览全流程。",
    docUrl: "https://www.shanhaibi.com/docs/v1/yof7k09laetrbcgf/",
    videoUrl: "https://www.shanhaibi.com/client/videos",
    accent: "from-sky-500/25 via-blue-600/15 to-transparent",
  },
  {
    id: "3d-twin-intro",
    title: "三维可视化大屏制作入门",
    duration: "12分15秒",
    category: "3D孪生",
    summary: "学习创建鲸孪生三维场景、加载模型库资产、配置视角相机与 2D/3D 混合联动。",
    docUrl: "https://www.shanhaibi.com/docs/v1/sch03c/",
    videoUrl: "https://www.shanhaibi.com/client/videos",
    accent: "from-indigo-500/25 via-violet-600/15 to-transparent",
  },
  {
    id: "dev-entry-debug",
    title: "二次开发入口及调试方式",
    duration: "8分24秒",
    category: "二开脚本",
    summary: "了解 Lua 5.4 脚本扩展入口、事件钩子、选中传递与本地调试方式。",
    docUrl: "https://www.shanhaibi.com/docs/v1/7fqlfz27ffu0/",
    videoUrl: "https://www.shanhaibi.com/client/videos",
    accent: "from-emerald-500/25 via-teal-600/15 to-transparent",
  },
  {
    id: "asset-library-overview",
    title: "资产库概述",
    duration: "2分35秒",
    category: "资产管理",
    summary: "快速了解 3D 模型库、组件套件、拓扑图元、材质贴图与自定义资产模板复用方法。",
    docUrl: "https://www.shanhaibi.com/docs/v1/cmv568/",
    videoUrl: "https://www.shanhaibi.com/client/videos",
    accent: "from-amber-500/25 via-orange-600/15 to-transparent",
  },
  {
    id: "render-modes-overview",
    title: "渲染模式概览",
    duration: "19分49秒",
    category: "视觉渲染",
    summary: "深入对比 WebGPU / WebGL2 渲染管线、PBR 光影、后处理色调映射与性能调优。",
    docUrl: "https://www.shanhaibi.com/docs/v1/fecf86/",
    videoUrl: "https://www.shanhaibi.com/client/videos",
    accent: "from-cyan-500/25 via-sky-600/15 to-transparent",
  },
  {
    id: "3d-map-style-settings",
    title: "写实风和科技风等3D地图设置",
    duration: "2分42秒",
    category: "GIS地图",
    summary: "一键切换写实风、科技风 3D 地图底图，配置地形高程、行政边界与光影氛围。",
    docUrl: "https://www.shanhaibi.com/docs/v1/qtgqtt/",
    videoUrl: "https://www.shanhaibi.com/client/videos",
    accent: "from-blue-500/25 via-cyan-600/15 to-transparent",
  },
  {
    id: "water-twin-overview",
    title: "水体孪生概览",
    duration: "4分34秒",
    category: "物理水体",
    summary: "掌握水利水务与海浪波纹材质参数、流向流速与动态水位面绑定配置。",
    docUrl: "https://www.shanhaibi.com/docs/v1/wxmkvm/",
    videoUrl: "https://www.shanhaibi.com/client/videos",
    accent: "from-teal-500/25 via-cyan-700/15 to-transparent",
  },
  {
    id: "animation-overview",
    title: "动画概览",
    duration: "12分36秒",
    category: "动效交互",
    summary: "配置路径动画、组件入场与状态切换动画、相机漫游与多看板自动轮播。",
    docUrl: "https://www.shanhaibi.com/docs/v1/dco9tw/",
    videoUrl: "https://www.shanhaibi.com/client/videos",
    accent: "from-purple-500/25 via-fuchsia-600/15 to-transparent",
  },
  {
    id: "2d-gis-tile-map",
    title: "如何使用二维GIS瓦片地图？",
    duration: "10分13秒",
    category: "GIS地图",
    summary: "接入 XYZ / WMTS / ArcGIS 瓦片地图服务，叠加散点热力与区域下钻联动。",
    docUrl: "https://www.shanhaibi.com/docs/v1/qtgqtt/",
    videoUrl: "https://www.shanhaibi.com/client/videos",
    accent: "from-lime-500/25 via-emerald-600/15 to-transparent",
  },
  {
    id: "contour-map-overview",
    title: "轮廓地图概述",
    duration: "5分06秒",
    category: "GIS地图",
    summary: "使用 GeoJSON 省市轮廓地图、飞线图、柱状地图与动态区域数据绑定。",
    docUrl: "https://www.shanhaibi.com/docs/v1/qtgqtt/",
    videoUrl: "https://www.shanhaibi.com/client/videos",
    accent: "from-rose-500/25 via-pink-600/15 to-transparent",
  },
]

export type OnboardingStep = {
  step: number
  id: string
  title: string
  shortTitle: string
  docSlug: string
  docUrl: string
  description: string
  tips: string[]
  actionLabel: string
  actionKind: "create-project" | "starter-example" | "open-plaza" | "open-docs"
}

export const ONBOARDING_STEPS: OnboardingStep[] = [
  {
    step: 1,
    id: "step-1-create",
    title: "第一步 新建项目",
    shortTitle: "新建项目",
    docSlug: "yof7k09laetrbcgf",
    docUrl: "https://www.shanhaibi.com/docs/v1/yof7k09laetrbcgf/",
    description: "点击工作台「新建项目」，选择空白大屏、3D空场景或行业模板，并设置看板尺寸（默认 1920×1080 或 4K / 自定义分辨率）。",
    tips: [
      "可在弹窗右侧直接设置看板尺寸（1920×1080、3840×2160、3840×1080、自定义）",
      "支持从「新手入门示例」一键创建带示例图表与数据的教学项目",
    ],
    actionLabel: "打开新建项目",
    actionKind: "create-project",
  },
  {
    step: 2,
    id: "step-2-template",
    title: "第二步 下载模板",
    shortTitle: "下载模板",
    docSlug: "bssqfz",
    docUrl: "https://www.shanhaibi.com/docs/v1/bssqfz/",
    description: "在「素材广场」按 5 大分类或行业标签浏览模板，查看模板场景详情并一键套用为自己的可编辑项目。",
    tips: [
      "支持按「大屏看板 / 数字孪生 / 物理和仿真 / GIS和地图 / BI报表看板」与行业标签筛选",
      "也支持通过「导入 (.dtpj)」直接导入外部山海鲸项目文件",
    ],
    actionLabel: "前往素材广场",
    actionKind: "open-plaza",
  },
  {
    step: 3,
    id: "step-3-connect-data",
    title: "第三步 连接数据",
    shortTitle: "连接数据",
    docSlug: "gx69fi",
    docUrl: "https://www.shanhaibi.com/docs/v1/gx69fi/",
    description: "进入编辑器「数据 -> 添加数据」，接入 Excel/CSV/JSON 文件、HTTP API、WebSocket、Webhook 或 25 种数据库数据源。",
    tips: [
      "支持静态文件快照与动态定时/实时推送刷新策略",
      "数据库密码与连接凭据保存在本地安全通道，导出 .dtpj 时支持脱敏转换",
    ],
    actionLabel: "查看连接数据文档",
    actionKind: "open-docs",
  },
  {
    step: 4,
    id: "step-4-bind-data",
    title: "第四步 绑定数据到组件",
    shortTitle: "绑定数据到组件",
    docSlug: "lu4w0o",
    docUrl: "https://www.shanhaibi.com/docs/v1/lu4w0o/",
    description: "从左侧组件栏添加图表、文本、控件或 3D 模型到画布，在右侧「数据」面板中拖拽字段完成数据绑定、筛选与条件样式。",
    tips: [
      "支持单值字段、维度/度量多系列绑定及动态数据项",
      "可结合「数据条件」实现阈值告警颜色与 3D 设备状态联动",
    ],
    actionLabel: "创建示例练手",
    actionKind: "starter-example",
  },
  {
    step: 5,
    id: "step-5-style",
    title: "第五步 修改组件样式",
    shortTitle: "修改组件样式",
    docSlug: "miliwo",
    docUrl: "https://www.shanhaibi.com/docs/v1/miliwo/",
    description: "在右侧「样式 / 交互 / 代码」面板精细调整组件尺寸坐标、背景边框、图表色盘、多状态动画及点击交互规则。",
    tips: [
      "支持子看板前景/背景层、响应式布局与跨大屏复制组件",
      "可在工作台「设置中心」切换深色/浅色主题与自动保存间隔",
    ],
    actionLabel: "查看样式文档",
    actionKind: "open-docs",
  },
  {
    step: 6,
    id: "step-6-preview",
    title: "第六步 项目预览",
    shortTitle: "项目预览",
    docSlug: "ddxlrnz6vldiylwe",
    docUrl: "https://www.shanhaibi.com/docs/v1/ddxlrnz6vldiylwe/",
    description: "点击编辑器右上角「预览」按钮（支持从头开始预览或预览当前看板），测试全屏自适应缩放、自动轮播与交互联动。",
    tips: [
      "预览态会激活动态数据定时刷新与 URL 参数 ({:param}) 传递",
      "支持快捷键 Ctrl+Alt+H 显隐底部控制工具栏",
    ],
    actionLabel: "查看预览文档",
    actionKind: "open-docs",
  },
  {
    step: 7,
    id: "step-7-deploy",
    title: "第七步 项目部署",
    shortTitle: "项目部署",
    docSlug: "axd4ii",
    docUrl: "https://www.shanhaibi.com/docs/v1/axd4ii/",
    description: "点击「发布」生成独立 Web 访问链接（支持密码保护、水印、iframe 白名单、自定义后缀），或导出离线部署包 (*-deploy.dtpj) 到本地/局域网查看器。",
    tips: [
      "支持桌面端「山海鲸查看器」与 Linux 无桌面独立 Web 服务部署",
      "支持实时更新与手动同步两种发布更新策略",
    ],
    actionLabel: "查看部署文档",
    actionKind: "open-docs",
  },
]

const STEP_ICONS = [
  FolderPlus,
  Sparkles,
  Database,
  Layers,
  Palette,
  Monitor,
  Rocket,
]

type QuickStartGuideProps = {
  pending?: boolean
  starterBusy?: boolean
  onOpenCreateProject: () => void
  onOpenPlaza: () => void
  onLaunchStarterExample: () => void
}

export function QuickStartGuide({
  pending = false,
  starterBusy = false,
  onOpenCreateProject,
  onOpenPlaza,
  onLaunchStarterExample,
}: QuickStartGuideProps) {
  const [collapsed, setCollapsed] = useState(() => loadQuickStartCollapsed())
  const [drawerOpen, setDrawerOpen] = useState(false)
  const [activeStepIndex, setActiveStepIndex] = useState(0)
  const [completedSteps, setCompletedSteps] = useState<string[]>([])
  const [selectedVideo, setSelectedVideo] = useState<QuickStartVideoTutorial | null>(null)

  const currentStep = ONBOARDING_STEPS[activeStepIndex] ?? ONBOARDING_STEPS[0]!

  function toggleCollapsed() {
    const next = !collapsed
    setCollapsed(next)
    saveQuickStartCollapsed(next)
  }

  function markStepDone(id: string) {
    setCompletedSteps((prev) => (prev.includes(id) ? prev : [...prev, id]))
  }

  function handleStepAction(step: OnboardingStep) {
    markStepDone(step.id)
    if (step.actionKind === "create-project") {
      setDrawerOpen(false)
      onOpenCreateProject()
      return
    }
    if (step.actionKind === "open-plaza") {
      setDrawerOpen(false)
      onOpenPlaza()
      return
    }
    if (step.actionKind === "starter-example") {
      setDrawerOpen(false)
      onLaunchStarterExample()
      return
    }
    window.open(step.docUrl, "_blank", "noopener,noreferrer")
  }

  return (
    <>
      <section
        aria-label="快速入门与视频教程"
        className="mb-5 rounded-md border border-border bg-card/80 px-4 py-3"
      >
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex flex-wrap items-center gap-2.5">
            <span className="inline-flex size-6 items-center justify-center rounded bg-primary/15 text-primary">
              <Video className="size-3.5" aria-hidden="true" />
            </span>
            <h2 className="text-sm font-semibold text-foreground">快速入门 · 视频教程</h2>
            <Badge variant="secondary" className="rounded-[3px] text-[11px] font-normal">
              10 节精选 · 7 步上手
            </Badge>
          </div>
          <div className="flex flex-wrap items-center gap-1.5">
            <Button
              type="button"
              variant="outline"
              size="xs"
              disabled={pending || starterBusy}
              onClick={onLaunchStarterExample}
            >
              <Sparkles data-icon="inline-start" aria-hidden="true" />
              {starterBusy ? "正在创建示例..." : "新手入门示例"}
            </Button>
            <Button
              type="button"
              variant="outline"
              size="xs"
              onClick={() => setDrawerOpen(true)}
            >
              <Compass data-icon="inline-start" aria-hidden="true" />
              更多教程
            </Button>
            <Button
              type="button"
              variant="ghost"
              size="xs"
              aria-expanded={!collapsed}
              onClick={toggleCollapsed}
            >
              {collapsed ? (
                <>
                  展开
                  <ChevronDown data-icon="inline-end" aria-hidden="true" />
                </>
              ) : (
                <>
                  收起
                  <ChevronUp data-icon="inline-end" aria-hidden="true" />
                </>
              )}
            </Button>
          </div>
        </div>

        <Collapsible open={!collapsed} onOpenChange={(open) => {
          setCollapsed(!open)
          saveQuickStartCollapsed(!open)
        }}>
          <CollapsibleContent className="pt-3">
            <ul
              className="m-0 flex list-none gap-3 overflow-x-auto p-0 pb-1.5"
              aria-label="视频教程推荐列表"
            >
              {QUICK_START_VIDEO_TUTORIALS.map((video) => (
                <li key={video.id} className="shrink-0">
                  <button
                    type="button"
                    aria-label={`${video.title} ${video.duration}`}
                    onClick={() => setSelectedVideo(video)}
                    className="group relative flex h-full w-52 flex-col justify-between overflow-hidden rounded border border-border bg-background/80 p-3 text-left transition-colors hover:border-primary/70 hover:bg-accent/50 focus-visible:outline-2 focus-visible:outline-ring"
                  >
                    <div
                      className={`pointer-events-none absolute inset-x-0 top-0 h-14 bg-gradient-to-b ${video.accent}`}
                      aria-hidden="true"
                    />
                    <div className="relative flex items-center justify-between gap-2">
                      <Badge variant="outline" className="rounded-[3px] bg-card/80 text-[10px]">
                        {video.category}
                      </Badge>
                      <span className="inline-flex size-6 items-center justify-center rounded-full bg-primary/15 text-primary transition-transform group-hover:scale-105">
                        <Play className="size-3 fill-current" aria-hidden="true" />
                      </span>
                    </div>
                    <div className="relative mt-2.5">
                      <div className="line-clamp-2 text-xs font-medium leading-snug text-foreground">
                        {video.title}
                      </div>
                      <div className="mt-1.5 flex items-center gap-1 text-[11px] text-muted-foreground">
                        <Clock className="size-3" aria-hidden="true" />
                        <span>{video.duration}</span>
                      </div>
                    </div>
                  </button>
                </li>
              ))}
            </ul>
          </CollapsibleContent>
        </Collapsible>
      </section>

      <Sheet open={drawerOpen} onOpenChange={setDrawerOpen}>
        <SheetContent side="right" className="w-full overflow-y-auto sm:max-w-xl">
          <SheetHeader className="border-b border-border pb-3">
            <SheetTitle className="flex items-center gap-2 text-base font-semibold">
              <Compass className="size-4 text-primary" aria-hidden="true" />
              7 步交互式新手引导
            </SheetTitle>
            <SheetDescription className="text-xs">
              按照官方《快速入门》7 个步骤快速掌握项目创建、数据接入、样式设计与部署上线。
            </SheetDescription>
          </SheetHeader>

          <div className="flex flex-1 flex-col gap-4 p-4">
            <div className="grid gap-2">
              {ONBOARDING_STEPS.map((step, index) => {
                const Icon = STEP_ICONS[index] ?? Compass
                const isActive = index === activeStepIndex
                const isDone = completedSteps.includes(step.id)
                return (
                  <button
                    key={step.id}
                    type="button"
                    onClick={() => setActiveStepIndex(index)}
                    className={`flex items-center justify-between gap-3 rounded-md border px-3 py-2.5 text-left transition-colors ${
                      isActive
                        ? "border-primary bg-primary/10 text-foreground"
                        : "border-border bg-background/60 text-muted-foreground hover:border-border hover:bg-muted/60 hover:text-foreground"
                    }`}
                  >
                    <div className="flex min-w-0 items-center gap-2.5">
                      <span
                        className={`inline-flex size-6 shrink-0 items-center justify-center rounded text-xs font-semibold ${
                          isDone
                            ? "bg-emerald-500/15 text-emerald-500"
                            : isActive
                              ? "bg-primary text-primary-foreground"
                              : "bg-muted text-muted-foreground"
                        }`}
                      >
                        {isDone ? <CheckCircle2 className="size-3.5" aria-hidden="true" /> : step.step}
                      </span>
                      <Icon className="size-4 shrink-0" aria-hidden="true" />
                      <span className="truncate text-xs font-medium text-foreground">{step.title}</span>
                    </div>
                    <ChevronRight className="size-3.5 shrink-0 opacity-60" aria-hidden="true" />
                  </button>
                )
              })}
            </div>

            <div className="rounded-md border border-border bg-card p-4">
              <div className="flex items-center justify-between gap-2">
                <h3 className="text-sm font-semibold text-foreground">{currentStep.title}</h3>
                <Badge variant="outline" className="rounded-[3px] text-[11px]">
                  文档 ID: {currentStep.docSlug}
                </Badge>
              </div>
              <p className="mt-2 text-xs leading-relaxed text-muted-foreground">
                {currentStep.description}
              </p>
              <ul className="mt-3 grid gap-1.5 text-xs text-foreground/90">
                {currentStep.tips.map((tip) => (
                  <li key={tip} className="flex items-start gap-2">
                    <CheckCircle2 className="mt-0.5 size-3.5 shrink-0 text-primary" aria-hidden="true" />
                    <span>{tip}</span>
                  </li>
                ))}
              </ul>
              <div className="mt-4 flex flex-wrap items-center justify-between gap-2 border-t border-border pt-3">
                <a
                  href={currentStep.docUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex items-center gap-1 text-xs text-primary hover:underline"
                >
                  <BookOpen className="size-3.5" aria-hidden="true" />
                  打开官方图文教程
                  <ExternalLink className="size-3" aria-hidden="true" />
                </a>
                <div className="flex items-center gap-2">
                  {activeStepIndex < ONBOARDING_STEPS.length - 1 && (
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      onClick={() => {
                        markStepDone(currentStep.id)
                        setActiveStepIndex((prev) => Math.min(ONBOARDING_STEPS.length - 1, prev + 1))
                      }}
                    >
                      下一步
                    </Button>
                  )}
                  <Button
                    type="button"
                    size="sm"
                    onClick={() => handleStepAction(currentStep)}
                  >
                    {currentStep.actionLabel}
                  </Button>
                </div>
              </div>
            </div>
          </div>
        </SheetContent>
      </Sheet>

      <Dialog open={selectedVideo !== null} onOpenChange={(open) => { if (!open) setSelectedVideo(null) }}>
        <DialogContent className="w-[480px] max-w-[calc(100%-2rem)] gap-0 overflow-hidden p-0 sm:max-w-[480px]">
          {selectedVideo && (
            <>
              <DialogHeader className="gap-1 border-b border-border px-5 py-4 pr-11">
                <DialogTitle className="flex items-center gap-2 text-sm font-semibold">
                  <Video className="size-4 text-primary" aria-hidden="true" />
                  {selectedVideo.title}
                </DialogTitle>
                <DialogDescription className="flex items-center gap-2 text-xs">
                  <Badge variant="outline" className="rounded-[3px] text-[10px]">{selectedVideo.category}</Badge>
                  <span>时长 {selectedVideo.duration}</span>
                </DialogDescription>
              </DialogHeader>
              <div className="grid gap-3 px-5 py-4 text-xs">
                <div className={`flex aspect-video flex-col items-center justify-center gap-2 rounded border border-border bg-gradient-to-br ${selectedVideo.accent} bg-card p-4 text-center`}>
                  <span className="inline-flex size-11 items-center justify-center rounded-full bg-primary/20 text-primary">
                    <Play className="size-5 fill-current" aria-hidden="true" />
                  </span>
                  <div className="font-medium text-foreground">{selectedVideo.title}</div>
                  <div className="text-[11px] text-muted-foreground">时长：{selectedVideo.duration}</div>
                </div>
                <p className="leading-relaxed text-muted-foreground">{selectedVideo.summary}</p>
              </div>
              <DialogFooter className="m-0 mx-0 mb-0 rounded-none border-t border-border bg-muted/50 px-5 py-3 sm:justify-between">
                <Button type="button" variant="outline" size="sm" asChild>
                  <a href={selectedVideo.docUrl} target="_blank" rel="noopener noreferrer">
                    <BookOpen data-icon="inline-start" aria-hidden="true" />
                    对应图文文档
                  </a>
                </Button>
                <div className="flex items-center gap-2">
                  <Button type="button" variant="outline" size="sm" onClick={() => setSelectedVideo(null)}>
                    关闭
                  </Button>
                  <Button type="button" size="sm" asChild>
                    <a href={selectedVideo.videoUrl} target="_blank" rel="noopener noreferrer">
                      <ExternalLink data-icon="inline-start" aria-hidden="true" />
                      前往官方视频页
                    </a>
                  </Button>
                </div>
              </DialogFooter>
            </>
          )}
        </DialogContent>
      </Dialog>
    </>
  )
}

export function ClientDownloadDialog({
  open,
  onOpenChange,
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
}) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="w-[560px] max-w-[calc(100%-2rem)] gap-0 overflow-hidden p-0 sm:max-w-[560px]">
        <DialogHeader className="gap-1 border-b border-border px-5 py-4 pr-11">
          <DialogTitle className="flex items-center gap-2 text-sm font-semibold">
            <Download className="size-4 text-primary" aria-hidden="true" />
            下载客户端 / 山海鲸查看器
          </DialogTitle>
          <DialogDescription className="text-xs">
            选择适合本地预览、桌面端打包及无桌面服务器部署的客户端与查看器方案。
          </DialogDescription>
        </DialogHeader>

        <div className="grid gap-3 px-5 py-4 text-xs">
          <div className="grid gap-2.5 sm:grid-cols-2">
            <div className="flex flex-col justify-between gap-2 rounded-md border border-border bg-background/70 p-3">
              <div className="grid gap-1">
                <div className="flex items-center gap-1.5 font-semibold text-foreground">
                  <Monitor className="size-4 text-primary" aria-hidden="true" />
                  桌面端编辑器 / 查看器
                </div>
                <p className="text-[11px] leading-relaxed text-muted-foreground">
                  支持 Windows / macOS / Linux 桌面环境，可离线打开导出的 `.dtpj` 与 `*-deploy.dtpj` 部署包。
                </p>
              </div>
              <Button type="button" variant="outline" size="xs" asChild>
                <a
                  href="https://www.shanhaibi.com/docs/v1/fokggs146dqbtyoo/"
                  target="_blank"
                  rel="noopener noreferrer"
                >
                  桌面端部署文档
                  <ExternalLink data-icon="inline-end" aria-hidden="true" />
                </a>
              </Button>
            </div>

            <div className="flex flex-col justify-between gap-2 rounded-md border border-border bg-background/70 p-3">
              <div className="grid gap-1">
                <div className="flex items-center gap-1.5 font-semibold text-foreground">
                  <Server className="size-4 text-primary" aria-hidden="true" />
                  无桌面 Linux / Web 部署端
                </div>
                <p className="text-[11px] leading-relaxed text-muted-foreground">
                  本工作台内置 Axum + WebGPU/WebGL2 独立发布运行时（`/publish/`），可直接承载局域网与无桌面环境部署。
                </p>
              </div>
              <Button type="button" variant="outline" size="xs" asChild>
                <a
                  href="https://www.shanhaibi.com/docs/v1/ulubtrghlun8wfdq/"
                  target="_blank"
                  rel="noopener noreferrer"
                >
                  无桌面部署文档
                  <ExternalLink data-icon="inline-end" aria-hidden="true" />
                </a>
              </Button>
            </div>
          </div>

          <div className="rounded-md border border-border bg-card/70 p-3">
            <div className="flex items-center gap-1.5 font-semibold text-foreground">
              <Terminal className="size-3.5 text-primary" aria-hidden="true" />
              本地独立部署等价方案（推荐）
            </div>
            <ul className="mt-2 grid gap-1 text-[11px] text-muted-foreground">
              <li>1. 在项目菜单或发布弹窗点击「导出部署文件」，下载 `*-deploy.dtpj` 离线包。</li>
              <li>2. 直接使用工作台「发布」功能生成 WebGPU/WebGL2 独立发布页（支持自定义后缀与访问控制）。</li>
              <li>3. 官方客户端安装包与系统要求请参见官网下载页与安装教程。</li>
            </ul>
          </div>
        </div>

        <DialogFooter className="m-0 mx-0 mb-0 rounded-none border-t border-border bg-muted/50 px-5 py-3 sm:justify-between">
          <Button type="button" variant="outline" size="sm" asChild>
            <a href="https://www.shanhaibi.com/docs/v1/yd8oyg/" target="_blank" rel="noopener noreferrer">
              <Globe2 data-icon="inline-start" aria-hidden="true" />
              系统与配置要求
            </a>
          </Button>
          <div className="flex items-center gap-2">
            <Button type="button" variant="outline" size="sm" onClick={() => onOpenChange(false)}>
              关闭
            </Button>
            <Button type="button" size="sm" asChild>
              <a href="https://www.shanhaibi.com/" target="_blank" rel="noopener noreferrer">
                <Download data-icon="inline-start" aria-hidden="true" />
                前往官网下载
              </a>
            </Button>
          </div>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
