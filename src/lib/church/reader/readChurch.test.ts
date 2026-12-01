// The reader's code steps, and the opt-out gate end to end against two local servers. No network
// beyond 127.0.0.1 and no model: a scripted model stands in.
import assert from "node:assert/strict";
import http from "node:http";
import { after, before, test } from "node:test";

import { calledCurrent, buildTree, dateInOwnBlock } from "./blocks";
import { resolveYear } from "./dates";
import { addressKey, dedupe, deriveCurrent, isGenericTitle, keepCurrent, notKept, seriesFromTitles, withoutLectionary, writtenIn, type ReaderItem } from "./derive";
import { parseRobots, robotsAllows } from "./fetcher";
import { parseFeed, youTubeEntries, mergeYouTubeDetails } from "./feeds";
import { resolveUrl } from "./html";
import { findPassages, parsePassage, referenceLinePassages } from "./passages";
import { calendarId, detectPlatforms } from "./platforms";
import { isPrivateAddress } from "./publicFetch";
import { cleanItem, readChurch, type ReaderModel } from "./readChurch";

const T = "2026-11-29";
const counts = () => ({ droppedDates: 0, droppedPassages: 0 });

// ---------- a date belongs to its own block ----------

const PAGE_TITLES = ["Name:Basecamp Afterschool Program", "Sermon by Andy Moffatt about Trip to Alaska", "Advent Lessons and Carols", "Thanksgiving Pie Social", "Men's Breakfast", "Summer Picnic", "Spring Rummage Sale", "Second Sunday of Advent"];
// The run-1 and run-2 failure: an events summary dated November 30, then an audio player (a 2017 file)
// titled as a sermon, in one section.
const calendarHtml = `<html><body><header><nav><a href="/">Home</a></nav></header>
<section class="page"><h1>Events Calendar</h1>
  <div class="summary-block">
    <div class="summary-item"><a href="/e/1">Name:Basecamp Afterschool Program</a>
      <div class="meta"><time>November 30, 2026</time></div></div>
  </div>
  <div class="audio-block" data-asset-url="https://static.example.com/March+4+2017.mp3" data-title="Sermon by Andy Moffatt about Trip to Alaska">
    <div class="player"><span class="title">Sermon by Andy Moffatt about Trip to Alaska</span><span class="time">00:00</span></div>
  </div>
</section>
<ul class="events">
  <li><h3>Advent Lessons and Carols</h3><p>Sunday, December 14, 2026 at 5 pm</p></li>
  <li><h3>Thanksgiving Pie Social</h3><p>November 30</p></li>
  <li><h3>Men's Breakfast</h3><p>January 10, 8 am</p></li>
  <li><h3>Summer Picnic</h3><p>August 13th 6pm</p></li>
  <li><h3>Spring Rummage Sale</h3><p>May 2</p></li>
  <li><h3>Second Sunday of Advent</h3><p>December 6</p></li>
</ul>
<footer>Copyright 2026</footer></body></html>`;

test("a date is kept only inside the item's own block; an audio player beside a dated block stays undated", () => {
  const audio = dateInOwnBlock("2026-11-30", "Sermon by Andy Moffatt about Trip to Alaska", calendarHtml, PAGE_TITLES);
  assert.equal(audio.ok, false);
  assert.equal(audio.block, "media");
  assert.deepEqual(dateInOwnBlock("2026-11-30", "Name:Basecamp Afterschool Program", calendarHtml, PAGE_TITLES), { ok: true, yearAssumed: false, block: "div" });
  assert.deepEqual(dateInOwnBlock("2026-12-14", "Advent Lessons and Carols", calendarHtml, PAGE_TITLES), { ok: true, yearAssumed: false, block: "li" });
  assert.equal(dateInOwnBlock("2026-11-30", "Advent Lessons and Carols", calendarHtml, PAGE_TITLES).ok, false, "a neighbour's date");
  assert.equal(dateInOwnBlock("2026-12-14", "Christmas Pageant", calendarHtml, PAGE_TITLES).ok, false, "a title not on the page");
});

