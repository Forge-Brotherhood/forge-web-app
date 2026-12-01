// Feeds read in code: podcast RSS/Atom, iCal, and the YouTube Data and Google Calendar API answers.
// Their dates and titles come straight from the feed.

import { decodeEntities } from "./html";

export type FeedEntry = {
  kind: "message" | "event";
  title: string;
  startsAt: string | null;
  endsAt?: string | null;
  url: string;
  description: string;
  /** Length of the audio or video, when the feed gives it. */
  durationSec?: number;
  /** A stream that has not started yet. */
  scheduled?: boolean;
  /** Dated by when it was put online (a podcast or plain video upload), not when it was preached or streamed. */
  uploadDate?: boolean;
  allDay?: boolean;
};

const MAX_MESSAGES = 10;
const MAX_EVENTS = 25;
const MON: Record<string, number> = { jan: 1, feb: 2, mar: 3, apr: 4, may: 5, jun: 6, jul: 7, aug: 8, sep: 9, oct: 10, nov: 11, dec: 12 };
const pad = (n: number) => String(n).padStart(2, "0");

export type ParsedFeed = { kind: "podcast" | "feed" | "rss" | "ical" | "unknown"; items: FeedEntry[]; note?: string };

/** forceMessages: treat entries as messages without podcast markers (a feed whose address names sermons). */
export function parseFeed(body: string, today: string, forceMessages = false): ParsedFeed {
  if (/BEGIN:VCALENDAR/i.test(body.slice(0, 2000))) return parseIcal(body, today);
  if (/<(rss|feed|rdf:RDF)\b/i.test(body.slice(0, 5000))) return parseRss(body, forceMessages);
  return { kind: "unknown", items: [], note: "not_a_feed" };
}

/** A tag's text. Line breaks are kept, so a description's reference line stays a line of its own. */
const tag = (xml: string, name: string) => {
  const m = xml.match(new RegExp(`<${name}\\b[^>]*>([\\s\\S]*?)</${name}>`, "i"));
  if (!m) return "";
  const inner = m[1].replace(/^\s*<!\[CDATA\[([\s\S]*?)\]\]>\s*$/, "$1");
  return decodeEntities(inner.replace(/<(br|\/p|\/div|\/li)\b[^>]*>/gi, "\n").replace(/<[^>]+>/g, " "))
    .split("\n")
    .map((l) => l.replace(/[ \t\r\f\v ]+/g, " ").trim())
    .filter(Boolean)
    .join("\n");
};

/** The calendar date as written in the feed's own timestamp (no time-zone shifting). */
function feedDate(s: string): string | null {
  if (!s) return null;
  let m = s.match(/(\d{4})-(\d{2})-(\d{2})/);
  if (m) return `${m[1]}-${m[2]}-${m[3]}`;
  m = s.match(/(\d{1,2})\s+([A-Za-z]{3})[a-z]*\s+(\d{4})/);
  if (m && MON[m[2].toLowerCase()]) return `${m[3]}-${pad(MON[m[2].toLowerCase()])}-${pad(Number(m[1]))}`;
  return null;
}

