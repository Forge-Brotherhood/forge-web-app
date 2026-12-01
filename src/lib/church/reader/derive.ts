// Worked out in code, never by the model: what is not a sermon, duplicates and the same sermon from
// several sources, "latest" and "current", series named in titles, and which items are still current.

export type ItemKind = "series" | "message" | "event" | "way" | "info";
export type FromSource = "page" | "podcast" | "youtube" | "calendar" | "ical";

export type ReaderItem = {
  kind: ItemKind;
  title: string;
  summary: string;
  startsAt: string | null;
  endsAt: string | null;
  yearAssumed: boolean;
  passages: string[];
  tags: string[];
  series?: string;
  url: string;
  /** A feed title that is only a date or a service name ("Live!", "Sunday Service 11/29/26"). */
  generic: boolean;
  fromSource: FromSource;
  /** Dated by when it was put online, not when it was preached or streamed. */
  uploadDate?: boolean;
  durationSec?: number;
  scheduled?: boolean;
  /** A series the page itself calls the current one. */
  current?: boolean;
  /** Its date was stated without a year and has passed. */
  past?: boolean;
  /** The first lines of a feed entry's description: a sermon title a generic stream title leaves out, or a funeral. */
  description?: string;
};

export type LatestMessage = { title: string; startsAt: string; passages: string[]; series: string | null; url: string; generic?: true; stale?: true };
export type CurrentSeries = { title: string; url: string; from: "page" | "latestMessage" | "dates"; stale?: true };

const STALE_DAYS = 21;
const KEEP_MESSAGE_DAYS = 42;
const MIN_SERMON_SEC = 600; // a video or episode under 10 minutes is a clip or a prayer, not a service or sermon
const MERGE_DAYS = 7;

export const day = (s: string | null | undefined): string | null => (typeof s === "string" ? s.slice(0, 10) : null);
export const normTitle = (t: string) =>
  String(t)
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "")
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
const daysBetween = (a: string, b: string) => Math.round((Date.parse(b) - Date.parse(a)) / 86_400_000);

const GENERIC_WORDS =
  /\b(live|livestream|livestreamed|stream|streaming|streamed|sunday|saturday|wednesday|morning|evening|night|service|services|worship|gathering|mass|online|church|traditional|contemporary|celebration|full|broadcast|am|pm|the|at|of|and|on|in|our|with|welcome|to|week|part|jan|feb|mar|apr|may|jun|jul|aug|sep|sept|oct|nov|dec|january|february|march|april|june|july|august|september|october|november|december|st|nd|rd|th)\b/g;

export function isGenericTitle(title: string, churchName = ""): boolean {
  let t = normTitle(title);
  for (const w of normTitle(churchName).split(" ")) if (w.length > 2) t = t.replace(new RegExp(`\\b${w}\\b`, "g"), " ");
  t = t.replace(/\d+/g, " ").replace(GENERIC_WORDS, " ").replace(/\s+/g, " ").trim();
  return t.replace(/\s/g, "").length < 3;
}

/** Funerals and memorials are never kept, of any kind; nor test streams. */
const NEVER_KEPT = /\b(funeral|memorial(?! day)|celebration of (?:the )?life|home ?going|in loving memory|graveside|visitation for|test (?:stream|broadcast)|stream test)\b/i;

/** Things that are not a service or a sermon, or must never be stored at all. A stream's title can be only
 * the church's name, so the first lines of its description are checked too. */
export function notKept(it: ReaderItem): boolean {
  if (NEVER_KEPT.test(it.title) || NEVER_KEPT.test(it.description ?? "")) return true;
  return it.kind === "message" && it.durationSec !== undefined && it.durationSec > 0 && it.durationSec < MIN_SERMON_SEC;
}

