/**
 * 多节点任务图运行（T24 真实路径）。
 *
 * 顺序执行已确认图：分析节点用只读 Lead，实现/测试节点各用自己的尝试副本；
 * 宿主把各节点改动组合到验证副本里跑测试（成员禁用 shell，测试由宿主执行）。
 * 测试失败时把失败输出退回原实现节点重跑一次；交付仍走用户批准。
 */

import { spawnSync } from "node:child_process";
import { cp, mkdir, writeFile } from "node:fs/promises";
import path from "node:path";

import type { GraphNode, TaskGraph } from "../planning/graph.js";
import type { PaneStatus, UiPane, ViewState } from "../ui/transcript.js";
import type { Route } from "../core/contracts.js";
import type { SelectedAgent } from "./solo-run.js";
import {
  configFor,
  runSoloAgent,
  saveSoloView,
  waitForSoloDecision,
  type SoloPending,
} from "./solo-run.js";
import { requestKey } from "../core/validate.js";
import { qualifyScope } from "../host/scope.js";
import { writeAuthorityForProof } from "../scheduler/assign.js";
import {
  applySoloChanges,
  previewSoloChanges,
  type SoloPreview,
} from "../workspace/solo-delivery.js";
import { viewWriterFor } from "./view-writer.js";

export interface GraphTeamOptions {
  root: string;
  runRoot: string;
  graph: TaskGraph;
  lead: SelectedAgent;
  member: SelectedAgent;
  decideFile: string;
  /** 真实项目与运行标识；缺省时各节点沿用运行目录名。 */
  projectId?: string;
  runId?: string;
  /**
   * 待决请求变化。新回调为 `(route, pending)`，明确空数组只清理该尝试；
   * 旧的单参数 `(pending)` 回调仍按原样调用（兼容既有单节点调用方）。
   */
  onPending?: (route: Route, pending: SoloPending[]) => void | Promise<void>;
  onNode?: (nodeId: string, status: string, attemptId?: string) => void | Promise<void>;
  /**
   * 重试/重新启动节点前通知新尝试身份（B5）。
   *
   * 调用方据此先更新运行绑定再启动，旧尝试保留历史目录与身份。
   */
  onAttemptRoute?: (
    nodeId: string,
    route: { attemptId: string; sessionId: string },
  ) => void | Promise<void>;
  /** 每次视图帧写入后回调（B4：供服务端发布窗格/条目事件）。 */
  onView?: (view: ViewState) => void | Promise<void>;
  onSession?: Parameters<typeof runSoloAgent>[0]["onSession"];
  onSessionEnd?: Parameters<typeof runSoloAgent>[0]["onSessionEnd"];
  onMemberControl?: Parameters<typeof runSoloAgent>[0]["onMemberControl"];
  /**
   * 登记某个节点的中止控制器。
   *
   * 用户按"停止"时，`attempt.stop` 需要找到**正在跑的那一个节点**并让它
   * 收尾。节点是串行跑的，所以任一时刻最多一个控制器有效；传 null 表示
   * 该节点已结束、不必再登记。
   */
  onAbort?: (nodeId: string, controller: AbortController | null, attemptId?: string) => void;
  timeoutMs?: number;
  portFactory?: Parameters<typeof runSoloAgent>[0]["portFactory"];
  /** 写边界探测；缺省用 `qualifyScope`。测试可以注入失败证明以验证门槛。 */
  scopeProbe?: typeof qualifyScope;
  /**
   * 许可岗位的批准能力预检（B2）：由 runGraphTask 提供，节点启动前调用。
   * 返回 false + 原因时 runSoloAgent 会在第一条许可请求处立即拒绝并按
   * blocked 收尾，不进入 180/240 秒等待。
   */
  permissionPreflight?: (
    node: GraphNode,
    agent: SelectedAgent,
    readOnly: boolean,
  ) => Promise<{
    permissionCapabilityVerified: boolean;
    permissionBlockReason?: string;
  }>;
  seedFiles?: Array<{ relativePath: string; sourcePath: string }>;
}

export interface GraphTeamNodeResult {
  nodeId: string;
  role: string;
  agent: string;
  status: string;
  reason?: string;
  finalText: string;
  changed: string[];
  workspace: string;
}

