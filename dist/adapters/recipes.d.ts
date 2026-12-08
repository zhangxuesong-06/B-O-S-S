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
export declare const RECIPES: Record<string, StructuredRecipe>;
export declare function recipeForProduct(product: string): StructuredRecipe | null;
export declare function validateRecipeVersion(recipe: StructuredRecipe, version: string | null): {
    ok: boolean;
    reason?: string;
};
