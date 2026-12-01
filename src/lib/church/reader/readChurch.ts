// Reads one church's public website and the outside services it points to (church-connector-plan.md
// §4, §14.1) and turns them into items. Fetch, model and clock are passed in, so tests run offline.
// Every request goes through one Fetcher (robots.txt and AI opt-outs on every host). Page text is
// untrusted: it reaches the model only from a host that was read and cleared, and leaves it only as
// item fields that code checks and caps.

import { createHash } from "node:crypto";
import { buildTree, calledCurrent, dateInOwnBlock, type PageTree } from "./blocks";
import { resolveYear } from "./dates";
import {
  addressKey,
  day,
  dedupe,
  deriveCurrent,
  isGenericTitle,
  keepCurrent,
  normTitle,
  notKept,
  seriesFromTitles,
  withoutLectionary,
  writtenIn,
  type CurrentSeries,
  type FromSource,
  type ItemKind,
  type LatestMessage,
  type ReaderItem,
} from "./derive";
import { Fetcher, type FetchLike, type Refusal } from "./fetcher";
import { googleCalendarEntries, mergeYouTubeDetails, parseFeed, youTubeEntries, type FeedEntry } from "./feeds";
import { extractEmbeds, extractFeedLinks, extractLinks, htmlToText, type PageLink } from "./html";
import { descriptionLines, findPassages, parsePassage, referenceLinePassages } from "./passages";
import { emptyRefs, detectPlatforms, isGoogleCalendar, isYouTube, type PlatformRefs } from "./platforms";
import { DISCOVERY_SYSTEM, LABEL_SYSTEM, extractSystem } from "./prompts";

export type ReaderModel = (system: string, user: string) => Promise<{ json: unknown; usage?: { input_tokens?: number; output_tokens?: number } }>;

export type ReaderDeps = {
  fetch: FetchLike;
  model: ReaderModel;
  now: () => Date;
  /** For the YouTube Data and Google Calendar APIs. Without it those two are recorded, not read. */
  googleApiKey?: string | null;
  maxRequests?: number;
  hostGapMs?: number;
};

export type ChurchToRead = {
  id: string;
  name: string;
  website: string;
  city?: string | null;
  region?: string | null;
  country?: string | null;
  /** The `sources` the last read returned (as stored), so unchanged pages are not sent to the model again. */
  previous?: unknown;
};

export type ReadItem = {
  id: string;
  kind: ItemKind;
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
  fromSource: FromSource;
};

export type Sources = {
  messages: string | null;
  events: string | null;
  groups: string | null;
  ways: string | null;
  feeds: Array<{ type: string; ref: string; read: boolean; entries?: number; refused?: Refusal | "status" | "not_found" | "no_key" }>;
  /** The source map, kept until the home page changes or it is a month old. */
  discovery?: { at: string; homeHash: string; candidates: Record<string, string[]>; feeds: Array<{ type: string; url: string }> };
  /** Each page read, by a hash of the text and links sent to the model, with what was read from it. */
  pages?: Array<{ url: string; hash: string; items: ReaderItem[]; about: unknown }>;
  /** The labelling answers, by sermon title (and description, for a generic stream title). */
  labels?: Record<string, { series: string | null; sermonTitle: string | null }>;
};

export type About = { serviceTimes: string[]; tradition: string | null; summary: string };

export type Reach = {
  homeStatus: number | null;
  /** Why the church could not be read at all, when it could not. */
  refused: Refusal | "access-error" | "js-rendered" | "status" | null;
  hosts: Array<{ host: string; robotsStatus: number | null; aiOptOut: string[]; requests: number; refused: number; challenged: boolean }>;
  pages: Array<{ role: string; url: string; status?: number; refused?: string; jsRendered?: boolean }>;
};

export type ReadResult = {
  sources: Sources;
  about: About;
  items: ReadItem[];
  latestMessage: (LatestMessage & { id: string }) | null;
  currentSeries: CurrentSeries | null;
  reach: Reach;
  cost: { requests: number; bytes: number; modelCalls: number; inputTokens: number; outputTokens: number; ms: number; droppedDates: number; droppedPassages: number };
};

const MAX_REQUESTS = 14;
const PAGE_TEXT_CAP = 30_000;
const MAX_SOURCE_PAGES = 5;
const MAX_PODCAST_FEEDS = 2;
const MAX_CALENDARS = 2;
const MAX_YT_CHANNELS = 2;
const MAX_LABELS = 12;
const JS_TEXT_THRESHOLD = 400; // fewer readable characters than this means the page is drawn by JavaScript
const ACCESS_TEXT_MAX = 1500;
const ACCESS_ERROR =
  /does not have access|do(?:es)? not have permission|you don'?t have (?:access|permission)|access (?:is )?denied|permission denied|not authori[sz]ed|unauthori[sz]ed|sign in to see|(?:log|sign) ?in to (?:see|view|continue|access)|must be (?:logged|signed) in|login required|members only/i;
