/**
 * AO Lab Bible Provider
 *
 * Implementation for bible.helloao.org API.
 */

import {
  DEFAULT_TRANSLATION,
  type BibleBook,
  type BibleChapter,
  type BibleChapterContent,
  type BibleContentElement,
  type BibleFootnote,
  type BibleInline,
} from '@/core/models/bibleModels';
import { type BibleProvider, BibleProviderError } from './types';
import { tidyElements } from './tidyElements';
import bsbWordsOfJesus from './bsbWordsOfJesus.json';
import {
  AO_LAB_TRANSLATION_IDS,
  SUPPORTED_TRANSLATIONS,
  type SupportedTranslation,
} from './translationMaps';

const AO_LAB_BASE_URL = 'https://bible.helloao.org';

// MARK: - AO Lab Response Types

type AoLabBooksResponse = {
  translation: {
    id: string;
    name: string;
    shortName: string;
    englishName: string;
    language: string;
    textDirection: 'ltr' | 'rtl';
  };
  books: Array<{
    id: string; // USFM
    translationId: string;
    name: string;
    commonName: string;
    title: string;
    order: number;
    numberOfChapters: number;
    firstChapterNumber: number;
    lastChapterNumber: number;
    totalNumberOfVerses: number;
  }>;
};

type AoLabFormattedText = {
  text: string;
  poem?: number;
  wordsOfJesus?: boolean;
  /** A psalm title ("A Psalm of David."), printed inside verse 1. */
  descriptive?: boolean;
};
type AoLabInlineHeading = { heading: string };
/** With `paragraph`, a new paragraph starts mid-verse; without, only a new line. */
type AoLabInlineLineBreak = { lineBreak: true; paragraph?: string };
type AoLabVerseFootnoteRef = { noteId: number };
type AoLabInline =
  | string
  | AoLabFormattedText
  | AoLabInlineHeading
  | AoLabInlineLineBreak
  | AoLabVerseFootnoteRef;

export type AoLabChapterContent =
  | { type: 'heading'; content: string[] }
  | { type: 'line_break' }
  | { type: 'hebrew_subtitle'; content: AoLabInline[] }
  | { type: 'verse'; number: number; content: AoLabInline[] };

type AoLabChapterResponse = {
  translation: {
    id: string;
    name: string;
    shortName: string;
    englishName: string;
    language: string;
    textDirection: 'ltr' | 'rtl';
  };
  book: {
    id: string;
    translationId: string;
    name: string;
    commonName: string;
    title: string;
    order: number;
    numberOfChapters: number;
    totalNumberOfVerses: number;
  };
  numberOfVerses: number;
  chapter: {
    number: number;
    content: AoLabChapterContent[];
    footnotes: Array<{
      noteId: number;
      text: string;
      caller: '+' | string | null;
      reference?: { chapter: number; verse: number };
    }>;
  };
};

// MARK: - Helper Functions

function normalizeTranslation(translation: string): string {
  const normalized = translation.trim().toUpperCase();
  return normalized || DEFAULT_TRANSLATION;
}

function toAoLabTranslationId(translation: string): string {
  const normalized = normalizeTranslation(translation) as SupportedTranslation;
  return AO_LAB_TRANSLATION_IDS[normalized] ?? AO_LAB_TRANSLATION_IDS[DEFAULT_TRANSLATION as SupportedTranslation];
}

function normalizeWhitespace(text: string): string {
  // Some translations (notably KJV) include pilcrow "¶" paragraph marks in-line.
  // We render paragraphs structurally, so strip these markers from the text layer.
  // The BSB source also has a few stray spaces around punctuation ("Likewise , every", "( that is").
  return text
    .replace(/¶/g, '')
    .replace(/\s+/g, ' ')
    .replace(/ ([,;?)”])/g, '$1')
    .replace(/([(‘]) /g, '$1')
    .trim();
}

