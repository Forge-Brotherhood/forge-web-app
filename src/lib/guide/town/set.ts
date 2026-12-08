import { randomUUID } from "crypto";
import type { HandedOut } from "@/lib/church/chatChurch";
import { NUDGE_LANGUAGE, OBSERVATION_CLAIM, sensitiveFamilies } from "@/lib/heartbeat/terms";
import { resolveShowBlockCall, type GuideBlock, type GuideBlockKind } from "@/lib/guide/uiBlocks";
import type { AroundEntry } from "./entries";

/**
 * A town set item (heartbeat-agent-contract.md §12): an action in the shape of §6 without id, runId, day,
 * time, follows and plan.guess, checked in code before it is saved. A refused item is dropped with its
 * reason; the reason names a rule, never the item's words.
 */

export const SET_BLOCK_KINDS: GuideBlockKind[] = ["passage_card", "prayer_card", "table", "church_item"];
const MAX_OPENING_CHARS = 6000;
const MAX_BLOCKS = 8;
const MAX_CHOICES = 4;
const MAX_UNTIL_DAYS = 28;
const CHIP_SOURCES = new Set(["goal", "church", "note", "passage", "label"]);
/** Who a block is resolved for: no person, so a passage is shown in the provider's default translation. */
const NO_PERSON = "town-set";

type Segment = { kind: "text"; text: string } | { kind: "block"; block: GuideBlock };
export type SetAction = {
  createdAt: string;
  idea: string;
  thread: string;
  surface: "conversation";
  push: { title: string; body: string } | null;
  card: { title: string; body: string; chips: Array<{ source: string; text: string }> } | null;
  opening: Segment[];
  choices: string[];
  plan: { after: string; until: string; learns: string; why: string };
  target: null;
  activity: null;
};

export type SetContext = {
  /** The entries the writer was given, by id. */
  entries: Map<string, AroundEntry>;
  /** Each church's items, for church_item cards. */
  handedOut: HandedOut[];
  today: string;
  now: Date;
  resolveBlock?: typeof resolveShowBlockCall;
};

export type SetCheck = { ok: true; action: SetAction; sourceItemIds: string[] } | { ok: false; reason: string };

/** ISO week of a day, e.g. "2026-W49". */
export function weekKey(now: Date): string {
  const d = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));
  const weekday = d.getUTCDay() || 7;
  d.setUTCDate(d.getUTCDate() + 4 - weekday);
  const yearStart = Date.UTC(d.getUTCFullYear(), 0, 1);
  const week = Math.ceil(((d.getTime() - yearStart) / 86_400_000 + 1) / 7);
  return `${d.getUTCFullYear()}-W${String(week).padStart(2, "0")}`;
}

export const addDays = (day: string, n: number) => new Date(Date.parse(`${day}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);

const text = (v: unknown, max: number) => (typeof v === "string" && v.trim() && v.trim().length <= max ? v.trim() : null);

/** A web address as compared: no closing punctuation or slash. */
export const urlKey = (url: string) => url.replace(/[).,;:!?'"\]]+$/, "").replace(/\/$/, "");
const URL_RE = /https?:\/\/[^\s<>"'`)\]\\]+/g;

function stringsIn(value: unknown, out: string[] = []): string[] {
  if (typeof value === "string") out.push(value);
  else if (Array.isArray(value)) for (const v of value) stringsIn(v, out);
  else if (value && typeof value === "object") for (const v of Object.values(value)) stringsIn(v, out);
  return out;
}

/** Every http(s) address in a value, as compared. */
export const urlsIn = (value: unknown): string[] => stringsIn(value).flatMap((s) => [...s.matchAll(URL_RE)].map((m) => urlKey(m[0])));

/** Lock-screen and Home wording the heartbeat's terms forbid: a heavy subject, pressure, or a claim to have watched. */
const badShortText = (s: string) => sensitiveFamilies(s).size > 0 || NUDGE_LANGUAGE.test(s) || OBSERVATION_CLAIM.test(s);

