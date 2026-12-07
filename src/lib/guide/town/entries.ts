import { isCurrent, passagesInWords, type ChurchItemRow } from "@/lib/church/chatChurch";
import { flat as flatFind, type TownItemRow } from "./clean";

/**
 * What is around a church as entry lines: `[church:…]` lines as the heartbeat lab's import writes them
 * (scripts/heartbeat-lab/import.ts `renderChurch`), and `[town:evt-…]`, `[town:serve-…]`,
 * `[town:place-…]` lines from the town store, worded as the lab's community entries.
 */

/** As `src/lib/guide/agent/entries.ts` (heartbeat-agent-contract.md §14) defines it. */
export type Entry = { id: string; line: string };

/** An entry with the store row it came from ("town:<id>" or "church:<id>") and its source address. */
export type AroundEntry = Entry & { ref?: string; url?: string | null };

export type AroundChurch = { id: string; name: string; city: string | null; host: string | null; website: string | null; items: ChurchItemRow[] };
export type AroundTown = { name: string; region: string; country: string; lastGatheredAt: Date | null };

const flat = (text: unknown) => String(text ?? "").replace(/\s+/g, " ").trim();
const short = (id: string) => id.replace(/[^A-Za-z0-9]/g, "").slice(0, 8).toLowerCase();
const TOWN_TAGS: Record<string, string> = { event: "evt", serve: "serve", place: "place" };

/**
 * The church's lines. `info` is the first line's words, e.g. "Their church is Grace Chapel, in Springfield.";
 * `infoTag` tells several churches' first lines apart.
 */
export function churchEntries(church: AroundChurch, today: string, info: string, infoTag = "info"): AroundEntry[] {
  const lines: AroundEntry[] = [{ id: `church:${infoTag}`, line: `[church:${infoTag}] ${info}`, url: church.website }];
  const when = (item: ChurchItemRow) => [item.startsAt, item.endsAt && item.endsAt !== item.startsAt ? item.endsAt : null].filter(Boolean).join(" to ").replace(/T/g, " at ");
  for (const item of church.items) {
    if (item.kind !== "info" && !isCurrent(item, today)) continue;
    const tag = short(item.id);
    const summary = item.summary ? ` ${flat(item.summary)}` : "";
    const date = when(item) ? `, ${when(item)}` : "";
    let id: string;
    let text: string;
    if (item.kind === "series") [id, text] = [`series-${tag}`, `Series "${flat(item.title)}"${date}.${summary}`];
    else if (item.kind === "message") {
      const passages = item.passages.length ? `, on ${passagesInWords(item.passages).join("; ")}` : "";
      [id, text] = [`msg-${tag}`, `Message${date}: "${flat(item.title)}"${passages}${item.series ? `, in the series "${flat(item.series)}"` : ""}.${summary}`];
    } else if (item.kind === "event") [id, text] = [`evt-${tag}`, `Event: ${flat(item.title)}${date}.${summary}`];
    else if (item.kind === "way") [id, text] = [`way-${tag}`, `Way to get involved: ${flat(item.title)}.${summary}`];
    else [id, text] = [`${flat(item.kind)}-${tag}`, `${flat(item.title)}.${summary}`];
    lines.push({ id: `church:${id}`, line: `[church:${id}] ${text}`, ref: `church:${item.id}`, url: item.url });
  }
  return lines;
}

/** The town's lines, after one saying where they came from. Empty when the town has no current finds. */
export function townEntries(town: AroundTown, items: TownItemRow[], now: Date): AroundEntry[] {
  const current = items.filter((it) => it.expiresAt.getTime() > now.getTime());
  if (!current.length) return [];
  const place = [town.name, town.region].filter(Boolean).join(", ");
  const on = (town.lastGatheredAt ?? current[0].foundAt).toISOString().slice(0, 10);
  const part = (label: string, text: string) => (flatFind(text) ? `${label}: ${flatFind(text)}` : "");
  return [
    { id: "town:area", line: `[town:area] What follows was found by searching the web for what is on in and around ${place}, on ${on}. Each entry gives its source; details may have changed since.` },
    ...current.map((it) => {
      const id = `${TOWN_TAGS[it.kind]}-${it.id.slice(0, 8)}`;
      const parts = [`"${flatFind(it.title)}"`, part("When", it.whenText), part("Where", it.place), flatFind(it.what), part("Cost", it.cost), part("To do ahead", it.ahead)];
      return { id: `town:${id}`, line: `[town:${id}] ${parts.filter(Boolean).join(". ")}. Source: ${it.url}`, ref: `town:${it.id}`, url: it.url };
    }),
  ];
}

/** A person's church and its town's finds as entries: the church's lines first. */
export function aroundOf(loaded: { church: AroundChurch; town: AroundTown | null; items: TownItemRow[] }, now: Date): Entry[] {
  const { church, town, items } = loaded;
  const lines = [...churchEntries(church, now.toISOString().slice(0, 10), `Their church is ${church.name}${church.city ? `, in ${church.city}` : ""}.`), ...(town ? townEntries(town, items, now) : [])];
  return lines.map(({ id, line }) => ({ id, line }));
}
