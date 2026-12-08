/**
 * 成员原生通道（T12）。
 *
 * 普通消息、澄清答复与许可决定分别投递；调用方只按原 RequestRef 发送。
 */
import type { RequestRef } from "../core/contracts.js";
import type { DeliveryReceipt } from "../core/contracts.js";
export type NativeMemberMessage = {
    kind: "message";
    sessionId: string;
    text: string;
} | {
    kind: "reply";
    sessionId: string;
    request: RequestRef;
    text: string;
} | {
    kind: "decision";
    sessionId: string;
    request: RequestRef;
    decision: "approve" | "deny";
    nativeOptionId?: string;
};
export type MemberSender = (message: NativeMemberMessage) => Promise<DeliveryReceipt> | DeliveryReceipt;
export interface SentRecord {
    message: NativeMemberMessage;
    receipt: DeliveryReceipt;
}
export declare class MemberChannel {
    #private;
    readonly sent: SentRecord[];
    register(sessionId: string, sender: MemberSender): void;
    send(message: NativeMemberMessage): Promise<DeliveryReceipt>;
    countFor(request: RequestRef, kind: "decision" | "reply"): number;
}
