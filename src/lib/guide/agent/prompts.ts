import { readFileSync } from "node:fs";
import { join } from "node:path";
import { GUIDE_SOUL } from "@/lib/guide/soul";

/**
 * The agent's instructions: the guide's soul, unchanged, then the step's own (prompts/*.md). Read from
 * the project folder at run time; next.config.ts traces the files into the Workflow route.
 */

export type PromptName = "heartbeat" | "actions" | "light";

const PROMPTS_DIR = join(process.cwd(), "src/lib/guide/agent/prompts");

export const systemPrompt = (task: string): string => `${GUIDE_SOUL.trim()}\n\n${task.trim()}\n`;

export const guidePrompt = (name: PromptName): string => systemPrompt(readFileSync(join(PROMPTS_DIR, `${name}.md`), "utf8"));
