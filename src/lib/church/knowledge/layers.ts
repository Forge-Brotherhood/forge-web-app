import type { Role } from "./context";

/**
 * Refresh by layer (church-knowledge-phase1-plan.md §5): each layer re-reads the pages it knows, at
 * its own pace, and rewrites only its own sections.
 */

export type Layer = "teaching" | "ways" | "foundations";

const DAY = 86_400_000;

export const LAYERS: Record<Layer, { roles: Role[]; directories: "ways" | "events" | null; sections: string[] }> = {
  teaching: { roles: ["teaching", "events"], directories: "events", sections: ["teaching", "whats-on"] },
  ways: { roles: ["ways"], directories: "ways", sections: ["ways-to-belong"] },
  foundations: { roles: ["home", "about", "beliefs", "gathering", "campus", "next-steps", "other-useful"], directories: null, sections: ["gathering", "what-they-believe", "leadership", "next-steps", "other", "who-they-are"] },
};

/** How long after its last run a layer is due again: teaching daily (12 hours on Sunday and Monday), ways weekly, foundations monthly. */
export function layerInterval(layer: Layer, now: Date): number {
  if (layer === "teaching") return now.getUTCDay() === 0 || now.getUTCDay() === 1 ? DAY / 2 : DAY;
  return layer === "ways" ? 7 * DAY : 30 * DAY;
}

/** The layer a page belongs to: a directory's listing by what it lists, every other page by its role. */
export function layerOf(s: { role: string; of?: string | null }): Layer | null {
  if (s.role === "directory") return s.of === "events" ? "teaching" : "ways";
  return (Object.keys(LAYERS) as Layer[]).find((l) => LAYERS[l].roles.includes(s.role as Role)) ?? null;
}

/**
 * The most overdue layer of a church and by how long, or null. `last` holds when each layer last ran
 * (any outcome, so a failing layer waits its interval too); a layer that never ran counts from the
 * first read.
 */
export function dueLayer(now: Date, firstReadAt: Date, last: Partial<Record<Layer, Date>>): { layer: Layer; overMs: number } | null {
  let due: { layer: Layer; overMs: number } | null = null;
  for (const layer of Object.keys(LAYERS) as Layer[]) {
    const overMs = now.getTime() - (last[layer] ?? firstReadAt).getTime() - layerInterval(layer, now);
    if (overMs >= 0 && (!due || overMs > due.overMs)) due = { layer, overMs };
  }
  return due;
}