const DISCOVERY_MAX_AGE_MS = 30 * 86_400_000;
const ROLES = ["messages", "events", "ways", "groups", "visit"] as const;
type Role = (typeof ROLES)[number];
/** Link names that lead to a role's page, tried when its candidates are refused, empty or drawn by JavaScript. */
const ROLE_LINK: Record<Role, RegExp> = {
  messages: /sermon|message|teaching|archive|listen|podcast|on.demand|media/i,
  events: /event|calendar|happening/i,
  groups: /group|bible stud|class/i,
  ways: /serve|volunteer|get involved|next step|ministr/i,
  visit: /visit|service times|new here|what to expect/i,
};
const KINDS = new Set<ItemKind>(["series", "message", "event", "way", "info"]);
const ISO = /^\d{4}-\d{2}-\d{2}(T\d{2}:\d{2}(:\d{2})?)?/;

type Page = { role: Role | "home"; url: string; text: string; links: PageLink[]; body: string; hash: string };

/** A hash of what the model is sent for a page: its text and its links. */
const pageHash = (text: string, links: PageLink[]) =>
  createHash("sha256").update(`${text}\n${links.map((l) => `${l.text} ${l.url}`).join("\n")}`).digest("hex").slice(0, 32);

/** The last read's stored sources, read leniently (it is JSON from the database). */
const previousOf = (church: ChurchToRead): Partial<Sources> => (church.previous && typeof church.previous === "object" ? (church.previous as Partial<Sources>) : {});
type FeedItem = FeedEntry & { readFrom: string; fromSource: FromSource };

const normUrl = (u: string) => {
  try {
    const x = new URL(u);
    x.hash = "";
    return x.href.replace(/\/$/, "");
  } catch {
    return null;
  }
};
const hostOf = (u: string) => {
  try {
    return new URL(u).host;
  } catch {
    return "";
  }
};

function assessPage(body: string, contentType: string) {
  const looksHtml = /html|xml/i.test(contentType) || /^\s*</.test(body);
  const text = looksHtml ? htmlToText(body) : "";
  const accessError = looksHtml && text.length < ACCESS_TEXT_MAX && ACCESS_ERROR.test(text);
  const js = looksHtml && !accessError && text.length < JS_TEXT_THRESHOLD;
  return { looksHtml, text, accessError, js };
}

const itemId = (churchId: string, it: ReaderItem) =>
  createHash("sha256").update(`church|${churchId}|${it.kind}|${normTitle(it.title)}|${day(it.startsAt) ?? ""}`).digest("hex").slice(0, 32);

export async function readChurch(church: ChurchToRead, deps: ReaderDeps): Promise<ReadResult> {
  const started = Date.now();
  const today = deps.now().toISOString().slice(0, 10);
  const fetcher = new Fetcher({ fetch: deps.fetch, maxRequests: deps.maxRequests ?? MAX_REQUESTS, hostGapMs: deps.hostGapMs });
  const result: ReadResult = {
    sources: { messages: null, events: null, groups: null, ways: null, feeds: [] },
    about: { serviceTimes: [], tradition: null, summary: "" },
    items: [],
    latestMessage: null,
    currentSeries: null,
    reach: { homeStatus: null, refused: null, hosts: [], pages: [] },
    cost: { requests: 0, bytes: 0, modelCalls: 0, inputTokens: 0, outputTokens: 0, ms: 0, droppedDates: 0, droppedPassages: 0 },
  };
  // Nothing goes to the model unless it came from a host that was read and does not shut out OpenAI's crawlers.
  const model = async (system: string, user: string, sourceUrl: string) => {
    if (!fetcher.cleared(sourceUrl)) throw new Error("source_not_cleared");
    result.cost.modelCalls++;
    const { json, usage } = await deps.model(system, user);
    result.cost.inputTokens += usage?.input_tokens ?? 0;
    result.cost.outputTokens += usage?.output_tokens ?? 0;
    return json as any;
  };
  const pages: Page[] = [];
  const feedItems: FeedItem[] = [];
  const refs = emptyRefs();
  try {
    const home = await gather(church, deps, fetcher, model, result, pages, feedItems, refs, today);
    if (home) await extractAndDerive(church, model, fetcher, result, pages, feedItems, today, previousOf(church));
  } finally {
    result.reach.hosts = [...fetcher.hosts.values()].map(({ host, robotsStatus, aiOptOut, requests, refused, challenged }) => ({ host, robotsStatus, aiOptOut, requests, refused, challenged }));
    result.cost.requests = fetcher.requests;
    result.cost.bytes = fetcher.bytes;
    result.cost.ms = Date.now() - started;
  }
  return result;
}

