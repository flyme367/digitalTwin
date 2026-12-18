import * as flatbuffers from "flatbuffers";
import * as cd from "./generated/canvas-document/canvas_document.js";
import * as ev from "./generated/canvas-event/canvas_event.js";
import * as df from "./generated/data-feed/data_feed.js";
import * as kt from "./generated/kit/kit.js";
import * as pc from "./generated/project-catalog/project_catalog.js";
import * as pj from "./generated/published-project/published_project.js";
import {
  MockAck,
  MockAckT,
  MockAgvPoseT,
  MockAuthToken,
  MockAuthTokenT,
  MockDataTable,
  MockDataTableT,
  MockError,
  MockErrorT,
  MockHeaderT,
  MockKeyValueT,
  MockQueryRequest,
  MockQueryRequestT,
  MockQueryResponse,
  MockQueryResponseT,
  MockQueryRowT,
  MockRequestLog,
  MockRequestLogEntryT,
  MockRequestLogT,
  MockSalesBatch,
  MockSalesBatchT,
  MockSalesMetaT,
  MockSalesRecordT,
  MockSalesSummaryT,
  MockTelemetryBatch,
  MockTelemetryBatchT,
  MockTelemetryHeatmapPointT,
  MockTelemetryMarkerT,
  MockTickBatch,
  MockTickBatchT,
  MockTickItemT,
  MockWebhookEvent,
  MockWebhookEventList,
  MockWebhookEventListT,
  MockWebhookEventT,
  MockWsStreamBatch,
  MockWsStreamBatchT,
  MockWsStreamItemT,
} from "./generated/e2e-mock/digital-twin/e2-emock.js";

export const FLATBUFFERS_CONTENT_TYPE = "application/x-flatbuffers";
export const E2E_MOCK_FILE_IDENTIFIER = "DTEM";
export const DTCD_FILE_IDENTIFIER = "DTCD";
export const DTEV_FILE_IDENTIFIER = "DTEV";
export const DTDF_FILE_IDENTIFIER = "DTDF";
export const DTKT_FILE_IDENTIFIER = "DTKT";
export const DTPJ_FILE_IDENTIFIER = "DTPJ";
export const DTPC_FILE_IDENTIFIER = "DTPC";
export const DTSC_FILE_IDENTIFIER = "DTSC";
export const DTWS_FILE_IDENTIFIER = "DTWS";

function toUint8Array(input: Uint8Array | ArrayBuffer): Uint8Array {
  return input instanceof Uint8Array ? input : new Uint8Array(input);
}

function fbStr(value: string | Uint8Array | null | undefined, fallback = ""): string {
  if (value === null || value === undefined) return fallback;
  if (typeof value === "string") return value;
  return new TextDecoder().decode(value);
}

function fbOptStr(value: string | Uint8Array | null | undefined): string | null {
  if (value === null || value === undefined) return null;
  if (typeof value === "string") return value;
  return new TextDecoder().decode(value);
}

function asStr(value: unknown, fallback = ""): string {
  return typeof value === "string" ? value : fallback;
}

function asOptStr(value: unknown): string | null {
  return typeof value === "string" && value.length > 0 ? value : null;
}

function asNum(value: unknown, fallback: number): number {
  return typeof value === "number" && Number.isFinite(value) ? value : fallback;
}

function asBool(value: unknown, fallback: boolean): boolean {
  return typeof value === "boolean" ? value : fallback;
}

function asVec2(value: unknown, fallback: [number, number] = [0, 0]): [number, number] {
  if (Array.isArray(value) && value.length >= 2) {
    return [asNum(value[0], fallback[0]), asNum(value[1], fallback[1])];
  }
  return fallback;
}

function asVec3(value: unknown, fallback: [number, number, number] = [0, 0, 0]): [number, number, number] {
  if (Array.isArray(value) && value.length >= 3) {
    return [asNum(value[0], fallback[0]), asNum(value[1], fallback[1]), asNum(value[2], fallback[2])];
  }
  return fallback;
}

function asVec3List(value: unknown): Array<[number, number, number]> {
  if (!Array.isArray(value)) return [];
  const out: Array<[number, number, number]> = [];
  for (const item of value) {
    if (Array.isArray(item) && item.length >= 3) {
      out.push([asNum(item[0], 0), asNum(item[1], 0), asNum(item[2], 0)]);
    }
  }
  return out;
}

function asStrList(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return value.filter((v): v is string => typeof v === "string");
}

function asRecord(value: unknown): Record<string, unknown> | null {
  if (value && typeof value === "object" && !Array.isArray(value)) {
    return value as Record<string, unknown>;
  }
  return null;
}

function propPick(rec: Record<string, unknown> | null | undefined, camel: string, snake?: string): unknown {
  if (!rec) return undefined;
  if (camel in rec && rec[camel] !== undefined) return rec[camel];
  if (snake && snake in rec && rec[snake] !== undefined) return rec[snake];
  return undefined;
}

/**
 * Validates FlatBuffers framing, 4-byte file identifier at bytes 4..8,
 * root table offset, and vtable bounds so truncated or corrupt buffers
 * fail deterministically rather than reading out of bounds.
 */
export function assertFlatBuffersIdentifier(
  input: Uint8Array | ArrayBuffer,
  expectedId: string,
): flatbuffers.ByteBuffer {
  if (expectedId.length !== 4) {
    throw new Error(`FlatBuffers file identifier must be 4 ASCII chars, got "${expectedId}"`);
  }
  const bytes = toUint8Array(input);
  if (bytes.byteLength < 12) {
    throw new Error(
      `Invalid FlatBuffers buffer for "${expectedId}": length ${bytes.byteLength} < 12 bytes`,
    );
  }
  const actualId = String.fromCharCode(
    bytes[4] ?? 0,
    bytes[5] ?? 0,
    bytes[6] ?? 0,
    bytes[7] ?? 0,
  );
  if (actualId !== expectedId) {
    throw new Error(
      `FlatBuffers identifier mismatch: expected "${expectedId}", got "${actualId}"`,
    );
  }

  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const rootOffset = view.getUint32(0, true);
  if (rootOffset < 8 || rootOffset + 4 > bytes.byteLength) {
    throw new Error(
      `Corrupt FlatBuffers "${expectedId}" buffer: root offset ${rootOffset} out of bounds (length=${bytes.byteLength})`,
    );
  }

  const vtableRel = view.getInt32(rootOffset, true);
  const vtablePos = rootOffset - vtableRel;
  if (vtablePos < 8 || vtablePos + 4 > bytes.byteLength) {
    throw new Error(
      `Corrupt FlatBuffers "${expectedId}" buffer: vtable offset ${vtablePos} out of bounds (length=${bytes.byteLength})`,
    );
  }

  const vtableByteLen = view.getUint16(vtablePos, true);
  const tableByteLen = view.getUint16(vtablePos + 2, true);
  if (
    vtableByteLen < 4 ||
    vtableByteLen % 2 !== 0 ||
    vtablePos + vtableByteLen > bytes.byteLength
  ) {
    throw new Error(
      `Corrupt FlatBuffers "${expectedId}" buffer: invalid vtable size ${vtableByteLen} at ${vtablePos} (length=${bytes.byteLength})`,
    );
  }
  if (tableByteLen < 4 || rootOffset + tableByteLen > bytes.byteLength) {
    throw new Error(
      `Corrupt FlatBuffers "${expectedId}" buffer: invalid table size ${tableByteLen} at ${rootOffset} (length=${bytes.byteLength})`,
    );
  }

  return new flatbuffers.ByteBuffer(bytes);
}

function finishWithIdentifier(
  packable: { pack(builder: flatbuffers.Builder): flatbuffers.Offset },
  fileId: string,
  initialSize = 1024,
): Uint8Array {
  const builder = new flatbuffers.Builder(initialSize);
  const offset = packable.pack(builder);
  builder.finish(offset, fileId);
  return builder.asUint8Array();
}

// ---------------------------------------------------------------------------
// TwinSceneDocument ("DTCD") Native Pure-FlatBuffers Codec
// ---------------------------------------------------------------------------

export interface TwinSceneDocumentInput {
  schemaVersion?: number;
  view?: "scene" | "board";
  background?: string;
  camera?: {
    position: [number, number, number];
    target: [number, number, number];
  };
  sceneSettings?: Record<string, unknown>;
  sky?: Record<string, unknown>;
  cameras?: Array<Record<string, unknown>>;
  materials?: Array<Record<string, unknown>>;
  nodes?: Array<Record<string, unknown>>;
  cuboids?: Array<Record<string, unknown>>;
  interactions?: Array<Record<string, unknown>>;
  dataBindings?: Array<Record<string, unknown>>;
  extensions?: Array<Record<string, unknown>>;
}

function mapDayNightMode(v: unknown): cd.TwinDayNightMode {
  if (v === "elapsed" || v === "pass" || v === cd.TwinDayNightMode.Elapsed) {
    return cd.TwinDayNightMode.Elapsed;
  }
  if (v === "system" || v === cd.TwinDayNightMode.System) {
    return cd.TwinDayNightMode.System;
  }
  return cd.TwinDayNightMode.Manual;
}

function mapViewportShading(v: unknown): cd.TwinViewportShading {
  if (v === "wireframe" || v === cd.TwinViewportShading.Wireframe) {
    return cd.TwinViewportShading.Wireframe;
  }
  if (v === "solid" || v === cd.TwinViewportShading.Solid) {
    return cd.TwinViewportShading.Solid;
  }
  return cd.TwinViewportShading.Rendered;
}

function mapSceneDimensionMode(v: unknown): cd.TwinSceneDimensionMode {
  if (v === "hybrid25d" || v === cd.TwinSceneDimensionMode.Hybrid25d) {
    return cd.TwinSceneDimensionMode.Hybrid25d;
  }
  return cd.TwinSceneDimensionMode.Only3d;
}

function mapLight3dMode(v: unknown): cd.TwinLight3dMode {
  switch (v) {
    case "on":
    case cd.TwinLight3dMode.On:
      return cd.TwinLight3dMode.On;
    case "mobileOnly":
    case cd.TwinLight3dMode.MobileOnly:
      return cd.TwinLight3dMode.MobileOnly;
    case "promptBeforeLoad":
    case cd.TwinLight3dMode.PromptBeforeLoad:
      return cd.TwinLight3dMode.PromptBeforeLoad;
    case "autoByPerformance":
    case cd.TwinLight3dMode.AutoByPerformance:
      return cd.TwinLight3dMode.AutoByPerformance;
    default:
      return cd.TwinLight3dMode.Off;
  }
}

function mapAaMode(v: unknown): cd.TwinAntiAliasingMode {
  if (v === "none" || v === cd.TwinAntiAliasingMode.None) return cd.TwinAntiAliasingMode.None;
  if (v === "taa" || v === cd.TwinAntiAliasingMode.Taa) return cd.TwinAntiAliasingMode.Taa;
  return cd.TwinAntiAliasingMode.Msaa;
}

function mapResolutionMode(v: unknown): cd.TwinResolutionMode {
  if (v === "screen" || v === cd.TwinResolutionMode.Screen) return cd.TwinResolutionMode.Screen;
  return cd.TwinResolutionMode.Component;
}

function mapToneMappingKind(v: unknown): cd.TwinToneMappingKind {
  if (v === "none" || v === cd.TwinToneMappingKind.None) return cd.TwinToneMappingKind.None;
  return cd.TwinToneMappingKind.Aces;
}

function mapExposureMode(v: unknown): cd.TwinExposureMode {
  if (v === "basicAuto" || v === cd.TwinExposureMode.BasicAuto) return cd.TwinExposureMode.BasicAuto;
  if (v === "histogramAuto" || v === cd.TwinExposureMode.HistogramAuto) {
    return cd.TwinExposureMode.HistogramAuto;
  }
  return cd.TwinExposureMode.Manual;
}

function mapAoMode(v: unknown): cd.TwinAoMode {
  if (v === "ssao" || v === cd.TwinAoMode.Ssao) return cd.TwinAoMode.Ssao;
  if (v === "gtao" || v === cd.TwinAoMode.Gtao) return cd.TwinAoMode.Gtao;
  return cd.TwinAoMode.Off;
}

function mapDofBlurLevel(v: unknown): cd.TwinDofBlurLevel {
  if (v === "low" || v === cd.TwinDofBlurLevel.Low) return cd.TwinDofBlurLevel.Low;
  if (v === "high" || v === cd.TwinDofBlurLevel.High) return cd.TwinDofBlurLevel.High;
  return cd.TwinDofBlurLevel.Medium;
}

function mapSkyType(v: unknown): cd.TwinSkyType {
  if (v === "static" || v === cd.TwinSkyType.Static) return cd.TwinSkyType.Static;
  return cd.TwinSkyType.Dynamic;
}

function mapShadowKind(v: unknown): cd.TwinShadowKind {
  if (v === "standard" || v === cd.TwinShadowKind.Standard) return cd.TwinShadowKind.Standard;
  return cd.TwinShadowKind.Cascaded;
}

function mapIblSource(v: unknown): cd.TwinIblSource {
  if (v === "file" || v === cd.TwinIblSource.File) return cd.TwinIblSource.File;
  if (v === "url" || v === cd.TwinIblSource.Url) return cd.TwinIblSource.Url;
  if (v === "texture" || v === cd.TwinIblSource.Texture) return cd.TwinIblSource.Texture;
  return cd.TwinIblSource.Sky;
}

function mapCloudQuality(v: unknown): cd.TwinCloudQuality {
  if (v === "low" || v === cd.TwinCloudQuality.Low) return cd.TwinCloudQuality.Low;
  if (v === "high" || v === cd.TwinCloudQuality.High) return cd.TwinCloudQuality.High;
  return cd.TwinCloudQuality.Medium;
}

function mapWeatherKind(v: unknown): cd.TwinWeatherKind {
  if (v === "rain" || v === cd.TwinWeatherKind.Rain) return cd.TwinWeatherKind.Rain;
  if (v === "snow" || v === cd.TwinWeatherKind.Snow) return cd.TwinWeatherKind.Snow;
  return cd.TwinWeatherKind.None;
}

function mapCameraKind(v: unknown): cd.TwinCameraKind {
  switch (v) {
    case "follow":
    case cd.TwinCameraKind.Follow:
      return cd.TwinCameraKind.Follow;
    case "walk":
    case cd.TwinCameraKind.Walk:
      return cd.TwinCameraKind.Walk;
    case "fps":
    case cd.TwinCameraKind.Fps:
      return cd.TwinCameraKind.Fps;
    case "thirdPerson":
    case cd.TwinCameraKind.ThirdPerson:
      return cd.TwinCameraKind.ThirdPerson;
    case "cesium":
    case cd.TwinCameraKind.Cesium:
      return cd.TwinCameraKind.Cesium;
    default:
      return cd.TwinCameraKind.ArcRotate;
  }
}

function mapMaterialKind(v: unknown): cd.TwinMaterialKind {
  if (v === "water" || v === cd.TwinMaterialKind.Water) return cd.TwinMaterialKind.Water;
  if (v === "aoRegion" || v === cd.TwinMaterialKind.AoRegion) return cd.TwinMaterialKind.AoRegion;
  return cd.TwinMaterialKind.Pbr;
}

function mapNormalSpace(v: unknown): cd.TwinNormalSpace {
  if (v === "object" || v === cd.TwinNormalSpace.Object_) return cd.TwinNormalSpace.Object_;
  return cd.TwinNormalSpace.Tangent;
}

function mapTransparencyMode(v: unknown): cd.TwinTransparencyMode {
  switch (v) {
    case "alphaTest":
    case cd.TwinTransparencyMode.AlphaTest:
      return cd.TwinTransparencyMode.AlphaTest;
    case "alphaBlend":
    case cd.TwinTransparencyMode.AlphaBlend:
      return cd.TwinTransparencyMode.AlphaBlend;
    case "alphaTestAndBlend":
    case cd.TwinTransparencyMode.AlphaTestAndBlend:
      return cd.TwinTransparencyMode.AlphaTestAndBlend;
    default:
      return cd.TwinTransparencyMode.Opaque;
  }
}

function mapAlphaBlendMode(v: unknown): cd.TwinAlphaBlendMode {
  switch (v) {
    case "oneOne":
    case cd.TwinAlphaBlendMode.OneOne:
      return cd.TwinAlphaBlendMode.OneOne;
    case "add":
    case cd.TwinAlphaBlendMode.Add:
      return cd.TwinAlphaBlendMode.Add;
    case "subtract":
    case cd.TwinAlphaBlendMode.Subtract:
      return cd.TwinAlphaBlendMode.Subtract;
    case "multiply":
    case cd.TwinAlphaBlendMode.Multiply:
      return cd.TwinAlphaBlendMode.Multiply;
    case "maximized":
    case cd.TwinAlphaBlendMode.Maximized:
      return cd.TwinAlphaBlendMode.Maximized;
    case "preMultiplied":
    case cd.TwinAlphaBlendMode.PreMultiplied:
      return cd.TwinAlphaBlendMode.PreMultiplied;
    case "screenMode":
    case cd.TwinAlphaBlendMode.ScreenMode:
      return cd.TwinAlphaBlendMode.ScreenMode;
    case "disable":
    case cd.TwinAlphaBlendMode.Disable:
      return cd.TwinAlphaBlendMode.Disable;
    case "interpolate":
    case cd.TwinAlphaBlendMode.Interpolate:
      return cd.TwinAlphaBlendMode.Interpolate;
    default:
      return cd.TwinAlphaBlendMode.Combine;
  }
}

function mapNodeKind(v: unknown): cd.TwinNodeKind {
  switch (v) {
    case "transformGroup": return cd.TwinNodeKind.TransformGroup;
    case "gltfModel": return cd.TwinNodeKind.GltfModel;
    case "primitive": return cd.TwinNodeKind.Primitive;
    case "instancedMesh": return cd.TwinNodeKind.InstancedMesh;
    case "parametricLine": return cd.TwinNodeKind.ParametricLine;
    case "gisImagery": return cd.TwinNodeKind.GisImagery;
    case "gisTerrain": return cd.TwinNodeKind.GisTerrain;
    case "tiles3d": return cd.TwinNodeKind.Tiles3d;
    case "gisVector": return cd.TwinNodeKind.GisVector;
    case "water": return cd.TwinNodeKind.Water;
    case "shallowWater": return cd.TwinNodeKind.ShallowWater;
    case "terrain": return cd.TwinNodeKind.Terrain;
    case "vegetationBrush": return cd.TwinNodeKind.VegetationBrush;
    case "materialBrush": return cd.TwinNodeKind.MaterialBrush;
    case "marker": return cd.TwinNodeKind.Marker;
    case "flyline": return cd.TwinNodeKind.Flyline;
    case "fence": return cd.TwinNodeKind.Fence;
    case "pipeline": return cd.TwinNodeKind.Pipeline;
    case "streamer": return cd.TwinNodeKind.Streamer;
    case "polygon": return cd.TwinNodeKind.Polygon;
    case "heatmap": return cd.TwinNodeKind.Heatmap;
    case "videoFusion": return cd.TwinNodeKind.VideoFusion;
    case "militaryPlot": return cd.TwinNodeKind.MilitaryPlot;
    case "pathAnimation": return cd.TwinNodeKind.PathAnimation;
    case "layerAnimation": return cd.TwinNodeKind.LayerAnimation;
    case "explodeAnimation": return cd.TwinNodeKind.ExplodeAnimation;
    case "carouselAnimation": return cd.TwinNodeKind.CarouselAnimation;
    case "particleSystem": return cd.TwinNodeKind.ParticleSystem;
    case "spotLight": return cd.TwinNodeKind.SpotLight;
    case "pointLight": return cd.TwinNodeKind.PointLight;
    case "volumetricCloud": return cd.TwinNodeKind.VolumetricCloud;
    case "panorama": return cd.TwinNodeKind.Panorama;
    default: {
      if (
        typeof v === "number" &&
        Number.isInteger(v) &&
        v >= cd.TwinNodeKind.TransformGroup &&
        v <= cd.TwinNodeKind.Panorama
      ) {
        return v as cd.TwinNodeKind;
      }
      throw new Error(`Unsupported or out-of-range TwinNodeKind: ${String(v)}`);
    }
  }
}

function nodeKindToString(kind: cd.TwinNodeKind): string {
  switch (kind) {
    case cd.TwinNodeKind.TransformGroup: return "transformGroup";
    case cd.TwinNodeKind.GltfModel: return "gltfModel";
    case cd.TwinNodeKind.Primitive: return "primitive";
    case cd.TwinNodeKind.InstancedMesh: return "instancedMesh";
    case cd.TwinNodeKind.ParametricLine: return "parametricLine";
    case cd.TwinNodeKind.GisImagery: return "gisImagery";
    case cd.TwinNodeKind.GisTerrain: return "gisTerrain";
    case cd.TwinNodeKind.Tiles3d: return "tiles3d";
    case cd.TwinNodeKind.GisVector: return "gisVector";
    case cd.TwinNodeKind.Water: return "water";
    case cd.TwinNodeKind.ShallowWater: return "shallowWater";
    case cd.TwinNodeKind.Terrain: return "terrain";
    case cd.TwinNodeKind.VegetationBrush: return "vegetationBrush";
    case cd.TwinNodeKind.MaterialBrush: return "materialBrush";
    case cd.TwinNodeKind.Marker: return "marker";
    case cd.TwinNodeKind.Flyline: return "flyline";
    case cd.TwinNodeKind.Fence: return "fence";
    case cd.TwinNodeKind.Pipeline: return "pipeline";
    case cd.TwinNodeKind.Streamer: return "streamer";
    case cd.TwinNodeKind.Polygon: return "polygon";
    case cd.TwinNodeKind.Heatmap: return "heatmap";
    case cd.TwinNodeKind.VideoFusion: return "videoFusion";
    case cd.TwinNodeKind.MilitaryPlot: return "militaryPlot";
    case cd.TwinNodeKind.PathAnimation: return "pathAnimation";
    case cd.TwinNodeKind.LayerAnimation: return "layerAnimation";
    case cd.TwinNodeKind.ExplodeAnimation: return "explodeAnimation";
    case cd.TwinNodeKind.CarouselAnimation: return "carouselAnimation";
    case cd.TwinNodeKind.ParticleSystem: return "particleSystem";
    case cd.TwinNodeKind.SpotLight: return "spotLight";
    case cd.TwinNodeKind.PointLight: return "pointLight";
    case cd.TwinNodeKind.VolumetricCloud: return "volumetricCloud";
    case cd.TwinNodeKind.Panorama: return "panorama";
    default:
      throw new Error(`Unsupported or out-of-range TwinNodeKind enum value: ${String(kind)}`);
  }
}

function encodeVec2T(v: unknown, fallback: [number, number] = [0, 0]): cd.Vec2T {
  const [x, y] = asVec2(v, fallback);
  return new cd.Vec2T(x, y);
}

function encodeVec3T(v: unknown, fallback: [number, number, number] = [0, 0, 0]): cd.Vec3T {
  const [x, y, z] = asVec3(v, fallback);
  return new cd.Vec3T(x, y, z);
}

function encodeVec3dT(v: unknown, fallback: [number, number, number] = [0, 0, 0]): cd.Vec3dT {
  const [x, y, z] = asVec3(v, fallback);
  return new cd.Vec3dT(x, y, z);
}

function encodeExtraProps(props: Record<string, unknown> | null): cd.TwinPropEntryT[] {
  if (!props) return [];
  const entries: cd.TwinPropEntryT[] = [];
  for (const [key, val] of Object.entries(props)) {
    if (val === undefined || val === null) continue;
    if (typeof val === "boolean") {
      entries.push(new cd.TwinPropEntryT(key, cd.TwinPropValue.TwinPropBool, new cd.TwinPropBoolT(val)));
    } else if (typeof val === "number" && Number.isFinite(val)) {
      if (Number.isInteger(val) && Math.abs(val) <= 9007199254740991) {
        entries.push(new cd.TwinPropEntryT(key, cd.TwinPropValue.TwinPropInt, new cd.TwinPropIntT(BigInt(val))));
      } else {
        entries.push(new cd.TwinPropEntryT(key, cd.TwinPropValue.TwinPropFloat, new cd.TwinPropFloatT(val)));
      }
    } else if (typeof val === "string") {
      entries.push(new cd.TwinPropEntryT(key, cd.TwinPropValue.TwinPropStr, new cd.TwinPropStrT(val)));
    } else if (Array.isArray(val)) {
      if (val.length === 3 && val.every((n) => typeof n === "number")) {
        entries.push(
          new cd.TwinPropEntryT(
            key,
            cd.TwinPropValue.TwinPropVec3,
            new cd.TwinPropVec3T(new cd.Vec3T(val[0] as number, val[1] as number, val[2] as number)),
          ),
        );
      } else if (val.every((s) => typeof s === "string")) {
        entries.push(
          new cd.TwinPropEntryT(key, cd.TwinPropValue.TwinPropStrList, new cd.TwinPropStrListT(val as string[])),
        );
      } else if (val.every((n) => typeof n === "number")) {
        entries.push(
          new cd.TwinPropEntryT(key, cd.TwinPropValue.TwinPropFloatList, new cd.TwinPropFloatListT(val as number[])),
        );
      }
    }
  }
  return entries;
}

type TwinNodePayloadVal = cd.TwinSceneNodeT["payload"];

function asVec2List(value: unknown): cd.Vec2T[] {
  if (!Array.isArray(value)) return [];
  return value.map((item) => encodeVec2T(item));
}

