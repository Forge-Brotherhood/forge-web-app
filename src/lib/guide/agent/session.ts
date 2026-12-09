import { buildShowBlockTool, type GuideBlock, type GuideBlockKind, type ShowBlockResult } from "@/lib/guide/uiBlocks";
import { clockMinutes, localParts } from "@/lib/heartbeat/rules";
import { ACTIVITY_SURFACES, buildAction, checkAction, clockOf, sendActionArgs, sendActionTool, soonest, unseenUrl, urlsIn, type GuideAction } from "./action";
import { buildActivity } from "./activity";
import { MODEL_TIMEOUT_MS, REASONING_EFFORT, SEND_NOW_FROM, TIERS, costCents } from "./config";
import type { Entry } from "./entries";
import { FILE_PATH, newFolder, writeFile, type Folder } from "./folder";
import { runAgentLoop, withTimeout } from "./loop";
import { addUsage, noUsage, type ModelCall, type Usage } from "./model";
import { comingReadings, comingUpSection, type PlanGoal } from "./schedule";
import { namesOf, refuseQuery, searchWeb } from "./search";

/**
 * One step of the guide for one person, in memory: what the agent is given, its tools, and the
 * checks on what it does. Nothing is saved here; the caller saves what this returns, all at once.
 * Nothing here logs.
 */

/** "quick": a quick pass, the actions step alone on what is new since the last run (contract §10). */
export type StepKind = "heartbeat" | "actions" | "quick" | "light";

/** Cards an opening may hold: those that need nothing from a live chat turn (a church search, a passage on screen). */
export const OPENING_BLOCK_KINDS: GuideBlockKind[] = [
  "passage_card",
  "prayer_card",
  "cross_refs",
  "context_callout",
  "word_study",
  "compare_translations",
  "reading_card",
  "prompt_card",
  "journal_card",
  "timeline",
  "family_tree",
  "table",
];

export type SessionInput = {
  kind: StepKind;
  runId: string;
  now: Date;
  model: string;
  instructions: string;
  first: string;
  standing: string[];
  entries: Entry[];
  around: Entry[];
  /** Entry ids this kind of step has had before: the heartbeat's (guide_state "seen"), or the actions step's ("actions"). */
  seen: Set<string>;
  files: Record<string, string>;
  /** Stored actions whose day has not passed. */
  planned: GuideAction[];
  townSet: unknown[];
  timezone: string;
  quiet: { start: string; end: string };
  sendTimes: Date[];
  searches: number;
  callModel: ModelCall;
  /** resolveShowBlockCall with what this person allows. */
  resolveBlock: (argumentsJson: string, blockId: string) => Promise<ShowBlockResult>;
  /** Their active goals that are not device-only, with their reading plans. */
  goals: PlanGoal[];
  /** BOOK:CHAPTER of what they read lately. */
  passagesRead: string[];
  /** resolveShowBlockCall for an activity's card: that one kind, knowing their goals. */
  resolveCard: (argumentsJson: string, kind: string, blockId: string, goals: PlanGoal[]) => Promise<ShowBlockResult>;
  newId: () => string;
};

export type SessionCounts = Usage & {
  entriesNew: number;
  filesWritten: number;
  searches: number;
  actionsSaved: number;
  actionsRefused: number;
  rounds: number;
  /** Actions step: readings from today to three days ahead still without a lead-in when it ended. */
  leadInsMissing: number;
  /** The step's model calls and searches, priced from config.USD_PER_MILLION. */
  costCents: number;
};

/** `seen`: every entry id this step was given, kept as guide_state "seen" (heartbeat, light) or "actions". */
/**
 * `atOnce`: the action whose notification goes at once, and the ids of the run's other actions that
 * reach Home with it, for the phone to count (contract §7). Null when nothing is sent at once.
 */
export type SessionResult = { folder: Folder; actions: GuideAction[]; seen: string[]; counts: SessionCounts; atOnce: { actionId: string; also: string[] } | null };

