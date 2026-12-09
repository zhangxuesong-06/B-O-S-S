/**
 * 当前 CLI 的前端外壳（前后端架构 Task 6）。
 *
 * 这里是"第一个客户端"：它只通过 `FrontendClient` 读快照、收事件、发命令，
 * 再把结果投影成现有 CLI 的输出形状。命令编排（建任务、确认、启动、交付）
 * 不在这里做决定——由后端命令的回执给出结果。
 */
import { requestKey } from "../core/validate.js";
import { listApprovals } from "../ui/management.js";
import { renderView } from "../ui/transcript.js";
/**
 * 从快照里挑出这次决定要作用于的那条待办请求。
 *
 * 消歧规则（与后端一致）：
 * - 只看该运行、该 `kind`、仍待决的请求；`kind` 是区分维度，所以
 *   "1 条 permit + 1 条 ask" 不算歧义；
 * - 恰好一条：取它；
 * - 多条：**拒绝**并列出候选——静默取第一条会让用户以为在批准 A、实际批准 B。
 *
 * 候选顺序按快照 `requests[]`，与后端歧义回执的 `candidates` 一致；不经
 * `listApprovals`（那是窗格在前、未归属在后，顺序不同）。
 */
export function pickPendingRequest(snapshot, runId, kind) {
    const pending = snapshot.requests.filter((entry) => entry.status === "pending" && entry.kind === kind && entry.request.runId === runId);
    const first = pending[0];
    if (pending.length === 1 && first) {
        return {
            ok: true,
            request: first.request,
            text: first.text,
            command: first.command,
        };
    }
    return {
        ok: false,
        candidates: pending.map((entry) => ({
            requestKey: requestKey(entry.request),
            kind: entry.kind,
            text: entry.text,
            command: entry.command,
        })),
    };
}
const isRecord = (value) => typeof value === "object" && value !== null && !Array.isArray(value);
const asText = (value) => (typeof value === "string" ? value : "");
const asCount = (value) => typeof value === "number" && Number.isInteger(value) && value >= 0 ? value : 0;
const startedRunOf = (value) => {
    if (!isRecord(value))
        return null;
    const runId = asText(value.runId);
    if (!runId)
        return null;
    const pending = Array.isArray(value.pendingRequests) ? value.pendingRequests : [];
    return {
        runId,
        status: asText(value.status),
        pendingRequests: pending.filter(isRecord).map((entry) => ({
            request: entry.request,
            text: asText(entry.text),
            command: typeof entry.command === "string" ? entry.command : null,
        })),
        ...(typeof value.graphId === "string" ? { graphId: value.graphId } : {}),
        ...(typeof value.revision === "number" ? { revision: value.revision } : {}),
        ...(typeof value.createdAt === "string" ? { createdAt: value.createdAt } : {}),
    };
};
/** 视图里当前运行的头部（去掉没有的字段），供起始行使用。 */
const headerLine = (view) => {
    const run = view.run;
    if (!run || !run.runId)
        return null;
    return {
        runId: run.runId,
        status: run.status,
        pendingRequests: listApprovals(view).map((approval) => ({
            request: approval.request,
            text: approval.title,
            command: approval.command,
        })),
        ...(run.graphId ? { graphId: run.graphId } : {}),
        ...(typeof run.revision === "number" ? { revision: run.revision } : {}),
        ...(run.createdAt ? { createdAt: run.createdAt } : {}),
    };
};
/**
 * 启动一次运行。
 *
 * - 完成回执：起始行取自命令期间收到的 `run.started` 事件（回执里的运行
 *   已是结束状态），结束状态取回执。
 * - 接受回执：后端稍后给出结果；等到这次启动的运行结束为止。
 * - 拒绝、失败或未知：不产生起始行，直接报错。
 *
 * 同一次调用只报告它自己这次启动的运行：等待期间别的运行结束不算。
 */