function asVec3dList(value: unknown): cd.Vec3dT[] {
  if (!Array.isArray(value)) return [];
  return value.map((item) => {
    if (Array.isArray(item) && item.length === 2) {
      return new cd.Vec3dT(asNum(item[0], 0), asNum(item[1], 0), 0);
    }
    return encodeVec3dT(item);
  });
}

function clampWebMercatorLat(lat: number): number {
  if (!Number.isFinite(lat)) return 0;
  if (lat > 85.0) return 85.0;
  if (lat < -85.0) return -85.0;
  return lat;
}

function mapFaceCameraMode(v: unknown): cd.TwinFaceCameraMode {
  if (v === "always" || v === "all" || v === cd.TwinFaceCameraMode.Always) {
    return cd.TwinFaceCameraMode.Always;
  }
  if (
    v === "verticalOnly" ||
    v === "vertical_only" ||
    v === "y" ||
    v === cd.TwinFaceCameraMode.VerticalOnly
  ) {
    return cd.TwinFaceCameraMode.VerticalOnly;
  }
  return cd.TwinFaceCameraMode.None;
}

function mapEmitterShape(v: unknown): cd.TwinEmitterShape {
  if (typeof v === "number") {
    switch (v) {
      case cd.TwinEmitterShape.Box:
        return cd.TwinEmitterShape.Box;
      case cd.TwinEmitterShape.Cone:
        return cd.TwinEmitterShape.Cone;
      case cd.TwinEmitterShape.Cylinder:
        return cd.TwinEmitterShape.Cylinder;
      case cd.TwinEmitterShape.Hemisphere:
        return cd.TwinEmitterShape.Hemisphere;
      case cd.TwinEmitterShape.Sphere:
        return cd.TwinEmitterShape.Sphere;
      default:
        return cd.TwinEmitterShape.Point;
    }
  }
  switch (typeof v === "string" ? v.toLowerCase() : v) {
    case "box":
      return cd.TwinEmitterShape.Box;
    case "cone":
      return cd.TwinEmitterShape.Cone;
    case "cylinder":
      return cd.TwinEmitterShape.Cylinder;
    case "hemisphere":
      return cd.TwinEmitterShape.Hemisphere;
    case "sphere":
      return cd.TwinEmitterShape.Sphere;
    default:
      return cd.TwinEmitterShape.Point;
  }
}

function encodeFlattenZones(raw: unknown): cd.TwinTerrainFlattenZoneT[] {
  if (!Array.isArray(raw)) return [];
  return raw
    .filter((z): z is Record<string, unknown> => Boolean(z && typeof z === "object"))
    .map(
      (z) =>
        new cd.TwinTerrainFlattenZoneT(
          asStr(z.id),
          asStr(z.name),
          asVec3dList(z.polygon ?? z.points),
          asNum(propPick(z, "heightOffset", "height_offset"), 0),
        ),
    );
}

function parseMarkerLodDistance(raw: unknown, fallback: number): number {
  if (typeof raw === "number") {
    return Number.isFinite(raw) && raw >= 0 ? raw : fallback;
  }
  if (Array.isArray(raw)) {
    const picked = raw.length >= 2 ? raw[1] : raw.length === 1 ? raw[0] : undefined;
    if (picked !== undefined) {
      const n = typeof picked === "string" ? Number(picked) : picked;
      return asNum(n, fallback);
    }
    return fallback;
  }
  if (typeof raw === "string") {
    const matches = raw.match(/-?\d+(?:\.\d+)?/g);
    if (matches && matches.length >= 2) return asNum(Number(matches[1]), fallback);
    if (matches && matches.length === 1) return asNum(Number(matches[0]), fallback);
  }
  return fallback;
}

