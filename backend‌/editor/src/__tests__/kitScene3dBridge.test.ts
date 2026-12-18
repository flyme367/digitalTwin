import assert from "node:assert/strict"
import fs from "node:fs"
import path from "node:path"
import { describe, it } from "node:test"
import { fileURLToPath } from "node:url"

import { kitPiecesToTwinSceneDocument } from "@/lib/kitScene3dBridge"
import { kitCatalog } from "@/kits/catalog"
import type { ReferenceKitWidget } from "@/kits/types"

const HERE = path.dirname(fileURLToPath(import.meta.url))
const REPO_ROOT = path.resolve(HERE, "../../../..")
const KITS_ROOT = path.join(REPO_ROOT, "backend\u200c", "kits")

describe("kitScene3dBridge M2.2 Scene Options & PostFX Parity", () => {
  it("bridges compass, light3d, PrePass flags, worldOrigin presets, dayNight timezone, and all postProcess fields", () => {
    const doc = kitPiecesToTwinSceneDocument({
      options: {},
      pieces: [
        {
          uid: "scene-1",
          type: "scene",
          name: "Scene",
          options: {
            "origin-adaptive-enable": true,
            "origin-point-index": 1,
            "preset-origin-cluster": {
              indexes: ["idx-a", "idx-b"],
              "idx-a": { "preset-origin-point": [120.0, 30.28, 0] },
              "idx-b": { "preset-origin-point": [121.5, 31.23, 12] },
            },
            "day-night-switching-mode": "system",
            daytime: 16.5,
            "time-scale": 20,
            "time-zone": 9,
            "show-compass": true,
            "compass-offset": [32, 40],
            "compass-size": [64, 64],
            "compass-background-image": "./kits/assets/dial.png",
            "compass-needle-image": "./kits/assets/needle.png",
            "compass-scale-compensation": false,
            "fast3d-mode": "autoByPerformance",
            "gpu-scores": 65,
            "fast3d-cache-bytes": 4096,
            "anti-aliasing": "MSAA",
            samples: "8",
            "output-reference": "screen",
            "output-ratio": 0.75,
            "disable-pre-pass-renderer": true,
            "preset-ssr": true,
            "preset-volumetric-system": true,
            "preset-gtao": true,
            "preset-contact-shadow": true,
            contrast: 1.4,
            saturation: -25,
            hue: 120,
            density: 45,
            brightness: 15,
            "tone-mapping-type": "",
            vignette: true,
            "vignette-weight": 4.2,
            "vignette-color": "#112233",
            dithering: true,
            "dithering-intensity": 1.1,
            "color-grading": true,
            "grading-texture": "./kits/assets/cine.cube",
            "grading-texture-level": 0.8,
            "exposure-mode": "histogramAuto",
            exposure: 1.5,
            "exposure-compensation": 0.5,
            "exposure-speedUp": 4.0,
            "exposure-speedDown": 2.0,
            "exposure-lowPercent": 15,
            "exposure-highPercent": 85,
            bloom: true,
            "bloom-weight": 0.9,
            "bloom-texture-ratio": 0.6,
            "bloom-level-kernel": 48,
            glow: true,
            "glow-intensity": 0.85,
            "glow-main-texture-ratio": 1.5,
            SSR: true,
            "SSR-strength": 2.0,
            "SSR-reflection-energy-attenuation": 0.3,
            "SSR-blur-strength": 0.05,
            "SSR-high-precision-edge": true,
            ao: true,
            "ao-mode": "gtao",
            "ssao-strength": 1.5,
            "ssao-radius": 1.2,
            "gtao-maxDistance": 3.5,
            "gtao-maxPixel": 40,
            "gtao-darkFactor": 0.6,
            "gtao-rayMarchSegment": 12,
            motionBlur: true,
            "motion-blur-strength": 0.8,
            "motion-blur-samples": 12,
            "motion-blur-object": true,
            depthOfField: true,
            "depth-of-field-factor": 2.0,
            "depth-of-field-focus-distance": 50,
            "depth-of-field-blur-level": "high",
            heatDistortion: true,
            "heat-distortion-strength": 0.6,
            "heat-distortion-density": 2.0,
            "heat-distortion-frequency": 3.5,
          },
          pieces: [],
        },
      ],
    })

    const ss = doc.sceneSettings!
    assert.equal(ss.worldOrigin?.adaptive, true)
    assert.equal(ss.worldOrigin?.activePresetIndex, 1)
    assert.equal(ss.worldOrigin?.presets?.length, 2)
    assert.equal(ss.worldOrigin?.lon, 121.5)
    assert.equal(ss.dayNight?.mode, "system")
    assert.equal(ss.dayNight?.timezone, 9)
    assert.equal(ss.compass?.visible, true)
    assert.deepEqual(ss.compass?.offset, [32, 40])
    assert.deepEqual(ss.compass?.size, [64, 64])
    assert.equal(ss.compass?.backgroundImage, "/kits/assets/dial.png")
    assert.equal(ss.compass?.needleImage, "/kits/assets/needle.png")
    assert.equal(ss.compass?.scaleCompensation, false)
    assert.equal(ss.light3d?.mode, "autoByPerformance")
    assert.equal(ss.light3d?.minGpuScore, 65)
    assert.equal(ss.light3d?.cacheBytes, 4096)
    assert.equal(ss.quality?.aa, "msaa")
    assert.equal(ss.quality?.msaaSamples, 8)
    assert.equal(ss.quality?.resolutionMode, "screen")
    assert.equal(ss.quality?.resolutionScale, 0.75)
    assert.equal(ss.quality?.disablePrepass, true)
    assert.equal(ss.quality?.preloadSsr, true)
    assert.equal(ss.quality?.preloadAo, true)

    const pp = ss.postProcess!
    assert.equal(pp.toneMapping, "none")
    assert.equal(pp.hue, 120)
    assert.equal(pp.hueIntensity, 45)
    assert.equal(pp.brightness, 15)
    assert.equal(pp.vignette?.enabled, true)
    assert.equal(pp.vignette?.weight, 4.2)
    assert.equal(pp.dithering?.enabled, true)
    assert.equal(pp.colorGrading?.enabled, true)
    assert.equal(pp.colorGrading?.lutUrl, "/kits/assets/cine.cube")
    assert.equal(pp.exposure?.mode, "histogramAuto")
    assert.equal(pp.bloom?.enabled, true)
    assert.equal(pp.bloom?.weight, 0.9)
    assert.equal(pp.bloom?.kernel, 48)
    assert.equal(pp.glow?.enabled, true)
    assert.equal(pp.glow?.intensity, 0.85)
    assert.equal(pp.ssr?.enabled, true)
    assert.equal(pp.ssr?.highPrecisionEdge, true)
    assert.equal(pp.ao?.enabled, true)
    assert.equal(pp.ao?.mode, "gtao")
    assert.equal(pp.ao?.gtaoSteps, 12)
    assert.equal(pp.motionBlur?.enabled, true)
    assert.equal(pp.motionBlur?.perObject, true)
    assert.equal(pp.dof?.enabled, true)
    assert.equal(pp.dof?.blurLevel, "high")
    assert.equal(pp.heatDistortion?.enabled, true)
    assert.equal(pp.heatDistortion?.frequency, 3.5)
  })

  it("bridges all 16 city-builder kit templates cleanly without errors", () => {
    const cityEntries = kitCatalog.filter((entry) => entry.widgetTypes.includes("widget.3d.city-builder"))
    assert.ok(cityEntries.length >= 16, `Expected >= 16 city-builder templates, got ${cityEntries.length}`)
    for (const entry of cityEntries) {
      const tplPath = path.join(KITS_ROOT, "templates", path.basename(entry.template))
      const raw = JSON.parse(fs.readFileSync(tplPath, "utf8")) as ReferenceKitWidget
      const findBridgeRoot = (w: ReferenceKitWidget): ReferenceKitWidget | undefined => {
        if (w.type === "widget.3d.city-builder") return w
        const children = Array.isArray(w.children) ? (w.children as ReferenceKitWidget[]) : []
        for (const child of children) {
          const hit = findBridgeRoot(child)
          if (hit) return hit
        }
        return undefined
      }
      const root = findBridgeRoot(raw)
      assert.ok(root, `Missing widget.3d.city-builder in ${entry.id}`)
      const doc = kitPiecesToTwinSceneDocument({
        options: root.options ?? {},
        pieces: root.pieces ?? [],
      })
      assert.equal(doc.schemaVersion, 2)
      assert.ok(doc.sceneSettings)
      assert.ok((doc.cameras?.length ?? 0) >= 1)
    }
  })

  it("maps all 5 official fast3d-mode enums, bloom-level cluster format, pbr ssr/emissive, and show-at-night", () => {
    const cases: Array<[string, string]> = [
      ["never", "off"],
      ["always", "on"],
      ["mobile", "mobileOnly"],
      ["choose", "promptBeforeLoad"],
      ["performance", "autoByPerformance"],
    ]
    for (const [official, expected] of cases) {
      const doc = kitPiecesToTwinSceneDocument({
        options: {},
        pieces: [
          {
            uid: "scene-enum",
            type: "scene",
            name: "Scene",
            options: { "fast3d-mode": official },
            pieces: [],
          },
        ],
      })
      assert.equal(
        doc.sceneSettings?.light3d?.mode,
        expected,
        `fast3d-mode=${official} must map to ${expected}`,
      )
    }

    const doc = kitPiecesToTwinSceneDocument({
      options: {},
      pieces: [
        {
          uid: "scene-cluster",
          type: "scene",
          name: "Scene",
          options: {
            bloom: true,
            "bloom-level": {
              indexes: ["idx-1", "idx-2"],
              "idx-1": { "bloom-level-kernel": 36, "bloom-level-tint": "#ffcc88" },
            },
          },
          pieces: [],
        },
        {
          uid: "mat-ssr",
          type: "pbr-material",
          name: "WetRoad",
          options: {
            "ssr-enabled": true,
            roughness: 0.25,
            "emissive-color": "#11aaff",
            "emissive-at-night": true,
            "emissive-intensity": 2.4,
            "emissive-texture": "./kits/assets/glow.png",
          },
          pieces: [],
        },
        {
          uid: "lamp-1",
          type: "mesh",
          name: "NightLamp",
          options: { "show-at-night": true },
          pieces: [],
        },
      ],
    })

    assert.equal(doc.sceneSettings?.postProcess?.bloom?.kernel, 36)
    assert.equal(doc.sceneSettings?.postProcess?.bloom?.tint, "#ffcc88")
    assert.equal(doc.materials?.[0]?.pbr?.ssrEnabled, true)
    assert.equal(doc.materials?.[0]?.pbr?.emissiveColor, "#11aaff")
    assert.equal(doc.materials?.[0]?.pbr?.emissiveNightOnly, true)
    assert.equal(doc.materials?.[0]?.pbr?.emissiveIntensity, 2.4)
    assert.equal(doc.materials?.[0]?.pbr?.emissiveTextureUrl, "/kits/assets/glow.png")
    assert.equal(doc.nodes?.[0]?.nightOnly, true)
  })

  it("bridges all M2.3 sky, sun/CSM, IBL, clouds, fog, atmosphere, weather, birds, and E1 ground defaults", () => {
    const doc = kitPiecesToTwinSceneDocument({
      options: {},
      pieces: [
        {
          uid: "sky-m23",
          type: "sky",
          name: "天空",
          options: {
            "sky-type": "static",
            "sky-color": "#112233",
            "sky-alpha": 0.85,
            "sky-texture-type": "multi",
            "sky-texture": "./kits/assets/noon.hdr",
            "sky-texture-intensity": 1.4,
            "lensflare-intensity": 0.6,
            "allow-pick": true,
            "pick-distance": 350,
            "sun-intensity": 6,
            "sun-diffuse": "#ffeedd",
            "sun-azimuth": 60,
            "sun-affect-sky": false,
            "auto-sun-diffuse": true,
            "sun-shadowEnabled": true,
            "sun-shadowGenerator-type": "CascadedShadowGenerator",
            "sun-shadowGenerator-numCascades": 4,
            "sun-shadowMapSize": "2048",
            "sun-shadow-darkness": 0.8,
            "sun-shadow-bias": 0.002,
            "sun-shadow-fill-light-color": "#224466",
            "light-shaft-bloom-enable": true,
            "light-shaft-bloom-scale": 1.2,
            "contact-shadow-enable": true,
            "contact-shadow-step-count": 16,
            "contact-shadow-ray-length": 400,
            "ambient-intensity": 0.8,
            "ambient-diffuseColor": "#ffaa44",
            "ambient-groundColor": "#224488",
            "enviroment-texture": "sky",
            "enviroment-reflection-intensity": 1.5,
            "enviroment-diffuse-intensity": 0.75,
            "enviroment-texture-rotationY": 90,
            cloud: true,
            "cloud-quality": "2",
            "num-primary-steps": 64,
            "shape-coverage": 0.7,
            "density-multiplier": 0.55,
            "use-density-map": true,
            "density-map": "./kits/assets/clouds.hdr",
            "cloud-shadow": true,
            "fog-density": 0.03,
            "fog-height-falloff": 1.2,
            "fog2-density": 0.01,
            "volumetric-fog-enable": true,
            "volumetric-fog-color": "#88aacc",
            "rayleigh-exponential-distribution": 12,
            "mie-anisotropy": 0.85,
            "select-weather": "rain",
            "rainfall-strength": 8.5,
            "ponding-strength": 0.7,
            "lightning-frequency": 0.5,
            birds: true,
            "birds-number": 40,
            "birds-position": [10, 120, 20],
            "birds-position-range": [400, 40, 400],
            starry: 0.9,
            "lunar-phase": 1.2,
            "moon-scale": 2.0,
          },
          pieces: [],
        },
        {
          uid: "ground-1",
          type: "ground",
          name: "场地",
          options: {},
          pieces: [],
        },
        {
          uid: "vcloud-1",
          type: "volumetric-cloud",
          name: "局部云",
          options: {
            "cloud-speed": 1.2,
            "cloud-density": 0.8,
            "cloud-scale": 4.0,
            "cloud-color": "#aabbff",
            "density-map": "./kits/assets/local_cloud.hdr",
          },
          pieces: [],
        },
      ],
    })

    const sky = doc.sky!
    assert.equal(sky.type, "static")
    assert.equal(sky.skyAlpha, 0.85)
    assert.equal(sky.skyTextureType, "multi")
    assert.equal(sky.hdriUrl, "/kits/assets/noon.hdr")
    assert.equal(sky.skyMapIntensity, 1.4)
    assert.equal(sky.lensFlareIntensity, 0.6)
    assert.equal(sky.allowPick, true)
    assert.equal(sky.pickDistance, 350)
    assert.equal(sky.sun?.color, "#ffeedd")
    assert.equal(sky.sun?.azimuthDeg, 60)
    assert.equal(sky.sun?.cascades, 4)
    assert.equal(sky.sun?.shadowResolution, 2048)
    assert.equal(sky.sun?.sunShadowFillLightColor, "#224466")
    assert.equal(sky.sun?.godRays?.enabled, true)
    assert.equal(sky.sun?.contactShadows?.enabled, true)
    assert.equal(sky.sun?.contactShadows?.stepCount, 16)
    assert.equal(sky.ambient?.topColor, "#ffaa44")
    assert.equal(sky.ibl?.source, "sky")
    assert.equal(sky.ibl?.url, undefined)
    assert.equal(sky.ibl?.reflectionIntensity, 1.5)
    assert.equal(sky.ibl?.diffuseIntensity, 0.75)
    assert.equal(sky.ibl?.rotationDeg, 90)
    assert.equal(sky.clouds?.enabled, true)
    assert.equal(sky.clouds?.quality, "high")
    assert.equal(sky.clouds?.coverage, 0.7)
    assert.equal(sky.clouds?.density, 0.55)
    assert.equal(sky.clouds?.densityMapUrl, "/kits/assets/clouds.hdr")
    assert.equal(sky.clouds?.castShadows, true)
    assert.equal(sky.fog?.enabled, true)
    assert.equal(sky.fog?.secondaryDensity, 0.01)
    assert.equal(sky.fog?.volumetricEnabled, true)
    assert.equal(sky.atmosphere?.rayleighExponent, 12)
    assert.equal(sky.weather?.weatherType, "rain")
    assert.equal(sky.weather?.rainIntensity, 8.5)
    assert.equal(sky.weather?.puddleIntensity, 0.7)
    assert.equal(sky.birds?.enabled, true)
    assert.equal(sky.birds?.count, 40)
    assert.equal(sky.nightSky?.lunarPhase, 1.2)

    const groundNode = doc.nodes?.find((n) => n.id === "ground-1")
    assert.equal(groundNode?.castShadows, false)

    const vcloudNode = doc.nodes?.find((n) => n.id === "vcloud-1")
    assert.equal(vcloudNode?.kind, "volumetricCloud")
    assert.equal(vcloudNode?.castShadows, false)
    assert.equal(vcloudNode?.props?.densityMapUrl, "/kits/assets/local_cloud.hdr")
  })
})

