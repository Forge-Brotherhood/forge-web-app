// The one gate every request of a church read passes through. For each host it:
//   1. reads robots.txt (once per read),
//   2. refuses the host entirely when robots.txt shuts out OpenAI's crawlers (GPTBot, ChatGPT-User),
//   3. refuses paths robots.txt disallows for us,
// and it follows redirects by hand, sending each hop back through the gate. One user agent, a time
// limit and a size cap per response, a cap on requests per read, a gap between requests to one host.
// No cookies. A page that answers with a bot challenge is recorded as refused and left alone.

import { htmlToText } from "./html";

export type FetchLike = (url: string, init: { headers: Record<string, string>; redirect: "manual"; signal: AbortSignal }) => Promise<Response>;

export const USER_AGENT = "forge-church-reader/1.0";
export const OPENAI_AGENTS = ["GPTBot", "ChatGPT-User"];
const AI_AGENTS = ["GPTBot", "ChatGPT-User", "OAI-SearchBot", "ClaudeBot", "anthropic-ai", "CCBot", "Google-Extended", "PerplexityBot"];
const MAX_BYTES = 2 * 1024 * 1024;
const MAX_REDIRECTS = 5;
const MAX_CRAWL_DELAY_S = 30; // a longer Crawl-delay is treated as "do not read"
const ACCEPT = "text/html,application/xhtml+xml,application/rss+xml,application/xml,text/calendar,application/json,*/*;q=0.5";

