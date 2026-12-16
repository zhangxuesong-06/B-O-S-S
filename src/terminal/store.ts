/**
 * 终端会话元数据与接管租约的持久化（Task 9）。
 *
 * 终端进程本身不能跨重启存活：上一进程退出（或被杀死）后，辅助进程收到的
 * stdin 关闭会结束它承载的子进程。但"这台运行曾经开过哪个终端窗格、租约
 * 发给过谁、谁在什么时候写了多少字节"是审计与恢复需要的事实，必须落盘。
 *
 * 一个项目一个 `<dataDir>/terminals.json`，原子写（临时文件 + 改名）；
 * 进程重启后由 `ConPtyTerminalHost` 装载并核对：上次还标着 `running` 的
 * 会话标成 `interrupted`、补一条停止报告，未释放的租约补上 `releasedAt`。
 * 装载出来的窗格以 detached 形式留在快照里（屏幕不可用、不能再输入），
 * 不会伪装成"终端还活着"。
 */

import {
  mkdirSync,
  readFileSync,
  renameSync,
  writeFileSync,
} from "node:fs";
import path from "node:path";

import type {
  Route,
  TakeoverLease,
} from "../core/contracts.js";
import type { TerminalInputRecord, TerminalStopReport } from "./contracts.js";

export type StoredTerminalStatus = "running" | "exited" | "stopped" | "interrupted";

export interface StoredTerminalSession {
  sessionId: string;
  paneId: string;
  route: Route;
  configId: string;
  product: string;
  role: string;
  executable: string;
  argv: string[];
  cwd: string;
  columns: number;
  rows: number;
  createdAt: string;
  lastSeenAt: string;
  ownerPid: number;
  status: StoredTerminalStatus;
  attached: boolean;
  report: TerminalStopReport | null;
}

export interface StoredTerminalState {
  version: 1;
  sessions: StoredTerminalSession[];
  leases: TakeoverLease[];
  inputLog: TerminalInputRecord[];
}

export class TerminalStateStore {
  readonly path: string;

  constructor(filePath: string) {
    this.path = filePath;
  }

  /** 读回磁盘状态；文件不存在、损坏或版本不认识时返回空状态。 */
  load(): StoredTerminalState {
    try {
      const parsed = JSON.parse(readFileSync(this.path, "utf8")) as Partial<StoredTerminalState>;
      if (
        parsed === null ||
        typeof parsed !== "object" ||
        parsed.version !== 1 ||
        !Array.isArray(parsed.sessions) ||
        !Array.isArray(parsed.leases) ||
        !Array.isArray(parsed.inputLog)
      ) {
        return { version: 1, sessions: [], leases: [], inputLog: [] };
      }
      return {
        version: 1,
        sessions: parsed.sessions as StoredTerminalSession[],
        leases: parsed.leases as TakeoverLease[],
        inputLog: parsed.inputLog as TerminalInputRecord[],
      };
    } catch {
      return { version: 1, sessions: [], leases: [], inputLog: [] };
    }
  }

  /**
   * 原子写回。写失败不抛：磁盘问题不能让一次已完成的终端操作（例如用户
   * 已经敲进去的输入）变成失败；内存状态仍然有效。
   */
  save(state: StoredTerminalState): void {
    const temp = `${this.path}.${process.pid}.${Date.now()}.tmp`;
    try {
      mkdirSync(path.dirname(this.path), { recursive: true });
      writeFileSync(temp, `${JSON.stringify(state, null, 2)}\n`, "utf8");
      renameSync(temp, this.path);
    } catch {
      // 见上：持久化是恢复与审计的旁路，不改变本次操作结果。
    }
  }
}
