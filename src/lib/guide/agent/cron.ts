import type { PushPayload, PushResult } from "@/lib/apns";
import { localParts } from "@/lib/heartbeat/rules";
import { NEUTRAL_NOTIFICATION_TEXT, NEUTRAL_NOTIFICATION_TITLE } from "@/lib/heartbeat/terms";
import { CLAIM_LOCK_MS, SEND_LATE_MS, STALE_RUN_MS, type Tier } from "./config";
import type { GuideStore } from "./store";
import { capReached, nextDue, nextQuick, runsTodayAfter } from "./tiers";

/**
 * One call of the guide's cron (heartbeat-agent-contract.md §7, §10): sweep lapsed grants, send the
 * notifications that are due as they were sealed, expire those too late, then claim the people who
 * are due and start a run for each. Nothing is unwrapped here.
 *
 * Privacy: logs and the result carry counts and codes only.
 */

export const GUIDE_PUSH_TYPE = "guide_push";
const MAX_SENDS = 200;
const MAX_CLAIMS = 50;

export type CronDeps = {
  store: GuideStore;
  enabled: boolean;
  isPlus: (userId: string) => Promise<boolean>;
  startWorkflow: (runId: string) => Promise<void>;
  push: {
    tokensFor: (userId: string) => Promise<string[]>;
    send: (tokens: string[], payload: PushPayload) => Promise<PushResult>;
    cleanup: (tokens: string[]) => Promise<void>;
  };
  log: (event: Record<string, string | number | boolean>) => void;
  now: () => Date;
};

export type CronSummary = { enabled: boolean; lapsed: number; stale: number; expired: number; sent: number; held: number; unsent: number; claimed: number; started: number; capped: number; failed: number };

const errorName = (error: unknown) => (error instanceof Error ? error.name : "unknown");

/** The push as Apple sees it: neutral words, and the real ones sealed for the phone. */
export const guidePushPayload = (sealed: string, sendAt: Date): PushPayload => ({
  title: NEUTRAL_NOTIFICATION_TITLE,
  body: NEUTRAL_NOTIFICATION_TEXT,
  data: { type: GUIDE_PUSH_TYPE, v: "1", sealed },
  expiresAt: new Date(sendAt.getTime() + SEND_LATE_MS),
});

export async function runGuideCron(deps: CronDeps): Promise<CronSummary> {
  const { store, log } = deps;
  const summary: CronSummary = { enabled: deps.enabled, lapsed: 0, stale: 0, expired: 0, sent: 0, held: 0, unsent: 0, claimed: 0, started: 0, capped: 0, failed: 0 };

  // Deleting a lapsed grant is always safe, so it happens with the switch off too.
  summary.lapsed = await store.sweepLapsedGrants(deps.now());
  if (!deps.enabled) {
    log({ tag: "guide.cron", ...summary });
    return summary;
  }

  const now = deps.now();
  // A run whose Workflow died between steps would otherwise stay running, and its person held.
  summary.stale = await store.endStaleRuns(new Date(now.getTime() - STALE_RUN_MS), now);
  summary.expired = await store.expireLateSends(new Date(now.getTime() - SEND_LATE_MS));
  for (const due of await store.claimDueSends(now, new Date(now.getTime() - SEND_LATE_MS), MAX_SENDS)) {
    try {
      const tokens = due.pushEnabled ? await deps.push.tokensFor(due.userId) : [];
      if (tokens.length === 0) {
        await store.markSend(due.id, "held");
        summary.held++;
        continue;
      }
      const result = await deps.push.send(tokens, guidePushPayload(due.sealed, due.sendAt));
      if (result.failedTokens.length) await deps.push.cleanup(result.failedTokens).catch(() => undefined);
      if (result.successCount > 0) summary.sent++;
      else {
        await store.markSend(due.id, "pending");
        summary.unsent++;
      }
    } catch (error) {
      await store.markSend(due.id, "pending").catch(() => undefined);
      summary.unsent++;
      log({ tag: "guide.send", sendId: due.id, outcome: "error", error: errorName(error) });
    }
  }

  const claimed = await store.claimDue(now, new Date(now.getTime() + CLAIM_LOCK_MS), MAX_CLAIMS);
  summary.claimed = claimed.length;
  for (const person of claimed) {
    try {
      const tier: Tier = (await deps.isPlus(person.userId).catch(() => false)) ? "plus" : "free";
      // Claimed before the full run is due: a quick pass, which is for Plus only.
      const full = person.nextRunAt.getTime() <= now.getTime();
      if (capReached(tier, person, now) || (!full && tier !== "plus")) {
        await store.release(person.userId, full ? nextDue(tier, now, person.timezone) : person.nextRunAt, now);
        summary.capped++;
        continue;
      }
      const today = localParts(now, person.timezone).date;
      const runId = await store.openRun(person.userId, {
        tier,
        kind: tier === "free" ? "light" : full ? "full" : "quick",
        now,
        nextRunAt: full ? nextDue(tier, now, person.timezone) : person.nextRunAt,
        nextQuickAt: tier === "plus" ? nextQuick(now, person.timezone) : null,
        dayKey: today,
        runsToday: runsTodayAfter(person, today),
      });
      try {
        await deps.startWorkflow(runId);
        summary.started++;
        log({ tag: "guide.cron", event: "started", runId, userId: person.userId, tier, kind: tier === "free" ? "light" : full ? "full" : "quick" });
      } catch (error) {
        await store.endRun(runId, "failed", `start:${errorName(error)}`, now);
        summary.failed++;
      }
    } catch (error) {
      summary.failed++;
      log({ tag: "guide.cron", event: "claim_failed", userId: person.userId, error: errorName(error) });
    }
  }

  log({ tag: "guide.cron", ...summary });
  return summary;
}
