import { aroundOf, type Entry } from "./entries";
import { currentSet, weekKey } from "./set";
import { loadChurchAround, loadTownSet } from "./store";

/**
 * What is around a church, for the guide (heartbeat-agent-contract.md §14, town workstream). Public
 * information only; which church is a person's is passed in and never stored or logged here.
 */

export type { Entry };

/** `[church:...]` and `[town:...]` lines for what is around a church. Empty when the church is unknown. */
export async function aroundEntries(churchId: string | null, now: Date): Promise<Entry[]> {
  if (!churchId) return [];
  const loaded = await loadChurchAround(churchId, now);
  return loaded ? aroundOf(loaded, now) : [];
}

/** This week's set for the church's town, as the route returns it. Last week's until this week's is written. */
export async function townSet(churchId: string, now: Date): Promise<unknown[]> {
  const loaded = await loadTownSet(churchId, [weekKey(now), weekKey(new Date(now.getTime() - 7 * 86_400_000))]);
  return loaded ? currentSet(loaded.rows, loaded.ownItemIds, now.toISOString().slice(0, 10)) : [];
}
