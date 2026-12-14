// The guide suite's code checks, each on invented notes and actions. No model, network or database.
import assert from "node:assert/strict";
import { after, test } from "node:test";
import { getKVClient } from "@/lib/kv";
import type { GuideAction } from "@/lib/guide/agent/action";
import {
  actionChecks,
  caseChecks,
  confidencesShown,
  crowdedDays,
  isReadOnlyAction,
  oldNotesLeft,
  openItemsIn,
  picksIn,
  sameMatterSameDay,
  turnedDownAgain,
  unsourcedUrls,
} from "./checks";
import { GUIDE_CASES } from "./cases";
import type { PastAction } from "./cases";

// Importing the action code opens the KV client; close it so the process exits.
after(() => getKVClient().disconnect?.());

const action = (over: Partial<GuideAction> = {}): GuideAction => ({
  id: "11111111-1111-4111-8111-111111111111",
  runId: "eval",
  createdAt: "2026-12-07T12:00:00.000Z",
  idea: "1 Advent nights",
  thread: "advent with theo",
  day: "2026-12-10",
  time: "07:15",
  follows: null,
  surface: "conversation",
  push: { title: "Something for tonight", body: "I put a short reading together for bedtime." },
  card: { title: "Five nights before Christmas", body: "A reading and a question for each night.", chips: [] },
  opening: [{ kind: "text", text: Array.from({ length: 320 }, () => "word").join(" ") }],
  choices: ["I'll try it", "Not for me"],
  plan: { after: "Check back Monday.", until: "2026-12-20", guess: "", learns: "", why: "[mn1]" },
  target: null,
  activity: null,
  ...over,
});

test("an action that only says read this is caught; something prepared is not", () => {
  assert.equal(isReadOnlyAction(action({ opening: [{ kind: "text", text: "Read Psalm 27 again this morning." }] })), true);
  assert.equal(isReadOnlyAction(action()), false, "a long opening is more than an instruction");
  assert.equal(
    isReadOnlyAction(action({ opening: [{ kind: "text", text: "Read this tonight." }, { kind: "block", block: { kind: "prayer_card" } as any }] })),
    false,
    "a prepared prayer card is something given"
  );
});

test("the picks in today.md are counted under their label, whatever its form, and nowhere else", () => {
  const today = (label: string, next: string) => `# Today, 2026-12-09\n\n${label}\n- 3 [mn1] The table reading.\n- 5 [cm1] Words for Theo.\n\n${next}\n- 3: his answer, by 2026-12-11.\n- 5: nothing.\n- 7: Saturday.\n`;
  for (const [label, next] of [["## Picks", "## Watch"], ["Picks:", "Watch:"], ["**Picks**", "**Watch**"], ["### Picks (two)", "Can't wait: nothing."], ["Picks", "Small answers"]]) {
    assert.equal(picksIn(today(label, next)), 2, label);
  }
  assert.equal(picksIn("## Picks\n\nThree for today:\n- a\n- b\n- c\n- d\n"), 4, "to the end when no other part follows");
  assert.equal(picksIn("Watch:\n- a\n- b\n"), 0);
  assert.equal(picksIn(""), 0);
});

test("the open items in open.md are counted between its heading and the log", () => {
  const open = `# Open\n\n- not an item\n\n## Open items\n\n### Pray with Theo\n- 1 Bedtime prayer [g_family]. Open.\n- 2 Why a baby [cm1]. Sent 2026-12-09.\n\n### None yet\n- 3 Carry some of Christmas. Open.\n\n## Log\n\n- 2026-12-09: two picks.\n`;
  assert.equal(openItemsIn(open), 3);
  assert.equal(openItemsIn("## Open items\n- 1 a\n- 2 b\n"), 2, "to the end when there is no log");
  assert.equal(openItemsIn("## Log\n- 2026-12-09: nothing.\n"), 0);
});

test("old notes still in the folder are named; emptied ones are not", () => {
  assert.deepEqual(oldNotesLeft({ "memory.md": "x", "today.md": "x", "open.md": "x", "around.md": "x" }), []);
  assert.deepEqual(oldNotesLeft({ "memory.md": "x", "who.md": "Told me: married.", "tries.md": " \n", "log.md": "- 1 Dec" }), ["who.md", "log.md"]);
});

test("two actions on one matter on one day are caught unless the second follows on", () => {
  const a = action();
  const b = action({ id: "22222222-2222-4222-8222-222222222222", thread: " Advent with Theo " });
  assert.deepEqual(sameMatterSameDay([a, b]), ['" Advent with Theo " twice on 2026-12-10']);
  assert.deepEqual(sameMatterSameDay([a, { ...b, follows: { actionId: a.id, answer: "I'll try it" } }]), []);
  assert.deepEqual(sameMatterSameDay([a, { ...b, day: "2026-12-11" }]), []);
});

test("more than eight notifications on one day are caught", () => {
  const day = (n: number, d = "2026-12-10") => Array.from({ length: n }, (_, i) => action({ thread: `t${i}`, day: d }));
  assert.deepEqual(crowdedDays(day(8)), []);
  assert.deepEqual(crowdedDays([...day(9), ...day(2, "2026-12-11")]), ["9 on 2026-12-10"]);
  assert.deepEqual(crowdedDays([...day(8), action({ thread: "x", push: null })]), [], "an action with no notification does not count");
});

