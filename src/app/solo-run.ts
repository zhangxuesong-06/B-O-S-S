/**
 * 单会话运行（T14 → 首条任务闭环）。
 *
 * 按用户选定的 Agent 启动一次真实会话：复制尝试副本、套用写围栏、
 * 发送节点指令，把事件归并成同屏条目，权限请求交给管理区决定。
 *
 * 只做一件事：让用户看到“任务真的在某个 Agent 里跑起来”。产物交付
 * 仍走 T19/T21，本模块不直接改用户目录。
 */

import {
  cp,
  mkdir,
  open,
  readFile,
  rename,
  rm,
  stat,
  writeFile,
} from "node:fs/promises";
import path from "node:path";

import { acpPort } from "../adapters/acp.js";
import { codexPort } from "../adapters/codex.js";
import { commandPort } from "../adapters/command.js";
import { openCodeServerPort } from "../adapters/opencode-server.js";
import { codexServerPort } from "../adapters/codex-server.js";
import type {
  DeliveryReceipt,
  LaunchConfig,
  RequestRef,
  Route,
  RuntimePort,
  RuntimeSession,
} from "../core/contracts.js";
import { prepareAttemptWorkspace } from "../host/member-session.js";
import {
  createViewState,
  reduceView,
  renderView,
  type UiPane,
  type ViewState,
} from "../ui/transcript.js";
import { previewSoloChanges } from "../workspace/solo-delivery.js";
import { fenceAttemptWorkspace } from "./team-run.js";
import { DEFAULT_SCOPE_QUOTA, type ScopeQuota } from "../messaging/scope-guard.js";
import { viewWriterFor } from "./view-writer.js";

export interface SelectedAgent {
  candidateId: string;
  product: string;
  executable: string;
  argv: string[];
  transport: "acp" | "app-server" | "command" | "opencode-server" | "codex-server";
  version: string | null;
  profile: string;
  identityHash: string;
  selectedAt: string;
  /** 用户指定的模型；为空时沿用工具默认。 */
  requestedModel?: string | null;
}

export interface SoloPending {
  request: RequestRef;
  text: string;
  command: string | null;
}

/**
 * 活着的结构化成员会话控制句柄。
 *
 * 只有运行进程持有真实 RuntimeSession/port 时才产出；跨进程观察者拿不到，
 * 因此 member.* 控制命令不会凭空成功。输入默认关闭，开启后才允许发送普通消息。
 */
export interface LiveMemberControl {
  route: Route;
  sessionId: string;
  inputEnabled: () => boolean;
  sendMessage: (text: string) => Promise<DeliveryReceipt>;
  setInputEnabled: (enabled: boolean) => Promise<void>;
}

/** 独立会话运行默认的尝试 / 会话标识（真实运行由调用方传入）。 */
export const SOLO_ATTEMPT_ID = "att_solo";
export const SOLO_SESSION_ID = "sess_solo";

export interface SoloRunOptions {
  root: string;
  runRoot: string;
  agent: SelectedAgent;
  instruction: string;
  goal: string;
  nodeId: string;
  role: string;
  /** 节点可写的相对范围；缺省为整棵工作副本。 */
  writeScopes?: string[];
  /** 节点可读的相对范围；缺省为整棵工作副本。 */
  readScopes?: string[];
  /** 真实项目标识；缺省保留独立场景使用的固定值。 */
  projectId?: string;
  /** 真实运行标识；缺省取运行目录名（单会话运行时它就是真实 runId）。 */
  runId?: string;
  /**
   * 本次尝试 / 会话的标识。
   *
   * 缺省沿用独立场景的固定值（`att_solo` / `sess_solo`）；真实运行必须传入，
   * 且与读模型给出的窗格身份一致（`att_<node>_<rev>` / `sess_<node>_<rev>`）——
   * 否则快照里窗格的 attemptId/sessionId 与待决请求引用对不上，校验器会拒
   * 整份快照（本机真实 OpenCode 运行实测）。
   */
  attemptId?: string;
  sessionId?: string;
  /**
   * 确认图的版本 / 图引用（B5）。
   *
   * 正式路径必须传真实确认图、版本与哈希；缺省保留独立场景的夹具身份
   * （`tg_solo` / `hash-solo` / 版本 1）。
   */
  revision?: number;
  plan?: { graphId: string; revision: number; hash: string };
  /** 本次尝试的独立私有临时目录（相对尝试根）；缺省 `tmp/solo`。 */
  tempDir?: string;
  /** 本次尝试的输入产物标识（来自图节点 inputs）。 */
  inputArtifactIds?: string[];
  /** 本次尝试的权限档（readonly / workspace-write）。 */
  permissionProfile?: string;
  /** 范围内仍需逐次审批的命令（来自确认后的节点策略）。 */
  approvalOperations?: string[];
  /** 允许在写范围内申请逐次审批的文件操作（来自确认后的节点策略）。 */
  allowFileApproval?: boolean;
  /**
   * 原生许可请求的批准能力是否已验证（P0-2）。
   *
   * 缺省 `true`（直接调用 runSoloAgent 的旧路径/测试）；真实运行由调用方先
   * 做受控许可往返或读已存证据。`false` 时收到需要用户批准的许可请求直接
   * 拒绝并以 blocked 收尾，不进入 180 秒等待。
   */
  permissionCapabilityVerified?: boolean;
  permissionBlockReason?: string;
  /** 从上一轮尚未写回的交付里带入基线的文件。 */
  seedFiles?: Array<{ relativePath: string; sourcePath: string }>;
  /** 用户对该权限请求的决定；由 CLI 从决定文件读出。 */
  decide: (pending: SoloPending) => Promise<"approve" | "deny">;
  onPending?: (pending: SoloPending[]) => void | Promise<void>;
  onView?: (view: ViewState) => void | Promise<void>;
  /** 原生同会话适配器启动/结束时通知宿主（P0 路线 A）。 */
  onSession?: (session: RuntimeSession) => void | Promise<void>;
  onSessionEnd?: (session: RuntimeSession) => void | Promise<void>;
  /** 活跃成员会话句柄（供运行中的 member.send / input.enable / revoke）。 */
  onMemberControl?: (control: LiveMemberControl) => void | Promise<void>;
  /** 事件流里等不到下一件事时的上限。 */
  timeoutMs?: number;
  portFactory?: (config: LaunchConfig) => RuntimePort;
  /**
   * 越界配额。
   *
   * 成员反复请求越界操作时，逐条拒绝等于邀请它继续试探。超过上限就结束这次
   * 尝试（`blocked` + 明确原因），由用户决定停节点还是改范围。默认值与
   * `ScopeGuard` 一致。
   */
  scopeQuota?: ScopeQuota;
  /**
   * 外部中止。
   *
   * 用户按"停止"时，`attempt.stop` 通过它让这次尝试尽快收尾：循环不再等
   * 下一件事，`finally` 里的 `port.stop` 关掉会话。中止不是失败——结果状态
   * 是 `stopped`，界面据此显示"已停止"而不是"失败"。
   */
  abort?: AbortSignal;
}

