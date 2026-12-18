export type EditorShortcutId =
  | "new-board"
  | "save"
  | "save-as"
  | "rename"
  | "settings"
  | "edit-data"
  | "refresh-data"
  | "search-components"
  | "undo"
  | "redo"
  | "copy"
  | "paste"
  | "delete"
  | "select-all"
  | "zoom-wheel"
  | "scroll-horizontal"
  | "toggle-widget-visibility"
  | "group"
  | "ungroup"
  | "toggle-guides"
  | "toggle-guides-lock"
  | "toggle-selected-visibility"
  | "toggle-selected-lock"

export type EditorSecondaryShortcutId = "escape" | "fit-zoom" | "toggle-3d-debug-hud"

export type MatchedEditorShortcut = EditorShortcutId | EditorSecondaryShortcutId

export type ShortcutItem = {
  id: EditorShortcutId
  label: string
  combos: string[][]
}

export type ShortcutGroup = {
  title: string
  items: ShortcutItem[]
}

/**
 * 与山海鲸编辑器「快捷键列表」1:1 同步的 23 项快捷键定义（名称、顺序、键位完全一致）。
 */
export const EDITOR_SHORTCUTS: ShortcutItem[] = [
  { id: "new-board", label: "新建子看板", combos: [["Ctrl", "N"]] },
  { id: "save", label: "保存项目(S)", combos: [["Ctrl", "S"]] },
  { id: "save-as", label: "另存为(Shift + S)", combos: [["Ctrl", "Shift", "S"]] },
  { id: "rename", label: "项目重命名(R)", combos: [["Ctrl", "R"]] },
  { id: "settings", label: "项目设置(P)", combos: [["Ctrl", "P"]] },
  { id: "edit-data", label: "编辑数据(D)", combos: [["Ctrl", "D"]] },
  { id: "refresh-data", label: "刷新数据", combos: [["Ctrl", "F5"]] },
  { id: "search-components", label: "搜索并添加组件(F)", combos: [["Ctrl", "F"]] },
  { id: "undo", label: "撤销(Z)", combos: [["Ctrl", "Z"]] },
  { id: "redo", label: "恢复(Y)", combos: [["Ctrl", "Y"], ["Ctrl", "Shift", "Z"]] },
  { id: "copy", label: "复制(C)", combos: [["Ctrl", "C"]] },
  { id: "paste", label: "粘贴(V)", combos: [["Ctrl", "V"]] },
  { id: "delete", label: "删除", combos: [["Delete"], ["Backspace"]] },
  { id: "select-all", label: "全选(A)", combos: [["Ctrl", "A"]] },
  { id: "zoom-wheel", label: "放大缩小", combos: [["Ctrl", "滚轮"]] },
  { id: "scroll-horizontal", label: "左右滚动", combos: [["Shift", "滚轮"]] },
  { id: "toggle-widget-visibility", label: "组件隐藏/组件显示", combos: [["F1"]] },
  { id: "group", label: "创建分组", combos: [["Ctrl", "G"]] },
  { id: "ungroup", label: "取消分组", combos: [["Ctrl", "Shift", "G"]] },
  { id: "toggle-guides", label: "隐藏/显示辅助线", combos: [["Ctrl", ";"]] },
  { id: "toggle-guides-lock", label: "锁定/解锁辅助线", combos: [["Ctrl", "Alt", ";"]] },
  { id: "toggle-selected-visibility", label: "显示/隐藏选中项", combos: [["Ctrl", "Shift", "H"]] },
  { id: "toggle-selected-lock", label: "锁定/解除锁定图层", combos: [["Ctrl", "Shift", "L"]] },
]

export const EDITOR_SHORTCUT_GROUPS: ShortcutGroup[] = [
  {
    title: "快捷键列表",
    items: EDITOR_SHORTCUTS,
  },
]

export type KeyboardShortcutEventLike = {
  key: string
  code?: string
  ctrlKey?: boolean
  metaKey?: boolean
  shiftKey?: boolean
  altKey?: boolean
  isComposing?: boolean
}

/**
 * 将键盘事件映射为编辑器快捷键动作；macOS 下 ⌘ Command 与 Ctrl 等价。
 */
export function matchEditorShortcut(event: KeyboardShortcutEventLike): MatchedEditorShortcut | null {
  if (event.isComposing) return null

  const mod = Boolean(event.metaKey || event.ctrlKey)
  const shift = Boolean(event.shiftKey)
  const alt = Boolean(event.altKey)
  const key = event.key.toLowerCase()
  const code = event.code ?? ""

  if (!mod && !shift && !alt && event.key === "Escape") {
    return "escape"
  }

  const isF1 = event.key === "F1" || code === "F1"
  if (!mod && !shift && !alt && isF1) {
    return "toggle-widget-visibility"
  }

  if (!shift && !alt && (event.key === "Delete" || event.key === "Backspace")) {
    return "delete"
  }

  if (!mod) return null

  const isSemicolon = event.key === ";" || code === "Semicolon"
  const isF5 = event.key === "F5" || code === "F5"

  if (alt && !shift && isSemicolon) {
    return "toggle-guides-lock"
  }

  if (alt) return null

  if (shift) {
    if (key === "s" || code === "KeyS") return "save-as"
    if (key === "z" || code === "KeyZ") return "redo"
    if (key === "g" || code === "KeyG") return "ungroup"
    if (key === "h" || code === "KeyH") return "toggle-selected-visibility"
    if (key === "l" || code === "KeyL") return "toggle-selected-lock"
    return null
  }

  if (isF5) return "refresh-data"
  if (isSemicolon) return "toggle-guides"
  if (event.key === "." || code === "Period") return "toggle-3d-debug-hud"

  switch (key) {
    case "n":
      return "new-board"
    case "s":
      return "save"
    case "r":
      return "rename"
    case "p":
      return "settings"
    case "d":
      return "edit-data"
    case "f":
      return "search-components"
    case "z":
      return "undo"
    case "y":
      return "redo"
    case "c":
      return "copy"
    case "v":
      return "paste"
    case "a":
      return "select-all"
    case "g":
      return "group"
    case "0":
      return "fit-zoom"
    default:
      return null
  }
}
