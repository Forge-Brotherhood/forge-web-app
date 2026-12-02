import type { Browser } from "playwright-core";
import { USER_AGENT, type FetchLike } from "@/lib/church/reader/fetcher";
import { publicFetch } from "@/lib/church/reader/publicFetch";
import type { RenderPage } from "./render";
import { hostOf } from "./site";

/**
 * Headless Chromium for pages drawn by JavaScript (church-knowledge-phase1-plan.md §3.1). A church
 * site's scripts can ask the browser for anything, so the browser never reaches the network itself:
 * it is pointed at a proxy that does not exist, and every request it makes (the page, its scripts and
 * data, each redirect hop) is answered by `fetch`, publicFetch by default, which refuses an address
 * that names or resolves to this machine, a private network or a cloud metadata address. Images,
 * media, fonts, WebSockets and service workers are not loaded. Each page gets a fresh context, so no
 * cookies are kept.
 */

const SKIP = new Set(["image", "media", "font"]);
// A page's own data can be slow from Vercel: Saddleback's group finder loads every group in one
// 1.8 MB answer that took 13-15 s there (1 s locally), and with 15 s it was cut off.
const REQUEST_TIMEOUT_MS = 30_000;
const PAGE_TIMEOUT_MS = 45_000;
const SETTLE_TIMEOUT_MS = 8_000;
const MAX_REDIRECTS = 5;
// Nothing listens here: anything the browser tries to fetch on its own fails.
const NO_NETWORK = { server: "http://127.0.0.1:9", bypass: "<-loopback>" };
// Node's fetch has already decoded the body, and the browser sets these itself.
const DROP_HEADERS = new Set(["content-encoding", "content-length", "transfer-encoding", "set-cookie"]);

export type Renderer = { render: RenderPage; close: () => Promise<void> };

export function browserRenderer(fetch: FetchLike = publicFetch): Renderer {
  let browser: Promise<Browser> | null = null;
  return {
    async render(url) {
      browser ??= launch();
      const context = await (await browser).newContext({ userAgent: USER_AGENT, serviceWorkers: "block" });
      // Counts only, never addresses beyond the host or any page text: why a page drew less than it should.
      const started = Date.now();
      const seen = { requests: 0, failed: 0, badStatus: 0, bytes: 0, largest: 0, gotoError: null as string | null };
      try {
        await context.routeWebSocket(/.*/, (ws) => ws.close());
        await context.route("**/*", async (route) => {
          const req = route.request();
          if (SKIP.has(req.resourceType()) || !/^https?:/.test(req.url())) return route.abort();
          seen.requests++;
          const asked = Date.now();
          let bytes = 0;
          try {
            const headers: Record<string, string> = { ...req.headers(), "user-agent": USER_AGENT };
            delete headers.cookie;
            // publicFetch passes everything after its address check to fetch, method and body included.
            // Redirects are followed here, each hop checked: the browser would follow a fulfilled
            // redirect itself without asking this route again.
            let target = req.url();
            let init = { headers, redirect: "manual" as const, signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS), method: req.method(), body: req.postDataBuffer() ?? undefined };
            let res = await fetch(target, init);
            for (let hop = 0; res.status >= 300 && res.status < 400 && res.headers.get("location") && hop < MAX_REDIRECTS; hop++) {
              target = new URL(res.headers.get("location")!, target).href;
              init = { ...init, method: "GET", body: undefined };
              res = await fetch(target, init);
            }
            const body = Buffer.from(await res.arrayBuffer());
            bytes = body.length;
            seen.bytes += bytes;
            seen.largest = Math.max(seen.largest, bytes);
            if (res.status >= 400) {
              seen.badStatus++;
              logRequest(url, req.url(), req.resourceType(), `status ${res.status}`, Date.now() - asked, bytes);
            }
            await route.fulfill({
              status: res.status,
              headers: Object.fromEntries([...res.headers].filter(([name]) => !DROP_HEADERS.has(name))),
              body,
            });
          } catch (e) {
            seen.failed++;
            logRequest(url, req.url(), req.resourceType(), errorKind(e), Date.now() - asked, bytes);
            await route.abort().catch(() => undefined);
          }
        });
        const page = await context.newPage();
        try {
          await page.goto(url, { waitUntil: "networkidle", timeout: PAGE_TIMEOUT_MS });
          // Some pages fetch their content after the network first goes quiet: wait until the text has
          // stopped changing for a second and shows no unfilled "{{ … }}" template.
          await page
            .waitForFunction(
              () => {
                const text = document.body?.innerText ?? "";
                const w = ((window as any).__settle ??= { length: -1, since: Date.now() });
                if (text.length !== w.length) {
                  w.length = text.length;
                  w.since = Date.now();
                }
                return Date.now() - w.since >= 1000 && !/\{\{[^}]*\}\}/.test(text);
              },
              null,
              { timeout: SETTLE_TIMEOUT_MS, polling: 250 }
            )
            .catch(() => {
              seen.gotoError = "settle timeout";
            });
        } catch (e) {
          // A page that never goes quiet still has whatever it drew by now.
          seen.gotoError = errorKind(e);
        }
        const html = await page.content();
        console.info(JSON.stringify({ tag: "church.knowledge.render", event: "rendered", host: hostOf(url), ms: Date.now() - started, ...seen, htmlChars: html.length }));
        return { html, finalUrl: page.url() };
      } catch (e) {
        console.info(JSON.stringify({ tag: "church.knowledge.render", event: "render-failed", host: hostOf(url), ms: Date.now() - started, error: errorKind(e) }));
        return null;
      } finally {
        await context.close().catch(() => undefined);
      }
    },
    async close() {
      if (browser) await (await browser).close().catch(() => undefined);
      browser = null;
    },
  };
}

/** An error's name and code ("TimeoutError", "TypeError:ECONNRESET"), never its message, which can carry an address. */
function errorKind(e: unknown): string {
  if (!(e instanceof Error)) return "unknown";
  const code = (e as { code?: unknown }).code ?? (e.cause as { code?: unknown } | undefined)?.code;
  return typeof code === "string" ? `${e.name}:${code}` : e.name;
}

function logRequest(pageUrl: string, url: string, type: string, error: string, ms: number, bytes: number) {
  console.info(JSON.stringify({ tag: "church.knowledge.render", event: "request-failed", page: hostOf(pageUrl), host: hostOf(url), type, error, ms, bytes }));
}

/** On Vercel, the Chromium built for its functions; locally, the installed Chrome. */
async function launch(): Promise<Browser> {
  const { chromium } = await import("playwright-core");
  if (!process.env.VERCEL) return chromium.launch({ channel: "chrome", headless: true, proxy: NO_NETWORK });
  const lambda = (await import("@sparticuz/chromium")).default;
  return chromium.launch({ executablePath: await lambda.executablePath(), args: lambda.args, headless: true, proxy: NO_NETWORK });
}
