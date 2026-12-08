/**
 * 逐行 JSON-RPC 传输（T04/T05 共用）。
 *
 * 每个连接独立分配请求号；服务端请求（许可/澄清）单独走 handler。
 * 协议层只搬运方法名、参数与结果，不解释产品语义。
 */
import type { ChildProcessWithoutNullStreams } from "node:child_process";
export interface JsonRpcServerRequest {
    id: string | number;
    method: string;
    params?: unknown;
}
export type JsonRpcRequestHandler = (request: JsonRpcServerRequest) => Promise<unknown> | unknown;
export type JsonRpcNotificationHandler = (notification: {
    method: string;
    params?: unknown;
}) => void;
export interface JsonRpcTransport {
    request(method: string, params?: unknown): Promise<unknown>;
    notify(method: string, params?: unknown): void;
    onRequest(handler: JsonRpcRequestHandler): () => void;
    onNotification(handler: JsonRpcNotificationHandler): () => void;
    close(): Promise<void> | void;
}
export declare class JsonRpcConnection implements JsonRpcTransport {
    #private;
    constructor(write: (line: string) => void, onClose?: () => void);
    request(method: string, params?: unknown): Promise<unknown>;
    notify(method: string, params?: unknown): void;
    onRequest(handler: JsonRpcRequestHandler): () => void;
    onNotification(handler: JsonRpcNotificationHandler): () => void;
    receive(value: unknown): void;
    close(): void;
}
export declare class ChildJsonRpcTransport implements JsonRpcTransport {
    #private;
    readonly child: ChildProcessWithoutNullStreams;
    readonly connection: JsonRpcConnection;
    constructor(executable: string, argv: string[], options: {
        cwd: string;
        env?: Record<string, string>;
    });
    get stderr(): string;
    request(method: string, params?: unknown): Promise<unknown>;
    notify(method: string, params?: unknown): void;
    onRequest(handler: JsonRpcRequestHandler): () => void;
    onNotification(handler: JsonRpcNotificationHandler): () => void;
    close(): Promise<void>;
}
/** 单消费者事件队列；适配器把协议通知转成 AdapterEvent 后推入。 */
export declare class AsyncEventQueue<T> implements AsyncIterable<T> {
    #private;
    push(item: T): void;
    close(): void;
    [Symbol.asyncIterator](): AsyncIterator<T>;
}
