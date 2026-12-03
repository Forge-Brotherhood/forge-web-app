import assert from "node:assert/strict";
import { test } from "node:test";
import { newKnowledge, type Source } from "./context";
import { sectionJobs } from "./write";

// How a directory is split into write jobs: one job when it fits a call; otherwise by the campus each
// entry names or mentions, and a campus too large for one call in parts.

const URL = "https://big.church/groups/find-a-group";
let n = 0;
const src = (role: Source["role"], notes: string, extra: Partial<Source> = {}): Source => ({
  ref: `s${++n}`,
  url: `https://big.church/x/${n}`,
  part: 1,
  kind: "church",
  role,
  fetchedAt: "2026-12-03T00:00:00.000Z",
  textHash: `h${n}`,
  text: notes,
  notes,
  ...extra,
});

function directory(entryNotes: string[], campusPages: string[] = [], unread = 0) {
  n = 0;
  const listing = src("directory", "The group finder lists groups by campus.", { of: "ways", url: URL });
  const entries = entryNotes.map((notes) => src("ways", notes, { entryOf: listing.ref }));
  const campuses = campusPages.map((slug) => src("campus", `${slug} campus page.`, { url: `https://big.church/locations/${slug}/` }));
  const k = newKnowledge({ name: "Big Church", website: "https://big.church/" }, "2026-12-03", {} as never, [listing, ...entries, ...campuses]);
  k.directories = [{ ref: listing.ref, url: URL, of: "ways", listingPages: 1, found: entries.length + unread, read: entries.length, queue: [] }];
  return sectionJobs(k).filter((j) => j.key === "ways-to-belong");
}

test("a directory that fits one call is one page, with its listing while entries are unread", () => {
  const jobs = directory(["Men's breakfast. Campus: Lake Forest.", "Moms group. Campus: Irvine South."], [], 3);
  assert.deepEqual(jobs.map((j) => j.file), ["ways-find-a-group.md"]);
  assert.deepEqual(jobs[0].srcs.map((s) => s.role), ["ways", "ways", "directory"]);
  assert.match(jobs[0].brief, /are the directory's listing pages/);
});

test("a large directory: a page per campus each entry names, campus pages and mentions too, and parts past a call's size", () => {
  const notes = [
    ...Array.from({ length: 70 }, (_, i) => `Group ${i}. Campus: Lake Forest.`),
    "Grupo de oración. Campus: SJC Español Community.",
    "Seniors lunch, meets at the Irvine South campus.",
    "Online prayer, anywhere.",
  ];
  const jobs = directory(notes, ["irvine-south"], 30);
  const files = jobs.map((j) => j.file);
  assert.deepEqual(files, [
    "ways-find-a-group-lake-forest.md",
    "ways-find-a-group-lake-forest-2.md",
    "ways-find-a-group-sjc-espanol-community.md",
    "ways-find-a-group-irvine-south.md",
    "ways-find-a-group-other.md",
  ]);
  assert.deepEqual(jobs.map((j) => j.srcs.length), [60, 10, 1, 1, 1], "every entry in exactly one job, and the listing in none");
  assert.ok(jobs.every((j) => !/listing pages/.test(j.brief)));
  assert.match(jobs[1].brief, /at the lake forest campus \(part 2 of 2\)/);
  for (const f of files) assert.match(f!, /^[a-z0-9-]+\.md$/, "a file name the write step accepts");
});
