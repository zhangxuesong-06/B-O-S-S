/** 产品组合入口（T14）。 */

import {
  ensureDaemon,
  loadProjectState,
  type ProjectState,
} from "../cli/settings.js";

export async function composeProject(
  cwd: string,
): Promise<{ state: ProjectState; daemonCount: 1 }> {
  const state = await loadProjectState(cwd);
  const daemon = await ensureDaemon(state);
  return { state, daemonCount: daemon.count };
}
