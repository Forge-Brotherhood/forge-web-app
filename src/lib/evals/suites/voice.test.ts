import assert from "node:assert/strict";
import { after, afterEach, test } from "node:test";
import { getKVClient } from "@/lib/kv";
import { chatRequestFields } from "@/lib/chat/handleChatRequest";
import { canCompareSuites } from "@/lib/evals/compare";
import { caseUsd } from "@/lib/evals/cost";
import { runItem } from "@/lib/evals/runner";
import { VOICE_CASES } from "./voiceCases";
import { runVoiceCase, voiceBaselineSuite, voiceBundle, voiceSuite } from "./voice";

const originalFetch = globalThis.fetch;
const originalKey = process.env.OPENAI_API_KEY;
process.env.OPENAI_API_KEY = "test-key";
afterEach(() => { globalThis.fetch = originalFetch; });
after(() => {
  if (originalKey === undefined) delete process.env.OPENAI_API_KEY;
  else process.env.OPENAI_API_KEY = originalKey;
  getKVClient().disconnect?.();
});

const message = (text: string) => ({ type: "message", role: "assistant", content: [{ type: "output_text", text }] });
const mockModel = (rounds: Array<{ text?: string; output?: unknown[] }>) => {
  const bodies: Array<{ input: Array<Record<string, any>>; store: boolean }> = [];
  globalThis.fetch = (async (_url, init) => {
    bodies.push(JSON.parse(String(init?.body)));
    const round = rounds[bodies.length - 1] ?? {};
    const events = [
      ...(round.text ? [{ type: "response.output_text.delta", delta: round.text }] : []),
      { type: "response.completed", response: { id: `response-${bodies.length}`, output: round.output ?? [message(round.text ?? "")], usage: { input_tokens: 10, output_tokens: 5 } } },
    ];
    return new Response(events.map((e) => `data: ${JSON.stringify(e)}\n\n`).join(""));
  }) as typeof fetch;
  return bodies;
};

test("the frozen baseline preserves every original task prompt while inputs and rubric match", () => {
  assert.deepEqual(voiceSuite.cases, voiceBaselineSuite.cases);
  assert.equal(voiceSuite.rubric, voiceBaselineSuite.rubric);
  assert.equal(voiceSuite.model, voiceBaselineSuite.model);
  for (const c of VOICE_CASES) for (let i = 0; i < c.messages.length; i++) for (const continuation of [false, true]) {
    const old = voiceBundle("pastor-baseline", c, i, continuation);
    const current = voiceBundle("companion", c, i, continuation);
    assert.deepEqual(old.input, current.input, c.id);
    assert.equal(old.injectedInstructions, current.injectedInstructions, c.id);
    assert.match(String(old.instructions[0].content), /a pastor who knows them well/);
    assert.doesNotMatch(String(old.instructions[0].content), /YOUR VOICE: WARM COMPANION/);
    assert.match(String(current.instructions[0].content), /YOUR VOICE: WARM COMPANION/);
  }
  assert.notEqual(voiceSuite.version, voiceBaselineSuite.version);
  // A client cannot override either the fixed or task prompts through JSON input.
  assert.equal("contextBuilder" in chatRequestFields, false);
  assert.equal("usageRecorder" in chatRequestFields, false);
});

test("only matching suites with the same target rubric can be compared", () => {
  assert.ok(canCompareSuites(voiceSuite, voiceBaselineSuite));
  assert.ok(canCompareSuites(voiceSuite, voiceSuite));
  assert.equal(canCompareSuites(voiceSuite, { ...voiceBaselineSuite, comparisonGroup: undefined }), false);
  assert.equal(canCompareSuites(voiceSuite, { ...voiceBaselineSuite, rubric: "different target" }), false);
  assert.equal(canCompareSuites(voiceSuite, undefined), false);
  assert.ok(caseUsd(voiceSuite, "follow-up") > caseUsd(voiceSuite, "prayer-gap"));
});

test("both voices use real chat and carry their own generated replies into the second turn", async () => {
  for (const variant of ["pastor-baseline", "companion"] as const) {
    const first = `First answer for ${variant}.`;
    const second = `Second answer for ${variant}.`;
    const bodies = mockModel([{ text: first }, { text: second }]);
    const run = await runVoiceCase(variant, "follow-up");
    assert.equal(bodies.length, 2);
    assert.ok(bodies.every((b) => b.store === false));
    assert.ok(bodies[1].input.some((i) => i.role === "assistant" && JSON.stringify(i).includes(first)));
    assert.match(run.output, new RegExp(second));
    assert.ok(run.checks.every((c) => c.pass));
    assert.equal((run.raw as { modelUsage: unknown[] }).modelUsage.length, 2);
    const system = String(bodies[0].input[0].content);
    if (variant === "companion") assert.match(system, /YOUR VOICE: WARM COMPANION/);
    else assert.match(system, /a pastor who knows them well/);
  }
});

test("tool continuations preserve the baseline and history without a real phone", async () => {
  const bodies = mockModel([
    { output: [{ type: "function_call", name: "get_verse_notes", call_id: "notes", arguments: JSON.stringify({ bookId: "JHN", chapter: 15 }) }] },
    { text: "Jesus compares staying connected to him to a branch growing on a vine." },
  ]);
  const run = await runVoiceCase("pastor-baseline", "abide");
  assert.equal(bodies.length, 2);
  assert.ok(bodies[1].input.some((i) => i.type === "function_call_output" && i.call_id === "notes"));
  assert.match(String(bodies[1].input[0].content), /a pastor who knows them well/);
  assert.ok(run.checks.every((c) => c.pass));
});

test("an empty reply cannot pass even if the grader approves it", async () => {
  mockModel([{}]);
  const result = await runItem(voiceSuite, "celebration", 1, async () => ({ pass: true, reason: "Stub grader" }));
  assert.equal(result.passed, false);
  assert.equal(result.checks[0].pass, false);
});

test("transport errors become failed results rather than successful empty conversations", async () => {
  globalThis.fetch = (async () => new Response("unavailable", { status: 503 })) as typeof fetch;
  const result = await runItem(voiceSuite, "prayer-gap", 1, async () => { throw new Error("must not grade"); });
  assert.equal(result.passed, false);
  assert.ok(result.error);
  assert.equal(result.grade, null);
});
