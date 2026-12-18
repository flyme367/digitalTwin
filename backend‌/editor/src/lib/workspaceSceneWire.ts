import { Builder } from "flatbuffers"
import { CameraPose, Cuboid, View, WorkspaceScene } from "./generated/workspace-scene/digital-twin/workspace"
import type { Scene } from "@/lib/projects"

/** Encode only the geometry and presentation fields consumed by the scene Wasm. */
export function encodeWorkspaceScene(scene: Scene, includeCuboids = true): Uint8Array {
  const builder = new Builder(256)
  const background = scene.background == null ? undefined : builder.createString(scene.background)
  const cuboids = includeCuboids ? (scene.cuboids ?? []) : []
  WorkspaceScene.startCuboidsVector(builder, cuboids.length)
  // FlatBuffers builds vectors back to front while retaining the public layer order.
  for (let index = cuboids.length - 1; index >= 0; index--) {
    const { center, size, color, hidden } = cuboids[index]
    Cuboid.createCuboid(builder, ...center, ...size, ...color, hidden === true)
  }
  const cuboidsOffset = builder.endVector()

  WorkspaceScene.startWorkspaceScene(builder)
  WorkspaceScene.addView(builder, scene.view === "board" ? View.Board : View.Scene)
  WorkspaceScene.addCuboids(builder, cuboidsOffset)
  if (background !== undefined) WorkspaceScene.addBackground(builder, background)
  if (scene.camera) {
    const camera = CameraPose.createCameraPose(builder, ...scene.camera.position, ...scene.camera.target)
    WorkspaceScene.addCamera(builder, camera)
  }
  WorkspaceScene.finishWorkspaceSceneBuffer(builder, WorkspaceScene.endWorkspaceScene(builder))
  return builder.asUint8Array()
}
