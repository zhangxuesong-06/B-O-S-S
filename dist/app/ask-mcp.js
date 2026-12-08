#!/usr/bin/env node
/**
 * 宿主 `ask_user` MCP 服务（T12/T23）。
 *
 * 由 ACP 成员进程按 `session/new` 的 mcpServers 启动。只暴露一个
 * 澄清工具；工具调用经命名管道交给宿主，宿主用同一次 tools/call
 * 的 JSON-RPC id 关联 RequestRef，用户答案作为工具结果返回。
 * stdout 只输出 MCP JSON-RPC，诊断写 stderr。
 */
import { connect } from "node:net";
import { createInterface } from "node:readline";
const pipeName = process.env.BOSS_ASK_PIPE;
const token = process.env.BOSS_ASK_TOKEN;
const pending = new Map();
let socket = null;
let connecting = null;
const send = (value) => {
    process.stdout.write(`${JSON.stringify(value)}\n`);
};
const reply = (id, result) => {
    send({ jsonrpc: "2.0", id, result });
};
const replyError = (id, code, message) => {
    send({ jsonrpc: "2.0", id, error: { code, message } });
};
const connectBridge = () => {
    if (socket)
        return Promise.resolve(socket);
    if (connecting)
        return connecting;
    if (!pipeName || !token) {
        return Promise.reject(new Error("BOSS_ASK_PIPE/BOSS_ASK_TOKEN not set"));
    }
    connecting = new Promise((resolve, reject) => {
        const candidate = connect(pipeName);
        let buffer = "";
        let ready = false;
        candidate.setEncoding("utf8");
        candidate.once("error", reject);
        candidate.on("data", (chunk) => {
            buffer += chunk;
            for (;;) {
                const index = buffer.indexOf("\n");
                if (index < 0)
                    break;
                const raw = buffer.slice(0, index).trim();
                buffer = buffer.slice(index + 1);
                if (!raw)
                    continue;
                let message;
                try {
                    message = JSON.parse(raw);
                }
                catch {
                    continue;
                }
                if (message.type === "ready") {
                    ready = true;
                    socket = candidate;
                    resolve(candidate);
                    continue;
                }
                const callId = String(message.callId ?? "");
                const waiter = pending.get(callId);
                if (!waiter)
                    continue;
                pending.delete(callId);
                if (message.type === "answer")
                    waiter.resolve(String(message.text ?? ""));
                else
                    waiter.reject(new Error(String(message.message ?? "ask failed")));
            }
        });
        candidate.once("connect", () => {
            candidate.write(`${JSON.stringify({ type: "hello", token })}\n`);
        });
        candidate.once("close", () => {
            if (!ready)
                reject(new Error("ask bridge closed before ready"));
            for (const waiter of pending.values()) {
                waiter.reject(new Error("ask bridge closed"));
            }
            pending.clear();
            socket = null;
            connecting = null;
        });
    });
    return connecting;
};
const ask = async (callId, question) => {
    const connection = await connectBridge();
    return new Promise((resolve, reject) => {
        pending.set(callId, { resolve, reject });
        connection.write(`${JSON.stringify({ type: "ask", callId, question })}\n`);
    });
};
const handle = async (message) => {
    const id = message.id;
    const method = typeof message.method === "string" ? message.method : "";
    if (!method)
        return;
    if (method === "initialize") {
        reply(id, {
            protocolVersion: typeof message.params === "object" && message.params !== null
                ? (message.params.protocolVersion ??
                    "2024-11-05")
                : "2024-11-05",
            capabilities: { tools: {} },
            serverInfo: { name: "boss-ask", version: "0.1.0" },
        });
        return;
    }
    if (method === "notifications/initialized")
        return;
    if (method === "ping") {
        reply(id, {});
        return;
    }
    if (method === "tools/list") {
        reply(id, {
            tools: [
                {
                    name: "ask_user",
                    description: "Ask the human user one clarification question. Use only when blocked on a decision that changes the deliverable, permissions, or acceptance; do not use it for command approval.",
                    inputSchema: {
                        type: "object",
                        properties: {
                            question: { type: "string", description: "The question to ask." },
                        },
                        required: ["question"],
                        additionalProperties: false,
                    },
                },
            ],
        });
        return;
    }
    if (method === "tools/call") {
        const params = typeof message.params === "object" && message.params !== null
            ? message.params
            : {};
        if (params.name !== "ask_user") {
            reply(id, {
                content: [{ type: "text", text: `unknown tool: ${String(params.name)}` }],
                isError: true,
            });
            return;
        }
        const args = typeof params.arguments === "object" && params.arguments !== null
            ? params.arguments
            : {};
        const question = typeof args.question === "string" ? args.question : "";
        if (!question.trim()) {
            reply(id, {
                content: [{ type: "text", text: "question is required" }],
                isError: true,
            });
            return;
        }
        try {
            const text = await ask(String(id), question);
            reply(id, { content: [{ type: "text", text }], isError: false });
        }
        catch (error) {
            reply(id, {
                content: [
                    {
                        type: "text",
                        text: `ask_user failed: ${error instanceof Error ? error.message : String(error)}`,
                    },
                ],
                isError: true,
            });
        }
        return;
    }
    if (id !== undefined) {
        replyError(id, -32601, `method not found: ${method}`);
    }
};
const input = createInterface({ input: process.stdin, crlfDelay: Infinity });
input.on("line", (raw) => {
    if (!raw.trim())
        return;
    let message;
    try {
        message = JSON.parse(raw);
    }
    catch {
        send({
            jsonrpc: "2.0",
            id: null,
            error: { code: -32700, message: "parse error" },
        });
        return;
    }
    void handle(message);
});
input.on("close", () => {
    socket?.destroy();
    process.exit(0);
});
//# sourceMappingURL=ask-mcp.js.map