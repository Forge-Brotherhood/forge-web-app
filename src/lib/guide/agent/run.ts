import { randomUUID } from "node:crypto";
import type { ShowBlockResult } from "@/lib/guide/uiBlocks";
import type { GuideKeys, SharedRecord } from "@/lib/guide/vault/sharedVault";
import { localParts, zonedInstant } from "@/lib/heartbeat/rules";
import { guideActionSchema, type GuideAction } from "./action";
import { TIERS, modelFor } from "./config";
import type { Entry } from "./entries";
import { folderWrites } from "./folder";
import { GuideModelError, type ModelCall } from "./model";
import type { PromptName } from "./prompts";
import { planGoals, type PlanGoal } from "./schedule";
import { runGuideSession, type StepKind } from "./session";
import type { GuideStore } from "./store";

/**
 * One Workflow step of a guide run (heartbeat-agent-contract.md §5, §10): load the run, unwrap the
 * keys, read the person's shared records and what is around them, run the agent with its writes held
 * in memory, then save the folder, what it has seen and its actions in one saveShared call and
 * schedule the notifications. The keys are zeroed whatever happens.
 *
 * Privacy: the result is a status code. Logs and the run row carry ids, counts and codes. An error is
 * recorded by code, never by message, since a message can quote what it choked on.
 */

/** The collections a step reads: what the person shared, and the guide's own. */
export const READ_COLLECTIONS = [
  "note",
  "highlight",
  "journal",
  "reading_segment",
  "goal",
  "activity",
  "memory",
  "life_context",
  "preferences",
  "chat_session",
  "outreach",
  "guide_file",
  "guide_state",
  "guide_action",
  "guide_action_status",
];

export type StepStatus = "ok" | "nothing_new" | "no_grant" | "missing" | "not_running" | "failed";

export type StepDeps = {
  store: Pick<GuideStore, "loadRun" | "addCounts" | "countPass" | "createSends" | "endRun">;
  unwrapGuideKeys: (userId: string) => Promise<GuideKeys | null>;
  listShared: (userId: string, key: Buffer, collections: string[]) => Promise<{ records: SharedRecord[]; skipped: number }>;
  saveShared: (userId: string, key: Buffer, writes: { collection: string; id: string; value: unknown | null }[]) => Promise<void>;
  sealWith: (key: Buffer, collection: string, id: string, value: unknown) => string;
  renderEntries: (records: SharedRecord[], now: Date, timezone: string) => { first: string; standing: string[]; entries: Entry[] };
  aroundEntries: (churchId: string | null, now: Date) => Promise<Entry[]>;
  townSet: (churchId: string, now: Date) => Promise<unknown[]>;
  callModel: ModelCall;
  prompt: (name: PromptName) => string;
  resolveBlock: (userId: string, argumentsJson: string, blockId: string) => Promise<ShowBlockResult>;
  /** resolveShowBlockCall for an activity's card: one kind, with the person's goals. */
  resolveCard: (userId: string, argumentsJson: string, kind: string, blockId: string, goals: PlanGoal[]) => Promise<ShowBlockResult>;
  log: (event: Record<string, string | number | boolean>) => void;
  now: () => Date;
  newId?: () => string;
};

/** The church on the person's record, if they shared one. */
export function churchIdOf(records: SharedRecord[]): string | null {
  for (const r of records) {
    const value = r.value as any;
    const church = r.collection === "life_context" && value?.type === "church" ? value?.value?.church : null;
    if (church?.status === "has" && typeof church.churchId === "string" && !church.keepPrivate) return church.churchId;
  }
  return null;
}

/** BOOK:CHAPTER of each chapter read, from the reading entries' ids (reading:BOOK.CHAPTER.MMDD). */
export const passagesReadOf = (entries: Entry[]): string[] => [
  ...new Set(entries.flatMap((e) => (e.id.match(/^reading:([^.]+)\.(\d+)\./) ? [e.id.replace(/^reading:([^.]+)\.(\d+)\..*$/, "$1:$2")] : []))),
];

const errorCode = (error: unknown): string => (error instanceof GuideModelError ? error.code : error instanceof Error ? error.name : "unknown");

