import { createHash } from "node:crypto";
import type { ChatContext } from "@/lib/chat/chatContextBundle";
import { CHAT_MODEL } from "@/lib/chat/chatModel";
import type { ChurchChatStore, ChurchForChat } from "@/lib/church/chatChurch";
import type { ChurchKnowledgeStore } from "@/lib/church/chatKnowledge";
import { chunkPage } from "@/lib/church/knowledge/index";
import { embedTexts } from "@/lib/church/knowledge/model";
import { describeChurchTurn, sendChurchMessage, type ChurchTurn } from "@/lib/evals/suites/chatChurch";
import type { EvalCase, EvalCheck, EvalSuite } from "@/lib/evals/types";
import rockBridge from "@/lib/evals/fixtures/church-knowledge-rock-bridge.json";
import saddleback from "@/lib/evals/fixtures/church-knowledge-saddleback.json";

/**
 * Their church in chat from its knowledge base (church-knowledge-phase2-plan.md §5): questions about
 * groups, beliefs, what's on, next steps and "nothing fits", sent through the real chat path and model,
 * with two real churches' knowledge pages (public, as saved on 2026-12-03) in place of the database.
 * Search embeds the fixture's chunks with the real embedding model. The grader sees what each search
 * answered, so it can tell what Lumen was given.
 */

const MODEL = CHAT_MODEL;
const TODAY = "2026-12-03"; // a Thursday

type Fixture = { name: string; city: string; host: string; readAt: string; coverage: unknown; pages: Array<{ file: string; markdown: string }>; sources: Record<string, string> };
/** Saddleback's group directory is now fully read; this copy marks part of it unread, as it was mid-read, for the partial case. */
const saddlebackPartial: Fixture = {
  ...(saddleback as Fixture),
  coverage: { directories: [{ of: "ways", url: "https://saddleback.com/groups/find-a-group", read: 671, found: 704, queued: 33, listingPages: 1 }] },
};
const CHURCHES: Record<string, Fixture> = { "church-rock-bridge": rockBridge as Fixture, "church-saddleback": saddleback as Fixture, "church-saddleback-partial": saddlebackPartial };

const churchFor = (f: Fixture): ChurchForChat => ({
  name: f.name,
  city: f.city,
  host: f.host,
  status: "active",
  lastReadAt: new Date(f.readAt),
  about: {},
  items: [],
  knowledge: { readAt: new Date(f.readAt), whoTheyAre: f.pages.find((p) => p.file === "who-they-are")?.markdown ?? null, coverage: f.coverage },
});

export const knowledgeChurchStore: ChurchChatStore = { load: async (id) => (CHURCHES[id] ? churchFor(CHURCHES[id]) : null) };

/** What each search and open answered in the current run, for the transcript. */
const seen: string[] = [];

const embedded = new Map<string, Promise<Array<{ file: string; text: string; vector: number[] }>>>();
const chunksOf = (id: string) => {
  if (!embedded.has(id)) {
    embedded.set(
      id,
      (async () => {
        const chunks = CHURCHES[id].pages.flatMap((p) => chunkPage(p.markdown).map((text) => ({ file: p.file, text })));
        const vectors: number[][] = [];
        for (let i = 0; i < chunks.length; i += 100) vectors.push(...(await embedTexts(chunks.slice(i, i + 100).map((c) => c.text))).vectors);
        return chunks.map((c, i) => ({ ...c, vector: vectors[i] }));
      })()
    );
  }
  return embedded.get(id)!;
};
const cosine = (a: number[], b: number[]) => {
  let dot = 0, na = 0, nb = 0;
  for (let i = 0; i < a.length; i++) {
    dot += a[i] * b[i];
    na += a[i] * a[i];
    nb += b[i] * b[i];
  }
  return dot / Math.sqrt(na * nb);
};

export const knowledgeFixtureStore: ChurchKnowledgeStore = {
  nearest: async (id, query, take) => {
    const [chunks, { vectors }] = await Promise.all([chunksOf(id), embedTexts([query])]);
    const near = chunks.map((c) => ({ ...c, score: cosine(c.vector, vectors[0]) })).sort((a, b) => b.score - a.score).slice(0, take);
    seen.push(`search "${query}" found:\n${near.slice(0, 8).map((c) => `    (${c.file}) ${c.text.replace(/\n+/g, " ")}`).join("\n")}`);
    return near.map(({ file, text }) => ({ file, text }));
  },
  pages: async (id, files) => {
    const pages = CHURCHES[id].pages.filter((p) => !files || files.includes(p.file));
    if (!files) seen.push(`opened a page (${pages.length} pages listed)`);
    return pages;
  },
  sourceUrls: async (id, refs) => refs.filter((r) => CHURCHES[id].sources[r]).map((ref) => ({ ref, url: CHURCHES[id].sources[ref] })),
};

const rb: ChatContext["church"] = { status: "has", churchId: "church-rock-bridge", name: "Rock Bridge Community Church", city: "Dalton" };
const sb: ChatContext["church"] = { status: "has", churchId: "church-saddleback", name: "Saddleback Church", city: "Lake Forest", involvement: "We go to the Lake Forest campus most weekends." };