function determineTestament(bookId: string): 'OT' | 'NT' {
  const ntBooks = [
    'MAT', 'MRK', 'LUK', 'JHN', 'ACT', 'ROM', '1CO', '2CO',
    'GAL', 'EPH', 'PHP', 'COL', '1TH', '2TH', '1TI', '2TI',
    'TIT', 'PHM', 'HEB', 'JAS', '1PE', '2PE', '1JN', '2JN',
    '3JN', 'JUD', 'REV',
  ];
  return ntBooks.includes(bookId.toUpperCase()) ? 'NT' : 'OT';
}

// MARK: - Transformation Functions

type TextInline = Extract<BibleInline, { text: string }>;

const isTextInline = (item: BibleInline): item is TextInline =>
  item.type === 'text' || item.type === 'formatted_text';

/** Verse → [length, start, end, …]; see scripts/build-bsb-words-of-jesus.ts. */
export type WordsOfJesusMarks = Record<string, number[]>;

const nonSpaceLength = (text: string): number => text.replace(/\s/g, '').length;

/**
 * Marks the words of Jesus from their exact positions in each verse.
 *
 * AO Lab's own marks for the BSB cover only part of each speech: usually the start of a
 * paragraph, and never a verse that opens with his words. The positions come from the BSB's
 * source files, which AO Lab's text matches character for character. Other AO Lab
 * translations mark each verse and need none of this.
 */
function markWordsOfJesus(elements: BibleContentElement[], marks: WordsOfJesusMarks): void {
  const verseLength = new Map<number, number>();
  for (const el of elements) {
    if (el.type !== 'verse') continue;
    const length = el.inline.reduce((sum, item) => sum + (isTextInline(item) ? nonSpaceLength(item.text) : 0), 0);
    verseLength.set(el.number, (verseLength.get(el.number) ?? 0) + length);
  }

  // How far into each verse the elements so far have reached: a verse can span several.
  const reached = new Map<number, number>();

  for (const el of elements) {
    if (el.type !== 'verse') continue;
    const mark = marks[el.number];
    // No words of his here, or the text has changed since the marks were made: AO Lab's stand.
    if (!mark || mark[0] !== verseLength.get(el.number)) continue;

    const ranges = mark.slice(1);
    const isHis = (position: number) => {
      if (ranges.length === 0) return true;
      for (let i = 0; i < ranges.length; i += 2) {
        if (position >= ranges[i] && position < ranges[i + 1]) return true;
      }
      return false;
    };

    let position = reached.get(el.number) ?? 0;
    el.inline = el.inline.flatMap((item): BibleInline[] => {
      if (!isTextInline(item)) return [item];

      const poem = item.type === 'formatted_text' ? item.poem : undefined;
      const pieces: BibleInline[] = [];
      let start = 0;
      let his = false;
      const cut = (end: number) => {
        if (end === start) return;
        const text = item.text.slice(start, end);
        pieces.push(
          poem || his
            ? { type: 'formatted_text', text, ...(poem && { poem }), ...(his && { wordsOfJesus: true }) }
            : { type: 'text', text }
        );
        start = end;
      };

      for (let i = 0; i < item.text.length; i += 1) {
        if (/\s/.test(item.text[i])) continue;
        // A change of speaker starts a new piece; the space before it stays behind.
        if (isHis(position) !== his) {
          cut(i);
          his = !his;
        }
        position += 1;
      }
      cut(item.text.length);
      return pieces;
    });
    reached.set(el.number, position);
  }
}

const NO_SPACE_AFTER = /[([“‘]$|\S—$/;
const NO_SPACE_BEFORE = /^[”’)\],.;:?!—]/;

/**
 * AO Lab trims every piece of text, so the space between two pieces is ours to restore.
 * It goes after the earlier piece, or after the footnote marker when one sits between.
 */
