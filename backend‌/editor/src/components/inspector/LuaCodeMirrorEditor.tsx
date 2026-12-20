import { useEffect, useMemo, useRef, type CSSProperties } from "react"
import { autocompletion, completionKeymap } from "@codemirror/autocomplete"
import { defaultKeymap, history, historyKeymap, indentWithTab } from "@codemirror/commands"
import {
  HighlightStyle,
  StreamLanguage,
  bracketMatching,
  indentOnInput,
  syntaxHighlighting,
} from "@codemirror/language"
import { lua } from "@codemirror/legacy-modes/mode/lua"
import { type Diagnostic, lintGutter, lintKeymap, linter } from "@codemirror/lint"
import { Compartment, EditorState } from "@codemirror/state"
import {
  EditorView,
  drawSelection,
  dropCursor,
  highlightActiveLine,
  highlightActiveLineGutter,
  keymap,
  lineNumbers,
  placeholder as cmPlaceholder,
} from "@codemirror/view"
import { tags } from "@lezer/highlight"
import {
  createLua54CompletionSource,
  parseLua54Diagnostic,
} from "@/lib/luaCodeMirrorSupport"
import { validateLua54SyntaxAsync } from "@/lib/luaScriptHost"

const luaLanguage = StreamLanguage.define(lua)

const luaHighlightStyle = HighlightStyle.define([
  { tag: [tags.keyword, tags.controlKeyword, tags.operatorKeyword], color: "#c084fc", fontWeight: "600" },
  { tag: [tags.definitionKeyword, tags.moduleKeyword], color: "#a78bfa" },
  { tag: [tags.string, tags.special(tags.string)], color: "#86efac" },
  { tag: [tags.number, tags.integer, tags.float, tags.bool, tags.null], color: "#fbbf24" },
  { tag: [tags.comment, tags.lineComment, tags.blockComment], color: "#64748b", fontStyle: "italic" },
  { tag: [tags.function(tags.variableName), tags.function(tags.propertyName)], color: "#38bdf8" },
  { tag: [tags.variableName, tags.propertyName], color: "#e2e8f0" },
  { tag: [tags.operator, tags.punctuation], color: "#94a3b8" },
  { tag: [tags.bracket, tags.paren, tags.brace], color: "#cbd5e1" },
  { tag: tags.standard(tags.variableName), color: "#67e8f9" },
])

const luaLightHighlightStyle = HighlightStyle.define([
  { tag: [tags.keyword, tags.controlKeyword, tags.operatorKeyword], color: "#7c3aed", fontWeight: "600" },
  { tag: [tags.definitionKeyword, tags.moduleKeyword], color: "#6d28d9" },
  { tag: [tags.string, tags.special(tags.string)], color: "#15803d" },
  { tag: [tags.number, tags.integer, tags.float, tags.bool, tags.null], color: "#b45309" },
  { tag: [tags.comment, tags.lineComment, tags.blockComment], color: "#64748b", fontStyle: "italic" },
  { tag: [tags.function(tags.variableName), tags.function(tags.propertyName)], color: "#0284c7" },
  { tag: [tags.variableName, tags.propertyName], color: "#0f172a" },
  { tag: [tags.operator, tags.punctuation], color: "#475569" },
  { tag: [tags.bracket, tags.paren, tags.brace], color: "#334155" },
  { tag: tags.standard(tags.variableName), color: "#0e7490" },
])

function buildLuaEditorTheme(mode: "dark" | "light") {
  const isLight = mode === "light"
  return EditorView.theme(
    {
      "&": {
        backgroundColor: isLight ? "#f8fafc" : "var(--background, #131415)",
        color: isLight ? "#0f172a" : "var(--foreground, #ffffff)",
        fontSize: "var(--lua-cm-font-size, 11px)",
        lineHeight: "var(--lua-cm-line-height, 1.45)",
        fontFamily: "ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace",
        borderRadius: "2px",
        border: isLight ? "1px solid #cbd5e1" : "1px solid var(--input, #545556)",
        overflow: "hidden",
      },
      "&.cm-focused": {
        outline: "none",
        borderColor: "var(--ring, #0089ff)",
      },
      ".cm-scroller": {
        minHeight: "var(--lua-cm-min-height, 112px)",
        maxHeight: "var(--lua-cm-max-height, 300px)",
        overflow: "auto",
        fontFamily: "inherit",
      },
      ".cm-content": {
        padding: "6px 8px",
        caretColor: isLight ? "#0284c7" : "#38bdf8",
      },
      ".cm-gutters": {
        backgroundColor: isLight ? "#f1f5f9" : "rgba(15, 23, 42, 0.55)",
        color: isLight ? "#64748b" : "#64748b",
        borderRight: isLight ? "1px solid #e2e8f0" : "1px solid rgba(148, 163, 184, 0.16)",
        fontSize: "10px",
        userSelect: "none",
      },
      ".cm-activeLineGutter": {
        backgroundColor: isLight ? "rgba(2, 132, 199, 0.10)" : "rgba(56, 189, 248, 0.12)",
        color: isLight ? "#0f172a" : "#94a3b8",
      },
      ".cm-activeLine": {
        backgroundColor: isLight ? "rgba(2, 132, 199, 0.06)" : "rgba(56, 189, 248, 0.06)",
      },
      ".cm-selectionBackground, ::selection": {
        backgroundColor: isLight
          ? "rgba(2, 132, 199, 0.22) !important"
          : "rgba(56, 189, 248, 0.25) !important",
      },
      ".cm-tooltip": {
        backgroundColor: isLight ? "#ffffff" : "#0f172a",
        color: isLight ? "#0f172a" : "#e2e8f0",
        border: isLight ? "1px solid #cbd5e1" : "1px solid rgba(148, 163, 184, 0.28)",
        borderRadius: "3px",
        fontSize: "11px",
      },
      ".cm-tooltip-autocomplete > ul > li[aria-selected]": {
        backgroundColor: isLight ? "rgba(2, 132, 199, 0.16)" : "rgba(14, 165, 233, 0.28)",
        color: isLight ? "#0f172a" : "#f8fafc",
      },
      ".cm-lintRange-error": {
        backgroundImage: "none",
        textDecoration: "underline wavy #ef4444",
      },
    },
    { dark: !isLight },
  )
}