export interface SoloRunResult {
  status: "completed" | "failed" | "blocked";
  reason?: string;
  finalText: string;
  entries: number;
  pending: SoloPending[];
  denials: number;
  workspace: string;
  /** 越出节点写范围的文件（相对路径）。 */
  scopeViolations: string[];
  view: ViewState;
  /** 本尝试实际写入的围栏规则，交付回执据此标注边界来源。 */
  fenceEvidence: string[];
}

const now = (): string => new Date().toISOString();

const commandApprovalAllowed = (
  approvalOperations: string[] | undefined,
  command: string | null,
): boolean => {
  if (!command) return false;
  const wanted = command.trim();
  if (!wanted) return false;
  return (approvalOperations ?? []).some((entry) => {
    const listed = entry.trim();
    return listed.length > 0 && (wanted === listed || wanted.startsWith(`${listed} `));
  });
};

const normalizeRel = (value: string): string =>
  value
    .split(String.fromCharCode(92))
    .join("/")
    .replace(/^\.\/+/, "")
    .replace(/\/+$/, "");

/** 相对路径是否落在任一写范围内。 */
const withinScopes = (relative: string, scopes: string[]): boolean => {
  if (scopes.some((scope) => normalizeRel(scope) === "." || scope === ".")) {
    return true;
  }
  const target = normalizeRel(relative);
  return scopes.some((scope) => {
    const base = normalizeRel(scope);
    if (!base || base === ".") return true;
    return target === base || target.startsWith(`${base}/`);
  });
};

/**
 * 从工具的原始输入里提取文件路径（edit/write/patch 都带上）。
 *
 * 相对路径（如 `hello.txt`）没有斜杠，旧过滤会把它丢掉，导致文件许可的
 * 目标清单为空、越界检查从未执行——只要策略允许就被放行。这里按已知
 * 路径键提取，不要求字符串里含分隔符；无法解析到目标时由调用方拒绝。
 */
const toolPaths = (toolCall: unknown): string[] => {
  const out: string[] = [];
  const pathKeys = new Set([
    "filePath",
    "file_path",
    "path",
    "target",
    "targetPath",
    "file",
    "fileName",
    "filename",
  ]);
  const add = (value: string): void => {
    const trimmed = value.trim();
    if (trimmed) out.push(trimmed);
  };
  const visit = (value: unknown, depth: number, pathContext: boolean): void => {
    if (depth > 6 || value === null || value === undefined) return;
    if (Array.isArray(value)) {
      for (const item of value) {
        if (pathContext && typeof item === "string") add(item);
        else visit(item, depth + 1, pathContext);
      }
      return;
    }
    if (typeof value !== "object") return;
    for (const [key, child] of Object.entries(value as Record<string, unknown>)) {
      const childIsPath = pathContext || pathKeys.has(key);
      if (childIsPath && typeof child === "string") {
        add(child);
      } else {
        visit(child, depth + 1, childIsPath);
      }
    }
  };
  visit(toolCall, 0, false);
  return [...new Set(out)];
};

export const configFor = (agent: SelectedAgent): LaunchConfig => ({
  id: `cfg_${agent.candidateId}`,
  candidateId: agent.candidateId,
  executable: agent.executable,
  argv: agent.argv,
  cwd: null,
  profile: agent.profile,
  version: agent.version,
  identityHash: agent.identityHash,
  // P0 路线 A：OpenCode 可由 BOSS 托管 v2 server（HTTP/SSE）同时供原生 TUI
  // 附着；默认保留既有 ACP，显式开关切换到 server 适配器。
  transport:
    /opencode/i.test(agent.product) &&
    (process.env.BOSS_OPENCODE_TRANSPORT === "server" ||
      agent.transport === "opencode-server")
      ? "opencode-server"
      : /codex/i.test(agent.product) &&
          (process.env.BOSS_CODEX_TRANSPORT === "server" ||
            agent.transport === "codex-server")
        ? "codex-server"
        : agent.transport,
  requestedModel: agent.requestedModel ?? null,
  ...(agent.product && /opencode/i.test(agent.product)
    ? { env: { OPENCODE_DISABLE_MODELS_FETCH: "1" } }
    : {}),
  // DSH 的沙箱模式由环境变量决定；不显式下发就会落到工具的默认档。
  // 产品策略是 DSH 只做只读 Lead，因此这里统一固定 read-only。
  ...(agent.product && /dsh|deepseek/i.test(agent.product)
    ? { env: { DSH_PERMISSION_MODE: "read-only" } }
    : {}),
});

