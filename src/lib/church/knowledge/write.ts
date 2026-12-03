import { checkPage, extractNames, normWords, townOf, type CheckReport } from "./check";
import { BudgetStop, callModel, errorNote, type Directory, type Knowledge, type Source } from "./context";
import { pool } from "./notes";
import { completenessBrief, SECTIONS, STARTING, SUITS, UNCITED_RETRY, WHO_BRIEF, writeSystem } from "./prompts";

/**
 * The write step (church-knowledge-phase1-plan.md §2): one call per section on the stronger model (one
 * per directory, split by campus when large), each page checked before it is kept; then a completeness
 * pass per section and who-they-are last, from the other pages.
 */

const PARALLEL = 4;
const DIR_CALL_CHARS = 60_000; // a directory's notes above this are written per campus
const DIR_CALL_ENTRIES = 60; // entries one write call can return in full; a campus with more is written in parts
const MAX_MISSING = 60;
const HARD = /lawsuit|scandal|sexual abuse|misconduct|allegation|indict|arrest|removed from|resign/i;

export type Job = { key: string; srcs: Source[]; brief: string; file: string | null };

export const sectionOf = (s: Source) => (s.role === "directory" ? s.of : s.role);
const notesBlock = (srcs: Source[]) => srcs.map((s) => `[${s.ref}] ${s.kind === "outside" ? "outside page" : s.role}: ${s.url}\n${s.notes}`).join("\n\n");

/** Every section, then who-they-are. */
export async function writePages(k: Knowledge) {
  await pool(sectionJobs(k), PARALLEL, (job) => writeSection(k, job));
  await writeWho(k);
}

/**
 * Ways and events: one job per directory (split by campus only when its notes are too large), one
 * more for the sources outside any directory. Other sections: one job each.
 */
export function sectionJobs(k: Knowledge): Job[] {
  const jobs: Job[] = [];
  const dirs = k.directories.filter((d) => d.read > 0);
  const dirOf = (s: Source) => dirs.find((d) => s.ref === d.ref || s.entryOf === d.ref);
  for (const sec of SECTIONS) {
    let srcs = k.sources.filter((s) => s.notes && sec.roles.includes(sectionOf(s) ?? ""));
    const kind = ({ "ways-to-belong": "ways", "whats-on": "events" } as Record<string, string>)[sec.key];
    if (kind) {
      for (const d of dirs.filter((x) => x.of === kind)) jobs.push(...directoryJobs(k, d, srcs.filter((s) => dirOf(s) === d)));
      srcs = srcs.filter((s) => !dirOf(s));
    }
    if (srcs.length) jobs.push({ key: sec.key, srcs, brief: sec.brief, file: kind ? `${sec.key}.md` : null });
  }
  return jobs;
}

const listingName = (url: string) => {
  try {
    return (
      new URL(url).pathname
        .split("/")
        .filter(Boolean)
        .pop()
        ?.toLowerCase()
        .replace(/[^a-z0-9-]+/g, "-") || "directory"
    );
  } catch {
    return "directory";
  }
};