function buildNodePayload(
  kind: cd.TwinNodeKind,
  props: Record<string, unknown> | null,
  nodePos: [number, number, number] = [0, 0, 0],
): { payloadType: cd.TwinNodePayload; payload: TwinNodePayloadVal } {
  const p = props ?? {};
  switch (kind) {
    case cd.TwinNodeKind.TransformGroup: {
      const t = new cd.NodeTransformGroupPayloadT(
        asOptStr(propPick(p, "kitPieceType", "kit_piece_type")),
        asBool(p.collapsed, false),
      );
      return { payloadType: cd.TwinNodePayload.NodeTransformGroupPayload, payload: t };
    }
    case cd.TwinNodeKind.GltfModel: {
      const t = new cd.NodeGltfModelPayloadT(
        asStr(propPick(p, "modelUrl", "model_url") ?? propPick(p, "gltfUrl", "gltf_url")),
        asBool(propPick(p, "showSubElements", "show_sub_elements"), true),
        asBool(propPick(p, "clippingEnabled", "clipping_enabled"), false),
        encodeVec3T(propPick(p, "clippingNormal", "clipping_normal"), [0, 1, 0]),
        asNum(propPick(p, "clippingDistance", "clipping_distance"), 0),
        asStrList(propPick(p, "animationClips", "animation_clips")),
        asOptStr(propPick(p, "activeClip", "active_clip")),
      );
      return { payloadType: cd.TwinNodePayload.NodeGltfModelPayload, payload: t };
    }
    case cd.TwinNodeKind.Primitive: {
      const shapeStr = asStr(p.shape, "box").toLowerCase();
      let shape = cd.TwinPrimitiveShape.Box;
      if (shapeStr === "sphere") shape = cd.TwinPrimitiveShape.Sphere;
      else if (shapeStr === "plane") shape = cd.TwinPrimitiveShape.Plane;
      else if (shapeStr === "cylinder") shape = cd.TwinPrimitiveShape.Cylinder;
      else if (shapeStr === "cone") shape = cd.TwinPrimitiveShape.Cone;
      else if (shapeStr === "polygonplane" || shapeStr === "polygon_plane" || shapeStr === "polygon") {
        shape = cd.TwinPrimitiveShape.PolygonPlane;
      } else if (shapeStr === "curvedpatch" || shapeStr === "curved_patch") {
        shape = cd.TwinPrimitiveShape.CurvedPatch;
      }
      const t = new cd.NodePrimitivePayloadT(
        shape,
        asNum(p.radius, 0.5),
        asNum(propPick(p, "hemisphereRatio", "hemisphere_ratio"), 1),
        asNum(p.width, 1),
        asNum(p.height, 1),
        asNum(p.depth, 1),
        Math.max(1, Math.trunc(asNum(p.subdivisions, 16))),
        asVec2List(propPick(p, "polygonPoints", "polygon_points")),
        asBool(propPick(p, "useIndependentOrigin", "use_independent_origin"), false),
        asBool(propPick(p, "followPathRotation", "follow_path_rotation"), false),
        asBool(propPick(p, "receiveDecals", "receive_decals"), false),
        mapFaceCameraMode(propPick(p, "faceCamera", "face_camera")),
        asBool(propPick(p, "skipShallowWater", "skip_shallow_water"), false),
        asBool(propPick(p, "useVertexColors", "use_vertex_colors"), false),
        Math.trunc(asNum(propPick(p, "alphaIndex", "alpha_index"), 0)),
        asNum(propPick(p, "reflectionThickness", "reflection_thickness"), 10),
        asBool(propPick(p, "vrGround", "vr_ground"), false),
        asBool(propPick(p, "heatDistortion", "heat_distortion"), false),
        asBool(propPick(p, "isRoom", "is_room"), false),
        asOptStr(propPick(p, "clippingTargetId", "clipping_target_id")),
      );
      return { payloadType: cd.TwinNodePayload.NodePrimitivePayload, payload: t };
    }
    case cd.TwinNodeKind.InstancedMesh: {
      const rawInstances = Array.isArray(p.instances) ? p.instances : [];
      const instances = rawInstances
        .filter((item): item is Record<string, unknown> => Boolean(item && typeof item === "object"))
        .map((rec) => new cd.TwinTransform3dT(
          encodeVec3T(rec.position, [0, 0, 0]),
          encodeVec3T(propPick(rec, "rotationDeg", "rotation_deg"), [0, 0, 0]),
          encodeVec3T(rec.scale, [1, 1, 1]),
        ));
      const t = new cd.NodeInstancedMeshPayloadT(
        asStr(propPick(p, "sourceModelUrl", "source_model_url") ?? propPick(p, "modelUrl", "model_url")),
        instances,
        asNum(propPick(p, "lodDistance", "lod_distance"), 500),
      );
      return { payloadType: cd.TwinNodePayload.NodeInstancedMeshPayload, payload: t };
    }
    case cd.TwinNodeKind.ParametricLine: {
      const lineKindRaw = propPick(p, "lineKind", "line_kind");
      const lineKind =
        lineKindRaw === "dashed" || lineKindRaw === cd.TwinLineKind.Dashed
          ? cd.TwinLineKind.Dashed
          : lineKindRaw === "segmentGroup" ||
              lineKindRaw === "segment_group" ||
              lineKindRaw === cd.TwinLineKind.SegmentGroup
            ? cd.TwinLineKind.SegmentGroup
            : cd.TwinLineKind.Solid;
      const segments = Array.isArray(p.segments)
        ? p.segments
            .filter((sg): sg is Record<string, unknown> => Boolean(sg && typeof sg === "object"))
            .map((sg) => new cd.TwinLineSegmentT(encodeVec3T(sg.start), encodeVec3T(sg.end)))
        : [];
      const t = new cd.NodeParametricLinePayloadT(
        lineKind,
        asVec3List(p.points).map((pt) => new cd.Vec3T(pt[0], pt[1], pt[2])),
        segments,
        asStr(p.color, "#38bdf8"),
        asNum(p.width, 1),
        asNum(propPick(p, "dashSize", "dash_size"), 0.5),
        asNum(propPick(p, "gapSize", "gap_size"), 0.25),
      );
      return { payloadType: cd.TwinNodePayload.NodeParametricLinePayload, payload: t };
    }
    case cd.TwinNodeKind.GisImagery: {
      const provRaw = p.provider ?? propPick(p, "sourceType", "source_type");
      let prov = cd.TwinGisImageryProvider.UrlTemplate;
      if (typeof provRaw === "number") {
        prov = provRaw;
      } else {
        const provStr = asStr(provRaw, "urlTemplate").toLowerCase();
        if (provStr === "wmts") prov = cd.TwinGisImageryProvider.Wmts;
        else if (provStr === "arcgis") prov = cd.TwinGisImageryProvider.ArcGis;
        else if (provStr === "supermap") prov = cd.TwinGisImageryProvider.SuperMap;
        else if (provStr === "cesiumion" || provStr === "cesium_ion") prov = cd.TwinGisImageryProvider.CesiumIon;
        else if (provStr === "preset") prov = cd.TwinGisImageryProvider.Preset;
      }
      const proj =
        p.projection === "plateCarree" ||
        p.projection === "plate_carree" ||
        p.projection === cd.TwinGisProjection.PlateCarree
          ? cd.TwinGisProjection.PlateCarree
          : p.projection === "customLocal" ||
              p.projection === "custom_local" ||
              p.projection === cd.TwinGisProjection.CustomLocal
            ? cd.TwinGisProjection.CustomLocal
            : cd.TwinGisProjection.WebMercator;
      const bounds = asRecord(p.bounds);
      const rawSouth = asNum(propPick(p, "southDeg", "south_deg") ?? bounds?.south, -85);
      const rawNorth = asNum(propPick(p, "northDeg", "north_deg") ?? bounds?.north, 85);
      const southDeg = proj === cd.TwinGisProjection.WebMercator ? clampWebMercatorLat(rawSouth) : rawSouth;
      const northDeg = proj === cd.TwinGisProjection.WebMercator ? clampWebMercatorLat(rawNorth) : rawNorth;
      const t = new cd.NodeGisImageryPayloadT(
        prov,
        asOptStr(propPick(p, "presetId", "preset_id")),
        asOptStr(propPick(p, "urlTemplate", "url_template") ?? p.url),
        asOptStr(propPick(p, "wmtsLayer", "wmts_layer")),
        asOptStr(propPick(p, "wmtsStyle", "wmts_style")),
        asOptStr(propPick(p, "wmtsTileMatrixSet", "wmts_tile_matrix_set")),
        asOptStr(propPick(p, "assetId", "asset_id")),
        proj,
        Math.trunc(asNum(propPick(p, "maxLod", "max_lod"), 18)),
        Math.trunc(asNum(propPick(p, "level0TilesX", "level0_tiles_x"), 1)),
        Math.trunc(asNum(propPick(p, "level0TilesY", "level0_tiles_y"), 1)),
        asNum(propPick(p, "westDeg", "west_deg") ?? bounds?.west, -180),
        southDeg,
        asNum(propPick(p, "eastDeg", "east_deg") ?? bounds?.east, 180),
        northDeg,
        asNum(p.opacity, 1),
        asNum(p.brightness, 1),
        asNum(p.contrast, 1),
        asNum(p.hue, 0),
        asNum(p.saturation, 1),
        asBool(propPick(p, "isTestImagery", "is_test_imagery"), false),
      );
      return { payloadType: cd.TwinNodePayload.NodeGisImageryPayload, payload: t };
    }
    case cd.TwinNodeKind.GisTerrain: {
      const prov =
        p.provider === "arcgisTerrain" ||
        p.provider === "arcgis_terrain" ||
        p.provider === "arcgis" ||
        p.provider === cd.TwinGisTerrainProvider.ArcGisTerrain
          ? cd.TwinGisTerrainProvider.ArcGisTerrain
          : p.provider === "preset" || p.provider === cd.TwinGisTerrainProvider.Preset
            ? cd.TwinGisTerrainProvider.Preset
            : cd.TwinGisTerrainProvider.CesiumTerrain;
      const t = new cd.NodeGisTerrainPayloadT(
        prov,
        asOptStr(propPick(p, "presetId", "preset_id")),
        asOptStr(p.url),
        asOptStr(propPick(p, "assetId", "asset_id")),
        encodeFlattenZones(
          propPick(p, "flattenZones", "flatten_zones") ??
            propPick(p, "flattenPolygons", "flatten_polygons"),
        ),
      );
      return { payloadType: cd.TwinNodePayload.NodeGisTerrainPayload, payload: t };
    }
    case cd.TwinNodeKind.Tiles3d: {
      const colorRulesRaw = propPick(p, "colorRules", "color_rules");
      const colorRules = Array.isArray(colorRulesRaw)
        ? colorRulesRaw
            .filter((r): r is Record<string, unknown> => Boolean(r && typeof r === "object"))
            .map((r) => new cd.TwinTilesColorRuleT(asStr(r.expression), asStr(r.color, "#ffffff")))
        : [];
      const monomersCandidate = p.monomers ?? p.monomerizations;
      const monomersRaw = Array.isArray(monomersCandidate) ? monomersCandidate : [];
      const monomers = monomersRaw
        .filter((m): m is Record<string, unknown> => Boolean(m && typeof m === "object"))
        .map((mr) => new cd.TwinMonomerZoneT(
          asStr(mr.id),
          asStr(mr.name),
          asVec3dList(mr.polygon ?? mr.points),
          asStr(propPick(mr, "overlayColor", "overlay_color"), "#38bdf8"),
          asBool(mr.cull, false),
          asBool(mr.flatten, false),
          asNum(propPick(mr, "heightOffset", "height_offset"), 0),
          asBool(propPick(mr, "listenHover", "listen_hover"), true),
          asNum(propPick(mr, "cullPrecision", "cull_precision"), 1),
          asOptStr(propPick(mr, "popupPanelUid", "popup_panel_uid")),
        ));
      const t = new cd.NodeTiles3dPayloadT(
        asStr(propPick(p, "tilesetUrl", "tileset_url") ?? p.url),
        asNum(propPick(p, "lonOffset", "lon_offset"), 0),
        asNum(propPick(p, "latOffset", "lat_offset"), 0),
        asNum(propPick(p, "heightOffset", "height_offset"), 0),
        asNum(p.opacity, 1),
        asNum(p.exposure, 0.2),
        asBool(propPick(p, "independentLighting", "independent_lighting"), false),
        asNum(propPick(p, "envIntensity", "env_intensity"), 0.1),
        asNum(propPick(p, "sunIntensity", "sun_intensity"), 0.1),
        asNum(p.brightness, 0),
        asNum(p.contrast, 1),
        asNum(p.hue, 0),
        asNum(p.value, 1),
        asNum(p.saturation, 1),
        asBool(propPick(p, "skipLevels", "skip_levels"), false),
        asBool(propPick(p, "preferLeafTiles", "prefer_leaf_tiles"), false),
        asBool(propPick(p, "preloadHidden", "preload_hidden"), false),
        asNum(propPick(p, "imageRoughness", "image_roughness"), 16),
        Math.max(0, Math.trunc(asNum(propPick(p, "cacheMb", "cache_mb"), 512))),
        colorRules,
        monomers,
      );
      return { payloadType: cd.TwinNodePayload.NodeTiles3dPayload, payload: t };
    }
    case cd.TwinNodeKind.GisVector: {
      const fmt =
        p.format === "wfs" || p.format === cd.TwinGisVectorFormat.Wfs
          ? cd.TwinGisVectorFormat.Wfs
          : p.format === "mvt" || p.format === cd.TwinGisVectorFormat.Mvt
            ? cd.TwinGisVectorFormat.Mvt
            : p.format === "shapefile" || p.format === cd.TwinGisVectorFormat.Shapefile
              ? cd.TwinGisVectorFormat.Shapefile
              : cd.TwinGisVectorFormat.GeoJson;
      const t = new cd.NodeGisVectorPayloadT(
        fmt,
        asStr(p.url),
        asStr(propPick(p, "overlayColor", "overlay_color"), "#38bdf8"),
        asBool(p.clickable, true),
        asStr(propPick(p, "selectedColor", "selected_color"), "#facc15"),
        Math.trunc(asNum(propPick(p, "decimalPrecision", "decimal_precision"), 6)),
        asOptStr(
          propPick(p, "heightProperty", "height_property") ??
            propPick(p, "heightField", "height_field"),
        ),
        asBool(
          propPick(p, "showLabel", "show_label") ??
            propPick(p, "showLabels", "show_labels"),
          false,
        ),
        asOptStr(propPick(p, "labelTemplate", "label_template")),
        asBool(propPick(p, "disableDepthTest", "disable_depth_test"), false),
        asNum(propPick(p, "extrudeScale", "extrude_scale"), 1),
      );
      return { payloadType: cd.TwinNodePayload.NodeGisVectorPayload, payload: t };
    }
    case cd.TwinNodeKind.Water: {
      const wkStr = asStr(propPick(p, "waterKind", "water_kind"), "lake");
      let wk = cd.TwinWaterKind.Lake;
      if (wkStr === "ocean") wk = cd.TwinWaterKind.Ocean;
      else if (wkStr === "pool") wk = cd.TwinWaterKind.Pool;
      else if (wkStr === "river") wk = cd.TwinWaterKind.River;
      const waveRaw = propPick(p, "waveKind", "wave_kind") ?? propPick(p, "waveType", "wave_type");
      const t = new cd.NodeWaterBodyPayloadT(
        wk,
        waveRaw === "fft" || waveRaw === cd.TwinWaterWaveKind.Fft
          ? cd.TwinWaterWaveKind.Fft
          : cd.TwinWaterWaveKind.Gerstner,
        asNum(propPick(p, "sizeX", "size_x"), 50),
        asNum(propPick(p, "sizeZ", "size_z"), 50),
        Math.max(1, Math.trunc(asNum(p.subdivisions, 100))),
        asBool(propPick(p, "useCurve", "use_curve"), false),
        asVec3List(p.points).map((pt) => new cd.Vec3T(pt[0], pt[1], pt[2])),
        asNum(propPick(p, "widthRatio", "width_ratio"), 1),
        asNum(p.smoothness, 0.5),
        asBool(p.closed, false),
        asNum(propPick(p, "ssrThickness", "ssr_thickness"), 10),
      );
      return { payloadType: cd.TwinNodePayload.NodeWaterBodyPayload, payload: t };
    }
    case cd.TwinNodeKind.ShallowWater: {
      const outflowsCandidate = propPick(p, "outflowPoints", "outflow_points");
      const emitterRec = asRecord(p.emitter);
      const outflowsRaw = Array.isArray(outflowsCandidate)
        ? (outflowsCandidate as unknown[])
        : emitterRec
          ? [emitterRec]
          : [];
      const outflows = outflowsRaw
        .filter((o): o is Record<string, unknown> => Boolean(o && typeof o === "object"))
        .map((or) => new cd.TwinOutflowPointT(
          encodeVec3T(or.position, [0, 0, 0]),
          asNum(or.radius, 1),
          asNum(propPick(or, "flowRate", "flow_rate"), 1),
        ));
      const simWidth = asNum(propPick(p, "simWidth", "sim_width") ?? p.width, 64);
      const simLength = asNum(propPick(p, "simLength", "sim_length") ?? p.length, 64);
      const resolution = typeof p.resolution === "number" && Number.isFinite(p.resolution) && p.resolution > 0
        ? p.resolution
        : null;
      const precision =
        typeof p.precision === "number" && Number.isFinite(p.precision)
          ? p.precision
          : resolution !== null
            ? Math.min(20.0, Math.max(0.15, Math.abs(simWidth) / resolution))
            : 1;
      const t = new cd.NodeShallowWaterPayloadT(
        simWidth,
        simLength,
        precision,
        asNum(propPick(p, "updateSpeed", "update_speed") ?? p.speed, 5),
        asBool(p.running, true),
        asStr(propPick(p, "refractionColor", "refraction_color"), "#1e88e5"),
        asStr(propPick(p, "scatterColor", "scatter_color"), "#4fc3f7"),
        asNum(propPick(p, "maxTransparentDepth", "max_transparent_depth"), 12),
        asBool(propPick(p, "foamEnabled", "foam_enabled") ?? p.foam, true),
        outflows,
      );
      return { payloadType: cd.TwinNodePayload.NodeShallowWaterPayload, payload: t };
    }
    case cd.TwinNodeKind.Terrain: {
      const t = new cd.NodeTerrainPayloadT(
        asNum(p.width, 100),
        asNum(p.height, 100),
        Math.max(1, Math.trunc(asNum(p.subdivisions, 100))),
        asOptStr(propPick(p, "heightmapUrl", "heightmap_url")),
        encodeFlattenZones(
          propPick(p, "flattenZones", "flatten_zones") ??
            propPick(p, "flattenPolygons", "flatten_polygons"),
        ),
      );
      return { payloadType: cd.TwinNodePayload.NodeTerrainPayload, payload: t };
    }
    case cd.TwinNodeKind.VegetationBrush: {
      const instances = Array.isArray(p.instances)
        ? p.instances
            .filter((i): i is Record<string, unknown> => Boolean(i && typeof i === "object"))
            .map((i) => new cd.TwinVegetationInstanceT(
              encodeVec3T(i.position, [0, 0, 0]),
              asNum(propPick(i, "rotationYDeg", "rotation_y_deg"), 0),
              asNum(i.scale, 1),
              asStr(propPick(i, "modelUrl", "model_url")),
            ))
        : [];
      const t = new cd.NodeVegetationBrushPayloadT(
        asNum(propPick(p, "brushRadius", "brush_radius"), 5),
        asNum(p.density, 1),
        asNum(propPick(p, "sizeMin", "size_min"), 0.8),
        asNum(propPick(p, "sizeMax", "size_max"), 1.2),
        asNum(propPick(p, "rotMinDeg", "rot_min_deg"), 0),
        asNum(propPick(p, "rotMaxDeg", "rot_max_deg"), 360),
        asNum(propPick(p, "lodDistance", "lod_distance"), 200),
        asNum(propPick(p, "cullDistance", "cull_distance"), 500),
        instances,
      );
      return { payloadType: cd.TwinNodePayload.NodeVegetationBrushPayload, payload: t };
    }
    case cd.TwinNodeKind.MaterialBrush: {
      const strokes = Array.isArray(p.strokes)
        ? p.strokes
            .filter((st): st is Record<string, unknown> => Boolean(st && typeof st === "object"))
            .map((st) => new cd.TwinBrushStrokeT(
              asVec3List(st.points).map((pt) => new cd.Vec3T(pt[0], pt[1], pt[2])),
              asNum(st.radius, 2),
              asNum(st.strength, 1),
            ))
        : [];
      const t = new cd.NodeMaterialBrushPayloadT(
        asNum(propPick(p, "brushRadius", "brush_radius"), 2),
        asOptStr(propPick(p, "targetMaterialId", "target_material_id")),
        strokes,
      );
      return { payloadType: cd.TwinNodePayload.NodeMaterialBrushPayload, payload: t };
    }
    case cd.TwinNodeKind.Marker: {
      const autoSelRaw = propPick(p, "autoSelect", "auto_select") ?? p["auto-select-way"];
      const distanceAllowed =
        propPick(p, "distanceEnable", "distance_enable") !== false && p["distance-enable"] !== false;
      const autoSel =
        autoSelRaw === "carousel" || autoSelRaw === cd.TwinAutoSelectMode.Carousel
          ? cd.TwinAutoSelectMode.Carousel
          : (autoSelRaw === "distance" || autoSelRaw === cd.TwinAutoSelectMode.Distance) &&
              distanceAllowed
            ? cd.TwinAutoSelectMode.Distance
            : autoSelRaw === undefined &&
                (propPick(p, "distanceEnable", "distance_enable") === true ||
                  p["distance-enable"] === true)
              ? cd.TwinAutoSelectMode.Distance
              : cd.TwinAutoSelectMode.None;
      const states = Array.isArray(p.states)
        ? p.states
            .filter((st): st is Record<string, unknown> => Boolean(st && typeof st === "object"))
            .map((st) => new cd.TwinMarkerStateT(
              asStr(propPick(st, "stateId", "state_id"), "default"),
              asStr(st.label),
              Math.trunc(asNum(propPick(st, "bodyKind", "body_kind"), 0)),
              asOptStr(propPick(st, "bodyUrl", "body_url")),
              asStr(propPick(st, "textColor", "text_color"), "#ffffff"),
              asNum(propPick(st, "textSize", "text_size"), 14),
            ))
        : [];
      const rawItems = Array.isArray(p.items) ? p.items : Array.isArray(p.records) ? p.records : [];
      const items = rawItems
        .filter((it): it is Record<string, unknown> => Boolean(it && typeof it === "object"))
        .map((ir) => {
          const useGeo = ir.lon !== undefined && ir.lat !== undefined;
          return new cd.TwinMarkerItemT(
            asStr(ir.key ?? ir.id),
            asStr(ir.name),
            encodeVec3T(ir.position, [0, 0, 0]),
            useGeo
              ? new cd.Vec3dT(asNum(ir.lon, 0), asNum(ir.lat, 0), asNum(ir.alt, 0))
              : encodeVec3dT(propPick(ir, "lonLatAlt", "lon_lat_alt"), [0, 0, 0]),
            asBool(propPick(ir, "useGeo", "use_geo"), useGeo),
            asStr(propPick(ir, "stateId", "state_id") ?? ir.status, "default"),
            asOptStr(propPick(ir, "popupPanelUid", "popup_panel_uid")),
          );
        });
      const lodDistanceRaw = propPick(p, "lodDistance", "lod_distance");
      const lodDistance =
        p["mark-lod-check"] === false && lodDistanceRaw === undefined
          ? 0
          : parseMarkerLodDistance(lodDistanceRaw ?? p["mark-display-diatance-range"], 5000);
      const t = new cd.NodeMarkerPayloadT(
        asStr(propPick(p, "markerKey", "marker_key")),
        asBool(propPick(p, "simultaneousSelect", "simultaneous_select") ?? p["coexist-active"], false),
        asBool(propPick(p, "clickToDeselect", "click_to_deselect") ?? p["cancel-click-enable"], true),
        asBool(
          propPick(p, "hideUnselectedOnSelect", "hide_unselected_on_select") ??
            p["hide-others-when-select"],
          false,
        ),
        asBool(propPick(p, "positionTween", "position_tween") ?? p["position-tween"], true),
        autoSel,
        asNum(
          propPick(p, "carouselIntervalSec", "carousel_interval_sec") ??
            p["carousel-duration"] ??
            p["mark-panel-carousel-time"],
          5,
        ),
        asBool(propPick(p, "disableLighting", "disable_lighting"), false),
        asBool(propPick(p, "selfLit", "self_lit"), false),
        lodDistance,
        states,
        items,
      );
      return { payloadType: cd.TwinNodePayload.NodeMarkerPayload, payload: t };
    }
    case cd.TwinNodeKind.Flyline: {
      const rawPairs = Array.isArray(p.pairs) ? p.pairs : [];
      const pairs = rawPairs
        .filter((pair): pair is Record<string, unknown> => Boolean(pair && typeof pair === "object"))
        .map((pr) => new cd.TwinFlylinePairT(
          asStr(pr.id),
          encodeVec3T(pr.start, [0, 0, 0]),
          encodeVec3T(pr.end, [10, 0, 10]),
          encodeVec3dT(propPick(pr, "startGeo", "start_geo"), [0, 0, 0]),
          encodeVec3dT(propPick(pr, "endGeo", "end_geo"), [0, 0, 0]),
          asBool(propPick(pr, "useGeo", "use_geo"), false),
          asNum(pr.speed, 1),
          asNum(pr.curvature ?? p.curvature, 0.35),
        ));
      if (pairs.length === 0 && Array.isArray(p.from) && Array.isArray(p.to)) {
        const fromArr: [number, number, number] = [
          asNum(p.from[0], 0),
          asNum(p.from[1], 0),
          asNum(p.from[2], 0),
        ];
        const toArr: [number, number, number] = [
          asNum(p.to[0], 10),
          asNum(p.to[1], 0),
          asNum(p.to[2], 10),
        ];
        const isGeodetic =
          asBool(propPick(p, "useGeo", "use_geo"), false) ||
          (Math.abs(fromArr[0]) <= 180 &&
            Math.abs(fromArr[1]) <= 90 &&
            Math.abs(toArr[0]) <= 180 &&
            Math.abs(toArr[1]) <= 90 &&
            (Math.abs(fromArr[0]) >= 60 || Math.abs(toArr[0]) >= 60) &&
            Math.abs(toArr[0] - fromArr[0]) < 2.0 &&
            Math.abs(toArr[1] - fromArr[1]) < 2.0);
        pairs.push(
          new cd.TwinFlylinePairT(
            "pair-0",
            isGeodetic ? new cd.Vec3T(0, 0, 0) : new cd.Vec3T(fromArr[0], fromArr[1], fromArr[2]),
            isGeodetic ? new cd.Vec3T(10, 0, 10) : new cd.Vec3T(toArr[0], toArr[1], toArr[2]),
            isGeodetic ? new cd.Vec3dT(fromArr[0], fromArr[1], fromArr[2]) : new cd.Vec3dT(0, 0, 0),
            isGeodetic ? new cd.Vec3dT(toArr[0], toArr[1], toArr[2]) : new cd.Vec3dT(0, 0, 0),
            isGeodetic,
            asNum(p.speed, 1),
            asNum(p.curvature, 0.35),
          ),
        );
      }
      const t = new cd.NodeFlylinePayloadT(
        pairs,
        asBool(p.straight, false),
        asNum(p.thickness, 0.1),
        asNum(propPick(p, "yOffset", "y_offset"), 0),
        asOptStr(propPick(p, "baseTextureUrl", "base_texture_url")),
        asOptStr(propPick(p, "emissiveTextureUrl", "emissive_texture_url")),
        asNum(propPick(p, "uvSpeed", "uv_speed") ?? p.speed, 1),
      );
      return { payloadType: cd.TwinNodePayload.NodeFlylinePayload, payload: t };
    }
    case cd.TwinNodeKind.Fence: {
      const t = new cd.NodeFencePayloadT(
        asVec3List(p.points).map((pt) => new cd.Vec3T(pt[0], pt[1], pt[2])),
        asBool(p.straight, false),
        asNum(p.height, 4),
        asNum(propPick(p, "yOffset", "y_offset"), 0),
        asOptStr(propPick(p, "baseTextureUrl", "base_texture_url")),
        asOptStr(propPick(p, "emissiveTextureUrl", "emissive_texture_url")),
        asNum(propPick(p, "uvSpeed", "uv_speed"), 1),
        asBool(propPick(p, "hasPipe", "has_pipe"), false),
        asNum(propPick(p, "pipeRadius", "pipe_radius"), 0.15),
      );
      return { payloadType: cd.TwinNodePayload.NodeFencePayload, payload: t };
    }
    case cd.TwinNodeKind.Pipeline: {
      const t = new cd.NodePipelinePayloadT(
        asVec3List(p.points).map((pt) => new cd.Vec3T(pt[0], pt[1], pt[2])),
        asNum(p.radius, 1.5),
        encodeVec3T(p.offset, [0, 0, 0]),
        asNum(propPick(p, "lodDistance", "lod_distance"), 10000),
        asBool(propPick(p, "connectSegments", "connect_segments"), true),
        asOptStr(propPick(p, "baseTextureUrl", "base_texture_url")),
        asOptStr(propPick(p, "alphaTextureUrl", "alpha_texture_url")),
        asOptStr(propPick(p, "emissiveTextureUrl", "emissive_texture_url")),
        asOptStr(propPick(p, "roughMetalTextureUrl", "rough_metal_texture_url")),
        asNum(propPick(p, "uvSpeed", "uv_speed"), 1),
      );
      return { payloadType: cd.TwinNodePayload.NodePipelinePayload, payload: t };
    }
    case cd.TwinNodeKind.Streamer: {
      const t = new cd.NodeStreamerPayloadT(
        asVec3List(p.points).map((pt) => new cd.Vec3T(pt[0], pt[1], pt[2])),
        asNum(p.width, 2),
        encodeVec3T(p.offset, [0, 0, 0]),
        asNum(p.smoothness, 1),
        asNum(p.speed, 100),
        p.direction === "reverse" ? cd.TwinStreamerDirection.Reverse : cd.TwinStreamerDirection.Forward,
        asOptStr(propPick(p, "textureUrl", "texture_url")),
        asStrList(propPick(p, "gradientColors", "gradient_colors")),
        asNum(propPick(p, "emissiveIntensity", "emissive_intensity"), 1),
      );
      return { payloadType: cd.TwinNodePayload.NodeStreamerPayload, payload: t };
    }
    case cd.TwinNodeKind.Polygon: {
      const t = new cd.NodePolygonPayloadT(
        asVec3List(p.points).map((pt) => new cd.Vec3T(pt[0], pt[1], pt[2])),
        asBool(p.curved, false),
        asNum(p.thickness, 0.2),
        asStr(p.color, "#38bdf8"),
        asOptStr(propPick(p, "textureUrl", "texture_url")),
      );
      return { payloadType: cd.TwinNodePayload.NodePolygonPayload, payload: t };
    }
    case cd.TwinNodeKind.Heatmap: {
      const rawPoints = Array.isArray(p.points) ? p.points : [];
      const points = rawPoints
        .filter((pt): pt is Record<string, unknown> => Boolean(pt && typeof pt === "object"))
        .map((pr) => {
          const useGeo = pr.lon !== undefined && pr.lat !== undefined;
          return new cd.TwinHeatmapPointT(
            encodeVec3T(pr.position, [0, 0, 0]),
            useGeo
              ? new cd.Vec3dT(asNum(pr.lon, 0), asNum(pr.lat, 0), asNum(pr.alt, 0))
              : encodeVec3dT(propPick(pr, "lonLatAlt", "lon_lat_alt"), [0, 0, 0]),
            asBool(propPick(pr, "useGeo", "use_geo"), useGeo),
            asNum(pr.value, 0),
          );
        });
      const heatmapModeRaw = p.mode ?? propPick(p, "renderMode", "render_mode");
      const t = new cd.NodeHeatmapPayloadT(
        heatmapModeRaw === "bar3d" || heatmapModeRaw === cd.TwinHeatmapMode.Bar3d
          ? cd.TwinHeatmapMode.Bar3d
          : cd.TwinHeatmapMode.Heatmap,
        asNum(p.radius, 10),
        asNum(p.intensity, 1),
        asNum(p.precision, 1),
        asStrList(propPick(p, "gradientColors", "gradient_colors")),
        asNum(propPick(p, "maxThreshold", "max_threshold"), 100),
        asNum(propPick(p, "maxHeight", "max_height"), 10),
        asBool(p.wireframe, false),
        Math.trunc(asNum(propPick(p, "alphaIndex", "alpha_index"), 0)),
        mapAlphaBlendMode(propPick(p, "alphaMode", "alpha_mode")),
        points,
      );
      return { payloadType: cd.TwinNodePayload.NodeHeatmapPayload, payload: t };
    }
    case cd.TwinNodeKind.VideoFusion: {
      const poseRec = asRecord(propPick(p, "cameraPose", "camera_pose"));
      const hasTarget = Array.isArray(p.target) && p.target.length >= 3;
      const pose = poseRec
        ? new cd.CameraPoseT(encodeVec3T(poseRec.position, [11, 8.5, 13]), encodeVec3T(poseRec.target, [0, 0, 0]))
        : hasTarget
          ? new cd.CameraPoseT(new cd.Vec3T(nodePos[0], nodePos[1], nodePos[2]), encodeVec3T(p.target, [0, 0, 0]))
          : null;
      const targetIdsRaw = propPick(p, "targetNodeIds", "target_node_ids");
      const singleTargetId = asOptStr(propPick(p, "targetId", "target_id"));
      const affectTargetsRaw = p["affect-targets"];
      const targetNodeIds = Array.isArray(targetIdsRaw)
        ? asStrList(targetIdsRaw)
        : singleTargetId
          ? [singleTargetId]
          : Array.isArray(affectTargetsRaw)
            ? asStrList(affectTargetsRaw)
            : typeof affectTargetsRaw === "string" && affectTargetsRaw.trim().length > 0
              ? affectTargetsRaw
                  .split(",")
                  .map((id) => id.trim())
                  .filter(Boolean)
              : [];
      const fusionKindRaw = p.kind ?? p.mode;
      const t = new cd.NodeVideoFusionPayloadT(
        fusionKindRaw === "plane" || fusionKindRaw === cd.TwinVideoFusionKind.Plane
          ? cd.TwinVideoFusionKind.Plane
          : cd.TwinVideoFusionKind.Projection,
        targetNodeIds,
        asNum(p.fov, 45),
        encodeVec2T(p.size, [16, 9]),
        asNum(p.near, 0.5),
        asNum(p.far, 200),
        asNum(propPick(p, "depthBias", "depth_bias"), 0.001),
        asStr(propPick(p, "videoUrl", "video_url")),
        asNum(p.alpha, 1),
        asOptStr(propPick(p, "alphaMapUrl", "alpha_map_url")),
        pose,
      );
      return { payloadType: cd.TwinNodePayload.NodeVideoFusionPayload, payload: t };
    }
    case cd.TwinNodeKind.MilitaryPlot: {
      const t = new cd.NodeMilitaryPlotPayloadT(
        asStr(propPick(p, "symbolKind", "symbol_kind"), "arrow"),
        asVec3List(p.points).map((pt) => new cd.Vec3T(pt[0], pt[1], pt[2])),
        asStr(p.color, "#f87171"),
        asStr(propPick(p, "fillColor", "fill_color"), "#fca5a5"),
        asNum(propPick(p, "strokeWidth", "stroke_width"), 2),
        asBool(p.animated, false),
      );
      return { payloadType: cd.TwinNodePayload.NodeMilitaryPlotPayload, payload: t };
    }
    case cd.TwinNodeKind.PathAnimation: {
      const trailRaw = propPick(p, "trailKind", "trail_kind") ?? p.trail;
      const t = new cd.NodePathAnimationPayloadT(
        asStr(
          propPick(p, "targetNodeId", "target_node_id") ??
            propPick(p, "targetId", "target_id"),
        ),
        asVec3List(p.waypoints).map((pt) => new cd.Vec3T(pt[0], pt[1], pt[2])),
        trailRaw === "plane" || trailRaw === cd.TwinPathTrailKind.Plane
          ? cd.TwinPathTrailKind.Plane
          : cd.TwinPathTrailKind.Pipe,
        asNum(propPick(p, "trailSize", "trail_size"), 1),
        asOptStr(propPick(p, "passedTextureUrl", "passed_texture_url")),
        asOptStr(propPick(p, "unpassedTextureUrl", "unpassed_texture_url")),
        asBool(p.playing, true),
        asBool(propPick(p, "loopAnim", "loop_anim") ?? p.loop, true),
        asNum(p.speed, 1),
        asNum(propPick(p, "startFrame", "start_frame"), 0),
        asNum(propPick(p, "endFrame", "end_frame"), 5305),
      );
      return { payloadType: cd.TwinNodePayload.NodePathAnimationPayload, payload: t };
    }
    case cd.TwinNodeKind.LayerAnimation: {
      const easingRaw = p.easing;
      const easing =
        easingRaw === "none" || easingRaw === cd.TwinEasingKind.None
          ? cd.TwinEasingKind.None
          : easingRaw === "expIn" || easingRaw === "exp_in" || easingRaw === cd.TwinEasingKind.ExpIn
            ? cd.TwinEasingKind.ExpIn
            : easingRaw === "expInOut" ||
                easingRaw === "exp_in_out" ||
                easingRaw === cd.TwinEasingKind.ExpInOut
              ? cd.TwinEasingKind.ExpInOut
              : cd.TwinEasingKind.ExpOut;
      const selectModeRaw = propPick(p, "selectMode", "select_mode") ?? p.mode;
      const targetBldg =
        propPick(p, "targetBuildingId", "target_building_id") ??
        propPick(p, "targetGroupId", "target_group_id") ??
        propPick(p, "targetId", "target_id");
      const t = new cd.NodeLayerAnimationPayloadT(
        asStr(targetBldg),
        asNum(propPick(p, "expandSpeed", "expand_speed"), 1),
        asNum(propPick(p, "collapseSpeed", "collapse_speed"), 1),
        asNum(propPick(p, "expandDistance", "expand_distance"), 3),
        selectModeRaw === "drawerPull" ||
        selectModeRaw === "drawer_pull" ||
        selectModeRaw === cd.TwinLayerSelectAnimMode.DrawerPull
          ? cd.TwinLayerSelectAnimMode.DrawerPull
          : cd.TwinLayerSelectAnimMode.VerticalLift,
        asNum(propPick(p, "selectSpeed", "select_speed"), 5),
        asNum(propPick(p, "resetSpeed", "reset_speed"), 5),
        easing,
        asNum(
          propPick(p, "selectDistance", "select_distance") ??
            propPick(p, "liftHeight", "lift_height"),
          5,
        ),
      );
      return { payloadType: cd.TwinNodePayload.NodeLayerAnimationPayload, payload: t };
    }
    case cd.TwinNodeKind.ExplodeAnimation: {
      const t = new cd.NodeExplodeAnimationPayloadT(
        asStr(propPick(p, "targetGroupId", "target_group_id")),
        asNum(propPick(p, "explodeSpeed", "explode_speed"), 5),
        asNum(propPick(p, "gatherSpeed", "gather_speed"), 5),
        asNum(propPick(p, "distanceFactor", "distance_factor"), 1),
      );
      return { payloadType: cd.TwinNodePayload.NodeExplodeAnimationPayload, payload: t };
    }
    case cd.TwinNodeKind.CarouselAnimation: {
      const t = new cd.NodeCarouselAnimationPayloadT(
        asStrList(propPick(p, "targetNodeIds", "target_node_ids")),
        asNum(propPick(p, "intervalSec", "interval_sec"), 3),
        asNum(propPick(p, "durationSec", "duration_sec"), 1),
        asBool(propPick(p, "loopAnim", "loop_anim") ?? p.loop, true),
        asBool(p.playing, true),
      );
      return { payloadType: cd.TwinNodePayload.NodeCarouselAnimationPayload, payload: t };
    }
    case cd.TwinNodeKind.ParticleSystem: {
      const t = new cd.NodeParticleSystemPayloadT(
        asBool(propPick(p, "useGpu", "use_gpu"), true),
        Math.max(1, Math.trunc(asNum(p.capacity, 1000))),
        asOptStr(propPick(p, "textureUrl", "texture_url")),
        asNum(propPick(p, "updateSpeed", "update_speed"), 0.01),
        encodeVec3T(p.gravity, [0, -9.8, 0]),
        mapAlphaBlendMode(propPick(p, "blendMode", "blend_mode")),
        mapEmitterShape(propPick(p, "emitterShape", "emitter_shape") ?? p.emitter),
        Math.max(0, Math.trunc(asNum(propPick(p, "emitRate", "emit_rate"), 50))),
        asNum(propPick(p, "minPower", "min_power"), 1),
        asNum(propPick(p, "maxPower", "max_power"), 3),
        asNum(propPick(p, "minSize", "min_size"), 0.1),
        asNum(propPick(p, "maxSize", "max_size"), 0.5),
        asNum(propPick(p, "minLife", "min_life"), 0.5),
        asNum(propPick(p, "maxLife", "max_life"), 2),
        asStr(propPick(p, "colorStart", "color_start"), "#ffab40"),
        asStr(propPick(p, "colorEnd", "color_end"), "#ff3d00"),
        asBool(propPick(p, "fluidRender", "fluid_render"), false),
      );
      return { payloadType: cd.TwinNodePayload.NodeParticleSystemPayload, payload: t };
    }
    case cd.TwinNodeKind.SpotLight: {
      let dirVec = encodeVec3T(p.direction, [0, -1, 0]);
      if (p.direction === undefined && Array.isArray(p.target) && p.target.length >= 3) {
        const tgt = asVec3(p.target, [0, 0, 0]);
        const dx = tgt[0] - nodePos[0];
        const dy = tgt[1] - nodePos[1];
        const dz = tgt[2] - nodePos[2];
        const len = Math.hypot(dx, dy, dz);
        if (len > 1e-6) {
          dirVec = new cd.Vec3T(dx / len, dy / len, dz / len);
        }
      }
      const godRayRaw = propPick(p, "volumetricGodRay", "volumetric_god_ray") ?? p.tyndall;
      const volumetricGodRay =
        typeof godRayRaw === "boolean"
          ? godRayRaw
          : typeof godRayRaw === "number"
            ? godRayRaw > 0
            : false;
      const t = new cd.NodeSpotLightPayloadT(
        asBool(p.enabled, true),
        asBool(propPick(p, "nightOnly", "night_only"), false),
        asNum(p.intensity, 10),
        volumetricGodRay,
        asNum(propPick(p, "shadowStrength", "shadow_strength"), 1),
        asStr(p.color, "#ffffff"),
        asNum(propPick(p, "rangeM", "range_m") ?? p.range, 50),
        asNum(propPick(p, "lightRadius", "light_radius"), 0.5),
        asNum(propPick(p, "coneRadius", "cone_radius"), 10),
        dirVec,
      );
      return { payloadType: cd.TwinNodePayload.NodeSpotLightPayload, payload: t };
    }
    case cd.TwinNodeKind.PointLight: {
      const t = new cd.NodePointLightPayloadT(
        asBool(p.enabled, true),
        asBool(propPick(p, "nightOnly", "night_only"), false),
        asNum(p.intensity, 10),
        asBool(propPick(p, "volumetricGodRay", "volumetric_god_ray"), false),
        asNum(propPick(p, "shadowStrength", "shadow_strength"), 1),
        asStr(p.color, "#ffffff"),
        asNum(propPick(p, "rangeM", "range_m"), 30),
      );
      return { payloadType: cd.TwinNodePayload.NodePointLightPayload, payload: t };
    }
    case cd.TwinNodeKind.VolumetricCloud: {
      const t = new cd.NodeVolumetricCloudPayloadT(
        asBool(p.enabled, true),
        asNum(propPick(p, "cloudSpeed", "cloud_speed") ?? p["cloud-speed"], 0.5),
        asNum(propPick(p, "cloudDensity", "cloud_density") ?? p["cloud-density"], 1.0),
        asNum(propPick(p, "cloudScale", "cloud_scale") ?? p["cloud-scale"], 3.0),
        asStr(propPick(p, "cloudColor", "cloud_color") ?? p["cloud-color"], "#8fbbff66"),
      );
      return { payloadType: cd.TwinNodePayload.NodeVolumetricCloudPayload, payload: t };
    }
    case cd.TwinNodeKind.Panorama: {
      const t = new cd.NodePanoramaPayloadT(
        asBool(propPick(p, "enabled", "enable"), true),
        asStr(propPick(p, "textureMode", "texture_mode") ?? p["panorama-texture-type"], "single"),
        asStr(propPick(p, "mediaType", "media_type") ?? p["panorama-type-video"], "image"),
        asStr(propPick(p, "presetId", "preset_id") ?? p.preset, "clear"),
        asOptStr(propPick(p, "textureUrl", "texture_url") ?? p["panorama-texture"]),
        asOptStr(propPick(p, "videoUrl", "video_url") ?? p["panorama-texture-video"]),
        asOptStr(propPick(p, "cubePx", "cube_px") ?? p.px),
        asOptStr(propPick(p, "cubePy", "cube_py") ?? p.py),
        asOptStr(propPick(p, "cubePz", "cube_pz") ?? p.pz),
        asOptStr(propPick(p, "cubeNx", "cube_nx") ?? p.nx),
        asOptStr(propPick(p, "cubeNy", "cube_ny") ?? p.ny),
        asOptStr(propPick(p, "cubeNz", "cube_nz") ?? p.nz),
        asStr(propPick(p, "panoramaColor", "panorama_color") ?? p["panorama-color"], "#ffffffff"),
        asStr(propPick(p, "skyboxColor", "skybox_color") ?? p["skybox-color"], "#000000"),
        asNum(propPick(p, "intensity", "intensity") ?? p["panorama-texture-intensity"], 1.0),
        asOptStr(propPick(p, "followCameraId", "follow_camera_id") ?? p["follow-camera"]),
        asBool(propPick(p, "allowPick", "allow_pick") ?? p["allow-pick"], true),
      );
      return { payloadType: cd.TwinNodePayload.NodePanoramaPayload, payload: t };
    }
    default:
      throw new Error(`Unsupported or out-of-range TwinNodeKind in buildNodePayload: ${String(kind)}`);
  }
}