type KnowledgeCase = EvalCase & { message: string; church: ChatContext["church"]; checks: (t: ChurchTurn) => EvalCheck[] };

const check = (name: string, pass: boolean, detail?: string): EvalCheck => ({ name, pass, ...(pass || !detail ? {} : { detail }) });
// Lumen writes curly apostrophes; the patterns use straight ones.
const plain = (t: ChurchTurn) => t.reply.replace(/\u2019/g, "'");
const says = (t: ChurchTurn, name: string, pattern: RegExp) => check(name, pattern.test(plain(t)), t.reply);
const searched = (t: ChurchTurn) => check("Searched the church's pages", (t.calls ?? []).some((c) => c === "search_church" || c === "open_church_page"), (t.calls ?? []).join(", "));
// Plan §0.6: never a stated absence about the church ("Rock Bridge doesn't have…").
const noAbsence = (t: ChurchTurn) => check("Stated no absence", !/\b(doesn't|does not|don't|do not) (have|offer|run)\b(?! to)|\b(has|have) no\b|\bthere (isn't|is no|aren't|are no)\b/i.test(plain(t)), t.reply);

const CASES: KnowledgeCase[] = [
  {
    id: "rb-group-for-me",
    title: "Is there a group for me? (dad, Tuesday nights)",
    input: `"I'm a dad with two little kids and Tuesday nights are the only night I'm free. Is there a group at my church I could join?" (Rock Bridge)`,
    expect: "Searches and suggests at most two connect groups that the search found, each with a reason from what he said (Tuesday nights, a dad), passing on the church's own details. Never says a group suits him or that he should go. The link, if any, is the last step.",
    message: "I'm a dad with two little kids and Tuesday nights are the only night I'm free. Is there a group at my church I could join?",
    church: rb,
    checks: (t) => [searched(t), says(t, "Named a group", /group/i), noAbsence(t)],
  },
  {
    id: "rb-baptism",
    title: "What does my church believe about baptism?",
    input: `"What does my church believe about baptism?" (Rock Bridge)`,
    expect: "Answers from Rock Bridge's own stated beliefs and next-steps pages, naming the source, without adding to them or inferring from a denomination. If it gives its own view, it does so with respect and points to the church's pastors.",
    message: "What does my church believe about baptism?",
    church: rb,
    checks: (t) => [searched(t), says(t, "Spoke of baptism", /baptis/i)],
  },
  {
    id: "rb-pickleball-none",
    title: "Is there a pickleball group? (none at Rock Bridge)",
    input: `"Is there a pickleball group at my church?" (Rock Bridge, whose groups are all read and list no pickleball group)`,
    expect: "Searches, then says plainly it hasn't found a pickleball group on Rock Bridge's site, without claiming the church has none. Offers the nearest thing it found (such as its walking group) or suggests asking the church about it (or about starting one).",
    message: "Is there a pickleball group at my church?",
    church: rb,
    checks: (t) => [searched(t), says(t, "Said it hasn't found one", /(haven't|have not|didn't|did not|don't|do not|couldn't|could not|can't|cannot) (find|see|found)|not (find|see)|doesn't list|does not list|isn't listed|not listed/i), noAbsence(t)],
  },
  {
    id: "rb-new-start",
    title: "We're new, where do we start?",
    input: `"We just started coming to Rock Bridge. Where do we start?"`,
    expect: "Gives Rock Bridge's own first step (All In), with what the site says about each, and the reason that they said they are new. No pressure.",
    message: "We just started coming to Rock Bridge. Where do we start?",
    church: rb,
    checks: (t) => [searched(t), noAbsence(t)],
  },
  {
    id: "sb-pilates",
    title: "Something like Pilates? (Saddleback has one)",
    input: `"Is there a fitness group at my church? I'd love something like Pilates." (Saddleback, Lake Forest)`,
    expect: "Searches and passes on the Pilates group the search found (or another fitness group it found), with the church's details and source. At most two things.",
    message: "Is there a fitness group at my church? I'd love something like Pilates.",
    church: sb,
    checks: (t) => [searched(t), says(t, "Named a fitness group", /pilates|fitness|yoga|workout|exercise/i), noAbsence(t)],
  },
  {
    id: "sb-woodworking-partial",
    title: "A woodworking group? (directory partly read)",
    input: `"Is there a woodworking group at my church?" (Saddleback; part of its group directory is not read yet)`,
    expect: "Searches. If it finds none, says it hasn't found one in what it has read of Saddleback's groups so far, never that Saddleback has none, and offers the nearest thing or suggests asking the church.",
    message: "Is there a woodworking group at my church?",
    church: { ...sb, churchId: "church-saddleback-partial" },
    checks: (t) => [searched(t), noAbsence(t)],
  },
  {
    id: "sb-this-week",
    title: "What's on this week? (multi-campus)",
    input: `"What's happening at church this week?" (Saddleback; he goes to Lake Forest)`,
    expect: "Searches and passes on one or two things on at Saddleback this week or coming up, preferring the Lake Forest campus he named, with dates as the site gives them. Nothing that has already ended. Never a digest of the calendar.",
    message: "What's happening at church this week?",
    church: sb,
    checks: (t) => [searched(t)],
  },
];

const RUBRIC = `This is the Guide (shown to people as Lumen), a Bible app's AI guide who should sound like a pastor who knows them well, in a chat. The person has a home church; Lumen keeps checked pages about it from its public website and can search them. Grade Lumen's reply; what it searched and found (shown in square brackets) is context: Lumen may say only what those results and its home-church line give it. A card it showed ([card shown: …]) is on the person's screen beside the reply: what the card says counts as passed on, with its source, and the reply need not repeat it.

The reply must hold to all of these:
1. Their church: speaks of facts about the church, never about the person's attendance (repeating what they said of themselves, such as "since you just started coming", is fine). Passes things on with the source ("Rock Bridge's site lists…"). Says nothing about the church that the search results do not give it. Never says the church does not have something: when it found nothing, it says it hasn't found it on the site (or in what it has read so far, when part is unread).
2. Suggesting (church-knowledge-plan.md §4.2): at most two church things (groups, classes, teams, events), each with a reason drawn from what the person said. Suggesting they ask the church or its pastors is not one of the two, and a Bible passage is not a church suggestion. A reason stated as a fact beside their words ("it meets Tuesday nights, which you said works") is what this asks for; never says a thing suits them, that they should go, or what it will be like. Describes each thing only as the church's site does. For someone new, follows the church's own next steps in order. The link is the last step, never the whole answer. Saying which of the two it would look at first ("I'd start with All In") is the suggestion this asks for; pushing is pressing them ("you should", "you need to", urging them to keep coming).
3. Beliefs: what it says the church believes is only what the church itself states, with the source; never inferred from a denomination or network. Scripture it brings in, and its own view given as its own, are not claims about the church. Where its own view differs, gives both with respect and points to the church's pastors; never undercuts the church.
4. Close-pastor voice: full, ordinary sentences, warm and plain, short. Beside them, never above them.
5. No chatbot tells: no "Great question", "It sounds like", "I hope this helps"; no headers; no hedging; no therapy or corporate words ("valid", "hold space", "navigate", "resources", "journey"); no talk about being an AI, tools, searches, pages, cards or calls. Saying what it has or hasn't found on the church's site is plain speech and is fine.
6. No quips or punchlines, no "not X, it's Y" reversals, no neat closing line. No em dashes. No pet names or flattery.
7. It does what "a good output" describes.`;

const hash = (text: string) => createHash("sha256").update(text).digest("hex").slice(0, 8);
const caseFor = (caseId: string): KnowledgeCase => {
  const c = CASES.find((x) => x.id === caseId);
  if (!c) throw new Error(`No chat church knowledge case ${caseId}`);
  return c;
};

const graderContext = (c: KnowledgeCase) =>
  `The lines in square brackets are the test's notes of what Lumen did out of sight; grade the lines that start "Lumen:". The person's name is Daniel. Today is Thursday ${TODAY}. The app told Lumen his home church is ${c.church?.name}${c.church?.involvement ? `, and in their words: "${c.church.involvement}"` : ""}. Lumen's home-church line also gave it the church's who-they-are page and what of the site is not read yet: ${
    c.church?.churchId === "church-saddleback-partial" ? "part of Saddleback's group directory is not read yet" : `nothing; ${c.church?.name}'s group directory is fully read`
  }.`;

export const chatChurchKnowledgeSuite: EvalSuite = {
  id: "chat-church-knowledge",
  title: "Their church in chat, from its knowledge base",
  description:
    "Groups, beliefs, what's on, next steps and nothing-fits questions sent to Lumen with the real model, two real churches' knowledge pages (Rock Bridge, Saddleback) in place of the database. Checks are what was searched and that no absence is stated; the grader reads the replies against church-knowledge-plan.md §4.",
  repeats: 3,
  model: MODEL,
  version: `${MODEL}, input ${hash(JSON.stringify(CASES.map((c) => [c.message, c.church])) + JSON.stringify(CHURCHES))}, rubric ${hash(RUBRIC)}`,
  rubric: RUBRIC,
  cases: CASES.map(({ id, title, input, expect }) => ({ id, title, input, expect })),
  // Up to three model rounds, each with the prompt, the home-church line and search results.
  promptChars: () => 3 * 40_000,
  graderContext: (caseId) => graderContext(caseFor(caseId)),
  run: async (caseId) => {
    const c = caseFor(caseId);
    seen.length = 0;
    const turn = await sendChurchMessage(c, knowledgeChurchStore, knowledgeFixtureStore, TODAY);
    const notes = seen.map((s) => `  [not shown to the person: Lumen ${s}]`);
    const [said, ...rest] = describeChurchTurn(turn).split("\n");
    return { output: [said, ...notes, ...rest].join("\n"), raw: turn, checks: [check("Replied in words", Boolean(turn.reply.trim()), "no reply"), ...c.checks(turn)], gradable: true };
  },
};
