/**
 * 真后端服务 → 前端传输（前后端架构 Task 6）。
 *
 * `BackendService` 的五个成员与 `BackendTransport` 逐个对齐，只差一个名字：
 * 服务的 `submit` 就是传输的 `execute`。这里只做那一个映射，不做形状转换——
 * 多包一层转换就多一处两边可能再次分叉的地方。
 *
 * 与过渡桥接 `bridge.ts` 的区别：桥接是自己实现契约的"假后端"，这个只是把
 * 真后端接上客户端。桥接里那些"如实拒绝"的命令（`attempt.stop` 等）在真后端
 * 里是真的能用的。
 */

import type { BackendService } from "../backend/service.js";
import type { BackendTransport, BackendCommandEnvelope, CommandReceipt } from "./contracts.js";

/**
 * 把一个已构造的服务包成前端传输。
 *
 * 事件流由服务自己持有：传了 `events` 给 `createService` 时 `streams()` 为真，
 * 快照的 `lastSeq` 与事件序号也由服务对齐，客户端从快照续订不会漏也不会重。
 *
 * `streams` 必须把 `runId` 原样传下去：丢掉它，独立观察进程会对"别处启动的
 * 运行"声称可订阅，随后拿到一条空事件流，而视图只读本进程的快照——画面
 * 永远停在第一帧。服务按运行判断本通道是否真的发起过它。
 */
export function serviceTransport(service: BackendService): BackendTransport {
  return {
    snapshot: (query) => service.snapshot(query),
    subscribe: (afterSeq, runId) => service.subscribe(afterSeq, runId),
    // 唯一的名字差异：服务的 submit 就是传输的 execute。
    execute: (envelope: BackendCommandEnvelope): Promise<CommandReceipt> => service.submit(envelope),
    streams: (runId) => service.streams(runId),
    close: () => service.close(),
  };
}
