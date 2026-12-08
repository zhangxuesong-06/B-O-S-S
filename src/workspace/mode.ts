/**
 * 文件管理方式提案（T18）。
 *
 * 判定顺序：本轮明确要求 → 项目偏好 → 本次交付实际需要。分工人数不构成
 * 建仓理由；Git 状态无法核实时不自动建仓。
 */

import type { WorkspaceFacts } from "../core/contracts.js";

export type Deliverable =
  | "answer"
  | "sources"
  | "files"
  | "patch"
  | "project-history"
  | "published-branch";

export interface WorkspaceIntent {
  activity: "retrieve" | "answer" | "small-change" | "implement" | "publish";
  deliverables: Deliverable[];
  requiresHistory?: boolean;
  requiresPush?: boolean;
  overlappingWrites?: boolean;
  /** 只用于解释理由，不参与是否建仓的判断。 */
  memberCount?: number;
  fileManagement?: "auto" | "files" | "git";
}

export interface ModePreferences {
  filePolicy: "auto" | "files" | "git";
  projectHistory?: "ask" | "prefer" | "deny";
}

export type WorkspaceMode = "files" | "git-worktree" | "init-project" | "blocked";

export interface ModeProposal {
  mode: WorkspaceMode;
  reasons: string[];
  requiresConfirmation: boolean;
  actions: string[];
  authorizedRoots: string[];
}

const wantsGit = (intent: WorkspaceIntent): boolean =>
  intent.fileManagement === "git" ||
  Boolean(intent.requiresHistory) ||
  Boolean(intent.requiresPush) ||
  intent.deliverables.includes("project-history") ||
  intent.deliverables.includes("published-branch");

const readOnlyActivity = (intent: WorkspaceIntent): boolean =>
  intent.activity === "retrieve" || intent.activity === "answer";

export function chooseMode(
  facts: WorkspaceFacts,
  intent: WorkspaceIntent,
  preferences: ModePreferences,
): ModeProposal {
  const reasons: string[] = [];
  if ((intent.memberCount ?? 1) > 1) {
    reasons.push("分工人数不改变文件管理方式");
  }

  // 已有仓库的写尝试必须隔离；普通目录是否建仓只看本轮 Git 要求、
  // 重叠写入或项目偏好，不能因为“要写”就一律建仓。
  const writeActivity =
    intent.activity === "small-change" ||
    intent.activity === "implement" ||
    intent.activity === "publish" ||
    intent.deliverables.includes("patch") ||
    Boolean(intent.overlappingWrites);
  const repoIsolation = Boolean(facts.git) && writeActivity;
  const requiresGitFeatures =
    wantsGit(intent) ||
    Boolean(intent.overlappingWrites) ||
    preferences.filePolicy === "git";
  const gitNeeded = repoIsolation || requiresGitFeatures;
  const explicitFiles = intent.fileManagement === "files";

  if (
    explicitFiles ||
    (readOnlyActivity(intent) &&
      !wantsGit(intent) &&
      preferences.filePolicy !== "git")
  ) {
    reasons.push(
      readOnlyActivity(intent)
        ? "只读检索或答疑按文件交付"
        : "本轮明确要求按文件管理",
    );
    return {
      mode: "files",
      reasons,
      requiresConfirmation: false,
      actions: [],
      authorizedRoots: facts.authorizedRoots,
    };
  }

  if (!gitNeeded) {
    reasons.push(
      preferences.filePolicy === "files"
        ? "项目偏好按文件管理，单项交付可文件完成"
        : "交付物可按文件处理",
    );
    return {
      mode: "files",
      reasons,
      requiresConfirmation: false,
      actions: [],
      authorizedRoots: facts.authorizedRoots,
    };
  }

  if (facts.git) {
    const unsupported =
      facts.git.compatibility?.concerns.filter(
        (concern) => concern.satisfiedByClient !== true,
      ) ?? [];
    if (unsupported.length > 0) {
      reasons.push("仓库需要经核实的 Git 客户端，当前客户端无法处理");
      return {
        mode: "blocked",
        reasons,
        requiresConfirmation: true,
        actions: [
          "select a verified Git client for this repository",
          ...unsupported.map((concern) => `review ${concern.key}`),
        ],
        authorizedRoots: facts.authorizedRoots,
      };
    }
    if (facts.gitState === "no-head") {
      reasons.push("仓库已初始化但尚无首提交，不能建立缺少基线的分离工作树");
      return {
        mode: "blocked",
        reasons,
        requiresConfirmation: true,
        actions: ["create the first commit from approved files"],
        authorizedRoots: facts.authorizedRoots,
      };
    }
    reasons.push(
      repoIsolation
        ? "所选目录已在 Git 仓库内，写任务使用受管工作树"
        : "所选目录已在 Git 仓库内，使用受管工作树",
    );
    return {
      mode: "git-worktree",
      reasons,
      requiresConfirmation: false,
      actions: ["create detached worktree for this attempt"],
      authorizedRoots: facts.authorizedRoots,
    };
  }

  if (
    facts.gitState === "inaccessible" ||
    facts.gitState === "unavailable" ||
    facts.needsReview
  ) {
    reasons.push("无法核实仓库状态，不自动建仓");
    return {
      mode: "blocked",
      reasons,
      requiresConfirmation: true,
      actions: [],
      authorizedRoots: facts.authorizedRoots,
    };
  }

  reasons.push("普通目录需要项目历史或可推送分支，提案在原目录建仓");
  return {
    mode: "init-project",
    reasons,
    requiresConfirmation: true,
    actions: [
      "create .git at the selected root",
      "choose the initial branch",
      "create the initial commit from approved files",
    ],
    authorizedRoots: facts.authorizedRoots,
  };
}
