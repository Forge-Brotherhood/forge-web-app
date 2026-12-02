import { extractEmbeds, extractFeedLinks, extractLinks, htmlToText } from "@/lib/church/reader/html";
import { detectPlatforms } from "@/lib/church/reader/platforms";
import { choosePages } from "./choose";
import { addSource, get, textLines, type Chosen, type Knowledge } from "./context";
import { renderThin } from "./render";
import { isFilterUrl, isOutsidePlatform, normUrl, NOT_A_PAGE, parseSitemap, rankChildSitemaps, sameSite } from "./site";

/**
 * The map (church-knowledge-phase1-plan.md §2): the home page, its links and embeds, and the sitemap
 * (XML, a sitemap index, or an HTML sitemap page); then the first choice of pages. At most 4 page
 * requests (robots.txt and redirect hops come on top).
 */

const MAX_CHOSEN = 40;
const MAX_CHILD_SITEMAPS = 3;
const JS_TEXT = 400; // fewer readable characters: drawn by JavaScript

const isHtml = (r: { contentType: string; body: string }) => /html|xml/i.test(r.contentType ?? "") || /^\s*</.test(r.body);

export async function mapSite(k: Knowledge): Promise<Chosen[]> {
  const home = await get(k, k.church.website, "map");
  if (!home) return [];
  k.homeUrl = home.finalUrl;
  k.inSite = (u) => sameSite(u, k.church.website) || sameSite(u, home.finalUrl);
  const homeText = isHtml(home) ? await renderThin(k, home, htmlToText(home.body), true) : "";
  k.chrome = new Set(textLines(homeText));
  if (homeText.length < JS_TEXT) k.unread.push({ url: home.finalUrl, why: "javascript", note: `home page: ${homeText.length} characters` });
  else addSource(k, { url: home.finalUrl, kind: "church", role: "home", text: homeText });
  const homeLinks = [...extractLinks(home.body, home.finalUrl), ...extractEmbeds(home.body, home.finalUrl)];
  detectPlatforms([...homeLinks.map((l) => l.url), ...extractFeedLinks(home.body, home.finalUrl).map((f) => f.url)], home.body, k.refs);

  // The sitemap (not for a site that lives under a path on a shared host). An answer that is a web
  // page rather than XML is an HTML sitemap: its links are candidates.
  const sitemapLinks: Array<{ url: string; text: string }> = [];
  if (new URL(k.church.website).pathname.replace(/\/+$/, "") === "") {
    const sm = await get(k, new URL("/sitemap.xml", home.finalUrl).href, "map");
    const parsed = sm ? parseSitemap(sm.body) : { isIndex: false, locs: [] };
    if (sm && !parsed.locs.length && /<a\b/i.test(sm.body)) sitemapLinks.push(...extractLinks(sm.body, sm.finalUrl));
    else if (parsed.isIndex) {
      for (const child of rankChildSitemaps(parsed.locs).slice(0, MAX_CHILD_SITEMAPS)) {
        const c = await get(k, child, "map");
        if (c) sitemapLinks.push(...parseSitemap(c.body).locs.map((url) => ({ url, text: "" })));
      }
    } else sitemapLinks.push(...parsed.locs.map((url) => ({ url, text: "" })));
  }

  // Candidates: home links (same site, or an outside group or event platform), then sitemap URLs.
  const homeKey = normUrl(home.finalUrl);
  for (const l of homeLinks) addCandidate(k, k.candidates, l.url, l.text === "(embedded)" ? "" : l.text, homeKey);
  for (const l of sitemapLinks) addCandidate(k, k.candidates, l.url, l.text, homeKey);
  return choosePages(k, "map", k.candidates, MAX_CHOSEN);
}

export function addCandidate(k: Knowledge, into: Map<string, { url: string; text: string }>, url: string, text: string, skip: string | null = null) {
  const key = normUrl(url);
  if (!key || key === skip || NOT_A_PAGE.test(url) || isFilterUrl(url)) return;
  if (!k.inSite(url) && !isOutsidePlatform(url)) return;
  const c = into.get(key);
  if (c) {
    if (text && !c.text.includes(text)) c.text = `${c.text} / ${text}`.replace(/^ \/ /, "").slice(0, 160);
    return;
  }
  into.set(key, { url, text: text ?? "" });
}
