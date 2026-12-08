/**
 * 成员请求路由（T12）。
 *
 * ask 与 permit 都按完整 RequestRef 绑定；普通成员消息只走普通投递，
 * 不会授予许可。倒序处理时每个决定仍回到原连接、原会话、原请求。
 */

import type { DeliveryReceipt, RequestRef, Route } from "../core/contracts.js";
import { requestKey } from "../core/validate.js";
import type { Store } from "../store/sqlite.js";
import type { LeadMailbox } from "./lead-mailbox.js";
import type { MemberChannel } from "./member-channel.js";
import type { OriginalRequest } from "./ask-user.js";

export type RouterState = "pending" | "decided" | "expired" | "unknown";

export type RouterDecision =
  | { kind: "approve" | "deny"; nativeOptionId?: string }
  | { kind: "answer"; text: string };

export interface AnswerResult {
  ok: boolean;
  duplicate: boolean;
  nativeSent: boolean;
  state: RouterState;
  code?: string;
}

export interface RouterOptions {
  lead: LeadMailbox;
  members: MemberChannel;
  store?: Store;
}

interface PendingRecord {
  ref: RequestRef;
  original: OriginalRequest;
  state: RouterState;
  decision?: RouterDecision;
}

export class RouterError extends Error {
  readonly code: string;

  constructor(code: string, message: string) {
    super(message);
    this.name = "RouterError";
    this.code = code;
  }
}

export class RequestRouter {
  readonly audit: string[] = [];
  readonly #lead: LeadMailbox;
  readonly #members: MemberChannel;
  readonly #store: Store | undefined;
  readonly #pending = new Map<string, PendingRecord>();
  readonly #waiters = new Map<
    string,
    Array<{
      resolve: (decision: RouterDecision) => void;
      reject: (error: Error) => void;
    }>
  >();

  constructor(options: RouterOptions) {
    this.#lead = options.lead;
    this.#members = options.members;
    this.#store = options.store;
  }

  receiveRequest(
    ref: RequestRef,
    original: OriginalRequest,
  ): { key: string; state: RouterState } {
    const key = requestKey(ref);
    const existing = this.#pending.get(key);
    if (existing) return { key, state: existing.state };
    this.#store?.reserveRequest(ref);
    this.#pending.set(key, { ref, original, state: "pending" });
    this.#lead.deliver(ref, original, `member:${ref.sessionId}`);
    return { key, state: "pending" };
  }

  forwardToLead(ref: RequestRef): void {
    const key = requestKey(ref);
    const pending = this.#pending.get(key);
    if (!pending) throw new RouterError("ERR_REQUEST_NOT_FOUND", "request not received");
    this.#lead.deliver(pending.ref, pending.original, `member:${ref.sessionId}`);
  }

  getState(ref: RequestRef): RouterState {
    return this.#pending.get(requestKey(ref))?.state ?? "unknown";
  }

  /**
   * 等待某次 ask 的用户决定。宿主 MCP `ask_user` 用它把答案作为原
   * tools/call 的结果返回；决定仍只由 `answer()` 产生。
   */
  waitForDecision(ref: RequestRef): Promise<RouterDecision> {
    const key = requestKey(ref);
    const pending = this.#pending.get(key);
    if (!pending) {
      return Promise.reject(
        new RouterError("ERR_REQUEST_NOT_FOUND", "request not received"),
      );
    }
    if (pending.decision) return Promise.resolve(pending.decision);
    return new Promise<RouterDecision>((resolve, reject) => {
      const list = this.#waiters.get(key) ?? [];
      list.push({ resolve, reject });
      this.#waiters.set(key, list);
    });
  }

  #settleWaiters(
    key: string,
    decision: RouterDecision | null,
    error?: Error,
  ): void {
    const list = this.#waiters.get(key) ?? [];
    this.#waiters.delete(key);
    for (const waiter of list) {
      if (decision) waiter.resolve(decision);
      else if (error) waiter.reject(error);
    }
  }

  async answer(ref: RequestRef, decision: RouterDecision): Promise<AnswerResult> {
    const key = requestKey(ref);
    const pending = this.#pending.get(key);
    if (!pending) {
      return {
        ok: false,
        duplicate: false,
        nativeSent: false,
        state: "unknown",
        code: "ERR_REQUEST_NOT_FOUND",
      };
    }
    if (pending.state === "decided") {
      if (pending.decision) this.#settleWaiters(key, pending.decision);
      return {
        ok: false,
        duplicate: true,
        nativeSent: false,
        state: "decided",
      };
    }
    if (pending.state === "expired") {
      return {
        ok: false,
        duplicate: false,
        nativeSent: false,
        state: "expired",
        code: "ERR_REQUEST_CLOSED",
      };
    }
    if (ref.kind === "permit" && decision.kind === "answer") {
      return {
        ok: false,
        duplicate: false,
        nativeSent: false,
        state: "pending",
        code: "ERR_DECISION_KIND",
      };
    }
    if (ref.kind === "ask" && decision.kind !== "answer") {
      return {
        ok: false,
        duplicate: false,
        nativeSent: false,
        state: "pending",
        code: "ERR_DECISION_KIND",
      };
    }

    if (this.#store) {
      const stored = this.#store.decideOnce(
        ref,
        decision.kind === "answer"
          ? { decision: "answer", text: decision.text }
          : {
              decision: decision.kind,
              ...(decision.nativeOptionId
                ? { nativeOptionId: decision.nativeOptionId }
                : {}),
            },
      );
      if (!stored.created) {
        pending.state = "decided";
        pending.decision = decision;
        this.#settleWaiters(key, decision);
        return {
          ok: false,
          duplicate: true,
          nativeSent: false,
          state: "decided",
        };
      }
    }

    const receipt = await this.#members.send(
      decision.kind === "answer"
        ? { kind: "reply", sessionId: ref.sessionId, request: ref, text: decision.text }
        : {
            kind: "decision",
            sessionId: ref.sessionId,
            request: ref,
            decision: decision.kind,
            ...(decision.nativeOptionId
              ? { nativeOptionId: decision.nativeOptionId }
              : {}),
          },
    );
    pending.state = "decided";
    pending.decision = decision;
    this.audit.push(
      `${ref.sessionId}:${ref.kind}:${ref.nativeId}:${
        decision.kind === "answer" ? "reply" : decision.kind
      }`,
    );
    if (receipt.state !== "delivered") {
      this.#settleWaiters(
        key,
        null,
        new RouterError(
          "ERR_DELIVERY_UNKNOWN",
          "decision recorded but native delivery is unconfirmed",
        ),
      );
      return {
        ok: false,
        duplicate: false,
        nativeSent: false,
        state: "decided",
        code: "ERR_DELIVERY_UNKNOWN",
      };
    }
    this.#settleWaiters(key, decision);
    return { ok: true, duplicate: false, nativeSent: true, state: "decided" };
  }

  async sendMember(route: Route, text: string): Promise<DeliveryReceipt> {
    return this.#members.send({
      kind: "message",
      sessionId: route.sessionId,
      text,
    });
  }
}
