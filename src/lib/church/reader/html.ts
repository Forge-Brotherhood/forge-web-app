// HTML reduced to text and links with regular expressions. Nothing from a page is ever executed.

export type PageLink = { text: string; url: string };

const NAMED: Record<string, string> = {
  amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " ", ndash: "–", mdash: "—", rsquo: "’", lsquo: "‘",
  rdquo: "”", ldquo: "“", hellip: "…", bull: "•", middot: "·", copy: "©", reg: "®", trade: "™", eacute: "é",
  egrave: "è", aacute: "á", ntilde: "ñ", ouml: "ö", uuml: "ü", auml: "ä", ccedil: "ç",
};

export function decodeEntities(s: string): string {
  return s.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (m, e: string) => {
    if (e[0] === "#") {
      const n = e[1] === "x" || e[1] === "X" ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
      try {
        return String.fromCodePoint(n);
      } catch {
        return m;
      }
    }
    return NAMED[e.toLowerCase()] ?? m;
  });
}

const stripInvisible = (html: string) =>
  html.replace(/<!--[\s\S]*?-->/g, " ").replace(/<(script|style|noscript|svg|template|iframe|head)\b[\s\S]*?<\/\1\s*>/gi, " ");

export function htmlToText(html: string): string {
  const text = stripInvisible(html)
    .replace(/<(br|hr)\b[^>]*>/gi, "\n")
    .replace(/<\/?(p|div|section|article|header|footer|nav|main|aside|li|ul|ol|h[1-6]|tr|td|th|table|blockquote|figure|figcaption|dt|dd|button|time)\b[^>]*>/gi, "\n")
    .replace(/<[^>]+>/g, " ");
  return decodeEntities(text)
    .split("\n")
    .map((l) => l.replace(/[ \t\r\f\v ]+/g, " ").trim())
    .filter(Boolean)
    .join("\n");
}

function attrs(tag: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const m of tag.matchAll(/([a-z:-]+)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/gi)) {
    out[m[1].toLowerCase()] = decodeEntities(m[2] ?? m[3] ?? m[4] ?? "");
  }
  return out;
}

/** An absolute http(s) address, or null. Tracking parameters and the fragment are dropped. */
export function resolveUrl(href: string | undefined, base: string): string | null {
  if (!href) return null;
  // Addresses copied out of script strings arrive wrapped in (escaped) quotes: \"/events/\".
  const h = href
    .trim()
    .replace(/^(?:\\?["'])+|(?:\\?["'])+$/g, "")
    .replace(/\\\//g, "/");
  if (/^(mailto|tel|javascript|sms|data):/i.test(h) || h.startsWith("#")) return null;
  try {
    const u = new URL(h.replace(/^webcal:/i, "https:"), base);
    if (!/^https?:$/.test(u.protocol)) return null;
    u.hash = "";
    // A quote mark left over from page data at the end of the path ("/feed/rss2/%22/").
    u.pathname = u.pathname.replace(/(?:%22|")+\/?$/i, "");
    for (const k of [...u.searchParams.keys()]) if (/^utm_/i.test(k)) u.searchParams.delete(k);
    return u.href;
  } catch {
    return null;
  }
}

export function extractLinks(html: string, base: string): PageLink[] {
  const seen = new Set<string>();
  const links: PageLink[] = [];
  for (const m of stripInvisible(html).matchAll(/<a\b([^>]*)>([\s\S]*?)<\/a\s*>/gi)) {
    const a = attrs(m[1]);
    // Old hand-built sites navigate with onclick="location.assign('page.html')": the address is read, never run.
    const onclick = (a.onclick ?? "").match(/(?:location(?:\.href)?\s*=|location\.(?:assign|replace)\(|window\.open\()\s*['"]([^'"]+)['"]/i)?.[1];
    const url = resolveUrl(a.href, base) ?? resolveUrl(onclick, base);
    if (!url) continue;
    const text = (
      decodeEntities(m[2].replace(/<[^>]+>/g, " ")).replace(/\\[nrt]/g, " ").replace(/\s+/g, " ").trim() ||
      a["aria-label"] ||
      a.title ||
      ""
    ).slice(0, 120);
    const key = `${url}|${text}`;
    if (seen.has(key)) continue;
    seen.add(key);
    links.push({ text, url });
  }
  return links;
}

/** Feed <link>s in the head, plus calendar links (.ics, webcal:) anywhere on the page. */
export function extractFeedLinks(html: string, base: string): Array<{ type: "rss" | "ical"; url: string; title: string }> {
  const feeds: Array<{ type: "rss" | "ical"; url: string; title: string }> = [];
  const seen = new Set<string>();
  const add = (type: "rss" | "ical", url: string | null, title?: string) => {
    if (url && !seen.has(url)) {
      seen.add(url);
      feeds.push({ type, url, title: (title ?? "").slice(0, 120) });
    }
  };
  for (const m of html.matchAll(/<link\b([^>]*)>/gi)) {
    const a = attrs(m[1]);
    if (!/alternate/i.test(a.rel ?? "")) continue;
    const type = (a.type ?? "").toLowerCase();
    if (/rss|atom/.test(type)) add("rss", resolveUrl(a.href, base), a.title);
    else if (/calendar/.test(type)) add("ical", resolveUrl(a.href, base), a.title);
  }
  for (const m of stripInvisible(html).matchAll(/<a\b([^>]*)>/gi)) {
    const href = (attrs(m[1]).href ?? "").trim();
    if (/^webcal:/i.test(href) || /\.ics(\?|$)/i.test(href)) add("ical", resolveUrl(href, base));
  }
  return feeds;
}

/** <iframe>/<embed> sources count as links, and so does an address a wrapper player carries in src= or url=. */
export function extractEmbeds(html: string, base: string): PageLink[] {
  const out: PageLink[] = [];
  const seen = new Set<string>();
  const add = (u: string | null) => {
    if (u && !seen.has(u)) {
      seen.add(u);
      out.push({ text: "(embedded)", url: u });
    }
  };
  for (const m of html.replace(/<!--[\s\S]*?-->/g, " ").matchAll(/<(iframe|embed)\b([^>]*)>/gi)) {
    const a = attrs(m[2]);
    for (const raw of [a.src, a["data-src"], a["data-lazy-src"]]) {
      if (!raw || raw.includes("${")) continue;
      const url = resolveUrl(raw, base);
      if (!url) continue;
      add(url);
      const inner = new URL(url).searchParams;
      for (const k of ["src", "url"]) {
        const v = inner.get(k);
        if (v && /^https?:\/\//i.test(v)) add(resolveUrl(v, base));
      }
    }
  }
  return out;
}