export async function startRun(client, command, onStarted, timeoutMs = 600_000) {
    const previousRunId = client.runId;
    const before = client.finished;
    // 闭包里写入、闭包外读取：用容器对象，避免类型被收窄成 never。
    const started = { line: null };
    const finished = {
        value: null,
    };
    let startedCall = null;
    // 起始行在启动事件到达时就报：运行即使随后失败，用户也已经看到它启动了。
    const off = client.onChange((_snapshot, view) => {
        if (started.line)
            return;
        const line = headerLine(view);
        if (!line || line.runId === previousRunId)
            return;
        started.line = line;
        startedCall = Promise.resolve(onStarted(line));
    });
    /** 报起始行：已由事件报过就不再报；否则用回执或兜底行补报一次。 */
    const reportStarted = async (fallback) => {
        if (started.line) {
            if (startedCall)
                await startedCall;
            return started.line;
        }
        const line = fallback ?? { runId: "", status: "", pendingRequests: [] };
        started.line = line;
        startedCall = Promise.resolve(onStarted(line));
        await startedCall;
        return line;
    };
    try {
        const receipt = await client.send(command);
        const fromReceipt = startedRunOf(receipt.result?.run);
        if (receipt.status !== "completed" && receipt.status !== "accepted") {
            // 运行确实启动过（事件已到）就把起始行报完，再报错。
            if (startedCall)
                await startedCall;
            throw new Error(receipt.detail ?? `run.start ${receipt.status}`);
        }
        // 后台运行：回执是 completed + result.background = true，只表示"已启动"，
        // 结束状态随 run.finished 事件到达。把回执里的 running 当最终状态会漏掉
        // 启动后才发生的失败。
        const background = receipt.status === "accepted" || receipt.result?.background === true;
        if (!background) {
            // 阻塞语义：命令期间发布的事件按约定先于回执送达；回执到手时把它们收齐。
            await client.sync();
            const line = await reportStarted(fromReceipt);
            const run = isRecord(receipt.result?.run) ? receipt.result.run : {};
            const result = receipt.result ?? {};
            return {
                runId: line.runId,
                status: asText(run.status) || line.status,
                pendingRequests: line.pendingRequests,
                ...(typeof run.graphId === "string" ? { graphId: run.graphId } : {}),
                ...(typeof run.revision === "number" ? { revision: run.revision } : {}),
                ...(typeof run.reason === "string" ? { reason: run.reason } : {}),
                ...(typeof result.daemonCount === "number" ? { daemonCount: result.daemonCount } : {}),
                result,
            };
        }
        const ready = await client.waitFor(() => {
            const current = client.finished;
            if (!current || current === before)
                return false;
            if (previousRunId && current.runId === previousRunId)
                return false;
            finished.value = current;
            return true;
        }, timeoutMs);
        const done = finished.value;
        if (!ready || !done)
            throw new Error(`run.start timed out after ${timeoutMs}ms`);
        const line = await reportStarted(fromReceipt ?? { runId: done.runId, status: "running", pendingRequests: [] });
        return {
            runId: done.runId,
            status: done.status,
            pendingRequests: line.pendingRequests,
            // 失败或阻塞的原因随 run.finished 的 payload.reason 到达。
            ...(done.reason ? { reason: done.reason } : {}),
        };
    }
    finally {
        off();
    }
}
/** 把后端快照投影成 `run watch` 的旧形状。 */
export function legacyWatch(snapshot) {
    const run = snapshot.run;
    if (!run)
        throw new Error("no run to watch");
    const frame = renderView({
        panes: snapshot.panes.map((pane) => ({
            id: pane.paneId,
            role: pane.role,
            product: pane.product,
            nodeId: pane.nodeId,
            status: pane.status,
            entries: pane.entries.map((entry) => ({ ...entry })),
            lastProgressAt: pane.lastProgressAt,
            pendingApprovals: pane.pendingApprovals.map((approval) => ({ ...approval })),
            inputEnabled: pane.inputEnabled,
            canSend: pane.capabilities.includes("send"),
            scrollOffset: 0,
            search: "",
            expanded: false,
            runId: pane.runId,
            attemptId: pane.attemptId,
            sessionId: pane.sessionId,
            agentId: pane.agentId,
            source: pane.source,
            attach: pane.attach,
            capabilities: [...pane.capabilities],
            screen: pane.screen,
            manualTakeover: pane.manualTakeover,
            operator: pane.operator,
        })),
        activePaneId: snapshot.panes[0]?.paneId ?? "",
        focus: "transcript",
        revision: snapshot.revision,
        run,
        lastSeq: snapshot.lastSeq,
        unowned: snapshot.requests
            .filter((request) => request.paneId === null && request.status === "pending")
            .map((request) => ({
            ref: request.request,
            title: request.text,
            command: request.command,
            scope: request.scope,
        })),
    }, { columns: 100, rows: 30 });
    const watched = {
        runId: run.runId,
        graphId: run.graphId,
        revision: run.revision,
        status: run.status,
        pendingRequests: snapshot.requests
            .filter((request) => request.status === "pending")
            .map((request) => ({
            request: request.request,
            text: request.text,
            command: request.command,
        })),
        daemonCount: snapshot.project.daemonCount ?? 1,
    };
    if (run.reason)
        watched.reason = run.reason;
    if (run.mode)
        watched.mode = run.mode;
    if (run.daemonInstanceId)
        watched.daemonInstanceId = run.daemonInstanceId;
    if (run.verification)
        watched.verification = run.verification;
    if (run.team)
        watched.team = run.team;
    if (snapshot.panes.length > 0) {
        watched.view = {
            lines: frame.lines.map((line) => line.replace(/\s+$/, "")),
            panes: snapshot.panes.length,
        };
    }
    if (snapshot.delivery) {
        const delivery = {
            pending: asCount(snapshot.delivery.pending),
            deletions: asCount(snapshot.delivery.deletions),
            status: snapshot.delivery.status,
        };
        if (snapshot.delivery.detail)
            delivery.detail = snapshot.delivery.detail;
        watched.delivery = delivery;
    }
    return watched;
}
/**
 * 交互式决定提示：每个待决请求只问一次。
 *
 * 提问前先在本地确认这个请求确实能产生决定命令（种类、能力、完整路由）；
 * 问不出命令的请求不打扰用户。`autoApprove` 时批准与回答都自动给出。
 */
