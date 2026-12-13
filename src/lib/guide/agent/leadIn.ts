import { getBookDisplayNameFromCode } from "@/lib/bible/bookCodes";
import { takesCacheBreakpoints } from "@/lib/chat/chatModel";
import { localParts } from "@/lib/heartbeat/rules";
import { buildAction, checkAction, sendActionArgs, sendActionTool, urlsIn, type GuideAction } from "./action";
import { buildActivity } from "./activity";
import { MODEL_TIMEOUT_MS, REASONING_EFFORT, costCents } from "./config";
import type { Entry } from "./entries";
import { withTimeout } from "./loop";
import { addUsage, noUsage, usageOf, type ModelCall } from "./model";
import { comingReadings, comingUpSection, type ComingReading, type PlanGoal } from "./schedule";
import type { SessionCounts, SessionInput } from "./session";

/**
 * The day's reading lead-in as its own small model call (heartbeat-cost-plan.md §4 step 5), not a
 * chore inside the actions step's loop. One call per reading still without a lead-in, forced to answer
 * with send_action; a refusal is fed back once, and a second one leaves that reading missing. The
 * answer goes through the actions step's own parsing, activity, build and checks, so the phone sees the
 * same action. The model is given only what a lead-in needs. Nothing here logs, and nothing of the
 * person's comes back but the built actions.
 */

export type LeadInInput = {
  runId: string;
  now: Date;
  model: string;
  /** guidePrompt("lead_in"). */
  instructions: string;
  first: string;
  standing: string[];
  entries: Entry[];
  /** The folder: only who.md and direction.md are sent. */
  files: Record<string, string>;
  /** Stored actions whose day has not passed. */
  planned: GuideAction[];
  goals: PlanGoal[];
  passagesRead: string[];
  timezone: string;
  quiet: { start: string; end: string };
  sendTimes: Date[];
  callModel: ModelCall;
  resolveCard: SessionInput["resolveCard"];
  newId: () => string;
  /** How many days to look at, from today, as comingReadings counts them. */
  days: number;
};

/** Tries for one reading: the first answer and one more after a refusal. */
const TRIES = 2;
const FOLDER_FILES = ["who.md", "direction.md"];
/** Entries of theirs that can bear on a book: notes, highlights, journal lines and readings. */
const THEIRS = /^(note|highlight|journal|reading):/;

/** The person's own entries that name one of these books. */
function onBooks(entries: Entry[], refs: string[]): Entry[] {
  const names = [...new Set(refs.map((ref) => getBookDisplayNameFromCode(ref.split(":")[0]) ?? ref.split(":")[0]))];
  const named = new RegExp(`\\b(${names.map((n) => n.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("|")})\\b`, "i");
  return entries.filter((e) => THEIRS.test(e.id) && named.test(e.line));
}

function inputFor(s: LeadInInput, goal: PlanGoal, c: ComingReading, planned: GuideAction[]): string {
  const files = FOLDER_FILES.filter((name) => s.files[name]?.trim()).map((name) => `## ${name}\n\n${s.files[name].trim()}`);
  const theirs = onBooks(s.entries, c.refs).map((e) => e.line);
  // As session.ts's ALREADY PLANNED, for that day only.
  const sameDay = planned.filter((a) => a.day === c.day).map((a) => `- ${a.day} ${a.time}, ${a.thread}: ${a.idea}${a.push ? " (with a notification)" : ""} [id ${a.id.slice(0, 8)}]`);
  return [
    `# NOW\n\n${[s.first, ...s.standing].join("\n")}`,
    `# THE GOAL\n\n"${goal.title}" (goal_id ${goal.id}, ${goal.shape}).${goal.why ? ` Their reason: "${goal.why}"` : ""}${goal.path.length ? ` Its path: ${goal.path.join("; ")}.` : ""}`,
    comingUpSection([goal], [c]),
    `# ALREADY PLANNED THAT DAY\n\n${sameDay.join("\n") || "Nothing."}`,
    `# WHAT THEY MARKED, NOTED, WROTE AND READ IN THIS BOOK\n\n${theirs.join("\n") || "Nothing yet."}`,
    `# YOUR FOLDER\n\n${files.join("\n\n") || "Nothing yet."}`,
    `Write the lead-in for ${c.day}: ${c.refs.join(", ")}.`,
  ].join("\n\n");
}

