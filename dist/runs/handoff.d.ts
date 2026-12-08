/** Lead 失联与交接（T15）。 */
import type { PendingPermission } from "./revision.js";
export interface LeadHandoff {
    previousLead: string;
    successor: string | null;
    replaced: boolean;
    pendingRequests: PendingPermission[];
    reason: string;
}
export declare function handoffLead(runId: string): LeadHandoff;