export function encodeTwinSceneDocumentT(doc: TwinSceneDocumentInput): cd.TwinSceneDocumentT {
  const ss = asRecord(doc.sceneSettings) ?? {};
  const wo = asRecord(propPick(ss, "worldOrigin", "world_origin")) ?? {};
  const dn = asRecord(propPick(ss, "dayNight", "day_night")) ?? {};
  const l3 = asRecord(ss.light3d) ?? {};
  const q = asRecord(ss.quality) ?? {};
  const pp = asRecord(propPick(ss, "postProcess", "post_process")) ?? {};
  const vig = asRecord(pp.vignette) ?? {};
  const dith = asRecord(pp.dithering) ?? {};
  const cg = asRecord(propPick(pp, "colorGrading", "color_grading")) ?? {};
  const exp = asRecord(pp.exposure) ?? {};
  const bl = asRecord(pp.bloom) ?? {};
  const gl = asRecord(pp.glow) ?? {};
  const ssr = asRecord(pp.ssr) ?? {};
  const ao = asRecord(pp.ao) ?? {};
  const mb = asRecord(propPick(pp, "motionBlur", "motion_blur")) ?? {};
  const dof = asRecord(pp.dof) ?? {};
  const hd = asRecord(propPick(pp, "heatDistortion", "heat_distortion")) ?? {};
  const comp = asRecord(ss.compass) ?? {};
  const gr = asRecord(ss.grid) ?? {};

  const presetsRaw = Array.isArray(wo.presets) ? wo.presets : [];
  const woPresets = presetsRaw.map((item) => {
    const pr = asRecord(item) ?? {};
    return new cd.TwinWorldOriginPresetT(
      asOptStr(pr.name) ?? "preset",
      asNum(pr.lon, 120),
      asNum(pr.lat, 30.28),
      asNum(pr.alt, 0),
    );
  });
  const activePresetRaw = propPick(wo, "activePresetIndex", "active_preset_index");

  const worldOriginT = new cd.TwinWorldOriginSettingsT(
    asBool(wo.adaptive, false),
    asNum(wo.lon, 120),
    asNum(wo.lat, 30.28),
    asNum(wo.alt, 0),
    typeof activePresetRaw === "number",
    typeof activePresetRaw === "number" ? activePresetRaw : 0,
    woPresets,
  );

  const dayNightT = new cd.TwinDayNightSettingsT(
    mapDayNightMode(dn.mode),
    asNum(dn.hour, 12),
    asNum(propPick(dn, "cycleMinutes", "cycle_minutes"), 10),
    asNum(dn.timezone, 8),
  );

  const light3dT = new cd.TwinLight3dSettingsT(
    mapLight3dMode(l3.mode),
    asNum(propPick(l3, "minGpuScore", "min_gpu_score"), 50),
    BigInt(Math.trunc(asNum(propPick(l3, "cacheBytes", "cache_bytes"), 0))),
  );

  const qualityT = new cd.TwinRenderQualitySettingsT(
    mapAaMode(q.aa),
    asNum(propPick(q, "msaaSamples", "msaa_samples"), 4),
    mapResolutionMode(propPick(q, "resolutionMode", "resolution_mode")),
    asNum(propPick(q, "resolutionScale", "resolution_scale"), 1),
    asBool(propPick(q, "highPosPrecision", "high_pos_precision"), false),
    asBool(propPick(q, "highColorPrecision", "high_color_precision"), false),
    asBool(propPick(q, "disablePrepass", "disable_prepass"), false),
    asBool(propPick(q, "preloadSsr", "preload_ssr"), false),
    asBool(propPick(q, "preloadVolumetricLight", "preload_volumetric_light"), false),
    asBool(propPick(q, "preloadAo", "preload_ao"), false),
    asBool(propPick(q, "preloadContactShadow", "preload_contact_shadow"), false),
    asOptStr(propPick(q, "warmupFile", "warmup_file")),
  );

  const postProcessT = new cd.TwinPostProcessSettingsT(
    asNum(pp.contrast, 1),
    asNum(pp.saturation, 0),
    asNum(pp.hue, 0),
    asNum(propPick(pp, "hueIntensity", "hue_intensity"), 0),
    asNum(pp.brightness, 0),
    mapToneMappingKind(propPick(pp, "toneMapping", "tone_mapping")),
    new cd.TwinVignetteSettingsT(asBool(vig.enabled, false), asNum(vig.weight, 0.35), asOptStr(vig.color)),
    new cd.TwinDitheringSettingsT(asBool(dith.enabled, false), asNum(dith.intensity, 0.5)),
    new cd.TwinColorGradingSettingsT(
      asBool(cg.enabled, false),
      asOptStr(propPick(cg, "lutUrl", "lut_url")),
      asNum(cg.intensity, 1),
    ),
    new cd.TwinExposureSettingsT(
      mapExposureMode(exp.mode),
      asNum(exp.value, 1),
      asNum(exp.compensation, 0),
      asNum(propPick(exp, "speedUp", "speed_up"), 3),
      asNum(propPick(exp, "speedDown", "speed_down"), 1),
      asNum(propPick(exp, "lowPercent", "low_percent"), 10),
      asNum(propPick(exp, "highPercent", "high_percent"), 90),
    ),
    new cd.TwinBloomSettingsT(
      asBool(bl.enabled, false),
      asNum(bl.weight, 0.25),
      asNum(propPick(bl, "textureRatio", "texture_ratio"), 0.5),
      asNum(bl.kernel, 64),
      asOptStr(bl.tint),
    ),
    new cd.TwinGlowSettingsT(
      asBool(gl.enabled, false),
      asNum(gl.intensity, 0.5),
      asNum(propPick(gl, "mainTextureRatio", "main_texture_ratio"), 0.5),
    ),
    new cd.TwinSsrSettingsT(
      asBool(ssr.enabled, false),
      asNum(ssr.strength, 1),
      asNum(ssr.attenuation, 0.2),
      asNum(propPick(ssr, "blurStrength", "blur_strength"), 0.02),
      asBool(propPick(ssr, "highPrecisionEdge", "high_precision_edge"), false),
    ),
    new cd.TwinAoSettingsT(
      asBool(ao.enabled, false),
      mapAoMode(ao.mode),
      asNum(propPick(ao, "ssaoStrength", "ssao_strength"), 1),
      asNum(propPick(ao, "ssaoRadius", "ssao_radius"), 1.5),
      asNum(propPick(ao, "gtaoMaxDistance", "gtao_max_distance"), 2),
      asNum(propPick(ao, "gtaoMaxPixel", "gtao_max_pixel"), 50),
      asNum(propPick(ao, "gtaoDarkFactor", "gtao_dark_factor"), 0.35),
      asNum(propPick(ao, "gtaoSteps", "gtao_steps"), 16),
    ),
    new cd.TwinMotionBlurSettingsT(
      asBool(mb.enabled, false),
      asNum(mb.strength, 0.5),
      asNum(mb.samples, 16),
      asBool(propPick(mb, "perObject", "per_object"), false),
    ),
    new cd.TwinDofSettingsT(
      asBool(dof.enabled, false),
      asNum(dof.factor, 1.4),
      asNum(propPick(dof, "focusDistance", "focus_distance"), 25),
      mapDofBlurLevel(propPick(dof, "blurLevel", "blur_level")),
    ),
    new cd.TwinHeatDistortionSettingsT(
      asBool(hd.enabled, false),
      asNum(hd.strength, 0.25),
      asNum(hd.density, 1),
      asNum(hd.frequency, 2),
    ),
  );

  const sceneSettingsT = new cd.TwinSceneSettingsT(
    worldOriginT,
    dayNightT,
    asOptStr(propPick(ss, "mainCameraId", "main_camera_id")) ?? "cam-main",
    asBool(propPick(ss, "useCesiumCamera", "use_cesium_camera"), false),
    mapViewportShading(propPick(ss, "viewportShading", "viewport_shading")),
    mapSceneDimensionMode(propPick(ss, "sceneMode", "scene_mode")),
    light3dT,
    qualityT,
    postProcessT,
    new cd.TwinCompassSettingsT(
      asBool(comp.visible, false),
      encodeVec2T(comp.offset, [16, 16]),
      encodeVec2T(comp.size, [64, 64]),
      asOptStr(propPick(comp, "backgroundImage", "background_image")),
      asOptStr(propPick(comp, "needleImage", "needle_image")),
      asBool(propPick(comp, "scaleCompensation", "scale_compensation"), true),
    ),
    asBool(propPick(ss, "axisHelper", "axis_helper"), true),
    asNum(propPick(ss, "plotScale", "plot_scale"), 1),
    new cd.TwinGridSettingsT(asBool(gr.enabled, true), asNum(gr.size, 100), asNum(gr.step, 1)),
    asOptStr(ss.background ?? doc.background),
  );

  const sky = asRecord(doc.sky) ?? {};
  const sun = asRecord(sky.sun) ?? {};
  const godRays = asRecord(propPick(sun, "godRays", "god_rays")) ?? {};
  const contactShadows = asRecord(propPick(sun, "contactShadows", "contact_shadows")) ?? {};
  const ambient = asRecord(sky.ambient) ?? {};
  const ibl = asRecord(sky.ibl) ?? {};
  const clouds = asRecord(sky.clouds) ?? {};
  const fog = asRecord(sky.fog) ?? {};
  const atmo = asRecord(sky.atmosphere) ?? {};
  const weather = asRecord(sky.weather) ?? {};
  const birds = asRecord(sky.birds) ?? {};

  const skyT = new cd.TwinSkySettingsT(
    mapSkyType(propPick(sky, "type", "sky_type")),
    asOptStr(propPick(sky, "hdriUrl", "hdri_url")),
    asOptStr(propPick(sky, "skyColor", "sky_color")),
    asNum(propPick(sky, "skyAlpha", "sky_alpha"), 1),
    asOptStr(propPick(sky, "skyTextureType", "sky_texture_type")),
    asNum(propPick(sky, "skyMapIntensity", "sky_map_intensity"), 1),
    asNum(propPick(sky, "lensFlareIntensity", "lens_flare_intensity"), 0),
    new cd.TwinSunSettingsT(
      asNum(sun.intensity, 1),
      asOptStr(sun.color),
      asNum(propPick(sun, "azimuthDeg", "azimuth_deg"), 45),
      asBool(propPick(sun, "affectSky", "affect_sky"), true),
      asBool(propPick(sun, "atmosphereTint", "atmosphere_tint"), false),
      asBool(propPick(sun, "shadowsEnabled", "shadows_enabled"), true),
      mapShadowKind(propPick(sun, "shadowType", "shadow_type")),
      asNum(sun.cascades, 3),
      asNum(propPick(sun, "shadowResolution", "shadow_resolution"), 2048),
      asNum(propPick(sun, "shadowStrength", "shadow_strength"), 1),
      asNum(propPick(sun, "shadowBias", "shadow_bias"), 0.005),
      asBool(propPick(sun, "spatialAdaptive", "spatial_adaptive"), false),
      asNum(propPick(sun, "spatialSizeM", "spatial_size_m"), 200),
      asNum(propPick(sun, "refreshInterval", "refresh_interval"), 1),
      asBool(propPick(sun, "cullOutsideFrustum", "cull_outside_frustum"), true),
      asNum(propPick(sun, "maxBuildingHeight", "max_building_height"), 200),
      new cd.TwinGodRaysSettingsT(
        asBool(godRays.enabled, false),
        asNum(godRays.intensity, 0.4),
        asNum(propPick(godRays, "maxBrightness", "max_brightness"), 1),
        asOptStr(godRays.color),
      ),
      new cd.TwinContactShadowsSettingsT(
        asBool(contactShadows.enabled, false),
        asNum(contactShadows.intensity, 0.5),
      ),
    ),
    new cd.TwinAmbientLightSettingsT(
      asNum(ambient.intensity, 0.5),
      asOptStr(propPick(ambient, "topColor", "top_color")),
      asOptStr(propPick(ambient, "bottomColor", "bottom_color")),
    ),
    new cd.TwinIblSettingsT(
      mapIblSource(ibl.source),
      asOptStr(ibl.url),
      asNum(propPick(ibl, "reflectionIntensity", "reflection_intensity"), 1),
      asNum(propPick(ibl, "diffuseIntensity", "diffuse_intensity"), 1),
      asNum(propPick(ibl, "rotationDeg", "rotation_deg"), 0),
    ),
    new cd.TwinVolumetricCloudSettingsT(
      asBool(clouds.enabled, false),
      mapCloudQuality(clouds.quality),
      asNum(propPick(clouds, "primarySteps", "primary_steps"), 48),
      asNum(propPick(clouds, "lightSteps", "light_steps"), 6),
      asOptStr(propPick(clouds, "cloudType", "cloud_type")),
      asOptStr(propPick(clouds, "controlMode", "control_mode")),
      asBool(propPick(clouds, "useCloudMap", "use_cloud_map"), false),
      asNum(clouds.density, 0.4),
      asNum(clouds.coverage, 0.45),
      asNum(clouds.repeat, 1),
      asNum(propPick(clouds, "erosionStrength", "erosion_strength"), 0.35),
      asNum(propPick(clouds, "erosionRepeat", "erosion_repeat"), 4),
      asNum(propPick(clouds, "altitudeM", "altitude_m"), 1500),
      asNum(propPick(clouds, "thicknessM", "thickness_m"), 800),
      asOptStr(clouds.color),
      asOptStr(propPick(clouds, "scatterColor", "scatter_color")),
      asNum(propPick(clouds, "cirrusRatio", "cirrus_ratio"), 0.2),
      asOptStr(propPick(clouds, "cirrusType", "cirrus_type")),
      asNum(propPick(clouds, "cirrusDensity", "cirrus_density"), 0.2),
      asBool(propPick(clouds, "independentWind", "independent_wind"), false),
      asNum(propPick(clouds, "windSpeedKmh", "wind_speed_kmh"), 12),
      asNum(propPick(clouds, "windDirDeg", "wind_dir_deg"), 0),
      asBool(propPick(clouds, "castShadows", "cast_shadows"), false),
    ),
    new cd.TwinFogSettingsT(
      asBool(fog.enabled, false),
      asNum(fog.density, 0.02),
      asNum(propPick(fog, "heightFalloff", "height_falloff"), 0.2),
      asNum(propPick(fog, "heightOffset", "height_offset"), 0),
      asNum(propPick(fog, "maxOpacity", "max_opacity"), 1),
      asNum(propPick(fog, "startDistance", "start_distance"), 20),
      asNum(propPick(fog, "endDistance", "end_distance"), 2000),
      asNum(propPick(fog, "maxViewAltitudeM", "max_view_altitude_m"), 5000),
      asOptStr(fog.color),
      asBool(propPick(fog, "affectByAtmosphere", "affect_by_atmosphere"), true),
      asBool(propPick(fog, "affectBySun", "affect_by_sun"), true),
      asNum(propPick(fog, "sunScatterExponent", "sun_scatter_exponent"), 8),
      asNum(propPick(fog, "sunScatterStart", "sun_scatter_start"), 0),
      asNum(propPick(fog, "secondaryDensity", "secondary_density"), 0),
      asNum(propPick(fog, "secondaryFalloff", "secondary_falloff"), 0.2),
      asNum(propPick(fog, "secondaryOffset", "secondary_offset"), 0),
      asBool(propPick(fog, "volumetricEnabled", "volumetric_enabled"), false),
      asNum(propPick(fog, "volumetricExtinctionRange", "volumetric_extinction_range"), 500),
      asOptStr(propPick(fog, "volumetricColor", "volumetric_color")),
    ),
    new cd.TwinAtmosphereSettingsT(
      asOptStr(propPick(atmo, "groundColor", "ground_color")),
      asBool(propPick(atmo, "aerialPerspective", "aerial_perspective"), true),
      asNum(propPick(atmo, "multiScattering", "multi_scattering"), 1),
      asNum(propPick(atmo, "rayleighExponent", "rayleigh_exponent"), 1),
      asNum(propPick(atmo, "rayleighScale", "rayleigh_scale"), 1),
      asNum(propPick(atmo, "mieExponent", "mie_exponent"), 1),
      asNum(propPick(atmo, "mieScale", "mie_scale"), 1),
      asNum(atmo.anisotropy, 0.8),
    ),
    new cd.TwinWeatherSettingsT(
      asNum(propPick(weather, "windSpeed", "wind_speed"), 0),
      asNum(propPick(weather, "windDirDeg", "wind_dir_deg"), 0),
      mapWeatherKind(propPick(weather, "weatherType", "weather_type")),
      asNum(propPick(weather, "rainIntensity", "rain_intensity"), 0),
      asNum(propPick(weather, "puddleIntensity", "puddle_intensity"), 0),
      asNum(propPick(weather, "lightningFrequency", "lightning_frequency"), 0),
      asNum(propPick(weather, "snowIntensity", "snow_intensity"), 0),
      asNum(propPick(weather, "snowAccumulation", "snow_accumulation"), 0),
    ),
    new cd.TwinBirdFlockSettingsT(
      asBool(birds.enabled, false),
      encodeVec3T(birds.position, [0, 30, 0]),
      asNum(birds.range, 50),
      asNum(birds.count, 20),
    ),
  );

  const camerasT = (doc.cameras ?? []).map((cam, idx) => {
    const c = asRecord(cam) ?? {};
    const poseRec = asRecord(c.pose);
    const limRec = asRecord(c.limits) ?? {};
    const inerRec = asRecord(c.inertia) ?? {};
    const autoRec = asRecord(propPick(c, "autoRotate", "auto_rotate")) ?? {};
    const colRec = asRecord(c.collision) ?? {};
    const presets = (Array.isArray(c.presets) ? c.presets : []).map((pv, pidx) => {
      const pvr = asRecord(pv) ?? {};
      return new cd.TwinCameraPresetViewT(
        asOptStr(pvr.id) ?? `preset-${pidx}`,
        asOptStr(pvr.name) ?? `视角-${pidx + 1}`,
        encodeVec3T(pvr.position, [10, 8, 10]),
        encodeVec3T(pvr.target, [0, 0, 0]),
        asNum(propPick(pvr, "durationSec", "duration_sec"), 1.2),
      );
    });
    const orthoW = propPick(c, "orthoWidth", "ortho_width");
    const limF = asRecord(c);
    const zDist = propPick(c, "zDistance", "z_distance");
    const scrOff = propPick(c, "screenOffset", "screen_offset");
    const followDistLimits = propPick(c, "followDistanceLimits", "follow_distance_limits");
    const followHeightLimits = propPick(c, "followHeightOffsetLimits", "follow_height_offset_limits");
    const followRotLimits = propPick(c, "followRotationLimits", "follow_rotation_limits");
    const rawPerspVec = propPick(c, "perspectiveVector", "perspective_vector");
    const perspVec = Array.isArray(rawPerspVec)
      ? rawPerspVec.map((v) => asNum(v, 0))
      : [];
    const rotDegVec = propPick(c, "rotationDeg", "rotation_deg");
    return new cd.TwinCameraDefT(
      asOptStr(c.id) ?? `cam-${idx}`,
      asOptStr(c.name) ?? "相机",
      mapCameraKind(c.kind),
      asOptStr(propPick(c, "presetAvatar", "preset_avatar")),
      poseRec
        ? new cd.CameraPoseT(encodeVec3T(poseRec.position, [12, 9, 14]), encodeVec3T(poseRec.target, [0, 0.5, 0]))
        : new cd.CameraPoseT(new cd.Vec3T(12, 9, 14), new cd.Vec3T(0, 0.5, 0)),
      asBool(c.ortho, false),
      typeof orthoW === "number",
      typeof orthoW === "number" ? orthoW : 0,
      asNum(c.fov, 45),
      asNum(c.near, 0.1),
      asNum(c.far, 10000),
      new cd.TwinCameraLimitsT(
        asNum(propPick(limRec, "minRadius", "min_radius"), 1),
        asNum(propPick(limRec, "maxRadius", "max_radius"), 5000),
        asNum(propPick(limRec, "minBetaDeg", "min_beta_deg"), 2),
        asNum(propPick(limRec, "maxBetaDeg", "max_beta_deg"), 89),
        asNum(propPick(limRec, "minAlphaDeg", "min_alpha_deg"), -360),
        asNum(propPick(limRec, "maxAlphaDeg", "max_alpha_deg"), 360),
      ),
      new cd.TwinCameraInertiaT(
        asBool(propPick(inerRec, "customControls", "custom_controls"), false),
        asNum(propPick(inerRec, "wheelSensitivity", "wheel_sensitivity"), 1),
        asNum(propPick(inerRec, "zoomInertia", "zoom_inertia"), 0.9),
        asNum(propPick(inerRec, "panSensitivity", "pan_sensitivity"), 1),
        asNum(propPick(inerRec, "panInertia", "pan_inertia"), 0.9),
        asNum(propPick(inerRec, "rotationDampingX", "rotation_damping_x"), 0.9),
        asNum(propPick(inerRec, "rotationDampingY", "rotation_damping_y"), 0.9),
      ),
      new cd.TwinAutoRotateSettingsT(asBool(autoRec.enabled, false), asNum(autoRec.speed, 0.2)),
      presets,
      asOptStr(propPick(c, "initialPresetId", "initial_preset_id")),
      asVec3List(propPick(c, "walkPath", "walk_path")).map((pt) => new cd.Vec3T(pt[0], pt[1], pt[2])),
      new cd.TwinCameraCollisionT(
        asBool(colRec.enabled, false),
        encodeVec3T(colRec.size, [0.5, 1.8, 0.5]),
        asBool(colRec.gravity, true),
        asBool(colRec.jump, true),
        asBool(propPick(colRec, "lockPointer", "lock_pointer"), false),
      ),
      asNum(c.speed, 5),
      asOptStr(propPick(c, "followTargetId", "follow_target_id")),
      asOptStr(propPick(c, "light3dPrerenderUrl", "light3d_prerender_url")),
      asBool(propPick(c, "spatialDetection", "spatial_detection"), false),
      asNum(propPick(limF, "followDistance", "follow_distance"), 10),
      followDistLimits ? encodeVec2T(followDistLimits, [0, 10000]) : null,
      asNum(propPick(limF, "followHeightOffset", "follow_height_offset"), 3),
      followHeightLimits ? encodeVec2T(followHeightLimits, [0, 10000]) : null,
      asNum(propPick(limF, "followRotationDeg", "follow_rotation_deg"), 0),
      followRotLimits ? encodeVec2T(followRotLimits, [-180, 180]) : null,
      asNum(propPick(limF, "viewSize", "view_size"), 0.8),
      zDist ? encodeVec2T(zDist, [1, 10000]) : null,
      scrOff ? encodeVec2T(scrOff, [0, 0]) : null,
      asBool(propPick(limF, "preheatOnInit", "preheat_on_init"), false),
      asBool(propPick(limF, "earthPerspective", "earth_perspective"), false),
      perspVec,
      asNum(propPick(limF, "fast3dIndex", "fast3d_index"), -1),
      [],
      asBool(propPick(limF, "wheelFov", "wheel_fov"), false),
      asBool(propPick(limF, "limitUpMove", "limit_up_move"), true),
      asBool(propPick(limF, "arrowKeyControl", "arrow_key_control"), true),
      asNum(propPick(limF, "angularSpeed", "angular_speed"), 1),
      asNum(propPick(limF, "panningSpeed", "panning_speed"), 1),
      asNum(propPick(limF, "wheelPrecision", "wheel_precision"), 3),
      rotDegVec ? encodeVec3T(rotDegVec, [0, 0, 0]) : null,
      asBool(
        propPick(c, "cameraDistanceCheck", "camera_distance_check") ??
          propPick(limF, "cameraDistanceCheck", "camera_distance_check"),
        false,
      ),
      asOptStr(
        propPick(c, "checkCamera", "check_camera") ??
          propPick(limF, "checkCamera", "check_camera"),
      ),
    );
  });

  const materialsT = (doc.materials ?? []).map((mat, idx) => {
    const m = asRecord(mat) ?? {};
    const pbr = asRecord(m.pbr);
    const wat = asRecord(m.water);
    const aor = asRecord(propPick(m, "aoRegion", "ao_region"));
    return new cd.TwinMaterialDefT(
      asOptStr(m.id) ?? `mat-${idx}`,
      asOptStr(m.name) ?? "材质",
      mapMaterialKind(m.kind),
      pbr
        ? new cd.TwinPbrMaterialConfigT(
            asBool(pbr.lit, true),
            asNum(pbr.ior, 1.5),
            asBool(pbr.unlit, false),
            asBool(propPick(pbr, "disableLighting", "disable_lighting"), false),
            asBool(propPick(pbr, "backfaceCulling", "backface_culling"), true),
            asBool(propPick(pbr, "twoSidedLighting", "two_sided_lighting"), false),
            asBool(propPick(pbr, "receiveVideoFusion", "receive_video_fusion"), true),
            asBool(propPick(pbr, "receiveSnow", "receive_snow"), true),
            asBool(propPick(pbr, "receiveWater", "receive_water"), true),
            asBool(propPick(pbr, "receiveAoRegion", "receive_ao_region"), true),
            asOptStr(propPick(pbr, "albedoColor", "albedo_color")),
            asOptStr(propPick(pbr, "albedoTextureUrl", "albedo_texture_url")),
            encodeVec2T(propPick(pbr, "albedoUvScale", "albedo_uv_scale"), [1, 1]),
            encodeVec2T(propPick(pbr, "albedoUvOffset", "albedo_uv_offset"), [0, 0]),
            asNum(propPick(pbr, "albedoUvSet", "albedo_uv_set"), 0),
            asNum(propPick(pbr, "albedoStrength", "albedo_strength"), 1),
            asBool(propPick(pbr, "albedoAlphaChannel", "albedo_alpha_channel"), false),
            asNum(pbr.roughness, 0.5),
            asNum(pbr.metallic, 0),
            asOptStr(propPick(pbr, "roughnessMetallicTextureUrl", "roughness_metallic_texture_url")),
            asNum(propPick(pbr, "roughnessMetallicUvSet", "roughness_metallic_uv_set"), 0),
            asOptStr(propPick(pbr, "normalTextureUrl", "normal_texture_url")),
            asNum(propPick(pbr, "normalUvSet", "normal_uv_set"), 0),
            asNum(propPick(pbr, "normalStrength", "normal_strength"), 1),
            mapNormalSpace(propPick(pbr, "normalSpace", "normal_space")),
            asOptStr(propPick(pbr, "emissiveColor", "emissive_color")),
            asBool(propPick(pbr, "emissiveNightOnly", "emissive_night_only"), false),
            asOptStr(propPick(pbr, "emissiveTextureUrl", "emissive_texture_url")),
            asNum(propPick(pbr, "emissiveIntensity", "emissive_intensity"), 0),
            asOptStr(propPick(pbr, "lightmapTextureUrl", "lightmap_texture_url")),
            asBool(propPick(pbr, "lightmapNightOnly", "lightmap_night_only"), false),
            asNum(pbr.alpha, 1),
            mapTransparencyMode(propPick(pbr, "transparencyMode", "transparency_mode")),
            mapAlphaBlendMode(propPick(pbr, "alphaMode", "alpha_mode")),
            asOptStr(propPick(pbr, "alphaTextureUrl", "alpha_texture_url")),
            asBool(propPick(pbr, "ssrEnabled", "ssr_enabled"), false),
            asOptStr(propPick(pbr, "reflectivityColor", "reflectivity_color")),
            asNum(propPick(pbr, "f0Coeff", "f0_coeff"), 0.04),
            asOptStr(propPick(pbr, "aoTextureUrl", "ao_texture_url")),
            asOptStr(propPick(pbr, "sssColor", "sss_color")),
            asNum(propPick(pbr, "depthOffset", "depth_offset"), 0),
            asBool(propPick(pbr, "depthWrite", "depth_write"), true),
            asNum(propPick(pbr, "alphaCutoff", "alpha_cutoff") ?? propPick(pbr, "alphaCutOff"), 0.5),
          )
        : null,
      wat
        ? new cd.TwinWaterMaterialConfigT(
            asBool(wat.wireframe, false),
            asNum(propPick(wat, "foamWidth", "foam_width"), 0.6),
            asNum(propPick(wat, "animSpeed", "anim_speed"), 1),
            encodeVec2T(propPick(wat, "flowDir", "flow_dir"), [1, 0]),
            asBool(propPick(wat, "useFlowMap", "use_flow_map"), false),
            asOptStr(propPick(wat, "flowMapUrl", "flow_map_url")),
            encodeVec2T(propPick(wat, "flowUvScale", "flow_uv_scale"), [1, 1]),
            encodeVec2T(propPick(wat, "flowUvOffset", "flow_uv_offset"), [0, 0]),
            asNum(propPick(wat, "mainDirRatio", "main_dir_ratio"), 0.7),
            asBool(propPick(wat, "adaptiveBloom", "adaptive_bloom"), true),
            asNum(propPick(wat, "depthAlphaFactor", "depth_alpha_factor"), 0.5),
            asOptStr(propPick(wat, "refractionColor", "refraction_color")),
            asOptStr(propPick(wat, "scatterColor", "scatter_color")),
            asNum(propPick(wat, "maxTransparentDepth", "max_transparent_depth"), 12),
          )
        : null,
      aor
        ? new cd.TwinAoRegionConfigT(
            encodeVec3T(aor.center, [0, 0, 0]),
            encodeVec3T(aor.size, [10, 4, 10]),
            asNum(aor.intensity, 1),
            asNum(aor.radius, 1.5),
          )
        : null,
    );
  });

  const nodesT = (doc.nodes ?? []).map((node, idx) => {
    const n = asRecord(node) ?? {};
    const kind = mapNodeKind(n.kind);
    const props = asRecord(n.props);
    const nodePos = asVec3(n.position, [0, 0, 0]);
    const { payloadType, payload } = buildNodePayload(kind, props, nodePos);
    const io = asRecord(propPick(n, "independentOrigin", "independent_origin"));
    const pop = asRecord(n.popup);
    const dc = asRecord(propPick(n, "distanceCheck", "distance_check"));
    const ph = asRecord(n.physics);
    const physicsT = ph
      ? new cd.TwinPhysicsConfigT(
          asBool(ph.enabled, false),
          asBool(ph.dynamic, false),
          asBool(propPick(ph, "disableSync", "disable_sync"), false),
          asNum(ph.mass, 0),
          asOptStr(ph.shape) ?? "box",
        )
      : null;

    return new cd.TwinSceneNodeT(
      asOptStr(n.id) ?? `node-${idx}`,
      asOptStr(n.name) ?? `节点-${idx + 1}`,
      asOptStr(propPick(n, "parentId", "parent_id")),
      kind,
      asBool(n.visible, true),
      asBool(propPick(n, "nightOnly", "night_only"), false),
      asBool(n.selectable, true),
      asBool(propPick(n, "highlightOnPick", "highlight_on_pick"), false),
      asOptStr(propPick(n, "highlightColor", "highlight_color")),
      encodeVec3T(n.position, [0, 0, 0]),
      encodeVec3T(propPick(n, "rotationDeg", "rotation_deg"), [0, 0, 0]),
      encodeVec3T(n.scale, [1, 1, 1]),
      io
        ? new cd.TwinIndependentOriginT(
            asBool(io.enabled, false),
            asNum(io.lon, 120),
            asNum(io.lat, 30.28),
            asNum(io.alt, 0),
          )
        : null,
      asOptStr(propPick(n, "materialId", "material_id")),
      asBool(propPick(n, "castShadows", "cast_shadows"), true),
      asBool(propPick(n, "receiveShadows", "receive_shadows"), true),
      asNum(n.opacity, 1),
      asBool(n.collision, false),
      pop
        ? new cd.TwinNodePopupT(
            asBool(pop.enabled, false),
            asOptStr(propPick(pop, "panelUid", "panel_uid")),
            pop.mode === "3dFollow" ||
            pop.mode === "threeDFollow" ||
            pop.mode === "follow3d" ||
            pop.mode === cd.TwinPopupMode.ThreeDFollow
              ? cd.TwinPopupMode.ThreeDFollow
              : pop.mode === "2dFixed" || pop.mode === cd.TwinPopupMode.TwoDFixed
                ? cd.TwinPopupMode.TwoDFixed
                : cd.TwinPopupMode.TwoDFollow,
            encodeVec2T(pop.size, [240, 160]),
            encodeVec3T(pop.offset, [0, 2, 0]),
            false,
            cd.TwinFaceCameraMode.None,
            pop.showMode === "all"
              ? cd.TwinPopupShowMode.All
              : pop.showMode === "carousel"
                ? cd.TwinPopupShowMode.Carousel
                : pop.showMode === "hover"
                  ? cd.TwinPopupShowMode.Hover
                  : cd.TwinPopupShowMode.Click,
            asBool(propPick(pop, "syncHoverClick", "sync_hover_click"), false),
          )
        : null,
      dc
        ? new cd.TwinDistanceCheckT(
            asBool(dc.enabled, false),
            asNum(propPick(dc, "nearM", "near_m"), 20),
            asNum(propPick(dc, "farM", "far_m"), 120),
            asOptStr(propPick(dc, "cameraId", "camera_id")),
          )
        : null,
      asBool(propPick(n, "frustumCheck", "frustum_check"), false),
      asStrList(n.children),
      payloadType,
      payload,
      encodeExtraProps(props),
      physicsT,
    );
  });

  const cuboidsT = (doc.cuboids ?? []).map((cub, idx) => {
    const c = asRecord(cub) ?? {};
    const color = asVec3(c.color, [0.23, 0.51, 0.96]);
    const rot = c.rotation;
    const op = c.opacity;
    return new cd.TwinLegacyCuboidT(
      asOptStr(c.id) ?? `cuboid-${idx}`,
      asOptStr(c.name) ?? `立方体-${idx + 1}`,
      asOptStr(c.category) ?? "3d",
      asOptStr(propPick(c, "presetId", "preset_id")) ?? "3d-building",
      encodeVec3T(c.center, [0, 0, 0]),
      encodeVec3T(c.size, [1, 1, 1]),
      new cd.RgbT(color[0], color[1], color[2]),
      typeof rot === "number",
      typeof rot === "number" ? rot : 0,
      typeof op === "number",
      typeof op === "number" ? op : 1,
    );
  });

  const interactionsT = (doc.interactions ?? []).map((rule, idx) => {
    const r = asRecord(rule) ?? {};
    const threshold = propPick(r, "triggerThreshold", "trigger_threshold");
    return new cd.TwinInteractionRuleT(
      asOptStr(r.id) ?? `rule-${idx}`,
      asOptStr(r.name),
      asBool(r.enabled, true),
      asOptStr(r.trigger),
      asOptStr(propPick(r, "targetNodeId", "target_node_id")),
      asOptStr(r.action),
      asOptStr(r.target),
      asOptStr(propPick(r, "eventName", "event_name")),
      asOptStr(propPick(r, "actionPayload", "action_payload")),
      asNum(propPick(r, "delayMs", "delay_ms"), 0),
      asOptStr(r.order),
      asOptStr(propPick(r, "dataConditionId", "data_condition_id")),
      asOptStr(propPick(r, "targetStateId", "target_state_id")),
      typeof threshold === "number" && Number.isFinite(threshold),
      typeof threshold === "number" && Number.isFinite(threshold) ? threshold : 0,
    );
  });

  const dataBindingsT = (doc.dataBindings ?? []).map((db, idx) => {
    const b = asRecord(db) ?? {};
    const fmRec = asRecord(propPick(b, "fieldMap", "field_map")) ?? {};
    const fieldMap = Object.entries(fmRec).map(
      ([k, v]) => new cd.TwinFieldMapEntryT(k, typeof v === "string" ? v : String(v ?? "")),
    );
    return new cd.TwinDataBindingT(
      asOptStr(b.id) ?? `binding-${idx}`,
      asOptStr(propPick(b, "targetNodeId", "target_node_id")),
      b.mode === "lonLatAlt" ? cd.TwinDataBindingMode.LonLatAlt : cd.TwinDataBindingMode.Space,
      asOptStr(propPick(b, "sourceId", "source_id")),
      fieldMap,
      asNum(propPick(b, "tweenMs", "tween_ms"), 300),
      asOptStr(propPick(b, "microScript", "micro_script")),
    );
  });

  const extensionsT = (doc.extensions ?? []).map((ext, idx) => {
    const e = asRecord(ext) ?? {};
    return new cd.TwinExtensionScriptT(
      asOptStr(e.id) ?? `ext-${idx}`,
      asOptStr(propPick(e, "targetNodeId", "target_node_id")),
      asOptStr(e.name) ?? `script-${idx + 1}`,
      asBool(e.enabled, true),
      asOptStr(e.code),
    );
  });

  return new cd.TwinSceneDocumentT(
    asNum(doc.schemaVersion, 2),
    sceneSettingsT,
    skyT,
    camerasT,
    materialsT,
    nodesT,
    cuboidsT,
    interactionsT,
    dataBindingsT,
    extensionsT,
  );
}

