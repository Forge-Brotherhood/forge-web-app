import type { Knowledge } from "./context";
import { STARTING } from "./prompts";

/**
 * The coverage note as data (church-knowledge-phase1-plan.md §4, plan §2.4): what was found by section,
 * each directory's true count and how much of it has been read, the feeds, and what could not be read
 * and why. Lumen will say "the pages I have don't say" from it, never "the church doesn't have".
 */

export type Coverage = {
  readAt: string;
  website: string;
  sources: number;
  sections: Record<string, Array<{ file: string; counts: Record<string, number>; entries: number; kept: number; sentences: number }>>;
  other: Array<{ file: string; counts: Record<string, number>; entries: number; kept: number; sentences: number }>;
  directories: Array<{ url: string; of: string; listingPages: number; found: number; read: number; queued: number }>;
  feeds: Knowledge["feeds"];
  unread: Record<string, { count: number; examples: Array<{ url: string; note?: string }> }>;
  errors: number;
};

const sectionOfFile = (file: string) => STARTING.find((key) => file === `${key}.md` || (key === "ways-to-belong" && file.startsWith("ways-")) || (key === "whats-on" && file.startsWith("events-")));

export function coverage(k: Knowledge, readAt: Date): Coverage {
  const describe = (file: string) => {
    const p = k.pages.get(file)!;
    return { file, counts: Object.fromEntries(Object.entries(p.counts).filter(([, n]) => Number(n) > 0)), entries: (p.markdown.match(/^###\s/gm) ?? []).length, kept: p.check.kept, sentences: p.check.sentences };
  };
  const files = [...k.pages.keys()].sort();
  const sections: Coverage["sections"] = Object.fromEntries(STARTING.map((key) => [key, files.filter((f) => sectionOfFile(f) === key).map(describe)]));
  const unread: Coverage["unread"] = {};
  for (const u of k.unread) {
    const g = (unread[u.why] ??= { count: 0, examples: [] });
    g.count++;
    if (g.examples.length < 15) g.examples.push({ url: u.url, ...(u.note ? { note: u.note } : {}) });
  }
  return {
    readAt: readAt.toISOString(),
    website: k.church.website,
    sources: k.sources.length,
    sections,
    other: files.filter((f) => !sectionOfFile(f)).map(describe),
    directories: k.directories.map((d) => ({ url: d.url, of: d.of, listingPages: d.listingPages, found: d.found, read: d.read, queued: d.queue.length })),
    feeds: k.feeds,
    unread,
    errors: k.errors.length,
  };
}
