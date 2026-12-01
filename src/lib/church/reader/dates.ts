// Date forms recognised by the block check (blocks.ts): "November 30", "Nov. 30th", "30 November",
// "30. November", "30 de noviembre", "11/30", "11/30/26", "30/11/2026", "2026-11-30", "Nov 29-30"
// (second day of a range). The withYear patterns also require the year.

const MONTHS = [
  "january jan janvier januar enero janeiro", "february feb febr février fevrier februar febrero fevereiro",
  "march mar mars märz marz marzo março marco", "april apr avril abril", "may mai mayo maio",
  "june jun juin juni junio junho", "july jul juillet juli julio julho", "august aug août aout agosto",
  "september sep sept septembre septiembre setiembre setembro", "october oct octobre oktober octubre outubro",
  "november nov novembre noviembre novembro", "december dec décembre decembre dezember diciembre dezembro",
];
const ORD = "(?:st|nd|rd|th|er|º|°)?";

export type DatePatterns = { year: string; plain: RegExp[]; withYear: RegExp[] };

export function datePatterns(iso: string): DatePatterns | null {
  const m = iso.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!m) return null;
  const year = m[1];
  const month = Number(m[2]);
  const day = Number(m[3]);
  if (month < 1 || month > 12 || day < 1 || day > 31) return null;
  const names = MONTHS[month - 1].split(" ").join("|");
  const D = `0?${day}`;
  const M = `0?${month}`;
  const Y = `(?:${year}|'?${year.slice(2)})`;
  const plain = [
    `\\b(?:${names})\\.?,?\\s*${D}${ORD}(?!\\d)`,
    `\\b(?:${names})\\.?\\s*\\d{1,2}${ORD}\\s*(?:-|–|—|&|and|to|through|thru)\\s*${D}${ORD}(?!\\d)`,
    `(?<!\\d)${D}${ORD}\\.?\\s*(?:of\\s+|de\\s+)?(?:${names})(?![a-zà-ÿ])`,
    `(?<![\\d/.])${M}[/.]${D}(?:[/.](?:\\d{4}|\\d{2}))?(?![\\d/])`,
    `(?<![\\d/.])${D}[/.]${M}(?:[/.](?:\\d{4}|\\d{2}))?(?![\\d/])`,
    `\\b${m[1]}-${m[2]}-${m[3]}\\b`,
  ];
  const withYear = [
    `\\b(?:${names})\\.?,?\\s*${D}${ORD},?\\s*${Y}(?!\\d)`,
    `(?<!\\d)${D}${ORD}\\.?\\s*(?:of\\s+|de\\s+)?(?:${names})\\.?,?\\s*(?:de\\s+)?${Y}(?!\\d)`,
    `(?<![\\d/.])${M}[/.]${D}[/.]${Y}(?![\\d/])`,
    `(?<![\\d/.])${D}[/.]${M}[/.]${Y}(?![\\d/])`,
    `\\b${m[1]}-${m[2]}-${m[3]}\\b`,
  ];
  return { year, plain: plain.map((p) => new RegExp(p, "iu")), withYear: withYear.map((p) => new RegExp(p, "iu")) };
}

const DAY_MS = 86_400_000;

/**
 * The day and month are known but no year is stated near the item. A message: this year if not after
 * today, else last year. Anything else: this year if that date has not passed; next year only within
 * 120 days of today; otherwise null, because it is past.
 */
export function resolveYear(iso: string, kind: string, today: string): string | null {
  const m = String(iso).match(/^\d{4}-(\d{2})-(\d{2})(.*)$/);
  if (!m) return null;
  const year = Number(today.slice(0, 4));
  const at = (y: number) => `${y}-${m[1]}-${m[2]}`;
  if (kind === "message") return (at(year) <= today ? at(year) : at(year - 1)) + m[3];
  if (at(year) >= today) return at(year) + m[3];
  const next = at(year + 1);
  return (Date.parse(next) - Date.parse(today)) / DAY_MS <= 120 ? next + m[3] : null;
}