describe("kitScene3dBridge M2.4 Multi-Camera Spherical Conversion, Limits, Presets & Walk/FPS", () => {
  it("resolves active-camera, converts ArcRotate spherical poses, and maps limits/inertia/autoRotate/presets/walk/follow", () => {
    const doc = kitPiecesToTwinSceneDocument({
      options: {},
      pieces: [
        {
          uid: "scene-cam",
          type: "scene",
          name: "Scene",
          options: {
            "active-camera": "cam-walk-1",
            "use-cesium-camera": false,
          },
          pieces: [],
        },
        {
          uid: "mainCamera",
          type: "arc-rotate-camera",
          name: "鸟瞰相机",
          options: {
            "camera-mode": "正交",
            "ortho-width": 120,
            "screen-offset": [0.1, -0.05],
            "preheat-on-init": true,
            "earth-perspective": true,
            "z-distance": [2, 8000],
            "perspective-vector": [0, Math.PI / 4, 20, 10, 2, 5],
            "perspective-radius": [3, 500],
            "perspective-beta": [5, 80],
            "perspective-alpha": [-90, 90],
            "perspective-alpha-rotation": true,
            "perspective-alpha-rotation-speed": 0.4,
            "operation-setting": "custom",
            "wheel-delta-percentage": 0.04,
            inertia: 0.88,
            "base-panning-sensibility": 1.5,
            "panning-inertia": 0.82,
            "angular-sensibility": [1000, 1000],
            "preset-perspectives": {
              indexes: ["idx-1"],
              "idx-1": {
                "preset-perspective-name": "俯视视角",
                "preset-perspective": [0, Math.PI / 6, 30, 10, 2, 5],
              },
            },
            "perspective-init": "0",
            "fast3d-index": 0,
            "fast3d-snapshots": [
              {
                "snapshot-name": "snap0",
                "snapshot-images": ["./kits/assets/snap0.png"],
                "snapshot-viewpoint": "idx-1",
              },
            ],
          },
          pieces: [],
        },
        {
          uid: "cam-walk-1",
          type: "walk-camera",
          name: "漫游相机",
          options: {
            position: [1, 1.8, 2],
            rotation: [0, 90, 0],
            speed: 4,
            "angular-speed": 1.2,
            "panning-speed": 1.1,
            wheelPrecision: 4.5,
            gravity: true,
            "pointer-lock": true,
            collision: true,
            "collision-ellipsoid-size": [0.6, 1.7, 0.6],
            "enable-jumping": true,
            "walk-path": [
              [0, 1.8, 0],
              [10, 1.8, 0],
              [10, 1.8, 10],
            ],
            "preset-perspectives": [[0, 2, 5, 0, 0, 0, 1.0]],
          },
          pieces: [],
        },
        {
          uid: "cam-tp-1",
          type: "third-person-camera",
          name: "第三人称",
          options: {
            "follow-target": "node-1",
            "follow-distance": 12,
            "follow-distance-limits": [4, 30],
            "follow-height-offset": 3.5,
            "follow-height-offset-limits": [1, 12],
            "follow-rotation": 15,
            "follow-rotation-limits": [-90, 90],
            "view-size": 0.6,
            "preset-avatar": "救护车(第3人称)",
          },
          pieces: [],
        },
      ],
    })

    assert.equal(doc.sceneSettings?.mainCameraId, "cam-walk-1")
    const arc = doc.cameras?.find((c) => c.id === "mainCamera")
    assert.ok(arc)
    assert.equal(arc.ortho, true)
    assert.equal(arc.orthoWidth, 120)
    assert.deepEqual(arc.screenOffset, [0.1, -0.05])
    assert.equal(arc.preheatOnInit, true)
    assert.equal(arc.earthPerspective, true)
    assert.deepEqual(arc.zDistance, [2, 8000])
    assert.deepEqual(arc.pose?.target, [10, 2, 5])
    assert.ok(arc.pose)
    const arcRadius = Math.hypot(
      arc.pose.position[0] - 10,
      arc.pose.position[1] - 2,
      arc.pose.position[2] - 5,
    )
    assert.ok(Math.abs(arcRadius - 20) < 1e-3)
    assert.equal(arc.limits?.minRadius, 3)
    assert.equal(arc.limits?.maxBetaDeg, 80)
    assert.equal(arc.limits?.minAlphaDeg, -90)
    assert.equal(arc.autoRotate?.enabled, true)
    assert.equal(arc.autoRotate?.speed, 0.4)
    assert.equal(arc.inertia?.customControls, true)
    assert.ok(Math.abs((arc.inertia?.wheelSensitivity ?? 0) - 2.0) < 1e-4)
    assert.ok(Math.abs((arc.inertia?.rotationDampingX ?? 0) - 0.9) < 1e-4)
    assert.equal(arc.presets?.length, 1)
    assert.equal(arc.initialPresetId, "idx-1")
    assert.equal(arc.fast3dIndex, 0)
    assert.equal(arc.fast3dSnapshots?.[0]?.images[0], "/kits/assets/snap0.png")

    const walk = doc.cameras?.find((c) => c.id === "cam-walk-1")
    assert.ok(walk)
    assert.equal(walk.wheelPrecision, 4.5)
    assert.equal(walk.collision?.enabled, true)
    assert.equal(walk.collision?.lockPointer, true)
    assert.equal(walk.collision?.jump, true)
    assert.deepEqual(walk.collision?.size, [0.6, 1.7, 0.6])
    assert.equal(walk.walkPath?.length, 3)
    assert.ok(Math.abs((walk.presets?.[0]?.fov ?? 0) - (180 / Math.PI)) < 0.2)

    const tp = doc.cameras?.find((c) => c.id === "cam-tp-1")
    assert.ok(tp)
    assert.equal(tp.kind, "thirdPerson")
    assert.equal(tp.presetAvatar, "救护车(第3人称)")
    assert.deepEqual(tp.followDistanceLimits, [4, 30])
    assert.equal(tp.viewSize, 0.6)
  })

  it("bridges real china-red-084 and china-red-099 templates with valid spherical camera poses and mainCameraId", () => {
    const tplDir = path.join(KITS_ROOT, "templates")
    const f84 = fs.readdirSync(tplDir).find((f) => f.startsWith("china-red-084"))
    const f99 = fs.readdirSync(tplDir).find((f) => f.startsWith("china-red-099"))
    assert.ok(f84 && f99)
    const w84 = JSON.parse(fs.readFileSync(path.join(tplDir, f84), "utf8")) as ReferenceKitWidget
    const w99 = JSON.parse(fs.readFileSync(path.join(tplDir, f99), "utf8")) as ReferenceKitWidget

    const d84 = kitPiecesToTwinSceneDocument({
      options: w84.options ?? {},
      pieces: w84.pieces ?? [],
    })
    assert.equal(d84.sceneSettings?.mainCameraId, "mainCamera")
    const c84 = d84.cameras?.find((c) => c.id === "mainCamera")
    assert.ok(c84?.pose)
    assert.notDeepEqual(c84.pose.position, c84.pose.target)
    const dist84 = Math.hypot(
      c84.pose.position[0] - c84.pose.target[0],
      c84.pose.position[1] - c84.pose.target[1],
      c84.pose.position[2] - c84.pose.target[2],
    )
    assert.ok(Math.abs(dist84 - 38.1615) < 0.05)

    const d99 = kitPiecesToTwinSceneDocument({
      options: w99.options ?? {},
      pieces: w99.pieces ?? [],
    })
    assert.equal(d99.sceneSettings?.mainCameraId, "im8im43t9hrt")
    const walk99 = d99.cameras?.find((c) => c.id === "im8im43t9hrt")
    assert.ok(walk99?.pose)
    assert.equal(walk99.kind, "walk")
    assert.notDeepEqual(walk99.pose.position, walk99.pose.target)
  })
})
