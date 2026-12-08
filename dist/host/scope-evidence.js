/** 作用域证据摘要（T17）。 */
export function renderScopeEvidence(proof) {
    const details = proof.details ?? {};
    return [
        `策略：${proof.policy}`,
        `强制：${proof.enforcedBy}`,
        `可写根：${proof.writableRoots.join(", ") || "无"}`,
        `受控读取：${details.insideRead === true ? "成功" : "未成功"}`,
        `父进程写入：${details.insideWrite === true ? "成功" : "未成功"}`,
        `越界写入：${details.outsideWrite === true ? "被允许" : "被拒绝"}`,
        `子进程越界写入：${details.childOutsideWrite === true ? "被允许" : "被拒绝"}`,
        `用户文件未变：${details.userRefUnchanged === true ? "是" : "否"}`,
        proof.verified === true ? "结论：已验证" : `结论：未验证（${(proof.unverifiedReasons ?? []).join("; ")}）`,
    ];
}
//# sourceMappingURL=scope-evidence.js.map