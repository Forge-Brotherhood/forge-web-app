import { BOOK_NAME_TO_CODE } from "@/lib/bible/bookCodes";
import type { ChurchItemRow } from "@/lib/church/chatChurch";

/**
 * A companion study (church-connector-plan.md §17.4): reading through a series alongside the church. The
 * reading is built in code, never by the model: the passages of the series' messages when at least two
 * are known, else the book the series is named for. Neither: no companion is offered.
 */

export const COMPANION_STARTS_WITHIN_DAYS = 10;
export const COMPANION_STARTED_WITHIN_DAYS = 7;

export type CompanionReading = { passages: string[] } | { books: string[] };
export type Companion = { itemId: string; title: string; reading: CompanionReading };

const day = (s: string | null) => (s ? s.slice(0, 10) : null);
const daysBetween = (from: string, to: string) => Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86_400_000);
const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** The book a series title names, as a book code: "Romans: The Gospel of God" is ROM. The longest name wins ("1 John" over "John"). */
export function bookNamedIn(title: string): string | null {
  const t = ` ${title.toLowerCase().replace(/[^a-z0-9 ]+/g, " ")} `;
  const hit = Object.keys(BOOK_NAME_TO_CODE)
    .filter((name) => new RegExp(` ${escape(name)} `).test(t))
    .sort((a, b) => b.length - a.length)[0];
  return hit ? BOOK_NAME_TO_CODE[hit] : null;
}

const messagesOf = (series: ChurchItemRow, items: ChurchItemRow[]) =>
  items.filter((it) => it.kind === "message" && it.series && it.series.toLowerCase() === series.title.toLowerCase());

/** The reading for a series, or null when it gives neither two known passages nor a book. */
export function companionReading(series: ChurchItemRow, items: ChurchItemRow[]): CompanionReading | null {
  const passages = [
    ...new Set(
      messagesOf(series, items)
        .filter((m) => m.passages.length)
        .sort((a, b) => (a.startsAt ?? "").localeCompare(b.startsAt ?? ""))
        .flatMap((m) => m.passages)
    ),
  ];
  if (passages.length >= 2) return { passages };
  const book = bookNamedIn(series.title);
  return book ? { books: [book] } : null;
}

/** When a series starts: its own date, else its first message's. */
export const seriesStart = (series: ChurchItemRow, items: ChurchItemRow[]): string | null =>
  day(series.startsAt) ??
  messagesOf(series, items)
    .map((m) => day(m.startsAt))
    .filter((d): d is string => Boolean(d))
    .sort()[0] ??
  null;

/**
 * The series a companion may be offered for today: starting within 10 days or started in the last 7, with
 * a reading, and never offered before (`offered`: series ids any ledger entry offered as a companion).
 */
export function companionsFor(items: ChurchItemRow[], today: string, offered: Set<string>): Companion[] {
  return items.flatMap((series) => {
    if (series.kind !== "series" || offered.has(series.id)) return [];
    const start = seriesStart(series, items);
    if (!start) return [];
    const offset = daysBetween(today, start);
    if (offset > COMPANION_STARTS_WITHIN_DAYS || offset < -COMPANION_STARTED_WITHIN_DAYS) return [];
    const reading = companionReading(series, items);
    return reading ? [{ itemId: series.id, title: series.title, reading }] : [];
  });
}
