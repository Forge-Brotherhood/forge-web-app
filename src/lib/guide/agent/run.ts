import { randomUUID } from "node:crypto";
import type { ShowBlockResult } from "@/lib/guide/uiBlocks";
import type { GuideKeys, SharedRecord } from "@/lib/guide/vault/sharedVault";
import { addDays, localParts, zonedInstant } from "@/lib/heartbeat/rules";
import { guideActionSchema, type GuideAction } from "./action";
import { TIERS, modelFor } from "./config";
import { isTheirs, type Entry } from "./entries";
import { folderWrites } from "./folder";
import { GuideModelError, type ModelCall } from "./model";
import type { PromptName } from "./prompts";
import { comingReadings, planGoals, type ComingReading, type PlanGoal } from "./schedule";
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

/**
 * Why the actions step should run, or null to skip it without calling the model. It runs when it has
 * never run; when an answer, or a send that went unanswered, has come in since it last ran; when a
 * Plan line in ideas.md names a day from today to three days ahead (an idea's day or its follow-up);
 * or when a goal's reading today or tomorrow has no lead-in.
 */
export function actionsDue(args: { actionsSeen: Set<string> | null; entries: { id: string }[]; ideas: string; coming: ComingReading[]; today: string }): string | null {
  if (!args.actionsSeen) return "first";
  const fresh = args.entries.filter((e) => !args.actionsSeen!.has(e.id));
  if (fresh.some((e) => e.id.startsWith("answer:"))) return "answer";
  if (fresh.some((e) => e.id.startsWith("sent:"))) return "unanswered";
  const soon = addDays(args.today, 3);
  const planDays = args.ideas.split("\n").filter((line) => /plan:/i.test(line)).flatMap((line) => line.match(DATE) ?? []);
  if (planDays.some((day) => day >= args.today && day <= soon)) return "idea_day";
  if (args.coming.some((c) => c.day <= addDays(args.today, 1) && !c.leadIn)) return "lead_in";
  return null;
}

/** How a run ends from its last step's status (contract §10): done, skipped, or failed with the status as its code. */
export const runEnd = (status: string): { status: RunStatus; error: string | null } => {
  const ended: RunStatus = status === "ok" || status === "no_actions_due" ? "done" : status === "nothing_new" ? "skipped" : "failed";
  return { status: ended, error: ended === "failed" ? status : null };
};

const NO_COUNTS: SessionCounts = { entriesNew: 0, filesWritten: 0, searches: 0, actionsSaved: 0, actionsRefused: 0, rounds: 0, leadInsMissing: 0, costCents: 0, inputTokens: 0, cachedTokens: 0, outputTokens: 0, reasoningTokens: 0 };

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
    let seen: Set<string> | null = null;
    const stored: GuideAction[] = [];
    for (const r of records) {
      const value = r.value as any;
      if (r.collection === "guide_file" && typeof value?.content === "string") files[r.id] = value.content;
      else if (r.collection === "guide_state" && r.id === seenId(kind) && Array.isArray(value?.seen)) seen = new Set(value.seen.filter((id: unknown) => typeof id === "string"));
      else if (r.collection === "guide_action") {
        const parsed = guideActionSchema.safeParse(value);
        if (parsed.success) stored.push(parsed.data);
      }
    }

    const today = localParts(now, run.timezone).date;
    const { first, standing, entries } = deps.renderEntries(records, now, run.timezone);
    const churchId = churchIdOf(records);
    const around = await deps.aroundEntries(churchId, now);
    const fresh = [...entries, ...around].filter((e) => !seen?.has(e.id)).length;
    const planned = stored.filter((a) => a.day >= today);
    const goals = planGoals(records);

    if (kind === "actions") {
      const why = actionsDue({ actionsSeen: seen, entries: [...entries, ...around], ideas: files["ideas.md"] ?? "", coming: comingReadings(goals, planned, today, 2), today });
      if (!why) {
        await deps.store.addCounts(runId, NO_COUNTS, kind);
        log({ status: "no_actions_due", records: records.length, skipped });
        return "no_actions_due";
      }
    }

    // A quick pass looks only when the person did or said something it has not seen: an answer, a note,
    // a reading, a conversation. What the guide itself sent or offered does not wake it.
    if (kind === "quick" && !entries.some((e) => !seen?.has(e.id) && isTheirs(e))) {
      await deps.store.addCounts(runId, NO_COUNTS, kind);
      log({ status: "nothing_new", records: records.length, skipped });
      return "nothing_new";
    }

    // Nothing new since the last heartbeat: the folder stands, and the actions step decides for itself.
    if (kind === "heartbeat" && fresh === 0) {
      await deps.store.addCounts(runId, NO_COUNTS, kind);
      log({ status: "nothing_new", records: records.length, skipped });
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
      .map((a) => {
        // The notification sent at once also names what reached Home with it, so the phone's icon counts them.
        const also = a.id === result.atOnce?.actionId && result.atOnce.also.length ? { also: result.atOnce.also } : {};
        return { actionId: a.id, sendAt: zonedInstant(a.day, a.time, run.timezone), sealed: deps.sealWith(keys!.push, "guide_push", run.userId, { actionId: a.id, title: a.push!.title, body: a.push!.body, ...also }) };
      });
    const writes = [
      ...folderWrites(result.folder, now),
      { collection: "guide_state", id: seenId(kind), value: { seen: result.seen, updatedAt: now.toISOString() } },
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
