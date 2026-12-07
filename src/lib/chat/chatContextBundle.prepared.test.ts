// The guide carries on a conversation it opened from a prepared action (heartbeat-agent-contract.md
// §8): the first live request's `preparedAction` becomes a short section of the system prompt.
// Invented data only.
import assert from "node:assert/strict";
import { test } from "node:test";
import { buildChatContextBundle, chatContextSchema } from "./chatContextBundle";

const preparedAction = {
  idea: "4: a reading and a prayer for the family table",
  thread: "Advent at home",
  plan: {
    after: "If they try it, ask on Thursday how supper went. If not for them, drop it.",
    until: "2026-12-12",
    guess: "They eat together most evenings.",
    learns: "",
    why: "They said supper is the one time they are all together.",
  },
};

const bundle = (context: unknown) =>
  buildChatContextBundle({ context: chatContextSchema.parse(context), entrypoint: "home", mode: "general", isNewConversation: false, message: "We'll try it tonight" });

test("a prepared action adds a section that carries the plan, and leaves out what is empty", () => {
  const system = bundle({ preparedAction }).instructions[1].content as string;
  assert.match(system, /PREPARED CONVERSATION:/);
  assert.match(system, /What it carries out: 4: a reading and a prayer for the family table/);
  assert.match(system, /The matter: Advent at home/);
  assert.match(system, /What you planned to do with each answer: If they try it, ask on Thursday/);
  assert.match(system, /The guess it rests on \(only a guess; let them put you right\): They eat together most evenings\./);
  assert.doesNotMatch(system, /What their answer tells you/);
  assert.match(system, /Never mention the plan/);
});

test("without a prepared action there is no section", () => {
  assert.doesNotMatch(bundle({}).instructions[1].content as string, /PREPARED CONVERSATION/);
});

test("the request is refused when the prepared action is too long", () => {
  assert.equal(chatContextSchema.safeParse({ preparedAction: { ...preparedAction, thread: "x".repeat(81) } }).success, false);
});