export interface TwinSceneEncodeOptions {
  boardId?: string;
  boardName?: string;
  mode?: "editor" | "preview" | "published";
  wrapInBoardLayer?: boolean;
  layerId?: string;
  layerName?: string;
  presetId?: string;
}

/**
 * Encodes a `TwinSceneDocumentInput` into a pure native FlatBuffers `DTCD`
 * (`CanvasDocumentSnapshot`) binary with zero JSON strings.
 */
export function encodeTwinSceneDocumentFb(
  input: TwinSceneDocumentInput,
  options: TwinSceneEncodeOptions = {},
): Uint8Array {
  const twinSceneT = encodeTwinSceneDocumentT(input);
  const boardId = options.boardId ?? "board-twin-1";
  const boardName = options.boardName ?? "3D数字孪生场景";
  const camPos = input.camera?.position ?? [12, 9, 14];
  const camTarget = input.camera?.target ?? [0, 0.5, 0];

  const renderMode =
    options.mode === "published"
      ? cd.RenderMode.Published
      : options.mode === "preview"
        ? cd.RenderMode.Preview
        : cd.RenderMode.Editor;

  const layers: cd.CanvasLayerT[] = [];
  let boardView = cd.SceneView.Scene;
  let boardTwinScene: cd.TwinSceneDocumentT | null = twinSceneT;

  if (options.wrapInBoardLayer) {
    boardView = cd.SceneView.Board;
    boardTwinScene = null;
    const embeddedBoard = new cd.CanvasBoardT(
      `${boardId}-twin`,
      options.layerName ?? "鲸孪生场景",
      cd.SceneView.Scene,
      new cd.CameraPoseT(
        new cd.Vec3T(camPos[0], camPos[1], camPos[2]),
        new cd.Vec3T(camTarget[0], camTarget[1], camTarget[2]),
      ),
      new cd.BoardSettingsT(),
      [],
      twinSceneT,
    );
    const layer = new cd.CanvasLayerT(
      options.layerId ?? "whaletwin-main",
      options.layerName ?? "鲸孪生场景",
      null,
      cd.WidgetCategory.ThreeD,
      options.presetId ?? "3d-whaletwin",
      new cd.Vec3T(0, 0, 0),
      new cd.Vec3T(16, 1, 9),
      new cd.RgbT(0, 0.54, 1),
      false,
      false,
      new cd.WidgetStyleT(),
      new cd.WidgetConfigT(),
      false,
      [],
      [],
      [],
      embeddedBoard,
      [],
      null,
      null,
    );
    layers.push(layer);
  }

  const activeBoard = new cd.CanvasBoardT(
    boardId,
    boardName,
    boardView,
    new cd.CameraPoseT(
      new cd.Vec3T(camPos[0], camPos[1], camPos[2]),
      new cd.Vec3T(camTarget[0], camTarget[1], camTarget[2]),
    ),
    new cd.BoardSettingsT(),
    layers,
    boardTwinScene,
  );

  const docSnap = new cd.CanvasDocumentSnapshotT(
    renderMode,
    cd.ActiveRole.Board,
    activeBoard,
    null,
    null,
    [],
    true,
    true,
    true,
    100,
    new cd.Vec2T(0, 0),
  );

  return finishWithIdentifier(docSnap, DTCD_FILE_IDENTIFIER, 4096);
}

export interface DecodedTwinSceneNodeSummary {
  id: string;
  name: string | null;
  parentId: string | null;
  kind: string;
  kindEnum: cd.TwinNodeKind;
  visible: boolean;
  nightOnly: boolean;
  materialId: string | null;
  position: [number, number, number];
  scale: [number, number, number];
  payloadType: cd.TwinNodePayload;
}

export interface DecodedTwinExtensionScriptSummary {
  id: string;
  targetNodeId: string | null;
  name: string;
  enabled: boolean;
  code: string;
}

export interface DecodedTwinSceneDocument {
  schemaVersion: number;
  mainCameraId: string | null;
  dayNightMode: cd.TwinDayNightMode;
  dayNightHour: number;
  light3dMode: cd.TwinLight3dMode;
  skyType: cd.TwinSkyType;
  skyColor: string | null;
  sunAzimuthDeg: number;
  camerasCount: number;
  materialsCount: number;
  nodesCount: number;
  cuboidsCount: number;
  interactionsCount: number;
  dataBindingsCount: number;
  extensionsCount: number;
  nodes: DecodedTwinSceneNodeSummary[];
  extensions: DecodedTwinExtensionScriptSummary[];
}

function summarizeTwinScene(doc: cd.TwinSceneDocument): DecodedTwinSceneDocument {
  const ss = doc.sceneSettings();
  const dn = ss?.dayNight();
  const l3 = ss?.light3d();
  const sky = doc.sky();
  const sun = sky?.sun();
  const nodes: DecodedTwinSceneNodeSummary[] = [];
  for (let i = 0; i < doc.nodesLength(); i += 1) {
    const n = doc.nodes(i);
    if (!n) continue;
    const pos = n.position();
    const scl = n.scale();
    nodes.push({
      id: n.id() ?? "",
      name: n.name(),
      parentId: n.parentId(),
      kind: nodeKindToString(n.kind()),
      kindEnum: n.kind(),
      visible: n.visible(),
      nightOnly: n.nightOnly(),
      materialId: n.materialId(),
      position: pos ? [pos.x(), pos.y(), pos.z()] : [0, 0, 0],
      scale: scl ? [scl.x(), scl.y(), scl.z()] : [1, 1, 1],
      payloadType: n.payloadType(),
    });
  }
  const extensions: DecodedTwinExtensionScriptSummary[] = [];
  for (let i = 0; i < doc.extensionsLength(); i += 1) {
    const ex = doc.extensions(i);
    if (!ex) continue;
    extensions.push({
      id: ex.id() ?? "",
      targetNodeId: ex.targetNodeId(),
      name: ex.name() ?? "",
      enabled: ex.enabled(),
      code: ex.code() ?? "",
    });
  }
  return {
    schemaVersion: doc.schemaVersion(),
    mainCameraId: ss?.mainCameraId() ?? null,
    dayNightMode: dn?.mode() ?? cd.TwinDayNightMode.Manual,
    dayNightHour: dn?.hour() ?? 12,
    light3dMode: l3?.mode() ?? cd.TwinLight3dMode.Off,
    skyType: sky?.skyType() ?? cd.TwinSkyType.Dynamic,
    skyColor: sky?.skyColor() ?? null,
    sunAzimuthDeg: sun?.azimuthDeg() ?? 45,
    camerasCount: doc.camerasLength(),
    materialsCount: doc.materialsLength(),
    nodesCount: doc.nodesLength(),
    cuboidsCount: doc.cuboidsLength(),
    interactionsCount: doc.interactionsLength(),
    dataBindingsCount: doc.dataBindingsLength(),
    extensionsCount: doc.extensionsLength(),
    nodes,
    extensions,
  };
}

export interface DecodedDtcdLayerSummary {
  id: string;
  name: string | null;
  category: number;
  presetId: string | null;
  hidden: boolean;
  locked: boolean;
  hasTwinScene: boolean;
  twinScene: DecodedTwinSceneDocument | null;
  hasChartSnapshot: boolean;
  hasKitSnapshot: boolean;
}

export interface DecodedDtcdSnapshot {
  mode: number;
  activeRole: number;
  activeBoard: {
    id: string;
    name: string | null;
    view: number;
    layerCount: number;
    layers: DecodedDtcdLayerSummary[];
    twinScene: DecodedTwinSceneDocument | null;
  };
  hasForeboard: boolean;
  hasBackboard: boolean;
  selectedIds: string[];
  showGrid: boolean;
  showRulers: boolean;
  zoomPercent: number;
}

export function decodeDtcd(input: Uint8Array | ArrayBuffer): DecodedDtcdSnapshot {
  const bb = assertFlatBuffersIdentifier(input, DTCD_FILE_IDENTIFIER);
  const doc = cd.CanvasDocumentSnapshot.getRootAsCanvasDocumentSnapshot(bb);
  const activeBoard = doc.activeBoard();
  if (!activeBoard) {
    throw new Error("Invalid DTCD buffer: missing active_board");
  }
  const boardId = activeBoard.id();
  if (!boardId) {
    throw new Error("Invalid DTCD buffer: active_board.id is missing");
  }

  const layers: DecodedDtcdLayerSummary[] = [];
  const layerCount = activeBoard.layersLength();
  for (let i = 0; i < layerCount; i += 1) {
    const layer = activeBoard.layers(i);
    if (!layer) {
      throw new Error(`Invalid DTCD buffer: null layer at index ${i}`);
    }
    const layerId = layer.id();
    if (!layerId) {
      throw new Error(`Invalid DTCD buffer: layer[${i}].id is missing`);
    }
    const nestedBoard = layer.twinScene();
    const nestedTwinDoc = nestedBoard?.twinScene() ?? null;
    layers.push({
      id: layerId,
      name: layer.name(),
      category: layer.category(),
      presetId: layer.presetId(),
      hidden: layer.hidden(),
      locked: layer.locked(),
      hasTwinScene: nestedBoard !== null,
      twinScene: nestedTwinDoc ? summarizeTwinScene(nestedTwinDoc) : null,
      hasChartSnapshot: layer.chartSnapshotLength() > 0,
      hasKitSnapshot: layer.kitSnapshotLength() > 0,
    });
  }

  const selectedIds: string[] = [];
  for (let i = 0; i < doc.selectedIdsLength(); i += 1) {
    const id = doc.selectedIds(i);
    if (id !== null) selectedIds.push(id);
  }

  const boardTwinDoc = activeBoard.twinScene();

  return {
    mode: doc.mode(),
    activeRole: doc.activeRole(),
    activeBoard: {
      id: boardId,
      name: activeBoard.name(),
      view: activeBoard.view(),
      layerCount,
      layers,
      twinScene: boardTwinDoc ? summarizeTwinScene(boardTwinDoc) : null,
    },
    hasForeboard: doc.foreboard() !== null,
    hasBackboard: doc.backboard() !== null,
    selectedIds,
    showGrid: doc.showGrid(),
    showRulers: doc.showRulers(),
    zoomPercent: doc.zoomPercent(),
  };
}

// ---------------------------------------------------------------------------
// CanvasEventSnapshot ("DTEV") Pure FlatBuffers Codec
// ---------------------------------------------------------------------------

export interface DecodedDtevSnapshot {
  kind: number;
  ids: string[];
  layerId: string | null;
  nodeId: string | null;
  markerId: string | null;
  markerKey: string | null;
  markerState: string | null;
  monomerId: string | null;
  label: string | null;
  center: [number, number, number] | null;
  size: [number, number, number] | null;
  cameraPosition: [number, number, number] | null;
  cameraTarget: [number, number, number] | null;
  commit: boolean;
  hitPoint: [number, number, number] | null;
  button: number | null;
  distanceM: number;
  fps: number;
  visibleLayers: number;
  totalLayers: number;
  drawCalls: number;
  vertices: number;
  maxTexturePx: number;
  gpuTier: string | null;
  light3dActive: boolean;
  originDistanceM: number;
  mercatorClamped: boolean;
  memoryMb: number;
  warnings: string[];
  warningCodes: ev.TelemetryWarningCode[];
  diagnosticCode: ev.PlottingDiagnosticKind;
  diagnosticMessage: string | null;
  fxDiagnosticCode: ev.FxDiagnosticCode;
}

export interface DtevEncodeInput {
  kind: ev.EventKind;
  ids?: string[];
  layerId?: string;
  nodeId?: string;
  markerId?: string;
  markerKey?: string;
  markerState?: string;
  monomerId?: string;
  label?: string;
  center?: [number, number, number];
  size?: [number, number, number];
  cameraPosition?: [number, number, number];
  cameraTarget?: [number, number, number];
  commit?: boolean;
  hitPoint?: [number, number, number];
  button?: number;
  distanceM?: number;
  fps?: number;
  visibleLayers?: number;
  totalLayers?: number;
  drawCalls?: number;
  vertices?: number;
  maxTexturePx?: number;
  gpuTier?: string;
  light3dActive?: boolean;
  originDistanceM?: number;
  mercatorClamped?: boolean;
  memoryMb?: number;
  warnings?: string[];
  warningCodes?: ev.TelemetryWarningCode[];
  diagnosticCode?: ev.PlottingDiagnosticKind;
  diagnosticMessage?: string;
  fxDiagnosticCode?: ev.FxDiagnosticCode;
}

export function encodeDtev(input: DtevEncodeInput): Uint8Array {
  const snap = new ev.CanvasEventSnapshotT();
  snap.kind = input.kind;
  if (input.ids) snap.ids = input.ids;
  if (input.layerId !== undefined) snap.layerId = input.layerId;
  if (input.nodeId !== undefined) snap.nodeId = input.nodeId;
  if (input.markerId !== undefined) snap.markerId = input.markerId;
  if (input.markerKey !== undefined) snap.markerKey = input.markerKey;
  if (input.markerState !== undefined) snap.markerState = input.markerState;
  if (input.monomerId !== undefined) snap.monomerId = input.monomerId;
  if (input.label !== undefined) snap.label = input.label;
  if (input.center) snap.center = new ev.EventVec3T(input.center[0], input.center[1], input.center[2]);
  if (input.size) snap.size = new ev.EventVec3T(input.size[0], input.size[1], input.size[2]);
  if (input.cameraPosition) {
    snap.cameraPosition = new ev.EventVec3T(
      input.cameraPosition[0],
      input.cameraPosition[1],
      input.cameraPosition[2],
    );
  }
  if (input.cameraTarget) {
    snap.cameraTarget = new ev.EventVec3T(
      input.cameraTarget[0],
      input.cameraTarget[1],
      input.cameraTarget[2],
    );
  }
  if (input.commit !== undefined) snap.commit = input.commit;
  if (input.hitPoint) {
    snap.hitPoint = new ev.EventVec3T(input.hitPoint[0], input.hitPoint[1], input.hitPoint[2]);
  }
  if (input.button !== undefined) {
    snap.button = input.button;
    snap.hasButton = true;
  }
  if (input.distanceM !== undefined) snap.distanceM = input.distanceM;
  if (input.fps !== undefined) snap.fps = input.fps;
  if (input.visibleLayers !== undefined) snap.visibleLayers = input.visibleLayers;
  if (input.totalLayers !== undefined) snap.totalLayers = input.totalLayers;
  if (input.drawCalls !== undefined) snap.drawCalls = input.drawCalls;
  if (input.vertices !== undefined) snap.vertices = input.vertices;
  if (input.maxTexturePx !== undefined) snap.maxTexturePx = input.maxTexturePx;
  if (input.gpuTier !== undefined) snap.gpuTier = input.gpuTier;
  if (input.light3dActive !== undefined) snap.light3dActive = input.light3dActive;
  if (input.originDistanceM !== undefined) snap.originDistanceM = input.originDistanceM;
  if (input.mercatorClamped !== undefined) snap.mercatorClamped = input.mercatorClamped;
  if (input.memoryMb !== undefined) snap.memoryMb = input.memoryMb;
  if (input.warnings) snap.warnings = input.warnings;
  if (input.warningCodes) snap.warningCodes = input.warningCodes;
  if (input.diagnosticCode !== undefined) snap.diagnosticCode = input.diagnosticCode;
  if (input.diagnosticMessage !== undefined) snap.diagnosticMessage = input.diagnosticMessage;
  if (input.fxDiagnosticCode !== undefined) snap.fxDiagnosticCode = input.fxDiagnosticCode;
  return finishWithIdentifier(snap, DTEV_FILE_IDENTIFIER, 512);
}

