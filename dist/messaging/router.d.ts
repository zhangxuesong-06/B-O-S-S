/**
 * 成员请求路由（T12）。
 *
 * ask 与 permit 都按完整 RequestRef 绑定；普通成员消息只走普通投递，
 * 不会授予许可。倒序处理时每个决定仍回到原连接、原会话、原请求。
 */
import type { DeliveryReceipt, RequestRef, Route } from "../core/contracts.js";
import type { Store } from "../store/sqlite.js";
import type { LeadMailbox } from "./lead-mailbox.js";
import type { MemberChannel } from "./member-channel.js";
import type { OriginalRequest } from "./ask-user.js";
export type RouterState = "pending" | "decided" | "expired" | "unknown";
export type RouterDecision = {
    kind: "approve" | "deny";
    nativeOptionId?: string;
} | {
    kind: "answer";
    text: string;
};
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
export declare class RouterError extends Error {
    readonly code: string;
    constructor(code: string, message: string);
}
export declare class RequestRouter {
    #private;
    readonly audit: string[];
    constructor(options: RouterOptions);
    receiveRequest(ref: RequestRef, original: OriginalRequest): {
        key: string;
        state: RouterState;
    };
    forwardToLead(ref: RequestRef): void;
    getState(ref: RequestRef): RouterState;
    /**
     * 等待某次 ask 的用户决定。宿主 MCP `ask_user` 用它把答案作为原
     * tools/call 的结果返回；决定仍只由 `answer()` 产生。
     */
    waitForDecision(ref: RequestRef): Promise<RouterDecision>;
    answer(ref: RequestRef, decision: RouterDecision): Promise<AnswerResult>;
    sendMember(route: Route, text: string): Promise<DeliveryReceipt>;
}
