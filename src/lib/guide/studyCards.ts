import { getBookDisplayNameFromCode } from "@/lib/bible/bookCodes";
import type { GuideBlock, RefLink } from "@/lib/guide/uiBlocks";

/**
 * The checks and server-written fields of the study cards (timeline, family_tree, table). The model
 * gives the content; everything here is worked out from it, never taken from the model.
 */

type Timeline = Extract<GuideBlock, { kind: "timeline" }>;
type FamilyTree = Extract<GuideBlock, { kind: "family_tree" }>;
type TreePerson = FamilyTree["people"][number];

/** The chapter open in the reader, if any. */
export type OpenChapter = { bookId: string; chapter: number } | null | undefined;

type Checked<T> = { ok: true; value: T } | { ok: false; reason: string };

export const STUDY_NOTE_SOURCE = "AI study note";
const DATED_SOURCE = "AI study note · dates approximate";
/** A tree may run deeper than this only as a single line of descent, where the app folds the middle. */
const MAX_TREE_GENERATIONS = 8;
const MIN_LINE_GENERATIONS = 6;
const MAX_SOURCE_CHAPTERS = 10;

/** "538 BC", "AD 30", "c. 970 BC". Year 0 does not exist and is refused before this is called. */
export const dateLabel = (year: number, approximate: boolean): string =>
  `${approximate ? "c. " : ""}${year < 0 ? `${-year} BC` : `AD ${year}`}`;

/** Whether a link points into the chapter open in the reader. */
export const isReading = (link: RefLink | undefined, open: OpenChapter): boolean =>
  Boolean(link && open && link.book_id === open.bookId && link.chapter === open.chapter);

// MARK: - Timeline

export type TimelineInput = {
  events: Array<{ label: string; year?: number | null; approximate?: boolean | null; link?: RefLink }>;
  eras?: Array<{ name: string; from_year: number }> | null;
  people?: Array<{ name: string; from_year: number; to_year: number; approximate?: boolean | null }> | null;
};

/** All dated (sorted by year) or all undated (the model's order). Eras and people only on a dated timeline. */
export const checkTimeline = (
  input: TimelineInput,
  open: OpenChapter
): Checked<Pick<Timeline, "dated" | "source" | "events" | "eras" | "people">> => {
  const datedCount = input.events.filter((e) => typeof e.year === "number").length;
  if (datedCount > 0 && datedCount < input.events.length) {
    return { ok: false, reason: "give every event a year or none of them" };
  }
  const dated = datedCount > 0;
  const events = input.events.map((e) => ({
    label: e.label,
    ...(dated ? { year: e.year as number, date_label: dateLabel(e.year as number, Boolean(e.approximate)) } : {}),
    approximate: dated && Boolean(e.approximate),
    reading: isReading(e.link, open),
    ...(e.link ? { link: e.link } : {}),
  }));
  if (dated) events.sort((a, b) => (a.year as number) - (b.year as number));
  return {
    ok: true,
    value: {
      dated,
      source: dated ? DATED_SOURCE : STUDY_NOTE_SOURCE,
      events,
      eras: dated ? [...(input.eras ?? [])].sort((a, b) => a.from_year - b.from_year) : [],
      people: dated
        ? (input.people ?? []).map((p) => ({ name: p.name, from_year: p.from_year, to_year: p.to_year, approximate: Boolean(p.approximate) }))
        : [],
    },
  };
};

// MARK: - Family tree

export type TreePersonInput = {
  id: string;
  name: string;
  parents?: string[] | null;
  spouses?: string[] | null;
  secondary?: boolean | null;
  note?: string;
  link?: RefLink;
};

type Kin = Pick<TreePerson, "id" | "parents" | "spouses">;

/** Each person's partners: their spouses and anyone they share a child with (a mother named only as a parent). */
const partnersOf = (people: Kin[]): Map<string, Set<string>> => {
  const partners = new Map(people.map((p) => [p.id, new Set(p.spouses)]));
  for (const child of people) {
    for (const a of child.parents) for (const b of child.parents) if (a !== b) partners.get(a)?.add(b);
  }
  return partners;
};

/**
 * Each person's generation: one below their lowest-placed parent. Someone with no parents in the
 * tree stands beside their spouse (Ruth beside Boaz) and one above their highest child (Tamar above
 * Perez, when she is named only as his mother), or at the top. Assumes no cycles.
 */
export const generations = (people: Kin[]): Map<string, number> => {
  const gen = new Map(people.map((p) => [p.id, 0]));
  const children = new Map(people.map((p) => [p.id, people.filter((c) => c.parents.includes(p.id)).map((c) => c.id)]));
  // Values only rise and are bounded by the longest line, so this settles; the bound is a guard.
  for (let pass = 0; pass <= people.length; pass++) {
    let changed = false;
    for (const p of people) {
      const kids = children.get(p.id) ?? [];
      const next = p.parents.length
        ? 1 + Math.max(...p.parents.map((id) => gen.get(id) ?? 0))
        : Math.max(
            0,
            ...p.spouses.map((id) => gen.get(id) ?? 0),
            ...(kids.length ? [Math.min(...kids.map((id) => gen.get(id) ?? 0)) - 1] : [])
          );
      if (next !== gen.get(p.id)) {
        gen.set(p.id, next);
        changed = true;
      }
    }
    if (!changed) break;
  }
  return gen;
};

/**
 * "line" when every generation is one person (the one of the line) plus only partners who come from
 * outside it (a spouse, or a mother named only as a parent), over at least 6 generations; otherwise "tree".
 */
