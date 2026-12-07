import { BOOK_NAME_TO_CODE } from "@/lib/bible/bookCodes";
import type { Entry } from "./entries";
import type { ModelCall } from "./model";
import { textOf } from "./model";

/**
 * The agent's web search (contract §11). A search is a separate request that is sent only the query,
 * and a query that names the person, or anyone named in their own words, is refused in code.
 */

const SEARCH_INSTRUCTIONS =
  "Search the web and report what you find, for someone who helps the people of that place. Report only what a page you opened says: names, dates, times, places, costs and what has to be done ahead, each with the address of its page. Leave out anything whose date has passed and anything you cannot tell is happening this year. Plain text, 300 words at most.";

/** Capitalised words that are not a person's name. Places and churches are public and come from the around lines. */
const NOT_NAMES = new Set(
  [
    "god", "jesus", "christ", "lord", "spirit", "holy", "father", "bible", "scripture", "gospel", "psalm", "psalms", "church", "sunday",
    "monday", "tuesday", "wednesday", "thursday", "friday", "saturday", "january", "february", "march", "april", "may", "june", "july",
    "august", "september", "october", "november", "december", "christmas", "easter", "advent", "lent", "amen",
    ...Object.keys(BOOK_NAME_TO_CODE).flatMap((name) => name.toLowerCase().split(" ")),
  ]
);

const words = (text: string) => text.toLowerCase().match(/[a-z][a-z'’]*/g) ?? [];

/**
 * The names a search may not carry: the person's first name, and every capitalised word inside
 * their own quoted words that is not at the start of a sentence, less the words of what is around
 * them (their church and town are public) and the words above.
 */
export function namesOf(first: string, entries: Entry[], around: Entry[]): Set<string> {
  const names = new Set<string>();
  const firstName = first.match(/first name is ([^.\s]+)/)?.[1];
  if (firstName && firstName !== "(name)") names.add(firstName.toLowerCase());
  const publicWords = new Set([...around.flatMap((e) => words(e.line)), ...words(first.match(/, in ([^.]+)\./)?.[1] ?? "")]);
  for (const { line } of entries) {
    for (const [, quoted] of line.matchAll(/"([^"]+)"/g)) {
      for (const match of quoted.matchAll(/(?<![.!?]\s|^)\b([A-Z][a-z]+(?:['’][a-z]+)?)\b/g)) {
        const word = match[1].toLowerCase().replace(/['’]s$/, "");
        if (!NOT_NAMES.has(word) && !publicWords.has(word)) names.add(word);
      }
    }
  }
  return names;
}

/** Why a query may not be sent, or null. */
export function refuseQuery(query: string, names: Set<string>): string | null {
  const named = words(query).map((w) => w.replace(/['’]s$/, "")).find((w) => names.has(w));
  return named ? "Not searched. The query names a person from their records. A search names only places, dates and kinds of things: say it again without the name." : null;
}

/** One search, sent only the query and what it is looking for. */
export async function searchWeb(callModel: ModelCall, model: string, query: string, lookingFor: string, today: string, signal: AbortSignal): Promise<{ text: string; inputTokens: number; outputTokens: number }> {
  const body = await callModel(
    {
      model,
      reasoning: { effort: "low" },
      instructions: SEARCH_INSTRUCTIONS,
      input: `Search for: ${query}\nLooking for: ${lookingFor}\n${today}.`,
      tools: [{ type: "web_search" }],
    },
    signal
  );
  return { text: textOf(body) ?? "Nothing found.", inputTokens: body.usage?.input_tokens ?? 0, outputTokens: body.usage?.output_tokens ?? 0 };
}
