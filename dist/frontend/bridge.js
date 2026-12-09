/**
 * 进程内后端桥接（前后端架构 Task 6 的过渡实现）。
 *
 * 正式后端（`src/backend/service.ts`）落地之前，CLI 需要一个实现
 * `BackendTransport` 的东西。这里把现有的 `src/cli/tasks.ts` 等编排函数
 * 包在契约后面：快照从项目状态与 `view.json` 投影，事件在命令执行期间
 * 发布，命令回执带完整结果。**不修改任何后端负责的文件**；正式后端落地后
 * 整个文件删除。
 *
 * 边界（进程内没有终端宿主、没有事件日志）：
 * - `terminal.*`、`attempt.stop`、`attempt.retry`、`member.*` 一律拒绝；
 * - 事件只留在内存里（按 `afterSeq` 补齐），进程结束即消失；`streams()`
 *   因此返回 false，跨进程的 `run watch` 退回 `view.json`；
 * - 快照只反映持久化状态；运行中的实时窗格仍来自 `view.json`；
 * - 只读查询（`task show` / `task validate` / `settings show`）不走命令，
 *   由前端从快照读。
 */
import { readFile } from "node:fs/promises";
import path from "node:path";
import { requestKey } from "../core/validate.js";
import { appendSoloDecision } from "../app/solo-run.js";
import { discoverAgents, listAgents, selectAgent, summarize, } from "../cli/agents.js";
import { discoverModels } from "../cli/model-catalog.js";
import { addManualAgent, importPreferences, writePreferences } from "../cli/preferences.js";
import { auditReleasePackage } from "../cli/release.js";
import { dataDirFor, ensureDaemon, loadProjectState, saveProjectState, } from "../cli/settings.js";
import { answerRun, confirmTask, createTask, decideRun, deliverRun, runTask, validateTask, } from "../cli/tasks.js";
import { initWorkspace } from "../cli/workspace.js";
import { FRONTEND_CONTRACT_VERSION, } from "./contracts.js";
const PANE_STATUSES = new Set([
    "running",
    "waiting",
    "awaiting_user",
    "awaiting_permission",
    "done",
    // 契约的七档里这两档是后端补的：失败必须能与成功区分。旧式 view.json
    // 也可能带它们，若按"未知状态"折叠成 running，用户会看到成员"还在跑"，
    // 而它其实已经失败或被挡住。
    "failed",
    "blocked",
]);
const paneStatusOf = (status) => PANE_STATUSES.has(status) ? status : "running";
const asText = (value, fallback = "") => typeof value === "string" ? value : fallback;
const asEntryKind = (value) => value === "tool" ||
    value === "result" ||
    value === "summary" ||
    value === "heartbeat" ||
    value === "denial"
    ? value
    : "message";
const agentRefOf = (agent) => agent
    ? {
        agentId: agent.candidateId,
        product: agent.product,
        version: agent.version,
        model: agent.requestedModel ?? null,
        executable: agent.executable,
        argv: agent.argv,
        transport: agent.transport,
        profile: agent.profile,
        identityHash: agent.identityHash,
        selectedAt: agent.selectedAt,
    }
    : null;
