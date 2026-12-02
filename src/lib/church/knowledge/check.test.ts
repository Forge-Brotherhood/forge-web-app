// The claim check, the right-church test and directory pagination: the Phase 0 spike's self-tests
// (spikes/church-knowledge/selftest.mjs), plus the v0.3 cases. No network, no model.
import assert from "node:assert/strict";
import { test } from "node:test";

import { checkPage, extractAddresses, extractTimes, indexSource, rightChurch, splitSentences } from "./check";
import { entryLinks, nextPageUrl, pageOf, parseSitemap, sameSite } from "./site";

let failures: string[] = [];
let checks = 0;
const ok = (cond: unknown, name: string, detail = "") => {
  checks++;
  if (!cond) failures.push(`${name}${detail ? `: ${detail}` : ""}`);
};

test("the spike's self-tests", () => {
  failures = [];
  // ---------- claim check ----------

  const CHURCH = "Rock Bridge Community Church";
  const SOURCES = {
    s1: `Men's Breakfast. Tuesdays 6:30-8:00 PM in Fellowship Hall at the Dalton Campus. Ages 18-26 welcome. Cost $25. A 3-week class. Christmas Eve service December 24 at 4 p.m.`,
    s2: `Rooted is a six-week class that meets Wednesday nights at 7pm. Led by Pastor Chris Elrod. Starts Jan. 7th. Grades 6-12 meet in The Loft.`,
    s3: `Sunday services 9:00 AM and 11:00 AM. Servicios en español los domingos a las 12:30 pm.`,
    s4: `Advent Night of Worship, 12/14/2026, 6:00pm.`,
    s5: `Celebrate Recovery meets Thursday at 18:30 in Room 201.`,
  };
  const index = new Map(Object.entries(SOURCES).map(([id, t]) => [id, indexSource(t)]));
  const one = (sentence: string) => checkPage(sentence, index, CHURCH).report;
  const kept = (sentence: string, name: string) => { const r = one(sentence); ok(r.kept === 1 && r.dropped.length === 0, `kept: ${name}`, JSON.stringify(r.dropped)); };
  const dropped = (sentence: string, name: string, reason?: string) => { const r = one(sentence); ok(r.kept === 0 && r.dropped.length === 1 && (!reason || r.dropped[0].reason === reason), `dropped: ${name}`, JSON.stringify(r.dropped)); };

  // Time forms match each other; a changed time is dropped.
  kept("The Men's Breakfast meets on Tuesdays at 6:30 pm in Fellowship Hall. [s1]", "6:30 pm vs 6:30 (range) PM");
  kept("It starts at 6:30pm. [s1]", "6:30pm");
  kept("It starts at 6:30 PM. [s1]", "6:30 PM");
  kept("It starts at 6:30 p.m. and runs to 8:00 p.m. [s1]", "6:30 p.m.");
  kept("Christmas Eve service is at 4 pm. [s1]", "4 pm vs 4 p.m.");
  kept("Services are at 9 am and 11 am. [s3]", "9 am vs 9:00 AM");
  kept("Celebrate Recovery meets at 6:30 pm. [s5]", "24-hour 18:30");
  dropped("The Men's Breakfast meets on Tuesdays at 7:30 pm. [s1]", "changed time", "token");
  dropped("Services are at 10 am. [s3]", "changed time 2", "token");
  dropped("It starts at 6:30 am. [s1]", "am vs PM (range)", "token");
  {
    const t = extractTimes("6:30pm, 6:30 PM, 6:30 p.m., 6:30 P.M.");
    ok(t.length === 4 && t.every((x) => x.h === 6 && x.m === 30 && x.ap === "pm"), "four forms of 6:30 pm parse alike", JSON.stringify(t));
    const r = extractTimes("11-1 pm, 9-10:30 am");
    ok(r.some((x) => x.h === 11 && x.ap === "am") && r.some((x) => x.h === 9 && x.m === 0 && x.ap === "am"), "range first ends", JSON.stringify(r));
  }

  // Weekdays.
  kept("The breakfast is on Tuesday. [s1]", "Tuesday vs Tuesdays");
  kept("Rooted meets on Wednesdays. [s2]", "Wednesdays vs Wednesday");
  kept("There is a Spanish service on Sundays at 12:30 pm. [s3]", "Spanish domingos");
  dropped("The breakfast is on Thursdays. [s1]", "changed weekday", "token");

  // Dates (day + month).
  kept("The Christmas Eve service is on Dec. 24th. [s1]", "Dec. 24th vs December 24");
  kept("Advent Night of Worship is on December 14 at 6 pm. [s4]", "December 14 vs 12/14/2026");
  kept("Rooted starts January 7. [s2]", "January 7 vs Jan. 7th");
  dropped("The Christmas Eve service is on December 23. [s1]", "changed date", "token");
  dropped("Advent Night of Worship is on December 15. [s4]", "changed numeric date", "token");

  // Ages, money, units, numbers.
  kept("The group welcomes ages 18-26. [s1]", "ages 18-26");
  kept("It costs $25. [s1]", "$25");
  kept("It is a 3 week class. [s1]", "3 weeks vs 3-week");
  kept("Rooted is a 6-week class. [s2]", "6-week vs six-week");
  kept("Rooted is a six-week class. [s2]", "six-week vs six-week");
  dropped("The group welcomes ages 18-30. [s1]", "changed age", "token");
  dropped("It costs $30. [s1]", "changed cost", "token");
  dropped("It is a 4-week class. [s1]", "changed unit count", "token");
  dropped("Celebrate Recovery meets in Room 202. [s5]", "changed room number", "token");

  // Names.
  kept("The class is led by Pastor Chris Elrod. [s2]", "name with title");
  kept("Students in grades 6-12 meet in The Loft. [s2]", "The Loft");
  kept("Rock Bridge Community Church hosts the Men's Breakfast. [s1]", "church name excluded");
  dropped("The class is led by Pastor Chris Smith. [s2]", "changed name", "token");
  dropped("Students meet in The Attic. [s2]", "changed place", "token");

  // Citations.
  dropped("The breakfast is on Tuesdays.", "uncited sentence", "uncited");
  dropped("The breakfast is on Tuesdays. [s99]", "unknown source id", "unknown-source");
  kept("The breakfast is on Tuesdays. [s3][s1]", "any one cited source suffices");
  dropped("The breakfast is on Tuesdays. [s3]", "token in an uncited source only", "token");

  // Inferred sentences: tokens must be in a source cited elsewhere on the page.
  {
    const page = ["# Men", "", "The Men's Breakfast meets on Tuesdays at 6:30 pm. [s1]", "Suits men who want a weeknight group. [inferred]", "Suits men free at 7:30 pm. [inferred]", "Suits men free on Tuesday evenings. [inferred]"].join("\n");
    const { report } = checkPage(page, index, CHURCH);
    ok(report.kept === 3 && report.inferred === 2 && report.dropped.length === 1 && report.dropped[0].reason === "inferred-token" && /7:30/.test(report.dropped[0].sentence), "inferred with a new time is dropped; others kept", JSON.stringify(report));
  }

  // Sentence splitting.
  {
    const s = splitSentences("Mass is at St. Mary's at 9 a.m. Sunday. [s1] Kids are welcome. Bring a friend. [s2][s3]");
    ok(s.length === 3 && s[0].cite.trim() === "[s1]" && s[1].cite === "" && s[2].cite.trim() === "[s2][s3]", "split on sentences, abbreviations kept whole", JSON.stringify(s));
    const r = one("We meet on Tuesdays. Everyone is welcome. [s1]");
    ok(r.kept === 1 && r.dropped.length === 1 && r.dropped[0].reason === "uncited", "first of two sentences before one citation is uncited", JSON.stringify(r));
  }

  // Cases from the first live run (Rock Bridge): possessives, lists joined by "and", label numbers,
  // "Suits:" lines, quoted titles with inner full stops, "Locations: 6".
  {
    const idx = new Map(Object.entries({
      s1: "Kids\nStudents\nOutreach Magazine\nStage 123 services: Sundays 9:30 AM\nWatch a Sermon\nLocations: 6\nIn Christ, We Win. So Why Do We Live Defeated? | Ephesians\nMatt Evans\nSun 11.29.2026",
    }).map(([id, t]) => [id, indexSource(t)]));
    const k = (sentence: string, name: string) => { const r = checkPage(sentence, idx, CHURCH).report; ok(r.kept === 1 && !r.dropped.length, `kept: ${name}`, JSON.stringify(r.dropped)); };
    k("Rock Bridge’s campuses list Kids and Students. [s1]", "possessive church name; list joined by and");
    k("Outreach Magazine’s profile is listed. [s1]", "possessive name");
    k("Stage 123 services are Sundays at 9:30 AM. [s1]", "label number is not a unit count");
    k("Rock Bridge has 6 locations. [s1]", "Locations: 6");
    k("The series includes “In Christ, We Win. So Why Do We Live Defeated? | Ephesians.” [s1]", "full stop inside a quotation");
    k("A sermon by Matt Evans on Sun 11.29.2026. [s1]", "weekday abbreviation breaks a name run");
    const r = checkPage("# X\n\nThe page lists Kids. [s1]\nSuits: Families with kids. [inferred]", idx, CHURCH).report;
    ok(r.kept === 2, "word after 'Suits:' is not a name", JSON.stringify(r.dropped));
    const g = new Map([["s1", indexSource("Group Details\nFaith at Work\nLanguage: English\nGospel centered prayer")]]);
    const gk = (sentence: string, name: string) => { const r = checkPage(sentence, g, CHURCH).report; ok(r.kept === 1 && !r.dropped.length, `kept: ${name}`, JSON.stringify(r.dropped)); };
    gk("An English-language Faith at Work group meets weekly. [s1]", "English-language from Language: English");
    gk("Adults meet for Gospel-centered prayer. [s1]", "hyphenated adjective keeps its capitalised head");
    const r3 = checkPage("A Spanish-language group meets weekly. [s1]", g, CHURCH).report;
    ok(r3.dropped.length === 1, "Spanish-language is dropped when the page says English");
    const r2 = checkPage("Rock Bridge has 7 locations. [s1]", idx, CHURCH).report;
    ok(r2.dropped.length === 1, "Locations: 6 does not support 7 locations");
  }

  // Whole page: a heading whose entries all drop goes too.
  {
    const md = ["# Ways", "", "## Men", "", "### Breakfast", "The breakfast is on Thursdays. [s1]", "", "### Rooted", "Rooted meets Wednesdays at 7pm. [s2]", "- Led by Pastor Chris Elrod. [s2]", ""].join("\n");
    const { markdown, report } = checkPage(md, index, CHURCH);
    ok(!markdown.includes("### Breakfast") && markdown.includes("### Rooted") && markdown.includes("- Led by Pastor Chris Elrod. [s2]") && report.kept === 2, "page rebuilt from kept sentences", markdown);
  }

  // ---------- right church ----------

  const church = { name: "Grace Community Church", city: "Dalton (multi-site)", website: "https://www.gracedalton.org/" };
  const addrs = extractAddresses("Our campus: 1400 Chattanooga Ave, Dalton, GA 30720");
  ok(addrs.has("1400 chattanooga"), "address key from church text", [...addrs].join("|"));
  ok(rightChurch({ body: '<a href="https://gracedalton.org/visit">site</a>', text: "A church" }, church).ok, "right church by website host");
  ok(rightChurch({ body: "", text: "Located at 1400 Chattanooga Avenue in north Georgia." }, church, addrs).ok, "right church by street address");
  ok(rightChurch({ body: "", text: "Grace Community Church in Dalton, Georgia, opened a food pantry." }, church).ok, "right church by name and town");
  ok(!rightChurch({ body: "", text: "Grace Community Church in Sun Valley, California." }, church, addrs).ok, "same name, other town is the wrong church");
  ok(!rightChurch({ body: "", text: "Dalton has many churches, including Grace Baptist." }, church, addrs).ok, "town without the name is the wrong church");
  {
    const gs = { name: "Prospect Baptist Church", city: "Walland", website: "https://sites.google.com/view/prospectbaptistwalland" };
    ok(!rightChurch({ body: '<a href="https://sites.google.com/view/otherchurch">x</a>', text: "Other" }, gs).ok, "shared host (Google Sites) needs the path");
    ok(rightChurch({ body: '<a href="https://sites.google.com/view/prospectbaptistwalland/home">x</a>', text: "" }, gs).ok, "Google Sites path matches");
    ok(sameSite("https://sites.google.com/view/prospectbaptistwalland/about", gs.website) && !sameSite("https://sites.google.com/view/other", gs.website), "sameSite respects a path");
  }
  {
    const campus = { name: "Saddleback Church", city: "Lake Forest", website: "https://saddleback.com/locations/campus-page/lake-forest-campus/" };
    ok(sameSite("https://saddleback.com/about/", campus.website) && sameSite("https://www.saddleback.com/", campus.website), "a campus page on the church's own host: the whole host is the site");
    ok(rightChurch({ body: '<a href="https://saddleback.com/">x</a>', text: "" }, campus).ok, "a campus page website matches the host alone");
  }

  // ---------- pagination ----------

  const BASE = "https://example.church/groups/";
  ok(nextPageUrl(`<a class="page-numbers" href="/groups/page/2/">2</a><a class="page-numbers" href="/groups/page/3/">3</a>`, BASE) === "https://example.church/groups/page/2/", "/page/2/ link");
  ok(nextPageUrl(`<a href="/groups/page/3/">3</a><a href="/groups/">1</a>`, "https://example.church/groups/page/2/") === "https://example.church/groups/page/3/", "page 2 -> 3");
  ok(nextPageUrl(`<a href="/groups?page=2">2</a>`, "https://example.church/groups") === "https://example.church/groups?page=2", "?page=2 link");
  ok(nextPageUrl(`<head><link rel="next" href="https://example.church/groups/page/2/"></head>`, BASE) === "https://example.church/groups/page/2/", "rel=next");
  ok(nextPageUrl(`<a href="/groups?offset=20">Next »</a>`, BASE.replace(/\/$/, "")) === "https://example.church/groups?offset=20", "Next » text link");
  ok(nextPageUrl(`<nav><a href="/next-steps">Next Steps</a><a href="/page/2425?x=1">News</a></nav>`, BASE) === null, "nav 'Next Steps' and /page/2425 are not pagination");
  ok(nextPageUrl(`<a href="/groups/page/1/">1</a>`, "https://example.church/groups/page/2/") === null, "no page after the last");
  ok(pageOf("https://x.org/events/page/4/?cat=2")?.n === 4 && pageOf("https://x.org/events/?paged=3")?.n === 3, "page numbers read");
  // Entry links: the largest group under one parent path, nav and pagination left out.
  {
    const listing = `<nav><a href="/about">About</a><a href="/give">Give</a></nav>
      <a href="/groups/mens-breakfast/">Men's Breakfast</a><a href="/groups/rooted/">Rooted</a><a href="/groups/young-adults/">Young Adults</a>
      <a href="/groups/page/2/">2</a><a href="/events/christmas/">Christmas</a>`;
    const e = entryLinks([{ url: BASE, html: listing }]);
    ok(e.length === 3 && e.every((u) => u.includes("/groups/") && !u.includes("/page/")), "entry links extend the listing path", JSON.stringify(e));
    const e2 = entryLinks([{ url: "https://rockbridge.cc/connect-group/page/2/", html: `<a href="/connect-group/mens-bible-study/">A</a><a href="/connect-group/">All</a><a href="/connect-group/page/3/">3</a><a href="/connect-group/feed/">RSS</a><a href="/find-a-group/">Find</a>` }]);
    ok(e2.length === 1 && e2[0] === "https://rockbridge.cc/connect-group/mens-bible-study/", "entry links from a later listing page", JSON.stringify(e2));
  }
  {
    const r = checkPage("# News\n\nThe church opened a food pantry. [s1]\nSome called the claim a hoax. [s1]", new Map([["s1", indexSource("The church opened a food pantry. Some called the claim a hoax.")]]), CHURCH, { sensitive: /hoax/i }).report;
    ok(r.kept === 1 && r.droppedSensitive === 1 && r.dropped[0].reason === "sensitive", "sensitive sentence dropped on outside pages", JSON.stringify(r));
  }
  ok(parseSitemap(`<sitemapindex><sitemap><loc>https://x.org/page-sitemap.xml</loc></sitemap></sitemapindex>`).isIndex, "sitemap index detected");
  assert.deepEqual(failures, []);
  assert.equal(checks, 77); // the spike's 78, less three that read saved pages outside the repo, plus two for a campus page website
});

