import { createHash } from "node:crypto";
import { extractEmbeds, extractLinks, htmlToText } from "@/lib/church/reader/html";
import { parseFeed } from "@/lib/church/reader/feeds";
import { detectPlatforms, isGoogleCalendar, isYouTube } from "@/lib/church/reader/platforms";
import { choosePages } from "./choose";
import { addSource, get, ownLength, type Chosen, type Directory, type Knowledge } from "./context";
import { renderThin, THIN } from "./render";
import { entryLinks, isFilterUrl, nextPageUrl, normUrl, NOT_A_PAGE } from "./site";

/**
 * The read step (church-knowledge-phase1-plan.md §2): chosen pages, then a second level from the hub
 * pages just read, directories followed into their entries, and podcast and calendar feeds. Everything
 * within the read budget; a directory's unread entries stay in its queue for the next refresh.
 */

const JS_TEXT = 400;
const MAX_CHOSEN_HOP2 = 20;
// Hub pages whose links are a second round of candidates (plan §3 step 1).
const HUB_ROLES = new Set(["about", "ways", "events", "next-steps", "directory"]);
const MAX_LISTING_PAGES = 20;
const MAX_PODCASTS = 2;
const MAX_CALENDARS = 2;

const isHtml = (r: { contentType: string; body: string }) => /html|xml/i.test(r.contentType ?? "") || /^\s*</.test(r.body);

/** A fetched page as readable text, or null (drawn by JavaScript, or not a page). */
export async function readable(k: Knowledge, r: { body: string; finalUrl: string; contentType: string }, url: string): Promise<string | null> {
  if (!isHtml(r)) {
    k.unread.push({ url, why: "not-html", note: (r.contentType ?? "").split(";")[0] });
    return null;
  }
  const text = await renderThin(k, r, htmlToText(r.body));
  // Little text beyond the home page's is a shell only on a site rendering has shown is drawn by
  // JavaScript; on a plain site the page repeats what the home page says, and is read.
  if (k.inSite(r.finalUrl) && k.renderAll && ownLength(k, text) < THIN) {
    k.unread.push({ url: r.finalUrl, why: "javascript", note: `${ownLength(k, text)} characters beyond the menus, after rendering` });
    return null;
  }
  if (text.length < JS_TEXT) {
    k.unread.push({ url: r.finalUrl, why: "javascript", note: `${text.length} characters of readable text` });
    return null;
  }
  return text;
}

/** The pages the map chose, then the second level, feeds and directory entries. */
export async function readPages(k: Knowledge, chosen: Chosen[]) {
  await readChosen(k, chosen);
  // Second level: same-site links on the hub pages just read that were not candidates before.
  const known = new Set([...k.candidates.keys(), ...k.sources.map((s) => normUrl(s.url)!), normUrl(k.homeUrl ?? "")!]);
  const more = new Map<string, { url: string; text: string }>();
  for (const src of k.sources) {
    if (!HUB_ROLES.has(src.role)) continue;
    for (const l of k.pageLinks.get(src.ref) ?? []) {
      const key = normUrl(l.url);
      if (!key || known.has(key) || NOT_A_PAGE.test(l.url) || isFilterUrl(l.url) || !k.inSite(l.url)) continue;
      const c = more.get(key);
      if (c) {
        if (l.text && !c.text.includes(l.text)) c.text = `${c.text} / ${l.text}`.replace(/^ \/ /, "").slice(0, 160);
      } else more.set(key, { url: l.url, text: l.text === "(embedded)" ? "" : (l.text ?? "") });
    }
  }
  const chosen2 = await choosePages(k, "discover", more, MAX_CHOSEN_HOP2);
  // Directories' listings and the other second-level pages before any entry page, so a large
  // directory never crowds out a beliefs page.
  await readChosen(k, chosen2.filter((c) => c.role === "directory"));
  await readChosen(k, chosen2.filter((c) => c.role !== "directory"));
  await readFeeds(k);
  await readEntries(k);
  for (const id of k.refs.yt.channels) k.feeds.push({ type: "youtube", id, read: false, note: "recorded, not read" });
  for (const h of k.refs.yt.handles) k.feeds.push({ type: "youtube", id: `@${h}`, read: false, note: "recorded, not read" });
  for (const id of k.refs.gcal) k.feeds.push({ type: "google-calendar", id, read: false, note: "recorded, not read" });
}

async function readChosen(k: Knowledge, pages: Chosen[]) {
  for (const page of pages) {
    if (isYouTube(page.url) || isGoogleCalendar(page.url)) {
      detectPlatforms([page.url], "", k.refs);
      continue;
    }
    const r = await get(k, page.url, "read");
    if (!r) continue;
    if (k.sources.some((s) => normUrl(s.url) === normUrl(r.finalUrl))) continue; // redirected to a page already read
    const text = await readable(k, r, page.url);
    if (!text) continue;
    const links = [...extractLinks(r.body, r.finalUrl), ...extractEmbeds(r.body, r.finalUrl)];
    detectPlatforms(links.map((l) => l.url), r.body, k.refs);
    const src = addSource(k, { url: r.finalUrl, kind: "church", role: page.role, text, of: page.of });
    k.pageLinks.set(src.ref, links);
    if (page.role === "directory") await readListing(k, page, r, src.ref);
  }
}