const runModeOf = (run) => run.mode === "synthetic" ? "synthetic" : "live";
/** 运行状态里的待决请求 → 快照里的请求。进程内桥接证明不了窗格归属，一律未归属。 */
const requestsOf = (run) => run.pendingRequests.map((pending) => ({
    request: pending.request,
    paneId: null,
    kind: pending.request.kind,
    text: pending.text,
    command: pending.command ?? null,
    scope: null,
    status: "pending",
}));
const deliveryOf = (run) => {
    if (!run.delivery)
        return null;
    return {
        status: run.delivery.status,
        pending: run.delivery.pending,
        deletions: run.delivery.deletions,
        ...(run.delivery.detail ? { detail: run.delivery.detail } : {}),
        previewPath: run.delivery.previewPath,
        ...(run.delivery.applied !== undefined ? { applied: run.delivery.applied } : {}),
        items: [],
    };
};
const headerOf = (state, run) => {
    const team = run.team;
    return {
        runId: run.runId,
        graphId: run.graphId,
        revision: run.revision,
        status: run.status,
        workspace: state.root,
        lead: state.leadAgent
            ? {
                agentId: state.leadAgent.candidateId,
                product: state.leadAgent.product,
                model: state.leadAgent.requestedModel ?? null,
            }
            : null,
        member: state.agent
            ? {
                agentId: state.agent.candidateId,
                product: state.agent.product,
                model: state.agent.requestedModel ?? null,
            }
            : null,
        unresolvedRequests: run.pendingRequests.length,
        mode: runModeOf(run),
        ...(run.reason ? { reason: run.reason } : {}),
        ...(run.viewPath ? { viewPath: run.viewPath } : {}),
        createdAt: run.createdAt,
        daemonInstanceId: state.daemon.instanceId,
        ...(run.verification ? { verification: run.verification } : {}),
        // 团队运行的结果记录原样带给前端展示；展开成匿名对象以满足索引签名。
        ...(team && typeof team === "object" ? { team: { ...team } } : {}),
    };
};
const graphOf = (state, graphId) => {
    const graph = state.graphs[graphId];
    if (!graph)
        return null;
    return {
        graphId: graph.graphId,
        revision: graph.revision,
        objective: graph.objective,
        state: graph.state,
        hash: graph.hash,
        workspace: graph.workspace,
        nodes: graph.nodes.map((node) => ({
            nodeId: node.id,
            title: node.title,
            role: node.role,
            readScopes: node.readScopes,
            writeScopes: node.writeScopes,
        })),
        edges: graph.edges.map((edge) => ({
            from: edge.from,
            to: edge.to,
            kind: edge.kind,
        })),
        // 两个字段都必填：空数组 = 没有；缺字段会被冻结校验器判为生产者漏了。
        blockers: graph.blockers ?? [],
        issues: validateTask(state, graphId),
    };
};
const nodesOf = (state, run, panes) => {
    const graph = state.graphs[run.graphId];
    if (!graph)
        return [];
    return graph.nodes.map((node) => {
        const owned = panes.filter((pane) => pane.nodeId === node.id);
        const waiting = owned.some((pane) => pane.status === "awaiting_permission" || pane.status === "awaiting_user");
        return {
            nodeId: node.id,
            title: node.title,
            role: node.role,
            status: waiting ? "awaiting_user" : run.status,
            dependsOn: graph.edges
                .filter((edge) => edge.to === node.id && edge.kind === "depends_on")
                .map((edge) => edge.from),
            attemptIds: [...new Set(owned.map((pane) => pane.attemptId).filter(Boolean))],
            artifactIds: [],
            paneIds: owned.map((pane) => pane.paneId),
            writeScopes: node.writeScopes,
            readScopes: node.readScopes,
        };
    });
};
/**
 * 旧式 `view.json` 的窗格 → 快照窗格。旧文件没有尝试、会话与 Agent 标识，
 * 这里只填能证明的字段；路由不完整所以一律只读（`capabilities: ["observe"]`）。
 */
const panesOf = (view, run) => {
    if (!view)
        return [];
    return view.panes.map((pane) => ({
        paneId: pane.id,
        runId: run.runId,
        nodeId: pane.nodeId,
        attemptId: pane.attemptId ?? "",
        sessionId: pane.sessionId ?? "",
        agentId: pane.agentId ?? "",
        role: pane.role,
        product: pane.product,
        source: pane.source ?? "structured",
        status: paneStatusOf(pane.status),
        attach: pane.attach ?? "detached",
        capabilities: ["observe"],
        inputEnabled: false,
        entries: pane.entries.map((entry) => ({
            id: entry.id,
            kind: asEntryKind(entry.kind),
            text: entry.text,
            time: entry.time,
            source: entry.source,
            progress: entry.progress,
        })),
        // 请求归属由 `requests` 表达（未归属）；窗格不再重复携带，避免归属不一致。
        pendingApprovals: [],
        lastProgressAt: pane.lastProgressAt,
        screen: pane.screen ?? null,
        manualTakeover: pane.manualTakeover ?? false,
        operator: pane.operator ?? null,
    }));
};
const auditOf = (view) => {
    let denials = 0;
    let decisions = 0;
    for (const pane of view?.panes ?? []) {
        for (const entry of pane.entries) {
            if (entry.kind === "denial")
                denials += 1;
            if (entry.kind === "summary" && entry.source === "management")
                decisions += 1;
        }
    }
    // 停止次数只有后端事件日志才能给出；进程内没有，填 null 而不是 0。
    return { denials, decisions, stops: null };
};
/**
 * 决定之后把请求移出待决列表并落盘。
 *
 * 后端是运行状态的唯一写入方：只写决定文件而不改状态，同一请求就能被无限次
 * 批准，决定队列里堆叠的条目会被下一个不相关的权限请求错误消费
 * （`waitForSoloDecision` 是 shift 消费），等于批准了用户没看过的操作。
 * 队列变空时状态回到 `running`，与 `tasks.ts` 的 `onPending` 同构。
 */
