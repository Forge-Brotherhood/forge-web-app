/**
 * The heartbeat as an agent with a working directory of its own for each person. Its files are its only
 * memory. A heartbeat gives it what is new and its files as it left them; it thinks, searches the web
 * and keeps its files, above all ideas.md, the ways it could move this person along. A second step
 * judges which ideas to send, by what the person building the lab has said, and writes each as an action
 * the app can carry out today: mostly a conversation the guide starts, with its opening message planned.
 */

import * as fs from "fs";
import * as path from "path";
import { costCents } from "@/lib/guide/agent/config";
import { runAgentLoop } from "@/lib/guide/agent/loop";
import { addUsage, usageOf, type Usage } from "@/lib/guide/agent/model";
import { DEFAULT_EFFORT, DEFAULT_MODEL, postToModel, readSample, runsDir, samplesDir, strings, systemPrompt, textOf, type ModelOptions } from "./core";

const PROMPT_FILES = { heartbeat: path.join(__dirname, "heartbeat.md"), actions: path.join(__dirname, "actions.md") };
const MAX_SEARCHES = 3;
const MAX_PUSHES = 4;
const FILE_NAME = /^[a-z0-9][a-z0-9._-]*(\/[a-z0-9][a-z0-9._-]*)?\.md$/i;
const SEEN_FILE = ".seen.json";
const POINTS_FILE = "points.json";
const COMMENTS_FILE = "comments.json";
const ACTION_KEYS = ["idea", "thread", "day", "when", "follows", "surface", "push", "title", "body", "opening", "choices", "after", "why", "until", "guess", "learns"] as const;

export type Step = keyof typeof PROMPT_FILES;
export type Action = Record<(typeof ACTION_KEYS)[number], string>;
/** One run of the agent: a heartbeat, or the turning of ideas into actions. */
export type Beat = {
  kind: Step;
  file: string;
  time: string;
  model: string;
  effort: string;
  prompt: string;
  /** For a heartbeat, how many entries it had not seen before. */
  fresh: number;
  /** What it did, in order: files written, searches made, actions held back. */
  work: { tool: string; detail: string; result?: string }[];
  /** What it would put in front of the person. Only the actions step makes any. */
  actions: Action[];
  /** Its own account of what it did and why. */
  note: string;
  /** Tokens of every model call in the step, searches included, and what they cost by the app's price table. Absent on older runs. */
  tokens?: Usage & { costCents: number };
};

export const readPrompt = (step: Step): string => fs.readFileSync(PROMPT_FILES[step], "utf8").trim();
export const writePrompt = (step: Step, prompt: string) => fs.writeFileSync(PROMPT_FILES[step], `${prompt.trim()}\n`);

const workspaceDir = (sample: string) => path.join(samplesDir, sample, "workspace");

/** The person's working directory: each file's path and what it holds. */
export function readWorkspace(sample: string): Record<string, string> {
  const dir = workspaceDir(sample);
  if (!fs.existsSync(dir)) return {};
  const files: Record<string, string> = {};
  for (const name of fs.readdirSync(dir, { recursive: true }) as string[]) {
    if (FILE_NAME.test(name)) files[name] = fs.readFileSync(path.join(dir, name), "utf8");
  }
  return files;
}

/** Writes one file of the working directory whole. Empty content removes it. */
export function writeWorkspaceFile(sample: string, name: string, content: string) {
  if (!FILE_NAME.test(name)) throw new Error('A file is named like "who.md" or "tries/december.md".');
  const file = path.join(workspaceDir(sample), name);
  if (!content.trim()) return fs.rmSync(file, { force: true });
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, `${content.trim()}\n`);
}

/** Empties the working directory, so the next heartbeat is a first one. */
export const resetWorkspace = (sample: string) => fs.rmSync(workspaceDir(sample), { recursive: true, force: true });

/** What the agent has done for a sample, newest first. */
export const readBeats = (sample: string): Beat[] => {
  const dir = path.join(runsDir, sample);
  if (!fs.existsSync(dir)) return [];
  return fs.readdirSync(dir).filter((file) => /\.(heartbeat|actions)\.json$/.test(file)).sort().reverse().map((file) => JSON.parse(fs.readFileSync(path.join(dir, file), "utf8")));
};

/** The points someone gave an idea or an action, with what it said when they gave them. Only the actions step is shown these. */
export type Given = { kind: "idea" | "action"; points: number | null; note: string; text: string; time?: string };

/** What someone left beside a sample's runs: their points and their comments. */
function readKept<T>(sample: string, name: string, empty: T): T {
  const file = path.join(runsDir, sample, name);
  return fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, "utf8")) : empty;
}
function writeKept(sample: string, name: string, value: unknown) {
  fs.mkdirSync(path.join(runsDir, sample), { recursive: true });
  fs.writeFileSync(path.join(runsDir, sample, name), `${JSON.stringify(value, null, 2)}\n`);
}

