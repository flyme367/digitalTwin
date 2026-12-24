import { expect, test, type APIRequestContext } from "@playwright/test";
import { PNG } from "pngjs";
import {
  FLATBUFFERS_CONTENT_TYPE,
  decodeAssetUploadFb,
  decodeProjectEnvelopeFb,
  encodeDtpjFb,
  encodeProjectPatchFb,
  encodeTwinSceneDocumentFb,
} from "../support/flatbuffersWire";
import {
  assertCanvasNonBlank,
  attachErrorGate,
  cleanupProjects,
  createProjectViaApi,
  getRuntimeEnv,
  waitForAnimationFrames,
  waitForCanvasReady,
} from "../support/oracles";

function makeSolidPng(width: number, height: number, r: number, g: number, b: number, a = 255): Buffer {
  const png = new PNG({ width, height });
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const idx = (y * width + x) * 4;
      png.data[idx] = r;
      png.data[idx + 1] = g;
      png.data[idx + 2] = b;
      png.data[idx + 3] = a;
    }
  }
  return PNG.sync.write(png);
}

function makeMinimalValidGlb(): Buffer {
  // Minimal valid 1-triangle GLB for Light-3D network skip/load verification
  const positions = new Float32Array([0, 0, 0, 2, 0, 0, 0, 2, 0]);
  const binBuf = Buffer.from(positions.buffer);
  const binPadLen = (4 - (binBuf.length % 4)) % 4;
  const binChunk = Buffer.concat([binBuf, Buffer.alloc(binPadLen)]);
  const gltfJson = JSON.stringify({
    asset: { version: "2.0" },
    scene: 0,
    scenes: [{ nodes: [0] }],
    nodes: [{ mesh: 0 }],
    meshes: [{ primitives: [{ attributes: { POSITION: 0 } }] }],
    buffers: [{ byteLength: binBuf.length }],
    bufferViews: [{ buffer: 0, byteOffset: 0, byteLength: binBuf.length, target: 34962 }],
    accessors: [
      {
        bufferView: 0,
        componentType: 5126,
        count: 3,
        type: "VEC3",
        min: [0, 0, 0],
        max: [2, 2, 0],
      },
    ],
  });
  const jsonRaw = Buffer.from(gltfJson, "utf8");
  const jsonPadLen = (4 - (jsonRaw.length % 4)) % 4;
  const jsonChunk = Buffer.concat([jsonRaw, Buffer.alloc(jsonPadLen, 0x20)]);
  const totalLen = 12 + 8 + jsonChunk.length + 8 + binChunk.length;
  const header = Buffer.alloc(12);
  header.write("glTF", 0, "ascii");
  header.writeUInt32LE(2, 4);
  header.writeUInt32LE(totalLen, 8);
  const jsonHdr = Buffer.alloc(8);
  jsonHdr.writeUInt32LE(jsonChunk.length, 0);
  jsonHdr.writeUInt32LE(0x4e4f534a, 4);
  const binHdr = Buffer.alloc(8);
  binHdr.writeUInt32LE(binChunk.length, 0);
  binHdr.writeUInt32LE(0x004e4942, 4);
  return Buffer.concat([header, jsonHdr, jsonChunk, binHdr, binChunk]);
}

async function uploadAsset(
  request: APIRequestContext,
  baseUrl: string,
  filename: string,
  contentType: string,
  data: Buffer,
): Promise<{ url: string; mimeType: string }> {
  const res = await request.post(`${baseUrl}/api/project-assets`, {
    headers: {
      "x-asset-filename": filename,
      "content-type": contentType,
      accept: FLATBUFFERS_CONTENT_TYPE,
    },
    data,
  });
  expect(res.status(), `upload ${filename} failed: ${await res.text()}`).toBeLessThan(300);
  const decoded = decodeAssetUploadFb(new Uint8Array(await res.body()));
  return { url: decoded.url, mimeType: decoded.mimeType ?? "" };
}

