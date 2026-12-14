import { randomUUID } from "node:crypto";
import type { ShowBlockResult } from "@/lib/guide/uiBlocks";
import type { GuideKeys, SharedRecord } from "@/lib/guide/vault/sharedVault";
import { addDays, localParts, zonedInstant } from "@/lib/heartbeat/rules";
import { guideActionSchema, type GuideAction } from "./action";
import { ENTRY_WEIGHTS, HEARTBEAT_WEIGHT, LEAD_IN_DAYS, QUICK_WEIGHT, QUIET_DAYS, TIERS, modelFor } from "./config";
import { isTheirs, type Entry } from "./entries";
import { folderWrites } from "./folder";
import { writeLeadIns } from "./leadIn";
import { GuideModelError, type ModelCall } from "./model";
import type { PromptName } from "./prompts";
import { planGoals, type PlanGoal } from "./schedule";
import { runGuideSession, type SessionCounts, type StepKind } from "./session";
import type { GuideStore, RunStatus } from "./store";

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

export type StepStatus = "ok" | "nothing_new" | "no_actions_due" | "no_grant" | "missing" | "not_running" | "failed";

/** The guide_state record of the entry ids a kind of step has had: the heartbeat's and the light pass's, or the actions step's (which a quick pass shares). */
const seenId = (kind: StepKind) => (kind === "actions" || kind === "quick" ? "actions" : "seen");

const DATE = /\b\d{4}-\d{2}-\d{2}\b/g;

/** What new entries weigh together (ENTRY_WEIGHTS): a journal or an answer much, a chapter read little. */
export const weightOf = (entries: Entry[]): number =>
  entries.reduce((sum, e) => sum + (e.id.startsWith("activity:") && !isTheirs(e) ? 1 : (ENTRY_WEIGHTS[e.id.slice(0, e.id.indexOf(":"))] ?? 1)), 0);

/**
 * Why the actions step should run, or null to skip it without calling the model. It runs when it has
 * never run; when an answer, or anything else of theirs, has come in since it last ran; when a send
 * went unanswered, news around them came in, or the notes (open.md, today.md) name a day after the day it
 * last chose and up to today, but for these three only once QUIET_DAYS have passed since it last chose,
 * so a person who is away is thought of every third day.
 */
export function actionsDue(args: { actionsSeen: Set<string> | null; lastChose: string | null; entries: Entry[]; around: Entry[]; notes: string; today: string }): string | null {
  if (!args.actionsSeen) return "first";
  const isFresh = (e: Entry) => !args.actionsSeen!.has(e.id);
  const fresh = args.entries.filter(isFresh);
  if (fresh.some((e) => e.id.startsWith("answer:"))) return "answer";
  if (fresh.some(isTheirs)) return "theirs";
  const since = args.lastChose ?? "";
  if (!args.lastChose || addDays(args.lastChose, QUIET_DAYS) <= args.today) {
    if (fresh.some((e) => e.id.startsWith("sent:"))) return "unanswered";
    if (args.around.some(isFresh)) return "around";
    if ((args.notes.match(DATE) ?? []).some((day) => day > since && day <= args.today)) return "item_day";
  }
  return null;
}

/** How a run ends from its last step's status (contract §10): done, skipped, or failed with the status as its code. */
export const runEnd = (status: string): { status: RunStatus; error: string | null } => {
  const ended: RunStatus = status === "ok" || status === "no_actions_due" ? "done" : status === "nothing_new" ? "skipped" : "failed";
  return { status: ended, error: ended === "failed" ? status : null };
};

