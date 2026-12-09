/**
 * `run watch --tui`：在同一个终端里重绘多窗格视图（协议事件，不是原生 TUI 镜像）。
 *
 * 两种视图来源，接口相同：
 * - `fileViewSource`：轮询 `view.json`（兼容旧运行与跨进程观察）；
 * - `clientViewSource`：订阅后端快照与事件（Task 6；不碰 `view.json`）。
 *
 * 跨进程时后端没有事件流（`BackendTransport.streams()` 为 false），
 * `--tui` 退回文件来源。
 */
import type { FrontendClient } from "../frontend/client.js";
import { type ViewState } from "../ui/transcript.js";
/** 视图来源：启动、按需读取当前视图、关闭。 */
export interface ViewSource {
    start(): Promise<void>;
    read(): Promise<ViewState | null>;
    close(): void;
}
/** 文件来源：读不到（运行尚未写出第一帧）时返回 null。 */
export declare function fileViewSource(viewPath: string): ViewSource;
/** 事件来源：只读后端快照与事件，不碰 `view.json`。 */
export declare function clientViewSource(client: FrontendClient, runId: string): ViewSource;
export declare function watchTui(source: string | ViewSource): Promise<void>;
