/**
 * 配置与节点匹配（T10）。
 *
 * 先按岗位必需能力、角色与剩余容量过滤；同一节点只产生一个尝试。
 */
const verified = (config, capability) => config.capabilities.capabilities[capability]
    ?.state === "verified";
export const configCanTake = (node, config) => {
    if (config.active >= config.capacity)
        return false;
    if (!config.roles.includes("*") && !config.roles.includes(node.role)) {
        return false;
    }
    return node.requiredCapabilities.every((capability) => verified(config, capability));
};
export function chooseConfig(node, configs) {
    return (configs
        .filter((config) => configCanTake(node, config))
        .sort((left, right) => left.active - right.active ||
        left.configId.localeCompare(right.configId))[0] ?? null);
}
export function makeAssignment(runId, revision, node, config, attemptId) {
    return {
        runId,
        revision,
        nodeId: node.id,
        attemptId,
        configId: config.configId,
        role: node.role,
        inputArtifactIds: [...node.inputs],
        permissionProfile: node.permissionProfile,
        readScopes: [...(node.readScopes ?? [])],
        writeScopes: [...(node.writeScopes ?? [])],
        approvalOperations: [...(node.approvalOperations ?? [])],
        tempDir: node.tempDir,
    };
}
//# sourceMappingURL=assign.js.map