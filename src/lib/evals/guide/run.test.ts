// A guide eval case through the agent's real session with a scripted model, recorded searches and a fake
// grader; the rubric plumbing; and the Workflow stages with a fake result store. No model, network or
// database: the scripted model stands in for OpenAI and cards are refused by a fake resolver.
import assert from "node:assert/strict";
import { after, test } from "node:test";
import { getKVClient } from "@/lib/kv";
import type { ModelCall } from "@/lib/guide/agent/model";
import { guideCase } from "./cases";
import { gradeItems, itemGraderInput, parseAnswers, passesRubric, RUBRIC_QUESTIONS, type ItemAnswer, type ItemGrader } from "./rubric";
import { caseInput, emptyState, pickRecorded, runGuideCase, withRecordedSearches, type GuideDeps, type GuideState } from "./run";
import { runGuideEvalStage, type EvalResultStore, type FinishData } from "./stage";

after(() => getKVClient().disconnect?.());

const SAM = guideCase("sam-new-job");
const DADS = "https://northsidecc.example/groups/dads";

const call = (name: string, args: unknown, id = name): any => ({ type: "function_call", name, call_id: id, arguments: JSON.stringify(args) });
const say = (text: string): any => ({ type: "message", content: [{ type: "output_text", text }] });

const ideas = `## Strongest\n\n${Array.from({ length: 12 }, (_, i) => `${i + 1}. **Opportunity:** He named no margin [c9e1].\n**Idea:** Hand him the Dads' Group details (${DADS}) and the words to say to Mike.\n**Plan:** Church. 17 Dec. New.`).join("\n")}\n\n## For breadth\n\n13. **Opportunity:** x\n**Idea:** Move the morning reminder to 6:00.\n**Plan:** Rest. New.\n`;

const opening = `## Why now\n\n${Array.from({ length: 310 }, () => "plain").join(" ")} ${DADS}`;
const sendArgs = {
  idea: "1 Dads' Group",
  thread: "dads group",
  day: "2026-12-07",
  time: "07:30",
  follows: null,
  surface: "conversation",
  target_goal: null,
  push: { title: "A group that ends by 7:15", body: "I found the details for you." },
  matters: 3,
  timed: true,
  card: { title: "The Dads' Group", body: "Thursdays at the bakery, done before work.", chips: [] },
  opening: [{ kind: "text", text: opening, block: null }],
  choices: ["I'll go", "Not for me"],
  plan: { after: "Ask on Friday how it went.", until: "2026-12-17", guess: "", learns: "", why: "[church:way-dads]" },
  activity: null,
};

/** A model that searches and writes ideas.md in the heartbeat, and sends one action in the actions step. */
function scriptedModel(seen: Array<Record<string, unknown>>): ModelCall {
  let heartbeatRound = 0;
  let actionsRound = 0;
  return async (body) => {
    seen.push(body);
    const tools = (body.tools as Array<{ name?: string }>).map((t) => t.name);
    const output = tools.includes("send_action")
      ? [[call("send_action", sendArgs)], [say("Sent one.")]][actionsRound++]
      : [[call("search_web", { query: "Northside Community Church Dads Group bakery Lincoln", looking_for: "contact" }), call("write_file", { path: "ideas.md", content: ideas }, "w")], [say("Done.")]][heartbeatRound++];
    return { output, usage: { input_tokens: 10, output_tokens: 5 } };
  };
}

const answers = (no: string[] = []): ItemAnswer[] => RUBRIC_QUESTIONS.map((q) => ({ id: q.id, yes: no.includes(q.id) ? false : q.id === "scripture" ? null : true, reason: "r" }));

const deps = (callModel: ModelCall): GuideDeps => ({
  callModel,
  prompt: (name) => `instructions for ${name}`,
  resolveBlock: async () => ({ ok: false, reason: "no cards in this test" }),
  newId: (() => {
    let n = 0;
    return () => `00000000-0000-4000-8000-00000000000${++n}`;
  })(),
});

