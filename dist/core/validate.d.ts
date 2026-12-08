/**
 * 信封校验与逐行解码（T01）。
 *
 * `assertEnvelope` 把适配器或存储读出的未知值收紧成 `PublicEvent`。
 * `NdjsonFramer` 把任意分片的字节流还原成完整的 NDJSON 消息；UTF-8
 * 多字节字符、CRLF、BOM 与坏 JSON 都有明确行为。
 */
import type { PublicEvent, RequestRef, Route } from "./contracts.js";
export declare class ContractError extends Error {
    readonly code: string;
    readonly path: string;
    constructor(code: string, path: string, message: string);
}
export declare function assertRoute(value: unknown, path?: string): Route;
export declare function assertRequestRef(value: unknown, path?: string): RequestRef;
/**
 * 原生请求的稳定键。原生编号不跨连接唯一，因此键必须包含完整路由、
 * 连接代次与请求种类；两个会话都用 7 时得到两个不同的键。
 */
export declare function requestKey(ref: RequestRef): string;
export declare function assertEnvelope(value: unknown): PublicEvent;
/**
 * 逐行 NDJSON 解码器。`push` 接受任意分片的字符串或字节；只有完整行
 * 才回调，跨分片的多字节 UTF-8 字符由 StringDecoder 保留。
 *
 * - 首个内容前的 UTF-8 BOM 被剥掉。
 * - CRLF 与空行被接受，空行不产生值。
 * - 非法 JSON 抛 `ContractError`，code 为 `ERR_EVENT_JSON`，path 为行号。
 * - 超长行抛 `ERR_EVENT_TOO_LARGE`，不会无限缓存。
 */
export declare class NdjsonFramer {
    #private;
    constructor(onValue: (value: unknown) => void);
    push(chunk: string | Uint8Array): void;
    end(): void;
}
/** 一次性解码若干分片，返回全部 NDJSON 值。 */
export declare function decodeNdjsonChunks(chunks: Iterable<string | Uint8Array>): unknown[];
