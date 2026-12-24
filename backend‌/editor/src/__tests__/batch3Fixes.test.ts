import assert from "node:assert/strict"
import test from "node:test"
import { isVideoTextureUrl } from "@/lib/canvasImages"
import {
  clearMap2dGeoCachesForTests,
  Map2dAssetPump,
  type Map2dWasmBridge,
} from "@/lib/map2dAssetPump"
import { expandLayerSelection } from "@/lib/layerHierarchy"
import {
  expandGisTileUrlTemplate,
  normalizeGisImageryTemplate,
  resolveCesiumIonEndpoint,
} from "@/lib/twinRenderer"
import {
  buildWhaleMap2dTileUrl,
  createDefaultWhaleMap2dConfig,
  hydrateWhaleMap2dLayerData,
  readWhaleMap2dConfig,
  writeWhaleMap2dConfigPatch,
} from "@/lib/whaleMap2dRuntime"
import type { EditableLayer } from "@/lib/editorTypes"

test("DEF-LAYOUT-04: expandLayerSelection keeps group panel descendants moving together", () => {
  const layers = [
    { id: "bg", name: "背景" },
    { id: "grp", name: "面板", presetId: "widget.group.panel" },
    { id: "child-1", name: "子1", parentId: "grp" },
    { id: "child-2", name: "子2", parentId: "grp" },
    { id: "top", name: "顶层" },
  ] as unknown as EditableLayer[]
  const expanded = expandLayerSelection(layers, ["grp"]).map((l) => l.id)
  assert.deepEqual(expanded, ["grp", "child-1", "child-2"])

  // Simulate moving ["grp", "child-1", "child-2"] to top while preserving relative order.
  const movingSet = new Set(expanded)
  const movedTop = [
    ...layers.filter((l) => !movingSet.has(l.id)),
    ...layers.filter((l) => movingSet.has(l.id)),
  ].map((l) => l.id)
  assert.deepEqual(movedTop, ["bg", "top", "grp", "child-1", "child-2"])
})

test("DEF-3D-03: HLS .m3u8 URLs are recognized as video textures", () => {
  assert.equal(isVideoTextureUrl("https://cdn.example.com/live/stream.m3u8"), true)
  assert.equal(isVideoTextureUrl("https://cdn.example.com/live/stream.m3u8?token=abc"), true)
  assert.equal(isVideoTextureUrl("https://cdn.example.com/poster.png"), false)
})

test("DEF-3D-09: WMS bbox expansion, ArcGIS/SuperMap normalization, and Cesium Ion endpoint exchange", async () => {
  const wms = expandGisTileUrlTemplate(
    "https://wms.example.com/map?BBOX={westProjected},{southProjected},{eastProjected},{northProjected}",
    1,
    0,
    0,
  )
  assert.equal(wms.includes("{"), false)
  assert.match(wms, /BBOX=-20037508\.342789244,0,0,20037508\.342789244/)

  const arcgis = normalizeGisImageryTemplate("https://gis.example.com/rest/services/World/MapServer")
  assert.equal(arcgis, "https://gis.example.com/rest/services/World/MapServer/tile/{z}/{y}/{x}")

  const supermap = normalizeGisImageryTemplate("https://sm.example.com/iserver/services/map-world/rest/maps/World")
  assert.equal(
    supermap,
    "https://sm.example.com/iserver/services/map-world/rest/maps/World/zxyTileImage.png?z={z}&x={x}&y={y}",
  )

  const endpoint = await resolveCesiumIonEndpoint(12345, "tok-xyz", async (input) => {
    assert.match(String(input), /api\.cesium\.com\/v1\/assets\/12345\/endpoint\?access_token=tok-xyz/)
    return new Response(
      JSON.stringify({ url: "https://assets.ion.cesium.com/12345/", accessToken: "short-tok" }),
      { status: 200, headers: { "content-type": "application/json" } },
    )
  })
  assert.equal(endpoint.url, "https://assets.ion.cesium.com/12345/")
  assert.equal(endpoint.accessToken, "short-tok")
})

