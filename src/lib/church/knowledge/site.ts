// Site mapping helpers: sitemaps, same-site tests, directory pagination and entry links. Regex only;
// nothing from a page is executed.

import { extractLinks } from "@/lib/church/reader/html";

export const bareHost = (h: string) => String(h).toLowerCase().replace(/^www\./, "");
export const hostOf = (u: string) => {
  try {
    return new URL(u).host.toLowerCase();
  } catch {
    return "";
  }
};
export const normUrl = (u: string) => {
  try {
    const x = new URL(u);
    x.hash = "";
    return x.href.replace(/\/$/, "");
  } catch {
    return null;
  }
};

// Hosts that hold many sites under paths. Anywhere else a website with a path (a campus page) is still
// the whole host.
const SHARED_HOST = /^(sites\.google\.com|[^.]+\.wixsite\.com)$/i;

/** The path that bounds the church's site: on a shared host, the website's path (sites.google.com/view/x); else "". */
export function sitePath(website: string): string {
  try {
    const w = new URL(website);
    return SHARED_HOST.test(bareHost(w.host)) ? w.pathname.replace(/\/+$/, "") : "";
  } catch {
    return "";
  }
}

/**
 * The church's host and its www. twin (and, for a site under a path on a shared host, only addresses
 * under that path).
 */
export function sameSite(url: string, website: string): boolean {
  try {
    const u = new URL(url);
    const w = new URL(website);
    if (bareHost(u.host) !== bareHost(w.host)) return false;
    const base = sitePath(website);
    return !base || u.pathname === base || u.pathname.startsWith(base + "/");
  } catch {
    return false;
  }
}

/** Outside group-directory and event platforms whose pages are worth reading. */
export const OUTSIDE_PLATFORM = /(^|\.)(churchcenter\.com|ccbchurch\.com|onrealm\.com|subsplash\.com|subspla\.sh|tithely\.com|breezechms\.com|planningcenteronline\.com|eventbrite\.com|church\.tools|elexiochms\.com|touchpointsoftware\.com|faithlife\.com|churchtrac\.com|360unite\.com)$/i;
export const isOutsidePlatform = (url: string) => OUTSIDE_PLATFORM.test(hostOf(url));

export const NOT_A_PAGE = /\.(pdf|jpe?g|png|gif|webp|svg|mp3|mp4|m4a|mov|zip|docx?|xlsx?|pptx?|ics|xml|css|js|json)(\?|$)/i;

// Filter, sort and search-result URLs are never candidates.
const FILTER_QUERY = /^(_.*|.*categor.*|cat|s|q|search|.*tag.*|.*filter.*|sort|orderby|order)$/i;
export const isFilterUrl = (url: string) => {
  try {
    return [...new URL(url).searchParams.keys()].some((k) => FILTER_QUERY.test(k));
  } catch {
    return false;
  }
};

/** <loc> entries of a sitemap or a sitemap index. */
export function parseSitemap(xml: string): { isIndex: boolean; locs: string[] } {
  const locs = [...String(xml).matchAll(/<loc>\s*(?:<!\[CDATA\[)?\s*([^<\]\s]+)\s*(?:\]\]>)?\s*<\/loc>/gi)].map((m) => m[1].replace(/&amp;/g, "&"));
  return { isIndex: /<sitemapindex\b/i.test(xml), locs };
}

/** Child sitemaps most likely to hold pages that matter come first. */
export function rankChildSitemaps(locs: string[]): string[] {
  const score = (u: string) => {
    const s = u.toLowerCase();
    if (/page|ministr|group|event|location|campus|serve|class|connect|program/.test(s)) return 0;
    if (/sermon|message|series|podcast/.test(s)) return 2;
    if (/post|tag|categor|author|product|attachment|archive/.test(s)) return 3;
    return 1;
  };
  return [...locs].sort((a, b) => score(a) - score(b));
}

// ---------- pagination ----------

const PAGE_PARAM = /^(page|paged|pg|p|pagenum|page_num|sf_paged)$/i;

/** The listing address with its page number taken out, and the page number (1 when none). */
export function pageOf(url: string): { base: string; n: number } | null {
  try {
    const u = new URL(url);
    u.hash = "";
    let n = 1;
    const m = u.pathname.match(/^(.*?)\/page\/(\d+)\/?$/i);
    if (m) {
      n = Number(m[2]);
      u.pathname = m[1] + "/";
    }
    for (const [k, v] of [...u.searchParams]) {
      if (PAGE_PARAM.test(k) && /^\d+$/.test(v)) {
        n = Number(v);
        u.searchParams.delete(k);
      }
    }
    return { base: u.href.replace(/\/$/, ""), n };
  } catch {
    return null;
  }
}

const NEXT_TEXT = /^(?:next(?: page)?|older(?: posts| entries| events)?|more(?: results)?|load more|siguiente)?\s*[›»→>]*$/i;

/**
 * The next page of a listing, or null. Order: rel="next"; the lowest-numbered page above the current
 * one under the same base (/page/N/, ?page=N); an <a> whose text is "Next" / "»" on the same path.
 */
export function nextPageUrl(html: string, pageUrl: string): string | null {
  const here = pageOf(pageUrl);
  if (!here) return null;
  const ok = (u: string) => {
    const p = pageOf(u);
    return p && p.base === here.base && p.n > here.n ? u : null;
  };
  for (const m of String(html).matchAll(/<(?:link|a)\b[^>]*\brel=["']?next["']?[^>]*>/gi)) {
    const href = m[0].match(/\bhref=["']([^"']+)["']/i)?.[1];
    if (!href) continue;
    try {
      const u = new URL(href.replace(/&amp;/g, "&"), pageUrl).href;
      if (ok(u)) return u;
    } catch {
      // not an address
    }
  }
  const links = extractLinks(html, pageUrl);
  let best: { url: string; n: number } | null = null;
  for (const l of links) {
    const p = pageOf(l.url);
    if (p && p.base === here.base && p.n > here.n && (!best || p.n < best.n)) best = { url: l.url, n: p.n };
  }
  if (best) return best.url;
  const path = new URL(pageUrl).pathname;
  for (const l of links) {
    if (!l.text || !NEXT_TEXT.test(l.text.trim()) || !/[a-z›»→>]/i.test(l.text)) continue;
    try {
      const u = new URL(l.url);
      if (u.host === new URL(pageUrl).host && u.pathname === path && u.href !== pageUrl) return l.url;
    } catch {
      // not an address
    }
  }
  return null;
}

// ---------- directory entries ----------

/**
 * Entry pages of a directory: links on its listing pages, on the listing's host, whose path extends
 * the listing's path (/connect-group/ -> /connect-group/<slug>/), not counting its own pagination.
 */
export function entryLinks(listingPages: Array<{ url: string; html: string }>): string[] {
  const here = pageOf(listingPages[0].url)!;
  const first = new URL(listingPages[0].url);
  const basePath = new URL(here.base).pathname.replace(/\/+$/, "");
  const out: string[] = [];
  const seen = new Set<string>();
  for (const page of listingPages) {
    for (const l of extractLinks(page.html, page.url)) {
      let u: URL;
      try {
        u = new URL(l.url);
      } catch {
        continue;
      }
      const key = normUrl(l.url)!;
      const path = u.pathname.replace(/\/+$/, "");
      if (u.host !== first.host || !path.startsWith(basePath + "/") || path === basePath || seen.has(key)) continue;
      if (NOT_A_PAGE.test(l.url) || /\/(feed|page\/\d+)$/i.test(path) || pageOf(l.url)?.base === here.base) continue;
      seen.add(key);
      out.push(l.url);
    }
  }
  return out;
}
