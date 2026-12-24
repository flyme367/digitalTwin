import assert from "node:assert/strict"
import { describe, it } from "node:test"

import {
  DEFAULT_JS_EXTENSION_TEMPLATE,
  JsExtensionHost,
  detectScriptLanguage,
  extractJsExtensionCustomPropertyDefs,
  validateJsExtensionSyntax,
} from "@/lib/jsExtensionRuntime"
import { extractExtensionCustomPropertyDefs } from "@/lib/shanhaibiScriptRuntime"
import { collectLua54ExtensionScriptsFromScene } from "@/lib/luaScriptHost"

describe("DEF-SCRIPT-01: ES6 JavaScript Extension runtime", () => {
  it("detects language accurately for Lua 5.4 and ES6 JS Extension scripts", () => {
    assert.equal(detectScriptLanguage("-- @lang: lua54\nreturn {}"), "lua")
    assert.equal(detectScriptLanguage(DEFAULT_JS_EXTENSION_TEMPLATE), "js")
    assert.equal(
      detectScriptLanguage("export default class Foo extends Extension { onMount() {} }"),
      "js",
    )
    assert.equal(detectScriptLanguage("local x = 1\nreturn x"), "lua")
  })

  it("validates JS Extension syntax without executing code and extracts custom property defs", () => {
    assert.equal(validateJsExtensionSyntax(DEFAULT_JS_EXTENSION_TEMPLATE), null)
    const err = validateJsExtensionSyntax("export default class Broken extends Extension { onMount( {} }")
    assert.ok(err && err.includes("JS 语法错误"))

    const defs = extractJsExtensionCustomPropertyDefs(DEFAULT_JS_EXTENSION_TEMPLATE)
    assert.equal(defs.length, 2)
    assert.equal(defs[0]?.name, "label")
    assert.equal(defs[0]?.kind, "decimal")
    assert.equal(defs[0]?.defaultValue, 80)
    assert.equal(defs[1]?.name, "accent")
    assert.equal(defs[1]?.kind, "color")

    const unified = extractExtensionCustomPropertyDefs(DEFAULT_JS_EXTENSION_TEMPLATE)
    assert.equal(unified.length, 2)
  })

  it("runs lifecycle, selection transfer, params, twin commands, sandboxing, and timer cleanup", async () => {
    const logs: string[] = []
    const cmds: Array<Record<string, unknown>> = []
    const selections: Array<{ targetId: string; conds: Array<{ name: string; value: unknown }> }> = []
    const params: Record<string, string> = {}
    let ticks = 0

    const host = new JsExtensionHost({
      adapter: {
        getElement: (id) => ({ id, name: "演示图表" }) as never,
        project: { name: "DemoProject" },
        applyLinkageSelection: (targetId, conds) => {
          selections.push({ targetId, conds })
        },
        setProjectParam: (k, v) => {
          params[k] = v
        },
        getProjectParam: (k) => params[k],
      },
      onLog: (entry) => logs.push(entry.message),
      onTwinCommand: (cmd) => cmds.push(cmd),
    })

    const code = `// @lang: js
export default class MyExt extends Extension {
  onMount() {
    if (typeof window !== "undefined" || typeof document !== "undefined") {
      throw new Error("sandbox breached")
    }
    this.setParam("mode", "night")
    this.twin.setVisible("tower-1", false)
    this.applySelection("chart-1", [{ name: "city", value: "杭州" }])
    setInterval(() => { console.log("tick") }, 50)
    console.log("mounted:" + this.element.name + ":" + this.getParam("mode"))
  }
  onDataChange(rows) {
    console.log("rows:" + rows.length)
  }
  onDestroy() {
    console.log("destroyed")
  }
}
`
    assert.equal(host.loadScript("s1", code, "chart-1"), true)
    host.notifyDataChanged("chart-1", [{ a: 1 }, { a: 2 }])
    await new Promise((r) => setTimeout(r, 90))
    ticks = logs.filter((l) => l === "tick").length
    assert.ok(ticks >= 1)
    assert.equal(params.mode, "night")
    assert.equal(cmds[0]?.op, "set_visible")
    assert.equal(cmds[0]?.nodeId, "tower-1")
    assert.equal(selections.length, 1)
    assert.equal(selections[0]?.conds[0]?.value, "杭州")
    assert.ok(logs.includes("mounted:演示图表:night"))
    assert.ok(logs.includes("rows:2"))

    host.dispose()
    const countAfterDispose = logs.length
    await new Promise((r) => setTimeout(r, 90))
    assert.equal(logs.length, countAfterDispose, "timers must stop after dispose")
    assert.ok(logs.includes("destroyed"))
  })

  it("collectLua54ExtensionScriptsFromScene includes ES6 JS Extension scripts under extensionsOnly", () => {
    const collected = collectLua54ExtensionScriptsFromScene(
      {
        extensions: [
          {
            id: "js-1",
            name: "JS 扩展",
            enabled: true,
            code: DEFAULT_JS_EXTENSION_TEMPLATE,
          },
        ],
        cuboids: [],
      },
      { extensionsOnly: true },
    )
    assert.equal(collected.sources.length, 1)
    assert.equal(collected.sources[0]?.id, "js-1")
    assert.equal(collected.scriptMeta["js-1"]?.isExtension, true)
  })
})
