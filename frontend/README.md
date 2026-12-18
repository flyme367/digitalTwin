# 前端界面演示

此目录是独立的 React 和 Vite 应用，用内置数据演示项目工作台、筛选导航与项目预览。正式项目管理和编辑入口见 [工作台编辑器](../backend%E2%80%8C/editor/README.md)。

## 启动与构建

在 `frontend/` 中执行，开发地址以 Vite 的终端输出为准。

```sh
npm ci
npm run dev
```

[package.json](package.json) 中的 `npm run build` 先运行 TypeScript，再生成 `dist/`。用 `npm run preview` 预览构建产物，用 `npm run lint` 检查代码。

## 入口和维护位置

| 入口 | 作用 |
| --- | --- |
| [index.html](index.html) | 提供 React 的 `#root` 容器，并加载 `src/main.tsx`。 |
| [src/main.tsx](src/main.tsx) | 加载全局样式，在 `#root` 挂载 `App`。 |
| [src/App.tsx](src/App.tsx) | 持有当前导航、文件夹、搜索和打开的项目，切换工作台与项目演示视图。 |
| [src/data/workspace.ts](src/data/workspace.ts) | 提供项目卡片、文件夹、导航和组件分类的演示数据。 |
| [Workbench](src/components/Workbench.tsx) · [Sidebar](src/components/Sidebar.tsx) · [Topbar](src/components/Topbar.tsx) | 分别维护项目列表和卡片、侧栏导航、顶部搜索与操作区。 |
| [src/index.css](src/index.css) · [components.json](components.json) | 维护全局样式和 shadcn 组件生成配置。 |
| [vite.config.ts](vite.config.ts) · [tsconfig.json](tsconfig.json) · [.oxlintrc.json](.oxlintrc.json) | 配置 Vite 插件、`@` 路径别名、TypeScript 项目引用和 lint 规则。 |

[返回项目根目录](../README.md)
