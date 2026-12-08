/** 管理区许可视图（T13）。 */
export function listApprovals(state) {
    return state.panes.flatMap((pane) => pane.pendingApprovals.map((approval) => ({
        paneId: pane.id,
        role: pane.role,
        title: approval.title,
        command: approval.command ?? null,
        scope: approval.scope ?? null,
        request: approval.ref,
    })));
}
export function findApproval(state, ref) {
    return listApprovals(state).find((approval) => approval.request.sessionId === ref.sessionId &&
        approval.request.nativeId === ref.nativeId &&
        approval.request.connectionEpoch === ref.connectionEpoch &&
        approval.request.kind === ref.kind) ?? null;
}
//# sourceMappingURL=management.js.map