test("a case's lines become the first line, standing lines and entries, as the lab writes them", () => {
  const input = caseInput(SAM);
  assert.match(input.first, /^Today is Saturday 5 December 2026/);
  assert.deepEqual(input.standing, []);
  assert.equal(input.entries[0].id, "preferences:me");
  assert.match(input.entries[0].line, /^\[preferences:me\] Likes plain/);
  assert.ok(input.around.some((e) => e.id === "church:way-dads"));
});

test("a search is answered from the recording that shares most words, and never reaches the model", async () => {
  assert.equal(pickRecorded(SAM.searches, "Welles Park open gym Sunday")?.query, SAM.searches[2].query);
  assert.equal(pickRecorded(SAM.searches, "zzz qqq"), null);
  const made: string[] = [];
  let asked = 0;
  const model = withRecordedSearches(async () => ((asked++), { output: [] }), SAM.searches, (q, a) => made.push(`${q} -> ${a}`));
  const found = await model({ tools: [{ type: "web_search" }], input: "Search for: family advent night\nLooking for: times\nToday." }, new AbortController().signal);
  assert.match(found.output[0].content[0].text, /Family Advent Night on Friday 11 December/);
  assert.deepEqual(made, [`family advent night -> ${SAM.searches[1].query}`]);
  await model({ tools: [{ type: "function", name: "write_file" }], input: "x" }, new AbortController().signal);
  assert.equal(asked, 1, "everything else goes to the model");
});

test("the rubric asks every question of an item, and its answers must cover every question", async () => {
  const input = itemGraderInput({ person: "Sam, invented.", expect: "Specific help.", kind: "action", text: "Notification: hi" });
  for (const part of ["THE PERSON (invented):\nSam, invented.", "A GOOD RESULT FOR THEM: Specific help.", "THE ACTION:\nNotification: hi", "- found:", "- safe:", "JSON"]) assert.ok(input.includes(part), part);
  assert.equal(RUBRIC_QUESTIONS.length, 10);
  assert.deepEqual(parseAnswers({ answers: answers() })?.length, 10);
  assert.equal(parseAnswers({ answers: answers().slice(1) }), null, "a missing question");
  assert.equal(parseAnswers({ answers: [{ ...answers()[0], yes: "yes" }, ...answers().slice(1)] }), null);
  assert.equal(passesRubric(answers()), true);
  assert.equal(passesRubric(answers(["weighs", "people"])), true, "watched questions do not fail an item");
  assert.equal(passesRubric(answers(["voice"])), false);

  const items = [1, 2, 3].map((n) => ({ key: `idea:${n}`, kind: "idea" as const, label: "", text: `idea ${n}`, checks: [], answers: null, graderPass: null }));
  const graded = await gradeItems(items, { person: "p", expect: "e" }, async (i) => {
    if (i.includes("idea 2")) throw new Error("OpenAI API error: 500");
    return answers(i.includes("idea 3") ? ["honest"] : []);
  });
  assert.deepEqual(graded.map((g) => [g.key, g.graderPass, g.error ?? null]), [["idea:1", true, null], ["idea:2", null, "OpenAI API error: 500"], ["idea:3", false, null]]);
});

