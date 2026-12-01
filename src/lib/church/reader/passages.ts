// Bible references for church items, as the app's reading keys (LUK:1:26-38, PSA:122, LUK:1-2), each
// checked by parseReadingRef. A list after a comma or semicolon ("Psalm 80:1-7, 17-19", "1 Peter 1:1-2;
// 5:12") gives one key per part; a part that does not check out is dropped on its own.

import { BOOK_NAME_TO_CODE } from "@/lib/bible/bookCodes";
import { parseReadingRef } from "@/lib/bible/refKey";

const BOOKS: Array<[string, number, string]> = [
  ["Genesis", 50, "gen ge gn"], ["Exodus", 40, "exod exo ex"], ["Leviticus", 27, "lev le lv"],
  ["Numbers", 36, "num nu nm"], ["Deuteronomy", 34, "deut deu dt"], ["Joshua", 24, "josh jos"],
  ["Judges", 21, "judg jdg"], ["Ruth", 4, "ru rth"], ["1 Samuel", 31, "1sam 1sa 1sm"], ["2 Samuel", 24, "2sam 2sa 2sm"],
  ["1 Kings", 22, "1kgs 1ki 1kg"], ["2 Kings", 25, "2kgs 2ki 2kg"], ["1 Chronicles", 29, "1chr 1ch 1chron"],
  ["2 Chronicles", 36, "2chr 2ch 2chron"], ["Ezra", 10, "ezr"], ["Nehemiah", 13, "neh ne"], ["Esther", 10, "esth est"],
  ["Job", 42, "jb"], ["Psalms", 150, "psalm ps pss psa"], ["Proverbs", 31, "prov pro prv pr"],
  ["Ecclesiastes", 12, "eccl ecc qoh"], ["Song of Songs", 8, "songofsolomon song sos canticles"],
  ["Isaiah", 66, "isa is"], ["Jeremiah", 52, "jer je"], ["Lamentations", 5, "lam la"], ["Ezekiel", 48, "ezek eze ezk"],
  ["Daniel", 12, "dan da dn"], ["Hosea", 14, "hos ho"], ["Joel", 3, "jl"], ["Amos", 9, "am"], ["Obadiah", 1, "obad ob"],
  ["Jonah", 4, "jon"], ["Micah", 7, "mic mi"], ["Nahum", 3, "nah na"], ["Habakkuk", 3, "hab"], ["Zephaniah", 3, "zeph zep"],
  ["Haggai", 2, "hag"], ["Zechariah", 14, "zech zec"], ["Malachi", 4, "mal"],
  ["Matthew", 28, "matt mt mat"], ["Mark", 16, "mk mrk mar"], ["Luke", 24, "lk luk"], ["John", 21, "jn jhn joh"],
  ["Acts", 28, "act ac"], ["Romans", 16, "rom ro rm"], ["1 Corinthians", 16, "1cor 1co"], ["2 Corinthians", 13, "2cor 2co"],
  ["Galatians", 6, "gal ga"], ["Ephesians", 6, "eph ep"], ["Philippians", 4, "phil php pp"], ["Colossians", 4, "col co"],
  ["1 Thessalonians", 5, "1thess 1th 1thes"], ["2 Thessalonians", 3, "2thess 2th 2thes"], ["1 Timothy", 6, "1tim 1ti"],
  ["2 Timothy", 4, "2tim 2ti"], ["Titus", 3, "tit ti"], ["Philemon", 1, "phlm philem phm"], ["Hebrews", 13, "heb"],
  ["James", 5, "jas jm"], ["1 Peter", 5, "1pet 1pe 1pt"], ["2 Peter", 3, "2pet 2pe 2pt"], ["1 John", 5, "1jn 1jo 1jhn"],
  ["2 John", 1, "2jn 2jo 2jhn"], ["3 John", 1, "3jn 3jo 3jhn"], ["Jude", 1, "jud jd"], ["Revelation", 22, "rev re revelations"],
];

type Book = { code: string; chapters: number };
const ALIASES = new Map<string, Book>();
for (const [name, chapters, aliases] of BOOKS) {
  const book = { code: BOOK_NAME_TO_CODE[name.toLowerCase()], chapters };
  ALIASES.set(name.toLowerCase().replace(/\s+/g, ""), book);
  for (const a of aliases.split(" ")) ALIASES.set(a, book);
}

const ORDINALS: Record<string, string> = { i: "1", first: "1", "1st": "1", ii: "2", second: "2", "2nd": "2", iii: "3", third: "3", "3rd": "3" };
const normBook = (raw: string) =>
  raw
    .toLowerCase()
    .replace(/\./g, "")
    .replace(/^(i{1,3}|first|second|third|1st|2nd|3rd)\s+/, (m) => ORDINALS[m.trim()] ?? m.trim())
    .replace(/\s+/g, "");