const WRITE_FILE = {
  type: "function",
  name: "write_file",
  description: "Create or replace one file in your folder. Send the whole file. Empty content deletes it.",
  strict: true,
  parameters: {
    type: "object",
    properties: { path: { type: "string", description: 'A name ending in .md, optionally inside one folder: "who.md", "decisions/work.md".' }, content: { type: "string" } },
    required: ["path", "content"],
    additionalProperties: false,
  },
};
const SEARCH_WEB = {
  type: "function",
  name: "search_web",
  description: "Search the web and get back what was found, with sources. The words you send leave this room: name only places, dates and kinds of things, never the person or anything they told you.",
  strict: true,
  parameters: {
    type: "object",
    properties: { query: { type: "string" }, looking_for: { type: "string", description: "What you hope to learn, in a sentence. Nothing personal." } },
    required: ["query", "looking_for"],
    additionalProperties: false,
  },
};
const SHOW_BLOCK = {
  ...buildShowBlockTool(OPENING_BLOCK_KINDS),
  description: "Make one of the app's cards for the opening message you are writing. It answers with the card's id: put that id in a block segment of the opening, where the card goes.",
};

/** The finishing check covers today and this many days after it, and nudges at most this often. */
const LEAD_IN_DAYS = 4;
const MAX_LEAD_IN_NUDGES = 2;

const section = (title: string, lines: string[]) => `## ${title}\n\n${lines.length ? lines.join("\n") : "Nothing."}`;
const lines = (entries: Entry[]) => entries.map((e) => e.line);

