/**
 * 能力证据（P0-2）：持久化、按身份重评估、createService 默认加载，以及受控
 * 许可往返探测（一次性拒绝）。
 */

import assert from "node:assert/strict";
import test from "node:test";

import { mkdtemp, mkdir, readFile, rm } from "node:fs/promises";
import path from "node:path";

import { testTmpRoot } from "./tmp-root.mjs";
import { configFor } from "../dist/app/solo-run.js";
import {
  capabilityEvidencePath,
  loadCapabilityAssessments,
  recordCapabilityEvidence,
} from "../dist/backend/capability-evidence.js";
import { probePermissionNative } from "../dist/app/capability-probe.js";
import { createService } from "../dist/backend/service.js";
import { saveProjectState } from "../dist/cli/settings.js";
import { requestKey } from "../dist/core/validate.js";

const now = () => "2026-12-15T10:00:00.000Z";

const agent = (overrides = {}) => ({
  candidateId: "cand_x",
  product: "OpenCode",
  executable: process.execPath,
  argv: [],
  transport: "acp",
  version: "2.5.1",
  profile: "default",
  identityHash: "sha256:abc",
  selectedAt: now(),
  ...overrides,
});

const evidenceFor = (config) => ({
  configId: config.id,
  source: "live",
  version: config.version,
  profile: config.profile,
  checkedAt: now(),
  identityHash: config.identityHash,
  capabilities: {
    "permission.native": { state: "verified", detail: "test round trip" },
  },
});

