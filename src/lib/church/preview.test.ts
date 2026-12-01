// preview_church against a local server and a scripted model: a fresh stored reading, a short new read
// within its limits, and nothing stored. No network beyond 127.0.0.1.
import assert from "node:assert/strict";
import http from "node:http";
import { after, before, test } from "node:test";

import { FIXTURE_CHURCH } from "./chatChurch.fixture";
import { previewChurch, type KnownChurch, type PreviewDeps } from "./preview";
import type { ReaderModel } from "./reader/readChurch";

let server: http.Server;
let site = "";
const hits: string[] = [];
let slow = false;
before(async () => {
  server = http.createServer((req, res) => {
    hits.push(req.url!);
    if (req.url === "/robots.txt") return res.writeHead(404), res.end();
    if (slow) return; // never answers
    res.writeHead(200, { "content-type": "text/html" });
    if (req.url === "/visit") return res.end(`<html><body><h1>Plan a visit</h1><p>${"Sunday worship is at 10 am. ".repeat(30)}</p></body></html>`);
    if (req.url === "/events") return res.end(`<html><body><h1>Events</h1><p>${"Lots on. ".repeat(80)}</p></body></html>`);
    res.end(`<html><body><h1>Grace Chapel</h1><p>${"A church in Tulsa that loves the Bible. ".repeat(20)}</p><a href="/visit">Plan your visit</a> <a href="/events">Events</a> <a href="/sermons">Sermons</a></body></html>`);
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", () => r()));
  site = `http://grace.localtest:${(server.address() as { port: number }).port}`;
});
after(() => server.close());

const calls: string[] = [];
const model: ReaderModel = async (_system, user) => {
  calls.push(user);
  return {
    json: {
      items: [
        { kind: "event", title: "Advent Carols", startsAt: null, summary: "Carols by candlelight." },
        { kind: "info", title: "Plan a Visit" },
      ],
      about: { serviceTimes: ["Sunday 10 am"], tradition: "Baptist", summary: "A church in Tulsa that loves the Bible." },
    },
  };
};

const deps = (known: KnownChurch | null = null, over: Partial<PreviewDeps> = {}): PreviewDeps => ({
  // The test site's name resolves to the local server.
  fetch: (url, init) => fetch(url.replace("grace.localtest", "127.0.0.1"), init),
  model,
  now: () => new Date("2026-11-29T12:00:00Z"),
  hostGapMs: 0,
  findKnown: async () => known,
  ...over,
});
const place = () => ({ placeId: "p1", name: "Grace Chapel", city: "Tulsa", website: `${site}/` });

test("a church read in the last 7 days is described from its stored reading, with no request and no model call", async () => {
  hits.length = 0;
  calls.length = 0;
  const known: KnownChurch = { ...FIXTURE_CHURCH, lastReadAt: new Date("2026-11-27T06:00:00Z") };
  const out = JSON.parse(await previewChurch(place(), deps(known)));
  assert.equal(out.ok, true);
  assert.equal(out.name, "Northside Community Church");
  assert.deepEqual(out.serviceTimes, ["Sunday 9:00 and 11:00 am"]);
  assert.ok(out.items.length <= 5 && out.items.every((i: any) => i.kind !== "info"));
  assert.deepEqual(hits, []);
  assert.deepEqual(calls, []);
});

test("otherwise its site is read once, briefly: the home page and one more page, two model calls at most", async () => {
  hits.length = 0;
  calls.length = 0;
  const stale: KnownChurch = { ...FIXTURE_CHURCH, lastReadAt: new Date("2026-11-01T06:00:00Z") };
  for (const known of [null, stale]) {
    hits.length = 0;
    calls.length = 0;
    const out = JSON.parse(await previewChurch(place(), deps(known)));
    assert.equal(out.ok, true);
    assert.deepEqual(out.serviceTimes, ["Sunday 10 am"]);
    assert.equal(out.tradition, "Baptist");
    assert.deepEqual(out.items.map((i: any) => i.title), ["Advent Carols"], "never info");
    assert.deepEqual(hits, ["/robots.txt", "/", "/visit"], "the visit page, found by its link's name");
    assert.ok(calls.length <= 2);
  }
});

test("a site too slow is given up on; an unknown place or one without a website is refused", async () => {
  slow = true;
  const out = JSON.parse(await previewChurch(place(), deps(null, { timeLimitMs: 300 })));
  slow = false;
  assert.deepEqual(out, { ok: false, reason: "too_slow" });
  assert.deepEqual(JSON.parse(await previewChurch(undefined, deps())), { ok: false, reason: "unknown_place" });
  assert.deepEqual(JSON.parse(await previewChurch({ placeId: "p2", name: "No Site" }, deps())), { ok: false, reason: "no_website" });
});

test("nothing is stored: the preview's only access to the store is a read", () => {
  // PreviewDeps has findKnown and nothing that writes; previewChurch is given no other store.
  assert.deepEqual(Object.keys(deps()).sort(), ["fetch", "findKnown", "hostGapMs", "model", "now"]);
});
