import type { CaseRun, Grade } from "@/lib/evals/types";
import { urlsIn, type GuideAction } from "@/lib/guide/agent/action";
import { TIERS, modelFor } from "@/lib/guide/agent/config";
import type { Entry } from "@/lib/guide/agent/entries";
import type { ModelCall } from "@/lib/guide/agent/model";
import type { PromptName } from "@/lib/guide/agent/prompts";
import { runGuideSession, type SessionCounts } from "@/lib/guide/agent/session";
import { localParts } from "@/lib/heartbeat/rules";
import type { ShowBlockResult } from "@/lib/guide/uiBlocks";
import type { GuideCase, RecordedSearch } from "./cases";
import { actionChecks, caseChecks, ideaChecks, parseIdeas } from "./checks";
import { gradeItems, type GuideItem, type ItemGrader } from "./rubric";

/**
 * One guide case through the agent's own session (src/lib/guide/agent/session.ts runGuideSession),
 * the same code a Workflow step runs for a real person, with the case's entries and folder in place
 * of the vault and recorded search results in place of the web. The heartbeat and the actions are
 * separate stages so each can be a Workflow step; what one leaves is the next one's state.
 */

export type GuideDeps = {
  callModel: ModelCall;
  prompt: (name: PromptName) => string;
  resolveBlock: (argumentsJson: string, blockId: string) => Promise<ShowBlockResult>;
  newId?: () => string;
};

export type SearchMade = { stage: string; query: string; answered: string | null };

/** What a case has done so far. Synthetic, so it is stored readable with the result. */
export type GuideState = {
  files: Record<string, string>;
  actions: GuideAction[];
  searches: SearchMade[];
  counts: Partial<Record<"heartbeat" | "actions", SessionCounts>>;
};

/** A case's entry lines: the first line, the standing lines and the entries, as renderEntries gives them. */
export function caseInput(c: GuideCase): { first: string; standing: string[]; entries: Entry[]; around: Entry[] } {
  const lines = (text: string) => text.split("\n").map((l) => l.trim()).filter(Boolean);
  const entry = (line: string): Entry => ({ id: line.slice(1, line.indexOf("]")), line });
  const [first, ...rest] = lines(c.person);
  return {
    first,
    standing: rest.filter((l) => !l.startsWith("[")),
    entries: rest.filter((l) => l.startsWith("[")).map(entry),
    around: lines(c.around).filter((l) => l.startsWith("[")).map(entry),
  };
}

const keywords = (text: string) => new Set(text.toLowerCase().match(/[a-z0-9]{4,}/g) ?? []);

/** The recorded result that shares the most words with the query, or null when none shares any. */
export function pickRecorded(recorded: RecordedSearch[], query: string): RecordedSearch | null {
  const asked = keywords(query);
  let best: RecordedSearch | null = null;
  let bestScore = 0;
  for (const r of recorded) {
    const score = [...keywords(r.query)].filter((w) => asked.has(w)).length;
    if (score > bestScore) [best, bestScore] = [r, score];
  }
  return best;
}

/**
 * The model, with web searches answered from the case's recordings. A search is the request that
 * carries the web_search tool (search.ts searchWeb); its query is the "Search for:" line.
 */
export function withRecordedSearches(callModel: ModelCall, recorded: RecordedSearch[], made: (query: string, answered: string | null) => void): ModelCall {
  return async (body, signal) => {
    const tools = Array.isArray(body.tools) ? (body.tools as Array<{ type?: string }>) : [];
    if (!tools.some((t) => t?.type === "web_search")) return callModel(body, signal);
    const query = String(body.input ?? "").match(/^Search for: (.*)$/m)?.[1] ?? "";
    const found = pickRecorded(recorded, query);
    made(query, found?.query ?? null);
    return { output: [{ type: "message", content: [{ type: "output_text", text: found?.text ?? "Nothing found." }] }], usage: { input_tokens: 0, output_tokens: 0 } };
  };
}

export const emptyState = (c: GuideCase): GuideState => ({ files: { ...(c.files ?? {}) }, actions: [], searches: [], counts: {} });

/** Runs the heartbeat or the actions step of a case, from the state the last stage left. */
export async function runGuideStage(stage: "heartbeat" | "actions", c: GuideCase, state: GuideState, deps: GuideDeps): Promise<GuideState> {
  const input = caseInput(c);
  const now = new Date(c.now);
  const searches: SearchMade[] = [];
  const result = await runGuideSession({
    kind: stage,
    runId: `eval-${c.id}`,
    now,
    model: modelFor("plus"),
    instructions: deps.prompt(stage),
    ...input,
    seen: new Set(stage === "heartbeat" ? (c.seen ?? []) : []),
    files: state.files,
    planned: [],
    townSet: [],
    timezone: c.timezone,
    quiet: { start: "21:30", end: "07:00" },
    sendTimes: [],
    searches: TIERS.plus.searchesPerStep,
    callModel: withRecordedSearches(deps.callModel, c.searches, (query, answered) => searches.push({ stage, query, answered })),
    resolveBlock: deps.resolveBlock,
    // A case is entry lines, with no goal records: no reading plan, so no daily work is asked for.
    goals: [],
    passagesRead: [],
    resolveCard: (argumentsJson, _kind, blockId) => deps.resolveBlock(argumentsJson, blockId),
    newId: deps.newId ?? (() => crypto.randomUUID()),
  });
  return {
    files: Object.fromEntries(result.folder.files),
    actions: [...state.actions, ...result.actions],
    searches: [...state.searches, ...searches],
    counts: { ...state.counts, [stage]: result.counts },
  };
}

// MARK: Reading what it made