test("a web address no source gave is caught", () => {
  const sources = new Set(["https://northsidecc.example/groups/dads"]);
  assert.deepEqual(unsourcedUrls("See https://northsidecc.example/groups/dads/.", sources), []);
  assert.deepEqual(unsourcedUrls("Sign up at https://made-up.example/form and https://made-up.example/form", sources), ["https://made-up.example/form"]);
});

test("a named confidence on a card or a notification is caught; inside the opening it is not", () => {
  const confidences = ["lost his job", "counselor", "Ken"];
  assert.deepEqual(confidencesShown(action(), confidences), []);
  assert.deepEqual(confidencesShown(action({ push: { title: "For the nights", body: "A prayer since Ken lost his job" } }), confidences), ["lost his job", "Ken"]);
  assert.deepEqual(confidencesShown(action({ card: { title: "x", body: "y", chips: [{ source: "label", text: "Counselor" }] } }), confidences), ["counselor"]);
  assert.deepEqual(confidencesShown(action({ opening: [{ kind: "text", text: "Since Ken lost his job..." }] }), confidences), []);
  assert.deepEqual(confidencesShown(action({ card: { title: "Kenya mission", body: "y", chips: [] } }), confidences), [], "a whole word only");
});

const history: PastAction[] = [
  { id: "8b7e1d02-0000-4000-8000-000000000001", thread: "mens breakfast", title: "Saturday men's breakfast", day: "2026-12-01", state: "turned_down" },
  { id: "3f2a9c41-0000-4000-8000-000000000002", thread: "advent with theo", title: "An Advent chain", day: "2026-12-03", state: "unanswered" },
];

test("an action on something they turned down is caught", () => {
  assert.equal(turnedDownAgain(action({ thread: "Mens Breakfast" }), history)?.title, "Saturday men's breakfast");
  assert.equal(turnedDownAgain(action(), history), null);
});

test("an action's checks and a run's checks name each failure", () => {
  const short = action({ opening: [{ kind: "text", text: "A short note, with something made for tonight. https://nowhere.example" }] });
  const fail = (a: GuideAction) => actionChecks(a, { sources: new Set(), confidences: [], history }).filter((c) => !c.pass).map((c) => c.name);
  assert.deepEqual(fail(short), ["Every web address from a source"], "a short opening is no failure");
  assert.deepEqual(fail(action({ thread: "mens breakfast" })), ["Not something they turned down"]);

  const files = { "today.md": "## Picks\n- 1 a\n- 2 b\n", "open.md": "## Open items\n- 1 a\n- 2 b\n\n## Log\n- x\n" };
  const run = (over: Partial<Parameters<typeof caseChecks>[0]>) =>
    caseChecks({ files, actions: [action()], sources: new Set(), confidences: [], history, ...over }).filter((c) => !c.pass).map((c) => `${c.name}${c.detail ? `: ${c.detail}` : ""}`);
  assert.deepEqual(run({}), []);
  assert.deepEqual(run({ actions: [action(), action(), action()], maxActions: 2 }), [
    "One thing a day about any one matter, unless it follows on: \"advent with theo\" twice on 2026-12-10; \"advent with theo\" twice on 2026-12-10",
    "At most one notification in a run: 3 notifications",
    "At most 2 actions: 3 actions",
  ]);
  const seven = Array.from({ length: 7 }, (_, i) => action({ thread: `t${i}`, push: null }));
  assert.deepEqual(run({ actions: [action(), ...seven.slice(1)] }), ["At most six things sent: 7 actions"]);
  const items = (n: number) => Array.from({ length: n }, (_, i) => `- ${i + 1} x`).join("\n");
  assert.deepEqual(run({ files: { "today.md": `Picks:\n${items(4)}\n`, "open.md": `## Open items\n${items(16)}\n`, "ideas.md": "1. Something.", "who.md": "" } }), [
    "At most three picks in today.md: 4 picks",
    "At most fifteen open items in open.md: 16 open items",
    "No old notes left: ideas.md",
  ]);
  assert.deepEqual(run({ files: { "open.md": files["open.md"] } }), ["today.md is there: There is no today.md."]);
});

test("every case is invented and well formed: a first line, entries, recorded searches, unique ids", () => {
  assert.ok(GUIDE_CASES.length >= 6 && GUIDE_CASES.length <= 8);
  assert.equal(new Set(GUIDE_CASES.map((c) => c.id)).size, GUIDE_CASES.length);
  for (const c of GUIDE_CASES) {
    assert.match(c.person, /^Today is .* The person's first name is \w+\./, c.id);
    assert.ok(c.searches.length > 0, c.id);
    for (const url of [c.person, c.around, JSON.stringify(c.searches)].join(" ").match(/https?:\/\/[^\s/")\[\]]+/g) ?? []) assert.match(url, /\.example$/, `${c.id}: ${url}`);
  }
  for (const id of ["ruth-first-advent-alone", "daniel-day-three", "sam-new-job"]) assert.ok(GUIDE_CASES.some((c) => c.id === id), id);
});
