/**
 * API.Bible Provider
 *
 * Implementation for api.bible (rest.api.bible).
 * Requires API_BIBLE_KEY environment variable.
 */

import {
  DEFAULT_TRANSLATION,
  type BibleBook,
  type BibleChapter,
  type BibleChapterContent,
  type BibleContentElement,
  type BibleInline,
} from '@/core/models/bibleModels';
import { type BibleProvider, BibleProviderError } from './types';
import { tidyElements } from './tidyElements';
import {
  API_BIBLE_TRANSLATION_IDS,
  SUPPORTED_TRANSLATIONS,
  type SupportedTranslation,
} from './translationMaps';

const API_BIBLE_BASE_URL = 'https://rest.api.bible/v1';

// MARK: - API.Bible Response Types

interface ApiBibleBookResponse {
  data: Array<{
    id: string; // e.g., "GEN"
    bibleId: string;
    abbreviation: string;
    name: string;
    nameLong: string;
  }>;
}

interface ApiBibleChapterListResponse {
  data: Array<{
    id: string; // e.g., "GEN.1"
    bibleId: string;
    bookId: string;
    number: string;
    reference: string;
  }>;
}

interface ApiBibleChapterContentResponse {
  data: {
    id: string;
    bibleId: string;
    bookId: string;
    number: string;
    reference: string;
    content: ApiBibleContentItem[];
    verseCount: number;
    next?: { id: string; bookId: string; number: string };
    previous?: { id: string; bookId: string; number: string };
  };
  meta: {
    fums: string;
    fumsId: string;
    fumsJsInclude: string;
    fumsJs: string;
    fumsNoScript: string;
  };
}

// API.Bible JSON content structure (when using content-type=json).
// Tags are `para`, `verse`, `char` and a few rarer ones (tables); `attrs.style` is the USFM marker.
export type ApiBibleContentItem =
  | { type: 'tag'; name: string; attrs?: { style?: string; number?: string }; items?: ApiBibleContentItem[] }
  | { type: 'text'; text: string };

// MARK: - Helper Functions

function normalizeTranslation(translation: string): string {
  const normalized = translation.trim().toUpperCase();
  return normalized || DEFAULT_TRANSLATION;
}