type Model = (system: string, user: string, sourceUrl: string) => Promise<any>;

// ---------- gathering ----------

async function gather(
  church: ChurchToRead,
  deps: ReaderDeps,
  fetcher: Fetcher,
  model: Model,
  result: ReadResult,
  pages: Page[],
  feedItems: FeedItem[],
  refs: PlatformRefs,
  today: string
): Promise<boolean> {
  const { reach, sources } = result;
  const home = await fetcher.get(church.website);
  if (!home.ok) {
    reach.refused = home.refused;
    return false;
  }
  reach.homeStatus = home.status;
  if (home.status >= 400) {
    reach.refused = "status";
    return false;
  }
  const h = assessPage(home.body, home.contentType);
  reach.pages.push({ role: "home", url: home.finalUrl, status: home.status, jsRendered: h.js, ...(h.accessError ? { refused: "access-error" } : {}) });
  if (h.accessError) {
    reach.refused = "access-error";
    return false;
  }
  const homeLinks = [...extractLinks(home.body, home.finalUrl), ...extractEmbeds(home.body, home.finalUrl)];
  const feedLinks = extractFeedLinks(home.body, home.finalUrl);
  detectPlatforms([...homeLinks.map((l) => l.url), ...feedLinks.map((f) => f.url)], home.body, refs);
  const homeHash = pageHash(h.text, homeLinks);
  pages.push({ role: "home", url: home.finalUrl, text: h.text, links: homeLinks, body: home.body, hash: homeHash });

  // Discovery: one model call, made again only when the home page changes or the map is a month old.
  // Only addresses that were really on the page are kept.
  const onPage = new Map<string, string>();
  for (const l of [...homeLinks, ...feedLinks]) {
    const k = normUrl(l.url);
    if (k) onPage.set(k, l.url);
  }
  const keep = (u: unknown): string | null => (typeof u === "string" ? (onPage.get(normUrl(u.replace(/^webcal:/i, "https:")) ?? "") ?? null) : null);
  const two = (v: unknown) => (Array.isArray(v) ? v : v ? [v] : []).map(keep).filter((u): u is string => Boolean(u)).slice(0, 2);
  let map: Record<string, unknown> = {};
  const known = previousOf(church).discovery;
  const fresh = known && known.homeHash === homeHash && deps.now().getTime() - Date.parse(known.at) < DISCOVERY_MAX_AGE_MS;
  let discovered = false;
  if (fresh) map = { ...known.candidates, feeds: known.feeds };
  else {
    try {
      map = await model(
        DISCOVERY_SYSTEM,
        [
          `Church: ${church.name} (${[church.city, church.region, church.country].filter(Boolean).join(", ")})`,
          `Home page URL: ${home.finalUrl}`,
          `Feed links declared in the page head:\n${feedLinks.map((f) => `- ${f.type} ${f.url} ${f.title}`).join("\n") || "(none)"}`,
          `Links and embedded frames (text -> URL):\n${homeLinks.slice(0, 400).map((l) => `- ${l.text} -> ${l.url}`).join("\n")}`,
          `Home page text:\n<<<PAGE\n${h.text.slice(0, 12_000)}\nPAGE>>>`,
        ].join("\n\n"),
        home.finalUrl
      );
      discovered = true;
    } catch {
      // Read on without a map: the home page and its feeds still give items.
    }
  }
  const candidates = Object.fromEntries(ROLES.map((role) => [role, two(map?.[role])])) as Record<Role, string[]>;
  for (const k of ["messages", "events", "groups", "ways"] as const) sources[k] = candidates[k][0] ?? null;
  const modelFeeds = (Array.isArray(map?.feeds) ? map.feeds : [])
    .map((f: any) => ({ type: String(f?.type ?? "other"), url: keep(f?.url) }))
    .filter((f: { url: string | null }): f is { type: string; url: string } => Boolean(f.url));
  detectPlatforms(modelFeeds.map((f: { url: string }) => f.url), "", refs);
  for (const f of modelFeeds) if (f.type === "podcast-rss" && !isYouTube(f.url) && !isGoogleCalendar(f.url)) refs.podcastFeeds.add(f.url);
  if (fresh) sources.discovery = known;
  else if (discovered) sources.discovery = { at: deps.now().toISOString(), homeHash, candidates, feeds: modelFeeds };

  // Read: feeds for outside services, then each role's candidates. The next candidate (and then a link
  // whose name matches the role) is tried only when the one before is refused, empty, an access error
  // or drawn by JavaScript.
  const read = new Set([normUrl(home.finalUrl)]);
  const feedState = new FeedState();
  const readFeeds = () => readPlatformFeeds(refs, fetcher, feedItems, sources, feedState, deps.googleApiKey ?? null, today);
  await readFeeds();
  for (const role of ROLES) {
    if (pages.length - 1 >= MAX_SOURCE_PAGES) break;
    const byName = homeLinks.filter((l) => ROLE_LINK[role].test(l.text) && hostOf(l.url) === hostOf(home.finalUrl)).map((l) => l.url);
    const tries = [...new Set([...candidates[role], ...byName.filter((u) => !candidates[role].includes(u)).slice(0, 1)])];
    for (const url of tries) {
      if (read.has(normUrl(url))) break; // already read under another role, or it is the home page
      if (isYouTube(url) || isGoogleCalendar(url)) {
        detectPlatforms([url], "", refs); // a channel or calendar is read as a feed, never as a page
        continue;
      }
      const r = await fetcher.get(url);
      if (!r.ok) {
        reach.pages.push({ role, url, refused: r.refused });
        if (r.refused === "cap") break;
        continue;
      }
      read.add(normUrl(url));
      const a = assessPage(r.body, r.contentType);
      reach.pages.push({ role, url: r.finalUrl, status: r.status, jsRendered: a.js, ...(a.accessError ? { refused: "access-error" } : {}) });
      if (r.status >= 400 || !a.looksHtml || a.accessError) continue;
      const links = [...extractLinks(r.body, r.finalUrl), ...extractEmbeds(r.body, r.finalUrl)];
      detectPlatforms(links.map((l) => l.url), r.body, refs);
      if (a.js) continue;
      pages.push({ role, url: r.finalUrl, text: a.text, links, body: r.body, hash: pageHash(a.text, links) });
      break;
    }
    await readFeeds(); // feeds embedded in the page just read (a sermon player, a calendar frame)
  }
  return true;
}