export async function runGuideStep(kind: StepKind, runId: string, deps: StepDeps): Promise<StepStatus> {
  const startedAt = Date.now();
  const log = (event: Record<string, string | number | boolean>) => deps.log({ tag: "guide.step", runId, step: kind, ...event, ms: Date.now() - startedAt });
  const run = await deps.store.loadRun(runId);
  if (!run) return "missing";
  if (run.status !== "running") return "not_running";
  const fail = async (code: string): Promise<StepStatus> => {
    await deps.store.endRun(runId, "failed", `${kind}:${code}`, deps.now()).catch(() => undefined);
    log({ status: "failed", error: code });
    return "failed";
  };

  let keys: GuideKeys | null;
  try {
    keys = await deps.unwrapGuideKeys(run.userId);
  } catch (error) {
    return fail(`unwrap_${errorCode(error)}`);
  }
  if (!keys) {
    await fail("no_grant");
    return "no_grant";
  }

  try {
    const now = deps.now();
    const { records, skipped } = await deps.listShared(run.userId, keys.shared, READ_COLLECTIONS);
    const files: Record<string, string> = {};
    let seen = new Set<string>();
    const stored: GuideAction[] = [];
    for (const r of records) {
      const value = r.value as any;
      if (r.collection === "guide_file" && typeof value?.content === "string") files[r.id] = value.content;
      else if (r.collection === "guide_state" && r.id === "seen" && Array.isArray(value?.seen)) seen = new Set(value.seen.filter((id: unknown) => typeof id === "string"));
      else if (r.collection === "guide_action") {
        const parsed = guideActionSchema.safeParse(value);
        if (parsed.success) stored.push(parsed.data);
      }
    }

    const today = localParts(now, run.timezone).date;
    const { first, standing, entries } = deps.renderEntries(records, now, run.timezone);
    const churchId = churchIdOf(records);
    const around = await deps.aroundEntries(churchId, now);
    const fresh = [...entries, ...around].filter((e) => !seen.has(e.id)).length;

    if (kind === "light") {
      if (fresh === 0) {
        await deps.store.endRun(runId, "skipped", null, now);
        log({ status: "nothing_new", records: records.length, skipped });
        return "nothing_new";
      }
      await deps.store.countPass(run.userId, today.slice(0, 7));
    }

    const result = await runGuideSession({
      kind,
      runId,
      now,
      model: modelFor(run.tier),
      instructions: deps.prompt(kind),
      first,
      standing,
      entries,
      around,
      seen,
      files,
      planned: stored.filter((a) => a.day >= today),
      townSet: kind === "light" && churchId ? await deps.townSet(churchId, now) : [],
      timezone: run.timezone,
      quiet: { start: run.quietStart, end: run.quietEnd },
      sendTimes: run.sendTimes,
      searches: kind === "light" ? TIERS.free.searchesPerStep : TIERS.plus.searchesPerStep,
      callModel: deps.callModel,
      resolveBlock: (json, blockId) => deps.resolveBlock(run.userId, json, blockId),
      goals: planGoals(records),
      passagesRead: passagesReadOf(entries),
      resolveCard: (json, kind, blockId, goals) => deps.resolveCard(run.userId, json, kind, blockId, goals),
      newId: deps.newId ?? randomUUID,
    });

    // Sealed before anything is saved, so nothing is saved if sealing fails.
    const sends = result.actions
      .filter((a) => a.push)
      .map((a) => ({ actionId: a.id, sendAt: zonedInstant(a.day, a.time, run.timezone), sealed: deps.sealWith(keys!.push, "guide_push", run.userId, { actionId: a.id, title: a.push!.title, body: a.push!.body }) }));
    const writes = [
      ...folderWrites(result.folder, now),
      ...(result.seen ? [{ collection: "guide_state", id: "seen", value: { seen: result.seen, updatedAt: now.toISOString() } }] : []),
      ...result.actions.map((a) => ({ collection: "guide_action", id: a.id, value: a })),
    ];
    if (writes.length) await deps.saveShared(run.userId, keys.shared, writes);
    if (sends.length) await deps.store.createSends(run.userId, sends);
    await deps.store.addCounts(runId, result.counts, kind);
    log({ status: "ok", records: records.length, skipped, ...result.counts, pushes: sends.length });
    return "ok";
  } catch (error) {
    return fail(errorCode(error));
  } finally {
    keys.shared.fill(0);
    keys.push.fill(0);
  }
}
