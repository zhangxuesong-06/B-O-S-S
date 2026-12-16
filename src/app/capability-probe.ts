/**
 * 原生许可能力的受控往返探测（P0-2）。
 *
 * 首次运行时还没有任何能力证据——直接跑真实任务会陷入循环依赖：成员发来
 * 原生许可请求，用户却因为 `permission.native` 未验证而没有"批准"能力。
 * 所以在授予需许可的岗位前，在**受管临时副本**里做一次可控的许可往返：
 *
 * 1. 用实际启动配置（executable/argv/version/identityHash）启动一次会话；
 * 2. 让它修改副本里的小文件（OpenCode 的 edit=ask 围栏会逼出原生许可请求）；
 * 3. 收到原生 `permission.request` 后，用**一次性拒绝**（优先 `reject_once`）
 *    把决定交回原调用，并核对投递回执 `delivered`；
 * 4. 往返成立才产出 `permission.native: verified` 的证据（source=live）。
 *
 * 只验证许可往返，不顺便授予 `conversation.reply` 等其他能力——那些要各自
 * 独立验证。`portFactory` 可注入，测试用可控 ACP 端口走同一入口。
 */

import { randomUUID } from "node:crypto";
import { mkdir, rm, writeFile } from "node:fs/promises";
import path from "node:path";

import type {
  AdapterEvent,
  LaunchConfig,
  RequestRef,
  RuntimePort,
  RuntimeSession,
  StartContext,
} from "../core/contracts.js";
import type { ProbeEvidence } from "../profiles/probe.js";
import { fenceAttemptWorkspace } from "./team-run.js";
import { configFor, portFor, type SelectedAgent } from "./solo-run.js";

export interface PermissionProbeOptions {
  agent: SelectedAgent;
  dataDir: string;
  portFactory?: (config: LaunchConfig) => RuntimePort;
  now?: () => string;
  timeoutMs?: number;
  /** 探测用提示；缺省让成员在受管副本里改一个小文件。 */
  prompt?: string;
}

export interface PermissionProbeResult {
  ok: boolean;
  reason?: string;
  evidence?: ProbeEvidence;
}

export async function probePermissionNative(
  options: PermissionProbeOptions,
): Promise<PermissionProbeResult> {
  const config = configFor(options.agent);
  const now = options.now ?? (() => new Date().toISOString());
  const timeoutMs = options.timeoutMs ?? 60_000;
  const probeRoot = path.join(
    options.dataDir,
    "probes",
    `perm_${randomUUID()}`,
  );
  const port = portFor(config, options.portFactory);
  const route = {
    projectId: "proj_probe",
    runId: `run_probe_${randomUUID()}`,
    revision: 1,
    nodeId: "probe",
    attemptId: `att_probe_${randomUUID()}`,
    sessionId: `sess_probe_${randomUUID()}`,
  };
  let session: RuntimeSession | null = null;
  let iterator: AsyncIterator<AdapterEvent> | null = null;
  try {
    await mkdir(probeRoot, { recursive: true });
    await writeFile(path.join(probeRoot, "probe.txt"), "probe\n", "utf8");
    // OpenCode 的 edit=ask 围栏逼出原生 patch 许可请求；不加围栏它可能直接改。
    if (/opencode/i.test(options.agent.product)) {
      await fenceAttemptWorkspace(probeRoot, { shell: "deny" });
    }
    const context: StartContext = {
      plan: { graphId: "tg_probe", revision: 1, hash: "hash-probe" },
      route,
      config,
      cwd: probeRoot,
      permissionProfile: "workspace-write",
      authorizedRoots: [probeRoot],
      scopeProof: null,
    };
    session = await port.start(context);
    const events = port.events(session)[Symbol.asyncIterator]();
    iterator = events;
    void port
      .send(session, {
        kind: "message",
        sessionId: session.sessionId,
        text:
          options.prompt ??
          "请只修改工作区里的 probe.txt，把内容改成 ok。直接使用你的文件编辑工具；如果工具要求修改许可，就照常发起许可请求，不要改用其他工具。",
      })
      .catch(() => undefined);

    const deadline = Date.now() + timeoutMs;
    // 只保留一个未决的 next()：超时轮询若每次新建 next()，被放弃的那个
    // 仍会抢走下一条事件（这里的事件是 session/update），循环永远读不到。
    let pendingNext: Promise<IteratorResult<AdapterEvent>> | null = null;
    const takeNext = (): Promise<IteratorResult<AdapterEvent>> => {
      if (!pendingNext) pendingNext = events.next();
      return pendingNext;
    };
    while (Date.now() < deadline) {
      const raced = await Promise.race([
        takeNext().then((result) => ({ kind: "event" as const, result })),
        new Promise<{ kind: "tick" }>((resolve) =>
          setTimeout(() => resolve({ kind: "tick" }), 500),
        ),
      ]);
      if (raced.kind === "tick") continue;
      const next = raced.result;
      pendingNext = null;
      if (next.done) break;
      if (next.value.kind !== "permission.request") continue;
      const request = next.value.payload.requestRef as RequestRef;
      const receipt = await port.send(session, {
        kind: "decision",
        sessionId: session.sessionId,
        request,
        decision: "deny",
      });
      if (receipt.state !== "delivered") {
        return {
          ok: false,
          reason: `native permission decision was not delivered: ${receipt.state}${
            receipt.detail ? ` (${receipt.detail})` : ""
          }`,
        };
      }
      return {
        ok: true,
        evidence: {
          configId: config.id,
          source: "live",
          version: config.version,
          profile: config.profile,
          checkedAt: now(),
          identityHash: config.identityHash,
          capabilities: {
            "permission.native": {
              state: "verified",
              detail:
                "native permission request observed; one-shot deny decision delivered",
            },
          },
        },
      };
    }
    return {
      ok: false,
      reason: `no native permission request observed within ${timeoutMs}ms`,
    };
  } catch (error) {
    return {
      ok: false,
      reason: `permission probe failed: ${
        error instanceof Error ? error.message : String(error)
      }`,
    };
  } finally {
    try {
      await iterator?.return?.();
    } catch {
      // ignore
    }
    try {
      if (session) await port.stop(session);
    } catch {
      // ignore
    }
    await rm(probeRoot, { recursive: true, force: true }).catch(() => undefined);
  }
}
