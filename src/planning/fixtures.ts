/**
 * P1 可复现的 Lead 动态提案夹具。
 *
 * 真实生产由选定 Lead 的受限规划会话产生提案；这些夹具只用于测试与前端
 * 联调（source: "fixture"），不参与真实运行的能力判定。
 */

import type {
  LeadPlanner,
  PlanAnswer,
  PlanProposal,
} from "./graph.js";

const downloadInitial: PlanProposal = {
  template: "single-edit",
  questions: [
    {
      id: "q_download_action",
      text: "整理下载目录希望产出什么结果？",
      options: [
        {
          id: "preview",
          label: "只生成整理清单预览",
          impact: "不改动任何现有文件，可先审阅再决定",
        },
        {
          id: "move",
          label: "实际移动文件并保留可撤销记录",
          impact: "会改动下载目录中的文件位置",
        },
      ],
      recommendedOptionId: "preview",
      recommendationReason: "先预览不改变用户文件，确认清单后再移动更安全",
    },
  ],
  candidates: [
    {
      id: "c_preview",
      label: "先生成清单预览",
      summary: "扫描并分类下载目录，仅输出建议清单",
      impact: "只读、零文件改动",
      recommended: true,
      reason: "风险最低，能先确认分类规则",
    },
    {
      id: "c_move",
      label: "直接移动整理",
      summary: "按类型移动文件并写撤销日志",
      impact: "会改变下载目录结构",
    },
  ],
  recommendedCandidateId: "c_preview",
  recommendationReason: "默认先预览再执行，避免误移动",
  delegation: { mode: "lead-only", reason: "清单整理由单个合格会话完成" },
  reasons: ["先确认整理结果形式，再决定是否移动文件"],
  requiresConfirmation: true,
};

const convertInitial: PlanProposal = {
  template: "change-and-verify",
  questions: [
    {
      id: "q_scope",
      text: "转换函数需要覆盖哪些输入？",
      options: [
        { id: "basic", label: "基础字符串与数字", impact: "范围小，回归用例少" },
        { id: "all", label: "包含嵌套对象与异常输入", impact: "实现与测试工作量更大" },
      ],
      recommendedOptionId: "basic",
      recommendationReason: "先覆盖当前 lib 调用方需要的类型",
    },
    {
      id: "q_interface",
      text: "对接口或文件位置还有额外要求吗？",
      options: [],
      recommendedOptionId: null,
      recommendationReason: null,
    },
  ],
  candidates: [
    {
      id: "c_team",
      label: "实现 + 独立测试/验收",
      summary: "设计约定期望，实现转换函数，由独立测试与验收复核",
      impact: "需要成员与独立 Lead，符合独立验收约束",
      recommended: true,
      reason: "用户明确要求独立验收",
    },
    {
      id: "c_solo",
      label: "单会话直接完成",
      summary: "一个会话写实现与测试",
      impact: "不满足独立验收要求",
    },
  ],
  recommendedCandidateId: "c_team",
  recommendationReason: "独立验收需要独立作者与复核岗位",
  delegation: { mode: "required", reason: "用户要求独立验收" },
  reasons: ["按独立验收要求保留实现与独立复核岗位"],
  requiresConfirmation: true,
};

const convertResolved = (answers: PlanAnswer[]): PlanProposal => ({
  template: "change-and-verify",
  questions: [],
  candidates: convertInitial.candidates,
  recommendedCandidateId: "c_team",
  recommendationReason: "独立验收需要独立作者与复核岗位",
  delegation: { mode: "required", reason: "用户要求独立验收" },
  reasons: [
    "已按回答确认转换范围与接口约定",
    ...answers.map((answer) =>
      `回答 ${answer.questionId}: ${answer.optionId ?? answer.text ?? ""}`,
    ),
  ],
  requiresConfirmation: true,
});

/** 可复现夹具：两种无关任务产生不同问题/候选；小任务零问题。 */
export function createFixtureLeadPlanner(): LeadPlanner {
  return async (request) => {
    const goal = request.context.goal;
    const answers = request.answers;
    if (/整理下载/.test(goal)) {
      const answer = answers.find((item) => item.questionId === "q_download_action");
      if (!answer) return downloadInitial;
      return {
        template: "single-edit",
        questions: [],
        candidates: downloadInitial.candidates,
        recommendedCandidateId:
          answer.optionId === "move" ? "c_move" : "c_preview",
        recommendationReason:
          answer.optionId === "move"
            ? "用户选择实际移动，按可撤销方式执行"
            : "用户选择先预览清单",
        delegation: { mode: "lead-only", reason: "单一整理任务" },
        reasons: [
          answer.optionId === "move"
            ? "用户确认实际移动文件并保留撤销记录"
            : "用户确认只生成整理清单预览",
        ],
        requiresConfirmation: true,
      };
    }
    if (/转换函数|独立验收/.test(goal)) {
      const remaining = convertInitial.questions!.filter(
        (question) => !answers.some((answer) => answer.questionId === question.id),
      );
      if (remaining.length > 0) {
        return {
          ...convertInitial,
          questions: remaining,
          reasons: [
            "已收到部分回答，继续确认剩余问题",
            ...answers.map(
              (answer) => `回答 ${answer.questionId}: ${answer.optionId ?? answer.text ?? ""}`,
            ),
          ],
        };
      }
      return convertResolved(answers);
    }
    return {
      template: "single-edit",
      questions: [],
      candidates: [],
      reasons: ["任务明确且范围小，单会话即可完成"],
      requiresConfirmation: false,
    };
  };
}

export const FIXTURE_PROPOSALS = {
  downloadInitial,
  convertInitial,
};
