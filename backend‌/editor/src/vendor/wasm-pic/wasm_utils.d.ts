/* tslint:disable */
/* eslint-disable */

/**
 * 转换结果(详细信息)
 */
export class WebpOutput {
    private constructor();
    free(): void;
    [Symbol.dispose](): void;
    /**
     * WebP 数据(拷贝一份返回,可重复调用)
     */
    readonly data: Uint8Array;
    /**
     * 输出高度
     */
    readonly height: number;
    /**
     * 是否最终采用了无损编码
     */
    readonly lossless: boolean;
    /**
     * 输入原始字节数
     */
    readonly originalSize: number;
    /**
     * 实际使用的质量
     */
    readonly quality: number;
    /**
     * 体积压缩率(百分比,越大压缩越多;负数表示输出比输入大)
     */
    readonly reduction: number;
    /**
     * 输出 WebP 字节数
     */
    readonly size: number;
    /**
     * 输出宽度(应用 EXIF 方向与缩放后)
     */
    readonly width: number;
}

/**
 * 初始化:安装 panic 钩子。可选调用,重复调用无副作用;
 * 不调用也会在首次转换时自动执行。
 */
export function init(): void;

/**
 * 任意图片转 WebP,返回 WebP 字节(`Uint8Array`)。
 *
 * - `input`: 图片字节(PNG/JPEG/GIF/BMP/TIFF/WebP/ICO/QOI/TGA/PNM 等)
 * - `quality`: 目标质量 1-100,省略默认 80;会在更低档位间比较并取最小体积
 * - `max_dim`: 可选,最长边限制,超出等比缩小
 *
 * 失败时 reject 一个错误字符串。
 */
export function toWebp(input: Uint8Array | number[], quality?: number | null, max_dim?: number | null): Uint8Array;

/**
 * 同 [`to_webp`],但返回带详细信息的 [`WebpOutput`](宽高、质量、压缩率等)。
 */
export function toWebpDetailed(input: Uint8Array | number[], quality?: number | null, max_dim?: number | null): WebpOutput;

export type InitInput = RequestInfo | URL | Response | BufferSource | WebAssembly.Module;

export interface InitOutput {
    readonly memory: WebAssembly.Memory;
    readonly __wbg_webpoutput_free: (a: number, b: number) => void;
    readonly init: () => void;
    readonly toWebp: (a: number, b: number, c: number, d: number) => [number, number, number, number];
    readonly toWebpDetailed: (a: number, b: number, c: number, d: number) => [number, number, number];
    readonly webpoutput_data: (a: number) => any;
    readonly webpoutput_height: (a: number) => number;
    readonly webpoutput_lossless: (a: number) => number;
    readonly webpoutput_originalSize: (a: number) => number;
    readonly webpoutput_quality: (a: number) => number;
    readonly webpoutput_reduction: (a: number) => number;
    readonly webpoutput_size: (a: number) => number;
    readonly webpoutput_width: (a: number) => number;
    readonly __wbindgen_free: (a: number, b: number, c: number) => void;
    readonly __wbindgen_malloc: (a: number, b: number) => number;
    readonly __wbindgen_realloc: (a: number, b: number, c: number, d: number) => number;
    readonly __wbindgen_externrefs: WebAssembly.Table;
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
