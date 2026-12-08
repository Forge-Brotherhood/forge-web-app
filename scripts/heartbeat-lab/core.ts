/**
 * What the parts of the heartbeat lab share: reading and writing samples, calling the model, and
 * gathering what is going on around a person from the web.
 */

import { createHash } from "crypto";
import * as fs from "fs";
import * as path from "path";
import { CHAT_MODEL } from "@/lib/chat/chatModel";
import { GUIDE_SOUL } from "@/lib/guide/soul";

export const DEFAULT_MODEL = CHAT_MODEL;
export const DEFAULT_EFFORT = process.env.HEARTBEAT_LAB_EFFORT || "medium";

export const samplesDir = path.join(__dirname, "samples");
export const runsDir = path.join(__dirname, "runs");
const gatherFile = path.join(__dirname, "gather-community.md");
const SAMPLE_FILES = { a: "inputs-a.md", b: "inputs-b.md" } as const;

export type Sample = { a: string | null; b: string | null };

const read = (file: string): string | null => (fs.existsSync(file) ? fs.readFileSync(file, "utf8").trim() : null);

export const listSamples = (): string[] =>
  fs.readdirSync(samplesDir).filter((name) => fs.existsSync(path.join(samplesDir, name, SAMPLE_FILES.a))).sort();

export const readSample = (sample: string): Sample => ({
  a: read(path.join(samplesDir, sample, SAMPLE_FILES.a)),
  b: read(path.join(samplesDir, sample, SAMPLE_FILES.b)),
});

/** Writes the parts given and leaves the others alone. An empty Inputs B removes its file. */
export function writeSample(sample: string, parts: Partial<Sample>) {
  if (parts.a !== undefined && !parts.a?.trim()) throw new Error("Inputs A cannot be empty.");
  const dir = path.join(samplesDir, sample);
  fs.mkdirSync(dir, { recursive: true });
  for (const key of Object.keys(SAMPLE_FILES) as (keyof Sample)[]) {
    const text = parts[key];
    if (text === undefined) continue;
    const file = path.join(dir, SAMPLE_FILES[key]);
    if (text?.trim()) fs.writeFileSync(file, `${text.trim()}\n`);
    else fs.rmSync(file, { force: true });
  }
}

/** The guide's soul, shared with chat, followed by what it is asked to do here. */
export const systemPrompt = (task: string): string => `${GUIDE_SOUL.trim()}\n\n${task}\n`;

export type ModelOptions = { model?: string; effort?: string };