test("a card whose day and month sit beside its heading keeps its date", () => {
  const html = `<html><body><h1>Events</h1><div role="list">
    <div role="listitem"><div class="date"><div>2</div><div>Dec</div></div><div><a href="/e/1"><h4>Wednesday Night Prayer Line</h4></a><p>7:00 pm</p></div></div>
    <div role="listitem"><div class="date"><div>4</div><div>Dec</div></div><div><a href="/e/2"><h4>Family Night Out</h4></a><p>6:00 pm</p></div></div>
  </div><footer>${"Footer text. ".repeat(10)}</footer></body></html>`;
  const titles = ["Wednesday Night Prayer Line", "Family Night Out"];
  assert.equal(dateInOwnBlock("2026-12-04", "Family Night Out", html, titles).ok, true);
  assert.equal(dateInOwnBlock("2026-12-02", "Family Night Out", html, titles).ok, false);
});

test("dates with no year: this year if still ahead, next year only within 120 days, else dropped as past", () => {
  assert.equal(resolveYear("2026-08-13T18:00", "event", T), null);
  assert.equal(resolveYear("2026-12-06", "event", T), "2026-12-06");
  assert.equal(resolveYear("2026-01-10", "event", T), "2027-01-10");
  assert.equal(resolveYear("2026-05-02", "event", T), null);
  assert.equal(resolveYear("2026-12-06", "message", T), "2025-12-06", "a message is never in the future");

  const dropped = counts();
  const page = { url: "https://example.org/events" };
  const links = new Set<string | null>(["https://example.org/events"]);
  const ev = (title: string, startsAt: string) => cleanItem({ kind: "event", title, startsAt, url: page.url }, page, calendarHtml, links, dropped, T, PAGE_TITLES)!;
  const summer = ev("Summer Picnic", "2027-08-13T18:00");
  const dec = ev("Second Sunday of Advent", "2026-12-06");
  const jan = ev("Men's Breakfast", "2027-01-10T08:00");
  const may = ev("Spring Rummage Sale", "2027-05-02");
  assert.equal(summer.startsAt, null);
  assert.equal(summer.past, true);
  assert.equal(keepCurrent([summer, dec], T, null).length, 1, "a past event is not kept");
  assert.equal(dec.startsAt, "2026-12-06");
  assert.equal(dec.yearAssumed, true);
  assert.equal(jan.startsAt, "2027-01-10T08:00");
  assert.equal(may.startsAt, null);
  assert.equal(dropped.droppedDates, 2);

  const audio = cleanItem({ kind: "message", title: "Sermon by Andy Moffatt about Trip to Alaska", startsAt: "2026-11-30", url: page.url }, page, calendarHtml, links, dropped, T, PAGE_TITLES)!;
  assert.equal(audio.startsAt, null);
});

// ---------- passages ----------

test("passages become reading keys, verse lists after a comma or semicolon included", () => {
  assert.deepEqual(parsePassage("Psalm 80:1-7, 17-19"), ["PSA:80:1-7", "PSA:80:17-19"]);
  assert.deepEqual(parsePassage("1 Peter 1:1-2; 5:12"), ["1PE:1:1-2", "1PE:5:12"]);
  assert.deepEqual(parsePassage("Luke 1:26-38"), ["LUK:1:26-38"]);
  assert.deepEqual(parsePassage("Matthew 24:36-44a"), ["MAT:24:36-44"]);
  assert.deepEqual(parsePassage("Psalm 122"), ["PSA:122"]);
  assert.deepEqual(parsePassage("Luke 1-2"), ["LUK:1-2"]);
  assert.deepEqual(parsePassage("Jude 3"), ["JUD:1:3"]);
  assert.deepEqual(parsePassage("John 1:1-2:4"), ["JHN:1-2"], "a range across chapters becomes the chapters");
  assert.deepEqual(parsePassage("Hezekiah 3:1"), []);
  assert.deepEqual(parsePassage("Luke 40:1"), [], "Luke has 24 chapters");
  assert.deepEqual(findPassages("Hope Is Coming | Isaiah 2:1-5, 10"), ["ISA:2:1-5", "ISA:2:10"]);
});

test("a description's passage comes from its reference line, never from the Bible text it opens with", () => {
  assert.deepEqual(referenceLinePassages('Dr. Kristen Wright\n"Restore Us, O God"\nPsalm 80:1-7, 17-19'), ["PSA:80:1-7", "PSA:80:17-19"]);
  assert.deepEqual(referenceLinePassages("Scripture: John 3:16-21 (ESV)"), ["JHN:3:16-21"]);
  assert.deepEqual(referenceLinePassages("1 Peter 1:1 To those who are elect exiles of the Dispersion in Pontus, Galatia, Cappadocia"), []);
  assert.deepEqual(referenceLinePassages("November 29, 2026 | Youth Sunday |  Philippians 3:13-14 | Moving Forward"), ["PHP:3:13-14"]);
});

