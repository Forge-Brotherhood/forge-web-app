// The outside services that carry most church sermons and calendars, recognised from addresses on a
// page: podcast hosts, Apple Podcasts, YouTube, Google Calendar and iCal files. This is the only
// host-specific code in the reader. Nothing here fetches.

const YT_HOSTS = /^(?:www\.|m\.)?(?:youtube\.com|youtube-nocookie\.com)$/i;

// Podcast RSS addresses written somewhere on a page (a link, an embed or page data).
const PODCAST_RSS = [
  /^https?:\/\/anchor\.fm\/s\/[\w-]+\/podcast\/rss$/i,
  /^https?:\/\/feeds\.(?:buzzsprout\.com|libsyn\.com|transistor\.fm|captivate\.fm|simplecast\.com|megaphone\.fm|feedburner\.com|soundcloud\.com|acast\.com|redcircle\.com)\//i,
  /^https?:\/\/feed\.podbean\.com\/[\w-]+\/feed\.xml$/i,
  /^https?:\/\/[\w.-]*omnycontent\.com\/.*\.rss$/i,
  /^https?:\/\/(?:www\.)?rss\.com\/podcasts\/[\w-]+\/?$/i,
  /^https?:\/\/[\w.-]+\/(?:[\w-]+\/)*(?:feed\/podcast\/?|podcast(?:s)?(?:\.xml|\.rss|\/rss\/?|\/feed\/?)|[\w-]*sermons?[\w-]*\/(?:feed|rss)\/?|[\w-]+\.rss)$/i,
];

export type PlatformRefs = {
  podcastFeeds: Set<string>;
  podbean: Set<string>;
  apple: Set<string>;
  ical: Set<string>;
  yt: { channels: Set<string>; handles: Set<string>; users: Set<string>; videos: Set<string>; playlists: Set<string> };
  gcal: Set<string>;
};

export const emptyRefs = (): PlatformRefs => ({
  podcastFeeds: new Set(),
  podbean: new Set(),
  apple: new Set(),
  ical: new Set(),
  yt: { channels: new Set(), handles: new Set(), users: new Set(), videos: new Set(), playlists: new Set() },
  gcal: new Set(),
});

const EMAIL_LIKE = /^[\w.+-]+@[\w.-]+$/;

/**
 * A Google Calendar id as the API wants it. Embeds carry it plain, percent-encoded (sometimes twice)
 * or base64-encoded; null when it is none of these.
 */
export function calendarId(raw: string): string | null {
  let id = raw.trim();
  for (let i = 0; i < 3 && /%[0-9a-f]{2}/i.test(id); i++) {
    try {
      id = decodeURIComponent(id);
    } catch {
      break;
    }
  }
  if (EMAIL_LIKE.test(id)) return id;
  try {
    const decoded = Buffer.from(id.replace(/-/g, "+").replace(/_/g, "/"), "base64").toString("utf8");
    if (EMAIL_LIKE.test(decoded)) return decoded;
  } catch {
    // not base64
  }
  return null;
}