function restoreSpaces(inline: BibleInline[]): BibleInline[] {
  let previous: TextInline | undefined;
  let markerBetween = false;

  for (const item of inline) {
    if (item.type === 'footnote_ref') {
      markerBetween = true;
      continue;
    }
    if (!isTextInline(item)) {
      previous = undefined;
      markerBetween = false;
      continue;
    }
    if (previous && !NO_SPACE_AFTER.test(previous.text) && !NO_SPACE_BEFORE.test(item.text)) {
      if (markerBetween) item.text = ` ${item.text}`;
      else previous.text += ' ';
    }
    previous = item;
    markerBetween = false;
  }

  return inline;
}

export function aoLabContentToCanonical(
  content: AoLabChapterContent[],
  wordsOfJesus?: WordsOfJesusMarks
): BibleContentElement[] {
  const elements: BibleContentElement[] = [];

  const toInline = (items: AoLabInline[], number: number | null) => {
    let inline: BibleInline[] = [];
    // Poetry level of the last text on the current line: 0 for prose, undefined on a new line.
    let lineLevel: number | undefined;
    let subtitle: BibleInline[] = [];

    const flush = () => {
      if (subtitle.length > 0) {
        elements.push({ type: 'hebrew_subtitle', inline: restoreSpaces(subtitle) });
        subtitle = [];
      }
      if (inline.length > 0) {
        elements.push(
          number === null
            ? { type: 'hebrew_subtitle', inline: restoreSpaces(inline) }
            : { type: 'verse', number, inline: restoreSpaces(inline) }
        );
      }
      inline = [];
      lineLevel = undefined;
    };

    for (const item of items) {
      if (typeof item !== 'string' && 'noteId' in item) {
        (subtitle.length > 0 ? subtitle : inline).push({ type: 'footnote_ref', noteId: item.noteId });
        continue;
      }

      if (typeof item !== 'string' && 'lineBreak' in item) {
        if (subtitle.length > 0) {
          flush();
        } else if (item.paragraph) {
          flush();
          elements.push({ type: 'line_break' });
        } else {
          inline.push({ type: 'inline_line_break' });
          lineLevel = undefined;
        }
        continue;
      }

      if (typeof item !== 'string' && 'heading' in item) {
        // A speaker label inside a verse (Song of Songs).
        flush();
        const heading = normalizeWhitespace(item.heading);
        if (heading) elements.push({ type: 'heading', level: 3, inline: [{ type: 'text', text: heading }] });
        continue;
      }

      const text = normalizeWhitespace(typeof item === 'string' ? item : item.text);
      if (!text) continue;

      if (typeof item !== 'string' && item.descriptive) {
        if (subtitle.length === 0) flush();
        subtitle.push({ type: 'text', text });
        continue;
      }
      if (subtitle.length > 0) flush();

      const poem = typeof item === 'string' ? 0 : item.poem ?? 0;
      // AO Lab only writes a break between two lines of the same level; a change of level
      // is a new line too.
      const startsLine = poem > 0 && lineLevel !== poem;
      if (startsLine && lineLevel !== undefined) inline.push({ type: 'inline_line_break' });
      lineLevel = poem;

      const wordsOfJesus = typeof item !== 'string' && item.wordsOfJesus === true;
      inline.push(
        poem > 0 || wordsOfJesus
          ? {
              type: 'formatted_text',
              text,
              ...(poem > 0 && { poem }),
              ...(wordsOfJesus && { wordsOfJesus: true }),
            }
          : { type: 'text', text }
      );
    }

    flush();
  };

  for (const block of content) {
    if (block.type === 'line_break') {
      elements.push({ type: 'line_break' });
    } else if (block.type === 'heading') {
      const text = normalizeWhitespace(block.content.map(String).join(' '));
      elements.push({ type: 'heading', level: 2, inline: [{ type: 'text', text }] });
    } else {
      toInline(block.content, block.type === 'verse' ? block.number : null);
    }
  }

  if (wordsOfJesus) markWordsOfJesus(elements, wordsOfJesus);
  return tidyElements(elements);
}