/** Two addresses are the same when they match after removing the fragment and tracking parameters. */
export function addressKey(u: string): string {
  try {
    const x = new URL(u);
    x.hash = "";
    for (const k of [...x.searchParams.keys()]) if (/^(utm_.*|fbclid|gclid)$/i.test(k)) x.searchParams.delete(k);
    return x.origin.toLowerCase() + x.pathname.replace(/\/$/, "") + x.search;
  } catch {
    return String(u ?? "").replace(/#.*$/, "").replace(/\/$/, "");
  }
}

/** How much a message's date can be trusted: the page, then a stream's actual start, then an upload date. */
const dateRank = (it: ReaderItem) => (!it.startsAt ? 0 : it.fromSource === "page" ? 3 : it.uploadDate ? 1 : 2);

/** A title without what sources add around it: a passage, a date, a preacher after a separator. */
const titleStem = (t: string) => normTitle(String(t).split(/\s[|–—-]\s|:\s/)[0]);

/** The same sermon from two sources: one title starts with the other's stem, and the dates are close. */
function sameSermon(a: ReaderItem, b: ReaderItem): boolean {
  if (a.kind !== "message" || b.kind !== "message" || a.generic || b.generic) return false;
  const sa = titleStem(a.title);
  const sb = titleStem(b.title);
  if (sa.length < 6 || sb.length < 6) return false;
  const ta = normTitle(a.title);
  const tb = normTitle(b.title);
  if (!(ta.startsWith(sb) || tb.startsWith(sa))) return false;
  const da = day(a.startsAt);
  const db = day(b.startsAt);
  return !da || !db || Math.abs(daysBetween(da, db)) <= MERGE_DAYS;
}

function mergeMessages(a: ReaderItem, b: ReaderItem, listingUrls: Set<string>): ReaderItem {
  const dated = dateRank(b) > dateRank(a) ? b : a;
  const other = dated === a ? b : a;
  const page = a.fromSource === "page" ? a : b.fromSource === "page" ? b : null;
  const titled = !a.generic ? a : b;
  const pageUrl = page && !listingUrls.has(addressKey(page.url)) ? page.url : null;
  return {
    ...other,
    ...dated,
    title: (page && !page.generic ? page : titled).title,
    generic: a.generic && b.generic,
    // The passage from the page, where the sermon is named; a feed's copy only when the page gives none.
    passages: page?.passages.length ? page.passages : dated.passages.length ? dated.passages : other.passages,
    summary: dated.summary || other.summary,
    series: page?.series ?? dated.series ?? other.series,
    url: pageUrl ?? dated.url ?? other.url,
    durationSec: a.durationSec ?? b.durationSec,
  };
}

/**
 * Same kind and normalised title (for dated messages and events, on the same day) is one item; so is the
 * same kind and address, unless the address is the listing page the items were read from (addresses keep
 * their query string: two watch?v= links are two items). The same sermon from several sources is merged
 * into one, dated by the page or the stream's start, never by an upload date.
 */
export function dedupe(items: ReaderItem[], listingUrls: Set<string> = new Set()): ReaderItem[] {
  const score = (it: ReaderItem) => dateRank(it) + Math.min(1, it.passages.length);
  const result: ReaderItem[] = [];
  for (const it of items) {
    const dated = (it.kind === "message" || it.kind === "event") && it.startsAt;
    const i = result.findIndex((r) => {
      if (r.kind !== it.kind) return false;
      const sameTitle = normTitle(r.title) === normTitle(it.title) && (!dated || !r.startsAt || day(r.startsAt) === day(it.startsAt));
      const sameUrl = Boolean(it.url) && addressKey(r.url) === addressKey(it.url) && !listingUrls.has(addressKey(it.url));
      return sameTitle || sameUrl || sameSermon(r, it);
    });
    if (i === -1) {
      result.push(it);
      continue;
    }
    const r = result[i];
    if (it.kind === "message") {
      result[i] = mergeMessages(r, it, listingUrls);
      continue;
    }
    const [keep, drop] = score(it) > score(r) ? [it, r] : [r, it];
    result[i] = { ...keep, passages: keep.passages.length ? keep.passages : drop.passages, summary: keep.summary || drop.summary, current: keep.current || drop.current };
  }
  return result;
}

/** Marks scheduled messages in place; returns the latest message and the current series. */
export function deriveCurrent(items: ReaderItem[], today: string): { latest: ReaderItem | null; latestMessage: LatestMessage | null; currentSeries: CurrentSeries | null } {
  for (const it of items) if (it.kind === "message" && it.startsAt && day(it.startsAt)! > today) it.scheduled = true;
  const past = items.filter((it) => it.kind === "message" && it.startsAt && day(it.startsAt)! <= today && !it.scheduled);
  past.sort((a, b) => day(b.startsAt)!.localeCompare(day(a.startsAt)!) || Number(a.generic) - Number(b.generic));
  const top = past[0] ?? null;
  let latestMessage: LatestMessage | null = null;
  if (top) {
    latestMessage = { title: top.title, startsAt: top.startsAt!, passages: top.passages, series: top.series ?? null, url: top.url };
    if (top.generic) latestMessage.generic = true;
    if (daysBetween(day(top.startsAt)!, today) > STALE_DAYS) latestMessage.stale = true;
  }
  // A series the page calls current wins; then the latest message's series; then one whose dates span today.
  let currentSeries: CurrentSeries | null = null;
  const called = items.find((it) => it.kind === "series" && it.current);
  const spanning = items.find((it) => it.kind === "series" && it.startsAt && it.endsAt && day(it.startsAt)! <= today && day(it.endsAt)! >= today);
  if (called) currentSeries = { title: called.title, url: called.url, from: "page" };
  else if (top?.series) {
    const match = items.find((it) => it.kind === "series" && normTitle(it.title) === normTitle(top.series!));
    currentSeries = { title: top.series, url: match?.url ?? top.url, from: "latestMessage" };
    if (latestMessage?.stale) currentSeries.stale = true;
  } else if (spanning) currentSeries = { title: spanning.title, url: spanning.url, from: "dates" };
  return { latest: top, latestMessage, currentSeries };
}

/**
 * "Current series: Lectionary" means the church follows the lectionary, which is not a sermon series. A
 * series named only that is dropped, and so is a message's series of that name.
 */
const LECTIONARY = /^(?:the )?(?:revised common )?lectionary$/;
export function withoutLectionary(items: ReaderItem[]): ReaderItem[] {
  return items
    .filter((it) => !(it.kind === "series" && LECTIONARY.test(normTitle(it.title))))
    .map((it) => (it.series && LECTIONARY.test(normTitle(it.series)) ? { ...it, series: undefined } : it));
}

/** A message gets the series whose name (a series item from a page) is written in its title. */
export function seriesFromTitles(items: ReaderItem[]): void {
  const names = items.filter((it) => it.kind === "series" && normTitle(it.title).length >= 4).map((it) => it.title);
  for (const it of items) {
    if (it.kind !== "message" || it.series) continue;
    const t = ` ${normTitle(it.title)} `;
    const hit = names.find((n) => t.includes(` ${normTitle(n)} `));
    if (hit) it.series = hit;
  }
}

/** A model's label for a title is kept only when it is written in that title (or line). */
export const writtenIn = (label: unknown, text: string): label is string =>
  typeof label === "string" && normTitle(label).length >= 3 && ` ${normTitle(text)} `.includes(` ${normTitle(label)} `);

/**
 * Only current things are kept: events not yet over, messages from the last six weeks (the latest is
 * always kept, marked stale when old), undated messages only when the church has no dated one.
 */
export function keepCurrent(items: ReaderItem[], today: string, latest: ReaderItem | null): ReaderItem[] {
  const anyDatedMessage = items.some((it) => it.kind === "message" && it.startsAt);
  return items.filter((it) => {
    if (it.past) return false;
    if (it.kind === "event") {
      const last = day(it.endsAt) ?? day(it.startsAt);
      return !last || last >= today;
    }
    if (it.kind === "message") {
      if (it === latest) return true;
      if (!it.startsAt) return !anyDatedMessage;
      return daysBetween(day(it.startsAt)!, today) <= KEEP_MESSAGE_DAYS;
    }
    return true;
  });
}