/**
 * Follows a directory's pagination, keeping each listing page as a source, and queues its entry pages
 * in a fixed order that is not the listing's (alphabetical) one, so a run that stops part-way has read
 * across the whole directory.
 */
async function readListing(k: Knowledge, page: Chosen, first: { finalUrl: string; body: string }, ref: string) {
  const listing = [{ url: first.finalUrl, html: first.body }];
  const seen = new Set([normUrl(first.finalUrl), normUrl(page.url)]);
  let next = nextPageUrl(first.body, first.finalUrl);
  while (next && listing.length < MAX_LISTING_PAGES && !seen.has(normUrl(next))) {
    seen.add(normUrl(next));
    const r = await get(k, next, "read");
    if (!r) break;
    const text = await readable(k, r, next);
    if (text) k.pageLinks.set(addSource(k, { url: r.finalUrl, kind: "church", role: "directory", of: page.of, text, entryOf: ref }).ref, extractLinks(r.body, r.finalUrl));
    listing.push({ url: r.finalUrl, html: r.body });
    next = nextPageUrl(r.body, r.finalUrl);
  }
  const entries = entryLinks(listing);
  k.directories.push({ ref, url: first.finalUrl, of: page.of ?? "ways", listingPages: listing.length, found: entries.length, read: 0, queue: readingOrder(entries) });
}

/** Entry pages in a stable order unrelated to their names. */
export const readingOrder = (urls: string[]) =>
  urls
    .map((u) => ({ u, h: createHash("sha256").update(normUrl(u) ?? u).digest("hex") }))
    .sort((a, b) => (a.h < b.h ? -1 : 1))
    .map((x) => x.u);

/**
 * Directory entry pages, round-robin across directories, until the queues are empty or the read
 * budget is spent. What is left stays queued (the run's cursor) for the next refresh.
 */
export async function readEntries(k: Knowledge) {
  const done = new Set(k.sources.map((s) => normUrl(s.url)));
  const budgetLeft = () => k.deps.fetcher.requests < k.deps.budget.reads;
  while (budgetLeft() && k.directories.some((d) => d.queue.length)) {
    for (const d of k.directories) {
      if (!d.queue.length || !budgetLeft()) continue;
      const url = d.queue.shift()!;
      if (done.has(normUrl(url))) continue;
      done.add(normUrl(url));
      const r = await get(k, url, "read");
      if (!r) continue;
      const text = await readable(k, r, url);
      if (!text) continue;
      addSource(k, { url: r.finalUrl, kind: "church", role: d.of, text, entryOf: d.ref });
      d.read++;
    }
  }
}

/** Podcast feeds (newest 10) and iCal (next 60 days), as the church reader does. */
async function readFeeds(k: Knowledge) {
  const podcasts = [...k.refs.podcastFeeds, ...[...k.refs.podbean].map((n) => `https://feed.podbean.com/${n}/feed.xml`)];
  if (!podcasts.length && k.refs.apple.size) {
    const id = [...k.refs.apple][0];
    const r = await get(k, `https://itunes.apple.com/lookup?id=${encodeURIComponent(id)}`, "read");
    let feedUrl: string | null = null;
    try {
      feedUrl = r ? (JSON.parse(r.body)?.results?.[0]?.feedUrl ?? null) : null;
    } catch {
      feedUrl = null;
    }
    if (feedUrl) podcasts.push(feedUrl);
    else k.feeds.push({ type: "apple-podcasts", id, read: false, note: "lookup gave no feed URL" });
  }
  for (const url of podcasts.slice(0, MAX_PODCASTS)) await readFeed(k, url, "podcast", "teaching");
  for (const url of podcasts.slice(MAX_PODCASTS)) k.feeds.push({ type: "podcast", url, read: false, note: "limit" });
  const cals = [...k.refs.ical].filter((u) => !isGoogleCalendar(u));
  for (const url of cals.slice(0, MAX_CALENDARS)) await readFeed(k, url, "ical", "events");
  for (const url of cals.slice(MAX_CALENDARS)) k.feeds.push({ type: "ical", url, read: false, note: "limit" });
}

async function readFeed(k: Knowledge, url: string, type: "podcast" | "ical", role: "teaching" | "events") {
  const r = await get(k, url, "read");
  if (!r) {
    k.feeds.push({ type, url, read: false, note: k.unread.at(-1)?.why });
    return;
  }
  const parsed = parseFeed(r.body, k.today, type === "podcast");
  const until = new Date(Date.parse(k.today) + 60 * 86_400_000).toISOString().slice(0, 10);
  const items = type === "ical" ? parsed.items.filter((i) => (i.startsAt ?? "").slice(0, 10) <= until) : parsed.items.slice(0, 10);
  k.feeds.push({ type, url, read: true, entries: items.length, ...(parsed.note ? { note: parsed.note } : {}) });
  if (!items.length) return;
  const text = items
    .map((i) => [i.title, i.startsAt ? `Date: ${i.startsAt}${i.endsAt ? ` to ${i.endsAt}` : ""}` : "", i.url ? `Link: ${i.url}` : "", i.description ? i.description.slice(0, 600) : ""].filter(Boolean).join("\n"))
    .join("\n\n");
  addSource(k, { url, kind: "church", role, text: `${type === "ical" ? "Calendar feed" : "Podcast feed"}: ${url}\n\n${text}` });
}
