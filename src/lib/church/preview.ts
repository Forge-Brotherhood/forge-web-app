import type { FoundPlace } from "@/lib/chat/tools/churchTools";
import { isCurrent, type ChurchItemRow } from "@/lib/church/chatChurch";
import { previewRead, type ReaderDeps } from "@/lib/church/reader/readChurch";

/**
 * `preview_church` (church-connector-plan.md §18.4): what a church says about itself, for someone thinking
 * of visiting. A reading from the last 7 days is used when the church is already known; otherwise its
 * public website is read once, briefly. Nothing is stored either way, and nothing records who asked.
 */

export const PREVIEW_FRESH_MS = 7 * 86_400_000;
export const PREVIEW_TIME_LIMIT_MS = 45_000;

export type KnownChurch = { name: string; status: string; lastReadAt: Date | null; about: unknown; items: ChurchItemRow[] };
export type PreviewDeps = ReaderDeps & {
  /** A church already in the table, by Places id or website host. Never creates one. */
  findKnown: (placeId: string, host: string | null) => Promise<KnownChurch | null>;
  timeLimitMs?: number;
};

type PreviewItem = { kind: string; title: string; startsAt?: string; summary?: string };
const shown = (it: Pick<ChurchItemRow, "kind" | "title" | "startsAt" | "summary">): PreviewItem => ({
  kind: it.kind,
  title: it.title,
  ...(it.startsAt ? { startsAt: it.startsAt } : {}),
  ...(it.summary ? { summary: it.summary } : {}),
});

export async function previewChurch(place: FoundPlace | undefined, deps: PreviewDeps): Promise<string> {
  if (!place) return JSON.stringify({ ok: false, reason: "unknown_place" });
  // The website came through find_church's checks (a public http(s) address); its host finds a known church.
  const host = place.website ? new URL(place.website).hostname.replace(/^www\./, "") : null;
  const known = await deps.findKnown(place.placeId, host);
  const now = deps.now();
  const today = now.toISOString().slice(0, 10);
  if (known && known.status === "active" && known.lastReadAt && now.getTime() - known.lastReadAt.getTime() < PREVIEW_FRESH_MS) {
    const about = (known.about ?? {}) as { serviceTimes?: string[]; summary?: string; tradition?: string | null };
    return JSON.stringify({
      ok: true,
      name: known.name,
      from: "its public website, read recently",
      serviceTimes: about.serviceTimes ?? [],
      about: about.summary ?? "",
      ...(about.tradition ? { tradition: about.tradition } : {}),
      items: known.items.filter((it) => isCurrent(it, today)).slice(0, 5).map(shown),
    });
  }
  if (!place.website) return JSON.stringify({ ok: false, reason: "no_website" });
  const limit = new Promise<"too_slow">((resolve) => setTimeout(() => resolve("too_slow"), deps.timeLimitMs ?? PREVIEW_TIME_LIMIT_MS).unref?.());
  const read = await Promise.race([previewRead({ id: place.placeId, name: place.name, website: place.website, city: place.city ?? null }, deps), limit]);
  if (read === "too_slow") return JSON.stringify({ ok: false, reason: "too_slow" });
  if (read.refused) return JSON.stringify({ ok: false, reason: "cannot_read_site" });
  return JSON.stringify({
    ok: true,
    name: place.name,
    from: "its public website",
    serviceTimes: read.about.serviceTimes,
    about: read.about.summary,
    ...(read.about.tradition ? { tradition: read.about.tradition } : {}),
    items: read.items.map(shown),
  });
}
