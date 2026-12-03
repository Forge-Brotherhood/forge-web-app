import { createHash } from "node:crypto";
import type { Fetcher, GetResult } from "@/lib/church/reader/fetcher";
import { emptyRefs, type PlatformRefs } from "@/lib/church/reader/platforms";
import type { CheckReport, KnowledgeChurch, SourceIndex } from "./check";
import { indexSource } from "./check";
import { costCents, ModelError, type KnowledgeModel, type ModelCall, type ModelResult } from "./model";
import type { RenderPage } from "./render";
import { hostOf } from "./site";

/**
 * One church's read, in memory: what the steps share (church-knowledge-phase1-plan.md §3). Page text
 * lives only in `sources`; the run's errors and unread list carry addresses, steps and codes.
 */

export type Role = "home" | "about" | "beliefs" | "gathering" | "ways" | "events" | "teaching" | "next-steps" | "campus" | "directory" | "other-useful" | "outside";

export type Source = {
  ref: string;
  url: string;
  part: number;
  kind: "church" | "outside";
  role: Role;
  of?: "ways" | "events";
  /** The ref of the directory listing this page is an entry of. */
  entryOf?: string;
  fetchedAt: string;
  textHash: string;
  text: string;
  notes: string | null;
};

export type Directory = { ref: string; url: string; of: "ways" | "events"; listingPages: number; found: number; read: number; queue: string[] };
export type Unread = { url: string; why: string; note?: string };
export type Feed = { type: string; url?: string; id?: string; read: boolean; entries?: number; note?: string };
export type Chosen = { url: string; role: Exclude<Role, "home" | "outside">; of?: "ways" | "events" };
/** A written knowledge page: its checked Markdown, the draft it was checked from, and the check's report. */
export type Page = { file: string; section: string; markdown: string; draft: string; counts: Record<string, number>; check: CheckReport };

export type StepCost = { requests: number; calls: number; inputTokens: number; outputTokens: number; cents: number };
export type Cost = { requests: number; renders: number; modelCalls: number; inputTokens: number; outputTokens: number; cents: number; byStep: Record<string, StepCost> };

/** Plan §0.2: a first read stops at 250 page reads or $1.50 (raised from $1 on 2026-12-01: the completeness pass roughly doubles the write cost), and leaves the rest for the next refresh. */
export const FIRST_READ_BUDGET = { reads: 250, cents: 150 };
/** A refresh re-reads one layer: the same page budget, so a directory carries on, and less to spend on writing. */
export const REFRESH_BUDGET = { reads: 250, cents: 50 };

export type Deps = {
  fetcher: Fetcher;
  model: KnowledgeModel;
  /** Draws a page in a browser; absent, a JavaScript-drawn page stays unread. */
  render?: RenderPage;
  budget: { reads: number; cents: number };
  sleep?: (ms: number) => Promise<void>;
};

export type Knowledge = {
  church: KnowledgeChurch;
  /** "YYYY-MM-DD" */
  today: string;
  deps: Deps;
  sources: Source[];
  index: Map<string, SourceIndex>;
  directories: Directory[];
  unread: Unread[];
  feeds: Feed[];
  errors: string[];
  cost: Cost;
  /** Written pages by file name ("gathering.md"). */
  pages: Map<string, Page>;
  /** Set when the model budget stopped the run, with the step it stopped in. */
  stopped: string | null;
  /** The highest source ref number ever given, so a removed source's ref is never given again. */
  lastRef: number;
  // The site, as the map and read steps learn it.
  homeUrl: string | null;
  inSite: (url: string) => boolean;
  /** Lines every page shares with the home page (menus, footer): not a page's own text. */
  chrome: Set<string>;
  /** Rendering drew real text on one page, so every later page of the site is rendered. */
  renderAll: boolean;
  renderedHome: boolean;
  lastRender: number;
  busyHosts: Map<string, number>;
  refs: PlatformRefs;
  candidates: Map<string, { url: string; text: string }>;
  pageLinks: Map<string, Array<{ url: string; text: string }>>;
};

