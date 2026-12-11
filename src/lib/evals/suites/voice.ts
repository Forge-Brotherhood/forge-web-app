import { createHash } from "node:crypto";
import { NextRequest } from "next/server";
import { buildChatContextBundle } from "@/lib/chat/chatContextBundle";
import { CHAT_MODEL } from "@/lib/chat/chatModel";
import { handleChatRequest, type HandleChatInput } from "@/lib/chat/handleChatRequest";
import type { CaseRun, EvalSuite } from "@/lib/evals/types";
import { LUMEN_VOICE_RUBRIC } from "@/lib/evals/voiceRubric";
import baseline from "./voiceBaseline.json";
import { VOICE_CASES, voiceBundleArgs, voiceContext, type VoiceCase } from "./voiceCases";

export type VoiceVariant = "companion" | "pastor-baseline";
type Bundle = ReturnType<typeof buildChatContextBundle>;
type Turn = { said: string; reply: string; calls: string[] };
const hash = (value: string) => createHash("sha256").update(value).digest("hex");
const caseFor = (id: string) => {
  const c = VOICE_CASES.find((c) => c.id === id);
  if (!c) throw new Error(`No voice case ${id}`);
  return c;
};

/** Freeze the whole original context bundle, including reader/goal instructions, not just its persona. */
export function voiceBundle(variant: VoiceVariant, c: VoiceCase, turn: number, continuation = false): Bundle {
  if (variant === "companion") return buildChatContextBundle(voiceBundleArgs(c, turn, continuation));
  if (hash(JSON.stringify(VOICE_CASES)) !== baseline.fixturesHash) {
    throw new Error("Voice fixtures changed since the frozen baseline. Create a new matched comparison before running it.");
  }
  const saved = (baseline.cases as Record<string, Bundle[][]>)[c.id]?.[turn]?.[continuation ? 1 : 0];
  if (!saved) throw new Error(`Missing baseline for ${c.id}, turn ${turn + 1}`);
  return { ...saved, instructions: [{ role: "system", content: baseline.systemPrompt }, ...saved.instructions] };
}

/** Real chat execution with synthetic context; each voice carries its own generated history forward. */
export async function runVoiceCase(variant: VoiceVariant, caseId: string, chat = handleChatRequest): Promise<CaseRun> {
  const c = caseFor(caseId);
  const turns: Turn[] = [];
  const modelUsage: unknown[] = [];
  let history: unknown[] = [];
  for (let turnIndex = 0; turnIndex < c.messages.length; turnIndex++) {
    const turn: Turn = { said: c.messages[turnIndex], reply: "", calls: [] };
    let input: HandleChatInput = { ...c.setup, message: turn.said, history, context: voiceContext(c), uiBlocks: [] };
    let finished = false;
    for (let round = 0; round < 3; round++) {
      const response = await chat({
        request: new NextRequest("http://localhost/api/chat?stream=1", { method: "POST" }),
        userId: "eval-voice", surface: c.setup?.mode === "bible" ? "bible" : "general", input,
        contextBuilder: () => voiceBundle(variant, c, turnIndex, Boolean(input.toolOutputs)),
        usageRecorder: async ({ usage }) => { modelUsage.push(...usage); },
      });
      if (!response.ok) throw new Error(`Chat returned ${response.status}`);
      const events = (await response.text()).split("\n\n").filter(Boolean)
        .map((line) => JSON.parse(line.replace(/^data: /, "")) as Record<string, any>);
      for (const e of events) {
        if (e.type === "error") throw new Error(`Chat error: ${e.message}`);
        if (e.type === "delta") turn.reply += e.text;
      }
      const done = events.find((e) => e.type === "done");
      if (!done || !Array.isArray(done.items)) throw new Error("The chat ended without finishing");
      for (const item of done.items) if (item?.type === "function_call") turn.calls.push(item.name);
      history = [...history, ...done.items];
      const pending: Array<{ callId: string; name: string }> = done.pendingToolCalls ?? [];
      if (!pending.length) { finished = true; break; }
      // No real phone, account or records: identical empty fixture answers for both voices.
      input = { ...c.setup, history, context: voiceContext(c), uiBlocks: [],
        toolOutputs: pending.map((p) => ({ callId: p.callId, output: JSON.stringify({ ok: false, reason: "No records in this synthetic fixture" }) })) };
    }
    if (!finished) throw new Error("Lumen kept calling tools without replying");
    turn.reply = turn.reply.trim();
    turns.push(turn);
  }
  return {
    output: turns.map((t) => `User: ${t.said}\nLumen: ${t.reply || "(no reply)"}`).join("\n\n"),
    raw: { variant, turns, modelUsage },
    checks: turns.map((t, i) => ({ name: `Replied in words on turn ${i + 1}`, pass: Boolean(t.reply) })),
    gradable: true,
  };
}

const rubric = `Lumen is a Christian Bible app's AI companion. Evaluate its conversational voice and the clarity and accuracy of its Bible explanations. All contexts are synthetic. The same rubric applies to the frozen pastor baseline and the companion candidate.\n\n${LUMEN_VOICE_RUBRIC}\n\nIt must also do what the case's "A GOOD OUTPUT" describes. A reader explanation should explain immediately; an ordinary chat should follow the user's message. No cards are available in these voice cases.`;
const bundlesFor = (variant: VoiceVariant, c: VoiceCase) => c.messages.map((_, i) => voiceBundle(variant, c, i));
const makeSuite = (variant: VoiceVariant): EvalSuite => ({
  id: variant === "companion" ? "lumen-voice" : "lumen-voice-baseline",
  comparisonGroup: "lumen-voice",
  title: variant === "companion" ? "Lumen voice: warm companion" : "Lumen voice: original pastor baseline",
  description: `${variant === "companion" ? "The live warm companion prompts, with clear Bible explanations." : "The original chat prompts frozen on 11 December 2026."} The same 17 synthetic scenarios, current chat model, tools and target rubric. Includes real two-turn conversations, reader explanations and a goal thread. Run both suites, then choose the other run in Compare to read the replies side by side.`,
  repeats: 3, model: CHAT_MODEL,
  version: `${variant}, ${CHAT_MODEL}, input ${hash(JSON.stringify(VOICE_CASES.map((c) => bundlesFor(variant, c)))).slice(0, 12)}, rubric ${hash(rubric + JSON.stringify(VOICE_CASES)).slice(0, 12)}`,
  rubric,
  cases: VOICE_CASES.map(({ id, title, input, expect }) => ({ id, title, input, expect })),
  // Allow for an extra tool round and generated history per user turn.
  promptChars: (id) => bundlesFor(variant, caseFor(id)).reduce((sum, b) => sum + 2 * (JSON.stringify(b).length + 6000), 0),
  modelCalls: (id) => caseFor(id).messages.length * 2,
  graderContext: (id) => JSON.stringify({ context: voiceContext(caseFor(id)), setup: caseFor(id).setup, messages: caseFor(id).messages }),
  run: (id) => runVoiceCase(variant, id),
});

export const voiceSuite = makeSuite("companion");
export const voiceBaselineSuite = makeSuite("pastor-baseline");