export function createDecisionPrompter(client, prompt, autoApprove = false) {
    const asked = new Set();
    return {
        awaitDecisions: true,
        async drain() {
            // 提问前把已到达的事件收齐：否则会把还没登记的请求漏问，或重复问。
            await client.sync();
            for (const approval of listApprovals(client.view)) {
                const key = requestKey(approval.request);
                if (asked.has(key))
                    continue;
                asked.add(key);
                if (approval.request.kind === "ask") {
                    // 无人值守时不提问：直接给出默认回答。
                    const text = autoApprove
                        ? "继续"
                        : (await prompt(`${approval.title}\n回答：`, "")).trim();
                    if (text) {
                        await client.act({
                            type: "answer",
                            requestRef: approval.request,
                            text,
                        });
                    }
                    continue;
                }
                // 无人值守时一律批准，不提问。
                const approved = autoApprove
                    ? true
                    : /^y(es)?$/i.test((await prompt(`${approval.title}${approval.command ? `\n  命令：${approval.command}` : ""}\n批准这次操作？[y/N]：`, "n")).trim());
                await client.act({
                    type: approved ? "approve" : "reject",
                    requestRef: approval.request,
                });
            }
        },
    };
}
/** 交付决定：只问一次，交给后端命令写回。`autoApprove` 时不提问。 */
export async function decideDelivery(client, runId, prompt, autoApprove = false) {
    const delivery = client.snapshot.delivery;
    if (!delivery || delivery.status !== "pending")
        return null;
    const approved = autoApprove ||
        /^y(es)?$/i.test((await prompt("把改动写回工作目录？[y/N]：", "n")).trim());
    return client.send(approved
        ? { type: "delivery.approve", runId }
        : { type: "delivery.reject", runId });
}
//# sourceMappingURL=cli-shell.js.map