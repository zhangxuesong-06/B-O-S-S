/**
 * 运行视图的串行原子发布（B4）。
 *
 * `view.json` 同时被 `run watch`、第二个观察进程和本进程的读模型读取。
 * 早先单人 onView 与团队 writeView 都是 fire-and-forget 的直接 writeFile：
 * - 并发写会让读者看到半帧 JSON；
 * - 先发起的旧帧可能后落盘，把终态覆盖成旧状态。
 *
 * 这里对同一个文件维护一条串行队列：每次发布先把视图序列化成不可变文本，
 * 队列里依次写唯一临时文件再同目录 rename 替换；失败时保留上一份好视图并
 * 记录诊断，不抛出到运行主流程。结束时用 `drain()` 等队列排空。
 */

import { mkdir, rename, rm, writeFile } from "node:fs/promises";
import path from "node:path";

import type { ViewState } from "../ui/transcript.js";

export interface ViewWriterDiagnostics {
  file: string;
  published: number;
  failures: number;
  lastError: string | null;
}

export class RunViewWriter {
  readonly file: string;
  #queue: Promise<void> = Promise.resolve();
  #sequence = 0;
  #published = 0;
  #failures = 0;
  #lastError: string | null = null;

  constructor(file: string) {
    this.file = path.resolve(file);
  }

  /**
   * 发布一份视图。调用瞬间就序列化（之后调用方再改原对象不会影响这一帧），
   * 返回的 Promise 在本次写入完成（成功或失败被记录）后 resolve。
   */
  publish(view: ViewState): Promise<void> {
    const text = `${JSON.stringify(view, null, 2)}\n`;
    const temp = `${this.file}.${process.pid}.${++this.#sequence}.tmp`;
    const task = this.#queue.then(async () => {
      try {
        await mkdir(path.dirname(this.file), { recursive: true });
        await writeFile(temp, text, "utf8");
        // Windows 上读者/杀毒/索引器短暂持有目标文件时 rename 会偶发 EPERM/
        // EBUSY；短暂重试而不是把一帧好视图误记为失败。
        let renamed = false;
        let lastError: unknown = null;
        for (let attempt = 0; attempt < 25; attempt += 1) {
          try {
            await rename(temp, this.file);
            renamed = true;
            break;
          } catch (error) {
            lastError = error;
            const code = (error as NodeJS.ErrnoException).code;
            if (code !== "EPERM" && code !== "EBUSY" && code !== "EACCES" && code !== "ENOENT") break;
            await new Promise((resolve) => setTimeout(resolve, Math.min(80, 5 * (attempt + 1))));
          }
        }
        if (!renamed) throw lastError;
        this.#published += 1;
      } catch (error) {
        this.#failures += 1;
        this.#lastError = error instanceof Error ? error.message : String(error);
        await rm(temp, { force: true }).catch(() => undefined);
      }
    });
    this.#queue = task.catch(() => undefined);
    return task;
  }

  /** 等已排队的发布全部完成。 */
  async drain(): Promise<void> {
    await this.#queue;
  }

  diagnostics(): ViewWriterDiagnostics {
    return {
      file: this.file,
      published: this.#published,
      failures: this.#failures,
      lastError: this.#lastError,
    };
  }
}

const writers = new Map<string, RunViewWriter>();

export const viewWriterFor = (file: string): RunViewWriter => {
  const key = path.resolve(file);
  let writer = writers.get(key);
  if (!writer) {
    writer = new RunViewWriter(key);
    writers.set(key, writer);
  }
  return writer;
};

export const viewWriterDiagnostics = (file: string): ViewWriterDiagnostics =>
  viewWriterFor(file).diagnostics();
