import { parseReadingRef } from "@/lib/bible/refKey";
import { coverageText, OPEN_CHURCH_PAGE, SEARCH_CHURCH, whoTheyAreText, type ChurchKnowledge } from "@/lib/church/chatKnowledge";

/**
 * The person's church in a chat (church-connector-plan.md §15): the short headline the model is given,
 * the `look_up_church` tool, and the facts a `church_item` card or an occasion line is filled from.
 * Everything here is the church's public information; which church is theirs comes from the app in the
 * request and is never stored or logged.
 */

export type ChurchItemRow = {
  id: string;
  kind: string;
  title: string;
  summary: string;
  startsAt: string | null;
  endsAt: string | null;
  allDay: boolean;
  yearAssumed: boolean;
  passages: string[];
  tags: string[];
  series: string | null;
  url: string | null;
  generic: boolean;
};

export type ChurchForChat = {
  name: string;
  city: string | null;
  host: string | null;
  status: string;
  lastReadAt: Date | null;
  /** As the reader stored it: service times, and the latest message and current series it worked out. */
  about: unknown;
  /** Its stored items, `info` left out. */
  items: ChurchItemRow[];
  /** Its knowledge base, once a first read has finished (church-knowledge-phase2-plan.md). */
  knowledge?: ChurchKnowledge | null;
};

/** Loads the church a request names, and marks it wanted (no user is recorded). */
export type ChurchChatStore = { load: (churchId: string, now: Date) => Promise<ChurchForChat | null> };

export type ChurchContext = {
  status: "has" | "looking" | "not_now" | "none";
  churchId?: string;
  name?: string;
  city?: string;
  involvement?: string;
  askedAt?: string;
  invitedAt?: string;
};

/** What the model was handed in this request, by item id: a card or an occasion may name only these. */
/** An entry of the church's knowledge pages that search_church handed to the model; a church_entry card is filled from it. */
export type ChurchEntry = { id: string; title: string; lines: string[]; url: string | null };

export type HandedOut = { church: { name: string; host: string | null }; items: Map<string, ChurchItemRow>; entries?: Map<string, ChurchEntry> };

export const LOOK_UP_CHURCH = "look_up_church";
const MAX_LOOKUP = 8;
const ABOUT_KINDS = { series: "series", messages: "message", events: "event", ways: "way" } as const;

const day = (s: string | null) => (s ? s.slice(0, 10) : null);

export const isReadable = (church: ChurchForChat | null): church is ChurchForChat => Boolean(church && church.status === "active" && church.lastReadAt);

/** Reading keys in words: "Luke 1:26-38". */
export const passagesInWords = (passages: string[]) => passages.map((p) => parseReadingRef(p)?.reference ?? p);

/** An item still current on the person's day: events not over; everything else as the reader kept it. */
export const isCurrent = (it: ChurchItemRow, today: string) => it.kind !== "info" && (it.kind !== "event" || (day(it.endsAt) ?? day(it.startsAt) ?? today) >= today);

const describe = (it: ChurchItemRow) =>
  [
    `"${it.title}"${it.generic ? " (only a service name)" : ""}`,
    it.startsAt ? day(it.startsAt) : null,
    it.passages.length ? passagesInWords(it.passages).join("; ") : null,
    `[itemId ${it.id}]`,
  ]
    .filter(Boolean)
    .join(", ");

/**
 * The system line about the person's church. For a readable church: its name, the current series and the
 * latest or next message with its passage, about 80 tokens. Otherwise a line saying what Lumen knows, or,
 * when they have no church or are not looking, that church is theirs to raise.
 */
