import assert from "node:assert/strict"
import { describe, it } from "node:test"
import { computeSmartAlignmentGuides } from "@/lib/canvasGuides"

function boardRectToCenterSize(
  x: number,
  y: number,
  w: number,
  h: number,
  widthPx = 1920,
  heightPx = 1080
): { center: [number, number, number]; size: [number, number, number] } {
  const ppuX = widthPx / 16
  const ppuY = heightPx / 9
  return {
    center: [(x + w * 0.5) / ppuX - 8, 0, (y + h * 0.5) / ppuY - 4.5],
    size: [w / ppuX, 1, h / ppuY],
  }
}

describe("computeSmartAlignmentGuides (ShanHaiBi v4.7.14 parity)", () => {
  it("always emits nearest vertical and horizontal red guides and distance lines on a blank board", () => {
    const dragged = boardRectToCenterSize(200, 150, 300, 200)
    const result = computeSmartAlignmentGuides(dragged.center, dragged.size, [], 6)

    const vGuide = result.guides.find((g) => g.axis === "vertical")
    const hGuide = result.guides.find((g) => g.axis === "horizontal")
    assert.deepEqual(vGuide, { axis: "vertical", pos: 0, start: 0, end: 1080 })
    assert.deepEqual(hGuide, { axis: "horizontal", pos: 0, start: 0, end: 1920 })

    const vDist = result.distanceLines.find((d) => d.axis === "vertical")
    const hDist = result.distanceLines.find((d) => d.axis === "horizontal")
    assert.deepEqual(vDist, { axis: "vertical", perp: 250, start: 0, end: 200 })
    assert.deepEqual(hDist, { axis: "horizontal", perp: 350, start: 0, end: 150 })
    assert.equal(result.label, "X:200,Y:150")
  })

  it("clamps red guide segments to sibling spans and lights up multiple exact-aligned edges", () => {
    const sibling = boardRectToCenterSize(100, 100, 200, 150)
    const dragged = boardRectToCenterSize(100, 400, 200, 100)
    const result = computeSmartAlignmentGuides(dragged.center, dragged.size, [sibling], 6)

    const vGuides = result.guides.filter((g) => g.axis === "vertical")
    assert.equal(vGuides.length, 3)
    for (const g of vGuides) {
      assert.ok(Math.abs(g.start - 100) < 1e-6, `expected start ≈ 100, got ${g.start}`)
      assert.ok(Math.abs(g.end - 500) < 1e-6, `expected end ≈ 500, got ${g.end}`)
    }
    assert.ok(result.distanceLines.every((d) => d.axis !== "vertical"))
  })

  it("snaps to custom ruler guides within threshold", () => {
    const dragged = boardRectToCenterSize(646, 424, 120, 80)
    const result = computeSmartAlignmentGuides(dragged.center, dragged.size, [], 6, {
      extraGuides: { vertical: [650], horizontal: [420] },
    })
    assert.equal(result.snappedX, true)
    assert.equal(result.snappedY, true)
    assert.equal(result.rectPx.x, 650)
    assert.equal(result.rectPx.y, 420)
    assert.equal(result.label, "X:650,Y:420")
  })

  it("snaps to equal spacing between sibling components on the same band", () => {
    const sib1 = boardRectToCenterSize(100, 100, 100, 100)
    const sib2 = boardRectToCenterSize(260, 100, 100, 100)
    const dragged = boardRectToCenterSize(424, 100, 100, 100)
    const result = computeSmartAlignmentGuides(dragged.center, dragged.size, [sib1, sib2], 6)
    assert.equal(result.snappedX, true)
    assert.equal(result.rectPx.x, 420)
  })

  it("filters resize guides to active edges only and formats W/H badge", () => {
    const dragged = boardRectToCenterSize(200, 200, 350, 150)
    const result = computeSmartAlignmentGuides(dragged.center, dragged.size, [], 6, {
      mode: "resize",
      activeEdges: ["right"],
    })
    assert.ok(result.guides.some((g) => g.axis === "vertical"))
    assert.ok(result.guides.every((g) => g.axis !== "horizontal"))
    assert.ok(result.distanceLines.some((d) => d.axis === "vertical"))
    assert.ok(result.distanceLines.every((d) => d.axis !== "horizontal"))
    assert.equal(result.label, "W:350,H:150")
  })
})
