import { z } from "zod";

/**
 * Lumen's notes on a reading: short notes pinned to single verses
 * of a reading Lumen set, shown in the reader as a dot beside the verse.
 */
export type ReadingNote = {
  /** One verse inside the reading, BOOK:CHAPTER:VERSE. */
  ref_key: string;
  kind: "look_for" | "context" | "for_you";
  text: string;
  /** A few of the verse's own words to wash; the app shows the wash only where its translation has them. */
  phrase?: string;
};

export const MAX_NOTES_PER_CHAPTER = 3;
const MAX_WORDS = 40;
const MAX_PHRASE_WORDS = 10;

const noteSchema = z.object({
  ref_key: z.string().trim().max(20),
  kind: z.enum(["look_for", "context", "for_you"]),
  text: z.string().trim().min(1).max(400),
  phrase: z.string().trim().max(120).optional(),
});

const wordCount = (text: string) => text.split(/\s+/).filter(Boolean).length;

/** The verse a note is pinned to, as [BOOK, chapter, verse], when it is inside the reading. */
const verseIn = (readingRefKey: string, raw: string): [string, number, number] | null => {
  const m = raw.toUpperCase().match(/^([1-3]?[A-Z]{2,3}):(\d{1,3}):(\d{1,3})$/);
  if (!m) return null;
  const [book, chapter, verse] = [m[1], Number(m[2]), Number(m[3])];
  const [rBook, rChapters, rVerses] = readingRefKey.split(":");
  if (book !== rBook || verse < 1) return null;
  const [first, last = first] = rChapters.split("-").map(Number);
  if (chapter < first || chapter > last) return null;
  if (rVerses) {
    const [from, to = from] = rVerses.split("-").map(Number);
    if (verse < from || verse > to) return null;
  }
  return [book, chapter, verse];
};

/**
 * The notes a card may carry, in the order given: each pinned to a verse inside the reading, one per
 * verse, at most three a chapter and one for_you a reading, 40 words at most. Anything else is left out.
 */
export function readingNotes(readingRefKey: string, raw: unknown): ReadingNote[] {
  if (!Array.isArray(raw)) return [];
  const kept: ReadingNote[] = [];
  const perChapter = new Map<number, number>();
  const verses = new Set<string>();
  for (const item of raw) {
    const parsed = noteSchema.safeParse(item);
    if (!parsed.success) continue;
    const { kind, text, phrase } = parsed.data;
    const at = verseIn(readingRefKey, parsed.data.ref_key);
    if (!at || wordCount(text) > MAX_WORDS) continue;
    const ref_key = at.join(":");
    const chapterCount = perChapter.get(at[1]) ?? 0;
    if (verses.has(ref_key) || chapterCount >= MAX_NOTES_PER_CHAPTER) continue;
    if (kind === "for_you" && kept.some((n) => n.kind === "for_you")) continue;
    verses.add(ref_key);
    perChapter.set(at[1], chapterCount + 1);
    kept.push({ ref_key, kind, text, ...(phrase && wordCount(phrase) <= MAX_PHRASE_WORDS ? { phrase } : {}) });
  }
  return kept;
}

/** How to write the notes, for a beat's reading and a reading_card given in chat alike. */
export const READING_NOTES_GUIDANCE =
  "Notes are optional: short notes of yours, each pinned to one verse of the reading, which the reader shows as a small dot beside that verse and opens under it. At most three a chapter, each 40 words at most, in plain sentences in your own voice, about the text in front of them. Each has a kind. look_for: something in this verse worth noticing as they read it, such as a word, a turn or a repeated line. context: background they may not know that changes how this verse reads, such as a place, a custom, a word or the history. for_you: how this verse meets what they have told you, at most one a reading, in your own words and never quoting what they wrote. Give phrase only when the note is about a few of the verse's own words, exactly as the verse has them. Pin each note to the verse it is about and spread them through the reading. Give none rather than a note that adds nothing.";
