/**
 * v0.1 验收场景清单（设计附录 A）。
 *
 * 只登记标题与是否属于必需岗位；证据由 T26 实跑后填入。
 */

export interface AcceptanceScenario {
  id: number;
  title: string;
  required: boolean;
  /** 该项依赖的能力来源，用于解释缺口归属。 */
  owner: string;
}

export const ACCEPTANCE_SCENARIOS: AcceptanceScenario[] = [
  { id: 1, title: "首次启动与小任务", required: true, owner: "Lead/工作区" },
  { id: 2, title: "按需分屏", required: true, owner: "界面/调度" },
  { id: 3, title: "请求经 Lead 往返", required: true, owner: "消息路由" },
  { id: 4, title: "交付可核对", required: true, owner: "交付/Git" },
  { id: 5, title: "执行中修正", required: true, owner: "运行修正" },
  { id: 6, title: "验收后续办", required: true, owner: "依赖/续办" },
  { id: 7, title: "中断、取消与恢复", required: true, owner: "后台/IPC" },
  { id: 8, title: "Lead 选取与交接", required: true, owner: "调度/选型" },
  { id: 9, title: "新电脑首次配置", required: true, owner: "入口发现" },
  { id: 10, title: "Lead 坚持独做", required: true, owner: "任务图" },
  { id: 11, title: "随包 Git 与工作区", required: true, owner: "工作区" },
  { id: 12, title: "管理指定成员", required: true, owner: "权限/范围" },
  { id: 13, title: "从愿望到可验收任务", required: true, owner: "规划" },
  { id: 14, title: "两套 Git 共存", required: true, owner: "Git 组合" },
  { id: 15, title: "普通文件夹按任务选择", required: true, owner: "工作区模式" },
  { id: 16, title: "成员提交与用户分支", required: true, owner: "Git 交付" },
];

export function scenarioTitle(id: number): string {
  return ACCEPTANCE_SCENARIOS.find((scenario) => scenario.id === id)?.title ?? "(unknown)";
}
