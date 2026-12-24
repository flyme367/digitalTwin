import assert from "node:assert/strict"
import { describe, it } from "node:test"
import { ByteBuffer } from "flatbuffers"

import {
  getTopologyNodePorts,
  reattachTopologyConnectors,
  resolveTopologyFlowBinding,
  snapConnectorEndpointsToPorts,
  writeTopologyConnectorBinding,
} from "@/lib/topologyRuntime"
import { encodeKitSnapshot } from "@/kits/wire"
import { KitSnapshot } from "@/kits/protocol/kit-snapshot"
import type { EditableLayer } from "@/lib/editorTypes"

function makeLayer(partial: Partial<EditableLayer> & { id: string }): EditableLayer {
  return {
    name: partial.id,
    presetId: partial.presetId ?? "topo-node",
    category: "topology",
    center: partial.center ?? [0, 0, 0],
    size: partial.size ?? [2, 0.1, 1],
    color: [1, 1, 1],
    ...partial,
  }
}

describe("DEF-TOPO-01: Topology port snapping, reattachment & flow data binding", () => {
  it("computes 5 cardinal anchor ports and snaps connector endpoints to nearest ports", () => {
    const nodeA = makeLayer({ id: "node-a", center: [0, 0, 0], size: [2, 0.1, 1] })
    const nodeB = makeLayer({ id: "node-b", center: [6, 0, 0], size: [2, 0.1, 1] })
    const portsA = getTopologyNodePorts(nodeA)
    assert.equal(portsA.length, 5)
    assert.deepEqual(portsA.find((p) => p.side === "right")?.position, [1, 0, 0])

    const connector = makeLayer({
      id: "conn-1",
      presetId: "topo-pipe-line",
      center: [3.0, 0, 0.1],
      size: [3.8, 0.1, 0.15],
      rotation: 0,
    })
    const snapped = snapConnectorEndpointsToPorts(connector, [nodeA, nodeB], 0.8)
    assert.equal(snapped.widgetConfig?.topologyConnector?.startNodeId, "node-a")
    assert.equal(snapped.widgetConfig?.topologyConnector?.startPort, "right")
    assert.equal(snapped.widgetConfig?.topologyConnector?.endNodeId, "node-b")
    assert.equal(snapped.widgetConfig?.topologyConnector?.endPort, "left")
    assert.equal(snapped.center[0], 3)
    assert.equal(snapped.size[0], 4)

    // Move nodeB and verify connector auto-reattaches and rotates
    const movedB = { ...nodeB, center: [6, 0, 3] as [number, number, number] }
    const reattached = reattachTopologyConnectors([nodeA, movedB, snapped], ["node-b"])
    const nextConn = reattached.find((l) => l.id === "conn-1")!
    assert.equal(nextConn.center[0], 3)
    assert.equal(nextConn.center[2], 1.5)
    assert.equal(nextConn.size[0], 5)
    assert.ok(nextConn.rotation && Math.abs(nextConn.rotation - 36.87) < 0.1)
  })

  it("resolves dynamic forward/reverse/stopped flow binding and encodes into KitSnapshot", () => {
    const base = makeLayer({
      id: "conn-flow",
      presetId: "topo-pipe-line",
      kit: {
        templateId: "graphical",
        widgetType: "widget.basic.graphical",
        sourceUid: "g1",
        source: {
          uid: "g1",
          type: "widget.basic.graphical",
          options: { graphicalType: "line" },
        },
      },
    })
    const withFlow = writeTopologyConnectorBinding(base, {
      flowEnabled: true,
      flowDirection: "reverse",
      flowSpeed: 2,
    })
    const resolved = resolveTopologyFlowBinding(withFlow)
    assert.equal(resolved.flowDirection, "reverse")
    assert.equal(resolved.signedSpeed, -2)

    const dynNeg = resolveTopologyFlowBinding(withFlow, -4.5)
    assert.equal(dynNeg.flowDirection, "reverse")
    assert.equal(dynNeg.signedSpeed, -4.5)

    const dynZero = resolveTopologyFlowBinding(withFlow, 0)
    assert.equal(dynZero.flowDirection, "stopped")
    assert.equal(dynZero.signedSpeed, 0)

    const encoded = encodeKitSnapshot(withFlow)
    assert.ok(encoded)
    const snap = KitSnapshot.getRootAsKitSnapshot(new ByteBuffer(encoded.snapshot))
    assert.equal(snap.animationSpeed(), -30)
  })
})