export function decodeDtev(input: Uint8Array | ArrayBuffer): DecodedDtevSnapshot {
  const bb = assertFlatBuffersIdentifier(input, DTEV_FILE_IDENTIFIER);
  const evSnap = ev.CanvasEventSnapshot.getRootAsCanvasEventSnapshot(bb);
  const warnings: string[] = [];
  for (let i = 0; i < evSnap.warningsLength(); i += 1) {
    const w = evSnap.warnings(i);
    if (w !== null) warnings.push(w);
  }
  const warningCodes: ev.TelemetryWarningCode[] = [];
  for (let i = 0; i < evSnap.warningCodesLength(); i += 1) {
    const c = evSnap.warningCodes(i);
    if (c !== null) warningCodes.push(c);
  }
  const ids: string[] = [];
  for (let i = 0; i < evSnap.idsLength(); i += 1) {
    const id = evSnap.ids(i);
    if (id !== null) ids.push(id);
  }
  const c = evSnap.center();
  const s = evSnap.size();
  const cp = evSnap.cameraPosition();
  const ct = evSnap.cameraTarget();
  const hp = evSnap.hitPoint();

  return {
    kind: evSnap.kind(),
    ids,
    layerId: evSnap.layerId(),
    nodeId: evSnap.nodeId(),
    markerId: evSnap.markerId(),
    markerKey: evSnap.markerKey(),
    markerState: evSnap.markerState(),
    monomerId: evSnap.monomerId(),
    label: evSnap.label(),
    center: c ? [c.x(), c.y(), c.z()] : null,
    size: s ? [s.x(), s.y(), s.z()] : null,
    cameraPosition: cp ? [cp.x(), cp.y(), cp.z()] : null,
    cameraTarget: ct ? [ct.x(), ct.y(), ct.z()] : null,
    commit: evSnap.commit(),
    hitPoint: hp ? [hp.x(), hp.y(), hp.z()] : null,
    button: evSnap.hasButton() ? evSnap.button() : null,
    distanceM: evSnap.distanceM(),
    fps: evSnap.fps(),
    visibleLayers: evSnap.visibleLayers(),
    totalLayers: evSnap.totalLayers(),
    drawCalls: evSnap.drawCalls(),
    vertices: evSnap.vertices(),
    maxTexturePx: evSnap.maxTexturePx(),
    gpuTier: evSnap.gpuTier(),
    light3dActive: evSnap.light3dActive(),
    originDistanceM: evSnap.originDistanceM(),
    mercatorClamped: evSnap.mercatorClamped(),
    memoryMb: evSnap.memoryMb(),
    warnings,
    warningCodes,
    diagnosticCode: evSnap.diagnosticCode(),
    diagnosticMessage: evSnap.diagnosticMessage(),
    fxDiagnosticCode: evSnap.fxDiagnosticCode(),
  };
}

// ---------------------------------------------------------------------------
// KitSnapshot ("DTKT") Native Scene3D FlatBuffers Codec
// ---------------------------------------------------------------------------

export interface KitPiece3dInput {
  uid?: string | null;
  name?: string | null;
  type?: string;
  pieceType?: string;
  piece_type?: string;
  options?: Record<string, unknown>;
  statesOptions?: Record<string, Record<string, unknown>>;
  states_options?: Record<string, Record<string, unknown>>;
  pieces?: KitPiece3dInput[];
}

export interface KitScene3dInput {
  type?: string;
  widgetType?: string;
  widget_type?: string;
  baseAssetsUrl?: string | null;
  base_assets_url?: string | null;
  options?: Record<string, unknown>;
  pieces?: KitPiece3dInput[];
  designWidth?: number;
  designHeight?: number;
}

type KitOptValueVal = kt.KitOptionEntryT["val"];

function encodeKitOptBox(val: unknown): { valType: kt.KitOptValue; val: KitOptValueVal } {
  if (val === null || val === undefined) {
    return { valType: kt.KitOptValue.NONE, val: null };
  }
  if (typeof val === "boolean") {
    return { valType: kt.KitOptValue.KitOptBool, val: new kt.KitOptBoolT(val) };
  }
  if (typeof val === "number") {
    if (!Number.isFinite(val)) {
      return { valType: kt.KitOptValue.KitOptFloat, val: new kt.KitOptFloatT(0) };
    }
    if (Number.isInteger(val) && Math.abs(val) <= 9007199254740991) {
      return { valType: kt.KitOptValue.KitOptInt, val: new kt.KitOptIntT(BigInt(val)) };
    }
    return { valType: kt.KitOptValue.KitOptFloat, val: new kt.KitOptFloatT(val) };
  }
  if (typeof val === "string") {
    return { valType: kt.KitOptValue.KitOptStr, val: new kt.KitOptStrT(val) };
  }
  if (Array.isArray(val)) {
    const items = val.map((item) => {
      const box = encodeKitOptBox(item);
      return new kt.KitOptValueBoxT(box.valType, box.val);
    });
    return { valType: kt.KitOptValue.KitOptVec, val: new kt.KitOptVecT(items) };
  }
  if (typeof val === "object") {
    const rec = val as Record<string, unknown>;
    const keys = Object.keys(rec);
    const isFileObj =
      keys.length > 0 &&
      !Array.isArray(rec.elementPath) &&
      ("__opt_type" in rec || "optType" in rec || "relativePath" in rec || "relativeDir" in rec) &&
      keys.every(
        (k) =>
          k === "__opt_type" ||
          k === "optType" ||
          k === "relativePath" ||
          k === "elementPath" ||
          k === "relativeDir",
      );
    if (isFileObj) {
      const optType =
        typeof rec.__opt_type === "string"
          ? rec.__opt_type
          : typeof rec.optType === "string"
            ? rec.optType
            : null;
      const relativePath = typeof rec.relativePath === "string" ? rec.relativePath : null;
      const elementPath = typeof rec.elementPath === "string" ? rec.elementPath : null;
      const relativeDir = typeof rec.relativeDir === "string" ? rec.relativeDir : null;
      return {
        valType: kt.KitOptValue.KitOptFile,
        val: new kt.KitOptFileT(optType, relativePath, elementPath, relativeDir),
      };
    }
    const entries: kt.KitOptionEntryT[] = [];
    for (const [k, v] of Object.entries(rec)) {
      if (v === undefined) continue;
      const box = encodeKitOptBox(v);
      entries.push(new kt.KitOptionEntryT(k, box.valType, box.val));
    }
    return { valType: kt.KitOptValue.KitOptMap, val: new kt.KitOptMapT(entries) };
  }
  return { valType: kt.KitOptValue.NONE, val: null };
}

function encodeKitOptionsMap(options: Record<string, unknown> | undefined): kt.KitOptionEntryT[] {
  if (!options) return [];
  const entries: kt.KitOptionEntryT[] = [];
  for (const [k, v] of Object.entries(options)) {
    if (v === undefined) continue;
    const box = encodeKitOptBox(v);
    entries.push(new kt.KitOptionEntryT(k, box.valType, box.val));
  }
  return entries;
}

function encodeKitPiece3dT(piece: KitPiece3dInput): kt.KitPiece3dT {
  const statesRaw = piece.statesOptions ?? piece.states_options ?? {};
  const statesEntries: kt.KitStateOptionsEntryT[] = [];
  for (const [stateKey, stateOpts] of Object.entries(statesRaw)) {
    if (stateOpts && typeof stateOpts === "object") {
      statesEntries.push(
        new kt.KitStateOptionsEntryT(stateKey, encodeKitOptionsMap(stateOpts)),
      );
    }
  }
  const pieceType = piece.pieceType ?? piece.piece_type ?? piece.type ?? "piece";
  const children = Array.isArray(piece.pieces) ? piece.pieces.map(encodeKitPiece3dT) : [];
  return new kt.KitPiece3dT(
    piece.uid ?? null,
    piece.name ?? null,
    pieceType,
    encodeKitOptionsMap(piece.options),
    statesEntries,
    children,
  );
}

export function encodeKitScene3DFb(kitTemplateInput: KitScene3dInput): Uint8Array {
  const widgetType =
    kitTemplateInput.widgetType ??
    kitTemplateInput.widget_type ??
    kitTemplateInput.type ??
    "widget.3d.city-builder";
  const baseAssetsUrl = kitTemplateInput.baseAssetsUrl ?? kitTemplateInput.base_assets_url ?? "/kits/assets";
  const scene3d = new kt.KitScene3dT(
    widgetType,
    baseAssetsUrl,
    encodeKitOptionsMap(kitTemplateInput.options),
    (kitTemplateInput.pieces ?? []).map(encodeKitPiece3dT),
  );
  const snap = new kt.KitSnapshotT();
  snap.kind = kt.KitKind.Scene3D;
  snap.designWidth = kitTemplateInput.designWidth ?? 1920;
  snap.designHeight = kitTemplateInput.designHeight ?? 1080;
  snap.visible = true;
  snap.scene3d = scene3d;
  return finishWithIdentifier(snap, DTKT_FILE_IDENTIFIER, 4096);
}

function decodeKitOptValue(valType: kt.KitOptValue, val: KitOptValueVal): unknown {
  if (val === null) return null;
  switch (valType) {
    case kt.KitOptValue.KitOptBool:
      return (val as kt.KitOptBoolT).val;
    case kt.KitOptValue.KitOptInt:
      return Number((val as kt.KitOptIntT).val);
    case kt.KitOptValue.KitOptFloat:
      return (val as kt.KitOptFloatT).val;
    case kt.KitOptValue.KitOptStr:
      return fbStr((val as kt.KitOptStrT).val);
    case kt.KitOptValue.KitOptFile: {
      const f = val as kt.KitOptFileT;
      const out: Record<string, unknown> = {};
      const optType = fbOptStr(f.optType);
      const relativePath = fbOptStr(f.relativePath);
      const elementPath = fbOptStr(f.elementPath);
      const relativeDir = fbOptStr(f.relativeDir);
      if (optType !== null) out.__opt_type = optType;
      if (relativePath !== null) out.relativePath = relativePath;
      if (elementPath !== null) out.elementPath = elementPath;
      if (relativeDir !== null) out.relativeDir = relativeDir;
      return out;
    }
    case kt.KitOptValue.KitOptVec:
      return (val as kt.KitOptVecT).items.map((box) => decodeKitOptValue(box.valType, box.val));
    case kt.KitOptValue.KitOptMap: {
      const obj: Record<string, unknown> = {};
      for (const entry of (val as kt.KitOptMapT).entries) {
        const key = fbStr(entry.key);
        if (key) obj[key] = decodeKitOptValue(entry.valType, entry.val);
      }
      return obj;
    }
    default:
      return null;
  }
}

function decodeKitOptionsList(entries: kt.KitOptionEntryT[]): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const entry of entries) {
    const key = fbStr(entry.key);
    if (key) {
      out[key] = decodeKitOptValue(entry.valType, entry.val);
    }
  }
  return out;
}

export interface DecodedKitPiece3d {
  uid: string | null;
  name: string | null;
  pieceType: string;
  options: Record<string, unknown>;
  statesOptions: Record<string, Record<string, unknown>>;
  pieces: DecodedKitPiece3d[];
}

export interface DecodedKitScene3d {
  widgetType: string;
  baseAssetsUrl: string | null;
  options: Record<string, unknown>;
  pieces: DecodedKitPiece3d[];
}

function decodeKitPiece3dT(p: kt.KitPiece3dT): DecodedKitPiece3d {
  const statesOptions: Record<string, Record<string, unknown>> = {};
  for (const st of p.statesOptions) {
    const sk = fbStr(st.stateKey);
    if (sk) {
      statesOptions[sk] = decodeKitOptionsList(st.options);
    }
  }
  return {
    uid: fbOptStr(p.uid),
    name: fbOptStr(p.name),
    pieceType: fbStr(p.pieceType),
    options: decodeKitOptionsList(p.options),
    statesOptions,
    pieces: p.pieces.map(decodeKitPiece3dT),
  };
}

export interface DecodedDtktSnapshot {
  kind: number;
  designWidth: number;
  designHeight: number;
  visible: boolean;
  passThrough: boolean;
  text: string | null;
  subtext: string | null;
  value: string | null;
  itemsCount: number;
  tableColumnsCount: number;
  tableRowsCount: number;
  scene3d: DecodedKitScene3d | null;
}

export function decodeDtkt(input: Uint8Array | ArrayBuffer): DecodedDtktSnapshot {
  const bb = assertFlatBuffersIdentifier(input, DTKT_FILE_IDENTIFIER);
  const kit = kt.KitSnapshot.getRootAsKitSnapshot(bb);
  const scene3dRaw = kit.scene3d();
  let scene3d: DecodedKitScene3d | null = null;
  if (scene3dRaw) {
    const unpacked = scene3dRaw.unpack();
    scene3d = {
      widgetType: fbStr(unpacked.widgetType),
      baseAssetsUrl: fbOptStr(unpacked.baseAssetsUrl),
      options: decodeKitOptionsList(unpacked.options),
      pieces: unpacked.pieces.map(decodeKitPiece3dT),
    };
  }
  return {
    kind: kit.kind(),
    designWidth: kit.designWidth(),
    designHeight: kit.designHeight(),
    visible: kit.visible(),
    passThrough: kit.passThrough(),
    text: kit.text(),
    subtext: kit.subtext(),
    value: kit.value(),
    itemsCount: kit.itemsLength(),
    tableColumnsCount: kit.tableColumnsLength(),
    tableRowsCount: kit.tableRowsLength(),
    scene3d,
  };
}

// ---------------------------------------------------------------------------
// PublishedProject ("DTPJ") Pure FlatBuffers Codec
// ---------------------------------------------------------------------------

function decodeRuntimeValue(val: pj.RuntimeValue | null): unknown {
  if (!val) return null;
  switch (val.kind()) {
    case pj.RuntimeKind.Null:
      return null;
    case pj.RuntimeKind.Boolean:
      return val.boolean();
    case pj.RuntimeKind.Number:
      return val.number();
    case pj.RuntimeKind.Text:
      return val.text() ?? "";
    case pj.RuntimeKind.List: {
      const out: unknown[] = [];
      for (let i = 0; i < val.itemsLength(); i += 1) {
        out.push(decodeRuntimeValue(val.items(i)));
      }
      return out;
    }
    case pj.RuntimeKind.Fields: {
      const obj: Record<string, unknown> = {};
      for (let i = 0; i < val.fieldsLength(); i += 1) {
        const field = val.fields(i);
        const key = field?.name();
        if (field && key) {
          obj[key] = decodeRuntimeValue(field.value());
        }
      }
      return obj;
    }
    default:
      return null;
  }
}

export function encodeRuntimeValueT(value: unknown, depth = 0): pj.RuntimeValueT {
  if (depth >= 56 || value === null || value === undefined) {
    return new pj.RuntimeValueT(pj.RuntimeKind.Null);
  }
  if (typeof value === "boolean") {
    return new pj.RuntimeValueT(pj.RuntimeKind.Boolean, value);
  }
  if (typeof value === "number") {
    if (!Number.isFinite(value)) return new pj.RuntimeValueT(pj.RuntimeKind.Null);
    return new pj.RuntimeValueT(pj.RuntimeKind.Number, false, value);
  }
  if (typeof value === "string") {
    return new pj.RuntimeValueT(pj.RuntimeKind.Text, false, 0, value);
  }
  if (Array.isArray(value)) {
    return new pj.RuntimeValueT(
      pj.RuntimeKind.List,
      false,
      0,
      null,
      value.map((item) => encodeRuntimeValueT(item, depth + 1)),
    );
  }
  if (typeof value === "object") {
    const fields: pj.RuntimeFieldT[] = [];
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      if (v === undefined || typeof v === "function" || typeof v === "symbol") continue;
      fields.push(new pj.RuntimeFieldT(k, encodeRuntimeValueT(v, depth + 1)));
    }
    return new pj.RuntimeValueT(pj.RuntimeKind.Fields, false, 0, null, [], fields);
  }
  return new pj.RuntimeValueT(pj.RuntimeKind.Null);
}

export interface DeploymentSettingsData {
  watermarkEnabled?: boolean;
  watermarkText?: string | null;
  expiresAtMs?: number;
  oemTitle?: string | null;
  oemNavIcon?: string | null;
  oemLoadingLogo?: string | null;
  oemLoginBg?: string | null;
  showToolbar?: boolean;
  syncMode?: "realtime" | "manual";
  accessMode?: "directAndIframe" | "directOnly" | "iframeWhitelist";
  iframeWhitelist?: string[];
  guestMode?: boolean;
  guestPasswordRequired?: boolean;
  guestPassword?: string | null;
  mobileScale?: boolean;
  customSlug?: string | null;
  cloudRenderEnabled?: boolean;
  cloudMaxConcurrency?: number;
  cloudOverflowUrl?: string | null;
  stunTurnUrls?: string[];
  editLocked?: boolean;
  projectCode?: string | null;
  validityMode?: "permanent" | "customExpiry";
  cloudQuality?: "auto" | "high" | "balanced" | "fluency";
  cloudResolution?: string | null;
  cloudAspect?: string | null;
}

export interface PublishedAssetRefData {
  key: string;
  url: string;
  mimeType?: string | null;
  byteLen?: number;
  sha256?: string | null;
}

export interface DtpjBoardEncodeInput {
  id: string;
  name: string;
  canvasSnapshot: Uint8Array;
  textures?: Array<{ key: string; url: string }>;
  runtime?: unknown;
}

export interface DtpjEncodeInput {
  name: string;
  boards: DtpjBoardEncodeInput[];
  draftRevision?: string | null;
  runtime?: unknown[];
  projectId?: string | null;
  publishedSlug?: string | null;
  publishedRevision?: string | null;
  exportedAtMs?: number;
  deployment?: DeploymentSettingsData | null;
  assets?: PublishedAssetRefData[];
}

export function encodeDeploymentSettingsT(input: DeploymentSettingsData): pj.DeploymentSettingsT {
  const ds = new pj.DeploymentSettingsT();
  if (input.watermarkEnabled !== undefined) ds.watermarkEnabled = input.watermarkEnabled;
  if (input.watermarkText !== undefined) ds.watermarkText = input.watermarkText;
  const resolvedValidityMode =
    input.validityMode === "customExpiry" ||
    (input.validityMode === undefined &&
      typeof input.expiresAtMs === "number" &&
      Number.isFinite(input.expiresAtMs) &&
      input.expiresAtMs > 0)
      ? pj.DeploymentValidityMode.CustomExpiry
      : pj.DeploymentValidityMode.Permanent;
  ds.validityMode = resolvedValidityMode;
  if (resolvedValidityMode === pj.DeploymentValidityMode.CustomExpiry) {
    if (input.expiresAtMs !== undefined && Number.isFinite(input.expiresAtMs)) {
      ds.expiresAtMs = BigInt(Math.max(0, Math.trunc(input.expiresAtMs)));
    }
  } else {
    ds.expiresAtMs = BigInt(0);
  }
  if (input.oemTitle !== undefined) ds.oemTitle = input.oemTitle;
  if (input.oemNavIcon !== undefined) ds.oemNavIcon = input.oemNavIcon;
  if (input.oemLoadingLogo !== undefined) ds.oemLoadingLogo = input.oemLoadingLogo;
  if (input.oemLoginBg !== undefined) ds.oemLoginBg = input.oemLoginBg;
  if (input.showToolbar !== undefined) ds.showToolbar = input.showToolbar;
  if (input.syncMode !== undefined) {
    ds.syncMode =
      input.syncMode === "manual" ? pj.DeploymentSyncMode.Manual : pj.DeploymentSyncMode.Realtime;
  }
  if (input.accessMode !== undefined) {
    ds.accessMode =
      input.accessMode === "directOnly"
        ? pj.DeploymentAccessMode.DirectOnly
        : input.accessMode === "iframeWhitelist"
          ? pj.DeploymentAccessMode.IframeWhitelist
          : pj.DeploymentAccessMode.DirectAndIframe;
  }
  if (input.iframeWhitelist) ds.iframeWhitelist = input.iframeWhitelist;
  if (input.guestMode !== undefined) ds.guestMode = input.guestMode;
  if (input.guestPasswordRequired !== undefined) {
    ds.guestPasswordRequired = input.guestPasswordRequired;
  }
  if (input.guestPassword !== undefined) ds.guestPassword = input.guestPassword;
  if (input.mobileScale !== undefined) ds.mobileScale = input.mobileScale;
  if (input.customSlug !== undefined) ds.customSlug = input.customSlug;
  if (input.cloudRenderEnabled !== undefined) ds.cloudRenderEnabled = input.cloudRenderEnabled;
  if (input.cloudMaxConcurrency !== undefined) ds.cloudMaxConcurrency = input.cloudMaxConcurrency;
  if (input.cloudOverflowUrl !== undefined) ds.cloudOverflowUrl = input.cloudOverflowUrl;
  if (input.stunTurnUrls) ds.stunTurnUrls = input.stunTurnUrls;
  if (input.editLocked !== undefined) ds.editLocked = input.editLocked;
  if (input.projectCode !== undefined) ds.projectCode = input.projectCode;
  if (input.cloudQuality !== undefined) {
    ds.cloudQuality =
      input.cloudQuality === "high"
        ? pj.CloudRenderQuality.High
        : input.cloudQuality === "balanced"
          ? pj.CloudRenderQuality.Balanced
          : input.cloudQuality === "fluency"
            ? pj.CloudRenderQuality.Fluency
            : pj.CloudRenderQuality.Auto;
  }
  if (input.cloudResolution !== undefined) ds.cloudResolution = input.cloudResolution;
  if (input.cloudAspect !== undefined) ds.cloudAspect = input.cloudAspect;
  return ds;
}

export function encodeDtpjFb(input: DtpjEncodeInput): Uint8Array {
  const boards = input.boards.map(
    (b) =>
      new pj.PublishedBoardT(
        b.id,
        b.name,
        [...b.canvasSnapshot],
        (b.textures ?? []).map((t) => new pj.TextureAssetT(t.key, t.url)),
      ),
  );
  const hasExplicitBoardRuntime =
    input.boards.length > 0 &&
    input.boards.every((b) => b.runtime !== undefined || b.canvasSnapshot.byteLength === 0);
  const runtimeValues = input.runtime
    ? input.runtime.map((r) => encodeRuntimeValueT(r))
    : hasExplicitBoardRuntime
      ? input.boards.map((b) => encodeRuntimeValueT(b.runtime ?? { view: "board", cuboids: [] }))
      : [];

  const assets = (input.assets ?? []).map(
    (a) =>
      new pj.PublishedAssetRefT(
        a.key,
        a.url,
        a.mimeType ?? null,
        BigInt(Math.trunc(a.byteLen ?? 0)),
        a.sha256 ?? null,
      ),
  );

  const root = new pj.PublishedProjectT(
    input.name,
    boards,
    input.draftRevision ?? null,
    runtimeValues,
    input.projectId ?? null,
    input.publishedSlug ?? null,
    input.publishedRevision ?? null,
    BigInt(Math.trunc(input.exportedAtMs ?? Date.now())),
    input.deployment ? encodeDeploymentSettingsT(input.deployment) : null,
    assets,
  );
  return finishWithIdentifier(root, DTPJ_FILE_IDENTIFIER, 4096);
}

export interface DecodedDtpjBoard {
  id: string;
  name: string;
  canvasSnapshotByteLength: number;
  dtcd: DecodedDtcdSnapshot;
  textures: Array<{ key: string; url: string }>;
}

export interface DecodedDraftDtpjBoard {
  id: string;
  name: string;
  canvasSnapshotByteLength: number;
  dtcd: DecodedDtcdSnapshot | null;
  textures: Array<{ key: string; url: string }>;
}

export interface DecodedDtpjProject {
  name: string;
  draftRevision: string | null;
  projectId: string | null;
  publishedSlug: string | null;
  publishedRevision: string | null;
  exportedAtMs: number;
  deployment: DeploymentSettingsData | null;
  assets: PublishedAssetRefData[];
  boardsLength: number;
  boards: DecodedDtpjBoard[];
  runtimeLength: number;
  runtime: unknown[];
}

export interface DecodedDraftDtpjProject extends Omit<DecodedDtpjProject, "boards"> {
  boards: DecodedDraftDtpjBoard[];
}