// ---------- feeds for outside services ----------

class FeedState {
  podcasts = 0;
  calendars = 0;
  tried = new Set<string>();
}

async function readPlatformFeeds(refs: PlatformRefs, fetcher: Fetcher, feedItems: FeedItem[], sources: Sources, st: FeedState, googleApiKey: string | null, today: string) {
  const feed = async (url: string, type: string, fromSource: FromSource, forceMessages: boolean, display = url) => {
    const r = await fetcher.get(url);
    if (!r.ok || r.status >= 400) {
      sources.feeds.push({ type, ref: display, read: false, refused: r.ok ? "status" : r.refused });
      return;
    }
    const parsed = parseFeed(r.body, today, forceMessages);
    sources.feeds.push({ type, ref: display, read: true, entries: parsed.items.length });
    for (const it of parsed.items) feedItems.push({ ...it, url: it.url || display, readFrom: r.finalUrl, fromSource });
  };

  // Podcasts: RSS addresses, Podbean shows, Apple Podcasts through Apple's public lookup.
  const queue: Array<{ kind: "rss" | "apple"; u: string }> = [
    ...[...refs.podcastFeeds].map((u) => ({ kind: "rss" as const, u })),
    ...[...refs.podbean].map((n) => ({ kind: "rss" as const, u: `https://feed.podbean.com/${n}/feed.xml` })),
    ...[...refs.apple].map((id) => ({ kind: "apple" as const, u: id })),
  ];
  for (const q of queue) {
    if (st.podcasts >= MAX_PODCAST_FEEDS) break;
    if (st.tried.has(q.u)) continue;
    st.tried.add(q.u);
    let feedUrl = q.u;
    if (q.kind === "apple") {
      const r = await fetcher.get(`https://itunes.apple.com/lookup?id=${encodeURIComponent(q.u)}`);
      let found: string | null = null;
      if (r.ok && r.status === 200) {
        try {
          found = JSON.parse(r.body)?.results?.[0]?.feedUrl ?? null;
        } catch {
          found = null;
        }
      }
      if (!found) {
        sources.feeds.push({ type: "apple-podcasts", ref: q.u, read: false, refused: r.ok ? "not_found" : r.refused });
        continue;
      }
      if (st.tried.has(found)) continue;
      st.tried.add(found);
      feedUrl = found;
    }
    st.podcasts++;
    await feed(feedUrl, "podcast", "podcast", /sermon|message|podcast|podbean|anchor\.fm|buzzsprout/i.test(feedUrl));
  }

  // iCal files on hosts that allow them (Google's own calendar feeds are read through its API).
  for (const u of refs.ical) {
    if (st.calendars >= MAX_CALENDARS) break;
    if (st.tried.has(u) || isGoogleCalendar(u)) continue;
    st.tried.add(u);
    st.calendars++;
    await feed(u, "ical", "ical", false);
  }

  const y = refs.yt;
  const anyYouTube = y.channels.size + y.handles.size + y.users.size + y.videos.size + y.playlists.size > 0;
  if (!googleApiKey) {
    if ((anyYouTube || refs.gcal.size) && !st.tried.has("no_key")) {
      st.tried.add("no_key");
      if (anyYouTube) sources.feeds.push({ type: "youtube", ref: "", read: false, refused: "no_key" });
      if (refs.gcal.size) sources.feeds.push({ type: "google-calendar", ref: "", read: false, refused: "no_key" });
    }
    return;
  }
  // The key travels in a header, never in an address.
  const api = async (url: string): Promise<any | null> => {
    const r = await fetcher.get(url, { "X-goog-api-key": googleApiKey });
    if (!r.ok || r.status !== 200) return null;
    try {
      return JSON.parse(r.body);
    } catch {
      return null;
    }
  };
  const YT = "https://www.googleapis.com/youtube/v3";

  // YouTube: the channel the site links (or the channel of a video it embeds), newest uploads, with
  // each video's details so a stream is dated by its actual start.
  if (anyYouTube) {
    const lookups: Array<[string, string]> = [
      ...[...y.channels].map((v): [string, string] => ["id", v]),
      ...[...y.handles].map((v): [string, string] => ["forHandle", `@${v}`]),
      ...[...y.users].map((v): [string, string] => ["forUsername", v]),
    ];
    if (!lookups.length && y.videos.size && !st.tried.has("yt-videos")) {
      st.tried.add("yt-videos");
      const json = await api(`${YT}/videos?part=snippet&id=${[...y.videos].slice(0, 5).join(",")}`);
      for (const v of json?.items ?? []) if (v?.snippet?.channelId) lookups.push(["id", v.snippet.channelId]);
    }
    const playlists: Array<[string, string]> = [];
    for (const [param, value] of lookups) {
      if ([...st.tried].filter((t) => t.startsWith("yt:")).length >= MAX_YT_CHANNELS) break;
      if (st.tried.has(`yt:${value}`)) continue;
      st.tried.add(`yt:${value}`);
      const json = await api(`${YT}/channels?part=contentDetails&${param}=${encodeURIComponent(value)}`);
      const uploads = json?.items?.[0]?.contentDetails?.relatedPlaylists?.uploads;
      if (!uploads) {
        sources.feeds.push({ type: "youtube", ref: value, read: false, refused: "not_found" });
        continue;
      }
      playlists.push([uploads, value]);
    }
    for (const id of y.playlists) {
      if (st.tried.has(`ytp:${id}`) || playlists.length >= MAX_YT_CHANNELS) continue;
      st.tried.add(`ytp:${id}`);
      playlists.push([id, id]);
    }
    for (const [playlistId, display] of playlists) {
      const json = await api(`${YT}/playlistItems?part=snippet,contentDetails&maxResults=10&playlistId=${encodeURIComponent(playlistId)}`);
      if (!json) {
        sources.feeds.push({ type: "youtube", ref: display, read: false, refused: "not_found" });
        continue;
      }
      const ids = (json.items ?? []).map((v: any) => v?.contentDetails?.videoId).filter(Boolean);
      const details = ids.length ? await api(`${YT}/videos?part=snippet,contentDetails,liveStreamingDetails&id=${ids.join(",")}`) : null;
      const entries = youTubeEntries(json, details ? mergeYouTubeDetails(details) : null);
      sources.feeds.push({ type: "youtube", ref: display, read: true, entries: entries.length });
      for (const e of entries) feedItems.push({ ...e, readFrom: `${YT}/`, fromSource: "youtube" });
    }
  }

  // Google Calendar: public calendars the site embeds, from today, repeats expanded.
  for (const id of refs.gcal) {
    if (st.calendars >= MAX_CALENDARS) break;
    if (st.tried.has(`gcal:${id}`)) continue;
    st.tried.add(`gcal:${id}`);
    st.calendars++;
    const json = await api(
      `https://www.googleapis.com/calendar/v3/calendars/${encodeURIComponent(id)}/events?timeMin=${today}T00:00:00Z&singleEvents=true&orderBy=startTime&maxResults=25`
    );
    if (!json) {
      sources.feeds.push({ type: "google-calendar", ref: id, read: false, refused: "not_found" });
      continue;
    }
    const entries = googleCalendarEntries(json);
    sources.feeds.push({ type: "google-calendar", ref: id, read: true, entries: entries.length });
    for (const e of entries) feedItems.push({ ...e, readFrom: "https://www.googleapis.com/", fromSource: "calendar" });
  }
}

