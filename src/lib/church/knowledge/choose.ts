import { townOf } from "./check";
import { BudgetStop, callModel, errorNote, type Chosen, type Knowledge } from "./context";
import { chooseSystem, ROLES } from "./prompts";
import { normUrl } from "./site";

/**
 * Picks pages from a candidate map (normUrl -> { url, text }) with one low-effort model call per level
 * (church-knowledge-phase1-plan.md §2). Pages whose address or link text names services, beliefs,
 * groups, events, next steps or visiting are always read, first, whatever the model picks (plan §3
 * step 1: Phase 0's choice varied run to run). Code keeps only URLs that were candidates.
 */

const MAX_ALWAYS = 12;

// Matched against the last part of the address and the link text.
const ALWAYS: Array<[RegExp, Chosen["role"]]> = [
  [/belie|statement.of.faith|doctrin|what.we.teach/i, "beliefs"],
  [/service.times|times.(and|&).location|worship.times|mass.times|plan.(a|your).visit|im.new|i.m.new|new.here|first.time|what.to.expect|^visit$/i, "gathering"],
  [/next.steps?|get.started|membership|baptism/i, "next-steps"],
  [/^(small.)?groups?$|find.a.group|life.groups|connect.groups?|community.groups/i, "ways"],
  [/^events?$|calendar|what.?s.(on|happening)|upcoming/i, "events"],
];

export function alwaysRead(candidates: Map<string, { url: string; text: string }>): Chosen[] {
  const out: Chosen[] = [];
  for (const c of candidates.values()) {
    let path: string[];
    try {
      path = new URL(c.url).pathname.split("/").filter(Boolean);
    } catch {
      continue;
    }
    if (path.length > 2) continue; // a hub, not one event or group
    const tail = (path[path.length - 1] ?? "").replace(/\.\w+$/, "");
    const hit = ALWAYS.find(([re]) => re.test(tail) || c.text.split(" / ").some((t) => re.test(t.trim())));
    if (hit) out.push({ url: c.url, role: hit[1] });
    if (out.length >= MAX_ALWAYS) break;
  }
  return out;
}

export async function choosePages(k: Knowledge, step: string, candidates: Map<string, { url: string; text: string }>, max: number): Promise<Chosen[]> {
  if (!candidates.size) return [];
  const always = alwaysRead(candidates);
  const list = [...candidates.values()].slice(0, 800);
  let res;
  try {
    res = await callModel(k, step, {
      effort: "low",
      instructions: chooseSystem(k.today),
      maxOutput: 12_000,
      input: [
        `Church: ${k.church.name}, ${townOf(k.church)}, ${k.church.region ?? ""} (${k.church.country ?? ""})`,
        `Website: ${k.homeUrl}`,
        `Pick at most ${max} pages.`,
        `Candidate pages (${list.length}${candidates.size > list.length ? ` of ${candidates.size}` : ""}):\n${list.map((c) => `- ${c.url}${c.text ? ` — ${c.text}` : ""}`).join("\n")}`,
      ].join("\n\n"),
    });
  } catch (e) {
    if (e instanceof BudgetStop) throw e;
    k.errors.push(errorNote(`choose (${step})`, e));
    return always;
  }
  const picked: Chosen[] = [];
  for (const p of Array.isArray(res.json?.pages) ? res.json.pages : []) {
    const key = normUrl(String(p?.url ?? ""));
    const c = key && candidates.get(key);
    if (!c || !(ROLES as readonly string[]).includes(p.role)) continue;
    picked.push({ url: c.url, role: p.role, ...(p.role === "directory" ? { of: p.of === "events" ? "events" : "ways" } : {}) } as Chosen);
  }
  // Always-read pages first, with the model's role when it picked them too.
  const chosen: Chosen[] = [];
  const seen = new Set<string>();
  for (const c of [...always.map((a) => picked.find((p) => normUrl(p.url) === normUrl(a.url)) ?? a), ...picked]) {
    const key = normUrl(c.url)!;
    if (seen.has(key)) continue;
    seen.add(key);
    chosen.push(c);
  }
  return chosen.slice(0, max + always.length);
}