async function seedAndPublish3dProject(
  request: APIRequestContext,
  baseUrl: string,
  name: string,
  sceneDoc: Record<string, unknown>,
): Promise<{ projectId: string; slug: string }> {
  const project = await createProjectViaApi(request, name);
  const canvasSnapshot = encodeTwinSceneDocumentFb({
    view: "scene",
    cuboids: [],
    ...sceneDoc,
  });
  const dtpj = encodeDtpjFb({
    name,
    boards: [{ id: "b1", name: "3D", canvasSnapshot }],
  });
  const patchRes = await request.patch(`${baseUrl}/api/projects/${encodeURIComponent(project.id)}`, {
    headers: {
      "Content-Type": FLATBUFFERS_CONTENT_TYPE,
      Accept: FLATBUFFERS_CONTENT_TYPE,
    },
    data: Buffer.from(encodeProjectPatchFb({ name, dtpjSnapshot: dtpj })),
  });
  expect(patchRes.status()).toBeLessThan(300);

  const pubRes = await request.post(
    `${baseUrl}/api/projects/${encodeURIComponent(project.id)}/publish`,
    {
      headers: {
        "Content-Type": FLATBUFFERS_CONTENT_TYPE,
        Accept: FLATBUFFERS_CONTENT_TYPE,
        "X-Expected-Published-Hash": "none",
      },
      data: Buffer.from(dtpj),
    },
  );
  expect(pubRes.status()).toBe(200);
  const detail = decodeProjectEnvelopeFb(await pubRes.body()).projectDetail;
  const slug = detail?.meta.publishedSlug ?? "";
  expect(slug).toBeTruthy();
  return { projectId: project.id, slug };
}

