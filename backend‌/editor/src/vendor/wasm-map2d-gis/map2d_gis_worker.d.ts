/* tslint:disable */
/* eslint-disable */

/**
 * Parses a GeoJSON `FeatureCollection` and returns JSON-serialized geometry statistics.
 *
 * # Errors
 * Returns a JS error string if JSON parsing fails.
 */
export function computeGeoStats(geojson_json: string): string;

/**
 * Decodes a GeoJSON / basemap JSON asset into a compact precomputed binary buffer
 * (`DTG1` / `DTV1` / `DTL1`) ready for zero-copy transfer to `TwinCanvas::map2d_register_geo_binary`.
 *
 * # Errors
 * Returns a JS error string if JSON parsing or binary encoding fails.
 */
export function decodeGeoAsset(scope_or_adcode: string, json: string): Uint8Array;

/**
 * Grades a raster tile's RGBA pixels in place using the 7-theme palette and 8-field filter
 * encoded inside `cache_key`, returning a fresh `Uint8Array` backed by a transferable buffer.
 */
export function gradeTileRgba(cache_key: string, rgba: Uint8Array | number[]): Uint8Array;

export type InitInput = RequestInfo | URL | Response | BufferSource | WebAssembly.Module;

export interface InitOutput {
    readonly memory: WebAssembly.Memory;
    readonly computeGeoStats: (a: number, b: number) => [number, number, number, number];
    readonly decodeGeoAsset: (a: number, b: number, c: number, d: number) => [number, number, number];
    readonly gradeTileRgba: (a: number, b: number, c: number, d: number) => any;
    readonly __wbindgen_externrefs: WebAssembly.Table;
    readonly __wbindgen_malloc: (a: number, b: number) => number;
    readonly __wbindgen_realloc: (a: number, b: number, c: number, d: number) => number;
    readonly __wbindgen_free: (a: number, b: number, c: number) => void;
    readonly __externref_table_dealloc: (a: number) => void;
    readonly __wbindgen_start: () => void;
}

export type SyncInitInput = BufferSource | WebAssembly.Module;

/**
 * Instantiates the given `module`, which can either be bytes or
 * a precompiled `WebAssembly.Module`.
 *
 * @param {{ module: SyncInitInput }} module - Passing `SyncInitInput` directly is deprecated.
 *
 * @returns {InitOutput}
 */
export function initSync(module: { module: SyncInitInput } | SyncInitInput): InitOutput;

/**
 * If `module_or_path` is {RequestInfo} or {URL}, makes a request and
 * for everything else, calls `WebAssembly.instantiate` directly.
 *
 * @param {{ module_or_path: InitInput | Promise<InitInput> }} module_or_path - Passing `InitInput` directly is deprecated.
 *
 * @returns {Promise<InitOutput>}
 */
export default function __wbg_init (module_or_path?: { module_or_path: InitInput | Promise<InitInput> } | InitInput | Promise<InitInput>): Promise<InitOutput>;
