/**
 * 任务关系与跳转（T13；Task 6 关系视图）。
 *
 * `buildRelationships` 是按窗格跳转的旧入口；`buildNodeRelationships` 与
 * `renderRelationships` 直接消费后端快照，展示 Lead、成员节点、依赖、尝试
 * 与产物。关系视图只读，不产生命令。
 */

import type { BackendSnapshot, NodeSnapshot } from "../frontend/contracts.js";
import type { TaskGraph } from "../planning/graph.js";
import type { ViewState } from "./transcript.js";

export interface RelationshipView {
  fromNode: string;
  toNode: string;
  label: string;
  jumpPaneId: string | null;
}

export function buildRelationships(
  graph: TaskGraph,
  state: ViewState,
): RelationshipView[] {
  const paneByNode = new Map(
    state.panes.map((pane) => [pane.nodeId, pane.id]),
  );
  return graph.edges.map((edge) => ({
    fromNode: edge.from,
    toNode: edge.to,
    label: edge.kind === "depends_on" ? "等待上游" : "提供产物",
    jumpPaneId: paneByNode.get(edge.from) ?? null,
  }));
}

export interface NodeRelationship {
  nodeId: string;
  title: string;
  role: string;
  status: string;
  dependsOn: string[];
  providesTo: string[];
  attemptIds: string[];
  artifactIds: string[];
  paneIds: string[];
  readScopes: string[];
  writeScopes: string[];
}

export function buildNodeRelationships(
  snapshot: BackendSnapshot,
): NodeRelationship[] {
  const edges = snapshot.graph?.edges ?? [];
  return snapshot.nodes.map((node: NodeSnapshot) => ({
    nodeId: node.nodeId,
    title: node.title,
    role: node.role,
    status: node.status,
    // 节点自带依赖时以它为准；否则从图的 depends_on 边推导。
    dependsOn:
      node.dependsOn.length > 0
        ? [...node.dependsOn]
        : edges
            .filter((edge) => edge.kind === "depends_on" && edge.to === node.nodeId)
            .map((edge) => edge.from),
    providesTo: edges
      .filter((edge) => edge.kind === "provides" && edge.from === node.nodeId)
      .map((edge) => edge.to),
    attemptIds: [...node.attemptIds],
    artifactIds: [...node.artifactIds],
    paneIds: [...node.paneIds],
    readScopes: [...node.readScopes],
    writeScopes: [...node.writeScopes],
  }));
}

const describeAgent = (
  agent: BackendSnapshot["agents"]["member"],
): string => {
  if (!agent) return "未选择";
  const model = agent.model ? ` · ${agent.model}` : "";
  return `${agent.product}${agent.version ? ` ${agent.version}` : ""}${model}（${agent.agentId}）`;
};

export function renderRelationships(snapshot: BackendSnapshot): string[] {
  const graph = snapshot.graph;
  const nodes = buildNodeRelationships(snapshot);
  const artifactPath = new Map(
    snapshot.artifacts.map((artifact) => [artifact.artifactId, artifact.path]),
  );
  const lines: string[] = [];
  lines.push(
    graph
      ? `任务图 ${graph.graphId} · 版本 ${graph.revision} · ${graph.state}`
      : "任务图：暂无",
  );
  if (graph) lines.push(`目标：${graph.objective}`);
  lines.push(`Lead：${describeAgent(snapshot.agents.lead)}`);
  lines.push(`成员：${describeAgent(snapshot.agents.member)}`);
  lines.push("节点：");
  for (const node of nodes) {
    const scope =
      node.writeScopes.length > 0
        ? `可写 ${node.writeScopes.join("、")}`
        : "只读";
    lines.push(
      `  ${node.nodeId} · ${node.title} · ${node.role} · ${node.status} · ${scope}`,
    );
    const artifacts = node.artifactIds
      .map((id) => artifactPath.get(id) ?? id)
      .join("、");
    lines.push(
      `    依赖：${node.dependsOn.join("、") || "无"}  尝试：${node.attemptIds.join("、") || "无"}  产物：${artifacts || "无"}`,
    );
  }
  lines.push("关系：");
  for (const edge of graph?.edges ?? []) {
    lines.push(
      `  ${edge.from} → ${edge.to}（${edge.kind === "depends_on" ? "等待上游" : "提供产物"}）`,
    );
  }
  return lines;
}
