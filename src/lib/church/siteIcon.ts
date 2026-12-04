import { resolveUrl } from "@/lib/church/reader/html";
import { publicFetch } from "@/lib/church/reader/publicFetch";
import { USER_AGENT } from "@/lib/church/reader/fetcher";

/** A church website's icon, for the sources under Lumen's answers (lumen-answers-plan.md). */

const MAX_BYTES = 200_000;
const MAX_HOPS = 3;
const TIMEOUT_MS = 5_000;

/** Fetches a public address, following up to three redirects, each checked again. */
async function get(url: string): Promise<Response | null> {
  let at = url;
  for (let hop = 0; hop <= MAX_HOPS; hop++) {
    const res = await publicFetch(at, {
      headers: { "User-Agent": USER_AGENT },
      redirect: "manual",
      signal: AbortSignal.timeout(TIMEOUT_MS),
    }).catch(() => null);
    if (!res) return null;
    const next = res.status >= 300 && res.status < 400 ? resolveUrl(res.headers.get("location") ?? "", at) : null;
    if (!next) return res.ok ? res : null;
    at = next;
  }
  return null;
}

/** Icon addresses a page names, best first: the touch icon (large, opaque), then other icons; never SVG, which the app cannot draw. */
export function iconLinks(html: string, base: string): string[] {
  const found: Array<{ url: string; rank: number }> = [];
  for (const tag of html.match(/<link\b[^>]*>/gi) ?? []) {
    const rel = tag.match(/\brel\s*=\s*["']?([^"'>]+)/i)?.[1].toLowerCase() ?? "";
    const href = tag.match(/\bhref\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/i);
    const url = resolveUrl(href?.[1] ?? href?.[2] ?? href?.[3], base);
    if (!url || /\.svg(\?|$)/i.test(url) || /image\/svg/i.test(tag)) continue;
    if (rel.includes("apple-touch-icon")) found.push({ url, rank: 0 });
    else if (/\bicon\b/.test(rel)) found.push({ url, rank: 1 });
  }
  return found.sort((a, b) => a.rank - b.rank).map((f) => f.url);
}

/** The site's icon: its touch icon or icon, else /favicon.ico; null when none is a usable image. */
export async function fetchSiteIcon(home: string): Promise<{ bytes: ArrayBuffer; type: string } | null> {
  const page = await get(home);
  const html = page && /html/i.test(page.headers.get("content-type") ?? "") ? (await page.text()).slice(0, 300_000) : "";
  const candidates = [...iconLinks(html, page?.url || home), new URL("/favicon.ico", home).toString()];
  for (const url of candidates) {
    const res = await get(url);
    const type = res?.headers.get("content-type") ?? "";
    if (!res || !/^image\//i.test(type) || /svg/i.test(type)) continue;
    const bytes = await res.arrayBuffer();
    if (bytes.byteLength && bytes.byteLength <= MAX_BYTES) return { bytes, type };
  }
  return null;
}
