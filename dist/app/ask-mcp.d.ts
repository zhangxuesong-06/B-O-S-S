#!/usr/bin/env node
/**
 * 宿主 `ask_user` MCP 服务（T12/T23）。
 *
 * 由 ACP 成员进程按 `session/new` 的 mcpServers 启动。只暴露一个
 * 澄清工具；工具调用经命名管道交给宿主，宿主用同一次 tools/call
 * 的 JSON-RPC id 关联 RequestRef，用户答案作为工具结果返回。
 * stdout 只输出 MCP JSON-RPC，诊断写 stderr。
 */
export {};
