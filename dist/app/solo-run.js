/**
 * 单会话运行（T14 → 首条任务闭环）。
 *
 * 按用户选定的 Agent 启动一次真实会话：复制尝试副本、套用写围栏、
 * 发送节点指令，把事件归并成同屏条目，权限请求交给管理区决定。
 *
 * 只做一件事：让用户看到“任务真的在某个 Agent 里跑起来”。产物交付
 * 仍走 T19/T21，本模块不直接改用户目录。
 */
import { cp, mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { acpPort } from "../adapters/acp.js";
import { codexPort } from "../adapters/codex.js";
import { commandPort } from "../adapters/command.js";
import { prepareAttemptWorkspace } from "../host/member-session.js";
import { createViewState, reduceView, renderView, } from "../ui/transcript.js";
import { previewSoloChanges } from "../workspace/solo-delivery.js";
import { fenceAttemptWorkspace } from "./team-run.js";
const now = () => new Date().toISOString();
const normalizeRel = (value) => value
    .split(String.fromCharCode(92))
    .join("/")
    .replace(/^\.\/+/, "")
    .replace(/\/+$/, "");
/** 相对路径是否落在任一写范围内。 */
const withinScopes = (relative, scopes) => {
    if (scopes.some((scope) => normalizeRel(scope) === "." || scope === ".")) {
        return true;
    }
    const target = normalizeRel(relative);
    return scopes.some((scope) => {
        const base = normalizeRel(scope);
        if (!base || base === ".")
            return true;
        return target === base || target.startsWith(`${base}/`);
    });
};
/** 从工具的原始输入里提取文件路径（edit/write/patch 都带上）。 */
const toolPaths = (toolCall) => {
    const out = [];
    const visit = (value, depth) => {
        if (depth > 4 || value === null || typeof value !== "object")
            return;
        if (Array.isArray(value)) {
            for (const item of value)
                visit(item, depth + 1);
            return;
        }
        for (const [key, child] of Object.entries(value)) {
            if (typeof child === "string" &&
                ["filePath", "file_path", "path", "target", "targetPath"].includes(key) &&
                /[\\/]/.test(child)) {
                out.push(child);
            }
            else {
                visit(child, depth + 1);
            }
        }
    };
    visit(toolCall, 0);
    return [...new Set(out)];
};
const configFor = (agent) => ({
    id: `cfg_${agent.candidateId}`,
    candidateId: agent.candidateId,
    executable: agent.executable,
    argv: agent.argv,
    cwd: null,
    profile: agent.profile,
    version: agent.version,
    identityHash: agent.identityHash,
    transport: agent.transport,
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
const portFor = (config, factory) => factory?.(config) ??
    (config.transport === "acp"
        ? acpPort(config)
        : config.transport === "app-server"
            ? codexPort(config)
            : commandPort(config));
/** 复制项目到运行目录，跳过应用数据与运行目录本身。 */
async function copyBase(source, target, excluded) {
    await mkdir(target, { recursive: true });
    await cp(source, target, {
        recursive: true,
        force: true,
        filter: (entry) => {
            const resolved = path.resolve(entry);
            return !excluded.some((skip) => resolved === skip || resolved.startsWith(`${skip}${path.sep}`));
        },
    });
}
export async function runSoloAgent(options) {
    const timeoutMs = options.timeoutMs ?? 180_000;
    const baseRoot = path.join(options.runRoot, "base");
    // prepareAttemptWorkspace 自己会追加 `attempts/<id>`；这里传运行根，
    // 避免出现 attempts/attempts 两层。
    const attemptRoot = options.runRoot;
    const excluded = [path.resolve(options.root, ".boss"), path.resolve(options.runRoot)];
    const insideRoot = (candidate) => {
        const relative = path.relative(path.resolve(options.root), path.resolve(candidate));
        return relative === "" || (!relative.startsWith("..") && !path.isAbsolute(relative));
    };
    if (insideRoot(options.runRoot)) {
        throw new Error(`run root must be outside the project: ${options.runRoot}`);
    }
    await copyBase(options.root, baseRoot, excluded);
    for (const seed of options.seedFiles ?? []) {
        const target = path.join(baseRoot, seed.relativePath);
        await mkdir(path.dirname(target), { recursive: true });
        await cp(seed.sourcePath, target, { force: true });
    }
    const attemptId = "att_solo";
    const readOnlyScope = (options.writeScopes ?? ["."]).length === 0;
    const prepared = await prepareAttemptWorkspace({
        baseRoot,
        attemptRoot,
        assignment: {
            runId: path.basename(options.runRoot),
            revision: 1,
            nodeId: options.nodeId,
            attemptId,
            configId: `cfg_${options.agent.candidateId}`,
            role: options.role,
            inputArtifactIds: [],
            permissionProfile: readOnlyScope ? "readonly" : "workspace-write",
            readScopes: options.readScopes ?? ["."],
            writeScopes: options.writeScopes ?? ["."],
            approvalOperations: [],
            tempDir: "tmp/solo",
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
    const sessionId = "sess_solo";
    const route = {
        projectId: "proj_solo",
        runId: path.basename(options.runRoot),
        revision: 1,
        nodeId: options.nodeId,
        attemptId,
        sessionId,
    };
    const pane = {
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
    const entries = (text, kind = "message", source = "member") => {
        view = reduceView(view, { type: kind, paneId: pane.id, text, time: now(), source });
        options.onView?.(view);
    };
    const setStatus = (status) => {
        view = reduceView(view, {
            type: "summary",
            paneId: pane.id,
            text: `状态：${status}`,
            time: now(),
            source: "host",
            progress: false,
        });
        view.panes[0].status = status;
        options.onView?.(view);
    };
    let denials = 0;
    let session;
    const startContext = {
        plan: { graphId: "tg_solo", revision: 1, hash: "hash-solo" },
        route,
        config,
        cwd: prepared.workspace,
        permissionProfile: "workspace-write",
        authorizedRoots: [prepared.workspace],
        // 供应商围栏负责进程边界，BOSS 不声称宿主已验证。
        scopeProof: null,
    };
    const transient = /JSON-RPC connection closed|Internal service failure|did not finish activating/i;
    try {
        try {
            session = await port.start(startContext);
        }
        catch (error) {
            // OpenCode 连续拉起会话时插件激活偶发失败：等一会再试一次。
            if (!transient.test(String(error)))
                throw error;
            entries(`启动失败，重试一次：${String(error)}`, "result", "host");
            await new Promise((resolve) => setTimeout(resolve, 6_000));
            session = await port.start(startContext);
        }
    }
    catch (error) {
        entries(`启动失败：${String(error)}`, "result", "host");
        return {
            status: "failed",
            reason: `agent failed to start: ${String(error)}`,
            finalText: "",
            entries: view.panes[0].entries.length,
            pending: [],
            denials,
            workspace: prepared.workspace,
            scopeViolations: [],
            fenceEvidence,
            view,
        };
    }
    const pending = [];
    let finalText = "";
    let sendOutcome = null;
    const sending = port
        .send(session, {
        kind: "message",
        sessionId,
        text: `${options.goal}\n\n${options.instruction}`,
    })
        .then(() => "done")
        .catch((error) => ({ error: String(error) }));
    void sending.then((value) => {
        sendOutcome = value;
    });
    const iterator = port.events(session)[Symbol.asyncIterator]();
    const deadline = Date.now() + timeoutMs;
    let collectedFinal = null;
    // 只保留一个未决的 next()：超时轮询若每次都新建 next()，被放弃的那个
    // 仍会抢走下一件事，正文就丢了。
    let pendingNext = null;
    const takeNext = () => {
        if (!pendingNext)
            pendingNext = iterator.next();
        return pendingNext;
    };
    try {
        while (Date.now() < deadline) {
            // 回合结束后队列里仍可能压着正文分片：给它一段安静窗口再收尾，
            // 不能因为 send 已返回就立刻跳出。
            const idleMs = sendOutcome ? 1_500 : 250;
            const next = await Promise.race([
                takeNext(),
                new Promise((resolve) => setTimeout(() => resolve(null), idleMs)),
            ]);
            if (next === null) {
                // 只在“已经等满安静窗口”时收尾；send 返回早于事件时不能立刻跳出。
                if (sendOutcome && idleMs >= 1_500)
                    break;
                continue;
            }
            pendingNext = null; // 已消费，下一次重新取
            if (next.done)
                break;
            const event = next.value;
            if (event.kind === "message.delta") {
                const text = String(event.payload.text ?? "");
                if (text) {
                    finalText += text;
                    entries(text);
                }
            }
            else if (event.kind === "tool.update") {
                const update = (event.payload.update ?? {});
                entries(JSON.stringify(update).slice(0, 400), "tool");
            }
            else if (event.kind === "permission.request") {
                const request = event.payload.requestRef;
                const toolCall = (event.payload.toolCall ?? {});
                const text = typeof toolCall.title === "string" && toolCall.title
                    ? String(toolCall.title)
                    : "成员请求执行一次操作";
                const rawInput = (toolCall.rawInput ?? {});
                const command = typeof rawInput.command === "string" ? rawInput.command : null;
                // 写范围之外的请求由宿主直接拒绝，不占用户的审批。
                const scopes = options.writeScopes ?? ["."];
                const outside = toolPaths(event.payload.toolCall)
                    .map((target) => path.isAbsolute(target)
                    ? path.relative(prepared.workspace, target)
                    : target)
                    .filter((relative) => {
                    if (relative === "" || relative === ".")
                        return false;
                    if (relative.startsWith("..") || path.isAbsolute(relative))
                        return true;
                    return !withinScopes(relative, scopes);
                });
                if (outside.length > 0) {
                    denials += 1;
                    view = reduceView(view, {
                        type: "scope.denied",
                        paneId: pane.id,
                        nativeId: request.nativeId,
                        operation: "edit",
                        target: outside.join(", "),
                        reason: "outside the node's write scope",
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
                const pendingItem = { request, text, command };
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
                const decision = await options.decide(pendingItem);
                await port.send(session, {
                    kind: "decision",
                    sessionId,
                    request,
                    decision,
                });
                // 已决定的不再算待答。
                const index = pending.indexOf(pendingItem);
                if (index >= 0)
                    pending.splice(index, 1);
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
                new Promise((resolve) => setTimeout(() => resolve(null), 1000)),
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
    }
    finally {
        try {
            await port.stop(session);
        }
        catch {
            // 停止失败不改变结果判定；会话记录保留。
        }
    }
    const outcome = sendOutcome ?? (await sending);
    const text = collectedFinal ?? finalText;
    if (outcome !== "done") {
        entries(`回合失败：${outcome.error}`, "result", "host");
        setStatus("done");
        return {
            status: "failed",
            reason: `turn failed: ${outcome.error}`,
            finalText: text,
            entries: view.panes[0].entries.length,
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
    const scopeViolations = [];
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
            entries: view.panes[0].entries.length,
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
        entries: view.panes[0].entries.length,
        pending,
        denials,
        workspace: prepared.workspace,
        scopeViolations: [],
        fenceEvidence,
        view,
    };
}
/** 把同屏视图渲染成文本行，供 CLI 输出。 */
export function renderSoloView(view, size = { columns: 100, rows: 30 }) {
    return renderView(view, size).lines.map((line) => line.replace(/\s+$/, ""));
}
/** 追加一条许可决定；每次 `run decide` 只对应一次请求。 */
export async function appendSoloDecision(file, decision) {
    await mkdir(path.dirname(file), { recursive: true });
    let current = {};
    try {
        current = JSON.parse(await readFile(file, "utf8"));
    }
    catch {
        // 首次决定。
    }
    const queue = Array.isArray(current.permitQueue) ? current.permitQueue : [];
    await writeFile(file, `${JSON.stringify({ ...current, permitQueue: [...queue, decision], updatedAt: new Date().toISOString() }, null, 2)}\n`, "utf8");
    return file;
}
/**
 * 取一次许可决定。
 *
 * 每批准一次只消费一条：同一次运行里的第二个权限请求必须再经用户决定，
 * 不能沿用上一次的答案。决定以队列形式记录在决定文件里。
 */
export async function waitForSoloDecision(file, timeoutMs) {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
        try {
            const value = JSON.parse(await readFile(file, "utf8"));
            const queue = Array.isArray(value.permitQueue) ? [...value.permitQueue] : [];
            const decision = queue.shift();
            if (decision === "approve" || decision === "deny") {
                // 消费掉这一条，后续请求不会复用。
                await writeFile(file, `${JSON.stringify({ ...value, permitQueue: queue }, null, 2)}\n`, "utf8");
                return decision;
            }
        }
        catch {
            // 文件尚未写入；继续等。
        }
        await new Promise((resolve) => setTimeout(resolve, 200));
    }
    throw new Error("permission decision timed out");
}
/** 把视图快照写入运行目录，供 `run watch` 重开。 */
export async function saveSoloView(runRoot, view) {
    await mkdir(runRoot, { recursive: true });
    await writeFile(path.join(runRoot, "view.json"), `${JSON.stringify(view, null, 2)}\n`, "utf8");
}
//# sourceMappingURL=solo-run.js.map