test("a page's model-read passage list is kept whole", () => {
  const html = `<html><body><article><h2>Restore Us</h2><p>November 29, 2026</p><p>Psalm 80:1-7, 17-19</p></article></body></html>`;
  const it = cleanItem({ kind: "message", title: "Restore Us", startsAt: "2026-11-29", passages: ["Psalm 80:1-7, 17-19"], url: "u" }, { url: "https://c.org/sermons" }, html, new Set(), counts(), T)!;
  assert.deepEqual(it.passages, ["PSA:80:1-7", "PSA:80:17-19"]);
});

// ---------- items from several sources ----------

const item = (over: Partial<ReaderItem> & Pick<ReaderItem, "kind" | "title">): ReaderItem => ({
  summary: "",
  startsAt: null,
  endsAt: null,
  yearAssumed: false,
  passages: [],
  tags: [],
  url: `https://c.org/${encodeURIComponent(over.title)}`,
  generic: false,
  fromSource: "page",
  ...over,
});
const msg = (title: string, startsAt: string | null, over: Partial<ReaderItem> = {}) => item({ kind: "message", title, startsAt, ...over });

test("the same sermon from the page, a podcast and YouTube is one item, dated by the page, never by an upload date", () => {
  const page = msg("Elect Exiles", "2026-11-22", { passages: ["1PE:1:1-2", "1PE:5:12"], url: "https://c.org/sermons/elect-exiles/" });
  const podcast = msg("Elect Exiles", "2026-11-24", { fromSource: "podcast", uploadDate: true, url: "https://feed.example/ep/1" });
  const video = msg("Elect Exiles | 1 Peter 1:1-2", "2026-11-24T02:00:00Z", { fromSource: "youtube", uploadDate: true, url: "https://www.youtube.com/watch?v=AAAAAAAAAAA" });
  const out = dedupe([podcast, video, page]);
  assert.equal(out.length, 1);
  assert.equal(out[0].startsAt, "2026-11-22");
  assert.deepEqual(out[0].passages, ["1PE:1:1-2", "1PE:5:12"]);
  assert.equal(out[0].url, "https://c.org/sermons/elect-exiles/");
  assert.equal(deriveCurrent(out, T).latestMessage?.startsAt, "2026-11-22");
});

test("a stream's actual start beats an upload date, and a copy's passage reaches the latest message", () => {
  const home = msg("Christian Diligence", "2026-11-19", { fromSource: "podcast", uploadDate: true });
  const stream = msg("Christian Diligence - Zephaniah 1:7-16", "2026-11-15T16:00:00Z", { fromSource: "youtube", passages: ["ZEP:1:7-16"] });
  const out = dedupe([home, stream]);
  assert.equal(out.length, 1);
  assert.equal(out[0].startsAt, "2026-11-15T16:00:00Z");
  assert.deepEqual(deriveCurrent(out, T).latestMessage?.passages, ["ZEP:1:7-16"]);
});

test("generic service titles are not merged across days, and sermons far apart in time are not merged", () => {
  const a = msg("Sunday Service", "2026-11-22", { generic: true, fromSource: "youtube", url: "https://www.youtube.com/watch?v=AAAAAAAAAAA" });
  const b = msg("Sunday Service", "2026-11-15", { generic: true, fromSource: "youtube", url: "https://www.youtube.com/watch?v=BBBBBBBBBBB" });
  const c = msg("Hope", "2026-11-22", { url: "https://c.org/sermons/hope" });
  const d = msg("Hope", "2025-03-01", { fromSource: "podcast", url: "https://feed.example/ep/9" });
  assert.equal(dedupe([a, b, c, d]).length, 4);
});

