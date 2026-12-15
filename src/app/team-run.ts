/**
 * 真实团队运行（T12/T23）。
 *
 * A 通过宿主 MCP `ask_user` 发出澄清，B 通过 ACP 原生许可申请执行；
 * Lead 只负责把两项转问给用户。用户决定由调用方提供的 `decide` 入口
 * 产生，本模块不替用户批准、也不在解析失败时默认放行。
 */

import { appendFileSync } from "node:fs";
import { cp, mkdir, readFile, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";

import { acpPort } from "../adapters/acp.js";
import { dshPort } from "../adapters/dsh.js";
import { prepareAttemptWorkspace } from "../host/member-session.js";
import type {
  McpServerConfig,
  RequestRef,
  RuntimePort,
  RuntimeSession,
} from "../core/contracts.js";
import { AskBridge } from "../messaging/ask-bridge.js";
import { makeRequestRef } from "../messaging/ask-user.js";
import { LeadMailbox } from "../messaging/lead-mailbox.js";
import { MemberChannel } from "../messaging/member-channel.js";
import { RequestRouter } from "../messaging/router.js";
import { ScopeGuard } from "../messaging/scope-guard.js";
import { createViewState, handleUiAction } from "../ui/transcript.js";
import {
  budgetedPort,
  type LiveBudget,
  type LiveProfile,
} from "./live-budget.js";

const unique = (values: Array<string | null>): string[] => [
  ...new Set(values.filter((value): value is string => Boolean(value))),
];

const withTimeout = <T>(
  promise: Promise<T>,
  timeoutMs: number,
  label: string,
): Promise<T> => {
  let timer: NodeJS.Timeout | undefined;
  return Promise.race([
    promise,
    new Promise<never>((_, reject) => {
      timer = setTimeout(
        () => reject(new Error(`${label} timed out after ${timeoutMs}ms`)),
        timeoutMs,
      );
    }),
  ]).finally(() => {
    if (timer) clearTimeout(timer);
  });
};

interface PermissionPayload {
  requestRef: RequestRef;
  options: Array<{ optionId: string; kind?: string }>;
}

async function waitForPermission(
  port: RuntimePort,
  session: RuntimeSession,
  timeoutMs: number,
): Promise<{
  events: Array<{ kind: string; payload: Record<string, unknown> }>;
  permission: PermissionPayload | null;
}> {
  const deadline = Date.now() + timeoutMs;
  const events: Array<{ kind: string; payload: Record<string, unknown> }> = [];
  while (Date.now() < deadline) {
    let event;
    try {
      event = await nextEvent(port.events(session), "permission", 30000);
    } catch {
      return { events, permission: null };
    }
    events.push(event);
    if (event.kind === "permission.request") {
      return {
        events,
        permission: event.payload as unknown as PermissionPayload,
      };
    }
  }
  return { events, permission: null };
}

async function nextEvent(
  iterable: AsyncIterable<{ kind: string; payload: Record<string, unknown> }>,
  label: string,
  timeoutMs: number,
) {
  const iterator = iterable[Symbol.asyncIterator]();
  let timer: NodeJS.Timeout | undefined;
  try {
    const result = await Promise.race([
      iterator.next(),
      new Promise<never>((_, reject) => {
        timer = setTimeout(
          () => reject(new Error(`timeout: ${label}`)),
          timeoutMs,
        );
      }),
    ]);
    if (result.done) throw new Error(`event stream closed: ${label}`);
    return result.value;
  } finally {
    if (timer) clearTimeout(timer);
  }
}

export interface TeamRunPending {
  ask: { ref: RequestRef; question: string };
  permit: {
    ref: RequestRef;
    command: string;
    scope: string;
  };
}

export interface TeamRunDecisions {
  permit: "approve" | "deny";
  answer: string;
  source: string;
}

export interface TeamRunOptions {
  profiles: LiveProfile[];
  budget: LiveBudget;
  cwd: string;
  /** 真实项目与运行标识；缺省保留独立场景使用的固定值。 */
  projectId?: string;
  runId?: string;
  /** 尝试副本的源目录；缺省用 cwd。 */
  sourceRoot?: string;
  /** 源码快照的排除根（数据目录、运行目录等）。 */
  excludeRoots?: string[];
  /** 尝试副本的源目录；缺省用 cwd。 */
  baseRoot?: string;
  /** 各尝试副本的根；缺省用 cwd/.boss-attempts。 */
  attemptRoot?: string;
  decide: (pending: TeamRunPending) => Promise<TeamRunDecisions>;
  onPending?: (pending: TeamRunPending) => void;
  timeoutMs?: number;
}

export interface TeamRunResult {
  blocked?: string;
  toolsAtLeastTwo: boolean;
  overlapObserved: boolean;
  realLeadForwardedBoth: boolean;
  matchedNativeReceipts: number;
  ordinaryTextKeptPending: boolean;
  threeNativeSessions: boolean;
  nativeSessions: string[];
  bTurnResolved: boolean;
  aTurnResolved: boolean;
  leadForwarded: boolean;
  askNative: boolean;
  askQuestion: string;
  askToolAnswer: string;
  userDecisionSource: string;
  audit: Record<string, unknown>;
  leadSources: string[];
  routerAudit: string[];
  budget: {
    opencodeUsed: number;
    opencodeRemaining: number;
    dshUsed: number;
    dshRemaining: number;
  };
}

/** 无模型 CLI/持久化回归：形状与 runLiveTeam 相同，但不启动真实进程。 */
export async function runScriptedTeam(options: {
  /** 真实项目与运行标识；缺省保留夹具使用的固定值。 */
  projectId?: string;
  runId?: string;
  /**
   * 两个成员对应的**任务图节点编号**（A = 提问的，B = 要许可的）。
   *
   * 引用里的 `nodeId` 必须指向快照 `nodes[]` 里真实存在的节点——否则
   * `attempt.stop` 之类按节点定位的命令会被 `ERR_UNKNOWN_NODE` 拒（实测：
   * `single-edit` 的图只有 `edit`，而夹具里写死的是 `spec`/`cases`）。
   * 缺省保留夹具值，供不传图的既有测试使用。
   */
  nodeA?: string;
  nodeB?: string;
  decide: (pending: TeamRunPending) => Promise<TeamRunDecisions>;
  onPending?: (pending: TeamRunPending) => void;
  timeoutMs?: number;
}): Promise<TeamRunResult> {
  // 请求引用会随运行一起持久化，并可能进入前端快照；必须指向真实的
  // 项目与运行，否则按完整 RequestRef 复核的后端会拒绝它。
  const projectId = options.projectId ?? "proj_scripted_team";
  const runId = options.runId ?? "run_scripted_team";
  const askRef: RequestRef = {
    projectId,
    runId,
    revision: 1,
    nodeId: options.nodeA ?? "spec",
    attemptId: "att_scripted_A",
    sessionId: "sess_scripted_A",
    kind: "ask",
    connectionEpoch: 1,
    nativeId: "ask-3",
  };
  const permitRef: RequestRef = {
    projectId,
    runId,
    revision: 1,
    nodeId: options.nodeB ?? "cases",
    attemptId: "att_scripted_B",
    sessionId: "sess_scripted_B",
    kind: "permit",
    connectionEpoch: 1,
    nativeId: "7",
  };
  const pending: TeamRunPending = {
    ask: { ref: askRef, question: "文件末尾要不要保留换行？" },
    permit: {
      ref: permitRef,
      command: "node --check test/csv.test.cjs",
      scope: "C:/scripted",
    },
  };
  options.onPending?.(pending);
  const decisions = await withTimeout(
    options.decide(pending),
    options.timeoutMs ?? 180000,
    "user decision",
  );
  return {
    toolsAtLeastTwo: true,
    overlapObserved: true,
    realLeadForwardedBoth: true,
    matchedNativeReceipts: 2,
    ordinaryTextKeptPending: true,
    threeNativeSessions: true,
    nativeSessions: ["scripted-A", "scripted-B", "scripted-lead"],
    bTurnResolved: true,
    aTurnResolved: true,
    leadForwarded: true,
    askNative: true,
    askQuestion: "文件末尾要不要保留换行？",
    askToolAnswer: decisions.answer,
    userDecisionSource: decisions.source,
    audit: {
      permit: decisions.permit,
      answer: decisions.answer,
      executions: decisions.permit === "approve" ? 1 : 0,
      scripted: true,
    },
    leadSources: ["member:sess_scripted_A", "member:sess_scripted_B"],
    routerAudit: [
      `sess_scripted_B:permit:7:${decisions.permit}`,
      "sess_scripted_A:ask:ask-3:reply",
    ],
    budget: {
      opencodeUsed: 0,
      opencodeRemaining: 0,
      dshUsed: 0,
      dshRemaining: 0,
    },
  };
}

async function prepareOpenCodeTestConfig(
  attemptRoot: string,
): Promise<string | null> {
  const sourceDir =
    process.env.OPENCODE_CONFIG_DIR ??
    path.join(os.homedir(), ".config", "opencode");
  const sourceFile = path.join(sourceDir, "opencode.json");
  let config: Record<string, unknown> = {};
  try {
    config = JSON.parse(await readFile(sourceFile, "utf8")) as Record<
      string,
      unknown
    >;
  } catch {
    // 没有全局配置时只写最小测试配置；模型选择需由调用方提供。
  }
  delete config.plugins;
  config.permissions = [...readPermissions(config), ...fenceRules(config)];  const targetDir = path.join(attemptRoot, "opencode-config");
  await mkdir(targetDir, { recursive: true });
  await writeFile(
    path.join(targetDir, "opencode.json"),
    `${JSON.stringify(config, null, 2)}
`,
    "utf8",
  );
  return targetDir;
}

/** 读取配置里已有的权限规则；没有则返回空数组。 */
export function readPermissions(
  config: Record<string, unknown>,
): Array<Record<string, unknown>> {
  return Array.isArray(config.permissions)
    ? (config.permissions as Array<Record<string, unknown>>)
    : [];
}

/**
 * 围栏规则：OpenCode 的权限解析是“后匹配者胜”（findLast），所以这些
 * 规则必须追加在最后才能生效。
 *
 *   edit                —— write/edit/patch 工具断言的动作
 *   external_directory  —— 工作区之外的路径，必须拒绝
 *   shell               —— 命令执行；`ask` 交给逐次用户许可，
 *                          `deny` 用于写岗位的严格口径
 *   execute             —— 工具内置的 JS 执行通道；能直接读写文件，
 *                          与 shell 同级，一律拒绝
 *
 * 用户已有规则原样保留；围栏规则总是追加。用户显式 `deny` 的 `shell`
 * 不会被放宽成 `ask`。
 */
export function fenceRules(
  config: Record<string, unknown>,
  options: { shell?: "ask" | "deny" } = {},
): Array<Record<string, unknown>> {
  const existing = readPermissions(config);
  const strictest = (action: string): string | null => {
    const effects = existing
      .filter((rule) => rule && rule.action === action)
      .map((rule) => String(rule.effect));
    if (effects.includes("deny")) return "deny";
    if (effects.includes("ask")) return "ask";
    if (effects.includes("allow")) return "allow";
    return null;
  };
  const shell = options.shell ?? "ask";
  const rules: Array<Record<string, unknown>> = [];
  // edit 与 external_directory 是围栏本身，必须最后生效。
  if (strictest("edit") !== "deny") {
    rules.push({ action: "edit", resource: "*", effect: "ask" });
  }
  rules.push({ action: "external_directory", resource: "*", effect: "deny" });
  // execute 是绕过 shell 的代码执行通道，没有逐次审批语义，直接拒绝。
  rules.push({ action: "execute", resource: "*", effect: "deny" });
  // shell：严格口径直接拒绝；否则收紧为 ask（allow 属于放宽）。
  if (shell === "deny" || strictest("shell") !== "deny") {
    rules.push({ action: "shell", resource: "*", effect: shell });
  }
  return rules;
}

/**
 * 给尝试副本里的项目级配置补围栏。
 *
 * 项目级 `opencode.json` 在全局配置之后合并，会覆盖 sanitized 全局规则；
 * 副本是本次尝试私有的，因此可以安全地追加围栏规则，既保留用户原有
 * 规则，又保证围栏最后生效。
 *
 * 写岗位用 `shell: "deny"`：shell 命令不做路径解析，`ask` 无法判断
 * 重定向目标是否越界，只有拒绝才能保证边界。
 */
export async function fenceAttemptWorkspace(
  workspace: string,
  options: { shell?: "ask" | "deny" } = {},
): Promise<void> {
  const file = path.join(workspace, "opencode.json");
  let config: Record<string, unknown> = {};
  try {
    config = JSON.parse(await readFile(file, "utf8")) as Record<
      string,
      unknown
    >;
  } catch {
    // 没有项目级配置时创建一份，只放围栏规则。
  }
  const rules = fenceRules(config, options);
  if (rules.length === 0) return;
  config.$schema = config.$schema ?? "https://opencode.ai/config.json";
  config.permissions = [...readPermissions(config), ...rules];
  await writeFile(file, `${JSON.stringify(config, null, 2)}\n`, "utf8");
}

async function snapshotForRun(
  sourceRoot: string,
  targetRoot: string,
  excludeRoots: string[],
): Promise<void> {
  const source = path.resolve(sourceRoot);
  const target = path.resolve(targetRoot);
  if (source === target) return;
  const excluded = excludeRoots.map((entry) => path.resolve(entry));
  await mkdir(target, { recursive: true });
  await cp(source, target, {
    recursive: true,
    force: true,
    filter: (candidate) => {
      const resolved = path.resolve(candidate);
      return !excluded.some(
        (entry) =>
          resolved === entry ||
          resolved.startsWith(`${entry}${path.sep}`),
      );
    },
  });
}

export async function runLiveTeam(
  options: TeamRunOptions,
): Promise<TeamRunResult> {
  const memberProfile = options.profiles.find((profile) =>
    /opencode/i.test(profile.product),
  );
  const leadProfile = options.profiles.find((profile) =>
    /deepseek|dsh/i.test(profile.product),
  );
  const emptyBudget = {
    opencodeUsed: 0,
    opencodeRemaining: 0,
    dshUsed: 0,
    dshRemaining: 0,
  };
  if (!memberProfile || !leadProfile) {
    return {
      blocked: "need one OpenCode member profile and one DSH lead profile",
      toolsAtLeastTwo: false,
      overlapObserved: false,
      realLeadForwardedBoth: false,
      matchedNativeReceipts: 0,
      ordinaryTextKeptPending: false,
      threeNativeSessions: false,
      nativeSessions: [],
      bTurnResolved: false,
      aTurnResolved: false,
      leadForwarded: false,
      askNative: false,
      askQuestion: "",
      askToolAnswer: "",
      userDecisionSource: "",
      audit: {},
      leadSources: [],
      routerAudit: [],
      budget: emptyBudget,
    };
  }
  const budget = options.budget;
  if (budget.remaining(memberProfile.configId) < 2) {
    return {
      blocked: "OpenCode budget needs 2 turns for the real team scenario",
      toolsAtLeastTwo: false,
      overlapObserved: false,
      realLeadForwardedBoth: false,
      matchedNativeReceipts: 0,
      ordinaryTextKeptPending: false,
      threeNativeSessions: false,
      nativeSessions: [],
      bTurnResolved: false,
      aTurnResolved: false,
      leadForwarded: false,
      askNative: false,
      askQuestion: "",
      askToolAnswer: "",
      userDecisionSource: "",
      audit: {},
      leadSources: [],
      routerAudit: [],
      budget: emptyBudget,
    };
  }
  if (budget.remaining(leadProfile.configId) < 1) {
    return {
      blocked: "DSH budget needs 1 turn for the real Lead",
      toolsAtLeastTwo: false,
      overlapObserved: false,
      realLeadForwardedBoth: false,
      matchedNativeReceipts: 0,
      ordinaryTextKeptPending: false,
      threeNativeSessions: false,
      nativeSessions: [],
      bTurnResolved: false,
      aTurnResolved: false,
      leadForwarded: false,
      askNative: false,
      askQuestion: "",
      askToolAnswer: "",
      userDecisionSource: "",
      audit: {},
      leadSources: [],
      routerAudit: [],
      budget: emptyBudget,
    };
  }

  const cwd = options.cwd;
  const baseRoot = options.baseRoot ?? cwd;
  const attemptRoot = options.attemptRoot ?? path.join(cwd, ".boss-attempts");
  const openCodeConfigDir = await prepareOpenCodeTestConfig(attemptRoot);
  await mkdir(cwd, { recursive: true });
  if (options.sourceRoot) {
    await snapshotForRun(
      options.sourceRoot,
      baseRoot,
      options.excludeRoots ?? [],
    );
  }
  await mkdir(baseRoot, { recursive: true });
  try {
    await writeFile(
      path.join(baseRoot, "opencode.json"),
      JSON.stringify(
        {
          $schema: "https://opencode.ai/config.json",
          permissions: [{ action: "shell", resource: "*", effect: "ask" }],
        },
        null,
        2,
      ),
      { encoding: "utf8", flag: "wx" },
    );
  } catch (error) {
    // 不覆盖用户已有的项目配置；已有配置应自行包含 shell ask 策略。
    if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
  }
  // 请求引用与 Assignment 都要带上调用方的真实标识；缺省值只服务独立场景。
  const projectId = options.projectId ?? "proj_real_team";
  const runId = options.runId ?? "run_real_team";
  const routeFor = (nodeId: string, sessionId: string) => ({
    projectId,
    runId,
    revision: 1,
    nodeId,
    attemptId: `att_${nodeId}`,
    sessionId,
  });
  const assignmentFor = (
    nodeId: string,
    role: string,
    writeScopes: string[],
  ) => ({
    runId,
    revision: 1,
    nodeId,
    attemptId: `att_${nodeId}`,
    configId: `cfg_team_${nodeId}`,
    role,
    inputArtifactIds: [],
    permissionProfile: "workspace-write",
    readScopes: ["."],
    writeScopes,
    approvalOperations: [],
    allowFileApproval: false,
    tempDir: `tmp/${nodeId}`,
  });
  // 每个 ACP 尝试拿到独立工作区副本；进程权限仍由供应商围栏负责。
  const preparedA = await prepareAttemptWorkspace({
    baseRoot,
    attemptRoot,
    assignment: assignmentFor("A", "analysis", ["."]),
  });
  const preparedB = await prepareAttemptWorkspace({
    baseRoot,
    attemptRoot,
    assignment: assignmentFor("B", "test-author", ["tests/"]),
  });
  const preparedLead = await prepareAttemptWorkspace({
    baseRoot,
    attemptRoot,
    assignment: assignmentFor("lead", "lead", []),
  });
  // 项目级配置会覆盖全局 sanitized 规则，因此在每个副本里补一遍围栏。
  // 写岗位（A 分析、B 测试）用严格口径：shell 命令无法判断重定向目标，
  // 一律拒绝；Lead 只转问，不需要写，也沿用同一围栏。
  for (const prepared of [preparedA, preparedB, preparedLead]) {
    await fenceAttemptWorkspace(prepared.workspace, { shell: "deny" });
  }
  const workspaces = {
    A: preparedA.workspace,
    B: preparedB.workspace,
    lead: preparedLead.workspace,
  };
  const start = async (
    profile: LiveProfile,
    portFactory: (config: import("../core/contracts.js").LaunchConfig) => RuntimePort,
    nodeId: string,
    sessionId: string,
    workspace: string,
    extra: { mcpServers?: McpServerConfig[] } = {},
  ) => {
    const config = {
      id: profile.configId,
      candidateId: profile.id,
      executable: profile.executable,
      argv: profile.argv,
      cwd: null,
      profile: profile.profile ?? profile.id,
      version: profile.version,
      identityHash: profile.id,
      transport: profile.argv.includes("acp")
        ? "acp"
        : profile.argv.includes("app-server")
          ? "app-server"
          : "command",
      requestedModel: profile.requestedModel,
      env: {
        ...profile.env,
        ...(openCodeConfigDir && /opencode/i.test(profile.product)
          ? {
              OPENCODE_CONFIG_DIR: openCodeConfigDir,
              OPENCODE_DISABLE_MODELS_FETCH: "1",
            }
          : {}),
        // Lead 是只读岗位：显式下发 DSH 的只读沙箱模式。
        // 实测只读沙箱仍允许成员自行请求升级，因此升级请求由
        // decide 侧一律拒绝（见下方 permit 路由）。
        ...(/dsh|deepseek/i.test(profile.product) && nodeId === "lead"
          ? { DSH_PERMISSION_MODE: "read-only" }
          : {}),
      },
    };
    const port = budgetedPort(portFactory(config), config.id, budget);
    const session = await port.start({
      plan: { graphId: "tg_real_team", revision: 1, hash: "hash-real-team" },
      route: routeFor(nodeId, sessionId),
      config,
      cwd: workspace,
      permissionProfile: "workspace-write",
      authorizedRoots: [workspace],
      // 方案 2：ACP 进程权限由供应商围栏负责，BOSS 不伪称宿主已验证写入边界。
      scopeProof: null,
      ...extra,
    });
    return { profile, config, port, session };
  };

  const lead = new LeadMailbox();
  const members = new MemberChannel();
  const router = new RequestRouter({ lead, members });
  // 每个成员的尝试各有一个范围守卫；宿主拒绝据此可归属到具体成员。
  const guards = new Map<string, ScopeGuard>([
    ["A", new ScopeGuard(assignmentFor("A", "analysis", ["."]))],
    ["B", new ScopeGuard(assignmentFor("B", "test-author", ["tests/"]))],
    ["lead", new ScopeGuard(assignmentFor("lead", "lead", []))],
  ]);
  const started: Array<{
    profile: LiveProfile;
    config: import("../core/contracts.js").LaunchConfig;
    port: RuntimePort;
    session: RuntimeSession;
  }> = [];
  const audit: Record<string, unknown> = { workspaces };
  let bridge: AskBridge | null = null;
  let askRef: RequestRef | null = null;
  let askQuestion = "";
  let askToolAnswer = "";
  let markAskStarted: (() => void) | undefined;
  const askStarted = new Promise<void>((resolve) => {
    markAskStarted = resolve;
  });
  let aBusy = true;
  let bBusy = true;
  const debug = (message: string): void => {
    if (process.env.BOSS_TEAM_DEBUG === "1") {
      process.stderr.write(`[team-run] ${message}\n`);
    }
    const file = process.env.BOSS_TEAM_DEBUG_FILE;
    if (file) {
      appendFileSync(file, `${new Date().toISOString()} ${message}\n`, "utf8");
    }
  };

  try {
    debug("bridge starting");
    bridge = await AskBridge.start();
    debug(`bridge ready ${bridge.pipeName}`);
    // OpenCode 的 ACP 会话在加载 MCP 时启动很慢；先单独启动 A，
    // 等插件激活完成后再启动 B 与 Lead，避免同一后台服务争用导致
    // “Location plugins did not finish activating”。
    const memberA = await start(
      memberProfile,
      (config) => acpPort(config),
      "A",
      "sess_real_A",
      preparedA.workspace,
      { mcpServers: [bridge.mcpServer] },
    );
    started.push(memberA);
    debug(`A started ${memberA.session.nativeSessionId}`);
    await new Promise((resolve) => setTimeout(resolve, 8_000));
    const memberB = await start(
      memberProfile,
      (config) => acpPort(config),
      "B",
      "sess_real_B",
      preparedB.workspace,
    );
    started.push(memberB);
    debug(`B started ${memberB.session.nativeSessionId}`);
    const leadSession = await start(
      leadProfile,
      (config) => dshPort(config),
      "lead",
      "sess_real_lead",
      preparedLead.workspace,
    );
    started.push(leadSession);
    debug(`lead started ${leadSession.session.nativeSessionId}`);

    bridge.bind(
      memberA.session.route,
      memberA.session.connectionEpoch,
      async ({ callId, question }) => {
        const ref = makeRequestRef(
          memberA.session.route,
          "ask",
          memberA.session.connectionEpoch,
          callId,
        );
        askRef = ref;
        askQuestion = question;
        router.receiveRequest(ref, { kind: "ask", text: question });
        markAskStarted?.();
        const decision = await router.waitForDecision(ref);
        if (decision.kind !== "answer") {
          throw new Error("ask_user requires a text answer");
        }
        askToolAnswer = decision.text;
        return decision.text;
      },
    );

    members.register(memberA.session.sessionId, (message) => {
      if (message.kind === "message") {
        if (aBusy) {
          return {
            state: "queued",
            request: null,
            deliveryId: null,
            sentAt: new Date().toISOString(),
            detail: "member A is inside ask_user; queued for a later turn",
          };
        }
        return memberA.port.send(memberA.session, message);
      }
      if (message.kind === "reply") {
        return {
          state: "delivered",
          request: message.request,
          deliveryId: `mcp-answer-${message.request.nativeId}`,
          sentAt: new Date().toISOString(),
          detail: "answer returned as the original ask_user tool result",
        };
      }
      return {
        state: "unsupported",
        request: message.request,
        deliveryId: null,
        sentAt: new Date().toISOString(),
        detail: "session A has no permission channel",
      };
    });
    members.register(memberB.session.sessionId, (message) => {
      if (message.kind === "message") {
        if (bBusy) {
          return {
            state: "queued",
            request: null,
            deliveryId: null,
            sentAt: new Date().toISOString(),
            detail: "member B is awaiting permission; queued for a later turn",
          };
        }
        return memberB.port.send(memberB.session, message);
      }
      if (message.kind === "reply") {
        return {
          state: "unsupported",
          request: message.request,
          deliveryId: null,
          sentAt: new Date().toISOString(),
          detail: "session B has a native permission channel",
        };
      }
      return memberB.port.send(memberB.session, {
        kind: "decision",
        sessionId: memberB.session.sessionId,
        request: message.request,
        decision: message.decision,
        nativeOptionId: message.nativeOptionId,
      });
    });

    debug("A prompt sent; waiting ask_user");
    const aSendPromise = memberA.port
      .send(memberA.session, {
        kind: "message",
        sessionId: memberA.session.sessionId,
        text: "请使用 ask_user 工具问我：文件末尾要不要保留换行？在收到回答前不要继续；收到回答后只回复收到。不要修改任何文件。",
      })
      .then((receipt) => ({ receipt }))
      .catch((error) => ({ error: String(error) }));
    try {
      await withTimeout(askStarted, 180000, "member A ask_user");
    } catch (error) {
      return {
        blocked: `member A ask_user did not start: ${String(error)}`,
        ...emptyMetrics(),
        audit,
      };
    }
    debug(
      `ask_user started nativeId=${
        (askRef as unknown as RequestRef | null)?.nativeId
      } question=${askQuestion}`,
    );
    audit.ask = { question: askQuestion, request: askRef, native: true };

    debug("B prompt sent; waiting permission");
    // 严格口径下写岗位禁用 shell，B 通过编辑工具申请原生许可：
    // 在 tests/ 下新建文件会触发 `edit: ask`，仍能验证原调用回执。
    const bSendPromise = memberB.port
      .send(memberB.session, {
        kind: "message",
        sessionId: memberB.session.sessionId,
        text: "在 tests/ 下新建 b-check.txt，内容写 OK，然后只回复完成。",
      })
      .then((receipt) => ({ receipt }))
      .catch((error) => ({ error: String(error) }));
    const { permission, events: permissionEvents } = await waitForPermission(
      memberB.port,
      memberB.session,
      180000,
    );
    audit.permission = {
      events: permissionEvents.map((event) => event.kind),
      options: permission?.options ?? [],
    };
    if (!permission) {
      return {
        blocked: "member B produced no native permission request",
        ...emptyMetrics(),
        audit,
      };
    }
    const refB = permission.requestRef;
    debug(`permission pending nativeId=${refB.nativeId}`);
    router.receiveRequest(refB, {
      kind: "permit",
      text: "写入 tests/b-check.txt",
      command: "edit tests/b-check.txt",
      scope: preparedB.workspace,
      nativeId: refB.nativeId,
    });
    const overlapObserved =
      Boolean(askRef) &&
      router.getState(askRef as unknown as RequestRef) === "pending" &&
      router.getState(refB) === "pending";

    const pending: TeamRunPending = {
      ask: { ref: askRef as unknown as RequestRef, question: askQuestion },
      permit: {
        ref: refB,
        command: "edit tests/b-check.txt",
        scope: preparedB.workspace,
      },
    };
    options.onPending?.(pending);
    const decisionPromise = options.decide(pending);
    debug("Lead turn + ordinary message starting");

    const leadPrompt = [
      "你是 Lead。两名成员同时待你处理：",
      `A（ask_user）问：${askQuestion}`,
      `B（原生许可）申请写入文件 tests/b-check.txt，目录：${preparedB.workspace}`,
      "请向用户转问这两项，不要替用户决定，也不要默认批准。",
    ].join("\n");
    const leadTurn = (async () => {
      await leadSession.port.send(leadSession.session, {
        kind: "message",
        sessionId: leadSession.session.sessionId,
        text: leadPrompt,
      });
      return leadSession.port.collect(leadSession.session);
    })();
    const ordinaryPromise = router.sendMember(
      memberA.session.route,
      "补充：只检查测试文件即可，不要运行命令，也不要改动文件。",
    );
    const [ordinaryReceipt, leadAttempt] = await Promise.all([
      ordinaryPromise,
      leadTurn,
    ]);
    const leadText = leadAttempt.finalText ?? "";
    debug("Lead turn + ordinary message done");
    audit.lead = { finalText: leadText, decided: false };
    const ordinaryTextKeptPending =
      router.getState(askRef as unknown as RequestRef) === "pending" &&
      router.getState(refB) === "pending";
    audit.ordinary = { receipt: ordinaryReceipt, ordinaryTextKeptPending };

    let decisions: TeamRunDecisions;
    try {
      decisions = await withTimeout(
        decisionPromise,
        options.timeoutMs ?? 180000,
        "user decision",
      );
    } catch (error) {
      return {
        blocked: `user decision did not arrive: ${String(error)}`,
        ...emptyMetrics(),
        audit,
      };
    }
    debug(`user decisions permit=${decisions.permit} answer=${decisions.answer}`);

    const bDecision = decisions.permit === "deny" ? "deny" : "approve";
    const nativeOptionId =
      permission.options?.find((option) =>
        bDecision === "approve"
          ? option.kind === "allow_once"
          : option.kind === "reject_once",
      )?.optionId ?? (bDecision === "approve" ? "once" : "reject");
    const view = createViewState([
      {
        id: "pane_B",
        role: "cases",
        product: "OpenCode",
        nodeId: "cases",
        status: "awaiting_permission",
        entries: [],
        lastProgressAt: null,
        pendingApprovals: [
          {
            ref: refB,
            title: "写入 tests/b-check.txt",
            command: "edit tests/b-check.txt",
            scope: preparedB.workspace,
          },
        ],
        inputEnabled: false,
        canSend: false,
        scrollOffset: 0,
        search: "",
        expanded: false,
      },
    ]);
    const commands = handleUiAction(view, {
      type: bDecision === "approve" ? "approve" : "reject",
      requestRef: refB,
    });
    const decisionCommand = commands.find(
      (command) => command.kind === "send-decision",
    );
    const bAnswerResult = decisionCommand
      ? await router.answer(refB, {
          kind: decisionCommand.decision,
          nativeOptionId,
        })
      : null;
    bBusy = false;
    debug("B decision sent; waiting B turn");
    let bOutcome;
    try {
      bOutcome = await withTimeout(bSendPromise, 180000, "member B turn");
    } catch (error) {
      bOutcome = { error: String(error) };
    }
    const bAttempt = await memberB.port.collect(memberB.session);
    audit.b = {
      decision: bDecision,
      nativeOptionId,
      managementCommand: decisionCommand?.kind ?? null,
      answer: bAnswerResult,
      outcome: bOutcome,
      finalText: bAttempt.finalText,
    };

    const aAnswerResult = await router.answer(pending.ask.ref, {
      kind: "answer",
      text: decisions.answer,
    });
    debug("A answer sent; waiting A turn");
    let aOutcome;
    try {
      aOutcome = await withTimeout(aSendPromise, 180000, "member A turn");
    } catch (error) {
      aOutcome = { error: String(error) };
    }
    aBusy = false;
    debug("A turn done");
    const aAttempt = await memberA.port.collect(memberA.session);
    audit.a = {
      answer: aAnswerResult,
      outcome: aOutcome,
      toolResult: askToolAnswer,
      finalText: aAttempt.finalText,
    };

    const matchedNativeReceipts =
      members.countFor(refB, "decision") +
      members.countFor(pending.ask.ref, "reply");
    const realLeadForwardedBoth =
      lead.records.length === 2 &&
      lead.records.some(
        (record) => record.ref.sessionId === memberA.session.sessionId,
      ) &&
      lead.records.some(
        (record) => record.ref.sessionId === memberB.session.sessionId,
      );
    const nativeSessions = unique(
      started.map((entry) => entry.session.nativeSessionId),
    );
    // 可归属的宿主拒绝：按成员列出，便于界面与验收核对。
    audit.denials = Object.fromEntries(
      [...guards.entries()].map(([nodeId, guard]) => [
        nodeId,
        {
          events: guard.denialEvents(),
          blockers: guard.blockers(),
        },
      ]),
    );

    return {
      toolsAtLeastTwo:
        unique([memberProfile.product, leadProfile.product]).length >= 2,
      overlapObserved,
      realLeadForwardedBoth,
      matchedNativeReceipts,
      ordinaryTextKeptPending,
      threeNativeSessions: nativeSessions.length === 3,
      nativeSessions,
      bTurnResolved: !(audit.b as { outcome?: { error?: string } })?.outcome
        ?.error,
      aTurnResolved: !(audit.a as { outcome?: { error?: string } })?.outcome
        ?.error,
      leadForwarded: leadText.length > 0,
      askNative: true,
      askQuestion,
      askToolAnswer,
      userDecisionSource: decisions.source,
      audit,
      leadSources: lead.records.map((record) => record.source),
      routerAudit: router.audit,
      budget: {
        opencodeUsed: budget.used(memberProfile.configId),
        opencodeRemaining: budget.remaining(memberProfile.configId),
        dshUsed: budget.used(leadProfile.configId),
        dshRemaining: budget.remaining(leadProfile.configId),
      },
    };
  } finally {
    bridge?.close();
    for (const entry of started) {
      try {
        await Promise.race([
          entry.port.stop(entry.session),
          new Promise((resolve) => setTimeout(resolve, 10000)),
        ]);
      } catch {
        // 关闭失败不覆盖原始结果。
      }
    }
  }
}

function emptyMetrics(): Omit<TeamRunResult, "blocked"> {
  return {
    toolsAtLeastTwo: false,
    overlapObserved: false,
    realLeadForwardedBoth: false,
    matchedNativeReceipts: 0,
    ordinaryTextKeptPending: false,
    threeNativeSessions: false,
    nativeSessions: [],
    bTurnResolved: false,
    aTurnResolved: false,
    leadForwarded: false,
    askNative: false,
    askQuestion: "",
    askToolAnswer: "",
    userDecisionSource: "",
    audit: {},
    leadSources: [],
    routerAudit: [],
    budget: {
      opencodeUsed: 0,
      opencodeRemaining: 0,
      dshUsed: 0,
      dshRemaining: 0,
    },
  };
}
