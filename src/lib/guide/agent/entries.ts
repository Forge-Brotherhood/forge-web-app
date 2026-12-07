/**
 * PLACEHOLDER for the vault workstream (heartbeat-agent-contract.md §4, §14). Only the signature is
 * here, so the agent workstream type-checks; it is replaced whole at merge.
 */

import type { SharedRecord } from "@/lib/guide/vault/sharedVault";

export type Entry = { id: string; line: string };

/** The lab's rendering. `first` is the "Today is ..." line; `standing` are lines with no id. */
export function renderEntries(_records: SharedRecord[], _now: Date, _timezone: string): { first: string; standing: string[]; entries: Entry[] } {
  throw new Error("not merged yet");
}
