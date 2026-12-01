import { byDefault, isCurrent, isReadable, type ChurchChatStore, type ChurchItemRow } from "@/lib/church/chatChurch";
import { companionsFor, type Companion } from "@/lib/church/companion";

/**
 * The person's church as a heartbeat beat sees it (church-connector-plan.md §16.2). The device's beat and
 * the server's run both load it here. Which church is theirs comes from the brief and is never stored or
 * logged; loading marks the church wanted, with no user recorded.
 */

export const STALE_READ_MS = 48 * 3_600_000;
export const RAISED_WINDOW_DAYS = 60;
const MAX_BEAT_ITEMS = 8;

export type BeatChurch = {
  name: string;
  host: string | null;
  /** Read more than 48 hours ago: its news is not offered. */
  stale: boolean;
  /** Up to 8 current items, none raised in the last 60 days, newest or soonest first. Empty when stale. */
  items: ChurchItemRow[];
  /** The church's next message has a known passage (for the Sunday "ahead" window). */
  nextPassageKnown: boolean;
  /** The church's latest message is known (for the Sunday "after" window). */
  latestKnown: boolean;
  /** The next and latest messages, when they are among `items`: the read-ahead and stay-with-Sunday moves go with these. */
  nextMessageId?: string;
  latestMessageId?: string;
  /** Series a companion study may be offered for now, each with its reading built in code. */
  companions: Companion[];
};

/** What the loader reads of the brief: its church, and every goal's ledger. */
type Entry = { type: string; scheduledFor: string; postedAt?: string; occasion?: { itemId: string } };
export type BriefForChurch = {
  church?: { status: string; churchId?: string };
  goals: Array<{ activities: Entry[] }>;
  general?: { activities: Entry[] };
};

/** Every ledger entry, the goals' and the general conversation's. */
const ledgerOf = (brief: BriefForChurch): Entry[] => [...brief.goals.flatMap((g) => g.activities), ...(brief.general?.activities ?? [])];

/** The item ids raised since `since` (a day, yyyy-MM-dd): every ledger entry with an occasion or an invite. */
export const raisedSince = (brief: BriefForChurch, since: string): Set<string> =>
  new Set(ledgerOf(brief).filter((a) => a.occasion?.itemId && (a.postedAt ?? a.scheduledFor).slice(0, 10) >= since).map((a) => a.occasion!.itemId));

const day = (s: string | null) => (s ? s.slice(0, 10) : null);

/** `today` is the person's local day. Null when the brief names no church to read, or it cannot be read. */
export async function loadBeatChurch(brief: BriefForChurch, now: Date, today: string, store: ChurchChatStore): Promise<BeatChurch | null> {
  const ref = brief.church;
  if (ref?.status !== "has" || !ref.churchId) return null;
  const church = await store.load(ref.churchId, now);
  if (!isReadable(church)) return null;
  const about = (church.about ?? {}) as { latestMessage?: { id?: string } | null };
  const nextPassageKnown = church.items.some((it) => it.kind === "message" && day(it.startsAt) && day(it.startsAt)! > today && it.passages.length > 0);
  const latestKnown = Boolean(about.latestMessage?.id && church.items.some((it) => it.id === about.latestMessage!.id));
  const stale = now.getTime() - church.lastReadAt!.getTime() > STALE_READ_MS;
  const since = new Date(Date.parse(`${today}T00:00:00Z`) - RAISED_WINDOW_DAYS * 86_400_000).toISOString().slice(0, 10);
  const raised = raisedSince(brief, since);
  const current = church.items.filter((it) => isCurrent(it, today) && !raised.has(it.id));
  const items = stale ? [] : current.sort(byDefault).slice(0, MAX_BEAT_ITEMS);
  const next = church.items
    .filter((it) => it.kind === "message" && day(it.startsAt) && day(it.startsAt)! > today)
    .sort((a, b) => a.startsAt!.localeCompare(b.startsAt!))[0];
  const offered = new Set(ledgerOf(brief).filter((a) => a.type === "companion" && a.occasion?.itemId).map((a) => a.occasion!.itemId));
  // A companion is built from the whole church (its messages give the reading), for a series not raised lately and never offered.
  const companions = stale ? [] : companionsFor(church.items, today, offered).filter((c) => !raised.has(c.itemId));
  for (const c of companions) if (!items.some((it) => it.id === c.itemId)) items.push(church.items.find((it) => it.id === c.itemId)!);
  return {
    name: church.name,
    host: church.host,
    stale,
    items,
    nextPassageKnown,
    latestKnown,
    ...(next && items.some((it) => it.id === next.id) ? { nextMessageId: next.id } : {}),
    ...(latestKnown && items.some((it) => it.id === about.latestMessage!.id) ? { latestMessageId: about.latestMessage!.id } : {}),
    companions,
  };
}
