import type { Companion } from "@/lib/church/companion";

/**
 * The card of a companion study: a goal proposal to read through the series, its reading built in code
 * (church-connector-plan.md §17.4), with the series as its occasion. Accepting it makes a Finish goal
 * that keeps `occasion.itemId`.
 */
export const companionCard = (c: Companion, churchName: string) => ({
  kind: "goal_proposal" as const,
  title: `Read through ${c.title}`.slice(0, 120),
  shape: "finish",
  category: "reading",
  how: `Read the passages of the series alongside ${churchName}.`.slice(0, 200),
  reading: c.reading,
  occasion: { itemId: c.itemId },
});
