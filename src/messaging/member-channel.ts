/**
 * 成员原生通道（T12）。
 *
 * 普通消息、澄清答复与许可决定分别投递；调用方只按原 RequestRef 发送。
 */

import type { RequestRef } from "../core/contracts.js";
import type { DeliveryReceipt } from "../core/contracts.js";

export type NativeMemberMessage =
  | { kind: "message"; sessionId: string; text: string }
  | { kind: "reply"; sessionId: string; request: RequestRef; text: string }
  | {
      kind: "decision";
      sessionId: string;
      request: RequestRef;
      decision: "approve" | "deny";
      nativeOptionId?: string;
    };

export type MemberSender = (
  message: NativeMemberMessage,
) => Promise<DeliveryReceipt> | DeliveryReceipt;

export interface SentRecord {
  message: NativeMemberMessage;
  receipt: DeliveryReceipt;
}

export class MemberChannel {
  readonly sent: SentRecord[] = [];
  readonly #senders = new Map<string, MemberSender>();

  register(sessionId: string, sender: MemberSender): void {
    this.#senders.set(sessionId, sender);
  }

  async send(message: NativeMemberMessage): Promise<DeliveryReceipt> {
    const sender = this.#senders.get(message.sessionId);
    const receipt: DeliveryReceipt = sender
      ? await sender(message)
      : {
          state: "unknown",
          request: message.kind === "message" ? null : message.request,
          deliveryId: null,
          sentAt: new Date().toISOString(),
          detail: "no native sender registered for session",
        };
    this.sent.push({ message, receipt });
    return receipt;
  }

  countFor(request: RequestRef, kind: "decision" | "reply"): number {
    const key = JSON.stringify([
      request.projectId,
      request.runId,
      request.revision,
      request.nodeId,
      request.attemptId,
      request.sessionId,
      request.kind,
      request.connectionEpoch,
      request.nativeId,
    ]);
    return this.sent.filter((record) => {
      if (record.message.kind !== kind) return false;
      const ref = record.message.request;
      if (!ref) return false;
      return (
        JSON.stringify([
          ref.projectId,
          ref.runId,
          ref.revision,
          ref.nodeId,
          ref.attemptId,
          ref.sessionId,
          ref.kind,
          ref.connectionEpoch,
          ref.nativeId,
        ]) === key
      );
    }).length;
  }
}
