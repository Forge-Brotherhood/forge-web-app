import type { Knowledge, Page } from "./context";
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

const describe = (p: Page) => ({ file: p.file, counts: Object.fromEntries(Object.entries(p.counts).filter(([, n]) => Number(n) > 0)), entries: (p.markdown.match(/^###\s/gm) ?? []).length, kept: p.check.kept, sentences: p.check.sentences });

const directoriesOf = (k: Knowledge): Coverage["directories"] => k.directories.map((d) => ({ url: d.url, of: d.of, listingPages: d.listingPages, found: d.found, read: d.read, queued: d.queue.length }));

export function coverage(k: Knowledge, readAt: Date): Coverage {
  const files = [...k.pages.values()].sort((a, b) => (a.file < b.file ? -1 : 1));
  const sections: Coverage["sections"] = Object.fromEntries(STARTING.map((key) => [key, files.filter((p) => sectionOfFile(p.file) === key).map(describe)]));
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
    other: files.filter((p) => !sectionOfFile(p.file)).map(describe),
    directories: directoriesOf(k),
    feeds: k.feeds,
    unread,
    errors: k.errors.length,
  };
}

/**
 * A refresh's coverage note: the pages it rewrote and the directories as they stand now; everything
 * else as the last read left it. `files` are the church's pages now ("gathering.md").
 */
export function refreshedCoverage(prev: Partial<Coverage>, k: Knowledge, files: string[]): Partial<Coverage> {
  const keep = (list: Coverage["other"] = []) => list.filter((e) => files.includes(e.file) && !k.pages.has(e.file));
  const written = [...k.pages.values()];
  return {
    ...prev,
    sources: k.sources.length,
    sections: Object.fromEntries(STARTING.map((key) => [key, [...keep(prev.sections?.[key]), ...written.filter((p) => sectionOfFile(p.file) === key).map(describe)]])),
    other: [...keep(prev.other), ...written.filter((p) => !sectionOfFile(p.file)).map(describe)],
    directories: directoriesOf(k),
  };
}
