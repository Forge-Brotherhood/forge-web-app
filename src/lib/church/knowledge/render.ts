import { htmlToText } from "@/lib/church/reader/html";
import { BUSY_LIMIT, ownLength, sleep, textLines, type Knowledge } from "./context";
import { hostOf } from "./site";

/**
 * When a page is drawn in a browser (church-knowledge-plan.md §3 step 2): the Phase 0 rules, unchanged.
 * The browser itself (headless Chromium with the public-address guard) comes with the Workflow (phase 1
 * plan §3.1); here it is any function that draws a page.
 */

/** Draws a page and returns its HTML, or null. Only called for a page the fetcher already read. */
export type RenderPage = (url: string) => Promise<{ html: string; finalUrl: string } | null>;

const RENDER_GAP_MS = 2000;
// Fewer characters beyond the home page's own lines (menus, footer): render it. Rendering must add at
// least this much beyond them to count.
export const THIN = 150;

/**
 * Renders a church-site page when the plain fetch gave little beyond the menus, and every later page of
 * the site once rendering has drawn more on one (a JavaScript site's pages can carry static text and
 * unfilled templates that pass the menus test). When rendering draws more, the rendered HTML replaces
 * r.body (so links and directory entries come from it too). A page sent as data (JSON) rather than
 * markup is rendered too, and its plain text never read.
 */
export async function renderThin(k: Knowledge, r: { body: string; finalUrl: string }, text: string, isHome = false): Promise<string> {
  const data = !/^\s*</.test(r.body);
  if (data) text = "";
  if (!k.deps.render || !k.inSite(r.finalUrl) || (!data && !k.renderAll && ownLength(k, text) >= THIN)) return text;
  if ((k.busyHosts.get(hostOf(r.finalUrl)) ?? 0) >= BUSY_LIMIT) return text;
  // What rendering adds to every page (a script-built menu, banner or widget) is furniture, like the
  // menus: learnt once from the rendered home page.
  if (!k.renderedHome && k.homeUrl && !isHome) {
    k.renderedHome = true;
    const home = await render(k, k.homeUrl);
    for (const line of textLines(home ? htmlToText(home.html) : "")) k.chrome.add(line);
  }
  const got = await render(k, r.finalUrl);
  if (!got) return text;
  const drawn = htmlToText(got.html);
  // A real gain switches the site to rendering. After that the rendered page is kept whatever its
  // length: it is what a visitor sees (a plain fetch can be a template shell about as long).
  if (!data && ownLength(k, drawn) - ownLength(k, text) >= THIN) k.renderAll = true;
  else if (!data && !k.renderAll) return text;
  r.body = got.html;
  return drawn;
}

/** Renders load the page's own requests too: at least RENDER_GAP_MS apart. */
async function render(k: Knowledge, url: string) {
  await sleep(k, Math.max(0, k.lastRender + RENDER_GAP_MS - Date.now()));
  k.lastRender = Date.now();
  k.cost.renders++;
  return k.deps.render!(url);
}
