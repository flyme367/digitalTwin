import { useEffect, useRef, useState } from "react"
import { parseGltfJsonFromBytes } from "@/lib/glbMaterialExtractor"
import { sub3 } from "@/lib/twinStationGeometry"
import type { TwinCameraPose, TwinVector3 } from "@/lib/twinSceneTypes"

// The WebGL2 editor already owns the engine's swap chain. This small preview draws
// only our untextured, indexed Blender parts and shares no engine or project state.
type Geometry = {
  bufferViews: { byteOffset?: number; byteStride?: number }[]
  accessors: { bufferView: number; byteOffset?: number; componentType: number; count: number }[]
  nodes: { mesh: number; translation: TwinVector3; scale?: TwinVector3; rotation?: number[] }[]
  meshes: {
    primitives: { indices: number; attributes: { POSITION: number; NORMAL: number }; material: number }[]
  }[]
  materials: {
    pbrMetallicRoughness: { baseColorFactor?: number[]; metallicFactor?: number; roughnessFactor?: number }
  }[]
}

const vertex = `#version 300 es
layout(location = 0) in vec3 position;
layout(location = 1) in vec3 normal;
uniform vec3 offset, scale, eye, right, up, forward;
uniform vec4 rotation;
uniform vec2 projection;
out vec3 n, v;
vec3 rotate(vec3 p) {
  return p + 2.0 * cross(rotation.xyz, cross(rotation.xyz, p) + rotation.w * p);
}
void main() {
  vec3 world = rotate(position * scale) + offset;
  n = normalize(rotate(normal / scale));
  v = eye - world;
  float z = dot(-v, forward);
  gl_Position = vec4(vec2(dot(-v, right), dot(-v, up)) * projection, z * 1.00005 - 0.08, z);
}`

const fragment = `#version 300 es
precision highp float;
in vec3 n, v;
uniform vec4 base;
uniform vec2 finish;
out vec4 color;
void main() {
  vec3 N = normalize(n), V = normalize(v);
  if (dot(N,V)<0.) N = -N;
  vec3 L = normalize(vec3(.35,.85,.45));
  float diffuse = max(dot(N,L),0.);
  float spec = pow(max(0.,dot(N,normalize(V+L))),mix(110.,8.,finish.y));
  float rim = pow(1.-clamp(dot(V,N),0.,1.),4.);
  vec3 reflectance = mix(vec3(.18),base.rgb,finish.x);
  vec3 lit = base.rgb * (.39 + .13*N.y + .62*diffuse)
    + reflectance*(spec*.85 + rim*.42);
  color = vec4(pow(lit,vec3(1./2.2)),1.);
}`