// MARK: - AO Lab Provider Class

export class AoLabBibleProvider implements BibleProvider {
  readonly name = 'aolab';
  readonly supportedTranslations = SUPPORTED_TRANSLATIONS;

  private async fetch<T>(path: string): Promise<T> {
    const url = `${AO_LAB_BASE_URL}${path}`;
    const response = await fetch(url, {
      headers: { Accept: 'application/json' },
      next: { revalidate: 3600 },
    });

    if (!response.ok) {
      const errorText = await response.text().catch(() => '');
      throw new BibleProviderError(
        `AO Lab Bible API request failed: ${response.status} ${errorText}`.trim(),
        response.status,
        this.name
      );
    }

    return (await response.json()) as T;
  }

  async getBooks(translation: string = DEFAULT_TRANSLATION): Promise<BibleBook[]> {
    const normalizedTranslation = normalizeTranslation(translation);
    const aoLabId = toAoLabTranslationId(normalizedTranslation);

    const ao = await this.fetch<AoLabBooksResponse>(
      `/api/${encodeURIComponent(aoLabId)}/books.json`
    );

    return ao.books.map((b) => ({
      id: b.id,
      name: b.name || b.commonName || b.title,
      abbreviation: b.id,
      testament: determineTestament(b.id),
      chapterCount: b.numberOfChapters,
      order: b.order,
    }));
  }

  async getChapters(
    bookId: string,
    translation: string = DEFAULT_TRANSLATION
  ): Promise<BibleChapter[]> {
    // AO Lab doesn't have a chapters endpoint, so we synthesize from books metadata
    const books = await this.getBooks(translation);
    const book = books.find((b) => b.id.toUpperCase() === bookId.toUpperCase());

    if (!book) {
      throw new BibleProviderError(`Unknown bookId: ${bookId}`, 400, this.name);
    }

    return Array.from({ length: book.chapterCount }, (_, idx) => {
      const number = idx + 1;
      return {
        id: `${book.id}.${number}`,
        bookId: book.id,
        number,
        reference: `${book.name} ${number}`,
      };
    });
  }

  async getChapterContent(
    chapterId: string,
    translation: string = DEFAULT_TRANSLATION
  ): Promise<BibleChapterContent> {
    const normalizedTranslation = normalizeTranslation(translation);

    const [bookIdRaw, chapterNumRaw] = chapterId.split('.');
    const bookId = bookIdRaw?.trim().toUpperCase();
    const chapterNum = Number.parseInt(chapterNumRaw || '', 10);

    if (!bookId || !Number.isFinite(chapterNum) || chapterNum <= 0) {
      throw new BibleProviderError(`Invalid chapterId: ${chapterId}`, 400, this.name);
    }

    const aoLabId = toAoLabTranslationId(normalizedTranslation);
    const ao = await this.fetch<AoLabChapterResponse>(
      `/api/${encodeURIComponent(aoLabId)}/${encodeURIComponent(bookId)}/${encodeURIComponent(String(chapterNum))}.json`
    );

    const chapter: BibleChapter = {
      id: `${bookId}.${chapterNum}`,
      bookId,
      number: chapterNum,
      reference: `${ao.book.name} ${chapterNum}`,
    };

    // Only the BSB's marks are incomplete; see markWordsOfJesus.
    const marks: Record<string, Record<string, WordsOfJesusMarks> | undefined> = bsbWordsOfJesus;
    const elements = aoLabContentToCanonical(
      ao.chapter.content,
      aoLabId === 'BSB' ? marks[bookId]?.[chapterNum] ?? {} : undefined
    );
    const footnotes: BibleFootnote[] = (ao.chapter.footnotes || []).map((f) => ({
      noteId: f.noteId,
      text: f.text,
      caller: f.caller,
      reference: f.reference,
    }));

    return {
      translation: normalizedTranslation,
      chapter,
      elements,
      footnotes,
    };
  }
}