test.describe("Phase 5 3D场景搭建（鲸孪生）GPU & API E2E verification", () => {
  const createdIds: string[] = [];

  test.afterEach(async ({ request }) => {
    if (createdIds.length > 0) {
      await cleanupProjects(request, createdIds.splice(0, createdIds.length));
    }
  });

  test("1. DEF-TWIN-10/11/12/21/22/23: pbr_ext.wgsl (4-projector VideoFusion + SSS) & pbr_ext_prepass.wesl (motion blur) render cleanly on BOTH WebGPU and WebGL2", async ({
    page,
    request,
  }) => {
    test.setTimeout(120_000);
    const env = getRuntimeEnv();

    const vfTex1 = await uploadAsset(request, env.baseUrl, "vf_cam1.png", "image/png", makeSolidPng(32, 32, 240, 60, 40, 255));
    const vfTex2 = await uploadAsset(request, env.baseUrl, "vf_cam2.png", "image/png", makeSolidPng(32, 32, 40, 220, 120, 255));
    const vfMask = await uploadAsset(request, env.baseUrl, "vf_mask.png", "image/png", makeSolidPng(32, 32, 180, 180, 180, 255));
    const pipeBase = await uploadAsset(request, env.baseUrl, "pipe_base.png", "image/png", makeSolidPng(16, 16, 56, 189, 248, 255));
    const pipeAlpha = await uploadAsset(request, env.baseUrl, "pipe_alpha.png", "image/png", makeSolidPng(16, 16, 200, 200, 200, 255));
    const heatOpacity = await uploadAsset(request, env.baseUrl, "heat_op.png", "image/png", makeSolidPng(16, 16, 220, 220, 220, 255));

    const { projectId, slug } = await seedAndPublish3dProject(request, env.baseUrl, "phase5-pbr-ext-gpu", {
      cameras: [
        {
          id: "cam-main",
          name: "主视角",
          kind: "arcRotate",
          pose: { position: [0, 5, 14], target: [0, 1.5, 0] },
          fov: 45,
          near: 0.1,
          far: 1000,
        },
      ],
      materials: [
        {
          id: "mat-sss-vf",
          name: "SSS + VideoFusion PBR",
          kind: "pbr",
          pbr: {
            albedoColor: "#d9e2ec",
            roughness: 0.35,
            metallic: 0.1,
            sssColor: "#ff6b4a",
            receiveVideoFusion: true,
          },
        },
      ],
      sceneSettings: {
        postProcess: {
          motionBlur: {
            enabled: true,
            strength: 0.65,
            perObject: false,
            samples: 8,
          },
        },
      },
      nodes: [
        {
          id: "wall-receiver",
          name: "接收幕墙",
          kind: "primitive",
          position: [0, 2, 0],
          scale: [8, 4, 0.5],
          materialId: "mat-sss-vf",
          props: { shape: "box", receiveVideoFusion: true },
        },
        {
          id: "vf-proj-1",
          name: "融合投影1",
          kind: "videoFusion",
          position: [-2, 2, 6],
          props: {
            kind: "projection",
            targetNodeIds: ["wall-receiver"],
            fov: 45,
            size: [8, 4.5],
            near: 0.5,
            far: 50,
            depthBias: 0.01,
            videoUrl: vfTex1.url,
            alpha: 0.85,
            alphaMapUrl: vfMask.url,
            cameraPose: { position: [-2, 2, 6], target: [-1, 2, 0] },
          },
        },
        {
          id: "vf-proj-2",
          name: "融合投影2",
          kind: "videoFusion",
          position: [2, 2, 6],
          props: {
            kind: "projection",
            targetNodeIds: ["wall-receiver"],
            fov: 45,
            size: [8, 4.5],
            near: 0.5,
            far: 50,
            depthBias: 0.01,
            videoUrl: vfTex2.url,
            alpha: 0.85,
            cameraPose: { position: [2, 2, 6], target: [1, 2, 0] },
          },
        },
        {
          id: "pipe-alpha-1",
          name: "透明遮罩管道",
          kind: "pipeline",
          position: [0, 0.5, 2],
          props: {
            points: [[-4, 0, 0], [0, 0.5, 0], [4, 0, 0]],
            radius: 0.35,
            baseTextureUrl: pipeBase.url,
            alphaTextureUrl: pipeAlpha.url,
          },
        },
        {
          id: "heat-op-1",
          name: "热力图",
          kind: "heatmap",
          position: [0, 0.1, 3],
          props: {
            radius: 2.0,
            intensity: 1.0,
            maxHeight: 1.2,
            opacityTextureUrl: heatOpacity.url,
            points: [{ position: [0, 0, 0], value: 1.0 }],
          },
        },
      ],
    });
    createdIds.push(projectId);

    // Verify BOTH WebGPU (default) AND WebGL2 (?renderer=webgl2) compile shaders with ZERO errors and render non-blank pixels!
    for (const renderer of ["webgpu", "webgl2"] as const) {
      const errorGate = attachErrorGate(page);
      const url =
        renderer === "webgl2"
          ? `${env.baseUrl}/publish/${encodeURIComponent(slug)}?renderer=webgl2`
          : `${env.baseUrl}/publish/${encodeURIComponent(slug)}`;
      try {
        await page.goto(url, { waitUntil: "domcontentloaded" });
        const canvas = await waitForCanvasReady(page);
        if (renderer === "webgl2") {
          await expect(canvas).toHaveAttribute("data-engine", "webgl2");
        }
        await waitForAnimationFrames(page, 6);
        const stats = await assertCanvasNonBlank(page);
        expect(stats.uniqueColors, `${renderer} must render shaded non-blank 3D scene`).toBeGreaterThan(8);
        errorGate.assertClean();
      } finally {
        errorGate.detach();
      }
    }
  });

  test("2. DEF-TWIN-01/19/22: live API validates .shp/.mvt/.b3dm/.flv, rejects spoofed JS .mvt, and renders rotated ASCII FBX with LayerElementUV", async ({
    page,
    request,
  }) => {
    test.setTimeout(90_000);
    const env = getRuntimeEnv();

    // 1. Live API upload allowlist checks (.shp, .mvt, .b3dm, .flv + spoof rejection)
    const validShp = Buffer.alloc(100);
    validShp.writeUInt32BE(9994, 0);
    validShp.writeUInt32BE(50, 24);
    validShp.writeUInt32LE(1000, 28);
    const shpUp = await uploadAsset(request, env.baseUrl, "roads.shp", "application/octet-stream", validShp);
    expect(shpUp.mimeType).toBe("application/x-esri-shape");

    const validMvt = Buffer.from([0x1a, 0x04, 0x74, 0x65, 0x73, 0x74]);
    const mvtUp = await uploadAsset(request, env.baseUrl, "tile.mvt", "application/octet-stream", validMvt);
    expect(mvtUp.mimeType).toBe("application/vnd.mapbox-vector-tile");

    const spoofMvt = await request.post(`${env.baseUrl}/api/project-assets`, {
      headers: { "x-asset-filename": "evil.mvt", "content-type": "application/octet-stream" },
      data: Buffer.from("alert(1);", "utf8"),
    });
    expect(spoofMvt.status()).toBe(400);

    const validB3dm = Buffer.alloc(36);
    validB3dm.write("b3dm", 0, "ascii");
    validB3dm.writeUInt32LE(1, 4);
    validB3dm.writeUInt32LE(36, 8);
    const b3dmUp = await uploadAsset(request, env.baseUrl, "city.b3dm", "application/octet-stream", validB3dm);
    expect(b3dmUp.mimeType).toBe("application/x-3dtiles-b3dm");

    const validFlv = Buffer.from([0x46, 0x4c, 0x56, 0x01, 0x05, 0x00, 0x00, 0x00, 0x09, 0x00, 0x00, 0x00, 0x00]);
    const flvUp = await uploadAsset(request, env.baseUrl, "cam.flv", "video/x-flv", validFlv);
    expect(flvUp.mimeType).toBe("video/x-flv");

    // 2. Upload rotated ASCII FBX with LayerElementUV + UVIndex + Material and render in Chrome
    const fbxWithUv = `; FBX 7.4.0 project file
FBXHeaderExtension: {
  FBXHeaderVersion: 1003
  FBXVersion: 7400
}
Objects: {
  Geometry: 100, "Geometry::Quad", "Mesh" {
    Vertices: *12 {
      a: -2,0,0, 2,0,0, 2,3,0, -2,3,0
    }
    PolygonVertexIndex: *4 {
      a: 0,1,2,-4
    }
    LayerElementUV: 0 {
      MappingInformationType: "ByPolygonVertex"
      ReferenceInformationType: "IndexToDirect"
      UV: *8 {
        a: 0.0,0.0, 1.0,0.0, 1.0,1.0, 0.0,1.0
      }
      UVIndex: *4 {
        a: 0,1,2,3
      }
    }
  }
  Model: 200, "Model::Panel", "Mesh" {
    Properties70: {
      P: "Lcl Translation", "Lcl Translation", "", "A", 0, 1, 0
      P: "Lcl Rotation", "Lcl Rotation", "", "A", 0, 25, 0
    }
  }
  Material: 300, "Material::Copper", "" {
    Properties70: {
      P: "DiffuseColor", "Color", "", "A", 0.85, 0.45, 0.2
    }
  }
}
Connections: {
  C: "OO",100,200
  C: "OO",300,200
}
`;
    const fbxUp = await uploadAsset(request, env.baseUrl, "panel_uv.fbx", "model/fbx", Buffer.from(fbxWithUv, "utf8"));
    expect(fbxUp.mimeType).toBe("model/fbx");

    const { projectId, slug } = await seedAndPublish3dProject(request, env.baseUrl, "phase5-fbx-render", {
      nodes: [
        {
          id: "fbx-1",
          name: "FBX Panel",
          kind: "gltfModel",
          position: [0, 0, 0],
          scale: [1, 1, 1],
          props: { gltfUrl: fbxUp.url, modelUrl: fbxUp.url },
        },
      ],
    });
    createdIds.push(projectId);

    const errorGate = attachErrorGate(page);
    const fbxLoaded: number[] = [];
    const onResp = (r: { url: () => string; status: () => number }) => {
      if (r.url().includes(fbxUp.url)) fbxLoaded.push(r.status());
    };
    page.on("response", onResp);
    try {
      await page.goto(`${env.baseUrl}/publish/${encodeURIComponent(slug)}`, { waitUntil: "domcontentloaded" });
      await waitForCanvasReady(page);
      await expect.poll(() => fbxLoaded.includes(200), { timeout: 20_000 }).toBe(true);
      await waitForAnimationFrames(page, 5);
      await assertCanvasNonBlank(page);
      errorGate.assertClean();
    } finally {
      page.off("response", onResp);
      errorGate.detach();
    }
  });

  test("3. DEF-TWIN-02/03: Light-3D /publish/ skips heavy .glb when valid snapshot exists, and loads full 3D when snapshot is missing", async ({
    page,
    request,
  }) => {
    test.setTimeout(90_000);
    const env = getRuntimeEnv();

    const glbUp = await uploadAsset(request, env.baseUrl, "heavy_plant.glb", "model/gltf-binary", makeMinimalValidGlb());
    const snapUp = await uploadAsset(request, env.baseUrl, "light3d_snap.png", "image/png", makeSolidPng(128, 72, 30, 90, 150, 255));

    // Case A: Light-3D ON + valid snapshot -> MUST skip fetching .glb!
    const withSnap = await seedAndPublish3dProject(request, env.baseUrl, "phase5-light3d-skip", {
      cameras: [
        {
          id: "cam-1",
          name: "主视角",
          kind: "arcRotate",
          pose: { position: [0, 4, 10], target: [0, 0, 0] },
          fov: 45,
          near: 0.1,
          far: 1000,
          light3dPrerenderUrl: snapUp.url,
        },
      ],
      sceneSettings: {
        light3d: { mode: "on", minGpuScore: 50, cacheBytes: 512 },
      },
      nodes: [
        {
          id: "heavy-glb",
          name: "Heavy Plant",
          kind: "gltfModel",
          position: [0, 0, 0],
          scale: [1, 1, 1],
          props: { gltfUrl: glbUp.url, modelUrl: glbUp.url },
        },
      ],
    });
    createdIds.push(withSnap.projectId);

    const errorGateA = attachErrorGate(page);
    const glbRequestsA: string[] = [];
    const onReqA = (req: { url: () => string }) => {
      if (req.url().includes(glbUp.url)) glbRequestsA.push(req.url());
    };
    page.on("request", onReqA);
    try {
      await page.goto(`${env.baseUrl}/publish/${encodeURIComponent(withSnap.slug)}`, { waitUntil: "domcontentloaded" });
      await waitForCanvasReady(page);
      await waitForAnimationFrames(page, 6);
      expect(glbRequestsA, "Light-3D with valid snapshot must NOT fetch heavy .glb").toHaveLength(0);
      await assertCanvasNonBlank(page);
      errorGateA.assertClean();
    } finally {
      page.off("request", onReqA);
      errorGateA.detach();
    }

    // Case B: Light-3D ON + missing snapshot -> MUST NOT skip .glb (renders full 3D cleanly)!
    const noSnap = await seedAndPublish3dProject(request, env.baseUrl, "phase5-light3d-fallback", {
      cameras: [
        {
          id: "cam-1",
          name: "主视角",
          kind: "arcRotate",
          pose: { position: [0, 4, 10], target: [0, 0, 0] },
          fov: 45,
          near: 0.1,
          far: 1000,
        },
      ],
      sceneSettings: {
        light3d: { mode: "on", minGpuScore: 50, cacheBytes: 512 },
      },
      nodes: [
        {
          id: "heavy-glb",
          name: "Heavy Plant",
          kind: "gltfModel",
          position: [0, 0, 0],
          scale: [1, 1, 1],
          props: { gltfUrl: glbUp.url, modelUrl: glbUp.url },
        },
      ],
    });
    createdIds.push(noSnap.projectId);

    const errorGateB = attachErrorGate(page);
    const glbStatusesB: number[] = [];
    const onRespB = (resp: { url: () => string; status: () => number }) => {
      if (resp.url().includes(glbUp.url)) glbStatusesB.push(resp.status());
    };
    page.on("response", onRespB);
    try {
      await page.goto(`${env.baseUrl}/publish/${encodeURIComponent(noSnap.slug)}`, { waitUntil: "domcontentloaded" });
      await waitForCanvasReady(page);
      await expect
        .poll(() => glbStatusesB.includes(200), {
          timeout: 20_000,
          message: "Light-3D without valid snapshot must fall back to full 3D and fetch .glb",
        })
        .toBe(true);
      await waitForAnimationFrames(page, 6);
      await assertCanvasNonBlank(page);
      errorGateB.assertClean();
    } finally {
      page.off("response", onRespB);
      errorGateB.detach();
    }
  });
});