function toApiBibleId(translation: string): string {
  const normalized = normalizeTranslation(translation) as SupportedTranslation;
  return API_BIBLE_TRANSLATION_IDS[normalized] ?? API_BIBLE_TRANSLATION_IDS[DEFAULT_TRANSLATION as SupportedTranslation];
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

// MARK: - Content Transformation

type ParagraphKind =
  | { kind: 'heading'; level: number }
  | { kind: 'subtitle' }
  | { kind: 'blank' }
  | { kind: 'skip' }
  | { kind: 'lines'; level: number }
  | { kind: 'prose' };

/** What a USFM paragraph marker means for layout. */
function paragraphKind(style: string): ParagraphKind {
  // Section headings, speaker labels (Song of Songs) and acrostic letters (Psalm 119).
  if (/^(ms|s)\d?$/.test(style)) return { kind: 'heading', level: /^s[2-9]$/.test(style) ? 3 : 2 };
  if (style === 'sp' || style === 'qa') return { kind: 'heading', level: 3 };
  // Psalm titles and closing notes.
  if (style === 'd' || style === 'qd') return { kind: 'subtitle' };
  if (style === 'b' || /^sd\d?$/.test(style)) return { kind: 'blank' };
  // Parallel-passage references and book titles are not Scripture text.
  if (/^(r|mr|sr|mt|mte|cl|cd|cp)\d?$/.test(style)) return { kind: 'skip' };
  // Poetry and list items: each paragraph is one line, indented by its level.
  const lines = style.match(/^(?:q|qm|qr|qc|li|lim)(\d)?$/);
  if (lines) return { kind: 'lines', level: lines[1] ? Number(lines[1]) : 1 };
  return { kind: 'prose' };
}

/**
 * Transform API.Bible JSON content to canonical BibleContentElement array.
 */
export function apiBibleContentToCanonical(content: ApiBibleContentItem[]): BibleContentElement[] {
  const elements: BibleContentElement[] = [];
  let verse = 0;
  let inline: BibleInline[] = [];

  const flushVerse = () => {
    if (inline.length > 0) elements.push({ type: 'verse', number: verse, inline });
    inline = [];
  };

  type Marks = { poem?: number; wordsOfJesus?: boolean; divineName?: boolean };

  /** Text of `items` with its marks. A verse tag closes the verse in progress and starts the next. */
  const collect = (items: ApiBibleContentItem[], marks: Marks, onText: (item: BibleInline) => void) => {
    for (const item of items) {
      if (item.type === 'text') {
        // "Lord" in small capitals in print: the divine name.
        const text = marks.divineName ? item.text.toUpperCase() : item.text;
        onText(
          marks.poem || marks.wordsOfJesus
            ? {
                type: 'formatted_text',
                text,
                ...(marks.poem && { poem: marks.poem }),
                ...(marks.wordsOfJesus && { wordsOfJesus: true }),
              }
            : { type: 'text', text }
        );
      } else if (item.name === 'verse') {
        // Its only child is the printed verse number.
        flushVerse();
        verse = Number.parseInt(item.attrs?.number ?? '', 10) || 0;
      } else {
        const style = item.name === 'char' ? item.attrs?.style : undefined;
        collect(
          item.items ?? [],
          {
            ...marks,
            ...(style === 'wj' && { wordsOfJesus: true }),
            ...(style === 'nd' && { divineName: true }),
          },
          onText
        );
      }
    }
  };

  for (const item of content) {
    const style = item.type === 'tag' && item.name === 'para' ? item.attrs?.style ?? 'p' : 'p';
    const para = paragraphKind(style);
    const items = item.type === 'tag' && item.name === 'para' ? item.items ?? [] : [item];

    if (para.kind === 'skip') continue;

    if (para.kind === 'blank') {
      flushVerse();
      elements.push({ type: 'line_break' });
      continue;
    }

    if (para.kind === 'heading' || para.kind === 'subtitle') {
      flushVerse();
      const own: BibleInline[] = [];
      collect(items, {}, (text) => own.push(text));
      elements.push(
        para.kind === 'heading'
          ? { type: 'heading', level: para.level, inline: own }
          : { type: 'hebrew_subtitle', inline: own }
      );
      continue;
    }

    if (para.kind === 'prose') {
      // A new paragraph. A verse that runs on into it continues as a second element.
      flushVerse();
      elements.push({ type: 'line_break' });
      collect(items, {}, (text) => {
        if (verse > 0) inline.push(text);
      });
      continue;
    }

    // One line of poetry: a new line within its verse.
    if (inline.length > 0) inline.push({ type: 'inline_line_break' });
    collect(items, { poem: para.level }, (text) => {
      if (verse > 0) inline.push(text);
    });
  }

  flushVerse();
  return tidyElements(elements);
}

// MARK: - API.Bible Provider Class

export class ApiBibleProvider implements BibleProvider {
  readonly name = 'apibible';
  readonly supportedTranslations = SUPPORTED_TRANSLATIONS;

  private getApiKey(): string {
    const apiKey = process.env.API_BIBLE_KEY;
    if (!apiKey) {
      throw new BibleProviderError(
        'API_BIBLE_KEY environment variable is required for api.bible provider',
        500,
        this.name
      );
    }
    return apiKey;
  }

  private async fetch<T>(path: string): Promise<T> {
    const url = `${API_BIBLE_BASE_URL}${path}`;
    const response = await fetch(url, {
      headers: {
        Accept: 'application/json',
        'api-key': this.getApiKey(),
      },
      next: { revalidate: 3600 },
    });

    if (!response.ok) {
      const errorText = await response.text().catch(() => '');
      throw new BibleProviderError(
        `api.bible request failed: ${response.status} ${errorText}`.trim(),
        response.status,
        this.name
      );
    }

    return (await response.json()) as T;
  }

  async getBooks(translation: string = DEFAULT_TRANSLATION): Promise<BibleBook[]> {
    const bibleId = toApiBibleId(translation);
    const response = await this.fetch<ApiBibleBookResponse>(
      `/bibles/${encodeURIComponent(bibleId)}/books`
    );

    return response.data.map((book, index) => ({
      id: book.id,
      name: book.name,
      abbreviation: book.abbreviation || book.id,
      testament: determineTestament(book.id),
      chapterCount: 0, // Will be populated when chapters are fetched
      order: index + 1,
    }));
  }

  async getChapters(
    bookId: string,
    translation: string = DEFAULT_TRANSLATION
  ): Promise<BibleChapter[]> {
    const bibleId = toApiBibleId(translation);
    const normalizedBookId = bookId.toUpperCase();

    const response = await this.fetch<ApiBibleChapterListResponse>(
      `/bibles/${encodeURIComponent(bibleId)}/books/${encodeURIComponent(normalizedBookId)}/chapters`
    );

    // Filter out intro chapters (like "GEN.intro")
    return response.data
      .filter((ch) => !ch.id.includes('.intro'))
      .map((ch) => ({
        id: ch.id,
        bookId: ch.bookId,
        number: parseInt(ch.number, 10),
        reference: ch.reference,
      }));
  }

  async getChapterContent(
    chapterId: string,
    translation: string = DEFAULT_TRANSLATION
  ): Promise<BibleChapterContent> {
    const normalizedTranslation = normalizeTranslation(translation);
    const bibleId = toApiBibleId(normalizedTranslation);

    // Validate chapterId format
    const [bookIdRaw, chapterNumRaw] = chapterId.split('.');
    const bookId = bookIdRaw?.trim().toUpperCase();
    const chapterNum = Number.parseInt(chapterNumRaw || '', 10);

    if (!bookId || !Number.isFinite(chapterNum) || chapterNum <= 0) {
      throw new BibleProviderError(`Invalid chapterId: ${chapterId}`, 400, this.name);
    }

    const normalizedChapterId = `${bookId}.${chapterNum}`;

    // Request JSON content format
    const response = await this.fetch<ApiBibleChapterContentResponse>(
      `/bibles/${encodeURIComponent(bibleId)}/chapters/${encodeURIComponent(normalizedChapterId)}?content-type=json&include-notes=false&include-titles=true&include-chapter-numbers=false&include-verse-numbers=true&include-verse-spans=false`
    );

    const elements = apiBibleContentToCanonical(response.data.content);

    const chapter: BibleChapter = {
      id: normalizedChapterId,
      bookId,
      number: chapterNum,
      reference: response.data.reference,
    };

    return {
      translation: normalizedTranslation,
      chapter,
      elements,
      // Requested with include-notes=false.
      footnotes: [],
    };
  }
}