const consumePending = async (state, run, key) => {
    run.pendingRequests = run.pendingRequests.filter((entry) => requestKey(entry.request) !== key);
    if (run.pendingRequests.length === 0 && run.status === "awaiting_user") {
        run.status = "running";
    }
    // 必须等落盘：回执返回时状态要已经写好，否则读者会看到旧的待决列表，
    // 同一个请求又能被决定一次。
    await saveProjectState(state);
};
export function createInProcessBackend(options = {}) {
    let root = options.root ? path.resolve(options.root) : null;
    let state = null;
    let seq = 0;
    /** 快照修订号：每条成功的命令加一，重载后必须增大。 */
    let revision = 0;
    const events = [];
    const subscribers = new Set();
    let cachedCandidates = null;
    const discover = async () => {
        if (options.discover)
            return options.discover();
        if (cachedCandidates)
            return cachedCandidates;
        cachedCandidates = await discoverAgents();
        return cachedCandidates;
    };
    const requireState = () => {
        if (!state)
            throw new Error("no project is open");
        return state;
    };
    const publish = (kind, payload, origin = "user") => {
        seq += 1;
        const event = {
            eventId: `evt_${seq}`,
            seq,
            time: new Date().toISOString(),
            origin,
            source: "backend",
            kind,
            payload,
        };
        events.push(event);
        for (const subscriber of subscribers) {
            if (subscriber.closed)
                continue;
            if (subscriber.waiting) {
                const resolve = subscriber.waiting;
                subscriber.waiting = null;
                resolve({ value: event, done: false });
            }
            else {
                subscriber.queue.push(event);
            }
        }
    };
    const latestRun = (value) => Object.values(value.runs)
        .sort((left, right) => right.createdAt.localeCompare(left.createdAt))
        .at(0) ?? null;
    const readView = async (run) => {
        if (!run.viewPath)
            return null;
        try {
            return JSON.parse(await readFile(run.viewPath, "utf8"));
        }
        catch {
            return null;
        }
    };
    const snapshot = async (query = {}) => {
        if (!root)
            throw new Error("no project is open");
        if (!state) {
            state = await loadProjectState(root, options.dataDir ?? dataDirFor(root));
            await ensureDaemon(state);
        }
        const value = state;
        const run = query.runId ? (value.runs[query.runId] ?? null) : latestRun(value);
        if (query.runId && !run)
            throw new Error(`unknown run: ${query.runId}`);
        const graphId = query.graphId ?? run?.graphId ?? null;
        const graph = graphId ? graphOf(value, graphId) : null;
        const view = run ? await readView(run) : null;
        const panes = run ? panesOf(view, run) : [];
        return {
            contractVersion: FRONTEND_CONTRACT_VERSION,
            revision,
            lastSeq: seq,
            project: {
                projectId: value.projectId,
                root: value.root,
                dataDir: value.dataDir,
                daemonInstanceId: value.daemon.instanceId,
                daemonCount: 1,
                settings: { ...value.settings },
                graphCount: Object.keys(value.graphs).length,
                runCount: Object.keys(value.runs).length,
                latestRunId: latestRun(value)?.runId ?? null,
            },
            agents: { member: agentRefOf(value.agent), lead: agentRefOf(value.leadAgent) },
            graph,
            run: run ? headerOf(value, run) : null,
            nodes: run ? nodesOf(value, run, panes) : [],
            panes,
            requests: run ? requestsOf(run) : [],
            artifacts: [],
            delivery: run ? deliveryOf(run) : null,
            audit: run ? auditOf(view) : { denials: 0, decisions: 0, stops: null },
        };
    };
    const subscribe = (afterSeq) => {
        const subscriber = {
            queue: events.filter((event) => event.seq > afterSeq),
            waiting: null,
            closed: false,
        };
        subscribers.add(subscriber);
        return {
            [Symbol.asyncIterator]() {
                return {
                    next() {
                        if (subscriber.queue.length > 0) {
                            return Promise.resolve({
                                value: subscriber.queue.shift(),
                                done: false,
                            });
                        }
                        if (subscriber.closed) {
                            return Promise.resolve({ value: undefined, done: true });
                        }
                        return new Promise((resolve) => {
                            subscriber.waiting = resolve;
                        });
                    },
                    return() {
                        subscriber.closed = true;
                        subscribers.delete(subscriber);
                        if (subscriber.waiting) {
                            const resolve = subscriber.waiting;
                            subscriber.waiting = null;
                            resolve({ value: undefined, done: true });
                        }
                        return Promise.resolve({ value: undefined, done: true });
                    },
                };
            },
        };
    };
    const receipt = (envelope, acceptedAt, status, detail = null, result) => ({
        commandId: envelope.commandId,
        type: envelope.type,
        acceptedAt,
        completedAt: status === "accepted" ? null : new Date().toISOString(),
        status,
        detail,
        ...(result ? { result } : {}),
    });
    /** 命令体：成功返回结果，失败抛错（由 `execute` 转成 rejected 回执）。 */
    const runCommand = async (envelope) => {
        const payload = envelope.payload;
        switch (envelope.type) {
            case "project.open": {
                root = path.resolve(asText(payload.root));
                state = await loadProjectState(root, options.dataDir ?? dataDirFor(root));
                await ensureDaemon(state);
                return {
                    project: {
                        projectId: state.projectId,
                        root: state.root,
                        dataDir: state.dataDir,
                    },
                };
            }
            case "agent.refresh": {
                const candidates = await discover();
                const agents = (await listAgents({ candidates })).agents;
                return { agents, candidates: candidates.length };
            }
            case "agent.models": {
                const candidates = await discover();
                const candidateId = asText(payload.candidateId);
                const candidate = candidates.find((entry) => entry.id === candidateId);
                if (!candidate)
                    throw new Error(`unknown agent: ${candidateId}`);
                const summary = summarize(candidate);
                const providers = summary.entry
                    ? await discoverModels({ product: summary.product, executable: summary.entry })
                    : [];
                return { providers };
            }
            case "agent.select": {
                const agent = await selectAgent(requireState(), asText(payload.candidateId), {
                    candidates: await discover(),
                    model: typeof payload.model === "string" ? payload.model : null,
                    role: payload.role === "lead" ? "lead" : "member",
                });
                return { agent };
            }
            case "agent.add": {
                const agent = await addManualAgent(requireState(), {
                    executable: asText(payload.executable),
                    product: typeof payload.product === "string" ? payload.product : null,
                    model: typeof payload.model === "string" ? payload.model : null,
                    role: payload.role === "lead" ? "lead" : "member",
                });
                return { agent };
            }
            case "preferences.export": {
                const file = await writePreferences(requireState(), asText(payload.out));
                return { file };
            }
            case "preferences.import": {
                const result = await importPreferences(requireState(), asText(payload.file), await discover());
                return { ...result };
            }
            case "workspace.init": {
                const result = await initWorkspace({
                    root: asText(payload.root),
                    branch: asText(payload.branch),
                    include: Array.isArray(payload.include)
                        ? payload.include.filter((entry) => typeof entry === "string")
                        : [],
                    approve: payload.approve === true,
                });
                return { result };
            }
            case "release.audit": {
                const result = await auditReleasePackage({
                    acceptance: asText(payload.acceptance),
                    ...(typeof payload.zip === "string" ? { zip: payload.zip } : {}),
                    ...(typeof payload.out === "string" ? { out: payload.out } : {}),
                });
                return { ...result };
            }
            case "task.create": {
                const task = await createTask(requireState(), payload.template, asText(payload.goal));
                return { task, daemonCount: 1 };
            }
            case "task.confirm": {
                const value = requireState();
                const graphId = asText(payload.graphId);
                const graph = value.graphs[graphId];
                if (!graph)
                    throw new Error(`unknown graph: ${graphId}`);
                // 前端带的是它看到的修订号；后端按当前修订复核，不一致就拒绝。
                const expected = payload.revision;
                if (expected !== graph.revision) {
                    throw new Error(`stale revision: expected ${graph.revision}, got ${String(expected)}`);
                }
                const plan = await confirmTask(value, graphId);
                return { plan, daemonCount: 1 };
            }
            case "run.start": {
                const value = requireState();
                const graphId = asText(payload.graphId);
                const baseFrom = typeof payload.baseFrom === "string" ? payload.baseFrom : undefined;
                // 启动事件在 onStarted 里发布（先于回执）；回执要等这次运行真正结束。
                const result = await runTask(value, graphId, {
                    ...(baseFrom ? { baseFrom } : {}),
                    onStarted: (run) => {
                        publish("run.started", {
                            run: {
                                runId: run.runId,
                                graphId: run.graphId,
                                revision: run.revision,
                                status: run.status,
                                pendingRequests: run.pendingRequests,
                                createdAt: run.createdAt,
                                mode: runModeOf(run),
                            },
                        }, "scheduler");
                    },
                    onPending: (pending) => {
                        for (const item of pending) {
                            publish("request.created", {
                                paneId: "",
                                requestRef: item.request,
                                text: item.text,
                                command: item.command,
                                scope: null,
                            });
                        }
                    },
                });
                const team = value.runs[result.runId]
                    ?.team;
                return {
                    run: {
                        runId: result.runId,
                        graphId: result.graphId,
                        revision: result.revision,
                        status: result.status,
                        pendingRequests: result.pendingRequests,
                        daemonCount: 1,
                        ...(result.reason ? { reason: result.reason } : {}),
                        ...(team && typeof team === "object" ? { team: { ...team } } : {}),
                    },
                    daemonCount: 1,
                };
            }
            case "request.approve":
            case "request.deny": {
                const value = requireState();
                const request = payload.request;
                const run = value.runs[asText(payload.runId)];
                if (!run)
                    throw new Error(`unknown run: ${asText(payload.runId)}`);
                // 后端按完整 RequestRef 复核：不在待决列表里的请求一律拒绝。
                const key = requestKey(request);
                if (!run.pendingRequests.some((entry) => requestKey(entry.request) === key)) {
                    throw new Error("request is not pending");
                }
                if (request.kind !== "permit") {
                    throw new Error(`${envelope.type} applies to permit requests only`);
                }
                const decision = envelope.type === "request.approve" ? "approve" : "deny";
                const result = run.mode === "live"
                    ? {
                        ok: true,
                        runId: run.runId,
                        decision,
                        file: await appendSoloDecision(path.join(value.dataDir, "runs", run.runId, "decisions.json"), decision),
                    }
                    : await decideRun(value, run.runId, decision);
                await consumePending(value, run, key);
                publish("request.decided", { paneId: "", requestRef: request, decision });
                return { result };
            }
            case "request.answer": {
                const value = requireState();
                const request = payload.request;
                const run = value.runs[asText(payload.runId)];
                if (!run)
                    throw new Error(`unknown run: ${asText(payload.runId)}`);
                const key = requestKey(request);
                if (!run.pendingRequests.some((entry) => requestKey(entry.request) === key)) {
                    throw new Error("request is not pending");
                }
                if (request.kind !== "ask") {
                    throw new Error("request.answer applies to ask requests only");
                }
                const result = await answerRun(value, run.runId, asText(payload.text));
                await consumePending(value, run, key);
                publish("request.decided", { paneId: "", requestRef: request, decision: "answer" });
                return { result };
            }
            case "delivery.approve":
            case "delivery.reject": {
                const value = requireState();
                const runId = asText(payload.runId);
                // 冻结契约：省略 = 交付全部就绪文件；空数组 = 不交付任何文件。
                // 两者是不同意图，不得折叠——用 length > 0 判断会把"明确选零个"
                // 变成"全部写回"。
                const hasSelection = Array.isArray(payload.selectedPaths);
                const selected = hasSelection
                    ? payload.selectedPaths.filter((entry) => typeof entry === "string")
                    : undefined;
                const result = await deliverRun(value, runId, {
                    decision: envelope.type === "delivery.approve" ? "approve" : "deny",
                    ...(hasSelection ? { selectedPaths: selected } : {}),
                });
                return { result };
            }
            default:
                throw new Error(`${envelope.type} is not supported by the in-process backend`);
        }
    };
    return {
        snapshot,
        subscribe,
        async execute(envelope) {
            const acceptedAt = new Date().toISOString();
            try {
                const result = await runCommand(envelope);
                revision += 1;
                return receipt(envelope, acceptedAt, "completed", null, result);
            }
            catch (error) {
                const message = error instanceof Error ? error.message : String(error);
                return receipt(envelope, acceptedAt, "rejected", message);
            }
        },
        streams() {
            // 事件只在进程内；跨进程（`run watch` 另起进程）没有事件流。
            return false;
        },
        close() {
            for (const subscriber of subscribers) {
                subscriber.closed = true;
                if (subscriber.waiting) {
                    const resolve = subscriber.waiting;
                    subscriber.waiting = null;
                    resolve({ value: undefined, done: true });
                }
            }
            subscribers.clear();
        },
    };
}
//# sourceMappingURL=bridge.js.map