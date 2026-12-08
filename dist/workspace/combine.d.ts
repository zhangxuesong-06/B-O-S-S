/** 组合验证（T21）。 */
import type { ArtifactRef, BaseRef, ScopeProof } from "../core/contracts.js";
export interface CombinationCheck {
    command: string;
    exitCode: number;
    stdout: string;
    stderr: string;
}
export interface Verification {
    ok: boolean;
    applied: string[];
    checks: CombinationCheck[];
    worktree: string;
}
export declare function verifyCombination(base: BaseRef, artifacts: ArtifactRef[], checks: string[], proof: ScopeProof): Promise<Verification>;