function decodeDtpjInternal(
  input: Uint8Array | ArrayBuffer,
  allowEmptyCanvas: boolean,
): DecodedDraftDtpjProject {
  const bb = assertFlatBuffersIdentifier(input, DTPJ_FILE_IDENTIFIER);
  const project = pj.PublishedProject.getRootAsPublishedProject(bb);

  const name = project.name();
  if (!name) {
    throw new Error("Invalid DTPJ buffer: missing required project name");
  }
  const boardsLength = project.boardsLength();
  if (boardsLength < 1) {
    throw new Error(`Invalid DTPJ buffer: expected >= 1 board, got ${boardsLength}`);
  }

  const boards: DecodedDraftDtpjBoard[] = [];
  for (let i = 0; i < boardsLength; i += 1) {
    const board = project.boards(i);
    if (!board) {
      throw new Error(`Invalid DTPJ buffer: null board at index ${i}`);
    }
    const boardId = board.id();
    const boardName = board.name();
    if (!boardId || !boardName) {
      throw new Error(`Invalid DTPJ buffer: board[${i}] missing required id or name`);
    }
    const snapshot = board.canvasSnapshotArray();
    const byteLen = snapshot?.byteLength ?? 0;
    let dtcd: DecodedDtcdSnapshot | null = null;
    if (byteLen === 0) {
      if (!allowEmptyCanvas) {
        throw new Error(`Invalid DTPJ buffer: board[${i}] missing canvas_snapshot`);
      }
    } else if (snapshot) {
      dtcd = decodeDtcd(snapshot);
    }

    const textures: Array<{ key: string; url: string }> = [];
    for (let t = 0; t < board.texturesLength(); t += 1) {
      const tex = board.textures(t);
      const key = tex?.key();
      const url = tex?.url();
      if (key && url) {
        textures.push({ key, url });
      }
    }

    boards.push({
      id: boardId,
      name: boardName,
      canvasSnapshotByteLength: byteLen,
      dtcd,
      textures,
    });
  }

  const runtimeLength = project.runtimeLength();
  const runtime: unknown[] = [];
  for (let i = 0; i < runtimeLength; i += 1) {
    runtime.push(decodeRuntimeValue(project.runtime(i)));
  }

  const dsRaw = project.deployment();
  let deployment: DeploymentSettingsData | null = null;
  if (dsRaw) {
    const ds = dsRaw.unpack();
    const expiresAtMs = Number(ds.expiresAtMs);
    deployment = {
      watermarkEnabled: ds.watermarkEnabled,
      watermarkText: fbOptStr(ds.watermarkText),
      expiresAtMs,
      oemTitle: fbOptStr(ds.oemTitle),
      oemNavIcon: fbOptStr(ds.oemNavIcon),
      oemLoadingLogo: fbOptStr(ds.oemLoadingLogo),
      oemLoginBg: fbOptStr(ds.oemLoginBg),
      showToolbar: ds.showToolbar,
      syncMode: ds.syncMode === pj.DeploymentSyncMode.Manual ? "manual" : "realtime",
      accessMode:
        ds.accessMode === pj.DeploymentAccessMode.DirectOnly
          ? "directOnly"
          : ds.accessMode === pj.DeploymentAccessMode.IframeWhitelist
            ? "iframeWhitelist"
            : "directAndIframe",
      iframeWhitelist: ds.iframeWhitelist,
      guestMode: ds.guestMode,
      guestPasswordRequired: ds.guestPasswordRequired,
      guestPassword: fbOptStr(ds.guestPassword),
      mobileScale: ds.mobileScale,
      customSlug: fbOptStr(ds.customSlug),
      cloudRenderEnabled: ds.cloudRenderEnabled,
      cloudMaxConcurrency: ds.cloudMaxConcurrency,
      cloudOverflowUrl: fbOptStr(ds.cloudOverflowUrl),
      stunTurnUrls: ds.stunTurnUrls,
      editLocked: ds.editLocked,
      projectCode: fbOptStr(ds.projectCode),
      validityMode:
        ds.validityMode === pj.DeploymentValidityMode.CustomExpiry || expiresAtMs > 0
          ? "customExpiry"
          : "permanent",
      cloudQuality:
        ds.cloudQuality === pj.CloudRenderQuality.High
          ? "high"
          : ds.cloudQuality === pj.CloudRenderQuality.Balanced
            ? "balanced"
            : ds.cloudQuality === pj.CloudRenderQuality.Fluency
              ? "fluency"
              : "auto",
      cloudResolution: fbOptStr(ds.cloudResolution),
      cloudAspect: fbOptStr(ds.cloudAspect),
    };
  }

  const assets: PublishedAssetRefData[] = [];
  for (let i = 0; i < project.assetsLength(); i += 1) {
    const a = project.assets(i);
    if (!a) continue;
    assets.push({
      key: a.key() ?? "",
      url: a.url() ?? "",
      mimeType: a.mimeType(),
      byteLen: Number(a.byteLen()),
      sha256: a.sha256(),
    });
  }

  return {
    name,
    draftRevision: project.draftRevision(),
    projectId: project.projectId(),
    publishedSlug: project.publishedSlug(),
    publishedRevision: project.publishedRevision(),
    exportedAtMs: Number(project.exportedAtMs()),
    deployment,
    assets,
    boardsLength,
    boards,
    runtimeLength,
    runtime,
  };
}

export function decodeDraftDtpj(input: Uint8Array | ArrayBuffer): DecodedDraftDtpjProject {
  return decodeDtpjInternal(input, true);
}

export function decodeDtpj(input: Uint8Array | ArrayBuffer): DecodedDtpjProject {
  const draft = decodeDtpjInternal(input, false);
  return {
    ...draft,
    boards: draft.boards as DecodedDtpjBoard[],
  };
}

export function decodeDeploymentFb(input: Uint8Array | ArrayBuffer): DecodedDtpjProject {
  return decodeDtpj(input);
}

// ---------------------------------------------------------------------------
// ProjectCatalogEnvelope ("DTPC") Pure FlatBuffers Codec
// ---------------------------------------------------------------------------

export interface ProjectRecordMetaData {
  id: string;
  name: string;
  kind: "project" | "folder";
  folderId: string | null;
  tags: string[];
  templateId: string | null;
  draftRevision: string | null;
  publishedSlug: string | null;
  publishedHash: string | null;
  createdAtMs: number;
  updatedAtMs: number;
  dtpjSummary: Uint8Array | null;
}

export interface ProjectTemplateItemData {
  id: string;
  category: "visualization" | "twin";
  name: string;
  description: string | null;
  suggestedName: string | null;
  dtpjSnapshot: Uint8Array;
  dtpj: DecodedDraftDtpjProject | null;
}

export interface AssetUploadData {
  url: string;
  key: string | null;
  sha256: string | null;
  byteLen: number;
  mimeType: string | null;
}

export interface ProjectUpsertEncodeInput {
  name?: string | null;
  kind?: "project" | "folder";
  folderId?: string | null;
  tags?: string[];
  templateId?: string | null;
  expectedRevision?: string | null;
  dtpjSnapshot?: Uint8Array | null;
  clearScene?: boolean;
}

function encodeProjectUpsertFbInternal(
  input: ProjectUpsertEncodeInput,
  forceHasKind: boolean,
): Uint8Array {
  const builder = new flatbuffers.Builder(input.dtpjSnapshot?.byteLength ? input.dtpjSnapshot.byteLength + 512 : 512);
  const nameOff = typeof input.name === "string" ? builder.createString(input.name) : 0;
  const hasKind = forceHasKind || input.kind !== undefined;
  const kind =
    input.kind === "folder" ? pc.ProjectEntryKind.Folder : pc.ProjectEntryKind.Project;

  const clearFolderId = input.folderId === null;
  const folderIdOff =
    typeof input.folderId === "string" && input.folderId.length > 0
      ? builder.createString(input.folderId)
      : 0;

  const hasTags = input.tags !== undefined;
  const tagsOff = input.tags
    ? pc.ProjectUpsertMsg.createTagsVector(
        builder,
        input.tags.map((t) => builder.createString(t)),
      )
    : 0;

  const templateIdOff =
    typeof input.templateId === "string" && input.templateId.length > 0
      ? builder.createString(input.templateId)
      : 0;
  const clearExpectedRevision = input.expectedRevision === null;
  const expectedRevisionOff =
    typeof input.expectedRevision === "string" && input.expectedRevision.length > 0
      ? builder.createString(input.expectedRevision)
      : 0;

  const dtpjOff = input.dtpjSnapshot?.length
    ? pc.ProjectUpsertMsg.createDtpjSnapshotVector(builder, input.dtpjSnapshot)
    : 0;

  pc.ProjectUpsertMsg.startProjectUpsertMsg(builder);
  if (nameOff) pc.ProjectUpsertMsg.addName(builder, nameOff);
  if (hasKind) {
    pc.ProjectUpsertMsg.addKind(builder, kind);
    pc.ProjectUpsertMsg.addHasKind(builder, true);
  }
  if (folderIdOff) pc.ProjectUpsertMsg.addFolderId(builder, folderIdOff);
  if (clearFolderId) pc.ProjectUpsertMsg.addClearFolderId(builder, true);
  if (tagsOff) pc.ProjectUpsertMsg.addTags(builder, tagsOff);
  if (hasTags) pc.ProjectUpsertMsg.addHasTags(builder, true);
  if (templateIdOff) pc.ProjectUpsertMsg.addTemplateId(builder, templateIdOff);
  if (expectedRevisionOff) pc.ProjectUpsertMsg.addExpectedRevision(builder, expectedRevisionOff);
  if (clearExpectedRevision) pc.ProjectUpsertMsg.addClearExpectedRevision(builder, true);
  if (dtpjOff) pc.ProjectUpsertMsg.addDtpjSnapshot(builder, dtpjOff);
  if (input.clearScene) pc.ProjectUpsertMsg.addClearScene(builder, true);
  const upsertOff = pc.ProjectUpsertMsg.endProjectUpsertMsg(builder);

  pc.ProjectCatalogEnvelope.startProjectCatalogEnvelope(builder);
  pc.ProjectCatalogEnvelope.addKind(builder, pc.CatalogMessageKind.ProjectUpsert);
  pc.ProjectCatalogEnvelope.addProjectUpsert(builder, upsertOff);
  const root = pc.ProjectCatalogEnvelope.endProjectCatalogEnvelope(builder);
  pc.ProjectCatalogEnvelope.finishProjectCatalogEnvelopeBuffer(builder, root);
  return builder.asUint8Array().slice();
}

export function encodeProjectCreateFb(
  input: ProjectUpsertEncodeInput & { name: string },
): Uint8Array {
  return encodeProjectUpsertFbInternal(input, true);
}

export function encodeProjectPatchFb(input: ProjectUpsertEncodeInput): Uint8Array {
  return encodeProjectUpsertFbInternal(input, false);
}

/**
 * Encodes a `TwinSceneDocumentInput` into a full `DTPJ` board snapshot wrapped inside
 * a `DTPC` `ProjectUpsert` envelope suitable for `PATCH /api/projects/:id`.
 */
export function encodeTwinSceneProjectPatchDtpcFb(
  doc: TwinSceneDocumentInput,
  options: TwinSceneEncodeOptions & {
    projectName?: string;
    expectedRevision?: string | null;
    deployment?: DeploymentSettingsData | null;
  } = {},
): Uint8Array {
  const dtcdBytes = encodeTwinSceneDocumentFb(doc, {
    ...options,
    wrapInBoardLayer: options.wrapInBoardLayer ?? true,
  });
  const dtpjBytes = encodeDtpjFb({
    name: options.projectName ?? "3D场景项目",
    boards: [
      {
        id: options.boardId ?? "board-1",
        name: options.boardName ?? "看板 1",
        canvasSnapshot: dtcdBytes,
      },
    ],
    deployment: options.deployment ?? null,
  });
  return encodeProjectPatchFb({
    name: options.projectName,
    expectedRevision: options.expectedRevision,
    dtpjSnapshot: dtpjBytes,
  });
}

function toRecordMetaT(meta: ProjectRecordMetaData): pc.ProjectRecordMetaT {
  return new pc.ProjectRecordMetaT(
    meta.id,
    meta.name,
    meta.kind === "folder" ? pc.ProjectEntryKind.Folder : pc.ProjectEntryKind.Project,
    meta.folderId,
    meta.tags,
    meta.templateId,
    meta.draftRevision,
    meta.publishedSlug,
    meta.publishedHash,
    BigInt(Math.trunc(meta.createdAtMs)),
    BigInt(Math.trunc(meta.updatedAtMs)),
    meta.dtpjSummary ? [...meta.dtpjSummary] : [],
  );
}

export function encodeProjectDetailEnvelopeFb(
  meta: ProjectRecordMetaData,
  dtpjSnapshot?: Uint8Array | null,
): Uint8Array {
  const env = new pc.ProjectCatalogEnvelopeT(
    pc.CatalogMessageKind.ProjectDetail,
    null,
    new pc.ProjectDetailMsgT(toRecordMetaT(meta), dtpjSnapshot ? [...dtpjSnapshot] : []),
  );
  return finishWithIdentifier(env, DTPC_FILE_IDENTIFIER, 1024);
}

export function encodeProjectListEnvelopeFb(items: ProjectRecordMetaData[]): Uint8Array {
  const env = new pc.ProjectCatalogEnvelopeT(
    pc.CatalogMessageKind.ProjectList,
    new pc.ProjectListMsgT(items.map(toRecordMetaT)),
  );
  return finishWithIdentifier(env, DTPC_FILE_IDENTIFIER, 1024);
}

export function encodeTemplateCatalogEnvelopeFb(
  templates: Array<{
    id: string;
    category: "visualization" | "twin";
    name: string;
    description?: string | null;
    suggestedName?: string | null;
    dtpjSnapshot: Uint8Array;
  }>,
): Uint8Array {
  const env = new pc.ProjectCatalogEnvelopeT(
    pc.CatalogMessageKind.TemplateCatalog,
    null,
    null,
    null,
    new pc.ProjectTemplateCatalogMsgT(
      templates.map(
        (t) =>
          new pc.ProjectTemplateItemT(
            t.id,
            t.category === "twin"
              ? pc.TemplateCategoryKind.Twin
              : pc.TemplateCategoryKind.Visualization,
            t.name,
            t.description ?? null,
            t.suggestedName ?? null,
            [...t.dtpjSnapshot],
          ),
      ),
    ),
  );
  return finishWithIdentifier(env, DTPC_FILE_IDENTIFIER, 2048);
}

export function encodeAssetUploadEnvelopeFb(asset: AssetUploadData): Uint8Array {
  const env = new pc.ProjectCatalogEnvelopeT(
    pc.CatalogMessageKind.AssetUpload,
    null,
    null,
    null,
    null,
    new pc.AssetUploadMsgT(
      asset.url,
      asset.key,
      asset.sha256,
      BigInt(Math.trunc(asset.byteLen)),
      asset.mimeType,
    ),
  );
  return finishWithIdentifier(env, DTPC_FILE_IDENTIFIER, 512);
}

export function encodeCatalogErrorEnvelopeFb(message: string): Uint8Array {
  const env = new pc.ProjectCatalogEnvelopeT(
    pc.CatalogMessageKind.Error,
    null,
    null,
    null,
    null,
    null,
    message,
  );
  return finishWithIdentifier(env, DTPC_FILE_IDENTIFIER, 256);
}

function decodeRecordMetaT(m: pc.ProjectRecordMetaT): ProjectRecordMetaData {
  return {
    id: fbStr(m.id),
    name: fbStr(m.name),
    kind: m.kind === pc.ProjectEntryKind.Folder ? "folder" : "project",
    folderId: fbOptStr(m.folderId),
    tags: m.tags,
    templateId: fbOptStr(m.templateId),
    draftRevision: fbOptStr(m.draftRevision),
    publishedSlug: fbOptStr(m.publishedSlug),
    publishedHash: fbOptStr(m.publishedHash),
    createdAtMs: Number(m.createdAtMs),
    updatedAtMs: Number(m.updatedAtMs),
    dtpjSummary: m.dtpjSummary.length > 0 ? Uint8Array.from(m.dtpjSummary) : null,
  };
}

export interface DecodedProjectCatalogEnvelope {
  kind: "projectList" | "projectDetail" | "projectUpsert" | "templateCatalog" | "assetUpload" | "error";
  projectList?: ProjectRecordMetaData[];
  projectDetail?: {
    meta: ProjectRecordMetaData;
    dtpjSnapshot: Uint8Array | null;
    dtpj: DecodedDraftDtpjProject | null;
  };
  projectUpsert?: {
    name: string | null;
    kind: "project" | "folder";
    hasKind: boolean;
    folderId: string | null;
    clearFolderId: boolean;
    tags: string[];
    hasTags: boolean;
    templateId: string | null;
    expectedRevision: string | null;
    clearExpectedRevision: boolean;
    dtpjSnapshot: Uint8Array | null;
    clearScene: boolean;
  };
  templates?: ProjectTemplateItemData[];
  assetUpload?: AssetUploadData;
  errorMessage?: string | null;
}

export function decodeProjectEnvelopeFb(
  input: Uint8Array | ArrayBuffer,
): DecodedProjectCatalogEnvelope {
  const bb = assertFlatBuffersIdentifier(input, DTPC_FILE_IDENTIFIER);
  const env = pc.ProjectCatalogEnvelope.getRootAsProjectCatalogEnvelope(bb).unpack();

  switch (env.kind) {
    case pc.CatalogMessageKind.ProjectList:
      return {
        kind: "projectList",
        projectList: (env.projectList?.items ?? []).map(decodeRecordMetaT),
      };
    case pc.CatalogMessageKind.ProjectDetail: {
      const detail = env.projectDetail;
      if (!detail || !detail.meta) {
        throw new Error("Invalid DTPC ProjectDetail: missing meta");
      }
      const dtpjBytes =
        detail.dtpjSnapshot.length > 0 ? Uint8Array.from(detail.dtpjSnapshot) : null;
      return {
        kind: "projectDetail",
        projectDetail: {
          meta: decodeRecordMetaT(detail.meta),
          dtpjSnapshot: dtpjBytes,
          dtpj: dtpjBytes ? decodeDraftDtpj(dtpjBytes) : null,
        },
      };
    }
    case pc.CatalogMessageKind.ProjectUpsert: {
      const u = env.projectUpsert;
      if (!u) {
        throw new Error("Invalid DTPC ProjectUpsert: missing payload");
      }
      return {
        kind: "projectUpsert",
        projectUpsert: {
          name: fbOptStr(u.name),
          kind: u.kind === pc.ProjectEntryKind.Folder ? "folder" : "project",
          hasKind: u.hasKind,
          folderId: fbOptStr(u.folderId),
          clearFolderId: u.clearFolderId,
          tags: u.tags,
          hasTags: u.hasTags,
          templateId: fbOptStr(u.templateId),
          expectedRevision: fbOptStr(u.expectedRevision),
          clearExpectedRevision: u.clearExpectedRevision,
          dtpjSnapshot: u.dtpjSnapshot.length > 0 ? Uint8Array.from(u.dtpjSnapshot) : null,
          clearScene: u.clearScene,
        },
      };
    }
    case pc.CatalogMessageKind.TemplateCatalog:
      return {
        kind: "templateCatalog",
        templates: (env.templateCatalog?.templates ?? []).map((t) => {
          const snap = Uint8Array.from(t.dtpjSnapshot);
          return {
            id: fbStr(t.id),
            category:
              t.category === pc.TemplateCategoryKind.Twin ? "twin" : "visualization",
            name: fbStr(t.name),
            description: fbOptStr(t.description),
            suggestedName: fbOptStr(t.suggestedName),
            dtpjSnapshot: snap,
            dtpj: snap.byteLength > 0 ? decodeDraftDtpj(snap) : null,
          };
        }),
      };
    case pc.CatalogMessageKind.AssetUpload: {
      const a = env.assetUpload;
      if (!a) {
        throw new Error("Invalid DTPC AssetUpload: missing payload");
      }
      return {
        kind: "assetUpload",
        assetUpload: {
          url: fbStr(a.url),
          key: fbOptStr(a.key),
          sha256: fbOptStr(a.sha256),
          byteLen: Number(a.byteLen),
          mimeType: fbOptStr(a.mimeType),
        },
      };
    }
    case pc.CatalogMessageKind.Error:
      return {
        kind: "error",
        errorMessage: fbOptStr(env.errorMessage),
      };
    default:
      throw new Error(`Unknown DTPC CatalogMessageKind: ${env.kind}`);
  }
}

export function decodeTemplatesEnvelopeFb(
  input: Uint8Array | ArrayBuffer,
): ProjectTemplateItemData[] {
  const decoded = decodeProjectEnvelopeFb(input);
  if (decoded.kind !== "templateCatalog" || !decoded.templates) {
    throw new Error(`Expected DTPC TemplateCatalog, got "${decoded.kind}"`);
  }
  return decoded.templates;
}

export function decodeAssetUploadFb(input: Uint8Array | ArrayBuffer): AssetUploadData {
  const decoded = decodeProjectEnvelopeFb(input);
  if (decoded.kind !== "assetUpload" || !decoded.assetUpload) {
    throw new Error(`Expected DTPC AssetUpload, got "${decoded.kind}"`);
  }
  return decoded.assetUpload;
}

// ---------------------------------------------------------------------------
// DataFeedEnvelope ("DTDF") Pure FlatBuffers Codec
// ---------------------------------------------------------------------------

export type DataValueTs =
  | null
  | boolean
  | number
  | bigint
  | string
  | Uint8Array
  | DataValueTs[]
  | { [key: string]: DataValueTs };

export function encodeDataValueT(value: DataValueTs): df.DataValueT {
  if (value === null || value === undefined) {
    return new df.DataValueT(df.DataValueKind.Null);
  }
  if (typeof value === "boolean") {
    return new df.DataValueT(df.DataValueKind.Boolean, value);
  }
  if (typeof value === "bigint") {
    return new df.DataValueT(df.DataValueKind.Int, false, value);
  }
  if (typeof value === "number") {
    if (!Number.isFinite(value)) return new df.DataValueT(df.DataValueKind.Null);
    if (Number.isInteger(value) && Math.abs(value) <= 9007199254740991) {
      return new df.DataValueT(df.DataValueKind.Int, false, BigInt(value));
    }
    return new df.DataValueT(df.DataValueKind.Float, false, BigInt(0), value);
  }
  if (typeof value === "string") {
    return new df.DataValueT(df.DataValueKind.Text, false, BigInt(0), 0, value);
  }
  if (value instanceof Uint8Array) {
    return new df.DataValueT(df.DataValueKind.Bytes, false, BigInt(0), 0, null, [...value]);
  }
  if (Array.isArray(value)) {
    return new df.DataValueT(
      df.DataValueKind.List,
      false,
      BigInt(0),
      0,
      null,
      [],
      value.map(encodeDataValueT),
    );
  }
  const mapEntries: df.DataKvEntryT[] = [];
  for (const [k, v] of Object.entries(value)) {
    if (v === undefined) continue;
    mapEntries.push(new df.DataKvEntryT(k, encodeDataValueT(v)));
  }
  return new df.DataValueT(df.DataValueKind.Map, false, BigInt(0), 0, null, [], [], mapEntries);
}

export function decodeDataValueT(val: df.DataValueT | null | undefined): DataValueTs {
  if (!val) return null;
  switch (val.kind) {
    case df.DataValueKind.Null:
      return null;
    case df.DataValueKind.Boolean:
      return val.boolVal;
    case df.DataValueKind.Int:
      return Number(val.intVal);
    case df.DataValueKind.Float:
      return val.floatVal;
    case df.DataValueKind.Text:
      return fbStr(val.textVal);
    case df.DataValueKind.Bytes:
      return Uint8Array.from(val.bytesVal);
    case df.DataValueKind.List:
      return val.listVal.map(decodeDataValueT);
    case df.DataValueKind.Map: {
      const out: { [key: string]: DataValueTs } = {};
      for (const entry of val.mapVal) {
        const key = fbStr(entry.key);
        if (key) out[key] = decodeDataValueT(entry.value);
      }
      return out;
    }
    default:
      return null;
  }
}

export interface DataParsedTableData {
  sheets?: string[];
  activeSheet?: string | null;
  columns: string[];
  rows: DataValueTs[][];
}

export function encodeDataParsedTableT(table: DataParsedTableData): df.DataParsedTableT {
  return new df.DataParsedTableT(
    table.sheets ?? [],
    table.activeSheet ?? null,
    table.columns,
    table.rows.map((row) => new df.DataRowT(row.map(encodeDataValueT))),
  );
}

export function decodeDataParsedTableT(
  table: df.DataParsedTableT | null | undefined,
): DataParsedTableData | null {
  if (!table) return null;
  return {
    sheets: table.sheets,
    activeSheet: fbOptStr(table.activeSheet),
    columns: table.columns,
    rows: table.rows.map((r) => r.cells.map(decodeDataValueT)),
  };
}

export type DataFeedEnvelopeInput =
  | {
      kind: "proxyRequest";
      url: string;
      method?: string;
      headers?: Array<{ name: string; value: string }>;
      query?: Array<{ name: string; value: string }>;
      bodyBytes?: Uint8Array;
      bodyContentType?: string | null;
      timeoutMs?: number;
      parseFormat?: "json" | "csv" | "xlsx" | "text" | "geojson" | null;
    }
  | {
      kind: "proxyResponse";
      status?: number;
      headers?: Array<{ name: string; value: string }>;
      bodyBytes?: Uint8Array;
      bodyText?: string | null;
      parsedTable?: DataParsedTableData | null;
      elapsedMs?: number;
      bodyValue?: DataValueTs;
    }
  | {
      kind: "parseRequest";
      format: "json" | "csv" | "xlsx" | "text" | "geojson";
      filename?: string | null;
      contentBytes: Uint8Array;
      delimiter?: string | null;
      sheetName?: string | null;
      headerRow?: boolean;
    }
  | {
      kind: "parseResponse";
      table: DataParsedTableData;
    }
  | {
      kind: "streamFrame";
      sourceId: string;
      sequence: number;
      timestampMs: number;
      mode?: "replace" | "append";
      table?: DataParsedTableData | null;
      payload?: DataValueTs;
    }
  | {
      kind: "error";
      errorMessage: string;
    };