/** One request to the model, with nothing kept at OpenAI. Answers with the response as it came. */
export async function postToModel(body: object, signal?: AbortSignal): Promise<any> {
  const openaiApiKey = process.env.OPENAI_API_KEY;
  if (!openaiApiKey) throw new Error("OPENAI_API_KEY not configured");
  const response = await fetch("https://api.openai.com/v1/responses", {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${openaiApiKey}` },
    body: JSON.stringify({ store: false, max_output_tokens: 16000, ...body }),
    signal,
  });
  if (!response.ok) throw new Error(`OpenAI API error: ${response.status} ${await response.text()}`);
  return response.json();
}

/** The text the model wrote in a response, if it wrote any. */
export const textOf = (body: any): string | undefined =>
  (body?.output ?? []).flatMap((item: any) => item?.content ?? []).find((c: any) => c?.type === "output_text")?.text;

/** One call to the model. With a schema the answer is JSON of that shape. */
export async function callModel(request: { model: string; effort: string; instructions: string; input: string; schema?: object; tools?: object[] }): Promise<string> {
  const text = textOf(
    await postToModel({
      model: request.model,
      reasoning: { effort: request.effort },
      instructions: request.instructions,
      input: request.input,
      ...(request.tools && { tools: request.tools }),
      ...(request.schema && { text: { format: { type: "json_schema", name: "answer", strict: true, schema: request.schema } } }),
    }),
  );
  if (typeof text !== "string") throw new Error("No content in OpenAI response");
  return text;
}

export const strings = (keys: readonly string[]) => ({
  type: "object",
  properties: Object.fromEntries(keys.map((key) => [key, { type: "string" }])),
  required: keys,
  additionalProperties: false,
});
const FIND_KEYS = ["kind", "title", "when", "where", "what", "cost", "ahead", "url"] as const;
const FINDS_SCHEMA = { type: "object", properties: { finds: { type: "array", items: strings(FIND_KEYS) } }, required: ["finds"], additionalProperties: false };
const FIND_TAGS: Record<string, string> = { event: "evt", serve: "serve", place: "place" };
const isCommunity = (line: string) => line.startsWith("[community:");

/** The person's answers in Inputs A: their replies to what was suggested or assumed. */
export const answersOf = (a: string | null): string[] => (a ?? "").split("\n").filter((line) => line.startsWith("[answer:"));

/** The community entries in Inputs B. */
export const communityOf = (b: string | null): string[] => (b ?? "").split("\n").filter(isCommunity);

/** Inputs B with its community entries replaced by these. */
export const withCommunity = (b: string | null, community: string[]): string =>
  [...(b ?? "").split("\n").filter((line) => line.trim() && !isCommunity(line)), ...community].join("\n");

/** Where to look for what is around a person: the place Inputs A gives, or failing that their church's. */
export function areaOf(sample: Sample): { area: string; fromChurch: boolean } | null {
  const place = sample.a?.split("\n")[0].match(/^Today is [^.]*, in ([^.]+)\./)?.[1];
  if (place) return { area: place, fromChurch: false };
  const church = sample.b?.match(/^\[church:info\] Their church is ([^.]+)\./m)?.[1];
  return church ? { area: `near ${church}`, fromChurch: true } : null;
}

/**
 * Searches the web for what is going on around an area and writes it into the sample's Inputs B as
 * community entries, replacing the ones there. The search is sent the area and the sample's date, and
 * nothing else about the person.
 */
export async function gatherCommunity(sample: string, area: string, options: ModelOptions = {}): Promise<number> {
  const before = readSample(sample);
  const today = before.a?.split("\n")[0].match(/^Today is ([^,.]+)/)?.[1] ?? new Date().toDateString();
  const answer = JSON.parse(
    await callModel({
      model: options.model || DEFAULT_MODEL,
      effort: options.effort || DEFAULT_EFFORT,
      instructions: fs.readFileSync(gatherFile, "utf8").trim(),
      input: `The place: ${area}\nToday: ${today}`,
      schema: FINDS_SCHEMA,
      tools: [{ type: "web_search" }],
    }),
  );
  // The model sometimes adds a link in brackets after a sentence; the source is given once, at the end.
  const flat = (text: string) => text.replace(/\s*\(\[[^\]]*\]\([^)]*\)\)/g, "").replace(/\s+/g, " ").trim().replace(/[.]$/, "");
  const part = (label: string, text: string) => (flat(text) ? `${label}: ${flat(text)}` : "");
  const guess = areaOf(before);
  const entries = [
    `[community:area] What follows was found by searching the web for ${area}, on ${today}. Each entry gives its source; details may have changed since.${guess?.fromChurch && guess.area === area ? " The area is taken from their church. Where they live is not known." : ""}`,
    ...answer.finds.map((find: Record<(typeof FIND_KEYS)[number], string>) => {
      const id = createHash("sha1").update(`${find.title}|${find.when}`).digest("hex").slice(0, 6);
      const parts = [`"${flat(find.title)}"`, part("When", find.when), part("Where", find.where), flat(find.what), part("Cost", find.cost), part("To do ahead", find.ahead)];
      return `[community:${FIND_TAGS[find.kind] ?? "other"}-${id}] ${parts.filter(Boolean).join(". ")}. Source: ${find.url.trim().replace(/[?&]utm_source=openai$/, "")}`;
    }),
  ];
  writeSample(sample, { b: withCommunity(before.b, entries) });
  return answer.finds.length;
}
