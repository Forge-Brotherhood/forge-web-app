import type { Tier } from "./config";
import type { SessionCounts, StepKind } from "./session";

/**
 * Everything the guide's runs keep in the database, behind one interface, so the cron and the steps
 * are tested with an in-memory store. Only ids, times, flags, counts, codes and sealed push text pass
 * through here.
 */

export type GuideStateRow = {
  timezone: string;
  quietStart: string;
  quietEnd: string;
  sendTimes: Date[];
  pushEnabled: boolean;
  nextRunAt: Date;
  lastRunAt: Date | null;
};

/** A person claimed by the cron. Held (claimedUntil) until the lock passes. */
export type ClaimedPerson = {
  userId: string;
  timezone: string;
  /** Due for a full run when this has come; otherwise claimed for a quick pass. */
  nextRunAt: Date;
  lastRunAt: Date | null;
  runsToday: number;
  dayKey: string | null;
  passesThisMonth: number;
  monthKey: string | null;
};

/** A due notification, already marked sent so no other cron sends it. */
export type DueSend = { id: string; userId: string; sealed: string; sendAt: Date; pushEnabled: boolean };

export type RunInfo = {
  userId: string;
  tier: Tier;
  kind: RunKind;
  status: string;
  timezone: string;
  quietStart: string;
  quietEnd: string;
  sendTimes: Date[];
};

export type RunStatus = "done" | "skipped" | "failed";

/** Plus: a full run (heartbeat, then actions) or a quick pass (actions only). Free: a light pass. */
export type RunKind = "full" | "quick" | "light";

export interface GuideStore {
  // Device-facing
  getState(userId: string): Promise<GuideStateRow | null>;
  /** Creates the state (first run due now) or updates what the phone sends. */
  putState(userId: string, input: { timezone: string; sendTimes: Date[]; pushEnabled: boolean }, now: Date): Promise<GuideStateRow>;
  /** Brings the next quick pass to `at` unless it is already sooner. False when there is no state. */
  nudge(userId: string, at: Date, now: Date): Promise<boolean>;
  grantExpiresAt(userId: string): Promise<Date | null>;

  // Cron
  /** Deletes lapsed grants, and nothing else. */
  sweepLapsedGrants(now: Date): Promise<number>;
  /** Marks pending sends due before `lateBefore` expired. */
  expireLateSends(lateBefore: Date): Promise<number>;
  /** Pending sends due between `notBefore` and `now`, marked sent at once. */
  claimDueSends(now: Date, notBefore: Date, limit: number): Promise<DueSend[]>;
  /** A claimed send that did not go: held (push off, no device) or back to pending (to try again). */
  markSend(id: string, state: "held" | "pending"): Promise<void>;
  /**
   * People due now with a live grant, locked until `lockUntil` (FOR UPDATE SKIP LOCKED): due for a full
   * run, or for a quick pass with a shared record changed since their last run.
   */
  claimDue(now: Date, lockUntil: Date, limit: number): Promise<ClaimedPerson[]>;
  /** Creates a queued run and moves the person's next run and quick pass, counting a Plus run on its day. */
  openRun(userId: string, run: { tier: Tier; kind: RunKind; now: Date; nextRunAt: Date; nextQuickAt: Date | null; dayKey: string; runsToday: number }): Promise<string>;
  /** Ends runs still queued or running that started before `startedBefore` as failed with code "stale", and releases their people's claims. Returns how many. */
  endStaleRuns(startedBefore: Date, now: Date): Promise<number>;
  /** Puts a person back with a later next run, and no quick pass until a full run sets one. */
  release(userId: string, nextRunAt: Date, now: Date): Promise<void>;

  // Steps
  loadRun(runId: string): Promise<RunInfo | null>;
  /** Queued becomes running. Returns the run's kind, or null when it is missing or already ended. */
  markRunning(runId: string): Promise<RunKind | null>;
  /** Adds a step's counts to the run's totals and keeps them under the step's name; "lead_in" is a full run's lead-in call, with its error code if it failed. */
  addCounts(runId: string, counts: SessionCounts & { error?: string }, step: StepKind | "lead_in"): Promise<void>;
  /** Counts a free pass in the person's local month. */
  countPass(userId: string, monthKey: string): Promise<void>;
  createSends(userId: string, sends: { actionId: string; sendAt: Date; sealed: string }[]): Promise<void>;
  /** Ends a run. A failed run keeps the first error code it was given. */
  endRun(runId: string, status: RunStatus, error: string | null, now: Date): Promise<void>;
}