test("duplicates are removed by title or by address, and addresses keep their query string", () => {
  const items = [
    item({ kind: "way", title: "Small Groups", url: "https://c/groups" }),
    item({ kind: "way", title: "small groups!", url: "https://c/groups" }),
    item({ kind: "way", title: "Community Groups", url: "https://c/groups" }),
    item({ kind: "info", title: "Small Groups", url: "https://c/groups" }),
    item({ kind: "way", title: "Serve Team", url: "https://c/ways" }),
    item({ kind: "way", title: "Choir", url: "https://c/ways" }),
    msg("One", null, { url: "https://www.youtube.com/watch?v=AAAAAAAAAAA", fromSource: "youtube" }),
    msg("Two", null, { url: "https://www.youtube.com/watch?v=BBBBBBBBBBB", fromSource: "youtube" }),
    msg("Three", null, { url: "https://www.youtube.com/watch?v=AAAAAAAAAAA&utm_source=x&fbclid=y#t=5", fromSource: "youtube" }),
  ];
  const out = dedupe(items, new Set([addressKey("https://c/ways")]));
  assert.deepEqual(
    out.map((i) => `${i.kind}:${i.title}`),
    ["way:Small Groups", "info:Small Groups", "way:Serve Team", "way:Choir", "message:One", "message:Two"]
  );
});

test("clips, prayers, test streams, funerals and memorials are never kept", () => {
  assert.equal(notKept(msg("Sunday Worship", "2026-11-22", { durationSec: 5100 })), false);
  assert.equal(notKept(msg("Pastoral Prayer", "2026-11-22", { durationSec: 300 })), true);
  assert.equal(notKept(msg("#shorts Advent", "2026-11-22", { durationSec: 45 })), true);
  assert.equal(notKept(msg("Funeral Service for a member", "2026-11-20")), true);
  assert.equal(notKept(msg("Celebration of Life", "2026-11-20")), true);
  assert.equal(notKept(item({ kind: "event", title: "Memorial Service", startsAt: "2026-12-02" })), true);
  assert.equal(notKept(item({ kind: "event", title: "Memorial Day Picnic", startsAt: "2027-05-31" })), false);
  assert.equal(notKept(msg("Test Stream", "2026-11-28")), true);
  assert.equal(notKept(msg("Unity Temple Church", "2026-11-25", { fromSource: "youtube", generic: true, description: "Homegoing Service for a member" })), true, "a stream named only for the church");
});

test("generic feed titles are flagged", () => {
  assert.equal(isGenericTitle("Live!"), true);
  assert.equal(isGenericTitle("Sunday Service 11/29/26"), true);
  assert.equal(isGenericTitle("Grace Church Sunday Morning Worship - November 23, 2026", "Grace Church"), true);
  assert.equal(isGenericTitle("Hope Is Coming | Isaiah 2:1-5"), false);
});

// ---------- latest and current ----------

test("the latest message is the newest dated one not after today; undated and scheduled ones never are", () => {
  const items = [msg("Undated", null), msg("Next week", "2026-12-06"), msg("Last Sunday", "2026-11-22", { series: "Advent Hope" }), msg("Older", "2026-11-15")];
  const { latestMessage, currentSeries } = deriveCurrent(items, T);
  assert.equal(latestMessage?.title, "Last Sunday");
  assert.equal(latestMessage?.stale, undefined);
  assert.equal(items[1].scheduled, true);
  assert.equal(currentSeries?.title, "Advent Hope");
  assert.equal(deriveCurrent([msg("Undated", null), msg("Future", "2026-12-01")], T).latestMessage, null);
  const old = deriveCurrent([msg("Old", "2020-03-01", { series: "Old series" })], T);
  assert.equal(old.latestMessage?.stale, true);
  assert.equal(old.currentSeries?.stale, true);
  assert.equal(deriveCurrent([msg("Old service", "2026-11-22"), msg("Upcoming", "2026-11-20", { scheduled: true })], T).latestMessage?.title, "Old service");
});

test("a series the page calls current beats the series of the newest message", () => {
  const items = [
    item({ kind: "series", title: "The Gospel of Matthew", current: true }),
    item({ kind: "series", title: "Exposition of 1 Peter" }),
    msg("Elect Exiles", "2026-11-22", { series: "Exposition of 1 Peter" }),
  ];
  assert.deepEqual(deriveCurrent(items, T).currentSeries, { title: "The Gospel of Matthew", url: items[0].url, from: "page" });
  // Without the page saying so, the newest message's series is current.
  items[0].current = false;
  assert.equal(deriveCurrent(items, T).currentSeries?.title, "Exposition of 1 Peter");
});

