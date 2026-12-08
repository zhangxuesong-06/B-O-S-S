/** Lead 失联与交接（T15）。 */

import type { PendingPermission } from "./revision.js";
import { getRun } from "./revision.js";

export interface LeadHandoff {
  previousLead: string;
  successor: string | null;
  replaced: boolean;
  pendingRequests: PendingPermission[];
  reason: string;
}

export function handoffLead(runId: string): LeadHandoff {
  const run = getRun(runId);
  const previousLead = run.lead.configId;
  const pending = [...run.pendingPermissions];
  if (run.lead.online) {
    return {
      previousLead,
      successor: previousLead,
      replaced: false,
      pendingRequests: pending,
      reason: "Lead is online",
    };
  }
  if (run.lead.mode === "fixed") {
    return {
      previousLead,
      successor: null,
      replaced: false,
      pendingRequests: pending,
      reason: "fixed Lead unavailable; wait for the original config or user choice",
    };
  }
  const successor =
    run.lead.candidates.find((candidate) => candidate !== previousLead) ?? null;
  if (!successor) {
    return {
      previousLead,
      successor: null,
      replaced: false,
      pendingRequests: pending,
      reason: "no approved successor in this run",
    };
  }
  run.lead.configId = successor;
  run.lead.online = true;
  return {
    previousLead,
    successor,
    replaced: true,
    pendingRequests: pending,
    reason: "auto-selected an approved successor from this run",
  };
}
