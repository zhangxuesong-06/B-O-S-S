/** 产品组合入口（T14）。 */
import { type ProjectState } from "../cli/settings.js";
export declare function composeProject(cwd: string): Promise<{
    state: ProjectState;
    daemonCount: 1;
}>;