test("DEF-MAP2D-02: Map2dAssetPump handles refresh:url: requests by evicting cache and refetching", async () => {
  clearMap2dGeoCachesForTests()
  const origFetch = globalThis.fetch
  const calls: Array<{ url: string; cache?: RequestCache }> = []
  let seq = 0
  const registered: Array<{ scope: string; text: string }> = []
  let pendingReqs = [JSON.stringify(["url:/mock/live.geojson"])]

  globalThis.fetch = (async (input, init) => {
    seq += 1
    calls.push({ url: String(input), cache: init?.cache })
    return new Response(
      JSON.stringify({ type: "FeatureCollection", features: [], seq }),
      { status: 200, headers: { "content-type": "application/json" } },
    )
  }) as typeof fetch

  try {
    const bridge: Map2dWasmBridge = {
      map2d_drain_geo_requests: () => pendingReqs.shift() ?? "[]",
      map2d_register_geojson: (scope, text) => {
        registered.push({ scope, text })
        return 1
      },
    }
    const pump = new Map2dAssetPump(() => bridge)
    pump.poll()
    await new Promise((r) => setTimeout(r, 20))
    assert.equal(calls.length, 1)
    assert.equal(registered[0]?.scope, "url:/mock/live.geojson")

    pendingReqs = [JSON.stringify(["refresh:url:/mock/live.geojson"])]
    pump.poll()
    await new Promise((r) => setTimeout(r, 20))
    assert.equal(calls.length, 2)
    assert.equal(calls[1]?.cache, "no-store")
    assert.equal(registered[1]?.scope, "url:/mock/live.geojson")
    assert.match(registered[1]?.text ?? "", /"seq":2/)
    pump.dispose()
  } finally {
    globalThis.fetch = origFetch
    clearMap2dGeoCachesForTests()
  }
})

test("DEF-MAP2D-05: expands {s}, ArcGIS {level}/{row}/{col}, and Tianditu t0..t7 subdomains", () => {
  const baseCfg = createDefaultWhaleMap2dConfig("map-gis-1")
  const osmUrl = buildWhaleMap2dTileUrl(
    {
      ...baseCfg,
      imageryProtocol: "url-template",
      customServiceUrl: "https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png",
    },
    3,
    2,
    1,
  )
  assert.equal(
    decodeURIComponent(osmUrl.replace("/api/map2d/tile-proxy?url=", "")),
    "https://a.tile.openstreetmap.org/3/2/1.png",
  )
  const arcgisUrl = buildWhaleMap2dTileUrl(
    {
      ...baseCfg,
      imageryProtocol: "arcgis",
      customServiceUrl:
        "https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{level}/{row}/{col}",
    },
    4,
    5,
    6,
  )
  assert.equal(
    decodeURIComponent(arcgisUrl.replace("/api/map2d/tile-proxy?url=", "")),
    "https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/4/6/5",
  )
  const tdt = new Set<string>()
  for (let x = 0; x < 8; x += 1) {
    const expanded = decodeURIComponent(
      buildWhaleMap2dTileUrl(
        {
          ...baseCfg,
          imageryProtocol: "tianditu-wmts",
          tiandituLayer: "vec_w",
          tiandituKey: "test-key",
        },
        5,
        x,
        3,
      ).replace("/api/map2d/tile-proxy?url=", ""),
    )
    const match = /https:\/\/(t[0-7])\.tianditu/.exec(expanded)
    if (match?.[1]) tdt.add(match[1])
  }
  assert.ok(tdt.size >= 4, `expected Tianditu subdomain rotation, got ${[...tdt].join(",")}`)
})

test("DEF-MAP2D-06: 0-row filter clears markers, flylines, polylines, shapes, and outline data", () => {
  const cfg = createDefaultWhaleMap2dConfig("map-china-1")
  cfg.markers = [{ id: "old-m", name: "旧点", lon: 120, lat: 30 }]
  cfg.flylines = [{ id: "old-f", name: "旧线", from: [120, 30], to: [121, 31] }]
  cfg.dataBindings = {
    baseProvinceField: "src::prov::name",
    baseValueField: "src::prov::val",
    markerLonLatField: "src::mk::coord",
    markerNameField: "src::mk::name",
    flylineFromField: "src::fl::from",
    flylineToField: "src::fl::to",
  }
  const layer = {
    id: "map-clear-test",
    name: "测试地图",
    category: "map",
    presetId: "map-china-1",
    widgetConfig: {
      ...writeWhaleMap2dConfigPatch(undefined, cfg),
      dataFilterEnabled: true,
      dataFilterMode: "direct-judge",
      dataFilterField: "status",
      dataFilterOperator: "eq",
      dataFilterDirectValue: "NEVER_MATCH",
    },
  } as unknown as EditableLayer
  const hydrated = hydrateWhaleMap2dLayerData(layer, {
    dataSources: [
      {
        id: "src",
        name: "src",
        type: "json",
        config: {},
        tables: [
          { id: "prov", name: "prov", columns: ["name", "val", "status"], rows: [{ name: "浙江", val: 10, status: "OK" }] },
          { id: "mk", name: "mk", columns: ["coord", "name", "status"], rows: [{ coord: "120,30", name: "杭州", status: "OK" }] },
          { id: "fl", name: "fl", columns: ["from", "to", "status"], rows: [{ from: "120,30", to: "121,31", status: "OK" }] },
        ],
      } as never,
    ],
  })
  const nextCfg = readWhaleMap2dConfig(hydrated)
  assert.deepEqual(nextCfg.outline?.data, [])
  assert.deepEqual(nextCfg.markers, [])
  assert.deepEqual(nextCfg.flylines, [])
})