export async function writeLeadIns(s: LeadInInput): Promise<{ actions: GuideAction[]; counts: SessionCounts }> {
  const counts: SessionCounts = { entriesNew: 0, filesWritten: 0, searches: 0, actionsSaved: 0, actionsRefused: 0, rounds: 0, leadInsMissing: 0, costCents: 0, fileChars: 0, actionChars: 0, ...noUsage() };
  const local = localParts(s.now, s.timezone);
  const sendClocks = s.sendTimes.map((t) => localParts(t, s.timezone).minutes);
  const actions: GuideAction[] = [];
  const tool = sendActionTool(false);
  const cached = takesCacheBreakpoints(s.model);

  /** The action these arguments make, or the refusal to feed back. As session.ts's send_action, for a reading. */
  const handle = async (args: unknown, c: ComingReading, input: string): Promise<GuideAction | string> => {
    const parsed = sendActionArgs.safeParse(args);
    if (!parsed.success) return "Not sent. The fields are not in the shape send_action takes.";
    Object.assign(parsed.data, { surface: "reading", follows: null, target_goal: null });
    // A reading has no notification or card unless the day has nothing else with a notification.
    if ([...s.planned, ...actions].some((a) => a.day === c.day && a.push)) Object.assign(parsed.data, { push: null, card: null });
    const goal = s.goals.find((g) => g.id === c.goalId)!;
    const made = await buildActivity(parsed.data.activity, {
      day: parsed.data.day,
      time: parsed.data.time,
      timezone: s.timezone,
      message: parsed.data.opening.map((seg) => seg.text ?? "").join(" "),
      goals: s.goals,
      passagesRead: s.passagesRead,
      resolveCard: s.resolveCard,
    });
    if ("refusal" in made) return made.refusal;
    if (made.activity.type !== "reading") return 'Not sent. A reading goes on surface "reading", and surface "reading" carries only a reading.';
    if (made.activity.goalId !== goal.id || parsed.data.day !== c.day) return `Not sent. This lead-in is for the goal "${goal.title}" (goal_id ${goal.id}) on ${c.day}: ${c.refs.join(", ")}.`;
    const built = buildAction(parsed.data, { id: s.newId(), runId: s.runId, now: s.now, blocks: new Map(), knownIds: [...s.planned, ...actions].map((a) => a.id), townSet: [], activity: made.activity });
    if ("refusal" in built) return built.refusal;
    const raw = JSON.stringify({ ...parsed.data, opening: parsed.data.opening.map((seg) => seg.text ?? "") });
    const refused = checkAction(built.action, raw, { today: local.date, nowMinutes: local.minutes, quiet: s.quiet, sendClocks, planned: [...s.planned, ...actions], sources: new Set(urlsIn(input)) });
    return refused ?? built.action;
  };

  for (const c of comingReadings(s.goals, s.planned, local.date, s.days).filter((r) => !r.leadIn)) {
    const input = inputFor(s, s.goals.find((g) => g.id === c.goalId)!, c, [...s.planned, ...actions]);
    // As the loop lays a request out: on a model that takes cache breakpoints, the instructions go first in the input.
    const exchange: any[] = [...(cached ? [{ role: "developer", content: [{ type: "input_text", text: s.instructions, prompt_cache_breakpoint: { mode: "explicit", ttl: "30m" } }] }] : []), { role: "user", content: cached ? [{ type: "input_text", text: input, prompt_cache_breakpoint: { mode: "explicit", ttl: "30m" } }] : input }];
    let saved = false;
    for (let attempt = 0; attempt < TRIES && !saved; attempt++) {
      counts.rounds++;
      const body = await withTimeout(
        (signal) =>
          s.callModel(
            {
              model: s.model,
              reasoning: { effort: REASONING_EFFORT },
              include: ["reasoning.encrypted_content"],
              ...(cached ? {} : { instructions: s.instructions }),
              input: exchange,
              tools: [tool],
              tool_choice: { type: "function", name: tool.name },
              ...(cached ? {} : { prompt_cache_key: `guide-${s.runId}-lead-in` }),
            },
            signal
          ),
        MODEL_TIMEOUT_MS
      );
      addUsage(counts, usageOf(body));
      exchange.push(...body.output);
      const call = body.output.find((item: any) => item?.type === "function_call" && item.name === tool.name);
      let args: unknown;
      try {
        args = call && JSON.parse(call.arguments);
      } catch {}
      const answer = !call ? "Not sent. Answer with send_action." : args === undefined ? "Not sent. The arguments were not valid JSON." : await handle(args, c, input);
      if (typeof answer === "string") {
        counts.actionsRefused++;
        exchange.push(call ? { type: "function_call_output", call_id: call.call_id, output: answer } : { role: "user", content: answer });
        continue;
      }
      actions.push(answer);
      saved = true;
    }
    if (!saved) counts.leadInsMissing++;
  }
  counts.actionsSaved = actions.length;
  counts.costCents = costCents(s.model, counts, 0);
  return { actions, counts };
}