test("the page must say a series is current in that series' own block, not only the model", () => {
  const html = `<html><body><section><h2>Current Sermon Series: The Gospel of Matthew</h2><p>Since December 2023.</p></section>
    <section><h3>Exposition of 1 Peter</h3><p>A study.</p></section><footer>${"x ".repeat(200)}</footer></body></html>`;
  const tree = buildTree(html);
  const titles = ["The Gospel of Matthew", "Exposition of 1 Peter"];
  assert.equal(calledCurrent("The Gospel of Matthew", tree, titles), true);
  assert.equal(calledCurrent("Exposition of 1 Peter", tree, titles), false);
  const s = cleanItem({ kind: "series", title: "Exposition of 1 Peter", current: true, url: "u" }, { url: "https://c.org" }, tree, new Set(), counts(), T, [], titles)!;
  assert.equal(s.current, undefined);
});

test("following the lectionary is not a sermon series", () => {
  const items = withoutLectionary([
    item({ kind: "series", title: "Lectionary", current: true }),
    item({ kind: "series", title: "REVISED COMMON LECTIONARY" }),
    item({ kind: "series", title: "The Temple" }),
    msg("Restore Us, O God", "2026-11-29", { series: "Lectionary" }),
  ]);
  assert.deepEqual(items.map((i) => i.title), ["The Temple", "Restore Us, O God"]);
  assert.equal(items[1].series, undefined);
  assert.equal(deriveCurrent(items, T).currentSeries, null);
  assert.equal(withoutLectionary([item({ kind: "series", title: "Lectionary Year A: Matthew" })]).length, 1, "only a series named for the lectionary alone");
});

test("an undated series is never current on its own; one whose dates span today is", () => {
  assert.equal(deriveCurrent([item({ kind: "series", title: "Romans" })], T).currentSeries, null);
  assert.equal(deriveCurrent([item({ kind: "series", title: "Advent", startsAt: "2026-11-29", endsAt: "2026-12-21" })], T).currentSeries?.title, "Advent");
});

test("series named in titles: by a series item from the page, or a model label written in the title", () => {
  const items = [item({ kind: "series", title: "Ephesians" }), msg("Ephesians: The Father of Hope", "2026-11-29"), msg("Hope Is Coming", "2026-11-22")];
  seriesFromTitles(items);
  assert.equal(items[1].series, "Ephesians");
  assert.equal(items[2].series, undefined);
  assert.equal(writtenIn("Advent Hope", "Advent Hope: Week 1"), true);
  assert.equal(writtenIn("Advent", "Hope Is Coming"), false);
});

test("only current things are kept", () => {
  const items = [
    item({ kind: "event", title: "Past", startsAt: "2026-11-20" }),
    item({ kind: "event", title: "Ongoing", startsAt: "2026-11-20", endsAt: "2026-12-01" }),
    item({ kind: "event", title: "Undated event" }),
    msg("Recent", "2026-11-01"),
    msg("Too old", "2026-10-01"),
    msg("Undated", null),
    msg("Scheduled", "2026-12-06"),
    item({ kind: "way", title: "Choir" }),
  ];
  const { latest } = deriveCurrent(items, T);
  assert.deepEqual(keepCurrent(items, T, latest).map((i) => i.title), ["Ongoing", "Undated event", "Recent", "Scheduled", "Choir"]);
  const old = [msg("Only old", "2025-01-05")];
  assert.deepEqual(keepCurrent(old, T, deriveCurrent(old, T).latest).map((i) => i.title), ["Only old"]);
  assert.equal(keepCurrent([msg("Undated only", null)], T, null).length, 1);
});

// ---------- feeds and platforms ----------