export function newKnowledge(church: KnowledgeChurch, today: string, deps: Deps, sources: Source[] = []): Knowledge {
  return {
    church,
    today,
    deps,
    sources,
    index: new Map(sources.map((s) => [s.ref, indexSource(s.text)])),
    directories: [],
    unread: [],
    feeds: [],
    errors: [],
    cost: { requests: 0, renders: 0, modelCalls: 0, inputTokens: 0, outputTokens: 0, cents: 0, byStep: {} },
    pages: new Map(),
    stopped: null,
    lastRef: Math.max(0, ...sources.map((s) => Number(s.ref.slice(1)) || 0)),
    homeUrl: null,
    inSite: () => false,
    chrome: new Set(),
    renderAll: false,
    renderedHome: false,
    lastRender: 0,
    busyHosts: new Map(),
    refs: emptyRefs(),
    candidates: new Map(),
    pageLinks: new Map(),
  };
}

export const sleep = (k: Knowledge, ms: number) => (k.deps.sleep ?? ((t: number) => new Promise<void>((r) => setTimeout(r, t))))(ms);

export class BudgetStop extends Error {}

const stepCost = (k: Knowledge, step: string) => (k.cost.byStep[step] ??= { requests: 0, calls: 0, inputTokens: 0, outputTokens: 0, cents: 0 });

/** Every model call goes through here: counted, priced and stopped at the budget. */
export async function callModel(k: Knowledge, step: string, call: ModelCall): Promise<ModelResult> {
  if (k.stopped) throw new BudgetStop(k.stopped);
  if (k.cost.cents >= k.deps.budget.cents) {
    k.stopped = step;
    throw new BudgetStop(step);
  }
  const s = stepCost(k, step);
  const add = (usage: { input_tokens?: number; output_tokens?: number } = {}) => {
    const cents = costCents(call.model ?? "gpt-6.2-sol", usage);
    k.cost.modelCalls++;
    s.calls++;
    k.cost.inputTokens += usage.input_tokens ?? 0;
    s.inputTokens += usage.input_tokens ?? 0;
    k.cost.outputTokens += usage.output_tokens ?? 0;
    s.outputTokens += usage.output_tokens ?? 0;
    k.cost.cents += cents;
    s.cents += cents;
  };
  try {
    const res = await k.deps.model(call);
    add(res.usage);
    return res;
  } catch (e) {
    add(e instanceof ModelError ? e.usage : {});
    throw e;
  }
}

/** A short error for the run: the step and the error's message, which never carries page text. */
export const errorNote = (step: string, e: unknown) => `${step}: ${e instanceof Error ? e.message : "error"}`.slice(0, 200);

// A host that answers 429 or 503 is busy: wait and try once more; after BUSY_LIMIT busy answers it is
// left alone for the rest of the run (no more fetches or renders).
const BUSY = new Set([429, 503]);
const BUSY_WAIT_MS = 30_000;
export const BUSY_LIMIT = 3;

/** Every page fetch goes through here: the read budget, the busy back-off, and the unread list. */
export async function get(k: Knowledge, url: string, step: string): Promise<Extract<GetResult, { ok: true }> | null> {
  const host = hostOf(url);
  if ((k.busyHosts.get(host) ?? 0) >= BUSY_LIMIT) {
    k.unread.push({ url, why: "busy", note: `${host} was busy; left alone` });
    return null;
  }
  if (k.deps.fetcher.requests >= k.deps.budget.reads) {
    k.unread.push({ url, why: "cap", note: "read budget" });
    return null;
  }
  const before = k.deps.fetcher.requests;
  let r = await k.deps.fetcher.get(url);
  if (r.ok && BUSY.has(r.status)) {
    k.busyHosts.set(host, (k.busyHosts.get(host) ?? 0) + 1);
    await sleep(k, BUSY_WAIT_MS);
    r = await k.deps.fetcher.get(url);
    if (r.ok && BUSY.has(r.status)) k.busyHosts.set(host, (k.busyHosts.get(host) ?? 0) + 1);
  }
  const used = k.deps.fetcher.requests - before;
  k.cost.requests += used;
  stepCost(k, step).requests += used;
  if (r.ok && r.status < 400) return r;
  const why = r.ok ? "error" : ({ "crawl-delay": "robots", "robots-5xx": "robots", redirects: "error" } as Record<string, string>)[r.refused] ?? r.refused;
  k.unread.push({ url, why, note: r.ok ? `HTTP ${r.status}` : undefined });
  return null;
}

