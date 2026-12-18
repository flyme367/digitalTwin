/* tslint:disable */
/* eslint-disable */

/**
 * Owned result handle returned to the editor Web Worker (`free()` releases linear memory).
 */
export class OptimizedModelResult {
    private constructor();
    free(): void;
    [Symbol.dispose](): void;
    /**
     * Serialized `ModelManifest` consumed by the editor authoring layer.
     */
    readonly manifestJson: string;
    /**
     * Optimized binary payload copied into a JS `Uint8Array` ready for Worker transfer.
     */
    readonly outputBytes: Uint8Array;
    /**
     * Normalized output filename (e.g. `scene.glb`).
     */
    readonly outputFilename: string;
    /**
     * Output format tag (`"glb"`, `"ply"`, `"splat"`).
     */
    readonly outputFormat: string;
    /**
     * Canonical MIME type for `/api/project-assets`.
     */
    readonly outputMime: string;
}

/**
 * Parses, optimizes, and packages a 3D model inside the editor Web Worker.
 *
 * # Errors
 * Returns a JS `Error` string when validation, decoding, or GLB encoding fails.
 */
export function optimizeModel(filename: string, bytes: Uint8Array | number[], sidecar_names_json: string, sidecar_blobs: Array<any>, options_json: string): OptimizedModelResult;

export type InitInput = RequestInfo | URL | Response | BufferSource | WebAssembly.Module;

export interface InitOutput {
    readonly memory: WebAssembly.Memory;
    readonly __wbg_optimizedmodelresult_free: (a: number, b: number) => void;
    readonly optimizeModel: (a: number, b: number, c: number, d: number, e: number, f: number, g: any, h: number, i: number) => [number, number, number];
    readonly optimizedmodelresult_manifestJson: (a: number) => [number, number];
    readonly optimizedmodelresult_outputBytes: (a: number) => any;
    readonly optimizedmodelresult_outputFilename: (a: number) => [number, number];
    readonly optimizedmodelresult_outputFormat: (a: number) => [number, number];
    readonly optimizedmodelresult_outputMime: (a: number) => [number, number];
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
