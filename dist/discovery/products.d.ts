/**
 * 已知产品与包内入口的相对布局（T02）。
 *
 * 发现器只登记入口与证据，不执行产品、不声明会话能力。相对布局来自
 * 设计稿第 6 节的本机实测记录；找不到时保留缺项，由 T03 探测。
 */
import type { CandidateKind } from "../core/contracts.js";
export interface KnownRoot {
    /** 环境变量名，如 LOCALAPPDATA。 */
    env: string;
    /** 相对该目录的路径段。 */
    parts: string[];
}
export interface ProductRule {
    id: string;
    product: string;
    kind: CandidateKind;
    /** 小写文件名（含扩展名），用于识别启动器或实际入口。 */
    matchNames: string[];
    /** 小写路径片段，用于识别安装记录里的产品目录。 */
    matchPathFragments: string[];
    /** 相对启动器/安装根的内置入口，按优先级排列。 */
    innerCandidates: string[];
    /** 已知但不在注册表里的安装位置，如 VS Code 转发器背后的真实 Copilot。 */
    knownRoots: KnownRoot[];
    /** 只留下配置目录时的产品线索。 */
    configDirHints: string[];
}
export declare const PRODUCT_RULES: ProductRule[];
export declare const isInterestingHint: (value: string) => boolean;
export declare const basename: (path: string) => string;
export declare const dirname: (path: string) => string;
export declare const joinWindows: (...parts: string[]) => string;
export declare const matchRuleByName: (name: string) => ProductRule | null;
export declare const matchRuleByPath: (path: string) => ProductRule | null;
/** 去掉卸载记录里常见的尾部版本号，如 “Ollama version 0.40.19”。 */
export declare const normalizeProductLabel: (value: string) => string;
/**
 * 无扩展名的转发器（VS Code 的 copilot-shim\copilot）需要看路径片段；
 * 单独的 “Copilot” 卸载记录不能被当成 GitHub Copilot CLI。
 */
export declare const matchRuleByEntryPath: (path: string) => ProductRule | null;
export declare const matchRuleByHint: (hint: string) => ProductRule | null;
/** 展开 `${ENV}/...` 形式的已知根。 */
export declare const expandKnownRoot: (root: KnownRoot, env: Record<string, string | undefined>) => string;
