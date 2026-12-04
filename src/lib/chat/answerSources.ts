/**
 * The sources of an answer (lumen-answers-plan.md, Phase 2): the church pages Lumen read for it.
 *
 * The knowledge tools hand Lumen sections with `[sN]` citations and each citation's page. Lumen keeps
 * the citations of what it passes on; they are taken out of the text before it reaches the app, and
 * the pages they name, if they were handed out, become the answer's sources. Only public church pages
 * are named here; nothing about the person.
 */

export type AnswerSource = {
  kind: "church_page";
  url: string;
  /** What the page is about, from the knowledge entry that cited it ("Men's breakfast"). */
  title: string;
  /** The church's name. */
  site: string;
  /** The page's host without "www.". */
  host: string;
  /** Our copy of the site's icon, as a path on this server. */
  icon: string | null;
  /** When the church's knowledge was last read, "YYYY-MM-DD". */
  readAt: string | null;
};

/** A citation Lumen may keep, as handed out: its page and what the entry that cited it is about. */
export type HandedOutSource = { url: string; title: string };

// A citation as Lumen writes it, with the spaces before it: " [s4]", " [s4][s7]"; also "[inferred]".
const MARK = /[ \t]*\[(s\d+|inferred)\]/gi;
// What could still become a citation once more text arrives: spaces, then the start of one.
const MAYBE_MARK = /[ \t]*(\[(s\d{0,5}|i[nferd]{0,7})?)?$/i;

/**
 * Takes citations out of streamed text. Text that might be the start of one is held until the next
 * delta (or `flush`) shows what it is. The refs taken out are kept in order of first use.
 */
export function createCitationFilter() {
  let held = "";
  const refs: string[] = [];
  const strip = (text: string) =>
    text.replace(MARK, (_, ref: string) => {
      const r = ref.toLowerCase();
      if (r !== "inferred" && !refs.includes(r)) refs.push(r);
      return "";
    });
  return {
    refs,
    push(delta: string): string {
      const text = held + delta;
      const tail = text.match(MAYBE_MARK)?.[0] ?? "";
      held = tail;
      return strip(text.slice(0, text.length - tail.length));
    },
    flush(): string {
      const text = strip(held);
      held = "";
      return text;
    },
  };
}

/** Citations taken out of finished text, e.g. a round's whole text; the text without them. */
export function stripCitations(text: string): string {
  return text.replace(MARK, "");
}

/** The heading an entry carries: the last part of a section's heading path, or the nearest heading above. */
function titleFor(text: string, ref: string): string | null {
  const at = text.toLowerCase().indexOf(`[${ref}]`);
  if (at < 0) return null;
  const above = text.slice(0, at).split("\n");
  for (let i = above.length - 1; i >= 0; i--) {
    const heading = above[i].match(/^#{1,4}\s+(.+)$/);
    if (heading) return heading[1].trim();
  }
  // A search section starts with its heading path on a line of its own: "Groups > Men's breakfast".
  const first = text.split("\n", 1)[0];
  if (above.length > 1 && !/\[(s\d+|inferred)\]/i.test(first)) return first.split(" > ").at(-1)!.trim() || null;
  return null;
}

/** A page's name from its address when no entry names it: ".../mens-breakfast/" → "Mens breakfast". */
function titleFromUrl(url: string): string {
  try {
    const last = new URL(url).pathname.split("/").filter(Boolean).at(-1);
    if (!last) return "Home page";
    const words = decodeURIComponent(last).replace(/\.\w+$/, "").replace(/[-_]+/g, " ").trim();
    return words.charAt(0).toUpperCase() + words.slice(1);
  } catch {
    return url;
  }
}

/**
 * The citations a search_church or open_church_page answer handed out, with their pages. Other tools'
 * answers hand out none.
 */
export function handedOutSources(output: string): Map<string, HandedOutSource> {
  const found = new Map<string, HandedOutSource>();
  let parsed: { sources?: Record<string, string>; sections?: Array<{ text?: string }>; markdown?: string };
  try {
    parsed = JSON.parse(output);
  } catch {
    return found;
  }
  if (!parsed?.sources || typeof parsed.sources !== "object") return found;
  const texts = [...(parsed.sections ?? []).map((s) => s.text ?? ""), parsed.markdown ?? ""];
  for (const [ref, url] of Object.entries(parsed.sources)) {
    if (typeof url !== "string") continue;
    const title = texts.map((t) => titleFor(t, ref.toLowerCase())).find(Boolean) ?? titleFromUrl(url);
    found.set(ref.toLowerCase(), { url, title });
  }
  return found;
}

/** The church tools' answers earlier in the conversation, as sent back in `history`. */
export function handedOutInHistory(history: unknown[], toolNames: Set<string>): Map<string, HandedOutSource> {
  const calls = new Set<string>();
  const found = new Map<string, HandedOutSource>();
  for (const item of history as Array<Record<string, unknown>>) {
    if (item?.type === "function_call" && toolNames.has(String(item.name))) calls.add(String(item.call_id));
    if (item?.type === "function_call_output" && calls.has(String(item.call_id)) && typeof item.output === "string") {
      for (const [ref, source] of handedOutSources(item.output)) found.set(ref, source);
    }
  }
  return found;
}

const hostOf = (url: string) => {
  try {
    return new URL(url).hostname.replace(/^www\./, "");
  } catch {
    return "";
  }
};

/** The answer's sources: each cited page that was handed out, once, in order of first citation. */
export function answerSources(args: {
  refs: string[];
  handedOut: Map<string, HandedOutSource>;
  church: { name: string; host: string | null; readAt: Date | null };
}): AnswerSource[] {
  const sources: AnswerSource[] = [];
  for (const ref of args.refs) {
    const page = args.handedOut.get(ref);
    if (!page || sources.some((s) => s.url === page.url)) continue;
    const host = hostOf(page.url);
    // The icon is the church's own site's; a page on another host has none of ours.
    const icon = args.church.host && host === args.church.host ? `/api/church-icon/${encodeURIComponent(host)}` : null;
    sources.push({
      kind: "church_page",
      url: page.url,
      title: page.title,
      site: args.church.name,
      host,
      icon,
      readAt: args.church.readAt ? args.church.readAt.toISOString().slice(0, 10) : null,
    });
  }
  return sources;
}