export function churchHeadline(ctx: ChurchContext | undefined, church: ChurchForChat | null, today: string, handedOut: HandedOut): string {
  if (!ctx) return "";
  if (ctx.status === "looking") return "<home_church>They are looking for a church. Do not bring up church yourself; when they raise it, help them look.</home_church>";
  if (ctx.status === "not_now" || ctx.status === "none") {
    const invited = ctx.invitedAt ? ` The last invitation toward a church was on ${ctx.invitedAt.slice(0, 10)}.` : "";
    return `<home_church>They have no home church they want to talk about now. Do not bring up church yourself; an invitation only under the invitation rules.${invited}</home_church>`;
  }
  const knowledge = church?.knowledge ?? null;
  const known = isReadable(church) || knowledge ? church : null;
  const name = (known ? known.name : ctx.name) ?? "their church";
  const city = (known ? known.city : ctx.city) ?? "";
  const lines = [`Their home church: ${name}${city ? `, ${city}` : ""}.`];
  if (ctx.involvement) lines.push(`In their words: "${ctx.involvement}".`);
  if (!known) {
    lines.push("Lumen cannot read its website, so it knows only what they say.");
    return `<home_church>\n${lines.join("\n")}\n</home_church>`;
  }
  handedOut.church = { name: known.name, host: known.host };
  if (knowledge) lines.push(...knowledgeLines(known.name, knowledge));
  if (!isReadable(church)) {
    lines.push(knowledgeToolsLine(known.name));
    return `<home_church>\n${lines.join("\n")}\n</home_church>`;
  }
  const about = (church.about ?? {}) as { currentSeries?: { title?: string } | null; latestMessage?: { id?: string; stale?: boolean } | null };
  const byId = new Map(church.items.map((it) => [it.id, it]));
  const hand = (it: ChurchItemRow) => handedOut.items.set(it.id, it);
  const facts: string[] = [];
  const seriesTitle = about.currentSeries?.title;
  if (seriesTitle) {
    const item = church.items.find((it) => it.kind === "series" && it.title.toLowerCase() === seriesTitle.toLowerCase());
    if (item) hand(item);
    facts.push(`Current series: "${seriesTitle}"${item ? ` [itemId ${item.id}]` : ""}.`);
  }
  const latest = about.latestMessage?.id ? byId.get(about.latestMessage.id) : undefined;
  if (latest) {
    hand(latest);
    facts.push(`Latest message${about.latestMessage?.stale ? " (over three weeks old)" : ""}: ${describe(latest)}.`);
  }
  const next = church.items
    .filter((it) => it.kind === "message" && day(it.startsAt) && day(it.startsAt)! > today)
    .sort((a, b) => a.startsAt!.localeCompare(b.startsAt!))[0];
  if (next) {
    hand(next);
    facts.push(`Next message: ${describe(next)}.`);
  }
  lines.push(`From its public website, read ${church.lastReadAt!.toISOString().slice(0, 10)}. ${facts.join(" ") || "No series or message found."}`);
  lines.push(
    knowledge
      ? knowledgeToolsLine(church.name)
      : `For anything more, call look_up_church. When you pass any of this on, say where it came from ("${church.name}'s site lists…"). If they ask about a sermon, help with the passage, say plainly where Christians read it differently, and point them back to their pastor.`
  );
  return `<home_church>\n${lines.join("\n")}\n</home_church>`;
}

/** Who the church is, in its own words, and what of its site Lumen has not read yet. */
function knowledgeLines(name: string, knowledge: ChurchKnowledge): string[] {
  const lines = [`Lumen keeps pages about ${name} from its public website, last read ${knowledge.readAt.toISOString().slice(0, 10)}.`];
  if (knowledge.whoTheyAre) lines.push(`Who they are, from those pages:\n${whoTheyAreText(knowledge.whoTheyAre)}`);
  const unread = coverageText(knowledge.coverage);
  if (unread) lines.push(`Not read yet: ${unread}`);
  return lines;
}

const knowledgeToolsLine = (name: string) =>
  `For anything more about ${name} (groups, beliefs, events, next steps, who to talk to), call ${SEARCH_CHURCH}; ${OPEN_CHURCH_PAGE} reads a whole page. When you pass any of this on, say where it came from ("${name}'s site lists…"). If they ask about a sermon, help with the passage, say plainly where Christians read it differently, and point them back to their pastor.`;

/** Plural and singular alike: "families" finds "family", "groups" finds "group". */
const stem = (w: string) => w.toLowerCase().replace(/ies$/, "y").replace(/(?<=[a-z]{3})e?s$/, "");
const words = (text: string) => (text.toLowerCase().match(/[a-z0-9]+/g) ?? []).filter((w) => w.length >= 3).map(stem);

/** The default order: series, then messages newest first, then events soonest first, then ways. */
const ORDER = ["series", "message", "event", "way"];
export const byDefault = (a: ChurchItemRow, b: ChurchItemRow) => {
  const k = ORDER.indexOf(a.kind) - ORDER.indexOf(b.kind);
  if (k) return k;
  const da = a.startsAt ?? "";
  const db = b.startsAt ?? "";
  if (a.kind === "message") return db.localeCompare(da);
  if (a.kind === "event") return (da || "9999").localeCompare(db || "9999");
  return 0;
};

/** How to pass these items on, given with them: the model keeps to rules in a result better than in the prompt alone. */
const USE = "Pass on what these say, in the church's words, by the church's name. Name a message by its title and its passage. If you say Christians read a passage differently, point them to their pastor in the same reply. Say nothing of your own about what a thing will be like or whether it suits them, and do not hedge (\"probably\", \"might\", \"looks like\"). Never call one of several the only one, and say nothing about whether they went, will go or will hear it.";