test("a stream is dated by its actual start; an upcoming stream is scheduled; a clip carries its length", () => {
  const playlist = {
    items: [
      { snippet: { title: "Sunday Worship Live", publishedAt: "2026-11-25T10:00:00Z", description: "Rev. A\nHope\nIsaiah 2:1-5" }, contentDetails: { videoId: "S1", videoPublishedAt: "2026-11-25T10:00:00Z" } },
      { snippet: { title: "Next Sunday Live", publishedAt: "2026-11-28T10:00:00Z" }, contentDetails: { videoId: "S2", videoPublishedAt: "2026-11-28T10:00:00Z" } },
      { snippet: { title: "Scripture Reading", publishedAt: "2026-11-29T12:00:00Z" }, contentDetails: { videoId: "C1", videoPublishedAt: "2026-11-29T12:00:00Z" } },
    ],
  };
  const details = mergeYouTubeDetails({
    items: [
      { id: "S1", snippet: { liveBroadcastContent: "none" }, contentDetails: { duration: "PT1H25M" }, liveStreamingDetails: { actualStartTime: "2026-11-29T15:00:00Z" } },
      { id: "S2", snippet: { liveBroadcastContent: "upcoming" }, contentDetails: { duration: "P0D" }, liveStreamingDetails: { scheduledStartTime: "2026-12-06T15:00:00Z" } },
      { id: "C1", snippet: { liveBroadcastContent: "none" }, contentDetails: { duration: "PT3M10S" } },
    ],
  });
  const e = youTubeEntries(playlist, details);
  assert.equal(e[0].startsAt, "2026-11-29T15:00:00Z");
  assert.equal(e[0].uploadDate, false);
  assert.equal(e[0].durationSec, 5100);
  assert.equal(e[1].scheduled, true);
  assert.equal(e[2].durationSec, 190);
  assert.equal(e[2].uploadDate, true);
});

test("podcast episodes keep their length and their description's lines", () => {
  const rss = `<rss xmlns:itunes="http://www.itunes.com/dtds/podcast-1.0.dtd"><channel>
    <item><title>Elect Exiles</title><pubDate>Sun, 22 Nov 2026 11:28:23 +0000</pubDate><itunes:duration>00:35:49</itunes:duration>
      <description><![CDATA[<p>Pastor Dan</p><p>1 Peter 1:1-2; 5:12</p>]]></description></item>
    <item><title>Pastoral Prayer</title><pubDate>Sun, 22 Nov 2026 11:00:00 +0000</pubDate><itunes:duration>312</itunes:duration></item>
  </channel></rss>`;
  const f = parseFeed(rss, T);
  assert.equal(f.kind, "podcast");
  assert.equal(f.items[0].durationSec, 2149);
  assert.deepEqual(referenceLinePassages(f.items[0].description), ["1PE:1:1-2", "1PE:5:12"]);
  assert.equal(f.items[1].durationSec, 312);
});

test("Google Calendar ids are decoded; an add-to-calendar button's iCal feed is not a Google calendar", () => {
  assert.equal(calendarId("Y19mZGY2ODkwYmQyOGUxMjA5YjZlNjFiYTc4OWI2MjhiNjM4MTI2OTFmZTMzMmU2OTNiOWRmZTgzZGI3NWE5YjdhQGdyb3VwLmNhbGVuZGFyLmdvb2dsZS5jb20"), "c_fdf6890bd28e1209b6e61ba789b628b63812691fe332e693b9dfe83db75a9b7a@group.calendar.google.com");
  assert.equal(calendarId("aW5mb3JtYXRpb25Ac3RtYXJ5ZXVnZW5lLmNvbQ"), "information@stmaryeugene.com");
  assert.equal(calendarId("office%2540example.org"), "office@example.org");
  const refs = detectPlatforms(
    [
      "https://calendar.google.com/calendar/embed?src=aW5mb3JtYXRpb25Ac3RtYXJ5ZXVnZW5lLmNvbQ&ctz=America/Los_Angeles",
      "https://www.google.com/calendar/render?cid=webcal%3A%2F%2Fdoorcounty.church%2F%3Fpost_type%3Dtribe_events%26ical%3D1%26eventDisplay%3Dlist",
      "https://calendar.google.com/calendar/embed?src=en.usa%23holiday@group.v.calendar.google.com",
    ],
    ""
  );
  assert.deepEqual([...refs.gcal], ["information@stmaryeugene.com"]);
  assert.deepEqual([...refs.ical], ["https://doorcounty.church/?post_type=tribe_events&ical=1&eventDisplay=list"]);
});

