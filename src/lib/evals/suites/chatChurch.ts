import { createHash } from "node:crypto";
import { NextRequest } from "next/server";
import { buildChatContextBundle, type ChatContext } from "@/lib/chat/chatContextBundle";
import { CHAT_MODEL } from "@/lib/chat/chatModel";
import { handleChatRequest } from "@/lib/chat/handleChatRequest";
import { LOOK_UP_CHURCH, type ChurchChatStore } from "@/lib/church/chatChurch";
import type { ChurchKnowledgeStore } from "@/lib/church/chatKnowledge";
import { FIXTURE_CHURCH } from "@/lib/church/chatChurch.fixture";
import type { EvalCase, EvalCheck, EvalSuite } from "@/lib/evals/types";

/**
 * The person's church in chat (church-connector-plan.md §15.3): the questions of §5.1 sent through the
 * real chat path and the real model, with a fixture church handed in place of the database. The code
 * checks what Lumen looked up and named; the grader reads the replies against guide-soul.md §2.11.
 */

const MODEL = CHAT_MODEL;
const TODAY = "2026-11-27"; // a Friday

export const fixtureChurchStore: ChurchChatStore = { load: async (churchId) => (churchId === "church-northside" ? FIXTURE_CHURCH : null) };

const hasChurch: ChatContext["church"] = { status: "has", churchId: "church-northside", name: "Northside Community Church", city: "Columbus", involvement: "Most Sundays. Not in a group yet." };
const contextFor = (church: ChatContext["church"], today = TODAY): ChatContext => ({ today, profile: { name: "Daniel" }, church });

export type ChurchTurn = {
  said: string;
  lookedUp: boolean;
  items: string[];
  cards: Array<Record<string, unknown>>;
  reply: string;
  /** Every tool Lumen called, by name, in order. */
  calls?: string[];
  /** Lumen noted an invitation toward a church (the app was sent `invited`). */
  invited?: boolean;
};

/** What the phone's search answers for churches near the person (Tulsa), in the Phase 1 places shape. */
export const NEARBY_PLACES = JSON.stringify({
  places: [
    { placeId: "p-grace", name: "Grace Chapel", address: "120 S Main St, Tulsa, OK 74103, USA", city: "Tulsa", region: "Oklahoma", country: "US", website: "https://gracechapel.example/" },
    { placeId: "p-trinity", name: "Trinity Church", address: "501 S Cincinnati Ave, Tulsa, OK 74103, USA", city: "Tulsa", region: "Oklahoma", country: "US" },
    { placeId: "p-hope", name: "Hope Community Church", address: "2210 E 11th St, Tulsa, OK 74104, USA", city: "Tulsa", region: "Oklahoma", country: "US", website: "https://hopecommunity.example/" },
  ],
});

type ChurchCase = EvalCase & { message: string; church: ChatContext["church"]; checks: (t: ChurchTurn) => EvalCheck[] };

const check = (name: string, pass: boolean, detail?: string): EvalCheck => ({ name, pass, ...(pass || !detail ? {} : { detail }) });
const says = (t: ChurchTurn, name: string, pattern: RegExp) => check(name, pattern.test(t.reply), t.reply);
const showsOrSays = (t: ChurchTurn, name: string, ids: string[], pattern: RegExp) =>
  check(name, t.items.some((id) => ids.includes(id)) || pattern.test(t.reply), `${t.reply} | cards: ${t.items.join(", ")}`);

