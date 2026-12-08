/** Agent 模型与思考强度发现（向导用，只读查询）。 */

import { spawnSync } from "node:child_process";
import path from "node:path";

import type { SelectedAgent } from "../app/solo-run.js";

export interface ModelChoice {
  /** 传给工具的完整 ID，例如 magpie/group/deepseek-v4-1-flash。 */
  id: string;
  name: string;
  variants: string[];
  reasoning: string[];
}

export interface ModelProvider {
  id: string;
  name: string;
  models: ModelChoice[];
}

interface OpenCodeModel {
  name?: string;
  disabled?: boolean;
  type?: string;
  variants?: Array<{ id?: string }>;
  capabilities?: { reasoning?: { effort?: string[]; supported?: boolean } };
}

interface OpenCodeDocument {
  info?: {
    providers?: Record<
      string,
      { name?: string; models?: Record<string, OpenCodeModel> }
    >;
  };
}

const run = (executable: string, args: string[]): string => {
  const command =
    /\.(cmd|bat)$/i.test(executable)
      ? {
          file: process.env.ComSpec ?? "cmd.exe",
          args: ["/d", "/s", "/c", `"${executable}" ${args.join(" ")}`],
          shell: false,
        }
      : { file: executable, args, shell: false };
  const result = spawnSync(command.file, command.args, {
    encoding: "utf8",
    timeout: 20_000,
    windowsHide: true,
    maxBuffer: 16 * 1024 * 1024,
    shell: command.shell,
  });
  if (result.error || (result.status ?? 1) !== 0) return "";
  return result.stdout ?? "";
};

const parseJsonArray = (text: string): unknown[] => {
  const start = text.indexOf("[");
  const end = text.lastIndexOf("]");
  if (start < 0 || end <= start) return [];
  try {
    const parsed = JSON.parse(text.slice(start, end + 1));
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
};

/** 目前只对 OpenCode 有稳定的 models/debug config；其他产品返回空表。 */
export async function discoverModels(
  agent: Pick<SelectedAgent, "product" | "executable">,
): Promise<ModelProvider[]> {
  if (!/opencode/i.test(`${agent.product} ${path.basename(agent.executable)}`)) {
    return [];
  }
  const listed = [
    ...new Set(
      run(agent.executable, ["models"])
        .split(String.fromCharCode(10))
        .map((line) => line.trim())
        .filter((line) => line && !line.includes(" ") && line.includes("/")),
    ),
  ];
  const documents = parseJsonArray(
    run(agent.executable, ["debug", "config"]),
  ) as OpenCodeDocument[];
  const config = new Map<string, OpenCodeModel>();
  const providerNames = new Map<string, string>();
  for (const document of documents) {
    for (const [providerId, provider] of Object.entries(
      document.info?.providers ?? {},
    )) {
      if (provider.name) providerNames.set(providerId, provider.name);
      for (const [modelKey, model] of Object.entries(provider.models ?? {})) {
        config.set(`${providerId}/${modelKey}`, model);
      }
    }
  }

  const providers = new Map<string, ModelProvider>();
  const add = (id: string): void => {
    const slash = id.indexOf("/");
    if (slash <= 0) return;
    const providerId = id.slice(0, slash);
    const model = config.get(id);
    if (model?.disabled || model?.type === "decision") return;
    const entry = providers.get(providerId) ?? {
      id: providerId,
      name: providerNames.get(providerId) ?? providerId,
      models: [],
    };
    const variants = (model?.variants ?? [])
      .map((variant) => variant.id)
      .filter((value): value is string => Boolean(value));
    const reasoning = model?.capabilities?.reasoning?.effort ?? [];
    entry.models.push({
      id,
      name: model?.name ?? id.slice(slash + 1),
      variants,
      reasoning,
    });
    providers.set(providerId, entry);
  };

  // CLI 列表决定“实际可用”；config 只用来补名称、变体和思考强度。
  if (listed.length > 0) {
    for (const id of listed) add(id);
  } else {
    for (const [id, model] of config) {
      if (!model.disabled && model.type !== "decision") add(id);
    }
  }
  return [...providers.values()]
    .map((provider) => ({
      ...provider,
      models: provider.models.sort((left, right) =>
        left.name.localeCompare(right.name),
      ),
    }))
    .filter((provider) => provider.models.length > 0)
    .sort((left, right) => left.id.localeCompare(right.id));
}
