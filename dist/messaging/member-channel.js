/**
 * 成员原生通道（T12）。
 *
 * 普通消息、澄清答复与许可决定分别投递；调用方只按原 RequestRef 发送。
 */
export class MemberChannel {
    sent = [];
    #senders = new Map();
    register(sessionId, sender) {
        this.#senders.set(sessionId, sender);
    }
    async send(message) {
        const sender = this.#senders.get(message.sessionId);
        const receipt = sender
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
    countFor(request, kind) {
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
            if (record.message.kind !== kind)
                return false;
            const ref = record.message.request;
            if (!ref)
                return false;
            return (JSON.stringify([
                ref.projectId,
                ref.runId,
                ref.revision,
                ref.nodeId,
                ref.attemptId,
                ref.sessionId,
                ref.kind,
                ref.connectionEpoch,
                ref.nativeId,
            ]) === key);
        }).length;
    }
}
//# sourceMappingURL=member-channel.js.map