// ---------- extraction and the code steps ----------

async function extractAndDerive(
  church: ChurchToRead,
  model: Model,
  fetcher: Fetcher,
  result: ReadResult,
  pages: Page[],
  feedItems: FeedItem[],
  today: string,
  previous: Partial<Sources>
) {
  const items: ReaderItem[] = [];
  const listingUrls = new Set(pages.map((p) => addressKey(p.url)));
  result.sources.pages = [];
  for (const page of pages) {
    // A page unchanged since the last read is not sent to the model again: what was read from it stands.
    const cached = (Array.isArray(previous.pages) ? previous.pages : []).find((c) => c?.url === page.url && c.hash === page.hash && Array.isArray(c.items));
    if (cached) {
      mergeAbout(result.about, cached.about, page.role === "home");
      items.push(...cached.items.map((it) => ({ ...it })));
      result.sources.pages.push(cached);
      continue;
    }
    let res: any;
    try {
      res = await model(
        extractSystem(today),
        [
          `Church: ${church.name}`,
          `Page URL: ${page.url}`,
          `Why this page was read: ${page.role}`,
          `Links on the page (text -> URL):\n${page.links.slice(0, 250).map((l) => `- ${l.text} -> ${l.url}`).join("\n")}`,
          `Page text:\n<<<PAGE\n${page.text.slice(0, PAGE_TEXT_CAP)}\nPAGE>>>`,
        ].join("\n\n"),
        page.url
      );
    } catch {
      continue;
    }
    mergeAbout(result.about, res?.about, page.role === "home");
    const pageLinks = new Set([normUrl(page.url), ...page.links.map((l) => normUrl(l.url))]);
    const tree = buildTree(page.body);
    const raws: any[] = Array.isArray(res?.items) ? res.items.slice(0, 25) : [];
    // A series or ministry name often appears inside a sermon's own block, so only other dated kinds count.
    const titles = raws.filter((r) => r?.kind === "event" || r?.kind === "message").map((r) => (typeof r.title === "string" ? r.title : "")).filter(Boolean);
    const allTitles = raws.map((r) => (typeof r?.title === "string" ? r.title : "")).filter(Boolean);
    const read: ReaderItem[] = [];
    for (const raw of raws) {
      const item = cleanItem(raw, page, tree, pageLinks, result.cost, today, titles, allTitles);
      if (item) read.push(item);
    }
    items.push(...read.map((it) => ({ ...it })));
    result.sources.pages.push({ url: page.url, hash: page.hash, items: read, about: res?.about ?? null });
  }
  for (const it of feedItems) {
    if (!fetcher.cleared(it.readFrom)) continue;
    const generic = it.kind === "message" && isGenericTitle(it.title, church.name);
    items.push({
      kind: it.kind,
      title: it.title.slice(0, 200),
      summary: "",
      startsAt: it.startsAt,
      endsAt: it.endsAt ?? null,
      yearAssumed: false,
      passages: [...new Set([...findPassages(it.title), ...referenceLinePassages(it.description)])],
      tags: [],
      url: it.url,
      generic,
      fromSource: it.fromSource,
      ...(it.uploadDate ? { uploadDate: true } : {}),
      ...(it.durationSec !== undefined ? { durationSec: it.durationSec } : {}),
      ...(it.scheduled ? { scheduled: true } : {}),
      ...(it.description ? { description: descriptionLines(it.description).slice(0, 6).join("\n").slice(0, 400) } : {}),
    });
  }
  let unique = dedupe(items.filter((it) => !notKept(it)), listingUrls);
  const labels = await labelMessages(unique, model, pages[0]?.url ?? church.website, previous.labels ?? {});
  result.sources.labels = labels.kept;
  if (labels.retitled) unique = dedupe(unique.filter((it) => !notKept(it)), listingUrls);
  unique = withoutLectionary(unique);
  seriesFromTitles(unique);
  const { latest, latestMessage, currentSeries } = deriveCurrent(unique, today);
  const kept = keepCurrent(unique, today, latest);
  result.items = kept.map((it) => ({
    id: itemId(church.id, it),
    kind: it.kind,
    title: it.title,
    summary: it.summary,
    startsAt: it.startsAt,
    endsAt: it.endsAt,
    allDay: Boolean(it.startsAt && it.startsAt.length === 10),
    yearAssumed: it.yearAssumed,
    passages: it.passages,
    tags: it.tags,
    series: it.series ?? null,
    url: it.url || null,
    generic: it.generic,
    fromSource: it.fromSource,
  }));
  result.latestMessage = latest && latestMessage ? { ...latestMessage, id: itemId(church.id, latest) } : null;
  result.currentSeries = currentSeries;
}