/**
 * Answers `look_up_church`: at most 8 current items of their church (never `info`), newest or soonest
 * first, matched loosely on `query`. When nothing matches the query, the items of that kind are given
 * with `matched: false`, so the model can say there is nothing about it rather than guess.
 */
export function lookUpChurch(argumentsJson: string, church: ChurchForChat | null, today: string, handedOut: HandedOut): string {
  if (!isReadable(church)) return JSON.stringify({ ok: false, reason: "no_church" });
  let args: { about?: unknown; query?: unknown } = {};
  try {
    args = JSON.parse(argumentsJson) ?? {};
  } catch {
    // Treated as a lookup with no filter.
  }
  const kind = typeof args.about === "string" ? ABOUT_KINDS[args.about as keyof typeof ABOUT_KINDS] : undefined;
  const pool = church.items.filter((it) => isCurrent(it, today) && (!kind || it.kind === kind)).sort(byDefault);
  const wanted = typeof args.query === "string" ? [...new Set(words(args.query.slice(0, 200)))] : [];
  const score = (it: ChurchItemRow) => {
    const have = new Set(words([it.title, it.summary, it.series ?? "", ...it.tags, ...passagesInWords(it.passages)].join(" ")));
    return wanted.filter((w) => have.has(w)).length;
  };
  const matching = wanted.length ? pool.filter((it) => score(it) > 0).sort((a, b) => score(b) - score(a)) : pool;
  const matched = !wanted.length || matching.length > 0;
  const items = (matched ? matching : pool).slice(0, MAX_LOOKUP);
  handedOut.church = { name: church.name, host: church.host };
  for (const it of items) handedOut.items.set(it.id, it);
  return JSON.stringify({
    ok: true,
    church: church.name,
    use: USE,
    readOn: church.lastReadAt!.toISOString().slice(0, 10),
    ...(wanted.length ? { matched } : {}),
    items: items.map((it) => ({
      itemId: it.id,
      kind: it.kind,
      title: it.title,
      ...(it.generic ? { titleIsOnlyAServiceName: true } : {}),
      ...(it.startsAt ? { startsAt: it.startsAt } : {}),
      ...(it.endsAt ? { endsAt: it.endsAt } : {}),
      ...(it.passages.length ? { passages: it.passages.map((p) => ({ refKey: p, reference: parseReadingRef(p)?.reference ?? p })) } : {}),
      ...(it.series ? { series: it.series } : {}),
      ...(it.summary ? { summary: it.summary } : {}),
      ...(it.tags.length ? { tags: it.tags } : {}),
    })),
  });
}

/** The words for an item's kind on its card. */
export const KIND_LABEL: Record<string, string> = { series: "Series", message: "Message", event: "Event", way: "Get involved" };

export const hostOf = (url: string | null, fallback: string | null) => {
  try {
    return url ? new URL(url).hostname.replace(/^www\./, "") : fallback;
  } catch {
    return fallback;
  }
};

/** The source shown on a card: the item's own site, else the church's. */
export const sourceHost = (it: ChurchItemRow, church: { host: string | null }) => hostOf(it.url, church.host);

/** Our copy of the church site's icon for a card whose source is the church's own site (as answer sources do). */
export const churchIcon = (source: string | null, church: { host: string | null }) =>
  source && church.host && source === church.host ? `/api/church-icon/${encodeURIComponent(source)}` : null;

/** "Alongside The Nativity at Northside Community Church", for a card that a church item is the occasion of. */
export function occasionLine(it: ChurchItemRow, churchName: string): string {
  if (it.kind === "event" || it.kind === "way") return `For ${it.title} at ${churchName}`;
  if (it.kind === "message" && it.generic) return `Alongside the message at ${churchName}`;
  return `Alongside ${it.title} at ${churchName}`;
}

/**
 * Whether a reading reads a church item's passage: the passage itself, or the chapter (or run of chapters)
 * it is in, so a goal's own schedule (LUK:1) can go with a message on Luke 1:26-38.
 */
export const readsPassage = (readingRef: string, passage: string): boolean => {
  const reading = parseReadingRef(readingRef)?.refKey;
  const p = parseReadingRef(passage)?.refKey;
  if (!reading || !p) return false;
  if (reading === p) return true;
  const [book, chapters, verses] = reading.split(":");
  const [pBook, pChapter] = p.split(":");
  if (verses || book !== pBook) return false;
  const [first, last = first] = chapters.split("-").map(Number);
  return Number(pChapter) >= first && Number(pChapter) <= last;
};