/** "1:02:03", "35:49", "2149" or an ISO 8601 duration ("PT1H2M3S"), in seconds. */
export function durationSec(d: unknown): number | undefined {
  const s = String(d ?? "").trim();
  let m = s.match(/^P(?:(\d+)D)?T?(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?$/);
  if (m && s !== "P" && s !== "PT") return Number(m[1] ?? 0) * 86400 + Number(m[2] ?? 0) * 3600 + Number(m[3] ?? 0) * 60 + Number(m[4] ?? 0);
  m = s.match(/^(?:(\d+):)?(\d{1,2}):(\d{2})$/);
  if (m) return Number(m[1] ?? 0) * 3600 + Number(m[2]) * 60 + Number(m[3]);
  if (/^\d+$/.test(s)) return Number(s);
  return undefined;
}

function parseRss(xml: string, forceMessages: boolean): ParsedFeed {
  const isPodcast = /xmlns:itunes|<enclosure\b[^>]*type=["'](audio|video)/i.test(xml);
  const blocks = [...xml.matchAll(/<(item|entry)\b[\s\S]*?<\/\1>/gi)].map((m) => m[0]);
  const entries: FeedEntry[] = blocks
    .map((b) => {
      const atomLink = b.match(/<link\b[^>]*href=["']([^"']+)["']/i)?.[1];
      const duration = durationSec(tag(b, "itunes:duration"));
      return {
        kind: "message" as const,
        title: tag(b, "title").replace(/\n/g, " "),
        startsAt: feedDate(tag(b, "pubDate") || tag(b, "published") || tag(b, "updated") || tag(b, "dc:date")),
        url: (tag(b, "link") || atomLink || "").trim(),
        description: (tag(b, "itunes:summary") || tag(b, "description") || tag(b, "summary") || tag(b, "media:description")).slice(0, 2000),
        ...(duration !== undefined ? { durationSec: duration } : {}),
        uploadDate: true,
      };
    })
    .filter((e) => e.title);
  entries.sort((a, b) => (b.startsAt ?? "").localeCompare(a.startsAt ?? ""));
  if (!isPodcast && !forceMessages) return { kind: "rss", items: [], note: "not_a_podcast" };
  return { kind: isPodcast ? "podcast" : "feed", items: entries.slice(0, MAX_MESSAGES) };
}

const icalText = (v: string) => v.replace(/\\n/gi, "\n").replace(/\\([,;\\])/g, "$1").trim();

function icalDate(value: string): string | null {
  const m = value.match(/^(\d{4})(\d{2})(\d{2})(?:T(\d{2})(\d{2})(\d{2})?(Z)?)?$/);
  if (!m) return null;
  if (!m[4]) return `${m[1]}-${m[2]}-${m[3]}`;
  return `${m[1]}-${m[2]}-${m[3]}T${m[4]}:${m[5]}${m[7] ? ":00Z" : ""}`;
}

function parseIcal(text: string, today: string): ParsedFeed {
  const lines = text.replace(/\r?\n[ \t]/g, "").split(/\r?\n/);
  const events: Array<Record<string, { params: string; value: string }>> = [];
  let ev: Record<string, { params: string; value: string }> | null = null;
  for (const line of lines) {
    if (/^BEGIN:VEVENT/i.test(line)) {
      ev = {};
      continue;
    }
    if (/^END:VEVENT/i.test(line)) {
      if (ev) events.push(ev);
      ev = null;
      continue;
    }
    if (!ev) continue;
    const m = line.match(/^([A-Z-]+)((?:;[^:]*)?):(.*)$/i);
    if (!m) continue;
    const key = m[1].toUpperCase();
    if (!(key in ev)) ev[key] = { params: m[2], value: m[3] };
  }
  const items: FeedEntry[] = [];
  for (const e of events) {
    const start = e.DTSTART ? icalDate(e.DTSTART.value.trim()) : null;
    if (!start || !e.SUMMARY) continue;
    const end = e.DTEND ? icalDate(e.DTEND.value.trim()) : null;
    if (/CANCELLED/i.test(e.STATUS?.value ?? "")) continue;
    // Repeats are not expanded: a repeating event that began in the past is left out.
    if ((end ?? start).slice(0, 10) < today) continue;
    items.push({
      kind: "event",
      title: icalText(e.SUMMARY.value).replace(/\n/g, " ").slice(0, 200),
      startsAt: start,
      endsAt: end,
      url: e.URL?.value?.trim() || "",
      description: icalText(e.DESCRIPTION?.value ?? "").slice(0, 2000),
      allDay: start.length === 10,
    });
  }
  items.sort((a, b) => (a.startsAt ?? "").localeCompare(b.startsAt ?? ""));
  return { kind: "ical", items: items.slice(0, MAX_EVENTS) };
}

type YouTubeDetails = Map<string, any>;

export const mergeYouTubeDetails = (json: any): YouTubeDetails => {
  const map: YouTubeDetails = new Map();
  for (const v of json?.items ?? []) if (v?.id) map.set(v.id, v);
  return map;
};

/**
 * YouTube playlist items as messages. With the video details, a stream is dated by its actual start
 * (its publish date is when it was set up, often days earlier); one not yet started is scheduled.
 */
export function youTubeEntries(playlistJson: any, details: YouTubeDetails | null): FeedEntry[] {
  return (playlistJson?.items ?? [])
    .map((v: any): FeedEntry => {
      const id = v?.contentDetails?.videoId;
      const d = id && details ? details.get(id) : null;
      const e: FeedEntry = {
        kind: "message",
        title: String(v?.snippet?.title ?? ""),
        startsAt: v?.contentDetails?.videoPublishedAt ?? v?.snippet?.publishedAt ?? null,
        url: id ? `https://www.youtube.com/watch?v=${id}` : "",
        description: String(v?.snippet?.description ?? "").slice(0, 2000),
        uploadDate: true,
      };
      if (d) {
        const live = d.liveStreamingDetails;
        if (live?.actualStartTime) {
          e.startsAt = live.actualStartTime;
          e.uploadDate = false;
        } else if (live || d.snippet?.liveBroadcastContent === "upcoming") {
          e.scheduled = true;
          e.startsAt = live?.scheduledStartTime ?? e.startsAt;
        }
        if (d.snippet?.liveBroadcastContent === "upcoming") e.scheduled = true;
        const sec = durationSec(d.contentDetails?.duration);
        if (sec !== undefined && !(sec === 0 && e.scheduled)) e.durationSec = sec;
      }
      return e;
    })
    .filter((e: FeedEntry) => e.title && e.title !== "Private video" && e.title !== "Deleted video");
}

export function googleCalendarEntries(json: any): FeedEntry[] {
  return (json?.items ?? [])
    .filter((e: any) => e?.summary && e.status !== "cancelled")
    .map(
      (e: any): FeedEntry => ({
        kind: "event",
        title: String(e.summary).slice(0, 200),
        startsAt: e.start?.dateTime?.slice(0, 16) ?? e.start?.date ?? null,
        endsAt: e.end?.dateTime?.slice(0, 16) ?? null,
        url: e.htmlLink ?? "",
        description: String(e.description ?? "").slice(0, 2000),
        allDay: !e.start?.dateTime,
      })
    )
    .filter((e: FeedEntry) => e.startsAt);
}
