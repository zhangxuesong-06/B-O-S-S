/**
 * 结构化 CLI 配方（T07）。
 *
 * 只登记可识别的输出格式与版本范围；是否具备会话、许可或恢复能力由
 * 对应适配器实测，不因配方存在而升级。
 */

export type StructuredFormat = "stream-json" | "ndjson" | "result-json";

export interface StructuredRecipe {
  id: string;
  product: string;
  format: StructuredFormat;
  versionPattern: string;
  description: string;
  /** 支持命令行模型选择的入口使用的参数名。 */
  modelFlag?: string;
}

export const RECIPES: Record<string, StructuredRecipe> = {
  "claude-stream-json": {
    id: "claude-stream-json",
    product: "Claude Code",
    format: "stream-json",
    versionPattern: "^2\\.",
    description: "Claude Code --print --output-format stream-json",
    modelFlag: "--model",
  },
  "workbuddy-json": {
    id: "workbuddy-json",
    product: "WorkBuddy / CodeBuddy Code",
    format: "stream-json",
    versionPattern: "^2\\.",
    description: "随包 codebuddy-lite-wb.mjs 的流式 JSON 输出",
    modelFlag: "--model",
  },
  "zcode-app-server": {
    id: "zcode-app-server",
    product: "ZCode",
    format: "ndjson",
    versionPattern: "^0\\.",
    description: "ZCode 引擎 app-server 的逐行 JSON",
    modelFlag: "--model",
  },
  "generic-ndjson": {
    id: "generic-ndjson",
    product: "generic",
    format: "ndjson",
    versionPattern: ".*",
    description: "任意逐行 JSON 输出",
  },
};

export function recipeForProduct(product: string): StructuredRecipe | null {
  const lower = product.toLowerCase();
  return (
    Object.values(RECIPES).find(
      (recipe) => recipe.product.toLowerCase() === lower,
    ) ?? null
  );
}

export function validateRecipeVersion(
  recipe: StructuredRecipe,
  version: string | null,
): { ok: boolean; reason?: string } {
  if (!version) return { ok: false, reason: "version is not reported" };
  if (!new RegExp(recipe.versionPattern).test(version)) {
    return {
      ok: false,
      reason: `version ${version} does not match ${recipe.versionPattern}`,
    };
  }
  return { ok: true };
}
