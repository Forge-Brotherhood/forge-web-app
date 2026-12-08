import type { HandedOut } from "@/lib/church/chatChurch";
import { costCents, MODEL, type KnowledgeModel, type ModelResult } from "@/lib/church/knowledge/model";
import { cleanFinds, FIND_KEYS, type TownItemRow } from "./clean";
import { churchEntries, townEntries, type AroundChurch, type AroundEntry, type AroundTown } from "./entries";
import { GATHER_INSTRUCTIONS } from "./prompts/gather";
import { setInstructions } from "./prompts/set";
import { addDays, checkSetItem, weekKey, type SetAction, type SetContext } from "./set";

/**
 * A town's weekly run (heartbeat-agent-contract.md §12): the gather, a wide web search whose finds replace
 * the town's items, then the set, one model pass that writes 5 to 8 prepared conversations from the store.
 * The store and the model are passed in, so tests run both with fakes. Nothing found or written is logged
 * or returned: a step gets back a status, and the run row keeps counts and codes.
 */

/** A run stops calling the model once it has spent this. */
export const TOWN_RUN_CENTS = 100;
/** Web search calls the gather may make. */
const MAX_SEARCHES = 20;
/** OpenAI's price for one web search call, in cents ($10 per 1,000). */
const SEARCH_CENTS = 1;
const MIN_SET = 5;
const MAX_SET = 8;
/** Below this many entries there is too little to write a set from. */
const MIN_ENTRIES = 3;

export type RunCounts = { searches?: number; modelCalls?: number; inputTokens?: number; outputTokens?: number; costCents?: number; itemsFound?: number; itemsKept?: number; setItems?: number; setRefused?: number };

export type LoadedTownRun = { runId: string; townId: string; status: string; costCents: number; town: AroundTown };

export interface TownStore {
  loadRun(runId: string): Promise<LoadedTownRun | null>;
  addCounts(runId: string, counts: RunCounts): Promise<void>;
  /** Replaces the town's items, deletes its past ones and stamps `lastGatheredAt`, in one transaction. */
  replaceItems(townId: string, items: TownItemRow[], now: Date): Promise<void>;
  /** The town's current items and the readable churches in it. */
  around(townId: string, now: Date): Promise<{ items: TownItemRow[]; churches: AroundChurch[] }>;
  /** Replaces the town's set for that week. */
  saveSet(townId: string, weekKey: string, items: Array<{ action: SetAction; sourceItemIds: string[] }>): Promise<void>;
  finish(runId: string, status: "done" | "failed", errors?: string[]): Promise<void>;
}

export type TownDeps = { model: KnowledgeModel; store: TownStore; resolveBlock?: SetContext["resolveBlock"] };

const strings = (keys: readonly string[]) => ({ type: "object", properties: Object.fromEntries(keys.map((key) => [key, { type: "string" }])), required: keys, additionalProperties: false });
const FINDS_SCHEMA = { type: "object", properties: { finds: { type: "array", items: strings(FIND_KEYS) } }, required: ["finds"], additionalProperties: false };

const day = (now: Date) => now.toISOString().slice(0, 10);
const longDay = (now: Date) => now.toLocaleDateString("en-GB", { weekday: "long", day: "numeric", month: "long", year: "numeric", timeZone: "UTC" }).replace(",", "");
const callCounts = (res: ModelResult): RunCounts => ({
  modelCalls: 1,
  searches: res.searches ?? 0,
  inputTokens: res.usage.input_tokens ?? 0,
  outputTokens: res.usage.output_tokens ?? 0,
  costCents: costCents(MODEL, res.usage) + (res.searches ?? 0) * SEARCH_CENTS,
});

