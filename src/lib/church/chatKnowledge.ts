import { Prisma } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { embedTexts } from "@/lib/church/knowledge/model";
import type { ChurchEntry, HandedOut } from "@/lib/church/chatChurch";

/**
 * The person's church in a chat, from its knowledge base (church-knowledge-phase2-plan.md §2, §3): the
 * who-they-are and coverage lines for the prompt, and the search_church and open_church_page tools.
 * Everything here is the church's public pages. The search text Lumen writes is used for this request
 * only: it is embedded, never logged or stored.
 */

export const SEARCH_CHURCH = "search_church";
export const OPEN_CHURCH_PAGE = "open_church_page";

const MAX_SECTIONS = 8;
const NEAREST = 20; // chunks fetched before ended entries and repeats are dropped
const MAX_OPEN = 20_000; // characters of one page
const MAX_WHO = 4_000;

/** What the chat knows of a church's knowledge base, loaded with the church. */
export type ChurchKnowledge = { readAt: Date; whoTheyAre: string | null; coverage: unknown };

/** Where the tools read the knowledge base; tests and evals pass their own. */
export type ChurchKnowledgeStore = {
  /** The chunks nearest the query, nearest first, with their page's file and cosine similarity (1 is the same). */
  nearest: (churchId: string, query: string, take: number) => Promise<Array<{ file: string; text: string; similarity?: number }>>;
  /** The church's pages; with `files`, only those. */
  pages: (churchId: string, files?: string[]) => Promise<Array<{ file: string; markdown: string }>>;
  /** The source pages cited, by ref. */
  sourceUrls: (churchId: string, refs: string[]) => Promise<Array<{ ref: string; url: string }>>;
};

const ENTRY = /^### (.+)$/;
const ENDS = /<!--\s*ends:\s*(\d{4}-\d{2}-\d{2})\s*-->/;

/** The `### ` entries of a page (each up to the next heading) and their end dates. */
function entries(markdown: string): Array<{ heading: string; ends: string | null; start: number; end: number }> {
  const lines = markdown.split("\n");
  const found: Array<{ heading: string; start: number; end: number }> = [];
  lines.forEach((line, i) => {
    if (!/^#{1,3}\s/.test(line)) return;
    if (found.length && found.at(-1)!.end === lines.length) found.at(-1)!.end = i;
    const m = line.match(ENTRY);
    if (m) found.push({ heading: m[1].trim(), start: i, end: lines.length });
  });
  return found.map((e) => ({ ...e, ends: lines.slice(e.start, e.end).join("\n").match(ENDS)?.[1] ?? null }));
}

/** A page without the entries that ended before today, and without its end-date comments. */
export function currentPage(markdown: string, today: string): string {
  const lines = markdown.split("\n");
  const ended = entries(markdown).filter((e) => e.ends && e.ends < today);
  const drop = new Set(ended.flatMap((e) => Array.from({ length: e.end - e.start }, (_, j) => e.start + j)));
  return lines
    .filter((_, i) => !drop.has(i))
    .join("\n")
    .replace(/<!--[\s\S]*?-->/g, "")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

/** The entry a search chunk is, when its heading path ends at one, with its place among the page's entries. */
const entryOf = (chunk: string, markdown: string) => {
  const last = chunk.split("\n", 1)[0].split(" > ").at(-1)?.trim();
  const all = entries(markdown);
  const i = all.findIndex((e) => e.heading === last);
  return i < 0 ? null : { ...all[i], n: i + 1 };
};

/** Whether a search chunk is an entry that ended before today. */
const chunkEnded = (chunk: string, markdown: string, today: string) => {
  const entry = entryOf(chunk, markdown);
  return Boolean(entry?.ends && entry.ends < today);
};

const LINKED = /^\[(.+?)\]\((https?:\/\/[^)\s]+)\)$/;
const MAX_LINES = 4;

/**
 * What a church_entry card shows, all from the saved page (church-knowledge-phase2-plan.md §3): the
 * heading, the entry's cited sentences without their citations (never an [inferred] line), and its link:
 * the heading's own link, or else the first source it cites.
 */
export function entryFacts(id: string, markdown: string, entry: { heading: string; start: number; end: number }, sources: Record<string, string>): ChurchEntry {
  const linked = entry.heading.match(LINKED);
  const body = markdown
    .split("\n")
    .slice(entry.start + 1, entry.end)
    .join("\n")
    .replace(/<!--[\s\S]*?-->/g, "")
    .replace(/[^\]\n]*\[inferred\]/gi, "")
    .replace(/\[([^\]]+)\]\((https?:[^)\s]+)\)/g, "$1");
  const parts = body.split(/((?:\s*\[s\d+\])+)/i);
  const lines = parts
    .flatMap((text, i) => (i % 2 === 0 && parts[i + 1] ? [text.trim()] : []))
    .filter(Boolean)
    .slice(0, MAX_LINES);
  const firstRef = citedRefs(body)[0];
  return { id, title: linked ? linked[1] : entry.heading, lines, url: linked ? linked[2] : (firstRef && sources[firstRef]) || null };
}

const citedRefs = (text: string) => [...new Set([...text.matchAll(/\[(s\d+)\]/gi)].map((m) => m[1].toLowerCase()))];

async function sourcesOf(store: ChurchKnowledgeStore, churchId: string, texts: string[]) {
  const refs = [...new Set(texts.flatMap(citedRefs))];
  if (!refs.length) return {};
  return Object.fromEntries((await store.sourceUrls(churchId, refs)).map((s) => [s.ref, s.url]));
}

const parse = (json: string): Record<string, unknown> => {
  try {
    return JSON.parse(json) ?? {};
  } catch {
    return {};
  }
};