const luaDarkTheme = buildLuaEditorTheme("dark")
const luaLightTheme = buildLuaEditorTheme("light")

export interface LuaCodeMirrorEditorHandle {
  insertText: (text: string) => void
  focus: () => void
}

export interface LuaCodeMirrorEditorProps {
  value: string
  disabled?: boolean
  sceneNodeIds?: readonly string[]
  placeholder?: string
  className?: string
  minHeight?: string
  maxHeight?: string
  fillHeight?: boolean
  themeMode?: "dark" | "light"
  fontSize?: number
  onChange: (nextCode: string) => void
  onBlur?: (latestCode: string) => void
  onEditorReady?: (api: LuaCodeMirrorEditorHandle | null) => void
}

export function LuaCodeMirrorEditor({
  value,
  disabled = false,
  sceneNodeIds,
  placeholder = "-- 标准 Lua 5.4 脚本 (输入 twin. 或 self. 查看补全)",
  className,
  minHeight,
  maxHeight,
  fillHeight = false,
  themeMode = "dark",
  fontSize,
  onChange,
  onBlur,
  onEditorReady,
}: LuaCodeMirrorEditorProps) {
  const hostRef = useRef<HTMLDivElement | null>(null)
  const viewRef = useRef<EditorView | null>(null)
  const onChangeRef = useRef(onChange)
  const onBlurRef = useRef(onBlur)
  const onEditorReadyRef = useRef(onEditorReady)
  const sceneNodeIdsRef = useRef<readonly string[]>(sceneNodeIds ?? [])
  const latestValueRef = useRef(value)
  const readOnlyCompartment = useMemo(() => new Compartment(), [])
  const editableCompartment = useMemo(() => new Compartment(), [])
  const themeCompartment = useMemo(() => new Compartment(), [])
  const highlightCompartment = useMemo(() => new Compartment(), [])

  useEffect(() => {
    onChangeRef.current = onChange
    onBlurRef.current = onBlur
    onEditorReadyRef.current = onEditorReady
    sceneNodeIdsRef.current = sceneNodeIds ?? []
  }, [onBlur, onChange, onEditorReady, sceneNodeIds])

  useEffect(() => {
    const parent = hostRef.current
    if (!parent) return

    const completionSource = createLua54CompletionSource(() => sceneNodeIdsRef.current)
    const luaLinter = linter(
      async (view): Promise<readonly Diagnostic[]> => {
        const docText = view.state.doc.toString()
        if (!docText.trim()) return []
        let err: string | null = null
        try {
          err = await validateLua54SyntaxAsync(docText)
        } catch {
          return []
        }
        if (viewRef.current !== view) return []
        if (!err) return []
        // Discard stale async diagnostics if the document changed while the Worker was validating.
        if (view.state.doc.toString() !== docText) return []
        const diag = parseLua54Diagnostic(docText, err)
        const docLen = view.state.doc.length
        const from = Math.max(0, Math.min(diag.from, docLen))
        const to = Math.max(from, Math.min(diag.to, docLen))
        return [
          {
            from,
            to,
            severity: "error",
            source: "Lua 5.4 (Wasmoon)",
            message: diag.message,
          },
        ]
      },
      { delay: 260 },
    )

    const state = EditorState.create({
      doc: latestValueRef.current,
      extensions: [
        lineNumbers(),
        highlightActiveLineGutter(),
        highlightActiveLine(),
        drawSelection(),
        dropCursor(),
        history(),
        indentOnInput(),
        bracketMatching(),
        EditorView.lineWrapping,
        luaLanguage,
        highlightCompartment.of(
          syntaxHighlighting(themeMode === "light" ? luaLightHighlightStyle : luaHighlightStyle),
        ),
        themeCompartment.of(themeMode === "light" ? luaLightTheme : luaDarkTheme),
        cmPlaceholder(placeholder),
        autocompletion({
          override: [completionSource],
          activateOnTyping: true,
        }),
        lintGutter(),
        luaLinter,
        keymap.of([
          indentWithTab,
          ...completionKeymap,
          ...defaultKeymap,
          ...historyKeymap,
          ...lintKeymap,
        ]),
        readOnlyCompartment.of(EditorState.readOnly.of(disabled)),
        editableCompartment.of(EditorView.editable.of(!disabled)),
        EditorView.updateListener.of((update) => {
          if (update.docChanged) {
            const nextText = update.state.doc.toString()
            if (nextText !== latestValueRef.current) {
              latestValueRef.current = nextText
              onChangeRef.current(nextText)
            }
          }
        }),
        EditorView.domEventHandlers({
          blur: (_event, view) => {
            onBlurRef.current?.(view.state.doc.toString())
            return false
          },
        }),
      ],
    })

    const view = new EditorView({ state, parent })
    viewRef.current = view
    onEditorReadyRef.current?.({
      insertText(text: string) {
        const sel = view.state.selection.main
        view.dispatch({
          changes: { from: sel.from, to: sel.to, insert: text },
          selection: { anchor: sel.from + text.length },
        })
        view.focus()
      },
      focus() {
        view.focus()
      },
    })

    return () => {
      onEditorReadyRef.current?.(null)
      if (viewRef.current === view) {
        viewRef.current = null
      }
      view.destroy()
    }
    // Mount once per script instance; prop updates flow through dedicated effects below.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [editableCompartment, highlightCompartment, placeholder, readOnlyCompartment, themeCompartment])

  // Sync external value changes (e.g. template switch, undo, DB reload, or textarea bridge) into CM6.
  useEffect(() => {
    latestValueRef.current = value
    const view = viewRef.current
    if (!view) return
    const current = view.state.doc.toString()
    if (current !== value) {
      view.dispatch({
        changes: { from: 0, to: current.length, insert: value },
      })
    }
  }, [value])

  // Sync disabled/read-only state dynamically.
  useEffect(() => {
    const view = viewRef.current
    if (!view) return
    view.dispatch({
      effects: [
        readOnlyCompartment.reconfigure(EditorState.readOnly.of(disabled)),
        editableCompartment.reconfigure(EditorView.editable.of(!disabled)),
      ],
    })
  }, [disabled, editableCompartment, readOnlyCompartment])

  // Sync themeMode dynamically without losing undo history or cursor position.
  useEffect(() => {
    const view = viewRef.current
    if (!view) return
    view.dispatch({
      effects: [
        themeCompartment.reconfigure(themeMode === "light" ? luaLightTheme : luaDarkTheme),
        highlightCompartment.reconfigure(
          syntaxHighlighting(themeMode === "light" ? luaLightHighlightStyle : luaHighlightStyle),
        ),
      ],
    })
  }, [highlightCompartment, themeCompartment, themeMode])

  const editorVars: CSSProperties = {
    ...(fillHeight
      ? ({ "--lua-cm-min-height": "0px", "--lua-cm-max-height": "none" } as CSSProperties)
      : {}),
    ...(minHeight ? ({ "--lua-cm-min-height": minHeight } as CSSProperties) : {}),
    ...(maxHeight ? ({ "--lua-cm-max-height": maxHeight } as CSSProperties) : {}),
    ...(fontSize ? ({ "--lua-cm-font-size": `${fontSize}px`, "--lua-cm-line-height": "1.5" } as CSSProperties) : {}),
  }

  return (
    <div
      data-testid="lua-codemirror-editor"
      style={Object.keys(editorVars).length > 0 ? editorVars : undefined}
      className={`relative w-full ${
        fillHeight
          ? "flex min-h-0 flex-1 flex-col [&_.cm-editor]:flex [&_.cm-editor]:h-full [&_.cm-editor]:min-h-0 [&_.cm-editor]:flex-col [&_.cm-scroller]:min-h-0 [&_.cm-scroller]:flex-1"
          : ""
      } ${disabled ? "opacity-60" : ""}${className ? ` ${className}` : ""}`}
    >
      <div
        ref={hostRef}
        className={fillHeight ? "min-h-0 w-full flex-1 overflow-hidden" : "w-full"}
      />
      {/* Synced textarea mirror preserves form & automated E2E selector parity without interfering with CodeMirror 6 focus/UX */}
      <textarea
        value={value}
        disabled={disabled}
        spellCheck={false}
        tabIndex={-1}
        aria-label="Lua 5.4 脚本代码"
        className="pointer-events-none absolute top-0 right-0 h-px w-px resize-none overflow-hidden border-0 p-0 opacity-0"
        onChange={(event) => {
          const next = event.target.value
          latestValueRef.current = next
          const view = viewRef.current
          if (view) {
            const cur = view.state.doc.toString()
            if (cur !== next) {
              view.dispatch({
                changes: { from: 0, to: cur.length, insert: next },
              })
            }
          }
          onChange(next)
        }}
        onBlur={(event) => {
          onBlur?.(event.target.value)
        }}
      />
    </div>
  )
}