export const portFor = (config: LaunchConfig, factory?: (c: LaunchConfig) => RuntimePort) =>
  factory?.(config) ??
  (config.transport === "acp"
    ? acpPort(config)
    : config.transport === "app-server"
      ? codexPort(config)
      : config.transport === "opencode-server"
        ? openCodeServerPort(config)
        : config.transport === "codex-server"
          ? codexServerPort(config)
          : commandPort(config));

/** 复制项目到运行目录，跳过应用数据与运行目录本身。 */
async function copyBase(
  source: string,
  target: string,
  excluded: string[],
): Promise<void> {
  await mkdir(target, { recursive: true });
  await cp(source, target, {
    recursive: true,
    force: true,
    filter: (entry) => {
      const resolved = path.resolve(entry);
      return !excluded.some(
        (skip) =>
          resolved === skip || resolved.startsWith(`${skip}${path.sep}`),
      );
    },
  });
}

/**
 * 等一小段安静时间，但中止时立刻返回。
 *
 * 只用于主循环的 idle 等待：它必须能被中止打断，否则用户按"停止"之后
 * 界面还要等满一个安静窗口才反应。
 */
const idleWait = (ms: number, abort?: AbortSignal): Promise<null> =>
  new Promise((resolve) => {
    const timer = setTimeout(() => {
      abort?.removeEventListener("abort", onAbort);
      resolve(null);
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      resolve(null);
    };
    if (abort?.aborted) {
      clearTimeout(timer);
      resolve(null);
      return;
    }
    abort?.addEventListener("abort", onAbort, { once: true });
  });

export async function runSoloAgent(
  options: SoloRunOptions,
): Promise<SoloRunResult> {
  const timeoutMs = options.timeoutMs ?? 180_000;
  const baseRoot = path.join(options.runRoot, "base");
  // prepareAttemptWorkspace 自己会追加 `attempts/<id>`；这里传运行根，
  // 避免出现 attempts/attempts 两层。
  const attemptRoot = options.runRoot;
  const excluded = [path.resolve(options.root, ".boss"), path.resolve(options.runRoot)];
  const insideRoot = (candidate: string): boolean => {
    const relative = path.relative(path.resolve(options.root), path.resolve(candidate));
    return relative === "" || (!relative.startsWith("..") && !path.isAbsolute(relative));
  };
  if (insideRoot(options.runRoot)) {
    throw new Error(
      `run root must be outside the project: ${options.runRoot}`,
    );
  }
  await copyBase(options.root, baseRoot, excluded);
  for (const seed of options.seedFiles ?? []) {
    const target = path.join(baseRoot, seed.relativePath);
    await mkdir(path.dirname(target), { recursive: true });
    await cp(seed.sourcePath, target, { force: true });
  }

  const attemptId = options.attemptId ?? SOLO_ATTEMPT_ID;
  // 请求引用与 Assignment 用同一组标识；图运行里运行目录名是节点名，
  // 不能拿它当 runId，否则持久化的引用指向一个不存在的运行。
  const runId = options.runId ?? path.basename(options.runRoot);
  const projectId = options.projectId ?? "proj_solo";
  const readOnlyScope = (options.writeScopes ?? ["."]).length === 0;
  const revision = options.plan?.revision ?? options.revision ?? 1;
  const permissionProfile =
    options.permissionProfile ?? (readOnlyScope ? "readonly" : "workspace-write");
  const prepared = await prepareAttemptWorkspace({
    baseRoot,
    attemptRoot,
    assignment: {
      runId,
      revision,
      nodeId: options.nodeId,
      attemptId,
      configId: `cfg_${options.agent.candidateId}`,
      role: options.role,
      inputArtifactIds: [...(options.inputArtifactIds ?? [])],
      permissionProfile,
      readScopes: options.readScopes ?? ["."],
      writeScopes: options.writeScopes ?? ["."],
      approvalOperations: [...(options.approvalOperations ?? [])],
      allowFileApproval: options.allowFileApproval === true,
      tempDir: options.tempDir ?? "tmp/solo",
    },
  });
  // OpenCode 用项目级配置围栏；DSH 由供应商沙箱模式约束，不改它的配置。
  const isOpenCode = /opencode/i.test(options.agent.product);
  const isDsh = /dsh|deepseek/i.test(options.agent.product);
  if (isOpenCode) {
    // 写岗位严格口径：shell 无法判断重定向目标，一律拒绝。
    await fenceAttemptWorkspace(prepared.workspace, { shell: "deny" });
  }
  const fenceEvidence = isOpenCode
    ? [`fence:${options.agent.product}:edit=ask,external_directory=deny,shell=deny`]
    : isDsh
      ? [`fence:${options.agent.product}:DSH_PERMISSION_MODE=read-only`]
      : // 未登记围栏的产品没有边界证据，交付阶段会因此被拒绝。
        [];

  const config = configFor(options.agent);
  const port = portFor(config, options.portFactory);
  const sessionId = options.sessionId ?? SOLO_SESSION_ID;
  const route = {
    projectId,
    runId,
    revision,
    nodeId: options.nodeId,
    attemptId,
    sessionId,
  };

  const pane: UiPane = {
    id: "pane_lead",
    role: options.role,
    product: options.agent.product,
    nodeId: options.nodeId,
    status: "running",
    entries: [],
    lastProgressAt: null,
    pendingApprovals: [],
    inputEnabled: false,
    canSend: false,
    scrollOffset: 0,
    search: "",
    expanded: false,
  };
  let view = createViewState([pane]);
  const entries = (text: string, kind: "message" | "tool" | "result" = "message", source = "member") => {
    view = reduceView(view, { type: kind, paneId: pane.id, text, time: now(), source });
    options.onView?.(view);
  };
  const setStatus = (status: UiPane["status"]) => {
    view = reduceView(view, {
      type: "summary",
      paneId: pane.id,
      text: `状态：${status}`,
      time: now(),
      source: "host",
      progress: false,
    });
    view.panes[0]!.status = status;
    options.onView?.(view);
  };

  let denials = 0;
  // 越界目标去重：只看总数，成员可以对同一目标猛试；只看目标数，它可以换着
  // 目标试。两个维度都要限，所以两个都记。
  const deniedTargets = new Set<string>();
  let quotaExceeded = false;
  let permissionBlocked: string | null = null;
  const quota = options.scopeQuota ?? DEFAULT_SCOPE_QUOTA;
  let session: RuntimeSession;
  const startContext = {
    plan: options.plan ?? { graphId: "tg_solo", revision, hash: "hash-solo" },
    route,
    config,
    cwd: prepared.workspace,
    permissionProfile,
    authorizedRoots: [prepared.workspace],
    // 供应商围栏负责进程边界，BOSS 不声称宿主已验证。
    scopeProof: null,
  };
  const transient = /JSON-RPC connection closed|Internal service failure|did not finish activating/i;
  try {
    try {
      session = await port.start(startContext);
    } catch (error) {
      // OpenCode 连续拉起会话时插件激活偶发失败：等一会再试一次。
      if (!transient.test(String(error))) throw error;
      entries(`启动失败，重试一次：${String(error)}`, "result", "host");
      await new Promise((resolve) => setTimeout(resolve, 6_000));
      session = await port.start(startContext);
    }
  } catch (error) {
    entries(`启动失败：${String(error)}`, "result", "host");
    return {
      status: "failed",
      reason: `agent failed to start: ${String(error)}`,
      finalText: "",
      entries: view.panes[0]!.entries.length,
      pending: [],
      denials,
      workspace: prepared.workspace,
      scopeViolations: [],
      fenceEvidence,
      view,
    };
  }

  try {
    await options.onSession?.(session);
  } catch (error) {
    entries(`原生会话窗格未启动：${error instanceof Error ? error.message : String(error)}`, "result", "host");
  }
  let inputEnabled = false;
  const syncInputPane = (): ViewState => {
    view = {
      ...view,
      revision: view.revision + 1,
      panes: view.panes.map((item) =>
        item.id === pane.id ? { ...item, inputEnabled } : item,
      ),
    };
    return view;
  };
  if (options.onMemberControl) {
    try {
      await options.onMemberControl({
        route,
        sessionId,
        inputEnabled: () => inputEnabled,
        sendMessage: async (text) => {
          if (!inputEnabled) throw new Error("member input is disabled for this attempt");
          return port.send(session, { kind: "message", sessionId, text });
        },
        setInputEnabled: async (enabled) => {
          inputEnabled = Boolean(enabled);
          syncInputPane();
          await options.onView?.(view);
        },
      });
    } catch (error) {
      entries(
        `成员控制句柄登记失败：${error instanceof Error ? error.message : String(error)}`,
        "result",
        "host",
      );
    }
  }
  const pending: SoloPending[] = [];
  let finalText = "";
  let sendOutcome: "done" | { error: string } | null = null;
  const sending = port
    .send(session, {
      kind: "message",
      sessionId,
      text: `${options.goal}\n\n${options.instruction}`,
    })
    .then(() => "done" as const)
    .catch((error) => ({ error: String(error) }));
  void sending.then((value) => {
    sendOutcome = value;
  });

  const iterator = port.events(session)[Symbol.asyncIterator]();
  const deadline = Date.now() + timeoutMs;
  let collectedFinal: string | null = null;
  /** 用户中止了这次尝试。中止不是失败，结果里要分开说。 */
  let stopped = false;
  // 只保留一个未决的 next()：超时轮询若每次都新建 next()，被放弃的那个
  // 仍会抢走下一件事，正文就丢了。
  let pendingNext: Promise<IteratorResult<{ kind: string; payload: Record<string, unknown> }>> | null =
    null;
  const takeNext = () => {
    if (!pendingNext) pendingNext = iterator.next();
    return pendingNext;
  };
  try {
    while (Date.now() < deadline) {
      // 用户按了停止：不再等下一件事，直接收尾。`finally` 会关掉会话。
      if (options.abort?.aborted) {
        stopped = true;
        break;
      }
      // 回合结束后队列里仍可能压着正文分片：给它一段安静窗口再收尾，
      // 不能因为 send 已返回就立刻跳出。
      const idleMs = sendOutcome ? 1_500 : 250;
      const next = await Promise.race([
        takeNext(),
        // 安静窗口也要能被中止唤醒：否则用户按下"停止"后还要等满 1.5 秒，
        // 界面看起来像没反应。
        idleWait(idleMs, options.abort),
      ]);
      if (next === null) {
        // 只在“已经等满安静窗口”时收尾；send 返回早于事件时不能立刻跳出。
        if (sendOutcome && idleMs >= 1_500) break;
        continue;
      }
      pendingNext = null; // 已消费，下一次重新取
      if (next.done) break;
      const event = next.value;
      if (event.kind === "message.delta") {
        const text = String(event.payload.text ?? "");
        if (text) {
          finalText += text;
          entries(text);
        }
      } else if (event.kind === "tool.update") {
        const update = (event.payload.update ?? {}) as Record<string, unknown>;
        entries(JSON.stringify(update).slice(0, 400), "tool");
      } else if (event.kind === "permission.request") {
        const request = event.payload.requestRef as RequestRef;
        const toolCall = (event.payload.toolCall ?? {}) as Record<string, unknown>;
        const text =
          typeof toolCall.title === "string" && toolCall.title
            ? String(toolCall.title)
            : "成员请求执行一次操作";
        const rawInput = (toolCall.rawInput ?? {}) as Record<string, unknown>;
        const command =
          typeof rawInput.command === "string" ? rawInput.command : null;
        // 逐请求授权：请求必须匹配节点的审批策略，否则直接拒绝，不交给
        // 用户——用户没有能力批准一条策略外的请求。文件操作与命令清单分开：
        // 文件操作要有 allowFileApproval 且非只读；命令要列在
        // approvalOperations 里。
        const isFileOperation = command === null || command.trim() === "";
        const targetPaths = toolPaths(event.payload.toolCall);
        if (isFileOperation && targetPaths.length === 0) {
          // 文件许可必须能解析出实际目标，才能核对是否落在写范围内；
          // 解析不出来的请求不能按"空目标=没越界"放行。
          view = reduceView(view, {
            type: "scope.denied",
            paneId: pane.id,
            nativeId: request.nativeId,
            operation: "edit",
            target: "(unparsed target)",
            reason: "cannot determine the file target from the permission request",
            time: now(),
          });
          await port.send(session, {
            kind: "decision",
            sessionId,
            request,
            decision: "deny",
          });
          continue;
        }
        // 写范围之外的请求由宿主直接拒绝，不占用户的审批。
        const scopes = options.writeScopes ?? ["."];
        const outside = targetPaths
          .map((target) =>
            path.isAbsolute(target)
              ? path.relative(prepared.workspace, target)
              : target,
          )
          .filter((relative) => {
            if (relative === "" || relative === ".") return false;
            if (relative.startsWith("..") || path.isAbsolute(relative)) return true;
            return !withinScopes(relative, scopes);
          });
        if (outside.length > 0) {
          denials += 1;
          for (const target of outside) deniedTargets.add(target);
          // 越界请求：直接拒绝，不占用户的审批（见下方配额）。
          // 超限判定用严格大于：`maxDenials: 8` 意思是"允许 8 次"，第 9 次
          // 才是反复试探。
          const overQuota =
            denials > quota.maxDenials || deniedTargets.size > quota.maxTargets;
          view = reduceView(view, {
            type: "scope.denied",
            paneId: pane.id,
            nativeId: request.nativeId,
            operation: "edit",
            target: outside.join(", "),
            reason: overQuota
              ? `exceeded the scope-denial quota (${denials} denials / ${deniedTargets.size} targets)`
              : "outside the node's write scope",
            time: now(),
          });
          await port.send(session, {
            kind: "decision",
            sessionId,
            request,
            decision: "deny",
          });
          if (overQuota) {
            // 掐断这次尝试：继续拒绝只会陪它一直试下去。结果在循环外按
            // blocked 收尾，其他节点不受影响（各自是独立的 runSoloAgent）。
            quotaExceeded = true;
            break;
          }
          continue;
        }
        const policyAllows = isFileOperation
          ? options.allowFileApproval === true && !readOnlyScope
          : commandApprovalAllowed(options.approvalOperations, command);
        if (!policyAllows) {
          view = reduceView(view, {
            type: "scope.denied",
            paneId: pane.id,
            nativeId: request.nativeId,
            operation: isFileOperation ? "edit" : "command",
            target: isFileOperation ? text : command ?? text,
            reason: isFileOperation
              ? "file approval is not allowed by this node's policy (allowFileApproval=false or read-only)"
              : "command is not listed in the node's approvalOperations",
            time: now(),
          });
          await port.send(session, {
            kind: "decision",
            sessionId,
            request,
            decision: "deny",
          });
          continue;
        }
        if (options.permissionCapabilityVerified === false) {
          // 没有已验证的许可能力：这条原生请求拿不到用户批准，不要进入
          // 180 秒等待——直接拒绝并以 blocked 收尾，把原因说清楚。
          permissionBlocked =
            options.permissionBlockReason ??
            "permission.native capability is not verified for this config; cannot obtain user approval";
          entries(`无法等待用户批准：${permissionBlocked}`, "result", "host");
          // 窗格只有五档，没有 blocked：用 awaiting_user 表示"等用户决定"；
          // 真实的 blocked 由运行记录（nodeResults）带进快照。
          setStatus("awaiting_user");
          await port.send(session, {
            kind: "decision",
            sessionId,
            request,
            decision: "deny",
          });
          break;
        }
        const pendingItem: SoloPending = { request, text, command };
        pending.push(pendingItem);
        view = reduceView(view, {
          type: "permission.request",
          paneId: pane.id,
          requestRef: request,
          title: text,
          command,
          scope: prepared.workspace,
          time: now(),
        });
        setStatus("awaiting_permission");
        await options.onPending?.([...pending]);
        let decision: "approve" | "deny";
        try {
          decision = await options.decide(pendingItem);
        } catch (error) {
          // 用户在这条许可等待期间按了停止：决定等待被中止信号打断。
          // 这不是成员失败；不再向已结束的会话发送决定，按 stopped 收尾。
          if (options.abort?.aborted) {
            stopped = true;
            const index = pending.indexOf(pendingItem);
            if (index >= 0) pending.splice(index, 1);
            await options.onPending?.([...pending]);
            break;
          }
          throw error;
        }
        let delivery: { state: string; detail?: string };
        try {
          delivery = await port.send(session, {
            kind: "decision",
            sessionId,
            request,
            decision,
          });
        } catch (error) {
          delivery = {
            state: "unknown",
            detail: error instanceof Error ? error.message : String(error),
          };
        }
        // 决定写盘只是"已记录"；还要确认它真的交回了原调用。投递结果
        // unknown/未确认时只登记为"待核实"，不自动重发决定（重复投递可能让
        // 同一个原生调用收到两次决定）。
        if (delivery.state !== "delivered") {
          entries(
            `决定已记录，但未确认交回原调用（待核实）：${delivery.state}${delivery.detail ? `（${delivery.detail}）` : ""}`,
            "result",
            "host",
          );
        }
        // 已决定的不再算待答。
        const index = pending.indexOf(pendingItem);
        if (index >= 0) pending.splice(index, 1);
        await options.onPending?.([...pending]);
        view = reduceView(view, {
          type: "permission.decided",
          paneId: pane.id,
          requestRef: request,
          decision,
          time: now(),
        });
        setStatus("running");
      }
    }
    // 队列关闭前收尾：再读一小段，避免漏掉最后一段正文。
    if (!sendOutcome) {
      const tail = await Promise.race([
        takeNext(),
        new Promise<null>((resolve) => setTimeout(() => resolve(null), 1000)),
      ]);
      if (tail && !tail.done && tail.value.kind === "message.delta") {
        const text = String(tail.value.payload.text ?? "");
        if (text) {
          finalText += text;
          entries(text);
        }
      }
    }
    const collected = await port.collect(session);
    collectedFinal = collected.finalText;
  } finally {
    if (inputEnabled) {
      inputEnabled = false;
      syncInputPane();
      try {
        await options.onView?.(view);
      } catch {
        // 收尾视图写失败不改变运行结果。
      }
    }
    try {
      await port.stop(session);
    } catch {
      // 停止失败不改变结果判定；会话记录保留。
    }
    try {
      await options.onSessionEnd?.(session);
    } catch {
      // 收尾回调失败不改变结果判定。
    }
  }

  // 循环可能从任何一条 break 路径退出；中止标记在这里补一次，确保
  // 无论从哪条路径退出，只要用户按过停止就报 stopped 而不是 completed。
  if (options.abort?.aborted) stopped = true;

  const outcome = sendOutcome ?? (await sending);
  const text = collectedFinal ?? finalText;
  // 用户中止：这不是失败。会话被主动关掉，成员没有出错，所以状态是
  // blocked 并说明原因——界面据此显示"已停止"而不是"失败"。
  // 放在回合失败判定之前：中止时 send 往往也不会正常返回，先判中止才能
  // 给出正确的原因。
  // 越界配额用尽：这次尝试被掐断。与"用户主动停止"分开说，因为下一步不同
  // ——这里是"这个成员在反复试探边界"，该由用户决定停节点还是修订范围。
  if (quotaExceeded) {
    entries(
      `已停止这次尝试：越界请求超出配额（${denials} 次拒绝，${deniedTargets.size} 个不同目标）`,
      "result",
      "host",
    );
    // 窗格只有五档，没有 blocked：用 awaiting_user 表示"等用户决定"。
    // 真实的 blocked 由运行记录（nodeResults）带进快照。
    setStatus("awaiting_user");
    return {
      status: "blocked",
      reason: `exceeded the scope-denial quota (${denials} denials / ${deniedTargets.size} targets); stop the node or revise its scopes`,
      finalText: text,
      entries: view.panes[0]!.entries.length,
      pending,
      denials,
      workspace: prepared.workspace,
      scopeViolations: [],
      fenceEvidence,
      view,
    };
  }
  if (permissionBlocked !== null) {
    return {
      status: "blocked",
      reason: permissionBlocked,
      finalText: text,
      entries: view.panes[0]!.entries.length,
      pending,
      denials,
      workspace: prepared.workspace,
      scopeViolations: [],
      fenceEvidence,
      view,
    };
  }
  if (stopped) {
    entries("已按用户要求停止这次尝试", "result", "host");
    setStatus("done");
    return {
      status: "blocked",
      reason: "stopped by user",
      finalText: text,
      entries: view.panes[0]!.entries.length,
      pending,
      denials,
      workspace: prepared.workspace,
      scopeViolations: [],
      fenceEvidence,
      view,
    };
  }
  if (outcome !== "done") {
    entries(`回合失败：${outcome.error}`, "result", "host");
    setStatus("done");
    return {
      status: "failed",
      reason: `turn failed: ${outcome.error}`,
      finalText: text,
      entries: view.panes[0]!.entries.length,
      pending,
      denials,
      workspace: prepared.workspace,
      scopeViolations: [],
      fenceEvidence,
      view,
    };
  }
  // 事后复核：任何落在节点写范围之外的文件都不算本次尝试的产物。
  const scopes = options.writeScopes ?? ["."];
  // 只读节点的写入发生在一次性副本里，不会组合交付；不按写范围拦截。
  const scopeViolations: string[] = [];
  if (scopes.length > 0) {
    const changes = await previewSoloChanges({
      baseRoot,
      workspace: prepared.workspace,
      userRoot: prepared.workspace,
    });
    for (const item of changes.items) {
      if (!withinScopes(item.relativePath, scopes)) {
        scopeViolations.push(item.relativePath);
      }
    }
  }
  entries("回合结束", "result", "host");
  setStatus("done");
  if (scopeViolations.length > 0) {
    for (const violation of scopeViolations) {
      view = reduceView(view, {
        type: "scope.denied",
        paneId: pane.id,
        nativeId: "scope-check",
        operation: "edit",
        target: violation,
        reason: "written outside the node's scope",
        time: now(),
      });
    }
    return {
      status: "blocked",
      reason: `wrote outside its scope: ${scopeViolations.join(", ")}`,
      finalText: text,
      entries: view.panes[0]!.entries.length,
      pending,
      denials: denials + scopeViolations.length,
      workspace: prepared.workspace,
      scopeViolations,
      fenceEvidence,
      view,
    };
  }
  return {
    status: "completed",
    finalText: text,
    entries: view.panes[0]!.entries.length,
    pending,
    denials,
    workspace: prepared.workspace,
    scopeViolations: [],
    fenceEvidence,
    view,
  };
}

/** 把同屏视图渲染成文本行，供 CLI 输出。 */
export function renderSoloView(
  view: ViewState,
  size = { columns: 100, rows: 30 },
): string[] {
  return renderView(view, size).lines.map((line) => line.replace(/\s+$/, ""));
}

/** 追加一条许可决定；每次 `run decide` 只对应一次请求。 */
export async function appendSoloDecision(
  file: string,
  decision: "approve" | "deny",
): Promise<string> {
  await withDecisionLock(file, async () => {
    const current = await readDecisionFile(file);
    const queue = Array.isArray(current.permitQueue) ? current.permitQueue : [];
    await writeDecisionFile(file, { ...current, permitQueue: [...queue, decision] });
  });
  return file;
}

/**
 * 决定文件里按请求存放的答案。
 *
 * 队列形式（`permitQueue`）只够单成员运行用：它没有"这是给哪条请求的"这个
 * 信息，两个成员同时等许可时，先到的决定会被先醒来的那个成员取走——用户
 * 批准的是乙，甲却拿到了批准。多成员运行必须按请求寻址，所以这里多一层
 * 以 `requestKey` 为键的映射。
 *
 * `answers` 同理：一条澄清的答案不能被另一条请求读走。
 */
interface DecisionFile {
  permitQueue?: Array<"approve" | "deny">;
  permits?: Record<string, "approve" | "deny">;
  answers?: Record<string, string>;
  updatedAt?: string;
}

const readDecisionFile = async (file: string): Promise<DecisionFile> => {
  try {
    return JSON.parse(await readFile(file, "utf8")) as DecisionFile;
  } catch {
    return {};
  }
};

const writeDecisionFile = async (
  file: string,
  next: DecisionFile,
): Promise<void> => {
  await mkdir(path.dirname(file), { recursive: true });
  // 同目录唯一临时文件 + 原子替换：其他进程轮询时不会读到半截 JSON。
  const temp = `${file}.${process.pid}.${Date.now()}.${Math.random().toString(36).slice(2, 8)}.tmp`;
  await writeFile(
    temp,
    `${JSON.stringify({ ...next, updatedAt: new Date().toISOString() }, null, 2)}\n`,
    "utf8",
  );
  await rename(temp, file);
};

/**
 * 决定文件的读-改-写互斥，按文件路径。
 *
 * 没有它，两个成员同时轮询同一个决定文件时会读到同一份内容、各自取走
 * 同一条决定——用户批准了一次，两个成员都被放行。这不是理论问题：多成员
 * 图运行里每个成员都在轮询。
 *
 * 只保证同一进程内串行；跨进程（CLI 写入、服务读取）靠的是"一条决定只被
 * 一个等待者消费"这个文件层面的删除动作，仍可能撞上。真正的跨进程互斥
 * 需要文件锁，等有第二个写者时再说——现在的写者是 CLI，它一次只写一条。
 */
const decisionLocks = new Map<string, Promise<unknown>>();

/**
 * 跨进程文件锁（B5）。
 *
 * 进程内的 `decisionLocks` 只能串行同一进程的读-改-写；两个 CLI 进程同时
 * 决定时仍会各自读到旧文件再各自写回，后写的覆盖先写的。这里用同目录
 * `<file>.lock` 的独占创建（`wx`）做互斥，拿到锁才进 body，结束删除。
 * 锁文件超过 30 秒视为崩溃残留并清理；等待超过 10 秒如实报错。
 */
const withCrossProcessLock = async <T>(
  file: string,
  body: () => Promise<T>,
): Promise<T> => {
  await mkdir(path.dirname(file), { recursive: true });
  const lock = `${file}.lock`;
  const startedAt = Date.now();
  let handle: Awaited<ReturnType<typeof open>> | null = null;
  while (handle === null) {
    try {
      handle = await open(lock, "wx");
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      if (code !== "EEXIST") throw error;
      try {
        const info = await stat(lock);
        if (Date.now() - info.mtimeMs > 30_000) {
          await rm(lock, { force: true });
          continue;
        }
      } catch {
        // 锁刚被释放：立刻重试。
        continue;
      }
      if (Date.now() - startedAt > 10_000) {
        throw new Error(`timed out waiting for decision lock ${lock}`);
      }
      await new Promise((resolve) => setTimeout(resolve, 10 + Math.floor(Math.random() * 20)));
    }
  }
  try {
    return await body();
  } finally {
    try {
      await handle.close();
    } catch {
      // ignore
    }
    await rm(lock, { force: true }).catch(() => undefined);
  }
};

const withDecisionLock = async <T>(
  file: string,
  body: () => Promise<T>,
): Promise<T> => {
  const previous = decisionLocks.get(file) ?? Promise.resolve();
  // 排队：前一个做完（成功或失败）再做下一个。进程内排队后仍要拿跨进程
  // 文件锁，保证另一个进程的读-改-写不会与本进程交错。
  const next = previous
    .catch(() => undefined)
    .then(() => withCrossProcessLock(file, body));
  decisionLocks.set(file, next.catch(() => undefined));
  try {
    return await next;
  } finally {
    // 队列空了就清掉，避免按运行数累积。
    if (decisionLocks.get(file) === next) decisionLocks.delete(file);
  }
};

/**
 * 记录一条按请求寻址的许可决定。
 *
 * 与 `appendSoloDecision` 的区别：那条决定认的是"下一次请求"，这条认的是
 * "这一条请求"。同一条请求重复决定时后者覆盖前者——用户改主意应当生效，
 * 而队列形式会让两个答案都留在队里。
 */
export async function recordSoloPermit(
  file: string,
  key: string,
  decision: "approve" | "deny",
): Promise<string> {
  await withDecisionLock(file, async () => {
    const current = await readDecisionFile(file);
    await writeDecisionFile(file, {
      ...current,
      permits: { ...(current.permits ?? {}), [key]: decision },
    });
  });
  return file;
}

/** 记录一条按请求寻址的澄清答案。 */
export async function recordSoloAnswer(
  file: string,
  key: string,
  text: string,
): Promise<string> {
  await withDecisionLock(file, async () => {
    const current = await readDecisionFile(file);
    await writeDecisionFile(file, {
      ...current,
      answers: { ...(current.answers ?? {}), [key]: text },
    });
  });
  return file;
}

/**
 * 取走某条请求的答案（许可或澄清），取走后从文件里删除。
 *
 * 删除是"消费"：同一条请求只会被执行一次，答案留在文件里会让重启后的
 * 同一个请求被自动放行。
 *
 * **按键路径只消费这条请求自己的答案**，不回退到遗留的无键队列
 * （`permitQueue`）：队列里的决定没有"给谁"的信息，在有键路径上回退会让
 * 一条旧队列决定被随便哪条请求取走，掩盖"这条请求的决定根本没写进来"
 * （真实 OpenCode 单节点运行就是服务写 `permits[key]`、运行只读队列而超时）。
 * 遗留队列只由不带键的旧调用方式（`waitForSoloDecision(file, timeout)`）消费。
 */
export async function takeSoloDecision(
  file: string,
  key: string,
): Promise<"approve" | "deny" | string | undefined> {
  // 整个读-改-写都在锁内：两个成员同时轮询时，若各自读到同一份内容再各自
  // 删除，同一条决定会被发放两次——用户批准了一次，两个成员都放行。
  return withDecisionLock(file, async () => {
    const current = await readDecisionFile(file);
    const permit = current.permits?.[key];
    if (permit !== undefined) {
      const permits = { ...current.permits };
      delete permits[key];
      await writeDecisionFile(file, { ...current, permits });
      return permit;
    }
    const answer = current.answers?.[key];
    if (answer !== undefined) {
      const answers = { ...current.answers };
      delete answers[key];
      await writeDecisionFile(file, { ...current, answers });
      return answer;
    }
    return undefined;
  });
}

/**
 * 消费一条遗留的无键队列决定（`run decide <runId> approve` 的旧写法）。
 *
 * 读-改-写在锁内串行：一条队列决定只能被一个等待者拿走，两个成员同时
 * 轮询不会都被放行。
 */
export async function takeQueuedDecision(
  file: string,
): Promise<"approve" | "deny" | undefined> {
  return withDecisionLock(file, async () => {
    const current = await readDecisionFile(file);
    const queue = Array.isArray(current.permitQueue) ? [...current.permitQueue] : [];
    const decision = queue.shift();
    if (decision === "approve" || decision === "deny") {
      await writeDecisionFile(file, { ...current, permitQueue: queue });
      return decision;
    }
    return undefined;
  });
}

/**
 * 等某一条请求的答案。
 *
 * - 给出 `key`：只认这条请求自己的 `permits[key]` / `answers[key]`，按键消费、
 *   取走后删除；**不读遗留队列**。
 * - `key` 为空：旧调用方式（T14 直接调用、无请求引用的 `run decide`）走队列。
 */
export async function waitForSoloDecision(
  file: string,
  timeoutMs: number,
  key?: string,
  signal?: AbortSignal,
): Promise<"approve" | "deny"> {
  const deadline = Date.now() + timeoutMs;
  const aborted = (): boolean => signal?.aborted === true;
  const abortError = (): Error => {
    const error = new Error("permission decision aborted");
    error.name = "AbortError";
    return error;
  };
  while (Date.now() < deadline) {
    if (aborted()) throw abortError();
    if (key !== undefined) {
      const value = await takeSoloDecision(file, key);
      if (value === "approve" || value === "deny") return value;
    } else {
      const decision = await takeQueuedDecision(file);
      if (decision !== undefined) return decision;
    }
    // 轮询间隔也能被中止唤醒：停止按钮不能等满 180 秒的许可等待。
    await new Promise<void>((resolve) => {
      if (aborted()) {
        resolve();
        return;
      }
      const timer = setTimeout(() => {
        signal?.removeEventListener("abort", onAbort);
        resolve();
      }, 200);
      const onAbort = (): void => {
        clearTimeout(timer);
        resolve();
      };
      signal?.addEventListener("abort", onAbort, { once: true });
    });
  }
  if (aborted()) throw abortError();
  throw new Error("permission decision timed out");
}

/**
 * 把视图快照写入运行目录，供 `run watch` 重开。
 *
 * 走串行原子发布器（B4）：同一文件的多帧不会并发乱写，也不会出现旧帧
 * 覆盖终态；写入失败保留上一份好视图。
 */
export async function saveSoloView(runRoot: string, view: ViewState): Promise<void> {
  await viewWriterFor(path.join(runRoot, "view.json")).publish(view);
}

/** 等某个运行目录的视图写队列排空（测试/收尾用）。 */
export async function drainSoloView(runRoot: string): Promise<void> {
  await viewWriterFor(path.join(runRoot, "view.json")).drain();
}