test("feed addresses in scripts and attributes are found, without a stray quote mark", () => {
  const html = `<div data-player="https://www.buzzsprout.com/303149.js?player=large&amp;x=1"></div>
    <script>var cfg = {"rss":"https:\\/\\/anchor.fm\\/s\\/6a74a42c\\/podcast\\/rss","x":1};</script>
    <script src="https://feeds.libsyn.com/12345/rss"></script>`;
  assert.deepEqual([...detectPlatforms([], html).podcastFeeds].sort(), ["https://anchor.fm/s/6a74a42c/podcast/rss", "https://feeds.buzzsprout.com/303149.rss", "https://feeds.libsyn.com/12345/rss"]);
  assert.equal(resolveUrl('\\"https://www.example.com/feed/rss2/\\"', "https://www.example.com/"), "https://www.example.com/feed/rss2/");
  assert.equal(resolveUrl("https://www.example.com/feed/rss2/%22/", "https://www.example.com/"), "https://www.example.com/feed/rss2/");
});

test("robots.txt: AI opt-outs are found, and our own rules are followed", () => {
  const r = parseRobots("User-agent: GPTBot\nDisallow: /\n\nUser-agent: ChatGPT-User\nUser-agent: CCBot\nDisallow: /\n\nUser-agent: *\nDisallow: /admin\nAllow: /admin/public\n");
  assert.deepEqual(r.aiAgents.sort(), ["CCBot", "ChatGPT-User", "GPTBot"]);
  assert.equal(robotsAllows(r.rules, "/events"), true);
  assert.equal(robotsAllows(r.rules, "/admin/x"), false);
  assert.equal(robotsAllows(r.rules, "/admin/public/x"), true);
  assert.deepEqual(parseRobots("User-agent: GPTBot\nDisallow: /private\n").aiAgents, [], "only a whole-site opt-out counts");
});

test("only public addresses are fetched", () => {
  for (const a of ["127.0.0.1", "10.1.2.3", "169.254.169.254", "192.168.0.10", "172.20.0.1", "::1", "fd00::1", "::ffff:127.0.0.1", "0.0.0.0"]) assert.equal(isPrivateAddress(a), true, a);
  for (const a of ["8.8.8.8", "172.32.0.1", "2606:4700::1111"]) assert.equal(isPrivateAddress(a), false, a);
});

// ---------- the opt-out gate, end to end ----------

const serve = (handler: http.RequestListener) =>
  new Promise<http.Server>((res) => {
    const s = http.createServer(handler);
    s.listen(0, "127.0.0.1", () => res(s));
  });
const B_MARK = "SECRET-B-CONTENT";
const hitsA: string[] = [];
const hitsB: string[] = [];
let bOptsOut = true;
let a: http.Server;
let b: http.Server;
let A = "";
let B = "";

before(async () => {
  b = await serve((req, res) => {
    hitsB.push(req.url!);
    if (req.url === "/robots.txt") {
      res.writeHead(200, { "content-type": "text/plain" });
      return res.end(bOptsOut ? "User-agent: GPTBot\nDisallow: /\n\nUser-agent: *\nDisallow: /admin\n" : "User-agent: *\nDisallow: /admin\n");
    }
    if (req.url!.endsWith(".ics")) {
      res.writeHead(200, { "content-type": "text/calendar" });
      return res.end(`BEGIN:VCALENDAR\nBEGIN:VEVENT\nSUMMARY:${B_MARK} event\nDTSTART:20261210\nEND:VEVENT\nEND:VCALENDAR\n`);
    }
    res.writeHead(200, { "content-type": "text/html" });
    res.end(`<html><body><h1>${B_MARK}</h1><p>${"Events on host B. ".repeat(60)}</p></body></html>`);
  });
  B = `http://127.0.0.1:${(b.address() as { port: number }).port}`;
  a = await serve((req, res) => {
    hitsA.push(req.url!);
    if (req.url === "/robots.txt") {
      res.writeHead(404);
      return res.end();
    }
    if (req.url === "/go") {
      res.writeHead(302, { location: `${B}/secret-redirect` });
      return res.end();
    }
    if (req.url === "/members") {
      res.writeHead(200, { "content-type": "text/html" });
      return res.end("<html><body><nav>Home Give Links</nav><p>ACCESS-MARK Your account does not have access to this feature (M901).</p></body></html>");
    }
    res.writeHead(200, { "content-type": "text/html" });
    res.end(`<html><body><h1>Test Church</h1><p>${"Welcome to our church. Sunday worship at 10 am. ".repeat(20)}</p>
      <a href="${B}/events">Events</a> <a href="/go">Sermons</a> <a href="/members">Groups</a> <a href="${B}/cal.ics">Calendar (iCal)</a>
      <a href="${B}/podcast/feed/">Podcast</a> <iframe src="${B}/embed/calendar"></iframe></body></html>`);
  });
  A = `http://127.0.0.1:${(a.address() as { port: number }).port}`;
});
after(() => {
  a.close();
  b.close();
});

