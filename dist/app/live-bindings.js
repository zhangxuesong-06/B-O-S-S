/** 真实适配器绑定（T23）。 */
import { acpPort } from "../adapters/acp.js";
import { codexPort } from "../adapters/codex.js";
import { commandPort } from "../adapters/command.js";
import { budgetedPort } from "./live-budget.js";
export function attachLivePorts(configs, _capabilities, options = {}) {
    const ports = new Map();
    for (const config of configs) {
        const port = options.portFactory?.(config) ??
            (config.transport === "app-server"
                ? codexPort(config)
                : config.transport === "acp"
                    ? acpPort(config)
                    : commandPort(config));
        ports.set(config.id, options.budget ? budgetedPort(port, config.id, options.budget) : port);
    }
    return ports;
}
//# sourceMappingURL=live-bindings.js.map