export interface GraphTeamResult {
  status: "completed" | "failed" | "blocked";
  reason?: string;
  nodes: GraphTeamNodeResult[];
  preview: SoloPreview | null;
  fenceEvidence: string[];
  /** 各节点窗格合并后的同屏视图。 */
  view: ViewState;
  verification: {
    command: string | null;
    exitCode: number | null;
    stdout: string;
    stderr: string;
    attempts: number;
    /** 宿主实际执行的测试文件（相对验证工作区，用于 verification.run 重跑）。 */
    files?: string[];
    /** 验证工作区副本；未运行验证时为 null。 */
    workspace?: string | null;
  };
}

const ROLE_ORDER = ["lead", "analysis", "implementation", "test-author", "verification"];

const roleRank = (role: string): number => {
  const index = ROLE_ORDER.indexOf(role);
  return index < 0 ? 99 : index;
};

/**
 * 执行顺序由节点角色决定，不再绑定模板里的固定节点名（B7）。
 *
 * `spec/implement/cases/verify` 只是 change-and-verify 的名字；确认图里
 * 换了节点名（如 design/build/checks/accept）时仍由角色/依赖决定先后。
 */
const orderedNodes = (graph: TaskGraph) =>
  [...graph.nodes].sort(
    (left, right) =>
      roleRank(left.role) - roleRank(right.role) || left.id.localeCompare(right.id),
  );

const isReadOnlyRole = (role: string): boolean =>
  role === "lead" || role === "analysis" || role === "verification";

const copyTree = async (from: string, to: string): Promise<void> => {
  await mkdir(to, { recursive: true });
  await cp(from, to, { recursive: true, force: true });
};

/** 组合各节点产物：把每个尝试副本里改过的文件覆盖到验证副本。 */
const compose = async (
  baseRoot: string,
  verifyRoot: string,
  attempts: Array<{ workspace: string }>,
): Promise<void> => {
  await copyTree(baseRoot, verifyRoot);
  for (const attempt of attempts) {
    const preview = await previewSoloChanges({
      baseRoot,
      workspace: attempt.workspace,
      userRoot: attempt.workspace,
    });
    for (const item of preview.items) {
      const source = path.join(attempt.workspace, item.relativePath);
      const target = path.join(verifyRoot, item.relativePath);
      await mkdir(path.dirname(target), { recursive: true });
      await cp(source, target, { force: true });
    }
  }
};

/**
 * 节点的尝试身份（B5）。
 *
 * 首次执行沿用 `att_<node>_<graphRevision>` / `sess_<node>_<graphRevision>`
 * （读模型与既有测试的确定性身份）；同一节点重试（ordinal > 1）必须换一组
 * 新身份，否则迟到的停止、决定和旧事件会落到新尝试上。
 */
export const attemptRouteFor = (
  graphRevision: number,
  nodeId: string,
  ordinal = 1,
): { attemptId: string; sessionId: string } => {
  const suffix =
    ordinal > 1 ? `${nodeId}_${graphRevision}_${ordinal}` : `${nodeId}_${graphRevision}`;
  return {
    attemptId: `att_${suffix}`,
    sessionId: `sess_${suffix}`,
  };
};