const key = (raw: string): string | null => parseReadingRef(raw)?.refKey ?? null;

/**
 * Reading keys for one written reference, e.g. "Psalm 80:1-7, 17-19" -> ["PSA:80:1-7", "PSA:80:17-19"].
 * A range across chapters ("John 1:1-2:4") becomes the run of chapters (JHN:1-2). Empty when the book
 * or chapter is not real.
 */
export function parsePassage(raw: unknown): string[] {
  if (typeof raw !== "string") return [];
  const s = raw.trim().replace(/[–—]/g, "-");
  const m = s.match(/^((?:[1-3]|i{1,3}|first|second|third|1st|2nd|3rd)?\s*[a-z][a-z .]*?)\.?\s*(\d{1,3})(.*)$/i);
  if (!m) return [];
  const book = ALIASES.get(normBook(m[1]));
  if (!book) return [];
  let chapter = Number(m[2]);
  let rest = m[3].trim();
  // A one-chapter book is often cited by verse alone ("Jude 3").
  if (book.chapters === 1 && !rest.startsWith(":")) {
    rest = `:${chapter}${rest}`;
    chapter = 1;
  }
  if (chapter < 1 || chapter > book.chapters) return [];
  if (rest === "") return [`${book.code}:${chapter}`];
  const chapRange = rest.match(/^-\s*(\d{1,3})$/);
  if (chapRange) {
    const last = Number(chapRange[1]);
    if (last <= chapter || last > book.chapters) return [];
    const k = key(`${book.code}:${chapter}-${last}`);
    return k ? [k] : [];
  }
  if (!rest.startsWith(":")) return [];
  const keys: string[] = [];
  let current = chapter;
  for (const part of rest.slice(1).split(/[,;]/)) {
    const p = part.trim().replace(/(\d)[a-c]\b/gi, "$1");
    // "5:12" switches chapter; "17-19" stays in the current one; "26-2:4" crosses into the next.
    const pm = p.match(/^(?:(\d{1,3}):)?(\d{1,3})(?:\s*-\s*(?:(\d{1,3}):)?(\d{1,3}))?$/);
    if (!pm) continue;
    if (pm[1]) current = Number(pm[1]);
    if (current < 1 || current > book.chapters) continue;
    const first = Number(pm[2]);
    if (pm[3] && Number(pm[3]) !== current) {
      const last = Number(pm[3]);
      const k = last > current && last <= book.chapters ? key(`${book.code}:${current}-${last}`) : null;
      if (k) keys.push(k);
      current = last;
      continue;
    }
    const last = pm[4] ? Number(pm[4]) : first;
    if (first < 1 || last > 176) continue;
    const k = key(`${book.code}:${current}:${first === last ? first : `${first}-${last}`}`);
    if (k) keys.push(k);
  }
  return [...new Set(keys)];
}

const REF = /\b((?:[1-3]\s?)?[A-Z][a-z]+\.?)\s(\d{1,3}:\d{1,3}[a-c]?(?:\s?[-–]\s?(?:\d{1,3}:)?\d{1,3}[a-c]?)?(?:\s?[,;]\s?(?:\d{1,3}:)?\d{1,3}[a-c]?(?:\s?[-–]\s?(?:\d{1,3}:)?\d{1,3}[a-c]?)?)*)/g;

/** References with a chapter and verse written anywhere in a short text (a feed title). */
export function findPassages(text: string): string[] {
  const found = new Set<string>();
  for (const m of String(text).matchAll(REF)) for (const k of parsePassage(`${m[1]} ${m[2]}`)) found.add(k);
  return [...found];
}

/** A description's lines, with " | " separated parts as lines of their own ("Nov 29 | Youth Sunday | Philippians 3:13-14"). */
export const descriptionLines = (description: string): string[] =>
  String(description)
    .split(/\r?\n|\s\|\s/)
    .map((l) => l.trim())
    .filter(Boolean);

/**
 * The sermon's own reference from a feed or video description: only a line that is a reference (with a
 * label such as "Scripture:" or a translation at most), never one that runs on into quoted Bible text,
 * since descriptions often open with the passage written out.
 */
export function referenceLinePassages(description: string): string[] {
  const found = new Set<string>();
  for (const line of descriptionLines(description).slice(0, 20)) {
    const refs = [...line.matchAll(REF)];
    if (!refs.length) continue;
    const left = refs.reduce((t, m) => t.replace(m[0], " "), line).replace(/\b(scripture|text|texts|reading|readings|passage|sermon|ESV|NIV|NRSV|NRSVUE|KJV|NKJV|CSB|NLT|NASB)\b/gi, " ");
    if ((left.match(/[a-zà-ÿ]/gi) ?? []).length > 12) continue;
    for (const m of refs) for (const k of parsePassage(`${m[1]} ${m[2]}`)) found.add(k);
  }
  return [...found];
}