function directoryJobs(k: Knowledge, d: Directory, srcs: Source[]): Job[] {
  const prefix = d.of === "events" ? "events" : "ways";
  const key = d.of === "events" ? "whats-on" : "ways-to-belong";
  const base = `${prefix}-${listingName(d.url)}`;
  const entries = srcs.filter((s) => s.role !== "directory");
  // Listing notes only matter for entries whose own page was not read, in a directory written in one call.
  const listing = d.read >= d.found ? [] : srcs.filter((s) => s.role === "directory");
  const listingRule = (listed: Source[]) => (listed.length ? `Notes ${listed.map((s) => s.ref).join(", ")} are the directory's listing pages. For an entry that has its own page notes, use only those; use the listing notes only for entries without their own page.` : "");
  const what = d.of === "events" ? `one "### " entry per event, soonest first, each with its <!-- ends: YYYY-MM-DD --> comment` : `one "### " entry per thing to join, saying what it is, who it is for, when and where it meets and how to join, as far as the notes say`;
  const brief = (file: string, scope: string, listed: Source[] = []) => `Write exactly one file, ${file}, covering ${scope} of the directory at ${d.url}: ${what}, grouped under "## " subheadings by campus (or by kind when there are no campuses). Each entry appears once. ${SUITS} ${listingRule(listed)}`;
  const notesChars = (list: Source[]) => list.reduce((n, s) => n + (s.notes ?? "").length, 0);
  if (notesChars([...entries, ...listing]) <= DIR_CALL_CHARS && entries.length <= DIR_CALL_ENTRIES) return [{ key, srcs: [...entries, ...listing], brief: brief(`${base}.md`, "every entry", listing), file: `${base}.md` }];
  // Campuses from the church's campus pages and from the campus each entry names ("Campus: Lake Forest").
  const campuses = [...new Set([...campusNames(k), ...entries.map((s) => statedCampus(s.notes)).filter((c): c is string => !!c)])].sort((a, b) => b.length - a.length);
  const groups = new Map<string, Source[]>();
  for (const s of entries) {
    const c = statedCampus(s.notes) ?? campusOf(s.notes ?? "", campuses) ?? "other";
    if (!groups.has(c)) groups.set(c, []);
    groups.get(c)!.push(s);
  }
  // A campus too large for one call is written in parts, each its own file. The listing is left out: it
  // would go with every call, and the entries not read yet are written once they are.
  return [...groups].flatMap(([c, list]) => {
    const parts: Source[][] = [[]];
    for (const s of list) {
      const part = parts.at(-1)!;
      if (part.length && (part.length >= DIR_CALL_ENTRIES || notesChars([...part, s]) > DIR_CALL_CHARS)) parts.push([s]);
      else part.push(s);
    }
    return parts.map((part, i) => {
      const file = `${base}-${c.replace(/ /g, "-")}${i ? `-${i + 1}` : ""}.md`;
      const which = c === "other" ? "the entries below that belong to no single campus (online and elsewhere)" : `only the entries below, at the ${c} campus`;
      return { key, srcs: part, brief: brief(file, parts.length > 1 ? `${which} (part ${i + 1} of ${parts.length})` : which), file };
    });
  });
}

/** The campus an entry's notes name in a "Campus:" field, as campus names are compared ("sjc espanol community"). */
function statedCampus(notes: string | null): string | null {
  const name = notes?.match(/\bCampus:\s*([^.;\n]{2,60})/)?.[1];
  return name ? normWords(name).trim() || null : null;
}

/** Campus names from the church's own campus pages (/locations/dalton/ -> "dalton"), longest first. */
function campusNames(k: Knowledge): string[] {
  const names = new Set(k.sources.filter((s) => s.role === "campus").map((s) => normWords(listingName(s.url)).trim()).filter((n) => n && n !== "directory"));
  return [...names].sort((a, b) => b.length - a.length);
}

function campusOf(notes: string, campuses: string[]): string | null {
  const text = normWords(notes);
  let best: string | null = null;
  let bestN = 0;
  for (const c of campuses) {
    const n = text.split(` ${c} `).length - 1;
    if (n > bestN) {
      best = c;
      bestN = n;
    }
  }
  return best;
}

/**
 * One section: written, checked; written again once if the check found no cited sentence; then the
 * completeness pass, once.
 */