export async function runGraphTeam(
  options: GraphTeamOptions,
): Promise<GraphTeamResult> {
  const nodes = orderedNodes(options.graph);
  const baseRoot = path.join(options.runRoot, "base");
  await copyTree(options.root, baseRoot);
  for (const seed of options.seedFiles ?? []) {
    const target = path.join(baseRoot, seed.relativePath);
    await mkdir(path.dirname(target), { recursive: true });
    await cp(seed.sourcePath, target, { force: true });
  }

  const results: GraphTeamNodeResult[] = [];
  const fenceEvidence: string[] = [];
  const attempts: Array<{ nodeId: string; workspace: string }> = [];
  const panes: UiPane[] = nodes.map((node) => ({
    id: `pane_${node.id}`,
    role: node.role,
    product: isReadOnlyRole(node.role) ? options.lead.product : options.member.product,
    nodeId: node.id,
    status: "waiting" as const,
    entries: [],
    lastProgressAt: null,
    pendingApprovals: [],
    inputEnabled: false,
    canSend: false,
    scrollOffset: 0,
    search: "",
    expanded: false,
  }));
  let viewRevision = 1;
  const viewFile = path.join(options.runRoot, "view.json");
  const viewWriter = viewWriterFor(viewFile);
  const routeCounters = new Map<string, number>();
  const notifyPending = async (
    route: Route,
    pending: SoloPending[],
  ): Promise<void> => {
    const handler = options.onPending;
    if (!handler) return;
    if (handler.length >= 2) {
      await (handler as (route: Route, pending: SoloPending[]) => void | Promise<void>)(
        route,
        pending,
      );
    } else {
      await (handler as unknown as (pending: SoloPending[]) => void | Promise<void>)(pending);
    }
  };
  const writeView = async (): Promise<void> => {
    // 先冻结这一帧（深拷贝），再交给串行队列发布；之后 panes 继续变化不会
    // 改写已经排队的旧帧或本帧的回调参数。
    const view: ViewState = JSON.parse(
      JSON.stringify({
        panes,
        activePaneId: panes[0]?.id ?? "",
        focus: "transcript",
        revision: ++viewRevision,
      }),
    ) as ViewState;
    await viewWriter.publish(view);
    await options.onView?.(view);
  };
  await writeView();

  const runNode = async (
    nodeId: string,
    prompt: string,
    runId: string,
  ): Promise<GraphTeamNodeResult | null> => {
    const node = nodes.find((entry) => entry.id === nodeId);
    if (!node) return null;
    const readOnly = isReadOnlyRole(node.role);
    const agent = readOnly ? options.lead : options.member;

    // 写边界门槛（Task 5）：有写范围的节点在启动前先跑一次边界探测。
    //
    // 三档（与 `writeAuthorityForProof` 一致）：没有探测/没跑成 → 不拦
    // （否则没有原生宿主支持的机器写不了任何文件）；探测跑了且边界不成立
    // → 这个节点不启动，如实报 blocked。
    if ((node.writeScopes?.length ?? 0) > 0) {
      const proof = await (options.scopeProbe ?? qualifyScope)(
        configFor(agent),
        {
          mode: "workspace-write",
          allowedRoots: node.writeScopes ?? [],
          network: "deny",
        },
        { selectedRoot: options.root, authorizedRoots: [options.root], git: null },
      );
      const authority = writeAuthorityForProof(proof);
      if (authority.kind === "read-only") {
        await options.onNode?.(node.id, "blocked:scope-proof");
        const blocked: GraphTeamNodeResult = {
          nodeId: node.id,
          role: node.role,
          agent: agent.product,
          status: "blocked",
          reason: authority.reason,
          finalText: "",
          changed: [],
          workspace: "",
        };
        // 计入节点结果：否则汇总里看不到"这个节点是被门槛挡下的"，只剩一句
        // 笼统的失败原因。
        results.push(blocked);
        return blocked;
      }
    }

    const paneId = `pane_${node.id}`;
    const pane = panes.find((entry) => entry.id === paneId);
    if (pane) {
      pane.status = "running";
      await writeView();
    }
    await options.onNode?.(node.id, `running:${agent.product}`);
    // 许可预检在写岗位启动前完成：冷启动团队时与单人同一标准，先做一次
    // 受控许可往返并把证据按配置身份落盘；同一精确配置的后续岗位命中证据
    // 不再探测。失败时返回明确原因，由 runSoloAgent 立即拒绝许可请求。
    const permission = options.permissionPreflight
      ? await options.permissionPreflight(node, agent, readOnly)
      : { permissionCapabilityVerified: true };
    // 同一节点重试必须获得新的尝试/会话身份；先登记新绑定再启动（B5）。
    const ordinal = (routeCounters.get(node.id) ?? 0) + 1;
    routeCounters.set(node.id, ordinal);
    const identity = attemptRouteFor(options.graph.revision, node.id, ordinal);
    const nodeRunRoot = path.join(options.runRoot, "nodes", runId);
    const effectiveRunId = options.runId ?? path.basename(nodeRunRoot);
    const route: Route = {
      projectId: options.projectId ?? "proj_solo",
      runId: effectiveRunId,
      revision: options.graph.revision,
      nodeId: node.id,
      attemptId: identity.attemptId,
      sessionId: identity.sessionId,
    };
    await options.onAttemptRoute?.(node.id, identity);
    // 登记中止控制器：这是 attempt.stop 能找到"正在跑的那个节点"的唯一
    // 途径。节点结束后立刻注销，避免停到一个已经结束的尝试；异常也走
    // finally 注销，不能留下可被迟到命令命中的句柄。
    const controller = new AbortController();
    options.onAbort?.(node.id, controller, identity.attemptId);
    let result: Awaited<ReturnType<typeof runSoloAgent>>;
    try {
      result = await runSoloAgent({
        root: baseRoot,
        runRoot: nodeRunRoot,
        ...(options.projectId ? { projectId: options.projectId } : {}),
        ...(options.runId ? { runId: options.runId } : {}),
        agent,
        goal: options.graph.objective,
        instruction: prompt,
        nodeId: node.id,
        role: node.role,
        // 与读模型的窗格身份一致：每个节点/尝试一组独立标识，不能都叫 att_solo。
        attemptId: identity.attemptId,
        sessionId: identity.sessionId,
        // 正式路径传真实确认图、哈希、版本、输入、权限档和独立目录（B5）。
        revision: options.graph.revision,
        plan: {
          graphId: options.graph.graphId,
          revision: options.graph.revision,
          hash: options.graph.hash ?? "",
        },
        ...(node.inputs ? { inputArtifactIds: node.inputs } : {}),
        ...(node.permissionProfile ? { permissionProfile: node.permissionProfile } : {}),
        tempDir: node.tempDir ?? `tmp/${node.id}`,
        writeScopes: node.writeScopes ?? ["."],
        readScopes: node.readScopes ?? ["."],
        approvalOperations: node.approvalOperations ?? [],
        allowFileApproval: node.allowFileApproval === true,
        permissionCapabilityVerified: permission.permissionCapabilityVerified,
        ...(permission.permissionBlockReason
          ? { permissionBlockReason: permission.permissionBlockReason }
          : {}),
        // 按请求寻址：多成员同时等许可时，用户批准的是哪一条就只能唤醒哪一条。
        // 用共享队列会按醒来顺序发放，用户批准乙、甲却拿到批准。
        decide: (pending) =>
          waitForSoloDecision(
            options.decideFile,
            options.timeoutMs ?? 180_000,
            requestKey(pending.request),
            controller.signal,
          ),
        onPending: async (pending) => {
          // 先把当前视图帧（含刚产生的条目）落盘，再对外登记待决请求：
          // 第二个观察者看到待决时，快照里已经有对应的进展。
          await writeView();
          await notifyPending(route, pending);
        },
        // 每个成员的事件一产生就写进它自己的窗格，运行中即可 watch。
        onView: (nodeView) => {
          const live = nodeView.panes[0];
          if (!live || !pane) return;
          pane.entries = [...live.entries];
          pane.status = live.status;
          pane.pendingApprovals = [...live.pendingApprovals];
          pane.lastProgressAt = live.lastProgressAt;
          pane.inputEnabled = live.inputEnabled;
          pane.canSend = live.canSend;
          return writeView().catch(() => undefined);
        },
        timeoutMs: options.timeoutMs,
        portFactory: options.portFactory,
        ...(options.onSession ? { onSession: options.onSession } : {}),
        ...(options.onSessionEnd ? { onSessionEnd: options.onSessionEnd } : {}),
        ...(options.onMemberControl ? { onMemberControl: options.onMemberControl } : {}),
        abort: controller.signal,
      });
    } finally {
      options.onAbort?.(node.id, null, identity.attemptId);
      // 尝试结束（含异常与中止）：清掉这一次尝试遗留的待决；只清自己的键，
      // 不能影响仍在等待的其他成员。
      await notifyPending(route, []).catch(() => undefined);
    }
    await saveSoloView(nodeRunRoot, result.view);
    const preview = await previewSoloChanges({
      baseRoot,
      workspace: result.workspace,
      userRoot: result.workspace,
    });
    if (pane) {
      pane.entries = [...result.view.panes[0]?.entries ?? []];
      // 一对一映射，不用兜底：原来的三元把 failed 落进 "done"（成员失败显示成
      // "已完成"），把 blocked 落进 "awaiting_user"（用户会去找一个不存在的待办）。
      //
      // `view.json` 是磁盘上的事实，会被别的进程读到（`run watch` 的文件来源、
      // 旧桥接、打包后的 CLI），所以这里必须写真实状态，而不是"反正没人看"。
      //
      // TODO(merge): 七档 `PaneStatus` 目前只在共同基线之外——前端分支的
      // `src/ui/transcript.ts` 已从 `src/frontend/contracts.ts` 导入七档，本分支
      // 的 `src/ui/transcript.ts` 仍是五档旧版。等七档进共同基线后去掉断言。
      pane.status = (
        result.status === "completed"
          ? "done"
          : result.status === "blocked"
            ? "blocked"
            : "failed"
      ) as PaneStatus;
      pane.pendingApprovals = [];
      pane.inputEnabled = false;
      await writeView();
    }
    const nodeResult: GraphTeamNodeResult = {
      nodeId: node.id,
      role: node.role,
      agent: agent.product,
      status: result.status,
      ...(result.reason ? { reason: result.reason } : {}),
      finalText: result.finalText,
      changed: preview.items.map((item) => item.relativePath),
      workspace: result.workspace,
    };
    results.push(nodeResult);
    if (!readOnly) {
      // 同一节点的重试替换该节点在验证组合里的旧尝试：旧产物必须退出组合，
      // 不能让失败尝试留下的文件继续影响验收（B7）。
      const existing = attempts.findIndex((item) => item.nodeId === node.id);
      if (existing >= 0) attempts[existing] = { nodeId: node.id, workspace: result.workspace };
      else attempts.push({ nodeId: node.id, workspace: result.workspace });
      fenceEvidence.push(...result.fenceEvidence);
    }
    await options.onNode?.(node.id, result.status);
    // 真机连续拉起 ACP 会话时给插件激活留出时间；假端口不需要等待。
    if (!options.portFactory) {
      await new Promise((resolve) => setTimeout(resolve, 3_000));
    }
    return nodeResult;
  };

  const failNode = async (
    result: GraphTeamNodeResult | null,
  ): Promise<GraphTeamResult> => {
    await viewWriter.drain();
    return {
      status: "failed",
      reason: `${result?.nodeId ?? "node"} failed: ${result?.status ?? "unknown"}${
        result?.reason ? ` (${result.reason})` : ""
      }`,
      nodes: results,
      preview: null,
      fenceEvidence,
      view: {
        panes,
        activePaneId: panes[0]?.id ?? "",
        focus: "transcript",
        revision: viewRevision,
      },
      verification: {
        command: null,
        exitCode: null,
        stdout: "",
        stderr: "",
        attempts: 0,
        files: [],
        workspace: null,
      },
    };
  };

  const scopeLine = (nodeId: string): string => {
    const node = nodes.find((entry) => entry.id === nodeId);
    const scopes = node?.writeScopes ?? ["."];
    return scopes.length === 0
      ? "你只读：任何写入都会被宿主拒绝。"
      : `你只能写这些路径：${scopes.join("、")}；写其他位置会被宿主拒绝。`;
  };

  const analysisNode = nodes.find(
    (node) => node.role === "analysis" || node.role === "lead",
  );
  const implementationNodes = nodes.filter((node) => node.role === "implementation");
  const testNodes = nodes.filter((node) => node.role === "test-author");
  let specText = "";
  if (analysisNode) {
    const spec = await runNode(
      analysisNode.id,
      `${options.graph.objective}\n\n${analysisNode.instruction ?? ""}`,
      analysisNode.id,
    );
    if (!spec || spec.status !== "completed") return await failNode(spec);
    specText = spec.finalText;
  }

  const implementPrompt = (node: GraphNode, failure?: string) =>
    [
      options.graph.objective,
      scopeLine(node.id),
      "格式约定：",
      specText.slice(0, 4000),
      node.instruction ?? "",
      failure ? `上一轮测试失败，请修正：\n${failure.slice(0, 2000)}` : "",
    ]
      .filter(Boolean)
      .join("\n\n");

  let implementation: GraphTeamNodeResult | null = null;
  for (const implementationNode of implementationNodes) {
    implementation = await runNode(
      implementationNode.id,
      implementPrompt(implementationNode),
      implementationNode.id,
    );
    if (!implementation || implementation.status !== "completed") {
      return await failNode(implementation);
    }
  }
  if (implementationNodes.length === 0 && testNodes.length > 0) {
    return await failNode(null);
  }
  let cases: GraphTeamNodeResult | null = null;
  for (const testNode of testNodes) {
    cases = await runNode(
      testNode.id,
      [
        options.graph.objective,
        scopeLine(testNode.id),
        "不要修改实现文件，也不要创建 package.json；只写测试。",
        "格式约定：",
        specText.slice(0, 4000),
        testNode.instruction ?? "",
      ]
        .filter(Boolean)
        .join("\n\n"),
      testNode.id,
    );
    if (!cases || cases.status !== "completed") return await failNode(cases);
  }

  const verifyRoot = path.join(options.runRoot, "verify");
  let testCommand: string | null = null;
  let exitCode: number | null = null;
  let stdout = "";
  let stderr = "";
  let testAttempts = 0;
  let failureText = "";
  let testFiles: string[] = [];

  const runHostTests = async (): Promise<boolean> => {
    testAttempts += 1;
    await compose(baseRoot, verifyRoot, attempts);
    // 验收只用测试成员自己提交的测试文件：实现成员的测试不能替它验收。
    // 目录与文件名不再绑定模板的 tests/ 与 csv.test.cjs：确认图里可以是
    // checks/convert.test.cjs 或 lib/ 下的 *.test.js（B7）。
    testFiles = (cases?.changed ?? []).filter((relative) =>
      /(^|\/)(test|tests|checks)\/.+\.(cjs|mjs|js)$/i.test(relative) ||
      /\.(test|spec)\.(cjs|mjs|js)$/i.test(relative),
    );
    if (testFiles.length === 0) {
      testCommand = null;
      exitCode = null;
      return false;
    }
    testCommand = testFiles
      .map((relative) => `node ${relative.split("/").join(path.sep)}`)
      .join(" && ");
    exitCode = 0;
    stdout = "";
    stderr = "";
    for (const relative of testFiles) {
      const run = spawnSync(process.execPath, [path.join(verifyRoot, relative)], {
        cwd: verifyRoot,
        encoding: "utf8",
        timeout: 120_000,
        windowsHide: true,
      });
      stdout += run.stdout ?? "";
      stderr += run.stderr ?? "";
      if ((run.status ?? 1) !== 0) {
        exitCode = run.status ?? 1;
        break;
      }
    }
    failureText = `${stdout}\n${stderr}`.trim().slice(0, 4000);
    return exitCode === 0;
  };

  let passed = await runHostTests();
  if (!passed && implementation && implementationNodes[0] && testCommand) {
    // 测试失败退回实现节点（按确认图的节点身份，不写死 implement）：新尝试
    // 重跑，旧许可已逐次消费，旧尝试产物退出验证组合。
    const retryNode = implementationNodes[0];
    implementation = await runNode(
      retryNode.id,
      implementPrompt(retryNode, failureText),
      `${retryNode.id}-retry`,
    );
    passed = await runHostTests();
  }

  const view: ViewState = {
    panes,
    activePaneId: panes[0]?.id ?? "",
    focus: "transcript",
    revision: panes.length + 1,
  };

  if (!passed) {
    await viewWriter.drain();
    return {
      status: "failed",
      reason: testCommand
        ? `tests failed: exit ${exitCode}`
        : "no test file produced by the cases node",
      nodes: results,
      preview: null,
      fenceEvidence,
      view,
      verification: {
        command: testCommand,
        exitCode,
        stdout,
        stderr,
        attempts: testAttempts,
        files: [...testFiles],
        workspace: verifyRoot,
      },
    };
  }

  // 验证副本相对用户目录的最终差异；批准后才写回。
  const preview = await previewSoloChanges({
    baseRoot: options.root,
    workspace: verifyRoot,
    userRoot: options.root,
  });
  await viewWriter.drain();
  return {
    status: "completed",
    nodes: results,
    preview,
    fenceEvidence,
    view,
    verification: {
      command: testCommand,
      exitCode,
      stdout,
      stderr,
      attempts: testAttempts,
      files: [...testFiles],
      workspace: verifyRoot,
    },
  };
}

export { previewSoloChanges, applySoloChanges };