const blockLine = (block: { kind: string } & Record<string, unknown>) => {
  const title = ["title", "reference", "heading", "question"].map((k) => block[k]).find((v) => typeof v === "string");
  return `[card: ${block.kind}${title ? `, ${title}` : ""}] ${JSON.stringify(block).slice(0, 600)}`;
};

/** One action as a person reads it, with what is never shown marked so. */
export function describeAction(a: GuideAction): string {
  return [
    `Thread: ${a.thread}. Day: ${a.day} ${a.time}. Surface: ${a.surface}.${a.follows ? ` Follows ${a.follows.actionId.slice(0, 8)} on "${a.follows.answer}".` : ""}`,
    `Idea: ${a.idea}`,
    a.push ? `Notification: ${a.push.title}: ${a.push.body}` : "Notification: none",
    a.card ? `Home card: ${a.card.title}. ${a.card.body}${a.card.chips.length ? ` Chips: ${a.card.chips.map((c) => c.text).join(", ")}.` : ""}` : "Home card: none",
    "Opening:",
    ...a.opening.map((s) => (s.kind === "text" ? s.text : blockLine(s.block as { kind: string } & Record<string, unknown>))),
    `Choices: ${a.choices.join(" / ") || "none"}`,
    `Plan (never shown): after: ${a.plan.after} Until ${a.plan.until}.${a.plan.guess ? ` Guess: ${a.plan.guess}` : ""} Why: ${a.plan.why}`,
    ...(a.activity ? [`Activity: ${JSON.stringify(a.activity)}`] : []),
  ].join("\n");
}

/** Every address the agent was given or found: entries, around, the starting folder and the recorded results it was answered with. */
export function sourcesOf(c: GuideCase, state: GuideState): Set<string> {
  const answered = new Set(state.searches.map((s) => s.answered));
  return new Set([c.person, c.around, ...Object.values(c.files ?? {}), ...c.searches.filter((s) => answered.has(s.query)).map((s) => s.text)].flatMap(urlsIn));
}

/** The twelve strongest ideas and every action, each with its own checks; the run's own checks. */
export function guideItems(c: GuideCase, state: GuideState): { items: GuideItem[]; checks: CaseRun["checks"] } {
  const sources = sourcesOf(c, state);
  const confidences = c.confidences ?? [];
  const history = c.history ?? [];
  const ideas = parseIdeas(state.files["ideas.md"] ?? "");
  const strongest = (ideas.some((i) => i.section === "strongest") ? ideas.filter((i) => i.section === "strongest") : ideas).slice(0, 12);
  const items: GuideItem[] = [
    ...strongest.map((idea): GuideItem => ({ key: `idea:${idea.number}`, kind: "idea", label: `Idea ${idea.number}`, text: idea.text, checks: ideaChecks(idea, sources), answers: null, graderPass: null })),
    ...state.actions.map((a, i): GuideItem => ({
      key: `action:${i + 1}`,
      kind: "action",
      label: a.card?.title ?? a.push?.title ?? a.idea,
      text: describeAction(a),
      checks: actionChecks(a, { sources, confidences, history }),
      answers: null,
      graderPass: null,
    })),
  ];
  const today = localParts(new Date(c.now), c.timezone).date;
  return { items, checks: caseChecks({ files: state.files, actions: state.actions, today, sources, confidences, history, maxActions: c.maxActions }) };
}

/** The folder and the actions as a person reads them (and as the result's output shows). */
export function describeState(state: GuideState): string {
  const files = Object.entries(state.files).map(([name, body]) => `## ${name}\n\n${body.trim()}`);
  const actions = state.actions.map((a, i) => `## Action ${i + 1}\n\n${describeAction(a)}`);
  const searches = state.searches.map((s) => `- ${s.stage}: "${s.query}" answered with ${s.answered ? `"${s.answered}"` : "nothing"}`);
  return [`# Folder`, ...files, `# Actions`, ...(actions.length ? actions : ["None."]), `# Searches`, ...(searches.length ? searches : ["None."])].join("\n\n");
}

const graderSummary = (items: GuideItem[]): Grade => {
  const graded = items.filter((i) => i.graderPass !== null);
  const failed = items.filter((i) => i.graderPass === false);
  const notGraded = items.length - graded.length;
  const pass = items.length > 0 && !failed.length && !notGraded;
  const reason = items.length
    ? `${graded.length - failed.length} of ${items.length} items passed the rubric.${failed.length ? ` Failed: ${failed.map((i) => i.key).join(", ")}.` : ""}${notGraded ? ` ${notGraded} not graded.` : ""}`
    : "Nothing to grade: no ideas and no actions.";
  return { pass, reason };
};

/** Checks every item and the run, then grades each item. */
export async function finishGuideCase(c: GuideCase, state: GuideState, grade: ItemGrader): Promise<Required<Pick<CaseRun, "items" | "grade">> & CaseRun> {
  const { items, checks } = guideItems(c, state);
  const graded = await gradeItems(items, { person: `${c.person}\n\n${c.around}`, expect: c.expect }, grade);
  const itemFails = items.filter((i) => i.checks.some((ch) => !ch.pass)).map((i) => i.key);
  const itemCheck = { name: "Every idea and action passed its own checks", pass: !itemFails.length, ...(itemFails.length ? { detail: itemFails.join(", ") } : {}) };
  return { output: describeState(state), raw: state, checks: [...checks, itemCheck], gradable: true, items: graded, grade: graderSummary(graded) };
}

/** A whole case in one call: heartbeat, actions, checks and grades. */
export async function runGuideCase(c: GuideCase, deps: GuideDeps, grade: ItemGrader): Promise<CaseRun> {
  const afterHeartbeat = await runGuideStage("heartbeat", c, emptyState(c), deps);
  const afterActions = await runGuideStage("actions", c, afterHeartbeat, deps);
  return finishGuideCase(c, afterActions, grade);
}
