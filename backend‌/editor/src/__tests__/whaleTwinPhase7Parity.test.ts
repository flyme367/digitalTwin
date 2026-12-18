import assert from "node:assert/strict"
import { describe, it } from "node:test"
import React from "react"
import { renderToStaticMarkup } from "react-dom/server"
import {
  collectChangedTwinNodeIds,
  mergePatchedTwinNodesWithFreshData,
  splitStandaloneTwinScenePatch,
} from "@/components/ProjectPreview"
import {
  DeploymentSettingsFields,
  defaultDeploymentSettings,
  normalizeDeploymentSettings,
} from "@/components/modals/DeploymentSettingsFields"
import type { EditableLayer } from "@/lib/editorTypes"
import {
  buildCoturnServerConfText,
  buildOfficialCoturnTurnUri,
  buildShanhaibiIframeHostDemoHtml,
} from "@/lib/shanhaibiIframeBridge"
import {
  buildAppRemotePairingUrl,
  buildRemotePairingMatrixSvg,
  createShanhaibiRemoteChannel,
  resolvePresenterLaserKeyDelta,
} from "@/lib/shanhaibiRemoteControlBridge"
import {
  PRACTICE_2D_ELEV_MENU_ID,
  PRACTICE_2D_ELEV_STATUS_ID,
  PRACTICE_BUILDING_ROOT_ID,
  PRACTICE_PASSENGER_CAB_ID,
  PRACTICE_PASSENGER_LINE_ID,
  apply2dElevatorCommandToBoard,
  build2dElevatorCompanionLayers,
  injectBuildingFloorAndElevatorTemplate,
  isPractice2dElevatorControlLayer,
} from "@/lib/twinPracticeTemplates"