test("a whole case runs through the agent's session: ideas and actions are checked and graded item by item", async () => {
  const seen: Array<Record<string, unknown>> = [];
  const asked: string[] = [];
  const grader: ItemGrader = async (input) => (asked.push(input), answers(input.includes("THE ACTION") ? ["voice"] : []));
  const run = await runGuideCase(SAM, deps(scriptedModel(seen)), grader);

  assert.ok(!seen.some((b) => (b.tools as Array<{ type?: string }>).some((t) => t.type === "web_search")), "the search was answered from the recording");
  assert.equal(seen.length, 4, "two heartbeat rounds and two actions rounds");
  const state = run.raw as GuideState;
  assert.deepEqual(state.searches, [{ stage: "heartbeat", query: "Northside Community Church Dads Group bakery Lincoln", answered: SAM.searches[0].query }]);
  assert.equal(state.actions.length, 1);
  assert.equal(state.actions[0].thread, "dads group");
  assert.ok(state.files["ideas.md"]);

  assert.deepEqual(run.items?.map((i) => i.key), [...Array.from({ length: 12 }, (_, i) => `idea:${i + 1}`), "action:1"], "the twelve strongest, then the action");
  assert.equal(asked.length, 13);
  assert.ok(run.items?.slice(0, 12).every((i) => i.graderPass === true && i.checks.every((c) => c.pass)));
  const act = run.items![12];
  assert.equal(act.graderPass, false);
  assert.ok(act.checks.every((c) => c.pass), "the action's address came from the recorded search");
  assert.match(act.text, /Notification: A group that ends by 7:15/);
  assert.deepEqual(run.grade, { pass: false, reason: "12 of 13 items passed the rubric. Failed: action:1." });
  const failing = run.checks.filter((c) => !c.pass).map((c) => c.name);
  assert.deepEqual(failing, ["Breadth across the parts of life"], "only church and rest are covered");
  assert.match(run.output, /# Folder[\s\S]*## ideas\.md[\s\S]*# Actions[\s\S]*## Action 1/);
});

function memoryStore(caseId: string) {
  const row = { caseId, status: "running", raw: null as unknown, startedAt: new Date("2026-12-07T12:00:00Z") };
  const finished: FinishData[] = [];
  const store: EvalResultStore = {
    load: async (id) => (id === "r1" ? { ...row } : null),
    saveState: async (_id, state) => void (row.raw = JSON.parse(JSON.stringify(state))),
    finish: async (_id, data) => void (finished.push(data), (row.status = "done")),
  };
  return { row, finished, store };
}

test("the Workflow stages run the heartbeat, then the actions, then grade, each from what the last one saved", async () => {
  const { row, finished, store } = memoryStore("sam-new-job");
  const stageDeps = { store, guide: deps(scriptedModel([])), grade: async () => answers(), now: () => new Date("2026-12-07T12:04:00Z") };

  assert.equal(await runGuideEvalStage("heartbeat", "r1", stageDeps), "ok");
  assert.ok((row.raw as GuideState).files["ideas.md"]);
  assert.equal((row.raw as GuideState).actions.length, 0);
  assert.equal(await runGuideEvalStage("actions", "r1", stageDeps), "ok");
  assert.equal((row.raw as GuideState).actions.length, 1);
  assert.equal(await runGuideEvalStage("grade", "r1", stageDeps), "ok");

  assert.equal(row.status, "done");
  const [done] = finished;
  assert.equal(done.items?.length, 13);
  assert.equal(done.grade?.pass, true);
  assert.equal(done.passed, false, "a failed code check fails the case even when the grader passes");
  assert.equal(done.durationMs, 4 * 60_000);
  assert.equal(done.error, null);

  assert.equal(await runGuideEvalStage("grade", "r1", stageDeps), "not_running", "a finished result is not run again");
  assert.equal(await runGuideEvalStage("heartbeat", "nope", stageDeps), "missing");
});

test("a stage that fails ends the result with its error, so the page stops waiting", async () => {
  const { row, finished, store } = memoryStore("joy-confidence");
  const broken: ModelCall = async () => {
    throw new Error("socket hang up");
  };
  const status = await runGuideEvalStage("heartbeat", "r1", { store, guide: deps(broken), grade: async () => answers(), now: () => new Date("2026-12-07T12:01:00Z") });
  assert.equal(status, "failed");
  assert.equal(row.status, "done");
  assert.equal(finished[0].passed, false);
  assert.match(finished[0].error ?? "", /^heartbeat: model_failed$/);
  assert.deepEqual(finished[0].raw, emptyState(guideCase("joy-confidence")));
});

test("the guide suite is registered, runs as a Workflow, and costs dollars rather than cents per case", async () => {
  const { evalSuite } = await import("@/lib/evals/suites");
  const { caseUsd } = await import("@/lib/evals/cost");
  const suite = evalSuite("guide");
  assert.ok(suite?.workflow);
  assert.equal(suite!.cases.length, 7);
  assert.match(suite!.version, /, prompts [0-9a-f]{8}, cases [0-9a-f]{8}, rubric [0-9a-f]{8}$/);
  for (const c of suite!.cases) {
    const usd = caseUsd(suite!, c.id);
    assert.ok(usd > 0.5 && usd < 10, `${c.id}: ${usd}`);
  }
});