/**
 * Answers search_church: the sections of the church's pages nearest the query, at most 8, without
 * entries that have ended, with the page each is from and the source page each citation is.
 */
// Sent with every result, so the rules sit beside the text Lumen is about to pass on.
const USE = "Pass on only what these say, in the church's words: no summing up of your own and nothing set against a view the church does not name. Lines marked [inferred] are for choosing what to mention, never for saying. Suggest at most two things, each with a reason from what the person said and none of your own, and list nothing beside them (not even service times). Right after each sentence or list item that passes on something from these, keep its citations as written here ([s4]): the app lists those pages under your answer and never shows the citations.";

export async function searchChurch(argumentsJson: string, churchId: string, churchName: string, store: ChurchKnowledgeStore, today: string, handedOut?: HandedOut): Promise<string> {
  const query = String(parse(argumentsJson).query ?? "").trim().slice(0, 300);
  if (!query) return JSON.stringify({ ok: false, reason: "empty_query" });
  const near = await store.nearest(churchId, query, NEAREST);
  const pages = new Map((await store.pages(churchId, [...new Set(near.map((c) => c.file))])).map((p) => [p.file, p.markdown]));
  const seen = new Set<string>();
  const chunks = near
    .filter((c) => !chunkEnded(c.text, pages.get(c.file) ?? "", today) && !seen.has(c.text) && seen.add(c.text))
    .slice(0, MAX_SECTIONS);
  const sources = await sourcesOf(store, churchId, chunks.map((c) => c.text));
  // An entry is handed out by its id, so a church_entry card can name it in this reply.
  const sections = chunks.map((c) => {
    const markdown = pages.get(c.file) ?? "";
    const entry = entryOf(c.text, markdown);
    if (!entry || !handedOut) return { page: c.file, text: c.text };
    const entryId = `${c.file}#${entry.n}`;
    (handedOut.entries ??= new Map()).set(entryId, entryFacts(entryId, markdown, entry, sources));
    return { page: c.file, entryId, text: c.text };
  });
  return JSON.stringify({ ok: true, church: churchName, use: USE, sections, sources });
}

/** Answers open_church_page: one whole page as it stands today (cut at 20,000 characters), and the names of the others. */
export async function openChurchPage(argumentsJson: string, churchId: string, churchName: string, store: ChurchKnowledgeStore, today: string): Promise<string> {
  const file = String(parse(argumentsJson).file ?? "").trim().replace(/\.md$/, "");
  const all = await store.pages(churchId);
  const page = all.find((p) => p.file === file);
  const files = all.map((p) => p.file).sort();
  if (!page) return JSON.stringify({ ok: false, reason: "no_such_page", pages: files });
  const markdown = currentPage(page.markdown, today);
  const cut = markdown.length > MAX_OPEN;
  const text = cut ? `${markdown.slice(0, markdown.lastIndexOf("\n", MAX_OPEN))}\n\n[The page goes on; search_church finds the rest.]` : markdown;
  return JSON.stringify({ ok: true, church: churchName, use: USE, page: file, markdown: text, sources: await sourcesOf(store, churchId, [text]), pages: files });
}

/** The who-they-are page for the prompt: its words without citations or comments, at most 4,000 characters. */
export function whoTheyAreText(markdown: string): string {
  const text = markdown
    .replace(/<!--[\s\S]*?-->/g, "")
    .replace(/\s*\[s\d+\](?:\s*\[s\d+\])*/gi, "")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
  return text.length > MAX_WHO ? text.slice(0, text.lastIndexOf("\n", MAX_WHO)).trim() : text;
}

/**
 * What Lumen has not read yet, from the coverage note: directories only partly read. The only place
 * Lumen learns of silence (church-knowledge-plan.md §0.6); empty when everything found was read.
 */
export function coverageText(coverage: unknown): string {
  const dirs = ((coverage ?? {}) as { directories?: Array<{ url?: string; of?: string; found?: number; read?: number }> }).directories ?? [];
  const partial = dirs.filter((d) => typeof d.found === "number" && typeof d.read === "number" && d.read < d.found);
  return partial
    .map((d) => {
      const what = d.of === "events" ? "events" : "groups and ways to get involved";
      let path = d.url ?? "";
      try {
        path = new URL(path).pathname;
      } catch {
        // Kept as given.
      }
      return `Of the ${d.found} ${what} listed at ${path}, ${d.read} have been read so far; the rest are read over the coming weeks.`;
    })
    .join(" ");
}

/** The knowledge base in Postgres: search by embedding (pgvector, cosine), pages and sources by church. */
export const prismaChurchKnowledgeStore: ChurchKnowledgeStore = {
  nearest: async (churchId, query, take) => {
    const { vectors } = await embedTexts([query]);
    const vector = `[${vectors[0].join(",")}]`;
    return prisma.$queryRaw<Array<{ file: string; text: string; similarity: number }>>(Prisma.sql`
      SELECT p."file", c."text", 1 - (c."embedding" <=> ${vector}::vector) AS "similarity"
      FROM "ChurchPageChunk" c JOIN "ChurchPage" p ON p."id" = c."pageId"
      WHERE p."churchId" = ${churchId}
      ORDER BY c."embedding" <=> ${vector}::vector
      LIMIT ${take}`);
  },
  pages: (churchId, files) => prisma.churchPage.findMany({ where: { churchId, ...(files ? { file: { in: files } } : {}) }, select: { file: true, markdown: true } }),
  sourceUrls: (churchId, refs) => prisma.churchSource.findMany({ where: { churchId, ref: { in: refs } }, select: { ref: true, url: true } }),
};