describe("WhaleTwin Phase 7 Parity: 2D+3D Elevator Linkage, APP Remote Bridge & CoTURN/iframe Export", () => {
  it("synchronizes 2D status/menu cards with 3D building floor separation, elevator cab, and 2-vertex cable", () => {
    const initialTwin = injectBuildingFloorAndElevatorTemplate(
      { cuboids: [], nodes: [], materials: [] },
      { activeFloor: 2, passengerStatus: "stopped", expanded: false },
    )
    const twinLayer: EditableLayer = {
      id: "layer-whaletwin-main",
      name: "3D鲸孪生场景",
      center: [0, 0, 0],
      size: [16, 0.1, 9],
      color: [1, 1, 1],
      twinScene: initialTwin,
    }
    const companions = build2dElevatorCompanionLayers({
      activeFloor: 2,
      passengerStatus: "stopped",
      expanded: false,
    })
    assert.equal(companions.length, 2)
    assert.equal(companions[0]?.id, PRACTICE_2D_ELEV_STATUS_ID)
    assert.equal(companions[1]?.id, PRACTICE_2D_ELEV_MENU_ID)
    assert.equal(isPractice2dElevatorControlLayer(companions[1]), true)

    const boardLayers: EditableLayer[] = [twinLayer, ...companions]

    // 1. Dispatch "04F" via item:3 -> passenger cab ascends from 2F to 4F ("up")
    const stepUp = apply2dElevatorCommandToBoard({
      boardLayers,
      rawCommand: "item:3",
    })
    assert.equal(stepUp.matched, true)
    assert.equal(stepUp.targetFloor, 4)
    assert.equal(stepUp.nextStatus, "up")
    assert.equal(stepUp.nextExpanded, false)

    const statusAfterUp = stepUp.updatedLayers.find((l) => l.id === PRACTICE_2D_ELEV_STATUS_ID)
    assert.equal(statusAfterUp?.widgetConfig?.value, "04F")
    assert.ok(String(statusAfterUp?.widgetConfig?.unit ?? "").includes("上行"))

    const twinAfterUp = stepUp.updatedLayers.find((l) => l.id === "layer-whaletwin-main")?.twinScene
    const cab4f = twinAfterUp?.nodes?.find((n) => n.id === PRACTICE_PASSENGER_CAB_ID)
    const line4f = twinAfterUp?.nodes?.find((n) => n.id === PRACTICE_PASSENGER_LINE_ID)
    assert.equal(cab4f?.props?.currentFloor, 4)
    assert.equal(cab4f?.props?.currentFloorLabel, "04F")
    const cablePts = line4f?.props?.points
    assert.ok(Array.isArray(cablePts))
    assert.equal(cablePts.length, 2)

    // 2. Dispatch "分层展开" -> building floors separate while preserving 04F elevator stop
    const stepExpand = apply2dElevatorCommandToBoard({
      boardLayers: stepUp.updatedLayers,
      rawCommand: "分层展开",
    })
    assert.equal(stepExpand.matched, true)
    assert.equal(stepExpand.nextExpanded, true)
    assert.equal(stepExpand.targetFloor, 4)
    const rootExpanded = stepExpand.updatedLayers
      .find((l) => l.id === "layer-whaletwin-main")
      ?.twinScene?.nodes?.find((n) => n.id === PRACTICE_BUILDING_ROOT_ID)
    assert.equal(rootExpanded?.props?.expanded, true)

    // 3. Dispatch "01F" -> passenger cab descends from 4F to 1F ("down")
    const stepDown = apply2dElevatorCommandToBoard({
      boardLayers: stepExpand.updatedLayers,
      rawCommand: "01F",
    })
    assert.equal(stepDown.matched, true)
    assert.equal(stepDown.targetFloor, 1)
    assert.equal(stepDown.nextStatus, "down")
    assert.equal(stepDown.nextExpanded, true)

    // 4. Dispatch "分层展开" again -> toggles back to collapsed (expanded=false) while keeping 01F
    const stepCollapse = apply2dElevatorCommandToBoard({
      boardLayers: stepDown.updatedLayers,
      rawCommand: "分层展开",
    })
    assert.equal(stepCollapse.matched, true)
    assert.equal(stepCollapse.nextExpanded, false)
    assert.equal(stepCollapse.targetFloor, 1)
    const statusCollapsed = stepCollapse.updatedLayers.find((l) => l.id === PRACTICE_2D_ELEV_STATUS_ID)
    assert.equal(statusCollapsed?.widgetConfig?.trend, "楼层分层: 已收拢")

    // 5. Standalone 3D board (no embedded WhaleTwin layer) updates updatedStandaloneTwin across consecutive commands
    const standaloneStep1 = apply2dElevatorCommandToBoard({
      boardLayers: companions,
      standaloneTwinScene: initialTwin,
      rawCommand: "04F",
    })
    assert.equal(standaloneStep1.matched, true)
    assert.ok(standaloneStep1.updatedStandaloneTwin)
    assert.notEqual(standaloneStep1.updatedStandaloneTwin, initialTwin)
    assert.equal(
      standaloneStep1.updatedStandaloneTwin?.nodes?.find((n) => n.id === PRACTICE_PASSENGER_CAB_ID)
        ?.props?.currentFloor,
      4,
    )
    const standaloneStep2 = apply2dElevatorCommandToBoard({
      boardLayers: standaloneStep1.updatedLayers,
      standaloneTwinScene: standaloneStep1.updatedStandaloneTwin,
      rawCommand: "分层展开",
    })
    assert.equal(standaloneStep2.matched, true)
    assert.equal(standaloneStep2.targetFloor, 4)
    assert.equal(standaloneStep2.nextExpanded, true)
    assert.equal(
      standaloneStep2.updatedStandaloneTwin?.nodes?.find((n) => n.id === PRACTICE_BUILDING_ROOT_ID)
        ?.props?.expanded,
      true,
    )
  })

  it("supports presenter laser clicker keys, deterministic QR pairing SVG, and BroadcastChannel remote sync", () => {
    assert.equal(resolvePresenterLaserKeyDelta({ key: "PageDown" }), 1)
    assert.equal(resolvePresenterLaserKeyDelta({ key: "PageUp" }), -1)
    assert.equal(resolvePresenterLaserKeyDelta({ key: "PageDown", targetTagName: "INPUT" }), null)
    assert.equal(resolvePresenterLaserKeyDelta({ key: "PageUp", ctrlKey: true }), null)

    const pairingUrl = buildAppRemotePairingUrl("http://127.0.0.1:8080/publish/?project=park", "room-77")
    assert.ok(pairingUrl.includes("appRemote=1"))
    assert.ok(pairingUrl.includes("room=room-77"))

    const qrSvg = buildRemotePairingMatrixSvg(pairingUrl, 148)
    assert.ok(qrSvg.startsWith("<svg "))
    assert.ok(qrSvg.includes('viewBox="0 0 148 148"'))
    assert.ok(qrSvg.includes("<rect "))

    const screenPeer = createShanhaibiRemoteChannel("unit-room-phase7")
    const mobilePeer = createShanhaibiRemoteChannel("unit-room-phase7")
    const receivedCommands: string[] = []
    let latestProjectName = ""

    const unsubCmd = screenPeer.onCommand((cmd) => {
      receivedCommands.push(cmd.type)
    })
    const unsubState = mobilePeer.onState((state) => {
      latestProjectName = state.projectName
    })

    mobilePeer.sendCommand({ type: "virtualCursor", enabled: true, u: 0.42, v: 0.68, click: true })
    mobilePeer.sendCommand({ type: "elevatorCommand", command: "03F" })
    screenPeer.broadcastState({
      projectName: "智慧园区总控大屏",
      activeBoardId: "b-1",
      boards: [{ id: "b-1", name: "首页总览" }],
      carouselPlaying: false,
      zoomScale: 1.15,
      cameras: [{ id: "cam-main", name: "主相机", presets: [] }],
      hasElevatorPractice: true,
      daytimeHour: 14.5,
    })

    assert.deepEqual(receivedCommands, ["virtualCursor", "elevatorCommand"])
    assert.equal(latestProjectName, "智慧园区总控大屏")

    unsubCmd()
    unsubState()
    screenPeer.dispose()
    mobilePeer.dispose()
  })

  it("generates official CoTURN UDP 3478 URIs, turnserver.conf, and standalone iframe+postMessage host demo HTML", () => {
    const uri = buildOfficialCoturnTurnUri({
      userPass: "ycykj:ycykj",
      host: "192.168.31.132",
      port: 3478,
    })
    assert.equal(uri, "ycykj:ycykj@turn:192.168.31.132:3478")

    const conf = buildCoturnServerConfText({
      userPass: "ycykj:ycykj",
      localIp: "192.168.31.132",
      publicIp: "203.0.113.88",
      port: 3478,
    })
    assert.ok(conf.includes("listening-port=3478"))
    assert.ok(conf.includes("listening-ip=192.168.31.132"))
    assert.ok(conf.includes("external-ip=203.0.113.88/192.168.31.132"))
    assert.ok(conf.includes("server-name=203.0.113.88"))
    assert.ok(conf.includes("realm=203.0.113.88"))
    assert.ok(conf.includes("lt-cred-mech"))
    assert.ok(conf.includes("user=ycykj:ycykj"))

    const demoHtml = buildShanhaibiIframeHostDemoHtml({
      projectTitle: "智慧园区孪生<大屏>",
      embedUrl: "http://127.0.0.1:8080/publish/?project=smart-park",
    })
    assert.ok(demoHtml.includes("<!doctype html>"))
    assert.ok(demoHtml.includes("智慧园区孪生&lt;大屏&gt;"))
    assert.ok(demoHtml.includes('<iframe id="shb-frame"'))
    assert.ok(demoHtml.includes('"action": "setOption"'))
    assert.ok(demoHtml.includes('window.addEventListener("message"'))

    // Verify DeploymentSettingsFields renders Phase 7 cards without polluting default deployment keys
    const baseInit = defaultDeploymentSettings({})
    assert.equal("appControlEnabled" in baseInit, false)
    const explicitOff = normalizeDeploymentSettings({ ...baseInit, appControlEnabled: false })
    assert.equal(explicitOff.appControlEnabled, false)

    const advMarkup = renderToStaticMarkup(
      React.createElement(DeploymentSettingsFields, {
        value: baseInit,
        onChange: () => {},
        defaultTab: "advanced",
      }),
    )
    assert.ok(advMarkup.includes("开启 APP 控制"))
    assert.ok(advMarkup.includes("外部系统 iframe + postMessage 集成联调"))

    const cloudMarkup = renderToStaticMarkup(
      React.createElement(DeploymentSettingsFields, {
        value: baseInit,
        onChange: () => {},
        defaultTab: "cloud",
      }),
    )
    assert.ok(cloudMarkup.includes("云渲染端口与 CoTURN 中继配置"))
    assert.ok(cloudMarkup.includes("导出 turnserver.conf"))
  })

  it("preserves script-mutated nodes alongside FX-dirty nodes across fresh data refreshes", () => {
    const initialNodes = [
      { id: "node-script", name: "脚本修改节点", kind: "primitive" as const, position: [0, 0, 0] as [number, number, number], props: { shape: "box" } },
      { id: "node-elev", name: "电梯节点", kind: "primitive" as const, position: [1, 0, 0] as [number, number, number], props: { shape: "box" } },
      { id: "node-untouched", name: "未改节点", kind: "primitive" as const, position: [2, 0, 0] as [number, number, number], props: { shape: "box" } },
    ]
    const scriptMutatedNodes = [
      { ...initialNodes[0]!, position: [9, 3, -2] as [number, number, number] },
      initialNodes[1]!,
      initialNodes[2]!,
    ]
    const scriptDirtyIds = collectChangedTwinNodeIds(initialNodes, scriptMutatedNodes)
    assert.deepEqual(scriptDirtyIds, ["node-script"])

    const elevPatchedNodes = [
      scriptMutatedNodes[0]!,
      { ...scriptMutatedNodes[1]!, position: [1, 8, 0] as [number, number, number] },
      scriptMutatedNodes[2]!,
    ]
    const elevDirtyIds = collectChangedTwinNodeIds(scriptMutatedNodes, elevPatchedNodes)
    assert.deepEqual(elevDirtyIds, ["node-elev"])

    const freshDataNodes = [
      {
        ...initialNodes[0]!,
        position: [0, 0, 0] as [number, number, number],
        props: { shape: "box", "color-mesh-name": "body", "color-mesh-value": "#22c55e" },
      },
      { ...initialNodes[1]!, position: [1, 0, 0] as [number, number, number] },
      {
        ...initialNodes[2]!,
        position: [2, 0, 0] as [number, number, number],
        props: { shape: "box", "visible-mesh-name": "door", "visible-mesh-value": false },
      },
    ]

    // Without scriptDirtyIds tracked, node-script would revert to freshDataNodes[0] ([0,0,0])
    const mergedWithoutScriptTracked = mergePatchedTwinNodesWithFreshData(
      freshDataNodes,
      elevPatchedNodes,
      elevDirtyIds,
    )
    assert.deepEqual(mergedWithoutScriptTracked?.[0]?.position, [0, 0, 0])

    // With both scriptDirtyIds and elevDirtyIds tracked via markPatchedTwinNodes,
    // both script-mutated and elevator-mutated nodes stay patched while receiving fresh data control keys,
    // and untouched node-untouched takes fresh data!
    const allDirtyIds = [...scriptDirtyIds, ...elevDirtyIds]
    const mergedWithScriptTracked = mergePatchedTwinNodesWithFreshData(
      freshDataNodes,
      elevPatchedNodes,
      allDirtyIds,
    )
    assert.deepEqual(mergedWithScriptTracked?.[0]?.position, [9, 3, -2])
    assert.equal(mergedWithScriptTracked?.[0]?.props?.["color-mesh-value"], "#22c55e")
    assert.deepEqual(mergedWithScriptTracked?.[1]?.position, [1, 8, 0])
    assert.equal(mergedWithScriptTracked?.[2]?.props?.["visible-mesh-value"], false)
  })

  it("splits standalone __scene__ updateTwinScene patches so top-level nodes never leak into scene metadata", () => {
    const patchWithBoth = splitStandaloneTwinScenePatch({
      nodes: [
        {
          id: "tower-1",
          name: "Tower 1",
          kind: "primitive",
          position: [2, 0, 4],
          rotationDeg: [0, 0, 0],
          scale: [1, 1, 1],
          visible: true,
          props: { shape: "box" },
        },
      ],
      sky: { preset: "noon" } as never,
      schemaVersion: 2,
    })
    assert.equal(patchWithBoth.nodesPatch?.length, 1)
    assert.equal(patchWithBoth.nodesPatch?.[0]?.id, "tower-1")
    assert.equal("nodes" in patchWithBoth.sceneMetaPatch, false)
    assert.deepEqual(patchWithBoth.sceneMetaPatch, {
      sky: { preset: "noon" },
      schemaVersion: 2,
    })

    const nodesOnlyPatch = splitStandaloneTwinScenePatch({
      nodes: [],
    })
    assert.deepEqual(nodesOnlyPatch.nodesPatch, [])
    assert.equal("nodes" in nodesOnlyPatch.sceneMetaPatch, false)
    assert.equal(Object.keys(nodesOnlyPatch.sceneMetaPatch).length, 0)
  })
})