export const treeLayout = (people: Kin[], gen: Map<string, number>): "line" | "tree" => {
  const partners = partnersOf(people);
  const rows = new Map<number, typeof people>();
  for (const p of people) rows.set(gen.get(p.id) ?? 0, [...(rows.get(gen.get(p.id) ?? 0) ?? []), p]);
  if (rows.size < MIN_LINE_GENERATIONS) return "tree";
  for (const [g, row] of rows) {
    // In the top row nobody has parents; below it the one of the line is the one who does.
    const inLine = g === 0 ? row : row.filter((p) => p.parents.length > 0);
    const isLine = inLine.some((main) => {
      const others = row.filter((p) => p !== main);
      return (g === 0 || inLine.length === 1) && others.every((p) => p.parents.length === 0 && partners.get(main.id)?.has(p.id));
    });
    if (!isLine) return "tree";
  }
  return "line";
};

/** True when the parent links loop back on themselves. */
const hasCycle = (parentsOf: Map<string, string[]>): boolean => {
  const state = new Map<string, "visiting" | "done">();
  const visit = (id: string): boolean => {
    if (state.get(id) === "done") return false;
    if (state.get(id) === "visiting") return true;
    state.set(id, "visiting");
    if ((parentsOf.get(id) ?? []).some(visit)) return true;
    state.set(id, "done");
    return false;
  };
  return [...parentsOf.keys()].some(visit);
};

/** Ids unique, every parent and spouse listed, no loops, symmetric marriages, then the layout and the marks. */
export const checkFamilyTree = (
  input: { people: TreePersonInput[]; focus?: string },
  open: OpenChapter
): Checked<Pick<FamilyTree, "layout" | "focus" | "source" | "people">> => {
  const ids = new Set<string>();
  for (const p of input.people) {
    if (ids.has(p.id)) return { ok: false, reason: `the id ${p.id} is used twice` };
    ids.add(p.id);
  }
  const people: TreePerson[] = input.people.map((p) => ({
    id: p.id,
    name: p.name,
    parents: [...new Set(p.parents ?? [])],
    spouses: [...new Set(p.spouses ?? [])],
    secondary: Boolean(p.secondary),
    ...(p.note ? { note: p.note } : {}),
    reading: isReading(p.link, open),
    ...(p.link ? { link: p.link } : {}),
  }));
  for (const p of people) {
    const missing = [...p.parents, ...p.spouses].find((id) => !ids.has(id));
    if (missing) return { ok: false, reason: `${p.id} names ${missing}, who is not in people; add them or remove the link` };
    if (p.spouses.includes(p.id)) return { ok: false, reason: `${p.id} is listed as their own spouse` };
  }
  if (hasCycle(new Map(people.map((p) => [p.id, p.parents])))) {
    return { ok: false, reason: "the parents form a loop: someone is their own ancestor" };
  }
  const byId = new Map(people.map((p) => [p.id, p]));
  for (const p of people) {
    const kin = p.spouses.find((s) => p.parents.includes(s) || byId.get(s)!.parents.includes(p.id));
    if (kin) return { ok: false, reason: `${p.id} and ${kin} are listed as both spouses and parent and child; keep only one of those links` };
  }
  for (const p of people) {
    for (const s of p.spouses) {
      const spouse = byId.get(s)!;
      if (!spouse.spouses.includes(p.id)) spouse.spouses.push(p.id);
    }
  }

  const gen = generations(people);
  const layout = treeLayout(people, gen);
  const depth = Math.max(...gen.values()) + 1;
  if (layout === "tree" && depth > MAX_TREE_GENERATIONS) {
    return { ok: false, reason: `${depth} generations is too many for a tree; show at most ${MAX_TREE_GENERATIONS}, or a single line of descent` };
  }
  // A focus that is not in the tree is dropped, as a bad reference is.
  const focus = (input.focus && ids.has(input.focus) ? input.focus : undefined) ?? people.find((p) => p.reading)?.id;
  return {
    ok: true,
    value: {
      layout,
      ...(focus ? { focus } : {}),
      source: passageSource(people.flatMap((p) => (p.link ? [p.link] : []))),
      people,
    },
  };
};

/**
 * "From Genesis 16–35" when every link is in one book within 10 chapters, "From Ruth 4:18–22" when
 * they are all in one chapter; otherwise the study-note line.
 */
export const passageSource = (links: RefLink[]): string => {
  if (!links.length || new Set(links.map((l) => l.book_id)).size > 1) return STUDY_NOTE_SOURCE;
  const book = getBookDisplayNameFromCode(links[0].book_id) ?? links[0].book_id;
  const first = Math.min(...links.map((l) => l.chapter));
  const last = Math.max(...links.map((l) => l.chapter));
  if (last - first + 1 > MAX_SOURCE_CHAPTERS) return STUDY_NOTE_SOURCE;
  if (first !== last) return `From ${book} ${first}–${last}`;
  if (links.some((l) => l.verse_start === undefined)) return `From ${book} ${first}`;
  const from = Math.min(...links.map((l) => l.verse_start as number));
  const to = Math.max(...links.map((l) => l.verse_end ?? (l.verse_start as number)));
  return `From ${book} ${first}:${from === to ? from : `${from}–${to}`}`;
};

// MARK: - Table

/** Every row has one cell per column. Null when the table is sound. */
export const tableProblem = (columns: string[], rows: Array<{ cells: string[] }>): string | null => {
  const bad = rows.findIndex((r) => r.cells.length !== columns.length);
  return bad === -1
    ? null
    : `row ${bad + 1} has ${rows[bad].cells.length} cells but there are ${columns.length} columns; give exactly one cell per column`;
};