// Markers of bot-challenge pages (Cloudflare, Sucuri, Imperva, DDoS-Guard, SiteGround and similar).
const CHALLENGE = /cf-chl|challenge-platform|<title>\s*Just a moment|Attention Required! \| Cloudflare|Checking your browser|sgcaptcha|_Incapsula_|ddos-guard|sucuri_cloudproxy|class=['"]js_notice|g-recaptcha|hcaptcha\.com\/1\/api/i;

export type Refusal = "robots" | "ai-optout" | "crawl-delay" | "robots-5xx" | "bot-challenge" | "cap" | "error" | "redirects";

export type GetResult =
  | { ok: true; status: number; url: string; finalUrl: string; contentType: string; body: string; truncated: boolean }
  | { ok: false; refused: Refusal; url: string };

type RobotsRule = { allow: boolean; path: string };

export type HostRecord = {
  host: string;
  robotsStatus: number | null;
  aiOptOut: string[];
  crawlDelay: number;
  blockAll: Refusal | null;
  unreachable: boolean;
  requests: number;
  refused: number;
  challenged: boolean;
};

export type FetcherState = { requests: number; hosts: HostRecord[]; rules: Array<[string, RobotsRule[]]> };

export type FetcherOptions = {
  fetch: FetchLike;
  maxRequests: number;
  /** Gap between two requests to one host (robots.txt Crawl-delay wins when longer). */
  hostGapMs?: number;
  timeoutMs?: number;
};

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

export class Fetcher {
  requests = 0;
  bytes = 0;
  readonly hosts = new Map<string, HostRecord>();
  private readonly rules = new Map<string, RobotsRule[]>();
  private readonly lastHit = new Map<string, number>();

  constructor(private readonly opts: FetcherOptions) {}

  /** What the fetcher has learnt (requests made, robots.txt per host), to carry a read across steps. */
  state(): FetcherState {
    return { requests: this.requests, hosts: [...this.hosts.values()], rules: [...this.rules] };
  }

  restore(s: FetcherState) {
    this.requests = s.requests;
    for (const h of s.hosts) this.hosts.set(h.host, h);
    for (const [host, rules] of s.rules) this.rules.set(host, rules);
  }

  /** True only for a host whose robots.txt was read and does not shut out OpenAI's crawlers. */
  cleared(url: string): boolean {
    let host: string;
    try {
      host = new URL(url).host;
    } catch {
      return false;
    }
    const rec = this.hosts.get(host);
    return Boolean(rec && !rec.unreachable && rec.robotsStatus !== null && !rec.aiOptOut.some((a) => OPENAI_AGENTS.includes(a)));
  }

  /** The only way to fetch. Extra headers (an API key) are sent as given and never recorded. */
  async get(url: string, headers: Record<string, string> = {}): Promise<GetResult> {
    let current = url;
    for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
      let u: URL;
      try {
        u = new URL(current);
      } catch {
        return { ok: false, refused: "error", url: current };
      }
      if (!/^https?:$/.test(u.protocol)) return { ok: false, refused: "error", url: current };
      const host = await this.host(u);
      if (host.unreachable) return { ok: false, refused: "error", url: current };
      if (host.aiOptOut.some((a) => OPENAI_AGENTS.includes(a))) {
        host.refused++;
        return { ok: false, refused: "ai-optout", url: current };
      }
      if (host.blockAll) {
        host.refused++;
        return { ok: false, refused: host.blockAll, url: current };
      }
      if (!robotsAllows(this.rules.get(u.host) ?? [], u.pathname + u.search)) {
        host.refused++;
        return { ok: false, refused: "robots", url: current };
      }
      if (this.requests >= this.opts.maxRequests) return { ok: false, refused: "cap", url: current };
      let r: Awaited<ReturnType<Fetcher["request"]>>;
      try {
        r = await this.request(current, host, headers);
      } catch {
        return { ok: false, refused: "error", url: current };
      }
      host.requests++;
      if (r.status >= 300 && r.status < 400 && r.location) {
        try {
          current = new URL(r.location, current).href;
        } catch {
          return { ok: false, refused: "error", url: current };
        }
        continue;
      }
      // Protection scripts are injected into ordinary pages too, so a marker counts only on an error
      // status or a page with almost no readable text.
      if (CHALLENGE.test(r.body.slice(0, 200_000)) && (r.status >= 400 || htmlToText(r.body).length < 1000)) {
        host.refused++;
        host.challenged = true;
        return { ok: false, refused: "bot-challenge", url: current };
      }
      return { ok: true, status: r.status, url, finalUrl: current, contentType: r.contentType, body: r.body, truncated: r.truncated };
    }
    return { ok: false, refused: "redirects", url };
  }

  /** robots.txt per RFC 9309: 4xx means no rules; 5xx means do not crawl; unreachable means the host is down. */
  private async host(u: URL): Promise<HostRecord> {
    const known = this.hosts.get(u.host);
    if (known) return known;
    const rec: HostRecord = { host: u.host, robotsStatus: null, aiOptOut: [], crawlDelay: 0, blockAll: null, unreachable: false, requests: 0, refused: 0, challenged: false };
    if (this.requests >= this.opts.maxRequests) return { ...rec, unreachable: true }; // not remembered: no robots.txt was read
    this.hosts.set(u.host, rec);
    let r: Awaited<ReturnType<Fetcher["request"]>>;
    try {
      let robotsUrl = `${u.origin}/robots.txt`;
      for (let hop = 0; ; hop++) {
        r = await this.request(robotsUrl, rec, {});
        rec.requests++;
        // robots.txt may redirect (often http to https); those hops are followed for robots.txt only.
        if (r.status >= 300 && r.status < 400 && r.location && hop < MAX_REDIRECTS && this.requests < this.opts.maxRequests) {
          robotsUrl = new URL(r.location, robotsUrl).href;
          continue;
        }
        break;
      }
    } catch {
      rec.unreachable = true;
      return rec;
    }
    rec.robotsStatus = r.status;
    if (r.status >= 500) {
      rec.blockAll = "robots-5xx";
      return rec;
    }
    if (r.status >= 300) return rec; // no rules
    const parsed = parseRobots(r.body);
    this.rules.set(u.host, parsed.rules);
    rec.aiOptOut = parsed.aiAgents;
    rec.crawlDelay = parsed.crawlDelay;
    if (parsed.crawlDelay > MAX_CRAWL_DELAY_S) rec.blockAll = "crawl-delay";
    return rec;
  }

  private async request(url: string, rec: HostRecord, headers: Record<string, string>) {
    const host = new URL(url).host;
    const gap = Math.max(this.opts.hostGapMs ?? 1000, rec.crawlDelay * 1000);
    const wait = (this.lastHit.get(host) ?? 0) + gap - Date.now();
    if (wait > 0) await sleep(wait);
    this.requests++;
    this.lastHit.set(host, Date.now());
    const res = await this.opts.fetch(url, {
      headers: { "User-Agent": USER_AGENT, Accept: ACCEPT, ...headers },
      redirect: "manual",
      signal: AbortSignal.timeout(this.opts.timeoutMs ?? 15_000),
    });
    const { bytes, truncated } = await readCapped(res);
    this.bytes += bytes.length;
    const contentType = res.headers.get("content-type") ?? "";
    const charset = contentType.match(/charset=([\w-]+)/i)?.[1] ?? "utf-8";
    let body: string;
    try {
      body = new TextDecoder(charset).decode(bytes);
    } catch {
      body = new TextDecoder("utf-8").decode(bytes);
    }
    return { status: res.status, location: res.headers.get("location") ?? "", contentType, body, truncated };
  }
}