const NO_COUNTS: SessionCounts = { entriesNew: 0, filesWritten: 0, searches: 0, actionsSaved: 0, actionsRefused: 0, rounds: 0, leadInsMissing: 0, costCents: 0, fileChars: 0, actionChars: 0, inputTokens: 0, cachedTokens: 0, cacheWriteTokens: 0, outputTokens: 0, reasoningTokens: 0 };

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
    // When each file was last saved, so a file the person changes during the step keeps their version.
    const stamps = new Map<string, number>();
    let seen: Set<string> | null = null;
    // The local day this kind of step last saved what it had seen: the last heartbeat, or the last time the actions step chose.
    let seenOn: string | null = null;
    const stored: GuideAction[] = [];
    for (const r of records) {
      const value = r.value as any;
      if (r.collection === "guide_file" && typeof value?.content === "string") {
        files[r.id] = value.content;
        stamps.set(r.id, r.updatedAt.getTime());
      } else if (r.collection === "guide_state" && r.id === seenId(kind) && Array.isArray(value?.seen)) {
        seen = new Set(value.seen.filter((id: unknown) => typeof id === "string"));
        seenOn = typeof value.updatedAt === "string" ? localParts(new Date(value.updatedAt), run.timezone).date : null;
      }
      else if (r.collection === "guide_action") {
        const parsed = guideActionSchema.safeParse(value);
        if (parsed.success) stored.push(parsed.data);
      }
    }

    const today = localParts(now, run.timezone).date;
    const { first, standing, entries } = deps.renderEntries(records, now, run.timezone);
    const churchId = churchIdOf(records);
    const around = await deps.aroundEntries(churchId, now);
    const unseen = [...entries, ...around].filter((e) => !seen?.has(e.id));
    const fresh = unseen.length;
    const weight = weightOf(entries.filter((e) => !seen?.has(e.id)));
    const planned = stored.filter((a) => a.day >= today);
    const goals = planGoals(records);
    const sealSend = (a: GuideAction, also: { also?: string[] } = {}) => ({ actionId: a.id, sendAt: zonedInstant(a.day, a.time, run.timezone), sealed: deps.sealWith(keys!.push, "guide_push", run.userId, { actionId: a.id, title: a.push!.title, body: a.push!.body, ...also }) });

    // A full run writes the near readings' lead-ins by their own call, whether or not the loop runs, and
    // saves them first: a loop that fails later does not lose them, and it sees them planned. A failure
    // here is recorded by its code and the step goes on.
    if (kind === "actions") {
      try {
        const leadIns = await writeLeadIns({ runId, now, model: modelFor(run.tier), instructions: deps.prompt("lead_in"), first, standing, entries, files, planned, goals, passagesRead: passagesReadOf(entries), timezone: run.timezone, quiet: { start: run.quietStart, end: run.quietEnd }, sendTimes: run.sendTimes, callModel: deps.callModel, resolveCard: (json, kind, blockId, goals) => deps.resolveCard(run.userId, json, kind, blockId, goals), newId: deps.newId ?? randomUUID, days: LEAD_IN_DAYS });
        if (leadIns.actions.length) {
          const sends = leadIns.actions.filter((a) => a.push).map((a) => sealSend(a));
          await deps.saveShared(run.userId, keys.shared, leadIns.actions.map((a) => ({ collection: "guide_action", id: a.id, value: a })));
          planned.push(...leadIns.actions);
          if (sends.length) await deps.store.createSends(run.userId, sends);
        }
        if (leadIns.counts.rounds) await deps.store.addCounts(runId, leadIns.counts, "lead_in");
      } catch (error) {
        await deps.store.addCounts(runId, { ...NO_COUNTS, error: errorCode(error) }, "lead_in");
        log({ status: "lead_in_failed", error: errorCode(error) });
      }
    }

    const why = kind === "actions" ? actionsDue({ actionsSeen: seen, lastChose: seenOn, entries, around, notes: `${files["open.md"] ?? ""}\n${files["today.md"] ?? ""}`, today }) : null;
    if (kind === "actions") {
      if (!why) {
        await deps.store.addCounts(runId, NO_COUNTS, kind);
        log({ status: "no_actions_due", records: records.length, skipped });
        return "no_actions_due";
      }
    }

    // A quick pass looks only when the person answered, or did or said enough it has not seen (QUICK_WEIGHT):
    // a note, a journal entry, a conversation. A chapter read or a highlight waits for more or for the
    // morning. What the guide itself sent or offered does not wake it.
    const mine = entries.filter((e) => !seen?.has(e.id) && isTheirs(e));
    if (kind === "quick" && !mine.some((e) => e.id.startsWith("answer:")) && weightOf(mine) < QUICK_WEIGHT) {
      await deps.store.addCounts(runId, NO_COUNTS, kind);
      log({ status: "nothing_new", records: records.length, skipped });
      return "nothing_new";
    }

    // The heartbeat runs the first time, when what is new of theirs weighs HEARTBEAT_WEIGHT, or when anything is new
    // and the last was QUIET_DAYS ago. Otherwise the folder stands, what is new stays unseen and adds up
    // towards the next one, and the actions step decides for itself.
    if (kind === "heartbeat" && seen && weight < HEARTBEAT_WEIGHT && !(fresh > 0 && (!seenOn || addDays(seenOn, QUIET_DAYS) <= today))) {
      await deps.store.addCounts(runId, NO_COUNTS, kind);
      log({ status: "nothing_new", records: records.length, skipped, weight });
      return "nothing_new";
    }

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
      seen: seen ?? new Set(),
      files,
      planned,
      townSet: kind === "light" && churchId ? await deps.townSet(churchId, now) : [],
      timezone: run.timezone,
      quiet: { start: run.quietStart, end: run.quietEnd },
      sendTimes: run.sendTimes,
      searches: kind === "light" ? TIERS.free.searchesPerStep : kind === "quick" ? TIERS.plus.quickSearches : TIERS.plus.searchesPerStep,
      callModel: deps.callModel,
      resolveBlock: (json, blockId) => deps.resolveBlock(run.userId, json, blockId),
      goals,
      passagesRead: passagesReadOf(entries),
      resolveCard: (json, kind, blockId, goals) => deps.resolveCard(run.userId, json, kind, blockId, goals),
      newId: deps.newId ?? randomUUID,
    });

    // Sealed before anything is saved, so nothing is saved if sealing fails.
    const sends = result.actions
      .filter((a) => a.push)
      // The notification sent at once also names what reached Home with it, so the phone's icon counts them.
      .map((a) => sealSend(a, a.id === result.atOnce?.actionId && result.atOnce.also.length ? { also: result.atOnce.also } : {}));
    // The person's edit wins: a file they saved from the phone while the step ran is left as they wrote it.
    let fileWrites = folderWrites(result.folder, now);
    if (fileWrites.length) {
      const latest = await deps.listShared(run.userId, keys.shared, ["guide_file"]);
      const changed = new Set(latest.records.filter((r) => r.collection === "guide_file" && r.updatedAt.getTime() !== stamps.get(r.id)).map((r) => r.id));
      fileWrites = fileWrites.filter((w) => !changed.has(w.id));
    }
    const writes = [
      ...fileWrites,
      { collection: "guide_state", id: seenId(kind), value: { seen: result.seen, updatedAt: now.toISOString() } },
      ...result.actions.map((a) => ({ collection: "guide_action", id: a.id, value: a })),
    ];
    if (writes.length) await deps.saveShared(run.userId, keys.shared, writes);
    if (sends.length) await deps.store.createSends(run.userId, sends);
    if (why) result.counts.why = why;
    await deps.store.addCounts(runId, result.counts, kind);
    log({ status: "ok", records: records.length, skipped, weight, ...result.counts, pushes: sends.length });
    return "ok";
  } catch (error) {
    return fail(errorCode(error));
  } finally {
    keys.shared.fill(0);
    keys.push.fill(0);
  }
}
