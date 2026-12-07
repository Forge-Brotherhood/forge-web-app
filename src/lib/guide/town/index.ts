/**
 * PLACEHOLDER for the town workstream (heartbeat-agent-contract.md §12, §14). Only the signatures are
 * here, so the agent workstream type-checks; it is replaced at merge.
 */

import type { Entry } from "@/lib/guide/agent/entries";

/** `[church:...]` and `[town:...]` lines for what is around a church. Empty when the church is unknown. */
export function aroundEntries(_churchId: string | null, _now: Date): Promise<Entry[]> {
  throw new Error("not merged yet");
}
/** This week's set for the church's town, as the route returns it. */
export function townSet(_churchId: string, _now: Date): Promise<unknown[]> {
  throw new Error("not merged yet");
}