export const readPoints = (sample: string) => readKept<Record<string, Given>>(sample, POINTS_FILE, {});

/** Keeps the points for one idea or action. No points and no note removes them. */
export function writePoints(sample: string, key: string, given: Given) {
  const all = readPoints(sample);
  if (given.points === null && !given.note) delete all[key];
  else all[key] = { ...given, time: new Date().toISOString() };
  writeKept(sample, POINTS_FILE, all);
}

/**
 * A comment on a file of the working directory: the words that were picked out (none for the whole
 * file), the paragraph they sat in, and what was said about them. Only the actions step is shown these.
 */
export type Comment = { id: string; file: string; quote: string; context: string; comment: string; time: string };

export const readComments = (sample: string) => readKept<Comment[]>(sample, COMMENTS_FILE, []);

export function addComment(sample: string, given: Omit<Comment, "id" | "time">) {
  writeKept(sample, COMMENTS_FILE, [...readComments(sample), { id: Math.random().toString(16).slice(2, 10), ...given, time: new Date().toISOString() }]);
}

export const removeComment = (sample: string, id: string) => writeKept(sample, COMMENTS_FILE, readComments(sample).filter((item) => item.id !== id));

const WRITE_FILE = {
  type: "function",
  name: "write_file",
  description: "Create or replace one file in your working directory. Send the whole file. Empty content deletes it.",
  strict: true,
  parameters: {
    type: "object",
    properties: { path: { type: "string", description: 'A name ending in .md, optionally inside one folder: "who.md", "tries/december.md".' }, content: { type: "string" } },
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
const SEND_ACTION = { type: "function", name: "send_action", description: "Put one thing in front of the person.", strict: true, parameters: strings(ACTION_KEYS) };
const TOOLS: Record<Step, object[]> = { heartbeat: [WRITE_FILE, SEARCH_WEB], actions: [WRITE_FILE, SEARCH_WEB, SEND_ACTION] };

const SEARCH_INSTRUCTIONS =
  "Search the web and report what you find, for someone who helps the people of that place. Report only what a page you opened says: names, dates, times, places, costs and what has to be done ahead, each with the address of its page. Leave out anything whose date has passed and anything you cannot tell is happening this year. Plain text, 300 words at most.";

/**
 * What the person building the lab has said about this sample's ideas, actions and files, for the step
 * that judges which ideas to send. Each line carries enough of what was scored to be read without it.
 */
function feedbackOf(sample: string): string[] {
  const short = (text: string, most: number) => (text.length > most ? `${text.slice(0, most)}…` : text).replace(/\s+/g, " ");
  const points = Object.values(readPoints(sample)).sort((a, b) => (a.time ?? "").localeCompare(b.time ?? ""));
  return [
    ...points.map((given) => `- ${given.points === null ? "No points" : `${given.points} of 5`} on an ${given.kind}: "${short(given.text, 360)}"${given.note ? ` Their reason: "${given.note}"` : ""}`),
    ...readComments(sample).map((item) => `- Comment on ${item.file}${item.quote ? `, about "${short(item.quote, 300)}"` : ""}: "${item.comment}"`),
  ];
}

/** Why an action cannot go out as it is, or nothing: one thing a day about a matter, and a few notifications a day. */
export function refusal(action: Action, sent: Action[]): string | null {
  const same = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase();
  const clash = sent.find((other) => same(other.thread, action.thread) && same(other.day, action.day));
  if (clash && !action.follows.trim()) {
    return `Not sent. "${clash.title || clash.idea}" is already going out about ${action.thread} on ${action.day}. One thing a day about the same matter: move this to another day, fold it into that one, or, if it is what you say once they have answered that one, send it again with "follows" filled in.`;
  }
  if (action.push.trim() && sent.filter((other) => same(other.day, action.day) && other.push.trim()).length >= MAX_PUSHES) {
    return `Not sent. ${action.day} already has ${MAX_PUSHES} notifications. Send this without one, or on another day.`;
  }
  return null;
}

const entriesOf = (text: string | null) => (text ?? "").split("\n").filter((line) => line.startsWith("["));
const section = (title: string, lines: string[]) => `## ${title}\n\n${lines.length ? lines.join("\n") : "Nothing."}`;

/**
 * Runs one step for a sample. The agent works until it stops calling tools, and what it did is kept as a
 * record. A heartbeat is told which entries are new to it and remembers them as seen; the actions step
 * is given every entry and leaves that memory alone.
 */
export async function runStep(step: Step, sample: string, options: ModelOptions = {}): Promise<Beat> {
  const model = options.model || DEFAULT_MODEL;
  const effort = options.effort || DEFAULT_EFFORT;
  const prompt = readPrompt(step);
  const inputs = readSample(sample);
  const now = inputs.a?.split("\n")[0] ?? "";
  const standing = (inputs.a ?? "").split("\n").slice(1).filter((line) => line.trim() && !line.startsWith("["));

  const seenFile = path.join(workspaceDir(sample), SEEN_FILE);
  const seen = new Set<string>(fs.existsSync(seenFile) ? JSON.parse(fs.readFileSync(seenFile, "utf8")) : []);
  const all = { a: entriesOf(inputs.a), b: entriesOf(inputs.b) };
  const fresh = { a: all.a.filter((line) => !seen.has(line)), b: all.b.filter((line) => !seen.has(line)) };
  const known =
    step === "actions" || seen.size === 0
      ? `# WHAT YOU KNOW\n\n${step === "heartbeat" ? "This is your first heartbeat for this person, so all of it is new.\n\n" : ""}${section("About them", all.a)}\n\n${section("Around them", all.b)}`
      : `# NEW SINCE YOUR LAST HEARTBEAT\n\n${section("About them", fresh.a)}\n\n${section("Around them", fresh.b)}\n\n# WHAT YOU HAD ALREADY SEEN\n\n${section("About them", all.a.filter((line) => seen.has(line)))}\n\n${section("Around them", all.b.filter((line) => seen.has(line)))}`;
  const files = readWorkspace(sample);
  const input = [
    `# NOW\n\n${[now, ...standing].join("\n")}`,
    known,
    `# YOUR WORKING DIRECTORY\n\n${Object.keys(files).length ? Object.entries(files).map(([name, content]) => `## ${name}\n\n${content.trim()}`).join("\n\n") : "It is empty."}`,
    ...(step === "actions" ? [`# WHAT THE PERSON BUILDING YOU HAS SAID\n\n${feedbackOf(sample).join("\n") || "Nothing about this person yet."}`] : []),
  ].join("\n\n");

  // The loop is the app's (src/lib/guide/agent/loop.ts); the lab supplies its own tools, on files on disk.
  const work: Beat["work"] = [];
  const actions: Action[] = [];
  let searches = 0;
  const searchUsage: Usage = { inputTokens: 0, cachedTokens: 0, cacheWriteTokens: 0, outputTokens: 0, reasoningTokens: 0 };
  const handle = async (name: string, args: any): Promise<string> => {
    if (name === "write_file") {
      writeWorkspaceFile(sample, args.path, args.content);
      work.push({ tool: "write_file", detail: args.path });
      return "Done.";
    }
    if (name === "search_web") {
      let result = "No more searches this time.";
      if (++searches <= MAX_SEARCHES) {
        const body = await postToModel({ model, reasoning: { effort: "low" }, instructions: SEARCH_INSTRUCTIONS, input: `Search for: ${args.query}\nLooking for: ${args.looking_for}\n${now.split(",")[0]}.`, tools: [{ type: "web_search" }] });
        addUsage(searchUsage, usageOf(body));
        result = textOf(body) ?? "Nothing found.";
      }
      work.push({ tool: "search_web", detail: args.query, result });
      return result;
    }
    const refused = refusal(args, actions);
    if (refused) work.push({ tool: "held", detail: `${args.day}, ${args.thread}: ${args.title || args.push || args.idea}`, result: refused });
    else actions.push(args);
    return refused ?? "Sent.";
  };
  const file = `${new Date().toISOString().replace(/[:.]/g, "-")}.${step}.json`;
  const { note, usage } = await runAgentLoop({ callModel: (body, signal) => postToModel(body, signal), model, effort, instructions: systemPrompt(prompt), input, tools: TOOLS[step], handle, cacheKey: `lab-${file}` });
  addUsage(usage, searchUsage);
  const tokens = { ...usage, costCents: costCents(model, usage, Math.min(searches, MAX_SEARCHES)) };

  if (step === "heartbeat") {
    fs.mkdirSync(workspaceDir(sample), { recursive: true });
    fs.writeFileSync(seenFile, JSON.stringify([...all.a, ...all.b]));
  }
  const beat: Beat = { kind: step, file, time: new Date().toISOString(), model, effort, prompt, fresh: fresh.a.length + fresh.b.length, work, actions, note, tokens };
  fs.mkdirSync(path.join(runsDir, sample), { recursive: true });
  fs.writeFileSync(path.join(runsDir, sample, file), `${JSON.stringify(beat, null, 2)}\n`);
  return beat;
}