async function readCapped(res: Response): Promise<{ bytes: Uint8Array; truncated: boolean }> {
  if (!res.body) return { bytes: new Uint8Array(), truncated: false };
  const reader = res.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  let truncated = false;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    chunks.push(value);
    size += value.length;
    if (size >= MAX_BYTES) {
      truncated = true;
      await reader.cancel().catch(() => undefined);
      break;
    }
  }
  const bytes = new Uint8Array(Math.min(size, MAX_BYTES));
  let offset = 0;
  for (const c of chunks) {
    const part = c.subarray(0, bytes.length - offset);
    bytes.set(part, offset);
    offset += part.length;
    if (offset >= bytes.length) break;
  }
  return { bytes, truncated };
}

export function parseRobots(text: string): { aiAgents: string[]; rules: RobotsRule[]; crawlDelay: number } {
  const groups: Array<{ agents: string[]; rules: RobotsRule[]; crawlDelay: number }> = [];
  let current: (typeof groups)[number] | null = null;
  let lastWasAgent = false;
  for (const raw of text.split(/\r?\n/)) {
    const m = raw.replace(/#.*/, "").trim().match(/^([a-z-]+)\s*:\s*(.*)$/i);
    if (!m) continue;
    const key = m[1].toLowerCase();
    const val = m[2].trim();
    if (key === "user-agent") {
      if (!lastWasAgent || !current) {
        current = { agents: [], rules: [], crawlDelay: 0 };
        groups.push(current);
      }
      current.agents.push(val.toLowerCase());
      lastWasAgent = true;
    } else {
      lastWasAgent = false;
      if (current && (key === "allow" || key === "disallow")) current.rules.push({ allow: key === "allow", path: val });
      if (current && key === "crawl-delay" && Number(val) > 0) current.crawlDelay = Number(val);
    }
  }
  const product = USER_AGENT.split("/")[0];
  const mine = groups.filter((g) => g.agents.some((a) => a !== "*" && product.includes(a)));
  const chosen = mine.length ? mine : groups.filter((g) => g.agents.includes("*"));
  // AI crawlers shut out of the whole site ("Disallow: /").
  const aiAgents = new Set<string>();
  for (const g of groups) {
    if (!g.rules.some((r) => !r.allow && /^\/\*?$/.test(r.path))) continue;
    for (const a of g.agents) {
      const hit = AI_AGENTS.find((x) => x.toLowerCase() === a);
      if (hit) aiAgents.add(hit);
    }
  }
  return { aiAgents: [...aiAgents], rules: chosen.flatMap((g) => g.rules), crawlDelay: Math.max(0, ...chosen.map((g) => g.crawlDelay)) };
}

export function robotsAllows(rules: RobotsRule[], path: string): boolean {
  let best: RobotsRule | null = null;
  for (const r of rules) {
    if (r.path === "") continue; // "Disallow:" with no path allows everything
    const re = new RegExp("^" + r.path.replace(/[.+?^${}()|[\]\\]/g, "\\$&").replace(/\*/g, ".*").replace(/\\\$$/, "$"));
    if (re.test(path) && (!best || r.path.length > best.path.length || (r.path.length === best.path.length && r.allow))) best = r;
  }
  return !best || best.allow;
}
