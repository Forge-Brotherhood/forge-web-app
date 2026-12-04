import assert from "node:assert/strict";
import { test } from "node:test";
import type { HandedOut } from "./chatChurch";
import { coverageText, currentPage, openChurchPage, searchChurch, whoTheyAreText, type ChurchKnowledgeStore } from "./chatKnowledge";

const EVENTS = `# What's on

## Lake Forest

### Christmas Eve services
Candlelight services on December 24 [s3].
<!-- ends: 2026-12-24 -->

### Fall picnic
A picnic on the lawn [s4].
<!-- ends: 2026-10-01 -->

## Online

### Prayer night
Monthly prayer online [s5].`;

const GROUPS = `# Find a group

### Pilates and prayer
A virtual Health/Fitness group on Sundays [s148].`;

const store = (nearest: Array<{ file: string; text: string }>): ChurchKnowledgeStore & { queries: string[] } => {
  const queries: string[] = [];
  return {
    queries,
    nearest: async (_id, query) => {
      queries.push(query);
      return nearest;
    },
    pages: async (_id, files) => [{ file: "whats-on", markdown: EVENTS }, { file: "ways-find-a-group-other", markdown: GROUPS }].filter((p) => !files || files.includes(p.file)),
    sourceUrls: async (_id, refs) => refs.map((ref) => ({ ref, url: `https://church.example/${ref}` })),
  };
};

test("a page today: ended entries and end-date comments are gone, the rest kept", () => {
  const page = currentPage(EVENTS, "2026-12-03");
  assert.match(page, /Christmas Eve services/);
  assert.match(page, /## Online\n\n### Prayer night/);
  assert.doesNotMatch(page, /Fall picnic|picnic on the lawn|ends:/);
});

test("search: nearest sections without ended entries or repeats, with each citation's source page", async () => {
  const s = store([
    { file: "whats-on", text: "What's on > Lake Forest > Fall picnic\n\nA picnic on the lawn [s4]." },
    { file: "ways-find-a-group-other", text: "Find a group > Pilates and prayer\n\nA virtual Health/Fitness group on Sundays [s148]." },
    { file: "ways-find-a-group-other", text: "Find a group > Pilates and prayer\n\nA virtual Health/Fitness group on Sundays [s148]." },
    { file: "whats-on", text: "What's on > Lake Forest > Christmas Eve services\n\nCandlelight services on December 24 [s3]." },
  ]);
  const answer = JSON.parse(await searchChurch(JSON.stringify({ query: "fitness, Sundays" }), "c1", "Saddleback Church", s, "2026-12-03"));
  assert.deepEqual(s.queries, ["fitness, Sundays"]);
  assert.equal(answer.ok, true);
  assert.deepEqual(answer.sections.map((x: { page: string }) => x.page), ["ways-find-a-group-other", "whats-on"]);
  assert.deepEqual(answer.sources, { s148: "https://church.example/s148", s3: "https://church.example/s3" });
  assert.equal(JSON.parse(await searchChurch("{}", "c1", "Saddleback Church", s, "2026-12-03")).ok, false);
});

test("search hands out its entries by id, with card facts copied from the page", async () => {
  const groups = `# Connect groups

## Dalton

### [Rock Bridge Walks](https://rockbridge.cc/connect-group/walks/)
A walking group open to everyone. [s20] It meets on the [Greenway](https://dalton.example/greenway) Tuesdays at 6:00 pm. [s20][s21] Suits: People who like being active. [inferred]

### Men in the Arena
Men gather Sundays at 9:15 am. [s30]

Suits: Men looking for discipleship. [inferred]`;
  const s: ChurchKnowledgeStore = {
    nearest: async () => [
      { file: "ways-connect-group", text: "Connect groups > Dalton > Men in the Arena\n\nMen gather Sundays at 9:15 am. [s30]" },
      { file: "ways-connect-group", text: "Connect groups > Dalton > [Rock Bridge Walks](https://rockbridge.cc/connect-group/walks/)\n\nA walking group open to everyone. [s20]" },
      { file: "ways-connect-group", text: "Connect groups > Dalton\n\nGroups meet across Dalton. [s19]" },
    ],
    pages: async () => [{ file: "ways-connect-group", markdown: groups }],
    sourceUrls: async (_id, refs) => refs.map((ref) => ({ ref, url: `https://rockbridge.cc/${ref}` })),
  };
  const handed: HandedOut = { church: { name: "Rock Bridge", host: "rockbridge.cc" }, items: new Map() };
  const answer = JSON.parse(await searchChurch(JSON.stringify({ query: "walking" }), "c1", "Rock Bridge", s, "2026-12-03", handed));
  assert.deepEqual(answer.sections.map((x: { entryId?: string }) => x.entryId), ["ways-connect-group#2", "ways-connect-group#1", undefined]);
  assert.deepEqual(handed.entries?.get("ways-connect-group#1"), {
    id: "ways-connect-group#1",
    title: "Rock Bridge Walks",
    lines: ["A walking group open to everyone.", "It meets on the Greenway Tuesdays at 6:00 pm."],
    url: "https://rockbridge.cc/connect-group/walks/",
  });
  assert.deepEqual(handed.entries?.get("ways-connect-group#2"), { id: "ways-connect-group#2", title: "Men in the Arena", lines: ["Men gather Sundays at 9:15 am."], url: "https://rockbridge.cc/s30" });
  assert.equal(handed.entries?.size, 2);

  const quiet = JSON.parse(await searchChurch(JSON.stringify({ query: "walking" }), "c1", "Rock Bridge", s, "2026-12-03"));
  assert.equal(quiet.sections[0].entryId, undefined, "without a handedOut nothing is handed out");
});

test("open: a page as it stands today and the names of the others; an unknown page lists them", async () => {
  const s = store([]);
  const open = JSON.parse(await openChurchPage(JSON.stringify({ file: "whats-on.md" }), "c1", "Saddleback Church", s, "2026-12-03"));
  assert.equal(open.page, "whats-on");
  assert.doesNotMatch(open.markdown, /Fall picnic/);
  assert.deepEqual(open.sources, { s3: "https://church.example/s3", s5: "https://church.example/s5" });
  assert.deepEqual(open.pages, ["ways-find-a-group-other", "whats-on"]);
  const missing = JSON.parse(await openChurchPage(JSON.stringify({ file: "staff" }), "c1", "Saddleback Church", s, "2026-12-03"));
  assert.equal(missing.reason, "no_such_page");
  assert.deepEqual(missing.pages, ["ways-find-a-group-other", "whats-on"]);
});

test("the prompt lines: who they are without citations, and only partly read directories", () => {
  assert.equal(whoTheyAreText("# Who they are\n\nOne church in many places [s1] [s2].\n<!-- x -->\nIt meets on eight campuses [s7]."), "# Who they are\n\nOne church in many places.\n\nIt meets on eight campuses.");
  const text = coverageText({
    directories: [
      { url: "https://saddleback.com/groups/find-a-group", of: "ways", found: 704, read: 444 },
      { url: "https://saddleback.com/events", of: "events", found: 12, read: 12 },
    ],
  });
  assert.equal(text, "Of the 704 groups and ways to get involved listed at /groups/find-a-group, 444 have been read so far; the rest are read over the coming weeks.");
  assert.equal(coverageText({}), "");
});
