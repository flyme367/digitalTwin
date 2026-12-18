import { describe, it } from "node:test"
import assert from "node:assert/strict"
import { CHART_PRESETS } from "@/lib/editorTypes"
import {
  defaultBoardLayerSize,
  defaultLayerPresetName,
  defaultTwinLayerSize,
  defaultTwinPresetName,
  presetBoardSize,
} from "@/lib/presetDefaults"

describe("presetDefaults", () => {
  it("resolves default 2D size from CHART_PRESETS presetId and preserves Y", () => {
    const chartPreset = CHART_PRESETS[0]
    assert.ok(chartPreset, "Expected at least one chart preset")
    const expected = presetBoardSize(chartPreset)
    const resolved = defaultBoardLayerSize({
      presetId: chartPreset.id,
      size: [8, 2.5, 5],
    })
    assert.deepEqual(resolved, [expected[0], 2.5, expected[2]])
  })

  it("resolves default 2D size from kit.source.size when presetId is absent", () => {
    const resolved = defaultBoardLayerSize({
      size: [9, 1.75, 4],
      kit: {
        source: {
          size: [520, 300],
        },
      },
    })
    assert.deepEqual(resolved, [520 / 120, 1.75, 300 / 120])
  })

  it("returns null when neither presetId nor kit.source is present", () => {
    assert.equal(
      defaultBoardLayerSize({
        presetId: "non-existent-preset-id",
        size: [4, 1, 3],
      }),
      null,
    )
    assert.equal(defaultBoardLayerSize({ size: [4, 1, 3] }), null)
  })

  it("resolves preset default layer name for valid presetId", () => {
    const chartPreset = CHART_PRESETS[0]
    assert.ok(chartPreset)
    assert.equal(defaultLayerPresetName({ presetId: chartPreset.id }), chartPreset.name)
    assert.equal(defaultLayerPresetName({ presetId: "missing" }), null)
    assert.equal(defaultLayerPresetName({}), null)
  })

  it("resolves 3D twin preset name and size for 3d-gis-arcgis", () => {
    assert.equal(defaultTwinPresetName("3d-gis-arcgis"), "ArcGIS 影像")
    assert.deepEqual(defaultTwinLayerSize("3d-gis-arcgis"), [8, 0.1, 8])
    assert.equal(defaultTwinPresetName("non-existent-twin"), null)
    assert.equal(defaultTwinLayerSize("non-existent-twin"), null)
  })
})