/** urls: links and embeds of a page (absolute). html: the page, scanned only for podcast feed addresses. */
export function detectPlatforms(urls: string[], html: string, refs: PlatformRefs = emptyRefs()): PlatformRefs {
  for (const raw of urls) {
    let u: URL;
    try {
      u = new URL(raw);
    } catch {
      continue;
    }
    const host = u.hostname.toLowerCase();
    const path = u.pathname;
    if (YT_HOSTS.test(host)) {
      let m: RegExpMatchArray | null;
      const channelParam = u.searchParams.get("channel") ?? "";
      if ((m = path.match(/^\/channel\/(UC[\w-]{22})/))) refs.yt.channels.add(m[1]);
      else if ((m = path.match(/^\/@([\w.-]+)/))) refs.yt.handles.add(m[1]);
      else if ((m = path.match(/^\/user\/([\w-]+)/))) refs.yt.users.add(m[1]);
      else if (path.startsWith("/embed/live_stream") && /^UC[\w-]{22}$/.test(channelParam)) refs.yt.channels.add(channelParam);
      else if ((m = path.match(/^\/(?:embed|shorts|live)\/([\w-]{11})(?:$|[/?])/))) refs.yt.videos.add(m[1]);
      else if (path === "/watch" && /^[\w-]{11}$/.test(u.searchParams.get("v") ?? "")) refs.yt.videos.add(u.searchParams.get("v")!);
      const list = u.searchParams.get("list") ?? "";
      if (/^(?:PL|UU)[\w-]{10,}$/.test(list)) refs.yt.playlists.add(list);
      continue;
    }
    if (host === "youtu.be") {
      const id = path.slice(1, 12);
      if (/^[\w-]{11}$/.test(id)) refs.yt.videos.add(id);
      continue;
    }
    if (host === "calendar.google.com" || (host === "www.google.com" && path.startsWith("/calendar"))) {
      for (const value of [...u.searchParams.getAll("src"), ...u.searchParams.getAll("cid")]) {
        // An "add to Google Calendar" button names the church's own iCal feed: that is not a Google calendar.
        if (/^(?:webcal|https?):\/\//i.test(value)) {
          refs.ical.add(value.replace(/^webcal:/i, "https:"));
          continue;
        }
        const id = calendarId(value);
        if (id) refs.gcal.add(id);
      }
      const m = path.match(/\/calendar\/ical\/([^/]+)\/public\//);
      const id = m ? calendarId(m[1]) : null;
      if (id) refs.gcal.add(id);
      continue;
    }
    if (/^(?:www\.)?podcasts\.apple\.com$|^itunes\.apple\.com$/.test(host)) {
      const m = path.match(/\/id(\d{5,})/);
      if (m) refs.apple.add(m[1]);
      continue;
    }
    if (/^[\w-]+\.podbean\.com$/.test(host) && !/^(www|feed|api|static|pbcdn\d*|mcdn)\./.test(host)) {
      refs.podbean.add(host.split(".")[0]);
      continue;
    }
    if (/\.ics$/i.test(path) || /^webcal:/i.test(raw) || u.searchParams.get("ical") === "1") {
      refs.ical.add(raw.replace(/^webcal:/i, "https:"));
      continue;
    }
    if (PODCAST_RSS.some((re) => re.test(raw))) refs.podcastFeeds.add(raw);
  }
  // Podcast feed addresses anywhere in the raw markup (attributes, inline scripts, escaped JSON).
  const unescaped = String(html).replace(/\\u0026/g, "&").replace(/\\\//g, "/").replace(/&amp;/g, "&");
  for (const m of unescaped.matchAll(/https?:\/\/[^\s"'<>\\)]+/g)) {
    const url = m[0].replace(/[.,;]+$/, "").replace(/&quot;?.*$/, "").replace(/(?:%22)+\/?$/i, "");
    if (PODCAST_RSS.some((re) => re.test(url))) refs.podcastFeeds.add(url);
    // A Buzzsprout player (buzzsprout.com/<id>.js or /<id>/...) names its show; the feed is feeds.buzzsprout.com/<id>.rss.
    const bz = url.match(/^https?:\/\/(?:www\.)?buzzsprout\.com\/(\d+)(?:[./?]|$)/i);
    if (bz) refs.podcastFeeds.add(`https://feeds.buzzsprout.com/${bz[1]}.rss`);
  }
  // Google's built-in calendars (national holidays, birthdays) are not the church's.
  for (const id of refs.gcal) if (/@group\.v\.calendar\.google\.com$/i.test(id)) refs.gcal.delete(id);
  return refs;
}

const hostOf = (url: string) => {
  try {
    return new URL(url).hostname;
  } catch {
    return "";
  }
};
export const isYouTube = (url: string) => YT_HOSTS.test(hostOf(url)) || hostOf(url) === "youtu.be";
export const isGoogleCalendar = (url: string) => {
  try {
    const u = new URL(url);
    return u.hostname === "calendar.google.com" || (u.hostname === "www.google.com" && u.pathname.startsWith("/calendar"));
  } catch {
    return false;
  }
};