test("capability_evidence_is_persisted_and_reassessed_against_the_config_identity", async () => {
  const dir = await mkdtemp(path.join(testTmpRoot(), "boss-cap-"));
  try {
    const dataDir = path.join(dir, "data");
    const selected = agent();
    const config = configFor(selected);
    const assessment = await recordCapabilityEvidence(
      dataDir,
      config,
      evidenceFor(config),
      "OpenCode",
    );
    assert.equal(assessment.capabilities["permission.native"].state, "verified");
    const parsed = JSON.parse(await readFile(capabilityEvidencePath(dataDir), "utf8"));
    assert.equal(parsed.version, 1);
    assert.equal(parsed.records[config.id].version, "2.5.1");

    const stateFor = (current) => ({ agent: current, leadAgent: null, dataDir });
    const loaded = await loadCapabilityAssessments(stateFor(selected));
    assert.equal(loaded.length, 1);
    assert.equal(loaded[0].capabilities["permission.native"].state, "verified");

    // 同路径换了可执行文件（指纹变）→ 重评估降级 unknown，不能沿用旧证据。
    const replaced = await loadCapabilityAssessments(
      stateFor(agent({ identityHash: "sha256:different" })),
    );
    assert.equal(replaced[0].capabilities["permission.native"].state, "unknown");

    // 版本变化同理。
    const upgraded = await loadCapabilityAssessments(
      stateFor(agent({ version: "2.6.0" })),
    );
    assert.equal(upgraded[0].capabilities["permission.native"].state, "unknown");
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("create_service_loads_persisted_evidence_by_default", async () => {
  const dir = await mkdtemp(path.join(testTmpRoot(), "boss-cap-svc-"));
  try {
    const root = path.join(dir, "proj");
    await mkdir(root, { recursive: true });
    const dataDir = path.join(dir, "data");
    const selected = agent();
    await saveProjectState({
      version: 1,
      projectId: "proj_t",
      root,
      dataDir,
      settings: { filePolicy: "auto", delegation: "auto", memberInput: false, concurrency: 2 },
      daemon: { instanceId: "d", createdAt: now() },
      graphs: {},
      runs: {},
      agent: selected,
    });
    const config = configFor(selected);
    await recordCapabilityEvidence(dataDir, config, evidenceFor(config), "OpenCode");

    const service = createService({ root, dataDir });
    const snapshot = await service.snapshot();
    const found = snapshot.configs.find((item) => item.configId === config.id);
    assert.ok(found, "the stored policy evidence must reach snapshot.configs");
    assert.equal(found.capabilities["permission.native"].state, "verified");
    service.close();
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

const fakePermissionPort = ({ emitRequest = true } = {}) => {
  const sent = [];
  const queue = [];
  let waiter = null;
  const push = (value) => {
    if (waiter) {
      const resolve = waiter;
      waiter = null;
      resolve({ value, done: false });
    } else {
      queue.push(value);
    }
  };
  const close = () => {
    if (waiter) {
      const resolve = waiter;
      waiter = null;
      resolve({ value: undefined, done: true });
    }
  };
  const route = {
    projectId: "proj_probe",
    runId: "run_probe",
    revision: 1,
    nodeId: "probe",
    attemptId: "att_probe_1",
    sessionId: "sess_probe_1",
  };
  const session = { sessionId: "sess_probe_1", route, connectionEpoch: 1, state: "running", nativeSessionId: "n1" };
  const port = {
    sent,
    async probe() {
      return { configId: "cfg_probe", capabilities: {} };
    },
    async start() {
      return session;
    },
    async send(_session, input) {
      sent.push(input);
      if (input.kind === "message" && emitRequest) {
        const request = { ...route, kind: "permit", connectionEpoch: 1, nativeId: "41" };
        setTimeout(() => {
          push({
            eventId: "e1",
            channel: { kind: "attempt", route },
            time: now(),
            kind: "permission.request",
            payload: {
              requestRef: request,
              toolCall: { title: "修改 probe.txt" },
              options: [
                { optionId: "allow_always", kind: "allow_always" },
                { optionId: "allow_once", kind: "allow_once" },
                { optionId: "reject_always", kind: "reject_always" },
                { optionId: "reject_once", kind: "reject_once" },
              ],
            },
          });
        }, 5);
      }
      if (input.kind === "decision") setTimeout(close, 5);
      return {
        state: "delivered",
        request: input.kind === "decision" ? input.request : null,
        deliveryId: "d1",
        sentAt: now(),
      };
    },
    events() {
      return {
        [Symbol.asyncIterator]() {
          return {
            next() {
              if (queue.length > 0) return Promise.resolve({ value: queue.shift(), done: false });
              return new Promise((resolve) => {
                waiter = resolve;
              });
            },
            return() {
              return Promise.resolve({ value: undefined, done: true });
            },
          };
        },
      };
    },
    async cancel() {
      return { state: "delivered", request: null, deliveryId: "d2", sentAt: now() };
    },
    async resume() {
      return session;
    },
    async stop() {
      close();
      return {
        state: "stopped",
        exitCode: 0,
        signal: null,
        descendantStops: [],
        evidence: ["fake"],
        stoppedAt: now(),
      };
    },
    async collect() {
      return { attemptId: "att_probe_1", exitCode: 0, finalText: "", artifacts: [], verification: [], completedAt: now() };
    },
  };
  return port;
};

test("a_controlled_permission_round_trip_yields_verified_evidence_and_denies_once", async () => {
  const dir = await mkdtemp(path.join(testTmpRoot(), "boss-cap-probe-"));
  try {
    const port = fakePermissionPort();
    const result = await probePermissionNative({
      agent: agent(),
      dataDir: dir,
      portFactory: () => port,
      now,
      timeoutMs: 2_000,
    });
    assert.equal(result.ok, true, result.reason ?? "");
    assert.equal(result.evidence.source, "live");
    assert.equal(result.evidence.capabilities["permission.native"].state, "verified");
    const decision = port.sent.find((input) => input.kind === "decision");
    assert.ok(decision, "the probe must send a decision back to the native call");
    assert.equal(decision.decision, "deny");
    assert.equal(decision.request.nativeId, "41");
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("a_probe_that_sees_no_permission_request_fails_honestly", async () => {
  const dir = await mkdtemp(path.join(testTmpRoot(), "boss-cap-probe2-"));
  try {
    const port = fakePermissionPort({ emitRequest: false });
    const result = await probePermissionNative({
      agent: agent(),
      dataDir: dir,
      portFactory: () => port,
      now,
      timeoutMs: 300,
    });
    assert.equal(result.ok, false);
    assert.match(result.reason ?? "", /no native permission request/);
    assert.equal(result.evidence, undefined);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
