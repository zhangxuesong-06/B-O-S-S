import assert from "node:assert/strict";
import test from "node:test";
import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import path from "node:path";

import { testTmpRoot } from "./tmp-root.mjs";
import { createService } from "../dist/backend/service.js";
import { createTask, confirmTask } from "../dist/cli/tasks.js";
import { loadProjectState, saveProjectState } from "../dist/cli/settings.js";
import { assertBackendSnapshot } from "../dist/backend/contracts.js";

test("service_launches_and_stops_managed_native_tui_without_leaking_env", async () => {
  const dir = await mkdtemp(path.join(testTmpRoot(), "boss-p0-native-"));
  try {
    const root = path.join(dir, "project");
    const dataDir = path.join(dir, "data");
    await mkdir(root, { recursive: true });
    await writeFile(path.join(root, "readme.md"), "# demo\n", "utf8");
    const state = await loadProjectState(root, dataDir);
    const task = await createTask(state, "single-edit", "回答 OK");
    await confirmTask(state, task.graphId, 1);
    const agent = {
      candidateId: "cand_p0_native",
      product: "OpenCode",
      executable: "C:/fixture/opencode-cli.exe",
      argv: ["acp"],
      transport: "acp",
      version: "2.5.1",
      profile: "default",
      identityHash: "hash_p0_native",
      selectedAt: new Date().toISOString(),
    };
    state.agent = agent;
    await saveProjectState(state);

    const created = [];
    const stopped = [];
    const records = [];
    const sessions = [];
    let nextId = 0;
    const fakeHost = {
      async create(spec) {
        created.push({ ...spec, env: spec.env ? { ...spec.env } : undefined });
        const id = spec.sessionId;
        const now = new Date().toISOString();
        records.push({
          paneId: spec.paneId,
          sessionId: id,
          route: { ...spec.route },
          configId: spec.configId,
          product: spec.product,
          role: spec.role ?? "terminal",
          columns: spec.columns,
          rows: spec.rows,
          attach: "observing",
          attachState: "observe",
          leasedBy: null,
          manualTakeover: false,
          screen: {
            columns: spec.columns,
            rows: spec.rows,
            lines: ["native tui"],
            alternateScreen: false,
          },
          alive: true,
        });
        sessions.push({
          sessionId: id,
          route: { ...spec.route },
          configId: spec.configId,
          columns: spec.columns,
          rows: spec.rows,
          attachState: "observe",
          leasedBy: null,
        });
        nextId += 1;
        return {
          sessionId: id,
          route: { ...spec.route },
          configId: spec.configId,
          connectionEpoch: 1,
          attachState: "observe",
          leasedBy: null,
          alive: true,
          columns: spec.columns,
          rows: spec.rows,
          createdAt: now,
        };
      },
      async stop(sessionId) {
        stopped.push(sessionId);
        const record = records.find((item) => item.sessionId === sessionId);
        if (record) record.alive = false;
        return {
          sessionId,
          exitCode: 0,
          signal: null,
          stoppedAt: new Date().toISOString(),
          evidence: ["fake-stop"],
          exited: true,
        };
      },
      panes: () => records,
      sessions: () => sessions,
      leases: () => [],
      inputLog: () => [],
      stopReports: () => [],
      async readScreen(sessionId) {
        return records.find((item) => item.sessionId === sessionId)?.screen ?? null;
      },
      async writeInput() {
        throw new Error("not used");
      },
      async resize(sessionId, columns, rows) {
        return { sessionId, columns, rows };
      },
      async attach() {
        throw new Error("not used");
      },
      async detach() {
        throw new Error("not used");
      },
      async takeover() {
        throw new Error("not used");
      },
      async release() {
        throw new Error("not used");
      },
    };
    const portFactory = () => ({
      async probe() {
        return { configId: "cfg_p0_native", capabilities: {} };
      },
      async start(context) {
        return {
          sessionId: context.route.sessionId,
          route: context.route,
          configId: "cfg_p0_native",
          connectionEpoch: 1,
          nativeSessionId: "ses_native_123",
          state: "running",
          nativeAttach: {
            executable: "C:/fixture/opencode-cli.exe",
            argv: ["--server", "http://127.0.0.1:4999", "--session", "ses_native_123"],
            cwd: context.cwd,
            env: { OPENCODE_PASSWORD: "native-secret-value" },
            product: "OpenCode",
          },
        };
      },
      async send(_session, input) {
        if (input.kind === "message") {
          return { state: "delivered", request: null, deliveryId: "d", sentAt: new Date().toISOString() };
        }
        return { state: "delivered", request: null, deliveryId: "d", sentAt: new Date().toISOString() };
      },
      events(session) {
        return (async function* events() {
          yield {
            eventId: "ev_native_done",
            channel: { kind: "attempt", route: session.route },
            time: new Date().toISOString(),
            origin: "member",
            kind: "message.delta",
            payload: { text: "NATIVE-OK" },
          };
        })();
      },
      async cancel() {
        return { state: "delivered", request: null, deliveryId: "d", sentAt: new Date().toISOString() };
      },
      async resume(context) {
        return this.start(context);
      },
      async stop() {
        return { state: "stopped", exitCode: 0, signal: null, descendantStops: [], evidence: ["fake"], stoppedAt: new Date().toISOString() };
      },
      async collect(session) {
        return { attemptId: session.route.attemptId, exitCode: 0, finalText: "NATIVE-OK", artifacts: [], verification: [], completedAt: new Date().toISOString() };
      },
    });
    const service = createService({
      root,
      dataDir,
      terminalHost: fakeHost,
      runPortFactory: portFactory,
      permissionProbe: async () => ({ ok: true, reason: "seeded" }),
    });
    const projectId = (await service.snapshot()).projectId;
    const started = await service.submit({
      commandId: "p0_native_start",
      type: "run.start",
      projectId,
      payload: { graphId: task.graphId, baseFrom: null },
    });
    assert.equal(started.status, "completed", started.detail ?? "");
    await service.drain();

    assert.equal(created.length, 1, "native TUI must be launched through the terminal host");
    assert.deepEqual(created[0].argv, ["--server", "http://127.0.0.1:4999", "--session", "ses_native_123"]);
    assert.equal(created[0].env.OPENCODE_PASSWORD, "native-secret-value");
    assert.deepEqual(stopped, ["sess_edit_1_native"]);
    assert.equal(records[0].alive, false);
    assert.equal(records[0].paneId, "pane_edit_native");

    const snapshot = assertBackendSnapshot(
      await service.snapshot({ runId: started.result.runId }),
    );
    assert.ok(snapshot.panes.some((pane) => pane.source === "terminal"));
    const serialized = JSON.stringify(snapshot);
    assert.equal(serialized.includes("native-secret-value"), false);
    assert.equal(serialized.includes("nativeAttach"), false);
    // terminals.json 也不包含 env/凭据（由宿主持久化格式保证）。
    const stateText = await readFile(path.join(dataDir, "project.json"), "utf8");
    assert.equal(stateText.includes("native-secret-value"), false);
    service.close();
    await service.drain();
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("server_transport_switches_select_the_route_a_adapters", async () => {
  const { configFor, portFor } = await import("../dist/app/solo-run.js");
  const previousOc = process.env.BOSS_OPENCODE_TRANSPORT;
  const previousCx = process.env.BOSS_CODEX_TRANSPORT;
  process.env.BOSS_OPENCODE_TRANSPORT = "server";
  process.env.BOSS_CODEX_TRANSPORT = "server";
  try {
    const base = {
      candidateId: "cand_route",
      executable: process.execPath,
      argv: ["acp"],
      version: "test",
      profile: "default",
      identityHash: "hash_route",
      selectedAt: new Date().toISOString(),
    };
    const oc = configFor({ ...base, product: "OpenCode", transport: "acp" });
    assert.equal(oc.transport, "opencode-server");
    assert.equal(portFor(oc).constructor.name, "OpenCodeServerPort");
    const cx = configFor({ ...base, product: "Codex", transport: "app-server", argv: ["app-server"] });
    assert.equal(cx.transport, "codex-server");
    assert.equal(portFor(cx).constructor.name, "CodexServerPort");
  } finally {
    if (previousOc === undefined) delete process.env.BOSS_OPENCODE_TRANSPORT;
    else process.env.BOSS_OPENCODE_TRANSPORT = previousOc;
    if (previousCx === undefined) delete process.env.BOSS_CODEX_TRANSPORT;
    else process.env.BOSS_CODEX_TRANSPORT = previousCx;
  }
});
