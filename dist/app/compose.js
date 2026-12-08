/** 产品组合入口（T14）。 */
import { ensureDaemon, loadProjectState, } from "../cli/settings.js";
export async function composeProject(cwd) {
    const state = await loadProjectState(cwd);
    const daemon = await ensureDaemon(state);
    return { state, daemonCount: daemon.count };
}
//# sourceMappingURL=compose.js.map