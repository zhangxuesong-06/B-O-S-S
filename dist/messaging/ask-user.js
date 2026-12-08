/** 成员请求的原始内容与分类（T12）。 */
export function makeRequestRef(route, kind, connectionEpoch, nativeId) {
    return { ...route, kind, connectionEpoch, nativeId };
}
export function classifyRequest(original) {
    return original.kind;
}
//# sourceMappingURL=ask-user.js.map