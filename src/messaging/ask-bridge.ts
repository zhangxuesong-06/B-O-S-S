/**
 * 宿主提问桥（T12/T23）。
 *
 * 每次尝试启动一个仅当前用户可连的命名管道。宿主 MCP `ask_user`
 * 子进程通过它把原始 question/callId 送进来，宿主再用同一个
 * tools/call 的 callId 形成 RequestRef(kind=ask)，等待用户答案后
 * 把文本作为该工具调用的结果送回。桥本身不生成决定。
 */

import { randomUUID } from "node:crypto";
import { createServer, type Server, type Socket } from "node:net";
import { fileURLToPath } from "node:url";

import type { McpServerConfig, Route } from "../core/contracts.js";

export interface AskInvocation {
  callId: string;
  question: string;
}

export type AskHandler = (invocation: AskInvocation) => Promise<string>;

interface BridgeState {
  route: Route | null;
  connectionEpoch: number;
  handler: AskHandler | null;
}

const line = (value: unknown): string => `${JSON.stringify(value)}\n`;

export class AskBridge {
  readonly pipeName = `\\\\.\\pipe\\boss-ask-${randomUUID()}`;
  readonly token = randomUUID();
  readonly mcpServer: McpServerConfig;
  readonly #server: Server;
  readonly #sockets = new Set<Socket>();
  readonly #state: BridgeState = {
    route: null,
    connectionEpoch: 0,
    handler: null,
  };
  #closed = false;

  private constructor(server: Server) {
    this.#server = server;
    this.mcpServer = {
      name: "boss-ask",
      command: process.execPath,
      args: [fileURLToPath(new URL("../app/ask-mcp.js", import.meta.url))],
      env: [
        { name: "BOSS_ASK_PIPE", value: this.pipeName },
        { name: "BOSS_ASK_TOKEN", value: this.token },
      ],
    };
  }

  static async start(): Promise<AskBridge> {
    const server = createServer();
    const bridge = new AskBridge(server);
    // 先挂连接处理再 listen，避免 MCP 子进程在监听就绪后立刻连接
    // 时被漏接，导致 initialize/session-new 一直等。
    server.on("connection", (socket) => bridge.#accept(socket));
    await new Promise<void>((resolve, reject) => {
      server.once("error", reject);
      server.listen(bridge.pipeName, () => {
        server.off("error", reject);
        resolve();
      });
    });
    return bridge;
  }

  bind(route: Route, connectionEpoch: number, handler: AskHandler): void {
    this.#state.route = route;
    this.#state.connectionEpoch = connectionEpoch;
    this.#state.handler = handler;
  }

  #accept(socket: Socket): void {
    this.#sockets.add(socket);
    let buffer = "";
    let authenticated = false;
    socket.setEncoding("utf8");
    socket.on("data", (chunk: string) => {
      buffer += chunk;
      for (;;) {
        const index = buffer.indexOf("\n");
        if (index < 0) break;
        const raw = buffer.slice(0, index).trim();
        buffer = buffer.slice(index + 1);
        if (!raw) continue;
        let message: Record<string, unknown>;
        try {
          message = JSON.parse(raw) as Record<string, unknown>;
        } catch {
          socket.write(line({ type: "error", message: "invalid json" }));
          continue;
        }
        if (message.type === "hello") {
          if (message.token !== this.token) {
            socket.write(line({ type: "error", message: "invalid token" }));
            socket.destroy();
            return;
          }
          authenticated = true;
          socket.write(line({ type: "ready" }));
          continue;
        }
        if (!authenticated) {
          socket.write(line({ type: "error", message: "hello required" }));
          socket.destroy();
          return;
        }
        if (message.type !== "ask") continue;
        void this.#answer(
          socket,
          String(message.callId ?? ""),
          String(message.question ?? ""),
        );
      }
    });
    socket.on("error", () => this.#sockets.delete(socket));
    socket.on("close", () => this.#sockets.delete(socket));
  }

  async #answer(socket: Socket, callId: string, question: string): Promise<void> {
    if (!this.#state.handler || !this.#state.route) {
      socket.write(
        line({
          type: "error",
          callId,
          message: "no active attempt is bound to the ask bridge",
        }),
      );
      return;
    }
    try {
      const text = await this.#state.handler({ callId, question });
      socket.write(line({ type: "answer", callId, text }));
    } catch (error) {
      socket.write(
        line({
          type: "error",
          callId,
          message: error instanceof Error ? error.message : String(error),
        }),
      );
    }
  }

  close(): void {
    if (this.#closed) return;
    this.#closed = true;
    for (const socket of this.#sockets) socket.destroy();
    this.#sockets.clear();
    this.#server.close();
  }
}
