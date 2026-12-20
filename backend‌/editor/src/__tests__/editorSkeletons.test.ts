import assert from "node:assert/strict"
import fs from "node:fs"
import path from "node:path"
import { describe, it } from "node:test"
import React from "react"
import { renderToStaticMarkup } from "react-dom/server"
import {
  AssetFolderListSkeleton,
  AssetLibraryGridSkeleton,
  BoardTabsSkeleton,
  ComponentRailSkeleton,
  DataTableListSkeleton,
  DataTableSkeleton,
  EditorShellSkeleton,
  EditorToolbarSkeleton,
  InspectorPanelSkeleton,
  LayerPanelSkeleton,
  ResponsePreviewSkeleton,
  WorkspaceGridSkeleton,
} from "@/components/EditorSkeletons"

const EDITOR_ROOT = path.resolve(import.meta.dirname, "../..")

function countMatches(haystack: string, needle: string): number {
  return haystack.split(needle).length - 1
}

describe("Editor Skeleton Components (shadcn/ui)", () => {
  it("renders the full ShanhaiBI-style EditorShellSkeleton with 5 chrome panels, rulers, board frame, and CanvasLoadingOverlay", () => {
    const html = renderToStaticMarkup(
      React.createElement(EditorShellSkeleton, { stage: "building" }),
    )

    assert.ok(html.includes('data-slot="editor-shell-skeleton"'))
    assert.ok(html.includes('aria-busy="true"'))
    assert.ok(html.includes('aria-label="正在加载编辑器"'))
    assert.ok(html.includes('data-slot="editor-toolbar-skeleton"'))
    assert.ok(html.includes('data-slot="layer-panel-skeleton"'))
    assert.ok(html.includes('data-slot="component-rail-skeleton"'))
    assert.ok(html.includes('data-slot="inspector-panel-skeleton"'))
    assert.ok(html.includes('data-slot="board-tabs-skeleton"'))
    assert.ok(html.includes('data-slot="viewport-ruler-x-skeleton"'))
    assert.ok(html.includes('data-slot="viewport-ruler-y-skeleton"'))
    assert.ok(html.includes('data-slot="viewport-board-skeleton"'))
    assert.ok(html.includes("dt-skeleton-canvas-surface"))
    assert.equal(html.includes("dt-skeleton-board-card"), false, "Canvas should not render cluttered dashboard cards")
    assert.equal(html.includes("dt-skeleton-board-hero"), false, "Canvas should use a single rounded matte surface")
    assert.ok(html.includes('data-testid="canvas-loading-overlay"'))
    assert.equal(html.includes('data-theme="light"'), false, "EditorShellSkeleton is fixed dark")
    assert.ok(countMatches(html, 'data-slot="skeleton"') >= 40)
  })

  it("renders standalone editor panel skeletons and WorkspaceGridSkeleton using shadcn primitives", () => {
    for (const Component of [
      EditorToolbarSkeleton,
      LayerPanelSkeleton,
      ComponentRailSkeleton,
      InspectorPanelSkeleton,
      BoardTabsSkeleton,
    ]) {
      const html = renderToStaticMarkup(React.createElement(Component))
      assert.ok(html.includes('data-slot="skeleton"'))
      assert.ok(html.includes('aria-hidden="true"'))
    }

    const wsHtml = renderToStaticMarkup(React.createElement(WorkspaceGridSkeleton, { count: 6 }))
    assert.ok(wsHtml.includes('data-slot="workspace-grid-skeleton"'))
    assert.ok(wsHtml.includes("正在加载项目"))
    assert.equal(countMatches(wsHtml, 'data-slot="card"'), 6)
  })

  it("renders AssetLibraryGridSkeleton and AssetFolderListSkeleton for 2D and 3D asset views", () => {
    const html2d = renderToStaticMarkup(
      React.createElement(AssetLibraryGridSkeleton, { variant: "2d", count: 6 }),
    )
    assert.ok(html2d.includes('data-slot="asset-library-skeleton"'))
    assert.ok(html2d.includes("正在加载资产库…"))
    assert.ok(html2d.includes("gap-x-[13px]"))
    assert.equal(countMatches(html2d, 'data-slot="skeleton"'), 12)

    const html3d = renderToStaticMarkup(
      React.createElement(AssetLibraryGridSkeleton, { variant: "3d", count: 3 }),
    )
    assert.ok(html3d.includes("gap-[14px]"))
    assert.equal(countMatches(html3d, 'data-slot="skeleton"'), 6)

    const folderHtml = renderToStaticMarkup(
      React.createElement(AssetFolderListSkeleton, { count: 4 }),
    )
    assert.ok(folderHtml.includes('data-slot="asset-folder-list-skeleton"'))
    assert.equal(countMatches(folderHtml, 'data-slot="skeleton"'), 8)
  })

  it("renders data source preview and table list skeletons", () => {
    const responseHtml = renderToStaticMarkup(
      React.createElement(ResponsePreviewSkeleton, { lines: 4 }),
    )
    assert.ok(responseHtml.includes('data-slot="response-preview-skeleton"'))
    assert.ok(responseHtml.includes("正在请求接口数据…"))
    assert.equal(countMatches(responseHtml, 'data-slot="skeleton"'), 4)

    const listHtml = renderToStaticMarkup(
      React.createElement(DataTableListSkeleton, { count: 4 }),
    )
    assert.ok(listHtml.includes('data-slot="data-table-list-skeleton"'))
    assert.ok(listHtml.includes("正在获取数据表列表…"))
    assert.equal(countMatches(listHtml, 'data-slot="skeleton"'), 12)

    const tableHtml = renderToStaticMarkup(
      React.createElement(DataTableSkeleton, { columns: 3, rows: 2 }),
    )
    assert.ok(tableHtml.includes('data-slot="data-table-skeleton"'))
    assert.ok(tableHtml.includes('data-slot="separator"'))
    assert.equal(countMatches(tableHtml, 'data-slot="skeleton"'), 9)
  })

  it("provides instant first-paint HTML layout skeletons and bridges initial engine boot in SceneEditor", () => {
    const indexHtml = fs.readFileSync(path.join(EDITOR_ROOT, "index.html"), "utf8")
    assert.ok(indexHtml.includes("dt-boot-editor"))
    assert.ok(indexHtml.includes("dt-boot-workspace"))
    assert.ok(indexHtml.includes("dt-boot-ruler-x"))
    assert.ok(indexHtml.includes("dt-boot-ruler-y"))
    assert.ok(indexHtml.includes("dt-boot-board"))
    assert.ok(indexHtml.includes("dt-sk-canvas"))
    assert.equal(indexHtml.includes("dt-boot-board-grid"), false, "Boot HTML canvas should not render grid wireframe")
    assert.equal(indexHtml.includes("dt-boot-kpi"), false, "Boot HTML canvas should not render KPI wireframe")
    assert.ok(indexHtml.includes("bootRoute"))

    const sceneEditorSrc = fs.readFileSync(
      path.join(EDITOR_ROOT, "src/components/SceneEditor.tsx"),
      "utf8",
    )
    assert.ok(sceneEditorSrc.includes("EditorShellSkeleton"))
    assert.ok(sceneEditorSrc.includes("suppressLoadingOverlay={!initialViewportSettled}"))
    assert.ok(sceneEditorSrc.includes("onBootStatusChange={handleViewportBootStatusChange}"))

    const viewportSrc = fs.readFileSync(
      path.join(EDITOR_ROOT, "src/components/EditorViewport.tsx"),
      "utf8",
    )
    assert.ok(viewportSrc.includes("onBootStatusChange"))
    assert.ok(viewportSrc.includes("!suppressLoadingOverlay && !hostStatus.ready && !hostStatus.error"))

    const workspaceSrc = fs.readFileSync(
      path.join(EDITOR_ROOT, "src/components/Workspace.tsx"),
      "utf8",
    )
    assert.ok(workspaceSrc.includes("WorkspaceGridSkeleton"))
  })

  it("follows shadcn skill styling & composition rules and integrates into editor views", () => {
    const skeletonsSrc = fs.readFileSync(
      path.join(EDITOR_ROOT, "src/components/EditorSkeletons.tsx"),
      "utf8",
    )
    assert.ok(skeletonsSrc.includes('@/components/ui/skeleton"'))
    assert.equal(/\bspace-[xy]-/.test(skeletonsSrc), false, "Must use gap-* instead of space-x/y-*")
    assert.equal(/\bdark:/.test(skeletonsSrc), false, "Must use semantic tokens instead of dark:")
    assert.equal(
      /\b(?:bg|text|border)-(?:slate|gray|zinc|neutral|stone|red|blue|emerald|green|amber|sky)-\d+/.test(
        skeletonsSrc,
      ),
      false,
      "Must use semantic tokens rather than raw palette colors",
    )

    const appSrc = fs.readFileSync(path.join(EDITOR_ROOT, "src/App.tsx"), "utf8")
    assert.ok(appSrc.includes("EditorShellSkeleton"))

    const railSrc = fs.readFileSync(path.join(EDITOR_ROOT, "src/components/ComponentRail.tsx"), "utf8")
    assert.ok(railSrc.includes("AssetLibraryGridSkeleton"))
    assert.ok(railSrc.includes("AssetFolderListSkeleton"))

    const apiSrc = fs.readFileSync(
      path.join(EDITOR_ROOT, "src/components/modals/dataSource/ApiConnectorForm.tsx"),
      "utf8",
    )
    assert.ok(apiSrc.includes("ResponsePreviewSkeleton"))
    assert.ok(apiSrc.includes("DataTableSkeleton"))

    const dbSrc = fs.readFileSync(
      path.join(EDITOR_ROOT, "src/components/modals/dataSource/DatabaseConnectorForm.tsx"),
      "utf8",
    )
    assert.ok(dbSrc.includes("DataTableListSkeleton"))
    assert.ok(dbSrc.includes("DataTableSkeleton"))

    const streamSrc = fs.readFileSync(
      path.join(EDITOR_ROOT, "src/components/modals/dataSource/StreamConnectorForm.tsx"),
      "utf8",
    )
    assert.ok(streamSrc.includes("DataTableSkeleton"))
  })
})
