#!/usr/bin/env npx tsx
/**
 * The heartbeat lab as a page, for this computer only: look at what the guide is given about a person,
 * run a heartbeat, read and correct its working directory, turn its ideas into actions, answer those
 * actions as the person would, give points to the ideas and actions you want more of, and comment on
 * its files. It is not part of the app.
 *
 * Usage, from the repository root:
 *   npx tsx --env-file=.env scripts/heartbeat-lab/web.ts
 * then open http://127.0.0.1:4477. See scripts/heartbeat-lab/README.md.
 */

import * as fs from "fs";
import * as http from "http";
import * as path from "path";
import { GUIDE_SOUL } from "@/lib/guide/soul";
import { DEFAULT_EFFORT, DEFAULT_MODEL, areaOf, gatherCommunity, listSamples, readSample, writeSample } from "./core";
import { addComment, readBeats, readComments, readPoints, readPrompt, readWorkspace, removeComment, resetWorkspace, runStep, writePoints, writePrompt, writeWorkspaceFile, type Step } from "./heartbeat";

const PORT = 4477;
// Only this page may call the server: a heartbeat spends money, and other calls write files.
const HOSTS = [`127.0.0.1:${PORT}`, `localhost:${PORT}`];
const SAMPLE_NAME = /^[a-z0-9][a-z0-9-]*$/;
const isStep = (value: unknown): value is Step => value === "heartbeat" || value === "actions";

async function body(req: http.IncomingMessage): Promise<any> {
  let text = "";
  for await (const chunk of req) text += chunk;
  return JSON.parse(text || "{}");
}

async function handle(req: http.IncomingMessage, url: URL): Promise<unknown> {
  const route = `${req.method} ${url.pathname}`;
  if (route === "GET /api/lab") {
    return { samples: listSamples(), prompts: { heartbeat: readPrompt("heartbeat"), actions: readPrompt("actions") }, soul: GUIDE_SOUL.trim(), model: DEFAULT_MODEL, effort: DEFAULT_EFFORT, hasKey: Boolean(process.env.OPENAI_API_KEY) };
  }
  if (route === "PUT /api/prompt") {
    const { step, prompt } = await body(req);
    if (!isStep(step)) throw new Error("Not found");
    writePrompt(step, String(prompt ?? ""));
    return {};
  }
  const sample = url.searchParams.get("name") ?? "";
  if (!SAMPLE_NAME.test(sample)) throw new Error("A sample name is lowercase letters, numbers and hyphens.");
  if (route === "GET /api/sample") return { ...readSample(sample), area: areaOf(readSample(sample))?.area ?? "", workspace: readWorkspace(sample), beats: readBeats(sample), points: readPoints(sample), comments: readComments(sample) };
  if (route === "PUT /api/sample") {
    writeSample(sample, await body(req));
    return {};
  }
  if (route === "POST /api/step") {
    const { step, model, effort } = await body(req);
    if (!isStep(step)) throw new Error("Not found");
    return runStep(step, sample, { model, effort });
  }
  if (route === "PUT /api/workspace") {
    const { path: name, content, reset } = await body(req);
    if (reset) resetWorkspace(sample);
    else writeWorkspaceFile(sample, String(name ?? ""), String(content ?? ""));
    return {};
  }
  if (route === "PUT /api/points") {
    const { key, kind, points, note, text } = await body(req);
    if (typeof key !== "string" || !key || (kind !== "idea" && kind !== "action") || !(points === null || [1, 2, 3, 4, 5].includes(points))) throw new Error("Points are 1 to 5, for an idea or an action.");
    writePoints(sample, key, { kind, points, note: String(note ?? "").trim(), text: String(text ?? "") });
    return {};
  }
  if (route === "PUT /api/comments") {
    const { remove, file, quote, context, comment } = await body(req);
    if (remove) return removeComment(sample, String(remove)), {};
    if (!String(comment ?? "").trim()) throw new Error("Write the comment first.");
    addComment(sample, { file: String(file ?? ""), quote: String(quote ?? ""), context: String(context ?? ""), comment: String(comment).trim() });
    return {};
  }
  if (route === "POST /api/community") {
    const { area, model, effort } = await body(req);
    if (!String(area ?? "").trim()) throw new Error("Say which area to search.");
    return { found: await gatherCommunity(sample, String(area).trim(), { model, effort }) };
  }
  throw new Error("Not found");
}

http
  .createServer(async (req, res) => {
    const url = new URL(req.url ?? "/", `http://${HOSTS[0]}`);
    const origin = req.headers.origin;
    if (!HOSTS.includes(req.headers.host ?? "") || (origin && !HOSTS.includes(origin.replace("http://", "")))) {
      res.writeHead(403).end();
      return;
    }
    if (req.method === "GET" && url.pathname === "/") {
      res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" }).end(fs.readFileSync(path.join(__dirname, "web.html")));
      return;
    }
    try {
      const result = await handle(req, url);
      res.writeHead(200, { "Content-Type": "application/json" }).end(JSON.stringify(result));
    } catch (error) {
      res.writeHead(500, { "Content-Type": "application/json" }).end(JSON.stringify({ error: error instanceof Error ? error.message : String(error) }));
    }
  })
  .listen(PORT, "127.0.0.1", () => console.log(`Heartbeat lab: http://127.0.0.1:${PORT}`));
