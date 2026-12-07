import { createHash } from "crypto";

/**
 * A town search's finds made into store rows, cleaned as the heartbeat lab cleans them
 * (scripts/heartbeat-lab/core.ts `gatherCommunity`): no inline citations in the text, no tracking
 * parameters in the source address, and nothing whose date has passed.
 */

export const FIND_KEYS = ["kind", "title", "when", "starts", "ends", "where", "what", "cost", "ahead", "url"] as const;
export type Find = Record<(typeof FIND_KEYS)[number], string>;

export type TownItemRow = {
  id: string;
  kind: "event" | "serve" | "place";
  title: string;
  whenText: string;
  startsAt: string | null;
  endsAt: string | null;
  place: string;
  what: string;
  cost: string;
  ahead: string;
  url: string;
  foundAt: Date;
  expiresAt: Date;
};

const KINDS = new Set(["event", "serve", "place"]);
const MAX_ITEMS = 40;
const DAY_MS = 86_400_000;
// A dated find lasts to the middle of the day after its last day in UTC, so it is not dropped while it is
// still on anywhere; an undated one is trusted for two weeks, by when the next gather has replaced it.
const DATED_GRACE_MS = 36 * 3_600_000;
const UNDATED_MS = 14 * DAY_MS;
const TRACKING = /^(utm_\w+|fbclid|gclid|dclid|msclkid|mc_cid|mc_eid|_ga|_gl|ref_src)$/i;

/** One line of plain text: citations in brackets and Markdown links taken out, no closing full stop. */
export const flat = (text: string) =>
  String(text ?? "")
    .replace(/\s*\(\[[^\]]*\]\([^)]*\)\)/g, "")
    .replace(/\[([^\]]*)\]\((?:https?:)?[^)]*\)/g, "$1")
    .replace(/\s+/g, " ")
    .trim()
    .replace(/[.]$/, "");

/** The address without tracking parameters or a text fragment; null when it is not a web address. */
export function cleanUrl(raw: string): string | null {
  let u: URL;
  try {
    u = new URL(String(raw ?? "").trim());
  } catch {
    return null;
  }
  if (!/^https?:$/.test(u.protocol) || u.username || u.password) return null;
  for (const name of [...u.searchParams.keys()]) if (TRACKING.test(name)) u.searchParams.delete(name);
  if (u.hash.startsWith("#:~:")) u.hash = "";
  return u.href.replace(/\?$/, "");
}

const isDay = (s: string) => /^\d{4}-\d{2}-\d{2}$/.test(s) && Number.isFinite(Date.parse(`${s}T00:00:00Z`));

/** When a find stops being worth showing. */
export function expiresAt(startsAt: string | null, endsAt: string | null, foundAt: Date): Date {
  const last = endsAt ?? startsAt;
  return last ? new Date(Date.parse(`${last}T00:00:00Z`) + DATED_GRACE_MS) : new Date(foundAt.getTime() + UNDATED_MS);
}

/** Store rows from the model's finds: unusable ones and past ones dropped, one row per find. */
export function cleanFinds(finds: unknown, townId: string, now: Date): TownItemRow[] {
  const rows = new Map<string, TownItemRow>();
  for (const raw of Array.isArray(finds) ? finds : []) {
    const f = (raw ?? {}) as Partial<Find>;
    const kind = String(f.kind ?? "").trim().toLowerCase();
    const title = flat(f.title ?? "");
    const url = cleanUrl(f.url ?? "");
    if (!KINDS.has(kind) || !title || !url) continue;
    const whenText = flat(f.when ?? "");
    const startsAt = isDay(String(f.starts ?? "").trim()) ? String(f.starts).trim() : null;
    let endsAt = isDay(String(f.ends ?? "").trim()) ? String(f.ends).trim() : null;
    if (endsAt && startsAt && endsAt < startsAt) endsAt = null;
    const expires = expiresAt(startsAt, endsAt, now);
    if (expires.getTime() <= now.getTime()) continue;
    const id = createHash("sha1").update(`${townId}|${kind}|${title.toLowerCase()}|${whenText.toLowerCase()}`).digest("hex").slice(0, 24);
    if (rows.has(id)) continue;
    rows.set(id, {
      id,
      kind: kind as TownItemRow["kind"],
      title,
      whenText,
      startsAt,
      endsAt,
      place: flat(f.where ?? ""),
      what: flat(f.what ?? ""),
      cost: flat(f.cost ?? ""),
      ahead: flat(f.ahead ?? ""),
      url,
      foundAt: now,
      expiresAt: expires,
    });
  }
  return [...rows.values()].slice(0, MAX_ITEMS);
}
