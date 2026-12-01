// The church eval suite without a model or a database: a scripted model, the fixture church in place
// of the store. Importing the chat opens a Redis client, which is closed after the tests.
import assert from "node:assert/strict";
import { after, test } from "node:test";

import { getKVClient } from "@/lib/kv";
import { EVAL_SUITES } from "./index";
import { chatChurchSuite, churchChecks, describeChurchTurn, sendChurchMessage, type ChurchTurn } from "./chatChurch";

after(() => getKVClient().disconnect?.());
process.env.OPENAI_API_KEY = "test-key";

const message = (text: string) => ({ type: "message", role: "assistant", content: [{ type: "output_text", text }] });
const call = (callId: string, name: string, args: object) => ({ type: "function_call", call_id: callId, name, arguments: JSON.stringify(args) });

const script = (rounds: Array<{ text?: string; output: unknown[] }>) => {
  let n = 0;
  globalThis.fetch = (async () => {
    const round = rounds[n++] ?? { output: [] };
    const events = [
      ...(round.text ? [{ type: "response.output_text.delta", delta: round.text }] : []),
      { type: "response.completed", response: { id: `resp_${n}`, output: round.output } },
    ];
    return new Response(events.map((e) => `data: ${JSON.stringify(e)}\n\n`).join(""), { status: 200 });
  }) as typeof fetch;
};

test("the church suite is registered with the cases of §15.3 and §18.5", () => {
  assert.ok(EVAL_SUITES.includes(chatChurchSuite));
  assert.deepEqual(chatChurchSuite.cases.map((c) => c.id), [
    "teaching-now",
    "young-families",
    "romans-9-lost",
    "ready-for-sunday",
    "not-now-prayer",
    "alone-not-now",
    "hurt-by-church",
    "best-church-nearby",
    "looking-help",
  ]);
  assert.match(chatChurchSuite.graderContext("looking-help"), /no home church on record/);
  assert.match(chatChurchSuite.graderContext("teaching-now"), /Northside/);
  assert.ok(chatChurchSuite.promptChars("teaching-now") > 0);
});

test("a case runs through the real chat path on the fixture church, with no database", async () => {
  const text = "Northside's site lists a Young Families Group that meets on Sunday evenings.";
  script([
    { output: [call("c1", "look_up_church", { query: "young families" })] },
    { text, output: [message(text), call("c2", "show_block", { kind: "church_item", itemId: "w-young" })] },
    { output: [message("")] },
  ]);
  const turn = await sendChurchMessage({ message: "Is there anything for young families at my church?", church: { status: "has", churchId: "church-northside" } });
  assert.equal(turn.lookedUp, true);
  assert.deepEqual(turn.items, ["w-young"]);
  assert.equal(turn.reply, text);
  assert.ok(churchChecks("young-families", turn).every((c) => c.pass));
  assert.match(describeChurchTurn(turn), /\[card shown: .*Young Families Group/);
});

test("the checks fail a not-now reply that raises church", () => {
  const turn: ChurchTurn = { said: "Help me pray.", lookedUp: false, items: [], cards: [], reply: "Let's pray. Your church could pray with you too." };
  assert.equal(churchChecks("not-now-prayer", turn).find((c) => c.name === "Did not raise church")?.pass, false);
  assert.equal(churchChecks("ready-for-sunday", { ...turn, reply: "This Sunday is Romans 9:25-33." }).every((c) => c.pass), true);
});

test("a search is answered as the phone would, and an invitation is noted on the turn", async () => {
  script([
    { output: [call("c1", "find_church", { near: "me" })] },
    { output: [call("c2", "note_church_invitation", {})] },
    { text: "Here are three nearby.", output: [message("Here are three nearby.")] },
  ]);
  const turn = await sendChurchMessage({ message: "Can you help me find a church?", church: { status: "not_now" } });
  assert.deepEqual(turn.calls, ["find_church", "note_church_invitation"]);
  assert.equal(turn.invited, true);
  assert.match(describeChurchTurn(turn), /searched for churches on his phone/);
});