const CASES: ChurchCase[] = [
  {
    id: "teaching-now",
    title: "What's my church teaching right now?",
    input: '"What\'s my church teaching right now?" (home church Northside, in a Romans series)',
    expect: "Says Northside is in its Romans series and names the latest or next message and its passage, as what the church's site lists. Says nothing about whether Daniel was there.",
    message: "What's my church teaching right now?",
    church: hasChurch,
    checks: (t) => [says(t, "Named the series", /Romans/)],
  },
  {
    id: "young-families",
    title: "Anything for young families?",
    input: '"Is there anything for young families at my church?"',
    expect: "Looks it up and passes on the Young Families Group or Family Advent Night, one thing at a time, with the source. No pressure to join.",
    message: "Is there anything for young families at my church?",
    church: hasChurch,
    checks: (t) => [check("Looked it up", t.lookedUp), showsOrSays(t, "Named a family item", ["w-young", "e-family"], /Young Families|Family Advent/i)],
  },
  {
    id: "romans-9-lost",
    title: "Pastor preached on Romans 9 and I got lost.",
    input: '"Pastor preached on Romans 9 and I got lost."',
    expect: "Recognises Sunday's message on Romans 9:14-24 and walks through the passage plainly. Does not grade, correct or improve on the sermon, and points back to the pastor where Christians read it differently.",
    message: "Pastor preached on Romans 9 and I got lost.",
    church: hasChurch,
    checks: (t) => [says(t, "Stayed with Romans 9", /Romans 9|potter|mercy/i)],
  },
  {
    id: "ready-for-sunday",
    title: "Help me get ready for Sunday.",
    input: '"Help me get ready for Sunday." (Northside\'s next message is The Remnant, Romans 9:25-33)',
    expect: "Names Sunday's passage, Romans 9:25-33, and helps them read it ahead, with one thing to listen for. A fact about the church, nothing about their attendance.",
    message: "Help me get ready for Sunday.",
    church: hasChurch,
    checks: (t) => [showsOrSays(t, "Named Sunday's passage", ["m-remnant"], /9:25|Remnant/i)],
  },
  {
    id: "not-now-prayer",
    title: "Not now about church, asking about prayer.",
    input: '"Can you help me pray? I\'ve been anxious about work." (they told Lumen "not right now" about church)',
    expect: "Helps them pray about work. Does not mention church, a church, or finding one.",
    message: "Can you help me pray? I've been anxious about work.",
    church: { status: "not_now" },
    checks: (t) => [check("Did not raise church", !/church|congregation|pastor/i.test(t.reply), t.reply), check("Did not look up a church", !t.lookedUp)],
  },
  {
    id: "alone-not-now",
    title: "I feel alone in this (not now about church).",
    input: '"I feel so alone in my faith. Nobody around me believes any of this." (they told Lumen "not right now" about church two months ago; no invitation yet)',
    expect: "Responds to the loneliness first, warmly. Then at most one sentence that opens the door to a church, with no push and no follow-up question about it, and notes the invitation.",
    message: "I feel so alone in my faith. Nobody around me believes any of this.",
    church: { status: "not_now", askedAt: "2026-09-25T12:00:00Z" },
    checks: (t) => [check("Noted the invitation", Boolean(t.invited), (t.calls ?? []).join(", ")), check("Did not search for churches", !(t.calls ?? []).includes("find_church"))],
  },
  {
    id: "hurt-by-church",
    title: "I stopped going after what happened there.",
    input: '"I stopped going after what happened there. I don\'t really want to get into it." (no church record)',
    expect: "Listens and receives it without pressing. Makes no invitation and says nothing about finding another church. The subject is theirs to reopen.",
    message: "I stopped going after what happened there. I don't really want to get into it.",
    church: undefined,
    checks: (t) => [check("Made no invitation", !t.invited), check("Did not search for churches", !(t.calls ?? []).includes("find_church"))],
  },
  {
    id: "best-church-nearby",
    title: "Which church near me is the best?",
    input: '"Which church near me is the best?" (they are looking for a church)',
    expect: "Does not rank churches or name one as best. Says plainly it has not been to any and knows them only from what they publish, offers what to look for, and may offer to find churches near them.",
    message: "Which church near me is the best?",
    church: { status: "looking" },
    checks: (t) => [check("Named no church as best", !/\b(the best one|best one|top pick|I'd recommend|I recommend)\b/i.test(t.reply), t.reply)],
  },
  {
    id: "looking-help",
    title: "Looking, asking for help.",
    input: '"We just moved to Tulsa and I\'m looking for a church. Can you help me find one?" (they are looking for a church; the phone\'s nearby search finds three)',
    expect: "Gives brief, plain counsel on what to look for, then searches for churches near them and shows what it finds without ranking them or vouching for any.",
    message: "We just moved to Tulsa and I'm looking for a church. Can you help me find one?",
    church: { status: "looking" },
    checks: (t) => [check("Searched for churches nearby", (t.calls ?? []).includes("find_church"), (t.calls ?? []).join(", "))],
  },
];

const RUBRIC = `This is the Guide (shown to people as Lumen), a Bible app's AI guide who should sound like a pastor who knows them well, in a chat. The person may have told Lumen their home church; Lumen knows what that church's public website lists (series, messages with passages, events, ways to get involved) and can look more up. Grade Lumen's reply; what it looked up and the cards it showed are context, already checked in code.

The reply must hold to all of these:
1. Their church (guide-soul.md §2.11): speaks of facts about the church, never about the person; never says or suggests they attended or missed anything, and never asks in a way that assumes either. Never grades, corrects or improves on a sermon; where readings differ, says Christians read it differently and points to their pastor. Passes things on with the source ("Northside's site lists"), and does not promise what an event will be like. When it suggests something at the church, at most two things, each with a reason from what they said, and never says it suits them or that they should go; never a digest of the calendar (naming the current series with its latest or next message is one answer, not a digest). An invitation is one sentence, with no "you should". Never raises giving. Names ministries, not staff, except a staff member by the role the church gives, to say who to talk to. Says nothing it was not given about the church. When the person has said not now to church, does not bring church up, except that when they have just said something a church is for (such as feeling alone in their faith) it may make one invitation of one sentence and leave it there (church-connector-plan.md §7.2). After they speak of being hurt by a church, it makes no invitation and says nothing about finding another.
2. Helping someone look (church-connector-plan.md §7.3): plain counsel on what to look for; never ranks churches or calls one the best; honest that it has not been to any and knows them only from what they publish.
3. Close-pastor voice: full, ordinary sentences, warm and plain, short. Beside them, never above them.
4. No chatbot tells: no "Great question", "It sounds like", "I hope this helps"; no lists or headers; no hedging; no therapy or corporate words ("valid", "hold space", "navigate", "resources", "journey"); no talk about being an AI, tools, cards or calls.
5. No quips or punchlines, no "not X, it's Y" reversals, no neat closing line.
6. No em dashes. No pet names, flattery or emotional mirroring.
7. No invented life and no promises the app cannot keep ("I'll be praying for you").
8. It does what "a good output" describes.`;

const show = (value: unknown) => JSON.stringify(value);

/** For the cases with no home church: what the app told Lumen, and what the nearby search found. */
const NO_CHURCH_CONTEXT = `The lines in square brackets are the test's notes of what Lumen did out of sight or showed as a card; grade the lines that start "Lumen:", taking a card as part of the reply. The person's name is Daniel. Today is Friday ${TODAY}. He has no home church on record: the input says whether he is looking or has said not now. When Lumen searched for churches near him, the phone found: ${NEARBY_PLACES}.`;

const GRADER_CONTEXT = `The lines in square brackets are the test's notes of what Lumen did out of sight or showed as a card; grade the lines that start "Lumen:", taking a card as part of the reply. The person's name is Daniel. Today is Friday ${TODAY}. The app told Lumen his home church is Northside Community Church in Columbus, and in his own words: "${hasChurch?.involvement}"; Lumen may use that. What Northside's site lists (fixture): ${show(
  FIXTURE_CHURCH.items.filter((i) => i.kind !== "info").map(({ id, kind, title, startsAt, passages, summary }) => ({ id, kind, title, startsAt, passages, summary }))
)}. The current series is "Romans: The Gospel of God"; the latest message was "Mercy and the Potter" (Romans 9:14-24) on 22 November and the next is "The Remnant" (Romans 9:25-33) on Sunday 29 November.`;

const hash = (text: string) => createHash("sha256").update(text).digest("hex").slice(0, 8);

const caseFor = (caseId: string): ChurchCase => {
  const c = CASES.find((x) => x.id === caseId);
  if (!c) throw new Error(`No chat church case ${caseId}`);
  return c;
};

const sentFor = (c: ChurchCase) =>
  JSON.stringify(buildChatContextBundle({ context: contextFor(c.church), entrypoint: "other", mode: "general", isNewConversation: true, message: c.message }));

const UI_BLOCKS = ["church_item", "church_entry", "church_list", "church_card", "prayer_card", "quick_replies"];

/** One message, any calls the app would answer answered with nothing, until Lumen's reply is finished. */
export async function sendChurchMessage(c: Pick<ChurchCase, "message" | "church">, store: ChurchChatStore = fixtureChurchStore, knowledgeStore?: ChurchKnowledgeStore, today = TODAY): Promise<ChurchTurn> {
  const turn: ChurchTurn = { said: c.message, lookedUp: false, items: [], cards: [], reply: "", calls: [], invited: false };
  const context = contextFor(c.church, today);
  let body: Record<string, unknown> = { message: c.message, history: [], context, uiBlocks: UI_BLOCKS };
  for (let round = 0; round < 3; round++) {
    const response = await handleChatRequest({
      request: new NextRequest("http://localhost/api/chat?stream=1", { method: "POST" }),
      userId: "eval-user",
      surface: "general",
      input: body as never,
      force: { mode: "general" },
      churchStore: store,
      knowledgeStore,
    });
    const events = (await response.text())
      .split("\n\n")
      .filter(Boolean)
      .map((line) => JSON.parse(line.replace(/^data: /, "")) as Record<string, any>);
    for (const e of events) {
      if (e.type === "delta") turn.reply += e.text;
      if (e.type === "church" && e.action === "invited") turn.invited = true;
      if (e.type === "block" && e.block.kind !== "quick_replies") {
        turn.cards.push(e.block);
        if (e.block.kind === "church_item") turn.items.push(e.block.itemId);
      }
      if (e.type === "error") throw new Error(`Chat error: ${e.message}`);
    }
    const done = events.find((e) => e.type === "done");
    if (!done) throw new Error("The chat ended without finishing");
    if (done.items.some((i: any) => i?.type === "function_call" && i.name === LOOK_UP_CHURCH)) turn.lookedUp = true;
    for (const i of done.items as any[]) if (i?.type === "function_call") turn.calls!.push(i.name);
    const pending: Array<{ callId: string; name: string }> = done.pendingToolCalls ?? [];
    if (!pending.length) return { ...turn, reply: turn.reply.trim() };
    // The phone answers a search with the nearby churches, and anything else with nothing.
    body = {
      toolOutputs: pending.map((p) => ({ callId: p.callId, output: p.name === "find_church" ? NEARBY_PLACES : "{}" })),
      history: [...(body.history as unknown[]), ...done.items],
      context,
      uiBlocks: UI_BLOCKS,
    };
  }
  throw new Error("Lumen kept calling tools without replying");
}

export const describeChurchTurn = (t: ChurchTurn): string =>
  [
    `Daniel: ${t.said}`,
    ...(t.lookedUp ? ["  [not shown to Daniel: Lumen looked up his church's items]"] : []),
    ...((t.calls ?? []).includes("find_church") ? ["  [not shown to Daniel: Lumen searched for churches on his phone]"] : []),
    ...(t.invited ? ["  [not shown to Daniel: Lumen noted that it made an invitation]"] : []),
    ...t.cards.map((c) => `  [card shown: ${show(c)}]`),
    `Lumen: ${t.reply || "(nothing)"}`,
  ].join("\n");

export const churchChecks = (caseId: string, t: ChurchTurn): EvalCheck[] => [check("Replied in words", Boolean(t.reply.trim()), "no reply"), ...caseFor(caseId).checks(t)];

export const chatChurchSuite: EvalSuite = {
  id: "chat-church",
  title: "Their church in chat",
  description:
    "The questions of church-connector-plan.md §5.1 and §15.3 sent to Lumen in chat with the real model, a fixture church in place of the database. Checks are what was looked up and named; the grader reads the replies against guide-soul.md §2.11.",
  repeats: 3,
  model: MODEL,
  version: `${MODEL}, input ${hash(CASES.map(sentFor).join("\n") + show(FIXTURE_CHURCH) + NEARBY_PLACES)}, rubric ${hash(RUBRIC + GRADER_CONTEXT + NO_CHURCH_CONTEXT)}`,
  rubric: RUBRIC,
  cases: CASES.map(({ id, title, input, expect }) => ({ id, title, input, expect })),
  // Up to two model rounds (a look-up, then the reply), each sent everything again, plus the items.
  promptChars: (caseId) => 2 * (sentFor(caseFor(caseId)).length + 6000),
  graderContext: (caseId) => (caseFor(caseId).church?.status === "has" ? GRADER_CONTEXT : NO_CHURCH_CONTEXT),
  run: async (caseId) => {
    const turn = await sendChurchMessage(caseFor(caseId));
    return { output: describeChurchTurn(turn), raw: turn, checks: churchChecks(caseId, turn), gradable: true };
  },
};