const PART = 30_000; // characters per part of a long page
const MAX_PARTS = 8;

/** A page's text as parts split at line ends (plan §3: long pages are split, not cut); past MAX_PARTS the rest is recorded as unread. */
function splitParts(k: Knowledge, url: string, text: string): string[] {
  const parts: string[] = [];
  let rest = text;
  while (rest.length > PART && parts.length < MAX_PARTS - 1) {
    const cut = rest.lastIndexOf("\n", PART) > PART / 2 ? rest.lastIndexOf("\n", PART) : PART;
    parts.push(rest.slice(0, cut));
    rest = rest.slice(cut).replace(/^\n+/, "");
  }
  if (rest.length > PART) k.unread.push({ url, why: "cap", note: `page longer than ${MAX_PARTS} parts` });
  parts.push(rest.slice(0, PART));
  return parts;
}

const hashText = (text: string) => createHash("sha256").update(text).digest("hex").slice(0, 16);

/** Adds a page read as one source, or a long page as several parts. */
export function addSource(k: Knowledge, s: { url: string; kind: "church" | "outside"; role: Role; text: string; of?: "ways" | "events"; entryOf?: string }): Source {
  const added = splitParts(k, s.url, s.text).map((text, i) => {
    const src: Source = {
      ref: nextRef(k),
      url: s.url,
      part: i + 1,
      kind: s.kind,
      role: s.role,
      ...(s.of ? { of: s.of } : {}),
      ...(s.entryOf ? { entryOf: s.entryOf } : {}),
      fetchedAt: new Date().toISOString(),
      textHash: hashText(text),
      text,
      notes: null,
    };
    k.sources.push(src);
    k.index.set(src.ref, indexSource(text));
    return src;
  });
  return added[0];
}

/**
 * A page read again (a refresh): each part whose text changed keeps its ref and loses its notes, a new
 * part is added, a part the page no longer has is removed. Every part is marked as read now, changed or
 * not, so entries are read again oldest first. Returns whether anything changed.
 */
export function replaceSource(k: Knowledge, url: string, text: string): boolean {
  const old = k.sources.filter((s) => s.url === url).sort((a, b) => a.part - b.part);
  if (!old.length) return false;
  const parts = splitParts(k, url, text);
  const now = new Date().toISOString();
  let changed = false;
  parts.forEach((part, i) => {
    const s = old[i];
    if (!s) {
      const { ref: _ref, part: _part, ...rest } = old[0];
      const src: Source = { ...rest, ref: nextRef(k), part: i + 1, fetchedAt: now, textHash: hashText(part), text: part, notes: null };
      k.sources.push(src);
      k.index.set(src.ref, indexSource(part));
      changed = true;
    } else if (s.textHash !== hashText(part)) {
      Object.assign(s, { text: part, textHash: hashText(part), fetchedAt: now, notes: null });
      k.index.set(s.ref, indexSource(part));
      changed = true;
    } else s.fetchedAt = now;
  });
  if (old.length > parts.length) {
    removeSources(k, (s) => s.url === url && s.part > parts.length);
    changed = true;
  }
  return changed;
}

/** Removes the sources that match (a page that is gone). Returns them. */
export function removeSources(k: Knowledge, match: (s: Source) => boolean): Source[] {
  const removed = k.sources.filter(match);
  k.sources = k.sources.filter((s) => !match(s));
  for (const s of removed) k.index.delete(s.ref);
  return removed;
}

const nextRef = (k: Knowledge) => `s${++k.lastRef}`;

export const textLines = (text: string) => text.split("\n").map((l) => l.trim()).filter(Boolean);
/** Readable characters beyond the lines every page shares with the home page (menus, footer). */
export const ownLength = (k: Knowledge, text: string) => textLines(text).filter((l) => !k.chrome.has(l)).join("\n").length;
