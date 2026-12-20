/**
 * 按尝试维护待决请求（B5）。
 *
 * 多成员/重试场景里，一个运行下可能同时存在多个尝试各自的待决请求。
 * 旧实现把 `run.pendingRequests` 当成单份列表覆盖，任何一个尝试报告空
 * 列表（决定完成、停止、失败收尾）都会把其他尝试仍在等的请求清掉。
 *
 * 这里以路由的 attemptId 为键：每次调用只替换该尝试自己的那一份，
 * 空数组只清该尝试；对外聚合视图由所有仍活跃的尝试拼成，运行状态按
 * 聚合结果计算（还有任何一条待决就是 awaiting_user）。
 */

import type { Route } from "../core/contracts.js";
import type { SoloPending } from "./solo-run.js";

export interface AttemptPendingEntry {
  route: Route;
  pending: SoloPending[];
}

export class AttemptPendingTracker {
  readonly #byAttempt = new Map<string, AttemptPendingEntry>();

  /** 更新某次尝试的待决列表；空数组只清理该尝试。 */
  set(route: Route, pending: SoloPending[]): SoloPending[] {
    const key = route.attemptId || `${route.nodeId}:${route.sessionId}`;
    if (pending.length === 0) {
      this.#byAttempt.delete(key);
    } else {
      this.#byAttempt.set(key, {
        route,
        pending: pending.map((item) => ({ ...item })),
      });
    }
    return this.aggregate();
  }

  /** 聚合所有尝试的待决请求，保持尝试进入的顺序与尝试内的顺序。 */
  aggregate(): SoloPending[] {
    const out: SoloPending[] = [];
    for (const entry of this.#byAttempt.values()) {
      out.push(...entry.pending);
    }
    return out;
  }

  /** 按尝试读当前列表（诊断/测试用）。 */
  forAttempt(attemptId: string): SoloPending[] {
    return [...(this.#byAttempt.get(attemptId)?.pending ?? [])];
  }

  get pending(): boolean {
    return this.#byAttempt.size > 0;
  }

  size(): number {
    return this.#byAttempt.size;
  }

  clear(): SoloPending[] {
    this.#byAttempt.clear();
    return [];
  }
}
