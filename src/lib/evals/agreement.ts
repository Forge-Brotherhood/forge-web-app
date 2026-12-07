import type { GuideItem } from "@/lib/evals/guide/rubric";
import { RUBRIC_QUESTIONS } from "@/lib/evals/guide/rubric";

/**
 * How often the grader agrees with a person on the same item (heartbeat-agent-plan.md §10, layer 3).
 * A rating of 4 or 5 says the item is good and 1 or 2 that it is not; a 3 says neither and is left
 * out. The grader's word is whether the item passed the rubric. Once they mostly agree, the person
 * reviews only the disagreements.
 */

export type RatingRow = { resultId: string; kind: string; itemKey: string | null; score: number | null };
export type ResultItems = { id: string; items: unknown };

export type Disagreement = { resultId: string; itemKey: string; score: number; graderPass: boolean };
export type Agreement = { compared: number; agreed: number; rate: number | null; disagreements: Disagreement[] };

const itemsOf = (r: ResultItems): GuideItem[] => (Array.isArray(r.items) ? (r.items as GuideItem[]) : []);

export function agreement(results: ResultItems[], ratings: RatingRow[]): Agreement {
  const byKey = new Map(results.flatMap((r) => itemsOf(r).map((item) => [`${r.id}|${item.key}`, item] as const)));
  let compared = 0;
  let agreed = 0;
  const disagreements: Disagreement[] = [];
  for (const rating of ratings) {
    if (rating.kind !== "rating" || !rating.itemKey || rating.score === null || rating.score === 3) continue;
    const item = byKey.get(`${rating.resultId}|${rating.itemKey}`);
    if (!item || item.graderPass === null || item.graderPass === undefined) continue;
    compared++;
    if (rating.score >= 4 === item.graderPass) agreed++;
    else disagreements.push({ resultId: rating.resultId, itemKey: rating.itemKey, score: rating.score, graderPass: item.graderPass });
  }
  return { compared, agreed, rate: compared ? agreed / compared : null, disagreements };
}

export type QuestionTally = { id: string; yes: number; asked: number };

/** For each rubric question, how many graded items it was asked of (not null) and how many said yes. */
export function questionTallies(results: ResultItems[]): QuestionTally[] {
  const answers = results.flatMap((r) => itemsOf(r)).flatMap((item) => item.answers ?? []);
  return RUBRIC_QUESTIONS.map(({ id }) => {
    const asked = answers.filter((a) => a.id === id && a.yes !== null);
    return { id, yes: asked.filter((a) => a.yes).length, asked: asked.length };
  });
}

/** Failures of each named code check, across results' run checks and item checks. */
export function checkFailures(results: Array<ResultItems & { checks: unknown }>): Record<string, number> {
  const out: Record<string, number> = {};
  for (const r of results) {
    const checks = [...(Array.isArray(r.checks) ? r.checks : []), ...itemsOf(r).flatMap((i) => i.checks)] as Array<{ name: string; pass: boolean }>;
    for (const c of checks) if (!c.pass) out[c.name] = (out[c.name] ?? 0) + 1;
  }
  return out;
}

/** Two runs' rubric answers and code check failures side by side. */
export function compareItems(before: Array<ResultItems & { checks: unknown }>, after: Array<ResultItems & { checks: unknown }>) {
  const [qb, qa] = [questionTallies(before), questionTallies(after)];
  const [fb, fa] = [checkFailures(before), checkFailures(after)];
  return {
    questions: qb.map((b, i) => ({ id: b.id, before: b, after: qa[i] })),
    checks: [...new Set([...Object.keys(fb), ...Object.keys(fa)])].sort().map((name) => ({ name, before: fb[name] ?? 0, after: fa[name] ?? 0 })),
  };
}
