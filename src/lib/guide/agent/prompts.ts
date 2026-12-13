import { readFileSync } from "node:fs";
import { join } from "node:path";
import { GUIDE_SOUL } from "@/lib/guide/soul";

/**
 * The agent's instructions: the guide's soul, unchanged, then the step's own (prompts/*.md). The
 * actions step and the quick pass then share writing.md: what the app can do, the opening message
 * and send_action's fields. Read from the project folder at run time; next.config.ts traces the files
 * into the Workflow route.
 */

export type PromptName = "heartbeat" | "actions" | "quick" | "light" | "lead_in";

const PROMPTS_DIR = join(process.cwd(), "src/lib/guide/agent/prompts");
const read = (file: string) => readFileSync(join(PROMPTS_DIR, file), "utf8").trim();

export const systemPrompt = (task: string): string => `${GUIDE_SOUL.trim()}\n\n${task.trim()}\n`;

/** The sections of actions.md a quick pass shares with the actions step, by their headings. */
const QUICK_SHARES = ["JUDGE", "ONE THING A DAY ABOUT ANY ONE MATTER", "WHAT SHOULD NOT WAIT"];

/** The named sections of a prompt, in its order. A section runs from its heading (a line in capitals) to the next. */
export function sectionsOf(text: string, titles: string[]): string {
  const parts = text.split(/\n(?=[A-Z][A-Z ,'’]*\n)/);
  return parts.filter((part) => titles.includes(part.split("\n")[0].trim())).map((part) => part.trim()).join("\n\n");
}

export const guidePrompt = (name: PromptName): string => {
  if (name === "actions") return systemPrompt(`${read("actions.md")}\n\n${read("writing.md")}`);
  if (name === "lead_in") return systemPrompt(read("lead-in.md"));
  if (name === "quick") return systemPrompt(`${read("quick.md")}\n\n${sectionsOf(read("actions.md"), QUICK_SHARES)}\n\n${read("writing.md")}`);
  return systemPrompt(read(`${name}.md`));
};