function mapParseFormat(f: "json" | "csv" | "xlsx" | "text" | "geojson" | undefined | null): df.DataParseFormat {
  switch (f) {
    case "csv":
      return df.DataParseFormat.Csv;
    case "xlsx":
      return df.DataParseFormat.Xlsx;
    case "text":
      return df.DataParseFormat.Text;
    case "geojson":
      return df.DataParseFormat.GeoJson;
    default:
      return df.DataParseFormat.Json;
  }
}

export function encodeDataFeedFb(input: DataFeedEnvelopeInput): Uint8Array {
  const env = new df.DataFeedEnvelopeT();
  switch (input.kind) {
    case "proxyRequest":
      env.kind = df.DataFeedKind.ProxyRequest;
      env.proxyRequest = new df.DataProxyRequestMsgT(
        input.url,
        input.method ?? "GET",
        (input.headers ?? []).map((h) => new df.DataHeaderT(h.name, h.value)),
        (input.query ?? []).map((q) => new df.DataHeaderT(q.name, q.value)),
        input.bodyBytes ? [...input.bodyBytes] : [],
        input.bodyContentType ?? null,
        null,
        input.timeoutMs ?? 10000,
        mapParseFormat(input.parseFormat),
        input.parseFormat !== undefined && input.parseFormat !== null,
      );
      break;
    case "proxyResponse":
      env.kind = df.DataFeedKind.ProxyResponse;
      env.proxyResponse = new df.DataProxyResponseMsgT(
        input.status ?? 200,
        (input.headers ?? []).map((h) => new df.DataHeaderT(h.name, h.value)),
        input.bodyBytes ? [...input.bodyBytes] : [],
        input.bodyText ?? null,
        input.parsedTable ? encodeDataParsedTableT(input.parsedTable) : null,
        BigInt(Math.trunc(input.elapsedMs ?? 0)),
        input.bodyValue !== undefined ? encodeDataValueT(input.bodyValue) : null,
      );
      break;
    case "parseRequest":
      env.kind = df.DataFeedKind.ParseRequest;
      env.parseRequest = new df.DataParseRequestMsgT(
        mapParseFormat(input.format),
        input.filename ?? null,
        [...input.contentBytes],
        input.delimiter ?? null,
        input.sheetName ?? null,
        input.headerRow ?? true,
      );
      break;
    case "parseResponse":
      env.kind = df.DataFeedKind.ParseResponse;
      env.parseResponse = new df.DataParseResponseMsgT(encodeDataParsedTableT(input.table));
      break;
    case "streamFrame":
      env.kind = df.DataFeedKind.StreamFrame;
      env.streamFrame = new df.DataStreamFrameT(
        input.sourceId,
        BigInt(Math.trunc(input.sequence)),
        BigInt(Math.trunc(input.timestampMs)),
        input.mode === "append" ? df.DataStreamMode.Append : df.DataStreamMode.Replace,
        input.table ? encodeDataParsedTableT(input.table) : null,
        input.payload !== undefined ? encodeDataValueT(input.payload) : null,
      );
      break;
    case "error":
      env.kind = df.DataFeedKind.Error;
      env.errorMessage = input.errorMessage;
      break;
  }
  return finishWithIdentifier(env, DTDF_FILE_IDENTIFIER, 1024);
}

export interface DecodedDataFeedEnvelope {
  kind: "proxyRequest" | "proxyResponse" | "parseRequest" | "parseResponse" | "streamFrame" | "error";
  proxyRequest?: {
    url: string;
    method: string;
    headers: Array<{ name: string; value: string }>;
    query: Array<{ name: string; value: string }>;
    bodyBytes: Uint8Array;
    bodyContentType: string | null;
    timeoutMs: number;
  };
  proxyResponse?: {
    status: number;
    headers: Array<{ name: string; value: string }>;
    bodyBytes: Uint8Array;
    bodyText: string | null;
    parsedTable: DataParsedTableData | null;
    elapsedMs: number;
    bodyValue: DataValueTs;
  };
  parseRequest?: {
    format: df.DataParseFormat;
    filename: string | null;
    contentBytes: Uint8Array;
    delimiter: string | null;
    sheetName: string | null;
    headerRow: boolean;
  };
  parseResponse?: {
    table: DataParsedTableData | null;
  };
  streamFrame?: {
    sourceId: string;
    sequence: number;
    timestampMs: number;
    mode: "replace" | "append";
    table: DataParsedTableData | null;
    payload: DataValueTs;
  };
  errorMessage?: string | null;
}

export function decodeDataFeedFb(input: Uint8Array | ArrayBuffer): DecodedDataFeedEnvelope {
  const bb = assertFlatBuffersIdentifier(input, DTDF_FILE_IDENTIFIER);
  const env = df.DataFeedEnvelope.getRootAsDataFeedEnvelope(bb).unpack();

  switch (env.kind) {
    case df.DataFeedKind.ProxyRequest: {
      const r = env.proxyRequest;
      if (!r) throw new Error("Invalid DTDF ProxyRequest: missing payload");
      return {
        kind: "proxyRequest",
        proxyRequest: {
          url: fbStr(r.url),
          method: fbStr(r.method, "GET"),
          headers: r.headers.map((h) => ({ name: fbStr(h.name), value: fbStr(h.value) })),
          query: r.query.map((q) => ({ name: fbStr(q.name), value: fbStr(q.value) })),
          bodyBytes: Uint8Array.from(r.bodyBytes),
          bodyContentType: fbOptStr(r.bodyContentType),
          timeoutMs: r.timeoutMs,
        },
      };
    }
    case df.DataFeedKind.ProxyResponse: {
      const r = env.proxyResponse;
      if (!r) throw new Error("Invalid DTDF ProxyResponse: missing payload");
      return {
        kind: "proxyResponse",
        proxyResponse: {
          status: r.status,
          headers: r.headers.map((h) => ({ name: fbStr(h.name), value: fbStr(h.value) })),
          bodyBytes: Uint8Array.from(r.bodyBytes),
          bodyText: fbOptStr(r.bodyText),
          parsedTable: decodeDataParsedTableT(r.parsedTable),
          elapsedMs: Number(r.elapsedMs),
          bodyValue: decodeDataValueT(r.bodyValue),
        },
      };
    }
    case df.DataFeedKind.ParseRequest: {
      const r = env.parseRequest;
      if (!r) throw new Error("Invalid DTDF ParseRequest: missing payload");
      return {
        kind: "parseRequest",
        parseRequest: {
          format: r.format,
          filename: fbOptStr(r.filename),
          contentBytes: Uint8Array.from(r.contentBytes),
          delimiter: fbOptStr(r.delimiter),
          sheetName: fbOptStr(r.sheetName),
          headerRow: r.headerRow,
        },
      };
    }
    case df.DataFeedKind.ParseResponse:
      return {
        kind: "parseResponse",
        parseResponse: {
          table: decodeDataParsedTableT(env.parseResponse?.table),
        },
      };
    case df.DataFeedKind.StreamFrame: {
      const sf = env.streamFrame;
      if (!sf) throw new Error("Invalid DTDF StreamFrame: missing payload");
      return {
        kind: "streamFrame",
        streamFrame: {
          sourceId: fbStr(sf.sourceId),
          sequence: Number(sf.sequence),
          timestampMs: Number(sf.timestampMs),
          mode: sf.mode === df.DataStreamMode.Append ? "append" : "replace",
          table: decodeDataParsedTableT(sf.table),
          payload: decodeDataValueT(sf.payload),
        },
      };
    }
    case df.DataFeedKind.Error:
      return {
        kind: "error",
        errorMessage: fbOptStr(env.errorMessage),
      };
    default:
      throw new Error(`Unknown DTDF DataFeedKind: ${env.kind}`);
  }
}

// ---------------------------------------------------------------------------
// Corrupt Buffers for Negative Tests
// ---------------------------------------------------------------------------

/**
 * Generates a corrupt deployment binary with a valid "DTPJ" magic header
 * followed by a truncated/invalid vtable so offline loader rejects it cleanly.
 */
export function createTruncatedCorruptDtpjBuffer(): Buffer {
  const buf = Buffer.alloc(20, 0);
  buf.writeUInt32LE(12, 0); // root table offset
  buf.write("DTPJ", 4, "ascii");
  buf.writeInt32LE(-4, 12); // points to vtable at offset 16
  buf.writeUInt16LE(256, 16); // bogus vtable length far past EOF
  buf.writeUInt16LE(64, 18);
  return buf;
}

/**
 * Generates a 6-byte truncated mock buffer ("DT.." partial magic) for negative tests.
 */
export function createTruncatedCorruptMockFbBuffer(): Buffer {
  const buf = Buffer.alloc(6, 0);
  buf.writeUInt32LE(16, 0);
  buf.write("DT", 4, "ascii");
  return buf;
}

// ---------------------------------------------------------------------------
// e2e_mock.fbs ("DTEM") Encoders & Decoders (Request Log, Error, Fallback)
// ---------------------------------------------------------------------------

function finishWithMockIdentifier(
  packable: { pack(builder: flatbuffers.Builder): flatbuffers.Offset },
  initialSize = 512,
): Uint8Array {
  return finishWithIdentifier(packable, E2E_MOCK_FILE_IDENTIFIER, initialSize);
}

export interface MockKeyValueInput {
  key: string;
  value: string;
}

export interface MockHeaderInput {
  name: string;
  value: string;
}

export interface MockTelemetryMarkerData {
  id: string;
  name: string;
  lon: number;
  lat: number;
  alt: number;
  value: number;
  status: string;
}

export interface MockTelemetryHeatmapPointData {
  lon: number;
  lat: number;
  alt: number;
  value: number;
}

export interface MockAgvPoseData {
  id: string;
  lon: number;
  lat: number;
  alt: number;
  position: [number, number, number];
  headingDeg: number;
  speedMps: number;
  batteryPct: number;
}

export interface MockTelemetryBatchData {
  seq: number;
  timestampMs: number;
  markers: MockTelemetryMarkerData[];
  heatmap: MockTelemetryHeatmapPointData[];
  agvPose: MockAgvPoseData | null;
}

export function encodeMockTelemetryFb(data: MockTelemetryBatchData): Uint8Array {
  const agv = data.agvPose
    ? new MockAgvPoseT(
        data.agvPose.id,
        data.agvPose.lon,
        data.agvPose.lat,
        data.agvPose.alt,
        data.agvPose.position[0],
        data.agvPose.position[1],
        data.agvPose.position[2],
        data.agvPose.headingDeg,
        data.agvPose.speedMps,
        data.agvPose.batteryPct,
      )
    : null;

  const model = new MockTelemetryBatchT(
    data.seq,
    BigInt(Math.trunc(data.timestampMs)),
    data.markers.map(
      (m) =>
        new MockTelemetryMarkerT(m.id, m.name, m.lon, m.lat, m.alt, m.value, m.status),
    ),
    data.heatmap.map(
      (h) => new MockTelemetryHeatmapPointT(h.lon, h.lat, h.alt, h.value),
    ),
    agv,
  );
  return finishWithMockIdentifier(model, 1024);
}

export function decodeMockTelemetryFb(input: Uint8Array | ArrayBuffer): MockTelemetryBatchData {
  const bb = assertFlatBuffersIdentifier(input, E2E_MOCK_FILE_IDENTIFIER);
  const unpacked = MockTelemetryBatch.getRootAsMockTelemetryBatch(bb).unpack();
  return {
    seq: unpacked.seq,
    timestampMs: Number(unpacked.timestampMs),
    markers: unpacked.markers.map((m) => ({
      id: fbStr(m.id),
      name: fbStr(m.name),
      lon: m.lon,
      lat: m.lat,
      alt: m.alt,
      value: m.value,
      status: fbStr(m.status),
    })),
    heatmap: unpacked.heatmap.map((h) => ({
      lon: h.lon,
      lat: h.lat,
      alt: h.alt,
      value: h.value,
    })),
    agvPose: unpacked.agvPose
      ? {
          id: fbStr(unpacked.agvPose.id),
          lon: unpacked.agvPose.lon,
          lat: unpacked.agvPose.lat,
          alt: unpacked.agvPose.alt,
          position: [unpacked.agvPose.x, unpacked.agvPose.y, unpacked.agvPose.z],
          headingDeg: unpacked.agvPose.headingDeg,
          speedMps: unpacked.agvPose.speedMps,
          batteryPct: unpacked.agvPose.batteryPct,
        }
      : null,
  };
}

export interface MockSalesBatchData {
  code: number;
  meta: {
    region: string;
    authorized: boolean;
    authorization: string | null;
  };
  records: Array<{
    id: number;
    region: string;
    category: string;
    amount: number;
    orders: number;
  }>;
  summary: Array<{
    quarter: string;
    revenue: number;
    target: number;
  }>;
}

export function encodeMockSalesFb(data: MockSalesBatchData): Uint8Array {
  const model = new MockSalesBatchT(
    data.code,
    new MockSalesMetaT(data.meta.region, data.meta.authorized, data.meta.authorization),
    data.records.map(
      (r) => new MockSalesRecordT(r.id, r.region, r.category, r.amount, r.orders),
    ),
    data.summary.map((s) => new MockSalesSummaryT(s.quarter, s.revenue, s.target)),
  );
  return finishWithMockIdentifier(model, 1024);
}

export function decodeMockSalesFb(input: Uint8Array | ArrayBuffer): MockSalesBatchData {
  const bb = assertFlatBuffersIdentifier(input, E2E_MOCK_FILE_IDENTIFIER);
  const unpacked = MockSalesBatch.getRootAsMockSalesBatch(bb).unpack();
  return {
    code: unpacked.code,
    meta: {
      region: fbStr(unpacked.meta?.region),
      authorized: Boolean(unpacked.meta?.authorized),
      authorization: fbOptStr(unpacked.meta?.authorization),
    },
    records: unpacked.records.map((r) => ({
      id: r.id,
      region: fbStr(r.region),
      category: fbStr(r.category),
      amount: r.amount,
      orders: r.orders,
    })),
    summary: unpacked.summary.map((s) => ({
      quarter: fbStr(s.quarter),
      revenue: s.revenue,
      target: s.target,
    })),
  };
}

export interface MockTickBatchData {
  items: Array<{
    category: string;
    value: number;
    tick: number;
  }>;
  ok: boolean;
  tick: number;
}

export function encodeMockTickFb(data: MockTickBatchData): Uint8Array {
  const model = new MockTickBatchT(
    data.items.map((item) => new MockTickItemT(item.category, item.value, item.tick)),
    data.ok,
    data.tick,
  );
  return finishWithMockIdentifier(model, 256);
}

export function decodeMockTickFb(input: Uint8Array | ArrayBuffer): MockTickBatchData {
  const bb = assertFlatBuffersIdentifier(input, E2E_MOCK_FILE_IDENTIFIER);
  const unpacked = MockTickBatch.getRootAsMockTickBatch(bb).unpack();
  return {
    items: unpacked.items.map((item) => ({
      category: fbStr(item.category),
      value: item.value,
      tick: item.tick,
    })),
    ok: unpacked.ok,
    tick: unpacked.tick,
  };
}

export function encodeMockQueryRequestFb(filters: MockKeyValueInput[]): Uint8Array {
  const model = new MockQueryRequestT(
    filters.map((f) => new MockKeyValueT(f.key, f.value)),
  );
  return finishWithMockIdentifier(model, 256);
}

export function decodeMockQueryRequestFb(input: Uint8Array | ArrayBuffer): MockKeyValueInput[] {
  const bb = assertFlatBuffersIdentifier(input, E2E_MOCK_FILE_IDENTIFIER);
  const unpacked = MockQueryRequest.getRootAsMockQueryRequest(bb).unpack();
  return unpacked.filters.map((f) => ({
    key: fbStr(f.key),
    value: fbStr(f.value),
  }));
}

export interface MockQueryResponseData {
  code: number;
  filters: MockKeyValueInput[];
  rows: Array<{
    category: string;
    val1: number;
    val2: number;
  }>;
}

export function encodeMockQueryFb(data: MockQueryResponseData): Uint8Array {
  const model = new MockQueryResponseT(
    data.code,
    data.filters.map((f) => new MockKeyValueT(f.key, f.value)),
    data.rows.map((r) => new MockQueryRowT(r.category, r.val1, r.val2)),
  );
  return finishWithMockIdentifier(model, 512);
}

export function decodeMockQueryFb(input: Uint8Array | ArrayBuffer): MockQueryResponseData {
  const bb = assertFlatBuffersIdentifier(input, E2E_MOCK_FILE_IDENTIFIER);
  const unpacked = MockQueryResponse.getRootAsMockQueryResponse(bb).unpack();
  return {
    code: unpacked.code,
    filters: unpacked.filters.map((f) => ({
      key: fbStr(f.key),
      value: fbStr(f.value),
    })),
    rows: unpacked.rows.map((r) => ({
      category: fbStr(r.category),
      val1: r.val1,
      val2: r.val2,
    })),
  };
}

export interface MockAuthTokenData {
  token: string;
  expiresIn: number;
}

export function encodeMockAuthTokenFb(data: MockAuthTokenData): Uint8Array {
  const model = new MockAuthTokenT(data.token, data.expiresIn);
  return finishWithMockIdentifier(model, 256);
}

export function decodeMockAuthTokenFb(input: Uint8Array | ArrayBuffer): MockAuthTokenData {
  const bb = assertFlatBuffersIdentifier(input, E2E_MOCK_FILE_IDENTIFIER);
  const unpacked = MockAuthToken.getRootAsMockAuthToken(bb).unpack();
  return {
    token: fbStr(unpacked.token),
    expiresIn: unpacked.expiresIn,
  };
}

export interface MockRequestLogEntryData {
  method: string;
  path: string;
  url: string;
  query: MockKeyValueInput[];
  headers: MockHeaderInput[];
  bodyBytes: number[];
  timestampMs: number;
}

export interface MockRequestLogData {
  count: number;
  requests: MockRequestLogEntryData[];
  ok: boolean;
  cleared: boolean;
}

export function encodeMockRequestsFb(data: MockRequestLogData): Uint8Array {
  const model = new MockRequestLogT(
    data.count,
    data.requests.map(
      (r) =>
        new MockRequestLogEntryT(
          r.method,
          r.path,
          r.url,
          r.query.map((q) => new MockKeyValueT(q.key, q.value)),
          r.headers.map((h) => new MockHeaderT(h.name, h.value)),
          r.bodyBytes,
          BigInt(Math.trunc(r.timestampMs)),
        ),
    ),
    data.ok,
    data.cleared,
  );
  return finishWithMockIdentifier(model, 2048);
}

export function decodeMockRequestsFb(input: Uint8Array | ArrayBuffer): MockRequestLogData {
  const bb = assertFlatBuffersIdentifier(input, E2E_MOCK_FILE_IDENTIFIER);
  const unpacked = MockRequestLog.getRootAsMockRequestLog(bb).unpack();
  return {
    count: unpacked.count,
    requests: unpacked.requests.map((r) => ({
      method: fbStr(r.method),
      path: fbStr(r.path),
      url: fbStr(r.url),
      query: r.query.map((q) => ({ key: fbStr(q.key), value: fbStr(q.value) })),
      headers: r.headers.map((h) => ({ name: fbStr(h.name), value: fbStr(h.value) })),
      bodyBytes: [...r.bodyBytes],
      timestampMs: Number(r.timestampMs),
    })),
    ok: unpacked.ok,
    cleared: unpacked.cleared,
  };
}

export interface MockWebhookEventData {
  receivedAtMs: number;
  headers: MockHeaderInput[];
  fields: MockKeyValueInput[];
  rawBytes: number[];
}

export interface MockWebhookEventListData {
  events: MockWebhookEventData[];
  ok: boolean;
  count: number;
}

export function encodeMockWebhookFb(data: MockWebhookEventData): Uint8Array {
  const model = new MockWebhookEventT(
    BigInt(Math.trunc(data.receivedAtMs)),
    data.headers.map((h) => new MockHeaderT(h.name, h.value)),
    data.fields.map((f) => new MockKeyValueT(f.key, f.value)),
    data.rawBytes,
  );
  return finishWithMockIdentifier(model, 512);
}

export function decodeMockWebhookFb(input: Uint8Array | ArrayBuffer): MockWebhookEventData {
  const bb = assertFlatBuffersIdentifier(input, E2E_MOCK_FILE_IDENTIFIER);
  const unpacked = MockWebhookEvent.getRootAsMockWebhookEvent(bb).unpack();
  return {
    receivedAtMs: Number(unpacked.receivedAtMs),
    headers: unpacked.headers.map((h) => ({
      name: fbStr(h.name),
      value: fbStr(h.value),
    })),
    fields: unpacked.fields.map((f) => ({
      key: fbStr(f.key),
      value: fbStr(f.value),
    })),
    rawBytes: [...unpacked.rawBytes],
  };
}

export function encodeMockWebhookListFb(data: MockWebhookEventListData): Uint8Array {
  const model = new MockWebhookEventListT(
    data.events.map(
      (evItem) =>
        new MockWebhookEventT(
          BigInt(Math.trunc(evItem.receivedAtMs)),
          evItem.headers.map((h) => new MockHeaderT(h.name, h.value)),
          evItem.fields.map((f) => new MockKeyValueT(f.key, f.value)),
          evItem.rawBytes,
        ),
    ),
    data.ok,
    data.count,
  );
  return finishWithMockIdentifier(model, 1024);
}

export function decodeMockWebhookListFb(input: Uint8Array | ArrayBuffer): MockWebhookEventListData {
  const bb = assertFlatBuffersIdentifier(input, E2E_MOCK_FILE_IDENTIFIER);
  const unpacked = MockWebhookEventList.getRootAsMockWebhookEventList(bb).unpack();
  return {
    events: unpacked.events.map((evItem) => ({
      receivedAtMs: Number(evItem.receivedAtMs),
      headers: evItem.headers.map((h) => ({
        name: fbStr(h.name),
        value: fbStr(h.value),
      })),
      fields: evItem.fields.map((f) => ({
        key: fbStr(f.key),
        value: fbStr(f.value),
      })),
      rawBytes: [...evItem.rawBytes],
    })),
    ok: unpacked.ok,
    count: unpacked.count,
  };
}

export interface MockErrorData {
  code: number;
  message: string;
}

export function encodeMockErrorFb(data: MockErrorData): Uint8Array {
  const model = new MockErrorT(data.code, data.message);
  return finishWithMockIdentifier(model, 256);
}

export function decodeMockErrorFb(input: Uint8Array | ArrayBuffer): MockErrorData {
  const bb = assertFlatBuffersIdentifier(input, E2E_MOCK_FILE_IDENTIFIER);
  const unpacked = MockError.getRootAsMockError(bb).unpack();
  return {
    code: unpacked.code,
    message: fbStr(unpacked.message),
  };
}

export interface MockDataTableData {
  rows: Array<{
    category: string;
    val1: number;
    val2: number;
  }>;
}

export function encodeMockDataTableFb(data: MockDataTableData): Uint8Array {
  const model = new MockDataTableT(
    data.rows.map((r) => new MockQueryRowT(r.category, r.val1, r.val2)),
  );
  return finishWithMockIdentifier(model, 512);
}

export function decodeMockDataTableFb(input: Uint8Array | ArrayBuffer): MockDataTableData {
  const bb = assertFlatBuffersIdentifier(input, E2E_MOCK_FILE_IDENTIFIER);
  const unpacked = MockDataTable.getRootAsMockDataTable(bb).unpack();
  return {
    rows: unpacked.rows.map((r) => ({
      category: fbStr(r.category),
      val1: r.val1,
      val2: r.val2,
    })),
  };
}

export interface MockWsStreamBatchData {
  seq: number;
  items: Array<{
    category: string;
    value: number;
    seq: number;
    tsMs: number;
  }>;
}

export function encodeMockWsStreamFb(data: MockWsStreamBatchData): Uint8Array {
  const model = new MockWsStreamBatchT(
    data.seq,
    data.items.map(
      (item) =>
        new MockWsStreamItemT(
          item.category,
          item.value,
          item.seq,
          BigInt(Math.trunc(item.tsMs)),
        ),
    ),
  );
  return finishWithMockIdentifier(model, 512);
}

export function decodeMockWsStreamFb(input: Uint8Array | ArrayBuffer): MockWsStreamBatchData {
  const bb = assertFlatBuffersIdentifier(input, E2E_MOCK_FILE_IDENTIFIER);
  const unpacked = MockWsStreamBatch.getRootAsMockWsStreamBatch(bb).unpack();
  return {
    seq: unpacked.seq,
    items: unpacked.items.map((item) => ({
      category: fbStr(item.category),
      value: item.value,
      seq: item.seq,
      tsMs: Number(item.tsMs),
    })),
  };
}

export interface MockAckData {
  ok: boolean;
  cleared: boolean;
  count: number;
  tick: number;
}

export function encodeMockAckFb(data: MockAckData): Uint8Array {
  const model = new MockAckT(data.ok, data.cleared, data.count, data.tick);
  return finishWithMockIdentifier(model, 128);
}

export function decodeMockAckFb(input: Uint8Array | ArrayBuffer): MockAckData {
  const bb = assertFlatBuffersIdentifier(input, E2E_MOCK_FILE_IDENTIFIER);
  const unpacked = MockAck.getRootAsMockAck(bb).unpack();
  return {
    ok: unpacked.ok,
    cleared: unpacked.cleared,
    count: unpacked.count,
    tick: unpacked.tick,
  };
}