export async function writeSection(k: Knowledge, job: Job) {
  let written = await writeJob(k, job.brief, job.srcs, job.key, "", job.file);
  if (written.some((w) => w.report.sentences && !w.report.cited)) {
    for (const w of written) k.pages.delete(w.file);
    written = await writeJob(k, `${job.brief}\n\n${UNCITED_RETRY}`, job.srcs, job.key, "", job.file);
  }
  for (const { file } of written) {
    const page = k.pages.get(file);
    if (!page) continue;
    const missing = missingNames(job.srcs, page.draft, k.church.name);
    if (!missing.length) continue;
    const outline = page.draft.split("\n").filter((l) => /^#{1,3}\s/.test(l)).join("\n");
    await writeJob(k, completenessBrief(file, missing), job.srcs, job.key, `The page's headings so far:\n${outline}`, file);
  }
}

/**
 * Named things in the notes that the page never mentions (plan §3 step 3): short lines that read as
 * names (an entry's title), then capitalised names within sentences. Most-likely entries first.
 */
export function missingNames(srcs: Source[], draft: string, churchName: string): string[] {
  const page = normWords(draft);
  const titles: string[] = [];
  const inline: string[] = [];
  for (const s of srcs) {
    for (const line of (s.notes ?? "").split("\n").map((l) => l.trim()).filter(Boolean)) {
      if (line.length <= 60 && /^\p{Lu}/u.test(line) && !/[.:;]$/.test(line)) titles.push(line.replace(/^[-*•]\s*/, ""));
      for (const sentence of line.split(/(?<=[.;:])\s+/)) inline.push(...extractNames(sentence, churchName));
    }
  }
  const out: string[] = [];
  for (const name of [...titles, ...inline]) {
    const key = normWords(name);
    if (key.trim().length < 4 || page.includes(key) || out.some((o) => normWords(o).includes(key))) continue; // a part of a name already listed
    out.push(name);
  }
  return out.slice(0, MAX_MISSING);
}

/**
 * One write call. forceFile: every page the call returns goes into that one file. A file written twice
 * (a second directory part, the completeness pass) is merged and checked again. Returns the files saved.
 */
async function writeJob(k: Knowledge, brief: string, srcs: Source[], key: string, extra = "", forceFile: string | null = null): Promise<Array<{ file: string; report: CheckReport }>> {
  try {
    const res = await callModel(k, "write", {
      effort: "medium",
      instructions: writeSystem(k.today),
      maxOutput: 64_000,
      input: [`Church: ${k.church.name}, ${townOf(k.church)}, ${k.church.region ?? ""} (${k.church.website})`, brief, `Notes (each starts with its source id):\n\n${notesBlock(srcs)}`, extra].filter(Boolean).join("\n\n"),
    });
    const saved: Array<{ file: string; report: CheckReport }> = [];
    for (const p of Array.isArray(res.json?.pages) ? res.json.pages : []) {
      const file = forceFile ?? String(p?.file ?? "").toLowerCase().replace(/^.*\//, "");
      const md = typeof p?.markdown === "string" ? p.markdown.replace(/^```(?:markdown)?\n([\s\S]*)\n```\s*$/, "$1") : "";
      if (!/^[a-z0-9-]+\.md$/.test(file) || !md.trim()) continue;
      if (key === "other" && (STARTING.some((n) => file.startsWith(n)) || file === "leadership.md" || /^(ways|events)-/.test(file))) continue;
      if (key === "who-they-are" && file !== "who-they-are.md") continue;
      if (file === "coverage.md") continue;
      saved.push({ file, report: saveMerged(k, file, md, p?.counts, key) });
    }
    return saved;
  } catch (e) {
    if (!(e instanceof BudgetStop)) k.errors.push(errorNote(`write ${key}`, e));
    return [];
  }
}

/** A second draft for a file already written is added (without its "# " title) and the whole checked again. */
function saveMerged(k: Knowledge, file: string, md: string, counts: unknown, section: string): CheckReport {
  const prev = k.pages.get(file);
  const draft = prev ? `${prev.draft.trimEnd()}\n\n${md.replace(/^\s*# .*\n/, "")}` : md;
  const sum: Record<string, number> = { ...(prev?.counts ?? {}) };
  if (counts && typeof counts === "object") for (const [c, n] of Object.entries(counts)) sum[c] = (Number(sum[c]) || 0) + (Number(n) || 0);
  const { markdown, report } = checkPage(draft, k.index, k.church.name);
  if (!report.kept) {
    // Nothing left to say (e.g. only past events): no page.
    k.pages.delete(file);
    return report;
  }
  k.pages.set(file, { file, section: prev?.section ?? section, markdown, draft, counts: sum, check: report });
  return report;
}

export async function writeWho(k: Knowledge, others: Array<{ file: string; markdown: string }> = [...k.pages.values()]) {
  const srcs = k.sources.filter((s) => s.notes && ["home", "about", "campus"].includes(s.role));
  const written = others.filter((p) => p.file !== "who-they-are.md");
  if (!srcs.length && !written.length) return;
  const pages = written.map((p) => `--- ${p.file} ---\n${p.markdown.slice(0, 5000)}`).join("\n\n");
  await writeJob(k, WHO_BRIEF, srcs, "who-they-are", `Pages already written:\n\n${pages}`);
}

/** Lines of a checked page that name a hard thing, for the admin view (they should never be there). */
export const hardLines = (markdown: string) => markdown.split("\n").filter((l) => HARD.test(l));

/** "YYYY-MM-DD" when every entry on the page carries an end (the page is past after it), else null. */
export function pageEnds(markdown: string): string | null {
  const entries = markdown.split(/^### /m).slice(1);
  if (!entries.length) return null;
  const ends = entries.map((e) => e.match(/<!--\s*ends:\s*(\d{4}-\d{2}-\d{2})\s*-->/)?.[1] ?? null);
  return ends.every(Boolean) ? (ends as string[]).sort().at(-1)! : null;
}