/** The gather. Returns "gathered", "over-budget" or "not-running". A failed model call throws. */
export async function gatherTown(runId: string, now: Date, deps: TownDeps): Promise<string> {
  const run = await deps.store.loadRun(runId);
  if (!run || run.status !== "running") return "not-running";
  if (run.costCents >= TOWN_RUN_CENTS) return "over-budget";
  const res = await deps.model({
    instructions: GATHER_INSTRUCTIONS,
    input: `The place: ${[run.town.name, run.town.region, run.town.country].filter(Boolean).join(", ")}\nToday: ${longDay(now)}`,
    effort: "medium",
    maxOutput: 24_000,
    tools: [{ type: "web_search" }],
    maxToolCalls: MAX_SEARCHES,
    schema: FINDS_SCHEMA,
  });
  const finds = Array.isArray(res.json?.finds) ? res.json.finds : [];
  const items = cleanFinds(finds, run.townId, now);
  await deps.store.replaceItems(run.townId, items, now);
  await deps.store.addCounts(runId, { ...callCounts(res), itemsFound: finds.length, itemsKept: items.length });
  return "gathered";
}

/** The writer's entries: every church in the town, then the town's finds. */
export function setEntries(around: { items: TownItemRow[]; churches: AroundChurch[] }, town: AroundTown, now: Date): AroundEntry[] {
  const today = day(now);
  return [
    ...around.churches.flatMap((c) => churchEntries(c, today, `A church in the town: ${c.name}${c.website ? ` (${c.website})` : ""}.`, `info-${c.id.replace(/[^A-Za-z0-9]/g, "").slice(0, 8).toLowerCase()}`)),
    ...townEntries(town, around.items, now),
  ];
}

/**
 * The set: one model pass, every item checked; when fewer than five pass, one more pass is given the
 * refusals to write that many again. Returns "written", "too-little", "over-budget" or "not-running".
 */
export async function writeTownSet(runId: string, now: Date, deps: TownDeps): Promise<string> {
  const run = await deps.store.loadRun(runId);
  if (!run || run.status !== "running") return "not-running";
  const around = await deps.store.around(run.townId, now);
  const entries = setEntries(around, run.town, now);
  if (entries.filter((e) => e.ref).length < MIN_ENTRIES) return "too-little";
  const today = day(now);
  const ctx: SetContext = {
    entries: new Map(entries.map((e) => [e.id, e])),
    handedOut: around.churches.map((c): HandedOut => ({ church: { name: c.name, host: c.host }, items: new Map(c.items.map((it) => [it.id, it])) })),
    today,
    now,
    resolveBlock: deps.resolveBlock,
  };
  const instructions = setInstructions(longDay(now), addDays(today, 28));
  const input = `The town: ${[run.town.name, run.town.region, run.town.country].filter(Boolean).join(", ")}\n\nEntries:\n${entries.map((e) => e.line).join("\n")}`;

  const kept: Array<{ action: SetAction; sourceItemIds: string[] }> = [];
  let refused = 0;
  let spent = run.costCents;
  let note = "";
  for (let pass = 0; pass < 2 && kept.length < MIN_SET; pass++) {
    if (spent >= TOWN_RUN_CENTS) break;
    const res = await deps.model({ instructions, input: note ? `${input}\n\n${note}` : input, effort: "medium", maxOutput: 32_000 });
    const counts = callCounts(res);
    spent += counts.costCents!;
    const reasons: string[] = [];
    for (const raw of (Array.isArray(res.json?.items) ? res.json.items : []).slice(0, MAX_SET - kept.length)) {
      const check = await checkSetItem(raw, ctx);
      if (check.ok && !kept.some((k) => k.action.thread.toLowerCase() === check.action.thread.toLowerCase())) kept.push(check);
      else {
        refused++;
        reasons.push(check.ok ? "another item has the same thread" : check.reason);
      }
    }
    await deps.store.addCounts(runId, counts);
    const kinds = kept.map((k) => k.action.thread).join("; ");
    note = `Already kept, do not write these again: ${kinds || "none"}.\nRefused items, with why:\n${reasons.map((r) => `- ${r}`).join("\n")}\nWrite ${MIN_SET - kept.length} to ${MAX_SET - kept.length} new items that pass.`;
  }
  await deps.store.addCounts(runId, { setItems: kept.length, setRefused: refused });
  if (!kept.length) return spent >= TOWN_RUN_CENTS ? "over-budget" : "too-little";
  await deps.store.saveSet(run.townId, weekKey(now), kept);
  return "written";
}
