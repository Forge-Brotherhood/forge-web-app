import { getBookDisplayNameFromCode } from "@/lib/bible/bookCodes";

export const getBookIdFromRefKey = (refKey: string): string | null => {
  const book = refKey.split(":")[0]?.trim();
  return book ? book : null;
};

export const formatRefKeyForDisplay = (refKey: string): string => {
  const [bookId, chapterStr] = refKey.split(":");
  const chapter = Number.parseInt(chapterStr ?? "", 10);
  if (!bookId || !Number.isFinite(chapter)) return refKey;

  const displayName = getBookDisplayNameFromCode(bookId) ?? bookId;
  return `${displayName} ${chapter}`;
};

export const formatAnchorForDisplay = (refKey: string, verseStart: number): string => {
  const base = formatRefKeyForDisplay(refKey);
  const v = Math.max(1, Math.floor(verseStart));
  return `${base}:${v}`;
};

const MAX_READING_CHAPTERS = 10;

/**
 * A reading the app can open: a chapter (NUM:14), a run of chapters (NUM:14-16) or a verse range
 * (PSA:23:1-6). Returns the canonical key and the words for it: up to four chapters are each named
 * ("John 10 and 11", "Numbers 14, 15 and 16"), so a run doesn't read as its first chapter; five or
 * more read as a span ("John 10 to 14").
 */
export const parseReadingRef = (raw: string): { refKey: string; reference: string } | null => {
  const m = raw.trim().toUpperCase().match(/^([1-3]?[A-Z]{2,3}):(\d{1,3})(?:-(\d{1,3})|:(\d{1,3})(?:-(\d{1,3}))?)?$/);
  if (!m) return null;
  const book = getBookDisplayNameFromCode(m[1]);
  const chapter = Number(m[2]);
  if (!book || chapter < 1) return null;
  if (m[3]) {
    const last = Number(m[3]);
    if (last <= chapter || last - chapter + 1 > MAX_READING_CHAPTERS) return null;
    const chapters = Array.from({ length: last - chapter + 1 }, (_, i) => chapter + i);
    const words = chapters.length >= 5 ? `${chapter} to ${last}` : `${chapters.slice(0, -1).join(", ")} and ${last}`;
    return { refKey: `${m[1]}:${chapter}-${last}`, reference: `${book} ${words}` };
  }
  if (m[4]) {
    const first = Number(m[4]);
    const last = m[5] ? Number(m[5]) : first;
    if (first < 1 || last < first) return null;
    const verses = last === first ? `${first}` : `${first}-${last}`;
    return { refKey: `${m[1]}:${chapter}:${verses}`, reference: `${book} ${chapter}:${verses}` };
  }
  return { refKey: `${m[1]}:${chapter}`, reference: `${book} ${chapter}` };
};
