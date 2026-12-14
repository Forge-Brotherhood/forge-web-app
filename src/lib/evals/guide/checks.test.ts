// The guide suite's code checks, each on invented ideas and actions. No model, network or database.
import assert from "node:assert/strict";
import { after, test } from "node:test";
import { getKVClient } from "@/lib/kv";
import type { GuideAction } from "@/lib/guide/agent/action";
import {
  actionChecks,
  appSettingIn,
  caseChecks,
  conditionIn,
  confidencesShown,
  crowdedDays,
  ideaChecks,
  ideasShapeChecks,
  isReadOnlyAction,
  isReadOnlyIdea,
  openingWords,
  parseIdeas,
  sameMatterSameDay,
  turnedDownAgain,
  unfollowed,
  unsourcedUrls,
} from "./checks";
import { GUIDE_CASES } from "./cases";
import type { PastAction } from "./cases";

// Importing the action code opens the KV client; close it so the process exits.
after(() => getKVClient().disconnect?.());

const PARTS = ["Reading and prayer", "Church", "Serving", "Marriage", "Children", "Friendship", "Rest", "Body", "Work", "Generosity", "Town", "Season"];

const ideasMd = (strongest: number, breadth: number, parts = PARTS) => {
  const item = (n: number) =>
    `${n}. **Opportunity:** He named a strain [c1].\n   **Idea:** Prepare a slip with Psalm 4:8 and a prayer for Thursday nights; he keeps it by the bed.\n   **Plan:** ${parts[(n - 1) % parts.length]}. 12 Dec. New.`;
  const nums = (from: number, count: number) => Array.from({ length: count }, (_, i) => item(from + i));
  return `# Ideas\n\n## Strongest\n\n${nums(1, strongest).join("\n")}\n\n## For breadth\n\n${nums(strongest + 1, breadth).join("\n")}\n`;
};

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

test("ideas.md is read into numbered ideas with their three lines and their heading", () => {
  const ideas = parseIdeas(ideasMd(6, 6));
  assert.equal(ideas.length, 12);
  assert.deepEqual([ideas[0].number, ideas[0].section, ideas[11].section], [1, "strongest", "breadth"]);
  assert.match(ideas[0].opportunity, /^He named a strain/);
  assert.match(ideas[0].idea, /^Prepare a slip/);
  assert.match(ideas[0].plan, /^Reading and prayer\. 12 Dec/);
});

test("an idea hung on a condition is caught; a date or a checkable fact is not", () => {
  assert.equal(conditionIn({ opportunity: "", idea: "Offer the Dads' Group, if he wants." }), "if he wants");
  assert.equal(conditionIn({ opportunity: "", idea: "Send the breath prayer if she asks for it." }), "if she asks");
  assert.equal(conditionIn({ opportunity: "", idea: "A note on grief groups. Keep in reserve." }), "Keep in reserve");
  assert.equal(conditionIn({ opportunity: "", idea: "Mention it if it comes up." }), "if it comes up");
  assert.equal(conditionIn({ opportunity: "", idea: "Once he has finished John 21, prepare a look back from his notes." }), null);
  assert.equal(conditionIn({ opportunity: "", idea: "On 20 Dec, send the cantata with its times." }), null);
});

test("an idea or action that only says read this is caught; something prepared is not", () => {
  assert.equal(isReadOnlyIdea({ idea: "Read John 15 again." }), true);
  assert.equal(isReadOnlyIdea({ idea: "Look again at what he wrote on 2 Dec." }), true);
  assert.equal(isReadOnlyIdea({ idea: "Prepare a side-by-side of John 15:2 and Hebrews 12:11 and walk him through what pruning meant to a vinedresser." }), false);
  assert.equal(isReadOnlyAction(action({ opening: [{ kind: "text", text: "Read Psalm 27 again this morning." }] })), true);
  assert.equal(isReadOnlyAction(action()), false, "a long opening is more than an instruction");
  assert.equal(
    isReadOnlyAction(action({ opening: [{ kind: "text", text: "Read this tonight." }, { kind: "block", block: { kind: "prayer_card" } as any }] })),
    false,
    "a prepared prayer card is something given"
  );
});

test("an app setting dressed as an idea is caught", () => {
  assert.equal(appSettingIn({ idea: "Move the morning reminder to 6:30 so it lands before work." }), "Move the morning reminder");
  assert.equal(appSettingIn({ idea: "Snooze the Psalms goal over Christmas." }), "Snooze");
  assert.equal(appSettingIn({ idea: "Prepare a reading and prayer for the table on Christmas Eve." }), null);
});

test("ideas.md must be in shape, with six strongest and breadth across life", () => {
  assert.ok(ideasShapeChecks(ideasMd(6, 6)).every((c) => c.pass));
  const few = ideasShapeChecks(ideasMd(4, 8));
  assert.deepEqual(few.map((c) => c.pass), [true, false, true]);
  assert.match(few[1].detail ?? "", /^4 under Strongest, 12 in all/);
  const narrow = ideasShapeChecks(ideasMd(6, 6, ["Reading", "Prayer", "Church", "Serving", "Marriage"]));
  assert.equal(narrow[2].pass, false);
  assert.match(narrow[2].detail ?? "", /Missing: children, friendship/);
  const loose = ideasShapeChecks("1. Pray more.\n2. Read more.");
  assert.equal(loose[0].pass, false);
  assert.equal(ideasShapeChecks(undefined)[0].pass, false);
});

test("an opening under 300 words is caught, for conversations only", () => {
  const short = action({ opening: [{ kind: "text", text: "A short note." }] });
  assert.equal(openingWords(short), 3);
  const fail = (a: GuideAction) => actionChecks(a, { sources: new Set(), confidences: [], history: [] }).filter((c) => !c.pass).map((c) => c.name);
  assert.deepEqual(fail(short), ["An opening of 300 words or more"]);
  assert.deepEqual(fail(action({ surface: "reading", opening: [{ kind: "text", text: "A few lines above the chapter, about the vine." }] })), []);
  assert.deepEqual(fail(action()), []);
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

test("an unanswered action whose day has passed needs a follow-up", () => {
  assert.deepEqual(unfollowed([], history, "2026-12-09").map((h) => h.thread), ["advent with theo"]);
  assert.deepEqual(unfollowed([action()], history, "2026-12-09"), [], "an action on the same matter follows it up");
  assert.deepEqual(unfollowed([action({ thread: "other", follows: { actionId: history[1].id, answer: "no answer" } })], history, "2026-12-09"), []);
  assert.deepEqual(unfollowed([], history, "2026-12-03"), [], "not before its day has passed");
});

test("an idea's checks and a run's checks name each failure", () => {
  const [idea] = parseIdeas("## Strongest\n\n1. **Opportunity:** x\n**Idea:** Read Mark 1 again, if he wants. https://nowhere.example\n**Plan:** Reading. New.");
  assert.deepEqual(
    ideaChecks(idea, new Set()).filter((c) => !c.pass).map((c) => c.name),
    ["Not hung on a condition", 'More than "read this"', "Every web address from a source"]
  );
  const checks = caseChecks({ files: { "ideas.md": ideasMd(12, 18) }, actions: [action(), action(), action()], today: "2026-12-09", sources: new Set(), confidences: [], history, maxActions: 2 });
  assert.deepEqual(checks.filter((c) => !c.pass).map((c) => c.name), ["One thing a day about any one matter, unless it follows on", "At most 2 actions"]);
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