/** ideas.md's strongest ideas: everything before "## For breadth", or the first twelve items when it has no such heading. */
export function strongestIdeas(ideas: string): string {
  const breadth = ideas.search(/^#+\s*for breadth/im);
  if (breadth >= 0) return ideas.slice(0, breadth);
  const thirteenth = ideas.search(/^\s*13\.\s/m);
  return thirteenth >= 0 ? ideas.slice(0, thirteenth) : ideas;
}

/**
 * What the actions step is told about the person once it has chosen before: what is new since then,
 * the entries its strongest ideas cite, and every answer and unanswered send, not the whole history.
 * The judging rests on ideas.md, which the heartbeat has just rewritten from every entry; the entries
 * are there for the person's own words in what it writes, and for their signals.
 */
function actionsKnown(s: SessionInput, folder: Folder): string {
  const all = [...s.entries, ...s.around];
  const fresh = all.filter((e) => !s.seen.has(e.id));
  const top = strongestIdeas(folder.files.get("ideas.md") ?? "");
  const cited = all.filter((e) => s.seen.has(e.id) && top.includes(e.id));
  const signals = all.filter((e) => s.seen.has(e.id) && !top.includes(e.id) && /^(answer|sent):/.test(e.id));
  return [
    `# NEW SINCE YOU LAST CHOSE\n\n${lines(fresh).join("\n") || "Nothing."}`,
    `# WHAT YOUR STRONGEST IDEAS REST ON\n\n${lines(cited).join("\n") || "Nothing."}`,
    `# THEIR ANSWERS, AND WHAT IS STILL UNANSWERED\n\n${lines(signals).join("\n") || "Nothing more."}`,
  ].join("\n\n");
}

function inputFor(s: SessionInput, folder: Folder): string {
  const now = `# NOW\n\n${[s.first, ...s.standing].join("\n")}`;
  const isNew = (e: Entry) => !s.seen.has(e.id);
  const known =
    (s.kind === "actions" || s.kind === "quick") && s.seen.size > 0
      ? actionsKnown(s, folder)
      : s.seen.size === 0
        ? `# WHAT YOU KNOW\n\n${s.kind !== "actions" ? "This is your first time with this person, so all of it is new.\n\n" : ""}${section("About them", lines(s.entries))}\n\n${section("Around them", lines(s.around))}`
        : `# NEW SINCE LAST TIME\n\n${section("About them", lines(s.entries.filter(isNew)))}\n\n${section("Around them", lines(s.around.filter(isNew)))}\n\n# WHAT YOU HAD ALREADY SEEN\n\n${section("About them", lines(s.entries.filter((e) => !isNew(e))))}\n\n${section("Around them", lines(s.around.filter((e) => !isNew(e))))}`;
  const planned = `# ALREADY PLANNED\n\n${
    s.planned.map((a) => `- ${a.day} ${a.time}, ${a.thread}: ${a.idea}${a.push ? " (with a notification)" : ""} [id ${a.id.slice(0, 8)}]`).join("\n") || "Nothing."
  }`;
  const town = `# THE TOWN'S SET THIS WEEK\n\n${
    s.townSet
      .map((item: any, i) => `${i}. ${item?.thread ?? ""}: ${item?.card?.title ?? item?.idea ?? ""}. ${item?.card?.body ?? ""}${item?.push ? ` Notification: "${item.push.title}: ${item.push.body}".` : ""}${item?.plan?.until ? ` Until ${item.plan.until}.` : ""}`)
      .join("\n") || "Nothing this week."
  }`;
  const coming = comingUpSection(s.goals, comingReadings(s.goals, s.planned, localParts(s.now, s.timezone).date));
  const files = `# YOUR FOLDER\n\n${folder.files.size ? [...folder.files].map(([name, content]) => `## ${name}\n\n${content.trim()}`).join("\n\n") : "It is empty."}`;
  return [now, known, ...(s.kind !== "heartbeat" ? [planned] : []), ...(s.kind === "heartbeat" || s.kind === "actions" ? [coming] : []), ...(s.kind === "light" ? [town] : []), files].join("\n\n");
}

export async function runGuideSession(s: SessionInput): Promise<SessionResult> {
  const folder = newFolder(Object.fromEntries(Object.entries(s.files).filter(([path]) => FILE_PATH.test(path))));
  const counts: SessionCounts = { entriesNew: 0, filesWritten: 0, searches: 0, actionsSaved: 0, actionsRefused: 0, rounds: 0, leadInsMissing: 0, costCents: 0, ...noUsage() };
  counts.entriesNew = [...s.entries, ...s.around].filter((e) => !s.seen.has(e.id)).length;

  // Addresses the agent may give: from what it was given, and from what it finds in this step.
  const sources = new Set([...lines(s.entries), ...lines(s.around), ...folder.files.values(), JSON.stringify(s.townSet)].flatMap(urlsIn));
  const names = namesOf(s.first, s.entries, s.around);
  const local = localParts(s.now, s.timezone);
  const sendClocks = s.sendTimes.map((t) => localParts(t, s.timezone).minutes);
  const blocks = new Map<string, GuideBlock>();
  const actions: GuideAction[] = [];
  /** This step's actions that are not timed: they reach Home when it ends, and the highest rated may interrupt. */
  const landing: GuideAction[] = [];
  let ownActions = 0;

  const tools =
    s.kind === "heartbeat"
      ? [WRITE_FILE, ...(s.searches > 0 ? [SEARCH_WEB] : [])]
      : [...(s.kind === "quick" ? [] : [WRITE_FILE]), ...(s.searches > 0 ? [SEARCH_WEB] : []), sendActionTool(s.kind === "light"), SHOW_BLOCK];

  const handle = async (name: string, args: any): Promise<string> => {
    if (name === "write_file") {
      const refused = writeFile(folder, String(args.path ?? ""), String(args.content ?? ""));
      return refused ?? "Written.";
    }
    if (name === "search_web" && tools.includes(SEARCH_WEB)) {
      if (counts.searches >= s.searches) return "No more searches this time.";
      const refused = refuseQuery(String(args.query ?? ""), names);
      if (refused) return refused;
      counts.searches++;
      const found = await withTimeout((signal) => searchWeb(s.callModel, s.model, String(args.query), String(args.looking_for ?? ""), s.first.split(",")[0], signal), MODEL_TIMEOUT_MS);
      addUsage(counts, found.usage);
      for (const url of urlsIn(found.text)) sources.add(url);
      return found.text;
    }
    if (name === "show_block" && tools.includes(SHOW_BLOCK)) {
      const json = JSON.stringify(args);
      const unseen = unseenUrl(json, sources);
      if (unseen) return unseen.replace("Not sent.", "Not shown.");
      const id = `b${blocks.size + 1}`;
      const built = await s.resolveBlock(json, `block-${s.runId.slice(0, 8)}-${id}`);
      if (!built.ok) return `Not shown: ${built.reason}. Fix it and call show_block again.`;
      blocks.set(id, built.block);
      return `Card ${id} is ready. Put {"kind":"block","text":null,"block":"${id}"} in the opening where it goes.`;
    }
    if (name === "send_action" && s.kind !== "heartbeat") {
      const refusal = (text: string) => (counts.actionsRefused++, text);
      const parsed = sendActionArgs.safeParse(args);
      if (!parsed.success) return refusal("Not sent. The fields are not in the shape send_action takes.");
      const own = parsed.data.town === null || parsed.data.town === undefined;
      if (s.kind === "light" && own && ownActions >= TIERS.free.ownActions) {
        return refusal(`Not sent. A pass adds at most ${TIERS.free.ownActions} actions of its own. Choose from the town's set, or let this one go.`);
      }
      if (s.kind === "quick" && ownActions >= TIERS.plus.quickActions) return refusal(`Not sent. A quick pass sends at most ${TIERS.plus.quickActions} actions. Finish now.`);
      // What is not timed reaches Home when the step ends (below), and the highest rated of it, if rated
      // high enough, interrupts with its notification. A reading, a follow-on and a pick from the town's
      // set always keep their day.
      const { matters } = parsed.data;
      const lands = own && !parsed.data.timed && !parsed.data.follows && (parsed.data.surface === "conversation" || parsed.data.surface === "thread");
      const mayInterrupt = lands && matters >= SEND_NOW_FROM;
      if (mayInterrupt && !parsed.data.push) return refusal(`Not sent. You rated it ${matters}, and the highest rated of what is not timed reaches them at once, with a notification. Give it one, in words safe on a lock screen that say nothing private, and send it again with the same rating.`);
      if (lands && parsed.data.surface === "conversation" && !parsed.data.card) return refusal(`Not sent. It is not timed, so it goes on their Home page when you finish, as a card. Give it a Home card and send it again.`);
      // Only the highest rated may keep a notification, so one that cannot be it is checked without one.
      if (lands && !mayInterrupt) parsed.data.push = null;
      // Its day and time are only where it falls back to, so a moment already past is taken as the soonest one.
      if (lands && (parsed.data.day < local.date || (parsed.data.day === local.date && clockMinutes(parsed.data.time) <= local.minutes))) {
        Object.assign(parsed.data, soonest(local.date, local.minutes, s.quiet));
      }
      let activity;
      if (ACTIVITY_SURFACES.has(parsed.data.surface)) {
        const made = await buildActivity(parsed.data.activity, {
          day: parsed.data.day,
          time: parsed.data.time,
          timezone: s.timezone,
          message: parsed.data.opening.map((seg) => seg.text ?? "").join(" "),
          goals: s.goals,
          passagesRead: s.passagesRead,
          resolveCard: s.resolveCard,
        });
        if ("refusal" in made) return refusal(made.refusal);
        if ((parsed.data.surface === "reading") !== (made.activity.type === "reading")) return refusal('Not sent. A reading goes on surface "reading", and surface "reading" carries only a reading.');
        activity = made.activity;
      }
      const built = buildAction(parsed.data, {
        id: s.newId(),
        runId: s.runId,
        now: s.now,
        blocks,
        knownIds: [...s.planned, ...actions].map((a) => a.id),
        townSet: s.townSet,
        activity,
      });
      if ("refusal" in built) return refusal(built.refusal);
      // A town action carries the town's own addresses; only what the model wrote is checked.
      const raw = JSON.stringify({ ...parsed.data, opening: parsed.data.opening.map((seg) => seg.text ?? "") });
      const refused = checkAction(built.action, raw, { today: local.date, nowMinutes: local.minutes, quiet: s.quiet, sendClocks, planned: [...s.planned, ...actions], sources });
      if (refused) return refusal(refused);
      actions.push(built.action);
      if (lands) landing.push(built.action);
      if (own) ownActions++;
      if (mayInterrupt) return `Sent. Its id is ${built.action.id}. You rated it ${matters}: if nothing in this run is rated higher, it reaches them at once with its notification. Otherwise it goes on their Home page when you finish, without one.`;
      return lands ? `Sent. Its id is ${built.action.id}. It goes on their Home page when you finish.` : `Sent. Its id is ${built.action.id}.`;
    }
    return `There is no tool called ${name} here.`;
  };

  // The finishing check: the model rations, so a step that would end with a near reading lacking its
  // lead-in is told which ones, at most twice.
  const missingLeadIns = () => comingReadings(s.goals, [...s.planned, ...actions], local.date, LEAD_IN_DAYS).filter((c) => !c.leadIn);
  let nudges = 0;
  const onFinish = () => {
    if (s.kind !== "actions" || nudges >= MAX_LEAD_IN_NUDGES) return null;
    const missing = missingLeadIns();
    if (!missing.length) return null;
    nudges++;
    const title = (goalId: string) => s.goals.find((g) => g.id === goalId)?.title ?? goalId;
    return [
      "Before you finish: these readings still have no lead-in.",
      ...missing.map((c) => `- The goal "${title(c.goalId)}" (goal_id ${c.goalId}), ${c.day}: ${c.refs.join(", ")}`),
      "Send a reading action for each now, with its lead-in and notes, then finish.",
    ].join("\n");
  };

  const loop = await runAgentLoop({
    callModel: s.callModel,
    model: s.model,
    effort: REASONING_EFFORT,
    instructions: s.instructions,
    input: inputFor(s, folder),
    tools,
    handle,
    cacheKey: `guide-${s.runId}-${s.kind}`,
    onFinish,
  });
  // One notification at once, at most: the highest rated (the first of equals) that passes the checks at
  // that moment, which is the first outside quiet hours. None when a notification already waits for then.
  const moment = soonest(local.date, local.minutes, s.quiet);
  const ranked = landing.filter((a) => (a.matters ?? 0) >= SEND_NOW_FROM).sort((a, b) => (b.matters ?? 0) - (a.matters ?? 0));
  const passes = (a: GuideAction, when: { day: string; time: string }) =>
    !checkAction({ ...a, ...when }, "", { today: local.date, nowMinutes: local.minutes, quiet: s.quiet, sendClocks, planned: [...s.planned, ...actions.filter((o) => o !== a)], sources });
  // Another notification already at that moment holds this one back; one of the candidates themselves does not.
  const waiting = [...s.planned, ...actions].some((a) => a.push && !ranked.includes(a) && a.day === moment.day && a.time === moment.time);
  const first = waiting ? undefined : ranked.find((a) => passes(a, moment));
  if (first) Object.assign(first, moment);
  // Everything else that is not timed interrupts no one: each loses its notification and goes on Home
  // now, or keeps its day when something about the same matter is already there today. The highest
  // rated keeps its notification even when it could not go at once.
  const now = { day: local.date, time: clockOf(local.minutes) };
  const landed: GuideAction[] = [];
  for (const a of landing) {
    if (a === (first ?? ranked[0])) continue;
    a.push = null;
    if (!passes(a, now)) continue;
    Object.assign(a, now);
    landed.push(a);
  }
  if (s.kind === "actions") counts.leadInsMissing = missingLeadIns().length;
  addUsage(counts, loop.usage);
  counts.rounds = loop.rounds;
  counts.costCents = costCents(s.model, counts, counts.searches);
  counts.filesWritten = folder.written.size;
  counts.actionsSaved = actions.length;
  return {
    folder,
    actions,
    seen: [...s.entries, ...s.around].map((e) => e.id),
    counts,
    atOnce: first ? { actionId: first.id, also: landed.map((a) => a.id) } : null,
  };
}
