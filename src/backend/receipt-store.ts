/**
 * 命令回执的持久化（Task 9）。
 *
 * 命令账本在内存里时，重启后的第一件事就是把 `commandId` 去重忘掉：客户端
 * 拿同一个 commandId 重发一条已经生效的命令（例如 `delivery.approve`），
 * 新进程会当成新命令再执行一次。这里把每条回执连同受理时的命令指纹落到
 * `<dataDir>/receipts/<sha256(commandId)>.json`，重启后账本从这些文件恢复。
 *
 * 一条命令一个文件，而不是一个整表：CLI 每条命令是一个进程，两个进程可能
 * 同时写回执——各写各的文件不会互相覆盖，也不需要跨进程锁。
 *
 * 原子性同 `saveProjectState`：先写临时文件再改名，读者不会读到半截 JSON。
 * 读不出来的条目跳过（崩溃时可能留下半截临时文件；正式文件本身是原子的）。
 */

import { createHash } from "node:crypto";
import {
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  writeFileSync,
} from "node:fs";
import path from "node:path";

import type { CommandReceipt } from "./contracts.js";

/** 磁盘上一条回执的形态。 */
interface StoredReceipt {
  version: 1;
  commandId: string;
  /** 受理时的命令指纹；被拒绝的命令不占用 ID，没有指纹。 */
  fingerprint: string | null;
  /** 写下这条回执的进程；用来判断 accepted 回执是不是还属于一个活着的进程。 */
  ownerPid: number | null;
  receipt: CommandReceipt;
}

/** 从磁盘读回的一条回执，连同恢复账本所需的旁路信息。 */
export interface StoredReceiptEntry {
  receipt: CommandReceipt;
  fingerprint: string | null;
  ownerPid: number | null;
}

const fileFor = (dir: string, commandId: string): string =>
  path.join(
    dir,
    `${createHash("sha256").update(commandId).digest("hex")}.json`,
  );

export class ReceiptStore {
  readonly dir: string;

  constructor(dataDir: string) {
    this.dir = path.join(dataDir, "receipts");
  }

  /**
   * 读回全部回执。坏条目跳过；目录不存在时返回空（还没写过回执）。
   * 顺序按受理时间、再按 commandId，保证同一份磁盘状态两次读出来一样。
   */
  load(): StoredReceiptEntry[] {
    let names: string[];
    try {
      names = readdirSync(this.dir);
    } catch {
      return [];
    }
    const entries: StoredReceiptEntry[] = [];
    for (const name of names) {
      if (!name.endsWith(".json")) continue;
      try {
        const parsed = JSON.parse(
          readFileSync(path.join(this.dir, name), "utf8"),
        ) as StoredReceipt;
        if (
          parsed === null ||
          typeof parsed !== "object" ||
          parsed.version !== 1 ||
          typeof parsed.receipt !== "object" ||
          parsed.receipt === null ||
          typeof parsed.receipt.commandId !== "string"
        ) {
          continue;
        }
        entries.push({
          receipt: parsed.receipt,
          fingerprint:
            typeof parsed.fingerprint === "string" ? parsed.fingerprint : null,
          ownerPid: typeof parsed.ownerPid === "number" ? parsed.ownerPid : null,
        });
      } catch {
        // 半截或损坏的条目跳过；其它命令的回执仍然有效。
      }
    }
    entries.sort((left, right) => {
      const byTime = left.receipt.acceptedAt.localeCompare(right.receipt.acceptedAt);
      return byTime !== 0
        ? byTime
        : left.receipt.commandId.localeCompare(right.receipt.commandId);
    });
    return entries;
  }

  /**
   * 写一条回执（新增或覆盖同一个 commandId）。
   *
   * 写失败不抛：和事件日志一样，磁盘问题不能把一条已经执行完的命令变成
   * 失败——内存里的回执仍然有效。
   */
  save(
    receipt: CommandReceipt,
    fingerprint: string | undefined,
    ownerPid: number = process.pid,
  ): void {
    const stored: StoredReceipt = {
      version: 1,
      commandId: receipt.commandId,
      fingerprint: fingerprint ?? null,
      ownerPid,
      receipt,
    };
    const target = fileFor(this.dir, receipt.commandId);
    const temp = `${target}.${process.pid}.${Date.now()}.tmp`;
    try {
      mkdirSync(this.dir, { recursive: true });
      writeFileSync(temp, `${JSON.stringify(stored)}\n`, "utf8");
      renameSync(temp, target);
    } catch {
      // 见上：回执已受理并执行，写盘失败只影响"跨重启去重"，不改变本次结果。
    }
  }
}
