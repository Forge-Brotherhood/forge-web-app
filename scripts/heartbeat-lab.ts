#!/usr/bin/env npx tsx
/**
 * The heartbeat lab: a prototype of the reflection step of the rebuilt heartbeat, to judge what the
 * model makes of a person before any of it is built. It reads one sample (plain text files), asks the
 * model to reflect on it in free prose, and writes a report of what went in and what came out.
 * Nothing is read from the database or the vault, and nothing reaches a user.
 *
 * Usage:
 *   npx tsx scripts/heartbeat-lab.ts <sample> [--dry] [--remember]
 *
 * <sample> is a folder in scripts/heartbeat-lab/samples. --dry prints what the model would be sent and
 * calls nothing. --remember saves the portrait the run wrote as the sample's portrait.md, so the next
 * run builds on it. Needs OPENAI_API_KEY. CHAT_MODEL picks the model; HEARTBEAT_LAB_EFFORT the
 * reasoning effort (default medium). See scripts/heartbeat-lab/README.md.
 */

import * as fs from "fs";
import * as path from "path";
import { CHAT_MODEL } from "@/lib/chat/chatModel";
import { GUIDE_SOUL } from "@/lib/guide/soul";

const PORTRAIT_MARK = "=== PORTRAIT ===";

const TASK = `
THIS IS NOT A CONVERSATION
This is your own quiet time between conversations. You are looking over what one person has been doing lately and what is going on around them, and thinking about how to help them take a next step toward a more godly life. Nothing you write here is shown to them as written. It is your thinking; a later step decides what reaches them, and how.

You are given three things:
- ABOUT THEM: what they have read, written, underlined and talked over with you lately, as dated entries. Each entry has an id in square brackets.
- AROUND THEM: what is happening at their church, in their community and on their calendar, in the same form.
- YOUR PORTRAIT SO FAR: what you understood about this person the last time you looked, if there was a last time.

Write freely, in plain prose, at whatever length the person deserves. First the reflection: where this person seems to be heading and what they seem to want; any connection you see between what is in them and what is around them, including ones they would not have thought to look for; and what, if anything, you would offer them now, and why. When you draw on an entry, cite its id in square brackets so the connection can be traced. Work only from what the entries say: do not invent events, dates or things they said. If nothing is worth offering now, say so and say what you are waiting for. Staying quiet is often right.

Then, on a line of its own, write ${PORTRAIT_MARK} and under it rewrite your portrait of this person, in about 300 words: who they are, where they are growing, what they are carrying, what you have offered and how it landed. It is your memory for next time, so keep what still matters and let go of what does not.
`;

const [sample, ...flags] = process.argv.slice(2);
const samplesDir = path.join(__dirname, "heartbeat-lab", "samples");
const dir = path.join(samplesDir, sample ?? "");
if (!sample || !fs.existsSync(path.join(dir, "inputs-a.md"))) {
  console.error(`Usage: npx tsx scripts/heartbeat-lab.ts <sample> [--dry] [--remember]\nSamples: ${fs.readdirSync(samplesDir).join(", ")}`);
  process.exit(1);
}

const read = (file: string): string | null => {
  const full = path.join(dir, file);
  return fs.existsSync(full) ? fs.readFileSync(full, "utf8").trim() : null;
};

const system = `${GUIDE_SOUL.trim()}\n${TASK}`;
const input = [
  `# ABOUT THEM\n\n${read("inputs-a.md")}`,
  `# AROUND THEM\n\n${read("inputs-b.md") ?? "Nothing is known of what is around them."}`,
  `# YOUR PORTRAIT SO FAR\n\n${read("portrait.md") ?? "None yet. This is your first look at this person."}`,
].join("\n\n");

async function reflect(): Promise<string> {
  const openaiApiKey = process.env.OPENAI_API_KEY;
  if (!openaiApiKey) throw new Error("OPENAI_API_KEY not configured");
  const response = await fetch("https://api.openai.com/v1/responses", {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${openaiApiKey}` },
    body: JSON.stringify({
      model: CHAT_MODEL,
      store: false,
      reasoning: { effort: process.env.HEARTBEAT_LAB_EFFORT || "medium" },
      instructions: system,
      input,
      max_output_tokens: 8000,
    }),
  });
  if (!response.ok) throw new Error(`OpenAI API error: ${response.status} ${await response.text()}`);
  const body = (await response.json()) as any;
  const text = (body?.output ?? []).flatMap((item: any) => item?.content ?? []).find((c: any) => c?.type === "output_text")?.text;
  if (typeof text !== "string") throw new Error("No content in OpenAI response");
  return text;
}

async function main() {
  if (flags.includes("--dry")) {
    console.log(`${system}\n\n----- the model is sent -----\n\n${input}`);
    return;
  }
  const output = await reflect();
  const [reflection, portrait] = output.split(PORTRAIT_MARK).map((part) => part.trim());

  const runsDir = path.join(__dirname, "heartbeat-lab", "runs", sample);
  fs.mkdirSync(runsDir, { recursive: true });
  const report = path.join(runsDir, `${new Date().toISOString().replace(/[:.]/g, "-")}.md`);
  fs.writeFileSync(
    report,
    [`# Heartbeat lab: ${sample}`, `Model: ${CHAT_MODEL}`, "## Reflection", reflection, "## Portrait", portrait ?? "(the model wrote none)", "## What the model was sent", input].join("\n\n") + "\n"
  );

  if (flags.includes("--remember") && portrait) fs.writeFileSync(path.join(dir, "portrait.md"), `${portrait}\n`);
  console.log(`${output}\n\nReport: ${report}${flags.includes("--remember") && portrait ? "\nPortrait saved for the next run." : ""}`);
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : error);
  process.exit(1);
});
