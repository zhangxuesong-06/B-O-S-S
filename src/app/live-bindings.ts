/** 真实适配器绑定（T23）。 */

import type {
  CapabilitySet,
  LaunchConfig,
  RuntimePort,
} from "../core/contracts.js";
import { acpPort } from "../adapters/acp.js";
import { codexPort } from "../adapters/codex.js";
import { commandPort } from "../adapters/command.js";
import { budgetedPort, type LiveBudget } from "./live-budget.js";

export interface AttachOptions {
  budget?: LiveBudget;
  portFactory?: (config: LaunchConfig) => RuntimePort;
}

export function attachLivePorts(
  configs: LaunchConfig[],
  _capabilities: Record<string, CapabilitySet>,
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
  }
  return ports;
}
