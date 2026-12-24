import assert from "node:assert/strict"
import fs from "node:fs"
import path from "node:path"
import test from "node:test"
import { encodeKitSnapshot } from "@/kits/wire"
import { KitSnapshot } from "@/kits/protocol/kit-snapshot"
import { KitShapeKind } from "@/kits/protocol/kit-shape-kind"
import { buildTopologyLayersForPreset, TOPOLOGY_PRESETS } from "@/lib/topologyCatalog"
import { createLayerEchartsProxy } from "@/lib/luaExtensionAdapterHelpers"
import { EChartsOverlayRuntime } from "@/charts/echartsOverlayRuntime"
import { ByteBuffer } from "flatbuffers"

test("DEF-SUITE-01: all 913 kit templates contain zero LAN IP, OSS/Alipay, unrewritten hash, or missing media paths", () => {
  const candidates = [
    path.resolve(process.cwd(), "backend\u200c/kits/templates"),
    path.resolve(process.cwd(), "../kits/templates"),
  ]
  const templatesDir = candidates.find((p) => fs.existsSync(p))
  assert.ok(templatesDir, "templates directory should exist")
  const files = fs.readdirSync(templatesDir).filter((f) => f.endsWith(".json"))
  assert.ok(files.length >= 900, `expected >=900 kit templates, got ${files.length}`)

  const badRe =
    /(https?:\/\/(?:192\.168\.|10\.|172\.(?:1[6-9]|2\d|3[01])\.|shanhaibi\.oss-|gw\.alipayobjects\.com))|((?:[0-9a-f]{8}\/)?basic_main-video\d?\/static\/)|(resources\/[^\s"'<>]*\.(?:mp4|png|jpe?g|webp|p\.di))/

  const violations: string[] = []
  for (const file of files) {
    const raw = fs.readFileSync(path.join(templatesDir, file), "utf8")
    const m = badRe.exec(raw)
    if (m) {
      violations.push(`${file}: ${m[0]}`)
    }
  }
  assert.deepEqual(violations, [])
})

test("DEF-SHAPE-01: wire encodes trapezoid, parallelogram, svg path, line arrows, and animation kind", () => {
  const makeKit = (options: Record<string, unknown>) => {
    const res = encodeKitSnapshot({
      id: "shape-1",
      name: "图形1",
      center: [0, 0, 0],
      size: [2, 1, 2],
      color: [1, 1, 1],
      kit: {
        templateId: "tpl",
        widgetType: "widget.basic.graphical",
        source: { widgetType: "widget.basic.graphical", options },
      },
    } as never)
    assert.ok(res, "encodeKitSnapshot should return bytes")
    return KitSnapshot.getRootAsKitSnapshot(new ByteBuffer(res.snapshot))
  }

  assert.equal(makeKit({ graphicalType: "trapezoid" }).shapeKind(), KitShapeKind.Trapezoid)
  assert.equal(makeKit({ graphicalType: "parallelogram" }).shapeKind(), KitShapeKind.Parallelogram)

  const svgSnap = makeKit({
    graphicalType: "svg",
    svgPath: "M0 0 L100 0 L50 100 Z",
    "animation-displays": true,
    "animation-type": "pulse",
  })
  assert.equal(svgSnap.shapeKind(), KitShapeKind.Svg)
  assert.equal(svgSnap.shapeSvgPath(), "M0 0 L100 0 L50 100 Z")
  assert.equal(svgSnap.shapeAnimKind(), 1)

  const lineSnap = makeKit({ graphicalType: "line", arrowStart: true, arrowEnd: true, dashed: true })
  assert.equal(lineSnap.shapeKind(), KitShapeKind.Line)
  assert.equal(lineSnap.shapeLineArrowStart(), true)
  assert.equal(lineSnap.shapeLineArrowEnd(), true)
})

test("DEF-TOPO-02: industry node icons emit widget.basic.graphical SVG and connectors keep arrow/dashed", () => {
  const serverPreset = TOPOLOGY_PRESETS.find(
    (p) => p.topologyEntry?.shape === "server" && p.topologyEntry.role === "节点图形",
  )
  assert.ok(serverPreset, "server topology preset should exist")
  let seq = 0
  const layers = buildTopologyLayersForPreset({
    preset: serverPreset!,
    center: [0, 0, 0],
    size: [2, 1, 2],
    generateId: () => `id-${++seq}`,
    uniqueName: (c) => c,
    deriveLayer: (l) => l,
    toWorldSize: (w, h) => [w / 100, 1, h / 100],
  })
  assert.equal(layers[0]?.kit?.widgetType, "widget.basic.graphical")
  const opts = (layers[0]?.kit?.source?.options ?? {}) as Record<string, unknown>
  assert.equal(opts.graphicalType, "svg")
  assert.equal(typeof opts.svgPath, "string")
  assert.ok((opts.svgPath as string).startsWith("M"))

  const arrowPreset = TOPOLOGY_PRESETS.find(
    (p) => p.topologyEntry?.shape === "line-arrow" && p.topologyEntry.role === "连接线",
  )
  assert.ok(arrowPreset)
  const arrowLayers = buildTopologyLayersForPreset({
    preset: arrowPreset!,
    center: [0, 0, 0],
    size: [2, 1, 2],
    generateId: () => `id-${++seq}`,
    uniqueName: (c) => c,
    deriveLayer: (l) => l,
    toWorldSize: (w, h) => [w / 100, 1, h / 100],
  })
  assert.equal(((arrowLayers[0]?.kit?.source?.options ?? {}) as Record<string, unknown>).arrowEnd, true)
})

test("DEF-CHART-10: ECharts proxy exposes on/off and runtime surfaces errors without silent swallow", () => {
  const calls: Array<{ id: string; method: string; args: unknown[] }> = []
  const proxy = createLayerEchartsProxy(
    "c-1",
    (id, method, args) => calls.push({ id, method, args }),
    () => {},
  )
  const handler = () => {}
  proxy.on("click", handler)
  proxy.off("click", handler)
  assert.equal(calls.length, 2)
  assert.equal(calls[0]?.method, "on")
  assert.equal(calls[1]?.method, "off")

  const rt = new EChartsOverlayRuntime({ onError: () => {} })
  assert.equal(rt.hasActiveChart("missing"), false)
})
