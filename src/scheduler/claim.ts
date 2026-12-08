/**
 * 节点领取与派工结果（T10）。
 *
 * 领取在内存事务中完成：同一节点只有一个新尝试；依赖未完成的节点不释放。
 * 结果必须带非空产物，空交付不算完成。
 */

import type { Assignment } from "../core/contracts.js";
import type { TaskGraph } from "../planning/graph.js";
import {
  chooseConfig,
  makeAssignment,
  type AssignConfig,
} from "./assign.js";

export type NodeRunState = "pending" | "running" | "done" | "failed";

interface NodeState {
  state: NodeRunState;
  attemptId: string | null;
  configId: string | null;
  artifacts: string[];
  evidence: string[];
  emptyDelivery: boolean;
}

interface RunState {
  runId: string;
  graph: TaskGraph;
  configs: AssignConfig[];
  nodes: Map<string, NodeState>;
  attempts: number;
}

export interface DispatchOutcome {
  status: "done" | "failed";
  artifacts: string[];
  evidence?: string[];
  detail?: string;
}

export interface RunSummary {
  runId: string;
  attempts: number;
  nodes: Record<string, { state: NodeRunState; artifacts: string[] }>;
}

const runs = new Map<string, RunState>();

const nodeStates = (graph: TaskGraph): Map<string, NodeState> =>
  new Map(
    graph.nodes.map((node) => [
      node.id,
      {
        state: "pending" as NodeRunState,
        attemptId: null,
        configId: null,
        artifacts: [],
        evidence: [],
        emptyDelivery: false,
      },
    ]),
  );

export function registerRun(
  runId: string,
  graph: TaskGraph,
  configs: AssignConfig[],
): void {
  runs.set(runId, {
    runId,
    graph: JSON.parse(JSON.stringify(graph)) as TaskGraph,
    configs: configs.map((config) => ({ ...config })),
    nodes: nodeStates(graph),
    attempts: 0,
  });
}

const dependenciesDone = (run: RunState, nodeId: string): boolean =>
  run.graph.edges
    .filter((edge) => edge.to === nodeId)
    .every((edge) => run.nodes.get(edge.from)?.state === "done");

export function claimReady(runId: string): Assignment[] {
  const run = runs.get(runId);
  if (!run) return [];
  const assignments: Assignment[] = [];

  for (const node of run.graph.nodes) {
    const state = run.nodes.get(node.id);
    if (!state || state.state !== "pending") continue;
    if (!dependenciesDone(run, node.id)) continue;
    const config = chooseConfig(node, run.configs);
    if (!config) continue;

    run.attempts += 1;
    const attemptId = `att_${runId}_${node.id}_${run.attempts}`;
    state.state = "running";
    state.attemptId = attemptId;
    state.configId = config.configId;
    config.active += 1;
    assignments.push(
      makeAssignment(runId, run.graph.revision, node, config, attemptId),
    );
  }
  return assignments;
}

export function recordDispatch(
  assignment: Assignment,
  outcome: DispatchOutcome,
): void {
  const run = runs.get(assignment.runId);
  if (!run) throw new Error(`unknown run ${assignment.runId}`);
  const state = run.nodes.get(assignment.nodeId);
  if (!state) throw new Error(`unknown node ${assignment.nodeId}`);
  if (state.attemptId !== assignment.attemptId) {
    throw new Error("assignment does not belong to the current attempt");
  }
  const node = run.graph.nodes.find((candidate) => candidate.id === assignment.nodeId);
  state.artifacts = [...outcome.artifacts];
  state.evidence = [...(outcome.evidence ?? [])];
  state.emptyDelivery =
    outcome.status === "done" &&
    Boolean(node && node.outputs.length > 0) &&
    outcome.artifacts.length === 0;
  state.state =
    outcome.status === "done" && !state.emptyDelivery ? "done" : "failed";
  const config = run.configs.find(
    (candidate) => candidate.configId === assignment.configId,
  );
  if (config) config.active = Math.max(0, config.active - 1);
}

export function isRoundComplete(runId: string): boolean {
  const run = runs.get(runId);
  if (!run) return false;
  if ([...run.nodes.values()].some((state) => state.state !== "done")) {
    return false;
  }
  if ([...run.nodes.values()].some((state) => state.emptyDelivery)) {
    return false;
  }
  for (const evidence of run.graph.finalAcceptance.requiredEvidence) {
    const dot = evidence.indexOf(".");
    if (dot <= 0) return false;
    const nodeId = evidence.slice(0, dot);
    const artifact = evidence.slice(dot + 1);
    const state = run.nodes.get(nodeId);
    if (!state?.artifacts.includes(artifact)) return false;
  }
  if (run.graph.delegation.mode === "required") {
    for (const workerId of run.graph.delegation.workerNodes) {
      const state = run.nodes.get(workerId);
      if (!state || state.state !== "done" || state.artifacts.length === 0) {
        return false;
      }
    }
  }
  return true;
}

export function runSummary(runId: string): RunSummary | null {
  const run = runs.get(runId);
  if (!run) return null;
  return {
    runId,
    attempts: run.attempts,
    nodes: Object.fromEntries(
      [...run.nodes.entries()].map(([nodeId, state]) => [
        nodeId,
        { state: state.state, artifacts: [...state.artifacts] },
      ]),
    ),
  };
}

/** 仅测试使用：清空内存调度状态。 */
export function resetScheduler(): void {
  runs.clear();
}
