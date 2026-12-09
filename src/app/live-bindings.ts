/** 真实适配器绑定（T23）。 */

import type {
  CapabilitySet,
  LaunchConfig,
  RuntimePort,
} from "../core/contracts.js";
import { acpPort } from "../adapters/acp.js";
import { codexPort } from "../adapters/codex.js";
import { commandPort } from "../adapters/command.js";
import type { RuntimeRegistry } from "../adapters/runtime-registry.js";
import { budgetedPort, type LiveBudget } from "./live-budget.js";

export interface AttachOptions {
  budget?: LiveBudget;
  portFactory?: (config: LaunchConfig) => RuntimePort;
  /**
   * 登记运行模式。
   *
   * 给出时，每个端口的能力模式按它的证据登记进注册表；不给时端口照常
   * 创建，但调度器无从知道"这个入口能提供哪种模式"。
   */
  registry?: RuntimeRegistry;
  /** 配置对应的产品名；登记注册表时需要（`LaunchConfig` 里没有产品名）。 */
  productOf?: (config: LaunchConfig) => string;
}

/**
 * 把配置绑成端口。
 *
 * `capabilities` 以前是未使用的参数（名字带下划线），那意味着**证据没有
 * 参与任何决策**——端口按 transport 造出来就用，不管证据说它能做什么。
 * 现在给出注册表时，每个端口按自己的证据登记模式：`structured` 的窗格才能
 * 显示输入框与批准按钮，`observe` 只能看。
 */
export function attachLivePorts(
  configs: LaunchConfig[],
  capabilities: Record<string, CapabilitySet>,
  options: AttachOptions = {},
): Map<string, RuntimePort> {
  const ports = new Map<string, RuntimePort>();
  for (const config of configs) {
    const port =
      options.portFactory?.(config) ??
      (config.transport === "app-server"
        ? codexPort(config)
        : config.transport === "acp"
          ? acpPort(config)
          : commandPort(config));
    ports.set(
      config.id,
      options.budget ? budgetedPort(port, config.id, options.budget) : port,
    );
    // 证据与端口一起登记：模式与端口必须来自同一份依据，否则会出现
    // "注册表说能发消息、端口却发不出去"。
    const evidence = capabilities[config.id];
    if (options.registry && evidence) {
      options.registry.registerConfig(
        config,
        evidence,
        options.productOf?.(config) ?? config.candidateId,
      );
    }
  }
  return ports;
}
