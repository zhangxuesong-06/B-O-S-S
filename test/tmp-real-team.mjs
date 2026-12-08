import { runRealTeamScenario } from "./scenarios/live-team.mjs";

const result = await runRealTeamScenario();
console.log(JSON.stringify(result, null, 2));
