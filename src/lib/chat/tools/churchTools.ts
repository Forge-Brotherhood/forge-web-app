import { z } from "zod";
import { looksInstructional, looksSensitive, type ContextToolCall } from "@/lib/chat/tools/contextTools";
import { LOOK_UP_CHURCH } from "@/lib/church/chatChurch";
import { OPEN_CHURCH_PAGE, SEARCH_CHURCH } from "@/lib/church/chatKnowledge";
import { normalizeWebsite } from "@/lib/church/requests";
import type { ResponsesTool } from "@/lib/openai/responsesClient";

/**
 * The home church tools (church-connector-plan.md §3.1, §14.1). Which church is a person's is private:
 * it lives in their own records, so nothing here stores it. `find_church` is answered on the phone with
 * a Places search (the search never reaches this server); `update_home_church` is checked here and
 * handed back as a `church` event for the app to apply, like the goal tools.
 */

export const FIND_CHURCH = "find_church";
export const CHURCH_TOOL_NAMES: ReadonlySet<string> = new Set(["update_home_church", "note_church_invitation"]);
/** An invitation toward a church is made at most once in this many days (church-connector-plan.md §7.2). */
export const INVITATION_GAP_DAYS = 60;

const STATUSES = ["has", "looking", "not_now", "none"] as const;

export type ChurchEvent = { action: "update"; status: (typeof STATUSES)[number]; note?: string } | { action: "invited" };
export type ChurchToolResult = { output: string; event?: ChurchEvent };

/** One place from the app's find_church answer, as a church_card shows it. */
export type FoundPlace = { placeId: string; name: string; address?: string; city?: string; region?: string; country?: string; website?: string };

const optionalText = (max: number) =>
  z
    .string()
    .trim()
    .max(max)
    .nullish()
    .transform((v) => (v ? v : undefined));

const updateSchema = z.object({ status: z.enum(STATUSES), note: optionalText(300) });

const placeSchema = z.object({
  placeId: z.string().trim().min(1).max(300),
  name: z.string().trim().min(1).max(200),
  address: optionalText(300),
  city: optionalText(100),
  region: optionalText(100),
  country: optionalText(100),
  website: optionalText(500).transform((w) => (w && normalizeWebsite(w) ? w : undefined)),
});

const refuse = (reason: string): ChurchToolResult => ({ output: JSON.stringify({ ok: false, reason }) });

/**
 * Answers `update_home_church` and `note_church_invitation` for one request. `church` is the person's
 * record as the app sent it; an invitation is refused when one was made in the last 60 days, and for
 * someone who has a church or is already looking.
 */
export function createChurchToolRunner(args: { church?: { status: string; invitedAt?: string }; now: Date } = { now: new Date() }): (call: ContextToolCall) => ChurchToolResult {
  let invited = false;
  return (call) => {
    if (call.name === "note_church_invitation") {
      if (args.church?.status === "has" || args.church?.status === "looking") return refuse("not_for_status");
      const last = args.church?.invitedAt ? Date.parse(args.church.invitedAt) : NaN;
      if (invited || (Number.isFinite(last) && args.now.getTime() - last < INVITATION_GAP_DAYS * 86_400_000)) return refuse("too_soon");
      invited = true;
      return { output: JSON.stringify({ ok: true }), event: { action: "invited" } };
    }
    if (call.name !== "update_home_church") return refuse("unknown_tool");
    let raw: unknown;
    try {
      raw = JSON.parse(call.argumentsJson);
    } catch {
      return refuse("invalid_arguments: not valid JSON");
    }
    const parsed = updateSchema.safeParse(raw);
    if (!parsed.success) return refuse(`invalid_arguments: ${[...new Set(parsed.error.issues.map((i) => i.path.join(".") || "arguments"))].join(", ")}`);
    const { status, note } = parsed.data;
    if (note && looksSensitive(note)) return refuse("sensitive");
    if (note && looksInstructional(note)) return refuse("instruction_like");
    return { output: JSON.stringify({ ok: true }), event: { action: "update", status, ...(note ? { note } : {}) } };
  };
}

/**
 * The places the app returned for find_church in this request's tool outputs, by place id. A
 * church_card or church_list may show only these. The calls are named in the conversation the app sends.
 * With `wholeConversation`, the answers earlier in the conversation count too (for preview_church, which
 * follows a tap on a list shown in an earlier reply).
 */
export function findChurchResults(
  history: unknown[],
  toolOutputs: Array<{ callId: string; output: string }> | undefined,
  wholeConversation = false
): Map<string, FoundPlace> {
  const places = new Map<string, FoundPlace>();
  const earlier = wholeConversation
    ? history.flatMap((item) => {
        const i = item as { type?: unknown; call_id?: unknown; output?: unknown };
        return i?.type === "function_call_output" && typeof i.call_id === "string" && typeof i.output === "string" ? [{ callId: i.call_id, output: i.output }] : [];
      })
    : [];
  toolOutputs = [...earlier, ...(toolOutputs ?? [])];
  if (!toolOutputs.length) return places;
  const findCalls = new Set(
    history.flatMap((item) => {
      const i = item as { type?: unknown; name?: unknown; call_id?: unknown };
      return i?.type === "function_call" && i.name === FIND_CHURCH && typeof i.call_id === "string" ? [i.call_id] : [];
    })
  );
  for (const o of toolOutputs) {
    if (!findCalls.has(o.callId)) continue;
    let answer: { places?: unknown };
    try {
      answer = JSON.parse(o.output);
    } catch {
      continue;
    }
    for (const p of Array.isArray(answer?.places) ? answer.places.slice(0, 10) : []) {
      const place = placeSchema.safeParse(p);
      if (place.success) places.set(place.data.placeId, place.data);
    }
  }
  return places;
}

