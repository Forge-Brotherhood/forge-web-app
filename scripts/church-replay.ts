#!/usr/bin/env npx tsx
/**
 * Replays the church reader over the pages the Phase 0 spike saved, with no network except the model
 * calls, and compares the latest message and current series with the spike's recorded truth.
 *
 * Every request the reader makes is answered from the saved files of that run (robots.txt, pages,
 * feeds, and the YouTube and Google Calendar API answers in the order they were saved); anything not
 * saved fails as a network error would. "Today" is the day the run was made.
 *
 * Usage:
 *   CHURCH_FIXTURES_DIR=../../spikes/church-reader [CHURCH_RUN=data] npx tsx scripts/church-replay.ts [slug ...]
 *
 * CHURCH_FIXTURES_DIR holds <run>/<slug>/ (saved files), out<suffix>/<slug>.json (what was fetched,
 * from where), truth/<slug>.json and churches*.json. CHURCH_RUN is data (run 3, the default),
 * data-run2 or data-run1. Needs OPENAI_API_KEY. Not part of npm test: the pages stay outside the repo.
 */

import * as fs from "fs";
import * as path from "path";
import { callReaderModel } from "@/lib/church/readerModel";
import { readChurch, type ReadResult } from "@/lib/church/reader/readChurch";
import type { FetchLike } from "@/lib/church/reader/fetcher";

const root = process.env.CHURCH_FIXTURES_DIR;
if (!root) {
  console.error("Set CHURCH_FIXTURES_DIR to the spike folder (spikes/church-reader).");
  process.exit(1);
}
const run = process.env.CHURCH_RUN ?? "data";
const dataRoot = path.resolve(root, run);
const outRoot = path.resolve(root, run.replace(/^data/, "out"));
const readJson = (file: string) => JSON.parse(fs.readFileSync(file, "utf8"));

const churches = new Map<string, { slug: string; name: string; website: string; city?: string; region?: string; country?: string }>();
for (const f of fs.readdirSync(root).filter((f) => /^churches.*\.json$/.test(f))) for (const c of readJson(path.join(root, f))) churches.set(c.slug, c);

/** The same address with or without www, http or a trailing slash. */
const key = (url: string) => {
  try {
    const u = new URL(url);
    return `${u.hostname.replace(/^www\./, "")}${u.pathname.replace(/\/$/, "")}${u.search}`;
  } catch {
    return url;
  }
};

