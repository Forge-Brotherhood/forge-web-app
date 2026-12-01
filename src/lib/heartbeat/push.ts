import type { PushPayload, PushResult } from "@/lib/apns";
import { PUSH_COLLECTION, sealJson } from "@/lib/heartbeat/crypto";
import { isDiscreet } from "@/lib/heartbeat/rules";
import type { BeatOutput, Brief } from "@/lib/heartbeat/schemas";
import { NEUTRAL_NOTIFICATION_TEXT, NEUTRAL_NOTIFICATION_TITLE } from "@/lib/heartbeat/terms";

/**
 * The push a heartbeat run sends (plan 7.7, Phase 5). Apple and Google can read a push, so what they
 * carry is fixed neutral text. The real text and where a tap goes travel sealed under the user's brief
 * key in a data field that only the device can open (contract: plan section 15).
 *
 * Privacy: nothing here logs. The result is a count and a code. A failure never throws, so it can never
 * fail the run or touch the outbox item that was already stored.
 */

export const PUSH_TYPE = "heartbeat_push";
export const PUSH_VERSION = "1";
/**
 * The sealed JSON may not pass this many bytes. APNs allows 4096 for the whole payload; this leaves
 * room for the alert, the key id and the base64 growth (4/3) plus the nonce and tag.
 */
export const MAX_SEALED_PLAINTEXT_BYTES = 1500;

/** What the device learns once it opens the sealed field. `text` is absent when the notification must name nothing. */
export type SealedTarget = { goalId: string; activityId?: string; text?: string };

export type PushDeps = {
  /** The user's active iOS tokens. */
  tokensFor: (userId: string) => Promise<string[]>;
  send: (tokens: string[], payload: PushPayload) => Promise<PushResult>;
  /** Called with the tokens the sender reports as invalid. */
  cleanup: (tokens: string[]) => Promise<void>;
};

/** The one post that earned a notification. The budget lets at most one through a day; a run sends one push at most. */
export const notifyPost = (output: Pick<BeatOutput, "posts">) => output.posts.find((p) => p.notify !== undefined);

const bytes = (target: SealedTarget): number => Buffer.byteLength(JSON.stringify(target), "utf8");

/** Cuts the text on a character boundary (never mid surrogate pair), with an ellipsis, until the whole fits. */
export function fitTarget(target: SealedTarget, maxBytes = MAX_SEALED_PLAINTEXT_BYTES): SealedTarget {
  if (target.text === undefined || bytes(target) <= maxBytes) return target;
  const chars = [...target.text];
  for (let keep = chars.length - 1; keep > 0; keep--) {
    const candidate = { ...target, text: `${chars.slice(0, keep).join("")}…` };
    if (bytes(candidate) <= maxBytes) return candidate;
  }
  const { text: _dropped, ...withoutText } = target;
  return withoutText;
}

/** What a result asks to notify about: its heads-up on a heads-up run, otherwise the post that earned it. */
const notification = (output: Pick<BeatOutput, "posts" | "headsUp">): { goalId: string; activityId?: string; text: string } | null => {
  if (output.headsUp) return output.headsUp;
  const post = notifyPost(output);
  // Posts in the general conversation are church-led and never notify.
  return post?.notify && post.goalId ? { goalId: post.goalId, ...(post.activityId ? { activityId: post.activityId } : {}), text: post.notify.text } : null;
};

/** The push for a result, or null when nothing in it earned one. Seals with the key; the caller still owns (and zeroes) it. */
export function buildHeartbeatPush(args: { key: Buffer; userId: string; keyId: string; brief: Brief; output: Pick<BeatOutput, "posts" | "headsUp"> }): PushPayload | null {
  const note = notification(args.output);
  const goal = note && args.brief.goals.find((g) => g.id === note.goalId);
  if (!note || !goal) return null;

  // A discreet goal, or text the rules already replaced with the neutral line, sends no text: the device keeps the neutral one.
  const showText = !isDiscreet(goal) && note.text !== NEUTRAL_NOTIFICATION_TEXT;
  const target = fitTarget({
    goalId: note.goalId,
    ...(note.activityId ? { activityId: note.activityId } : {}),
    ...(showText ? { text: note.text } : {}),
  });

  return {
    title: NEUTRAL_NOTIFICATION_TITLE,
    body: NEUTRAL_NOTIFICATION_TEXT,
    data: { type: PUSH_TYPE, v: PUSH_VERSION, keyId: args.keyId, sealed: sealJson(args.key, args.userId, PUSH_COLLECTION, target) },
  };
}

/** A code for the log. Never text. */
export type PushCode =
  | "none"
  | "off"
  | "no_tokens"
  | "sent"
  | "failed"
  | "error"
  // Held back by the heads-up rules (push-engagement-plan.md §4.2).
  | "paused"
  | "superseded"
  | "here_today"
  | "late"
  | "already_today";

/** Sends the push this run earned, if any. Never throws. */
export async function sendHeartbeatPush(
  deps: PushDeps,
  args: {
    key: Buffer;
    userId: string;
    keyId: string;
    brief: Brief;
    output: Pick<BeatOutput, "posts" | "headsUp">;
    pushEnabled: boolean;
    /** Records the day's push just before it goes. False: one already went today, so this one does not. */
    claimDay?: () => Promise<boolean>;
    /** How Apple should treat a heads-up: when it is no longer worth delivering, and what it replaces. */
    delivery?: { expiresAt: Date; collapseId: string };
  }
): Promise<{ pushed: number; code: PushCode }> {
  try {
    if (!notification(args.output)) return { pushed: 0, code: "none" };
    if (!args.pushEnabled) return { pushed: 0, code: "off" };
    const tokens = await deps.tokensFor(args.userId);
    if (tokens.length === 0) return { pushed: 0, code: "no_tokens" };

    const payload = buildHeartbeatPush(args);
    if (!payload) return { pushed: 0, code: "none" };
    if (args.claimDay && !(await args.claimDay())) return { pushed: 0, code: "already_today" };
    const result = await deps.send(tokens, { ...payload, ...args.delivery });
    if (result.failedTokens.length > 0) await deps.cleanup(result.failedTokens).catch(() => undefined);
    return result.successCount > 0 ? { pushed: 1, code: "sent" } : { pushed: 0, code: "failed" };
  } catch {
    return { pushed: 0, code: "error" };
  }
}