/** Checks one item the writer returned and builds its action. */
export async function checkSetItem(raw: unknown, ctx: SetContext): Promise<SetCheck> {
  const r = (raw ?? {}) as Record<string, any>;
  const refuse = (reason: string): SetCheck => ({ ok: false, reason });

  const sources = Array.isArray(r.sources) ? r.sources.map((s: unknown) => ctx.entries.get(String(s))).filter((e: AroundEntry | undefined): e is AroundEntry => Boolean(e?.ref)) : [];
  if (!sources.length || sources.length !== r.sources.length) return refuse("sources: every source must be a [town:…] or [church:…] entry id");
  const idea = text(r.idea, 200);
  const thread = text(r.thread, 60);
  if (!idea || !thread) return refuse("idea and thread are required");

  let push: SetAction["push"] = null;
  if (r.push) {
    const [title, body] = [text(r.push.title, 80), text(r.push.body, 200)];
    if (!title || !body) return refuse("push needs a title and a body");
    push = { title, body };
  }
  let card: SetAction["card"] = null;
  if (r.card) {
    const [title, body] = [text(r.card.title, 80), text(r.card.body, 400)];
    const chips = Array.isArray(r.card.chips) ? r.card.chips : [];
    if (!title || !body) return refuse("card needs a title and a body");
    if (chips.length > 2 || chips.some((c: any) => !CHIP_SOURCES.has(c?.source) || !text(c?.text, 40))) return refuse("card chips: at most 2, each with a known source and short text");
    card = { title, body, chips: chips.map((c: any) => ({ source: c.source, text: c.text.trim() })) };
  }
  for (const s of [push?.title, push?.body, card?.title, card?.body, ...(card?.chips.map((c) => c.text) ?? [])]) {
    if (s && badShortText(s)) return refuse("push or card wording is not safe for a lock screen or Home");
  }

  const opening: Segment[] = [];
  let chars = 0;
  for (const seg of Array.isArray(r.opening) ? r.opening : []) {
    if (seg?.kind === "text" && typeof seg.text === "string" && seg.text.trim()) {
      chars += seg.text.length;
      opening.push({ kind: "text", text: seg.text.trim() });
    } else if (seg?.kind === "block" && seg.block && typeof seg.block === "object") {
      if (opening.filter((s) => s.kind === "block").length >= MAX_BLOCKS) return refuse(`opening: at most ${MAX_BLOCKS} cards`);
      const resolved = await resolveBlock(seg.block, ctx);
      if (!resolved.ok) return refuse(`opening card refused: ${resolved.reason}`);
      opening.push({ kind: "block", block: resolved.block });
    } else return refuse("opening: each segment is text or a block");
  }
  if (!opening.some((s) => s.kind === "text")) return refuse("opening has no text");
  if (chars > MAX_OPENING_CHARS) return refuse(`opening text is over ${MAX_OPENING_CHARS} characters`);

  const choices = Array.isArray(r.choices) ? r.choices.map((c: unknown) => text(c, 60)) : [];
  if (choices.length < 2 || choices.length > MAX_CHOICES || choices.some((c: string | null) => !c)) return refuse(`choices: 2 to ${MAX_CHOICES} short answers`);

  const plan = r.plan ?? {};
  const until = typeof plan.until === "string" && /^\d{4}-\d{2}-\d{2}$/.test(plan.until) ? plan.until : null;
  if (!until || until < ctx.today || until > addDays(ctx.today, MAX_UNTIL_DAYS)) return refuse(`plan.until must be a day from today to ${MAX_UNTIL_DAYS} days ahead`);
  const after = text(plan.after, 1000);
  const why = text(plan.why, 1000);
  if (!after || !why) return refuse("plan.after and plan.why are required");

  const action: SetAction = {
    createdAt: ctx.now.toISOString(),
    idea,
    thread,
    surface: "conversation",
    push,
    card,
    opening,
    choices: choices as string[],
    plan: { after, until, learns: typeof plan.learns === "string" ? plan.learns.trim().slice(0, 1000) : "", why },
    target: null,
    activity: null,
  };

  // Every address must come from the store; and an item whose sources have addresses gives one of them.
  const known = new Set([...ctx.entries.values()].map((e) => e.url).filter((u): u is string => Boolean(u)).map(urlKey));
  const used = urlsIn(action);
  if (used.some((u) => !known.has(u))) return refuse("an address is not one the entries give");
  const own = sources.map((s) => s.url).filter((u): u is string => Boolean(u)).map(urlKey);
  if (own.length && !used.some((u) => own.includes(u))) return refuse("the item does not give its source's address");

  return { ok: true, action, sourceItemIds: [...new Set(sources.map((s) => s.ref!))] };
}

/** A card through the chat's own checks. A church_item names its entry id, which is turned into the item's id first. */
async function resolveBlock(block: Record<string, unknown>, ctx: SetContext) {
  let args = block;
  let handedOut: HandedOut | undefined;
  if (block.kind === "church_item") {
    const ref = ctx.entries.get(String(block.itemId))?.ref;
    const itemId = ref?.startsWith("church:") ? ref.slice("church:".length) : String(block.itemId);
    handedOut = ctx.handedOut.find((h) => h.items.has(itemId));
    args = { ...block, itemId };
  }
  return (ctx.resolveBlock ?? resolveShowBlockCall)({ argumentsJson: JSON.stringify(args), allowedKinds: SET_BLOCK_KINDS, userId: NO_PERSON, blockId: randomUUID(), handedOut });
}

/**
 * The set as the route returns it: each action with its row id as `setItemId`. Items made from another
 * church's items, and items past their last useful day, are left out.
 */
export function currentSet(rows: Array<{ id: string; action: unknown; sourceItemIds: string[] }>, ownItemIds: Set<string>, today: string): unknown[] {
  return rows
    .filter((r) => r.sourceItemIds.every((ref) => !ref.startsWith("church:") || ownItemIds.has(ref.slice("church:".length))))
    .filter((r) => String((r.action as SetAction)?.plan?.until ?? "") >= today)
    .map((r) => ({ setItemId: r.id, ...(r.action as object) }));
}