/** Answers the reader's requests from one church's saved files. */
function savedFetch(slug: string, prev: any): { fetch: FetchLike; missed: string[] } {
  const dir = path.join(dataRoot, slug);
  const files = fs.readdirSync(dir).sort();
  const load = (f: string) => fs.readFileSync(path.join(dir, f), "utf8");
  const byUrl = new Map<string, string>();
  for (const p of prev.reach?.pages ?? []) if (p.file && p.url) byUrl.set(key(p.url), p.file);
  for (const f of prev.sources?.feeds ?? []) if (f.file && f.url) byUrl.set(key(f.url), f.file);
  const robots = new Map<string, string>();
  for (const f of files) {
    const m = f.match(/^\d+-robots-(.+)\.txt$/);
    if (m) robots.set(m[1].replace(/^www\./, ""), f);
  }
  const robotsStatus = new Map<string, number>((prev.reach?.hosts ?? []).map((h: any) => [String(h.host).replace(/^www\./, ""), h.robotsStatus ?? 200]));
  // API answers, served in the order they were saved.
  const queues: Record<string, string[]> = {};
  for (const f of files) {
    const m = f.match(/^\d+-(yt-channel|yt-playlist|yt-details|yt-videos|gcal-events|apple-lookup)\./);
    if (m) (queues[m[1]] ??= []).push(f);
  }
  const missed: string[] = [];
  const respond = (body: string, status = 200, type = "text/html") => new Response(body, { status, headers: { "content-type": type } });
  const fromQueue = (name: string) => {
    const f = queues[name]?.shift();
    if (!f) return null;
    const body = load(f);
    const code = /^\s*\{\s*"error"/.test(body) ? Number(JSON.parse(body)?.error?.code ?? 404) : 200;
    return respond(body, code, "application/json");
  };
  const fetch: FetchLike = async (url) => {
    const u = new URL(url);
    const host = u.hostname.replace(/^www\./, "");
    if (u.pathname === "/robots.txt") {
      const f = robots.get(host);
      return f ? respond(load(f), robotsStatus.get(host) ?? 200, "text/plain") : respond("", 404, "text/plain");
    }
    let answer: Response | null = null;
    if (host === "googleapis.com") {
      const part = u.searchParams.get("part") ?? "";
      if (u.pathname.endsWith("/youtube/v3/channels")) answer = fromQueue("yt-channel");
      else if (u.pathname.endsWith("/youtube/v3/playlistItems")) answer = fromQueue("yt-playlist");
      else if (u.pathname.endsWith("/youtube/v3/videos")) answer = fromQueue(part.includes("liveStreamingDetails") ? "yt-details" : "yt-videos");
      else if (u.pathname.includes("/calendar/v3/")) answer = fromQueue("gcal-events");
    } else if (host === "itunes.apple.com") answer = fromQueue("apple-lookup");
    else {
      const f = byUrl.get(key(url));
      if (f) answer = respond(load(f), 200, f.endsWith(".xml") ? "application/rss+xml" : f.endsWith(".ics") ? "text/calendar" : "text/html");
    }
    if (answer) return answer;
    missed.push(url);
    throw new Error("not saved");
  };
  return { fetch, missed };
}

const show = (v: unknown) => (v == null ? "-" : String(v));
const same = (a?: string | null, b?: string | null) => Boolean(a && b) && a!.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim() === b!.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();

async function main() {
  const wanted = process.argv.slice(2);
  const slugs = fs
    .readdirSync(outRoot)
    .filter((f) => f.endsWith(".json"))
    .map((f) => f.replace(/\.json$/, ""))
    .filter((s) => (wanted.length ? wanted.includes(s) : true) && fs.existsSync(path.join(dataRoot, s)) && churches.has(s));
  for (const slug of slugs) {
    const church = churches.get(slug)!;
    const prev = readJson(path.join(outRoot, `${slug}.json`));
    const truthFile = path.join(root!, "truth", `${slug}.json`);
    const truth = fs.existsSync(truthFile) ? readJson(truthFile) : null;
    const { fetch, missed } = savedFetch(slug, prev);
    let result: ReadResult;
    try {
      result = await readChurch(
        { id: slug, name: church.name, website: church.website, city: church.city, region: church.region, country: church.country },
        { fetch, model: callReaderModel, now: () => new Date(prev.ranAt), googleApiKey: "replay", hostGapMs: 0 }
      );
    } catch (error) {
      console.log(JSON.stringify({ slug, error: error instanceof Error ? error.message : String(error) }));
      continue;
    }
    const kinds: Record<string, number> = {};
    for (const it of result.items) kinds[it.kind] = (kinds[it.kind] ?? 0) + 1;
    const latest = result.latestMessage;
    console.log(
      JSON.stringify({
        slug,
        refused: result.reach.refused,
        items: kinds,
        latest: latest ? { title: latest.title, date: latest.startsAt, passages: latest.passages, series: latest.series, generic: latest.generic ?? false, stale: latest.stale ?? false } : null,
        currentSeries: result.currentSeries ? { title: result.currentSeries.title, from: result.currentSeries.from } : null,
        truth: truth ? { latest: truth.latestMessage ? { title: truth.latestMessage.title, date: truth.latestMessage.date, passages: truth.latestMessage.passages } : null, currentSeries: truth.currentSeries?.title ?? null } : null,
        latestTitleMatch: same(latest?.title, truth?.latestMessage?.title),
        latestDateMatch: Boolean(latest && truth?.latestMessage?.date && latest.startsAt.slice(0, 10) === truth.latestMessage.date),
        seriesMatch: same(result.currentSeries?.title, truth?.currentSeries?.title) || (!result.currentSeries && !truth?.currentSeries),
        notSaved: missed.length,
        modelCalls: result.cost.modelCalls,
        tokens: `${result.cost.inputTokens}/${result.cost.outputTokens}`,
      })
    );
    console.error(`${slug}: latest ${show(latest?.title)} ${show(latest?.startsAt)} | truth ${show(truth?.latestMessage?.title)} ${show(truth?.latestMessage?.date)} | series ${show(result.currentSeries?.title)} | truth ${show(truth?.currentSeries?.title)}`);
  }
}

main().then(
  () => process.exit(0),
  (error) => {
    console.error(error);
    process.exit(1);
  }
);