// Phase 0 dropped these true sentences (church-knowledge-phase0-report.md §2.4, §7.3); the plan's §3
// step 4 lets the check accept them. Each has a false twin that must still drop.
test("v0.3: abbreviations, number words, names on one line, own-language names", () => {
  const one = (sentence: string, text: string, church = "St. Mary Catholic Parish") => checkPage(sentence, new Map([["s1", indexSource(text)]]), church).report;
  const kept = (sentence: string, text: string, name: string) => assert.equal(one(sentence, text).kept, 1, name);
  const dropped = (sentence: string, text: string, name: string) => assert.equal(one(sentence, text).kept, 0, name);

  // State codes.
  kept("St. Mary is a parish in Kenosha, Wisconsin. [s1]", "7307 40th Ave\nKenosha, WI 53142", "Wisconsin from WI");
  kept("The church is in Kenosha, WI. [s1]", "Kenosha, Wisconsin", "WI from Wisconsin");
  dropped("St. Mary is a parish in Kenosha, Illinois. [s1]", "Kenosha, WI 53142", "Illinois is not WI");
  dropped("The church sends a team to Oregon. [s1]", "Come for coffee or tea.", "the word 'or' is not Oregon");
  kept("The church sends a team to Oregon. [s1]", "Team trip: Portland, OR", "Oregon from OR in capitals");

  // Initialisms.
  const trinity = "It changed its affiliation in 1973 to the Presbyterian Church in America.";
  kept("It joined the PCA in 1973. [s1]", trinity, "PCA from Presbyterian Church in America");
  dropped("It joined the EPC in 1973. [s1]", trinity, "EPC is not in the source");
  kept("It is part of the Southern Baptist Convention. [s1]", "An SBC church.", "the words from SBC");
  dropped("It is part of the Southern Baptist Convention. [s1]", "An ABC church.", "the words need their own initialism");

  // Number words (the source's "four" is 4).
  kept("The class is for 4-year-olds. [s1]", "Sunday School for four-year-olds meets at 9:45.", "4-year from four-year");
  dropped("The class is for 5-year-olds. [s1]", "Sunday School for four-year-olds meets at 9:45.", "5-year is not four-year");

  // A name whose words are together on one short line of the source.
  kept("Saturday Vigil Mass is at 4:00 PM. [s1]", "Mass Times\nSaturday Vigil Mass: 4:00 PM", "Vigil Mass, words on one line");
  kept("Volunteers join Lake Forest Local Missions. [s1]", "Local Missions - Lake Forest\nSign up below.", "reordered words on one line");
  dropped("Saturday Vigil Mass is at 4:00 PM. [s1]", "Saturday Vigil: 4:00 PM\nAll other Masses are on Sunday morning at the parish church and its chapel, as listed in the bulletin.", "Mass only on a long line");
  dropped("Volunteers join Lake Forest Global Missions. [s1]", "Local Missions - Lake Forest", "a word not on the line");

  // A name kept beside its own-language form.
  kept("The Chinese (中文) congregation prays together on Sundays. [s1]", "中文\n主日 Sundays 10:00 AM", "Chinese beside 中文");
  dropped("The Chinese congregation prays together on Sundays. [s1]", "中文\n主日 Sundays 10:00 AM", "Chinese alone");
  dropped("The Korean (한국어) congregation prays together on Sundays. [s1]", "中文\n主日 Sundays 10:00 AM", "own-language form not in the source");
});