const modelInputs: string[] = [];
const fakeModel: ReaderModel = async (system, user) => {
  modelInputs.push(user);
  if (system.startsWith("You map")) {
    return {
      json: {
        messages: [`${A}/go`, `${B}/sermons`],
        events: [`${B}/events`, `${B}/embed/calendar`],
        groups: [`${A}/members`],
        ways: [],
        visit: [],
        feeds: [{ type: "ical", url: `${B}/cal.ics` }, { type: "podcast-rss", url: `${B}/podcast/feed/` }],
      },
    };
  }
  return { json: { items: [{ kind: "way", title: "Welcome Team", summary: "", url: A }], about: {} } };
};
const deps = () => ({ fetch: (url: string, init: any) => fetch(url, init), model: fakeModel, now: () => new Date(`${T}T12:00:00Z`), hostGapMs: 0 });

test("a host whose robots.txt shuts out GPTBot is fetched no further than robots.txt, reaches no model and gives no item", async () => {
  const result = await readChurch({ id: "church-1", name: "Test Church", website: `${A}/` }, deps());
  assert.deepEqual(hitsB, ["/robots.txt"], "links, an embed, an iCal file, a podcast feed and a redirect all stopped at the gate");
  assert.ok(hitsA.includes("/go"), "the redirect on host A was followed up to host B");
  assert.ok(modelInputs.length >= 2);
  for (const m of modelInputs) assert.ok(!m.includes(B_MARK));
  for (const it of result.items) {
    assert.ok(!it.title.includes(B_MARK));
    assert.ok(!String(it.url).startsWith(B));
  }
  const hostB = result.reach.hosts.find((h) => h.host === new URL(B).host)!;
  assert.deepEqual(hostB.aiOptOut, ["GPTBot"]);
  assert.equal(hostB.requests, 1);
  assert.ok(hostB.refused >= 3);
  // An access-error page is refused, never sent to the model.
  assert.equal(result.reach.pages.find((p) => p.url === `${A}/members`)?.refused, "access-error");
  for (const m of modelInputs) assert.ok(!m.includes("ACCESS-MARK"));
  assert.deepEqual(result.items.map((i) => i.title), ["Welcome Team"]);
  assert.match(result.items[0].id, /^[0-9a-f]{32}$/);
});

test("control: the same host without the opt-out is read, so the test above can fail", async () => {
  bOptsOut = false;
  hitsB.length = 0;
  modelInputs.length = 0;
  const result = await readChurch({ id: "church-1", name: "Test Church", website: `${A}/` }, deps());
  assert.ok(hitsB.length > 1, hitsB.join(", "));
  assert.ok(modelInputs.some((m) => m.includes(B_MARK)) || result.items.some((i) => i.title.includes(B_MARK)));
});

test("a second read over unchanged pages makes no model calls and keeps the same items", async () => {
  bOptsOut = false;
  const calls: string[] = [];
  const counting: ReaderModel = async (system, user) => {
    calls.push(system.slice(0, 12));
    return fakeModel(system, user);
  };
  const church = { id: "church-1", name: "Test Church", website: `${A}/` };
  const first = await readChurch(church, { ...deps(), model: counting });
  assert.ok(first.cost.modelCalls > 0);
  assert.ok(first.sources.discovery && first.sources.pages?.length);

  calls.length = 0;
  const second = await readChurch({ ...church, previous: JSON.parse(JSON.stringify(first.sources)) }, { ...deps(), model: counting });
  assert.equal(second.cost.modelCalls, 0, calls.join(", "));
  assert.deepEqual(second.items.map((i) => i.id).sort(), first.items.map((i) => i.id).sort());
  assert.deepEqual(second.sources.messages, first.sources.messages);

  // A month on, the source map is drawn again; the unchanged pages still are not.
  const later = await readChurch({ ...church, previous: second.sources }, { ...deps(), model: counting, now: () => new Date("2026-12-31T12:00:00Z") });
  assert.equal(later.cost.modelCalls, 1);
});
