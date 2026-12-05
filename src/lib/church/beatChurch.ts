import { byDefault, isCurrent, isReadable, type ChurchChatStore, type ChurchEntry, type ChurchItemRow, type HandedOut } from "@/lib/church/chatChurch";
import { coverageText, searchChurch, type ChurchKnowledgeStore } from "@/lib/church/chatKnowledge";
import { companionsFor, type Companion } from "@/lib/church/companion";
import { excerptKey } from "@/lib/heartbeat/activityRegistry";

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
  /** Its knowledge pages have been read, so they can be searched for the goals. */
  searchable: boolean;
  /** Some of its directories are only partly read, so nothing may be called the only one. */
  partial: boolean;
};

/** What the loader reads of the brief: its church, and every goal's ledger (and words, for the search). */
type Entry = { type: string; scheduledFor: string; postedAt?: string; occasion?: { itemId: string } };
export type BriefForChurch = {
  church?: { status: string; churchId?: string };
  goals: Array<{ id: string; title: string; why?: string; activities: Entry[] }>;
  general?: { activities: Entry[] };
};

/** Every ledger entry, the goals' and the general conversation's. */
const ledgerOf = (brief: BriefForChurch): Entry[] => [...brief.goals.flatMap((g) => g.activities), ...(brief.general?.activities ?? [])];

/** The item ids raised since `since` (a day, yyyy-MM-dd): every ledger entry with an occasion or an invite. */
export const raisedSince = (brief: BriefForChurch, since: string): Set<string> =>
  new Set(ledgerOf(brief).filter((a) => a.occasion?.itemId && (a.postedAt ?? a.scheduledFor).slice(0, 10) >= since).map((a) => a.occasion!.itemId));

const day = (s: string | null) => (s ? s.slice(0, 10) : null);

/** The first day of the 60-day window, from the person's local day. */
const raisedFrom = (today: string) => new Date(Date.parse(`${today}T00:00:00Z`) - RAISED_WINDOW_DAYS * 86_400_000).toISOString().slice(0, 10);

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
  const raised = raisedSince(brief, raisedFrom(today));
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
    searchable: Boolean(church.knowledge),
    partial: Boolean(church.knowledge && coverageText(church.knowledge.coverage)),
  };
}

// MARK: - Entries from the knowledge pages (home-connections-proposal.md §2, Phase 1)

/**
 * Provisional: a chunk less similar than this to a goal's words is never shown to the model. To be set
 * from the heartbeat evals against real churches' pages, not by guess (home-connections-proposal.md §4).
 */
export const ENTRY_SIMILARITY_FLOOR = 0.45;
const ENTRIES_PER_GOAL = 2;

/** An entry of the church's pages found for one goal. Its id is the stable key, never `<file>#<position>`. */
export type BeatEntry = ChurchEntry & { goalId: string };

/**
 * The key an entry is raised under: its page file and a hash of the file and heading, at most 64
 * characters so the phone keeps it whole in the ledger. An entry's position changes when its page is
 * rewritten; its heading does not.
 */
export const entryKey = (file: string, heading: string): string => `${file.slice(0, 51)}#${excerptKey(`${file}\n${heading}`)}`;

/**
 * Searches the church's pages with each goal's title and why, and keeps up to two current entries per
 * goal above the similarity floor, none raised in the last 60 days and only those with checked lines.
 * The goal's words are embedded for this beat only: never logged or stored.
 */
export async function findBeatEntries(
  brief: BriefForChurch,
  goalIds: string[],
  church: { name: string; host: string | null },
  today: string,
  store: ChurchKnowledgeStore
): Promise<BeatEntry[]> {
  const churchId = brief.church?.churchId;
  if (!churchId) return [];
  const floored: ChurchKnowledgeStore = {
    ...store,
    nearest: async (...args) => (await store.nearest(...args)).filter((c) => (c.similarity ?? 0) >= ENTRY_SIMILARITY_FLOOR),
  };
  const raised = raisedSince(brief, raisedFrom(today));
  const found: BeatEntry[] = [];
  for (const goal of brief.goals.filter((g) => goalIds.includes(g.id))) {
    const query = [goal.title, goal.why].filter(Boolean).join(". ");
    const handedOut: HandedOut = { church, items: new Map() };
    const result = JSON.parse(await searchChurch(JSON.stringify({ query }), churchId, church.name, floored, today, handedOut)) as {
      sections?: Array<{ page: string; entryId?: string }>;
    };
    let kept = 0;
    for (const section of result.sections ?? []) {
      const facts = section.entryId ? handedOut.entries?.get(section.entryId) : undefined;
      if (!facts?.lines.length || kept >= ENTRIES_PER_GOAL) continue;
      const id = entryKey(section.page, facts.title);
      if (raised.has(id) || found.some((e) => e.id === id)) continue;
      found.push({ ...facts, id, goalId: goal.id });
      kept += 1;
    }
  }
  return found;
}