type Labels = NonNullable<Sources["labels"]>;
const labelKey = (m: ReaderItem) => `${normTitle(m.title)}|${m.generic ? normTitle(m.description ?? "") : ""}`;

/**
 * One small model call: the series a sermon title states, and for a generic stream title the sermon's
 * own title from the first lines of its description. Each answer is kept only if it is written there.
 * A title answered in an earlier read is not asked again. Returns the answers for this read's titles,
 * and whether any title changed.
 */
async function labelMessages(items: ReaderItem[], model: Model, sourceUrl: string, previous: Labels): Promise<{ kept: Labels; retitled: boolean }> {
  const messages = items
    .filter((it) => it.kind === "message" && ((!it.series && !it.generic) || (it.generic && it.description)))
    .sort((a, b) => String(b.startsAt ?? "").localeCompare(String(a.startsAt ?? "")))
    .slice(0, MAX_LABELS);
  const kept: Labels = {};
  for (const m of messages) {
    const known = previous[labelKey(m)];
    if (known && typeof known === "object") kept[labelKey(m)] = { series: known.series ?? null, sermonTitle: known.sermonTitle ?? null };
  }
  const ask = messages.filter((m) => !kept[labelKey(m)]);
  if (ask.length) {
    try {
      const res = await model(
        LABEL_SYSTEM,
        ask.map((m, i) => `${i}. ${m.title}${m.generic && m.description ? `\n   Description: ${m.description.replace(/\n/g, " / ")}` : ""}`).join("\n"),
        sourceUrl
      );
      for (const l of Array.isArray(res?.labels) ? res.labels : []) {
        const m = ask[l?.i];
        if (m) kept[labelKey(m)] = { series: typeof l.series === "string" ? l.series : null, sermonTitle: typeof l.sermonTitle === "string" ? l.sermonTitle : null };
      }
    } catch {
      // Unlabelled titles are asked about again next read.
    }
  }
  let retitled = false;
  for (const m of messages) {
    const l = kept[labelKey(m)];
    if (!l) continue;
    if (!m.generic && writtenIn(l.series, m.title)) m.series = String(l.series).trim().slice(0, 200);
    const line = m.generic && m.description ? m.description.split("\n").find((x) => normTitle(x) === normTitle(String(l.sermonTitle ?? ""))) : undefined;
    if (line) {
      m.title = line.replace(/^["“'‘]+|["”'’]+$/g, "").trim().slice(0, 200);
      m.generic = false;
      retitled = true;
    }
  }
  return { kept, retitled };
}

// ---------- checks on what the model read from a page ----------

/** page: { url }; otherTitles: the other dated items read from the same page. */
export function cleanItem(
  raw: any,
  page: { url: string },
  tree: PageTree | string,
  pageLinks: Set<string | null>,
  dropped: { droppedDates: number; droppedPassages: number },
  today: string,
  otherTitles: string[] = [],
  allTitles: string[] = otherTitles
): ReaderItem | null {
  if (!raw || !KINDS.has(raw.kind) || typeof raw.title !== "string" || !raw.title.trim()) return null;
  const t = typeof tree === "string" ? buildTree(tree) : tree;
  const title = raw.title.trim().slice(0, 200);
  let yearAssumed = false;
  let pastNoYear = false;
  const checkDate = (d: unknown): string | null => {
    if (d == null || d === "") return null;
    if (typeof d !== "string" || !ISO.test(d)) {
      dropped.droppedDates++;
      return null;
    }
    const r = dateInOwnBlock(d.slice(0, 10), title, t, otherTitles);
    if (!r.ok) {
      dropped.droppedDates++;
      return null;
    }
    const value = d.slice(0, 16);
    if (!r.yearAssumed) return value;
    yearAssumed = true;
    const resolved = resolveYear(value, raw.kind, today);
    if (!resolved) {
      dropped.droppedDates++;
      pastNoYear = true;
    }
    return resolved;
  };
  const passages: string[] = [];
  for (const p of Array.isArray(raw.passages) ? raw.passages : []) {
    const keys = parsePassage(p);
    if (keys.length) passages.push(...keys);
    else dropped.droppedPassages++;
  }
  let url = typeof raw.url === "string" ? raw.url : "";
  if (!pageLinks.has(normUrl(url))) url = page.url;
  const startsAt = checkDate(raw.startsAt);
  const endsAt = checkDate(raw.endsAt);
  const item: ReaderItem = {
    kind: raw.kind,
    title,
    summary: typeof raw.summary === "string" ? raw.summary.trim().slice(0, 300) : "",
    startsAt,
    endsAt,
    yearAssumed,
    passages: [...new Set(passages)],
    tags: (Array.isArray(raw.tags) ? raw.tags : []).filter((x: unknown): x is string => typeof x === "string").map((x: string) => x.slice(0, 40)).slice(0, 6),
    url,
    generic: false,
    fromSource: "page",
  };
  if (raw.kind === "message" && typeof raw.series === "string" && raw.series.trim()) item.series = raw.series.trim().slice(0, 200);
  // The page must say so in the series' own block, not only the model.
  if (raw.kind === "series" && raw.current === true && calledCurrent(title, t, allTitles)) item.current = true;
  if (pastNoYear && !startsAt) item.past = true;
  return item;
}

function mergeAbout(about: About, a: any, isHome: boolean) {
  if (!a || typeof a !== "object") return;
  for (const s of Array.isArray(a.serviceTimes) ? a.serviceTimes : []) {
    if (typeof s === "string" && s.trim() && about.serviceTimes.length < 8 && !about.serviceTimes.some((x) => x.toLowerCase() === s.trim().toLowerCase())) {
      about.serviceTimes.push(s.trim().slice(0, 200));
    }
  }
  if (!about.tradition && typeof a.tradition === "string" && a.tradition.trim()) about.tradition = a.tradition.trim().slice(0, 200);
  if (typeof a.summary === "string" && a.summary.trim() && (isHome || !about.summary)) about.summary = a.summary.trim().slice(0, 400);
}

// ---------- a preview, for someone thinking of visiting (§18.4) ----------

export type Preview = { about: About; items: ReadItem[]; refused: Reach["refused"] };

const PREVIEW_MAX_REQUESTS = 6;

/**
 * A short read of a church nobody has chosen yet: its home page and one more page (service times or
 * events, found by the link's name), two model calls at most, the same gate on every request. Nothing
 * is kept by the caller; `church.id` only seeds item ids.
 */
export async function previewRead(church: ChurchToRead, deps: ReaderDeps): Promise<Preview> {
  const today = deps.now().toISOString().slice(0, 10);
  const fetcher = new Fetcher({ fetch: deps.fetch, maxRequests: PREVIEW_MAX_REQUESTS, hostGapMs: deps.hostGapMs });
  const about: About = { serviceTimes: [], tradition: null, summary: "" };
  const counts = { droppedDates: 0, droppedPassages: 0 };
  const home = await fetcher.get(church.website);
  if (!home.ok) return { about, items: [], refused: home.refused };
  const h = assessPage(home.body, home.contentType);
  if (home.status >= 400 || h.accessError) return { about, items: [], refused: home.status >= 400 ? "status" : "access-error" };
  const homeLinks = [...extractLinks(home.body, home.finalUrl), ...extractEmbeds(home.body, home.finalUrl)];
  const pages: Page[] = [{ role: "home", url: home.finalUrl, text: h.text, links: homeLinks, body: home.body, hash: "" }];
  const nextUrl = (["visit", "events", "messages"] as const)
    .map((role) => homeLinks.find((l) => ROLE_LINK[role].test(l.text) && hostOf(l.url) === hostOf(home.finalUrl) && normUrl(l.url) !== normUrl(home.finalUrl))?.url)
    .find(Boolean);
  if (nextUrl) {
    const r = await fetcher.get(nextUrl);
    const a = r.ok ? assessPage(r.body, r.contentType) : null;
    if (r.ok && a && r.status < 400 && a.looksHtml && !a.accessError && !a.js) {
      pages.push({ role: "visit", url: r.finalUrl, text: a.text, links: [...extractLinks(r.body, r.finalUrl), ...extractEmbeds(r.body, r.finalUrl)], body: r.body, hash: "" });
    }
  }
  const items: ReaderItem[] = [];
  for (const page of pages) {
    if (!fetcher.cleared(page.url)) continue;
    let res: any;
    try {
      res = (
        await deps.model(
          extractSystem(today),
          [`Church: ${church.name}`, `Page URL: ${page.url}`, `Links on the page (text -> URL):\n${page.links.slice(0, 150).map((l) => `- ${l.text} -> ${l.url}`).join("\n")}`, `Page text:\n<<<PAGE\n${page.text.slice(0, 15_000)}\nPAGE>>>`].join("\n\n")
        )
      ).json;
    } catch {
      continue;
    }
    mergeAbout(about, res?.about, page.role === "home");
    const tree = buildTree(page.body);
    const pageLinks = new Set([normUrl(page.url), ...page.links.map((l) => normUrl(l.url))]);
    const raws: any[] = Array.isArray(res?.items) ? res.items.slice(0, 25) : [];
    const titles = raws.filter((r) => r?.kind === "event" || r?.kind === "message").map((r) => (typeof r.title === "string" ? r.title : "")).filter(Boolean);
    for (const raw of raws) {
      const item = cleanItem(raw, page, tree, pageLinks, counts, today, titles);
      if (item && item.kind !== "info") items.push(item);
    }
  }
  const unique = dedupe(items.filter((it) => !notKept(it)));
  const { latest } = deriveCurrent(unique, today);
  const kept = keepCurrent(unique, today, latest).slice(0, 5);
  return {
    about,
    refused: null,
    items: kept.map((it) => ({
      id: itemId(church.id, it),
      kind: it.kind,
      title: it.title,
      summary: it.summary,
      startsAt: it.startsAt,
      endsAt: it.endsAt,
      allDay: Boolean(it.startsAt && it.startsAt.length === 10),
      yearAssumed: it.yearAssumed,
      passages: it.passages,
      tags: it.tags,
      series: it.series ?? null,
      url: it.url || null,
      generic: it.generic,
      fromSource: it.fromSource,
    })),
  };
}
