/**
 * Lead 收件箱（T12）。
 *
 * 成员请求先保存原文与来源，再送进真实 Lead 会话；Lead 忙时排队。
 * 收件箱只记录转问，不替代原生请求。
 */
import type { RequestRef } from "../core/contracts.js";
import type { OriginalRequest } from "./ask-user.js";
export interface LeadRequestRecord {
    ref: RequestRef;
    original: OriginalRequest;
    source: string;
    state: "queued" | "delivered";
    receivedAt: string;
}
export declare class LeadMailbox {
    readonly records: LeadRequestRecord[];
    readonly queued: LeadRequestRecord[];
    busy: boolean;
    deliver(ref: RequestRef, original: OriginalRequest, source: string): LeadRequestRecord;
    flush(): LeadRequestRecord[];
}