function mountPreview(canvas: HTMLCanvasElement, bytes: Uint8Array, camera: TwinCameraPose) {
  const gl = canvas.getContext("webgl2", { alpha: false, antialias: true })
  if (!gl) throw Error("无法创建 WebGL2 预览。")
  const doc = parseGltfJsonFromBytes(bytes) as Geometry | null
  if (!doc?.nodes?.length) throw Error("无法读取设备几何数据。")
  const data = bytes.subarray(28 + new DataView(bytes.buffer, bytes.byteOffset).getUint32(12, true))
  const program = gl.createProgram()
  if (!program) throw Error("无法创建预览着色器。")
  for (const [type, code] of [
    [gl.VERTEX_SHADER, vertex],
    [gl.FRAGMENT_SHADER, fragment],
  ] as const) {
    const shader = gl.createShader(type)
    if (!shader) throw Error("无法创建预览着色器。")
    gl.shaderSource(shader, code)
    gl.compileShader(shader)
    gl.attachShader(program, shader)
    gl.deleteShader(shader)
  }
  gl.linkProgram(program)
  if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
    gl.deleteProgram(program)
    throw Error("设备预览着色器初始化失败。")
  }
  gl.useProgram(program)
  const buffers = [gl.ARRAY_BUFFER, gl.ELEMENT_ARRAY_BUFFER].map((target) => {
    const buffer = gl.createBuffer()
    gl.bindBuffer(target, buffer)
    gl.bufferData(target, data, gl.STATIC_DRAW)
    return buffer
  })
  gl.enable(gl.DEPTH_TEST)
  gl.enableVertexAttribArray(0)
  gl.enableVertexAttribArray(1)
  gl.clearColor(0.077, 0.125, 0.177, 1)
  const uniforms = Object.fromEntries(
    ["offset", "scale", "rotation", "eye", "right", "up", "forward", "projection", "base", "finish"].map(
      (key) => [key, gl.getUniformLocation(program, key)],
    ),
  )
  const attributes = doc.accessors.map((a) => {
    const view = doc.bufferViews[a.bufferView]
    return { ...a, offset: (a.byteOffset ?? 0) + (view.byteOffset ?? 0), stride: view.byteStride ?? 0 }
  })
  const [x, y, z] = sub3(camera.position, camera.target)
  let yaw = Math.atan2(x, z),
    pitch = Math.atan2(y, Math.hypot(x, z)),
    zoom = 1
  const distance = Math.hypot(x, y, z)
  const draw = () => {
    const dpr = Math.min(window.devicePixelRatio, 2)
    const width = Math.round(canvas.clientWidth * dpr),
      height = Math.round(canvas.clientHeight * dpr)
    if (!width || !height) return
    if (canvas.width !== width || canvas.height !== height) {
      canvas.width = width
      canvas.height = height
    }
    gl.viewport(0, 0, width, height)
    gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT)
    const sin = Math.sin(yaw),
      cos = Math.cos(yaw),
      rise = Math.sin(pitch),
      run = Math.cos(pitch)
    const forward = [-sin * run, -rise, -cos * run]
    gl.uniform3fv(
      uniforms.eye,
      camera.target.map((v, i) => v - forward[i] * distance * zoom),
    )
    gl.uniform3fv(uniforms.forward, forward)
    gl.uniform3f(uniforms.right, cos, 0, -sin)
    gl.uniform3f(uniforms.up, -sin * rise, run, -cos * rise)
    const lens = 1 / Math.tan(Math.PI / 8)
    gl.uniform2f(uniforms.projection, (lens * height) / width, lens)
    for (const node of doc.nodes) {
      gl.uniform3fv(uniforms.offset, node.translation)
      gl.uniform3fv(uniforms.scale, node.scale ?? [1, 1, 1])
      gl.uniform4fv(uniforms.rotation, node.rotation ?? [0, 0, 0, 1])
      for (const primitive of doc.meshes[node.mesh].primitives) {
        const props = doc.materials[primitive.material].pbrMetallicRoughness
        gl.uniform4fv(uniforms.base, props.baseColorFactor ?? [1, 1, 1, 1])
        gl.uniform2f(uniforms.finish, props.metallicFactor ?? 1, props.roughnessFactor ?? 1)
        const position = attributes[primitive.attributes.POSITION],
          normal = attributes[primitive.attributes.NORMAL]
        gl.vertexAttribPointer(0, 3, gl.FLOAT, false, position.stride, position.offset)
        gl.vertexAttribPointer(1, 3, gl.FLOAT, false, normal.stride, normal.offset)
        const indices = attributes[primitive.indices]
        gl.drawElements(gl.TRIANGLES, indices.count, indices.componentType, indices.offset)
      }
    }
  }

  const observer = new ResizeObserver(draw)
  const start = (e: PointerEvent) => canvas.setPointerCapture(e.pointerId)
  const rotate = (e: PointerEvent) => {
    if (!canvas.hasPointerCapture(e.pointerId)) return
    yaw -= e.movementX * 0.009
    pitch = Math.min(1.53, Math.max(-1.53, pitch + e.movementY * 0.009))
    draw()
  }
  const wheel = (e: WheelEvent) => {
    e.preventDefault()
    zoom = Math.max(0.3, Math.min(4, zoom * Math.exp(e.deltaY * 0.0012)))
    draw()
  }
  observer.observe(canvas)
  canvas.addEventListener("pointerdown", start)
  canvas.addEventListener("pointermove", rotate)
  canvas.addEventListener("wheel", wheel, { passive: false })
  draw()
  return () => {
    observer.disconnect()
    canvas.removeEventListener("pointerdown", start)
    canvas.removeEventListener("pointermove", rotate)
    canvas.removeEventListener("wheel", wheel)
    gl.useProgram(null)
    gl.deleteProgram(program)
    for (const buffer of buffers) gl.deleteBuffer(buffer)
  }
}

export function StationMeshPreview({ file, camera }: { file: Blob; camera: TwinCameraPose }) {
  const ref = useRef<HTMLCanvasElement>(null)
  const [issue, setIssue] = useState("")
  useEffect(() => {
    const element = ref.current
    if (!element) return
    let active = true
    let dispose: (() => void) | undefined
    void file
      .arrayBuffer()
      .then((data) => {
        if (!active) return
        dispose = mountPreview(element, new Uint8Array(data), camera)
        setIssue("")
      })
      .catch((error) => {
        if (active) setIssue(error instanceof Error ? error.message : "设备预览失败。")
      })
    return () => {
      active = false
      dispose?.()
    }
  }, [file, camera])
  return (
    <>
      <canvas
        ref={ref}
        aria-label="三维场景预览"
        className="block size-full touch-none cursor-grab active:cursor-grabbing"
      />
      {issue && (
        <p
          role="alert"
          className="absolute inset-0 grid place-items-center bg-slate-950/70 text-sm text-white"
        >
          {issue}
        </p>
      )}
    </>
  )
}