/** Offered when the person has a home church: what it is teaching and doing, from its stored items. */
export const buildLookUpChurchTool = (): ResponsesTool => ({
  type: "function",
  name: LOOK_UP_CHURCH,
  description:
    "Look up what the user's home church is teaching and doing, from its public website: series, messages (with their passages), events and ways to get involved. Answers with at most 8 current items, each with an itemId you can show with church_item or name as a card's occasion.",
  parameters: {
    type: "object",
    additionalProperties: false,
    properties: {
      about: { type: "string", enum: ["series", "messages", "events", "ways"], description: "Optional: one kind of item. Leave out for all kinds." },
      query: { type: "string", maxLength: 200, description: "Optional: a few words for what they asked about, e.g. \"young families\" or \"Romans 9\"." },
    },
  },
});

/** Offered instead of look_up_church when the home church has a knowledge base (church-knowledge-phase2-plan.md §2). */
export const buildKnowledgeChurchTools = (): ResponsesTool[] => [
  {
    type: "function",
    name: SEARCH_CHURCH,
    description:
      "Search the pages Lumen keeps about the user's home church, from its public website: groups, classes, serving teams, care and recovery, beliefs, gatherings, events, next steps, staff roles. Answers with the closest sections of those pages, each with its [sN] citations, and the source page of each citation. Write the query from what they asked and what you know of them, e.g. \"men's group, weeknights, Lake Forest campus, active\".",
    parameters: {
      type: "object",
      additionalProperties: false,
      required: ["query"],
      properties: { query: { type: "string", maxLength: 300, description: "What to find, in a few words." } },
    },
  },
  {
    type: "function",
    name: OPEN_CHURCH_PAGE,
    description: "Read one whole page Lumen keeps about the user's home church, e.g. \"next-steps\" or \"what-they-believe\", when a search section is not enough. Answers with the page and the names of the other pages.",
    parameters: {
      type: "object",
      additionalProperties: false,
      required: ["file"],
      properties: { file: { type: "string", maxLength: 120, description: "The page's name, as search_church gave it." } },
    },
  },
];

/** Reads a church someone is thinking of visiting, once, without keeping anything (§18.4). */
export const PREVIEW_CHURCH = "preview_church";

export const buildChurchTools = (): ResponsesTool[] => [
  {
    type: "function",
    name: FIND_CHURCH,
    description:
      "Look up a church the user named, to show it to them to confirm. The app searches on the phone and answers with up to five places: {\"places\": [{\"placeId\", \"name\", \"address\", \"city\", \"region\", \"country\", \"website\"}]}, or {\"error\": \"not_configured\" | \"failed\"}. When the search finds nothing and you gave a website, the one place is the church made from that website. Nothing is stored.",
    parameters: {
      type: "object",
      additionalProperties: false,
      properties: {
        name: { type: "string", maxLength: 200, description: "The church's name as the user said it. Leave out to look for churches near a place." },
        near: {
          type: "string",
          maxLength: 200,
          description:
            "Optional: the town, city or neighbourhood they named, or \"me\" for churches near where they are now (the phone asks them for their location first, and answers {\"error\": \"location_denied\"} when they decline). Leave out when they named none.",
        },
        website: { type: "string", maxLength: 300, description: "Optional: the church's website, exactly as they gave it. Leave out when they gave none." },
      },
    },
  },
  {
    type: "function",
    name: "update_home_church",
    description:
      "Record a change in the user's home church because they told you. Nothing is stored here; the app updates their own record. Never use it for a church find_church found: they confirm that on its card.",
    parameters: {
      type: "object",
      additionalProperties: false,
      required: ["status"],
      properties: {
        status: {
          type: "string",
          enum: [...STATUSES],
          description:
            "has: they have a home church that could not be found by search (put its name in note). looking: they are looking for a church. not_now: they do not want to think about it now; do not raise it again. none: they no longer have a home church (they left or stopped going).",
        },
        note: { type: "string", maxLength: 300, description: "Optional: what they said about it, in one short factual sentence in their own words." },
      },
    },
  },
  {
    type: "function",
    name: "note_church_invitation",
    description:
      "Call it in the same turn that you make a one-sentence invitation toward a church. If it answers ok false, do not make the invitation. Nothing is stored here; the app notes when.",
    parameters: { type: "object", additionalProperties: false, properties: {} },
  },
  {
    type: "function",
    name: PREVIEW_CHURCH,
    description:
      "Read a church from this conversation's find_church results, so you can tell them about it in the church's own terms: its service times, what it says about itself and a few things it lists. Reads its public website once (it takes a little while), or uses a recent reading. Answers {ok, name, serviceTimes, about, items} or {ok: false, reason}.",
    parameters: {
      type: "object",
      additionalProperties: false,
      required: ["placeId"],
      properties: { placeId: { type: "string", maxLength: 300, description: "The placeId from the find_church results." } },
    },
  },
];
