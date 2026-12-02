import { townOf } from "./check";
import { BudgetStop, callModel, errorNote, textLines, type Knowledge, type Source } from "./context";
import { NOTES_MODEL } from "./model";
import { notesSystem } from "./prompts";

/**
 * The notes step (church-knowledge-phase1-plan.md §2): each page read becomes plain notes on the small
 * model, short pages in batches, 6 calls at a time. Only pages without notes are sent (a page whose
 * text is unchanged keeps the notes it has).
 */

const SHORT_PAGE = 3000;
const NOTES_BATCH = 8;
const PARALLEL = 6;

/**
 * A directory entry page is a template: its lines shared with the home page (menus, the footer's office
 * address and contacts) are not the entry's, so the notes see only its own lines.
 */
export const noteText = (k: Knowledge, s: Source) => (s.entryOf ? textLines(s.text).filter((l) => !k.chrome.has(l)).join("\n") : s.text);

export function notesBatches(sources: Source[]): Source[][] {
  const batches: Source[][] = [];
  let batch: Source[] = [];
  for (const s of sources.filter((x) => x.notes == null)) {
    if (s.text.length >= SHORT_PAGE) {
      batches.push([s]);
      continue;
    }
    batch.push(s);
    if (batch.length === NOTES_BATCH) {
      batches.push(batch);
      batch = [];
    }
  }
  if (batch.length) batches.push(batch);
  return batches;
}

export async function takeNotes(k: Knowledge, sources: Source[] = k.sources) {
  await pool(notesBatches(sources), PARALLEL, async (b) => {
    try {
      const res = await callModel(k, "notes", {
        model: NOTES_MODEL,
        effort: "low",
        instructions: notesSystem(k.today),
        maxOutput: 16_000,
        input: [
          `Church: ${k.church.name}, ${townOf(k.church)}, ${k.church.region ?? ""}`,
          ...b.map((s) => `Page ${s.ref} (${s.kind === "outside" ? "outside page" : "church page"}, read as ${s.role}): ${s.url}\n<<<PAGE ${s.ref}\n${noteText(k, s)}\nPAGE ${s.ref}>>>`),
        ].join("\n\n"),
      });
      const got = new Map((Array.isArray(res.json?.notes) ? res.json.notes : []).map((n: any) => [String(n?.id), typeof n?.notes === "string" ? n.notes.trim() : ""]));
      for (const s of b) s.notes = (got.get(s.ref) as string | undefined) ?? "";
    } catch (e) {
      if (e instanceof BudgetStop) return;
      k.errors.push(errorNote(`notes ${b.map((s) => s.ref).join(",")}`, e));
    }
  });
}

export async function pool<T>(items: T[], n: number, fn: (item: T) => Promise<void>) {
  let i = 0;
  await Promise.all(
    Array.from({ length: Math.min(n, items.length) }, async () => {
      while (i < items.length) await fn(items[i++]);
    })
  );
}
