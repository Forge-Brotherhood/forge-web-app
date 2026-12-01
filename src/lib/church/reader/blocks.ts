// A model-extracted date is kept only if it is written inside the item's own block of the page (see
// dateInOwnBlock). An audio or video player is dated only from its own element. A small tolerant
// HTML tree is built here; nothing in the page is executed.

import { datePatterns } from "./dates";
import { decodeEntities } from "./html";

type Node = { tag: string; parent: Node | null; start: number; end: number; depth: number; media: boolean; hasHeading: boolean };
export type PageTree = { nodes: Node[]; text: string };

const VOID = new Set("area base br col embed hr img input link meta param source track wbr".split(" "));
const SKIP = new Set(["script", "style", "noscript", "template", "head", "svg"]);
const BLOCK_SEP = new Set("p div section article header footer nav main aside li ul ol h1 h2 h3 h4 h5 h6 tr td th table blockquote figure figcaption dt dd br hr time".split(" "));
const MEDIA_TAGS = new Set(["audio", "video", "iframe", "embed", "object"]);
const MEDIA_FILE = /\.(mp3|m4a|mp4|m4v|wav|aac|ogg|oga|mov|webm)(\b|\?)/i;
const WHOLE_PAGE = 0.8; // a block covering this share of the page text is "the whole page"

export const normText = (s: string) =>
  String(s).toLowerCase().replace(/[‘’`´]/g, "'").replace(/[“”]/g, '"').replace(/[–—]/g, "-").replace(/\s+/g, " ");

export function buildTree(html: string): PageTree {
  const root: Node = { tag: "#root", parent: null, start: 0, end: 0, depth: 0, media: false, hasHeading: false };
  const nodes = [root];
  const stack = [root];
  let text = "";
  const append = (s: string) => {
    let t = normText(s);
    if (!t) return;
    if (t.startsWith(" ") && (text === "" || text.endsWith(" "))) t = t.slice(1);
    text += t;
  };
  const sep = () => {
    if (text && !text.endsWith(" ")) text += " ";
  };
  const close = (i: number) => {
    while (stack.length - 1 >= i) {
      const n = stack.pop()!;
      n.end = text.length;
      if (n.parent && n.hasHeading) n.parent.hasHeading = true;
      if (BLOCK_SEP.has(n.tag)) sep();
    }
  };
  const closeOpen = (tags: Set<string>, stopAt: Set<string>) => {
    for (let i = stack.length - 1; i > 0; i--) {
      if (stopAt.has(stack[i].tag)) return;
      if (tags.has(stack[i].tag)) {
        close(i);
        return;
      }
    }
  };
  const re = /<!--[\s\S]*?-->|<(\/?)([a-zA-Z][\w:-]*)((?:[^>"']|"[^"]*"|'[^']*')*)>|([^<]+)|</g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(html))) {
    if (m[4] !== undefined) {
      append(decodeEntities(m[4]));
      continue;
    }
    if (!m[2]) continue;
    const tag = m[2].toLowerCase();
    if (m[1]) {
      for (let i = stack.length - 1; i > 0; i--) {
        if (stack[i].tag === tag) {
          close(i);
          break;
        }
      }
      continue;
    }
    if (SKIP.has(tag) && !/\/\s*$/.test(m[3])) {
      const endIdx = html.toLowerCase().indexOf(`</${tag}`, re.lastIndex);
      re.lastIndex = endIdx === -1 ? html.length : endIdx;
      continue;
    }
    if (tag === "li") closeOpen(new Set(["li"]), new Set(["ul", "ol"]));
    if (tag === "p") closeOpen(new Set(["p"]), new Set(["div", "section", "article", "li", "td"]));
    if (tag === "tr") closeOpen(new Set(["tr"]), new Set(["table", "tbody", "thead"]));
    if (tag === "td" || tag === "th") closeOpen(new Set(["td", "th"]), new Set(["tr", "table"]));
    if (BLOCK_SEP.has(tag)) sep();
    const parent = stack[stack.length - 1];
    const node: Node = {
      tag,
      parent,
      start: text.length,
      end: text.length,
      depth: parent.depth + 1,
      media: MEDIA_TAGS.has(tag) || (tag !== "a" && MEDIA_FILE.test(m[3])),
      hasHeading: /^h[1-6]$/.test(tag),
    };
    nodes.push(node);
    if (VOID.has(tag) || /\/\s*$/.test(m[3])) {
      node.end = text.length;
      if (BLOCK_SEP.has(tag)) sep();
      continue;
    }
    stack.push(node);
  }
  close(1);
  root.end = text.length;
  return { nodes, text };
}

function titleRanges(title: string, text: string): Array<[number, number]> {
  const t = normText(title).trim();
  const tries = [t];
  const words = t.split(" ");
  if (words.length > 5) tries.push(words.slice(0, 5).join(" "));
  for (const needle of tries) {
    if (needle.length < 3) continue;
    const found: Array<[number, number]> = [];
    for (let i = text.indexOf(needle); i !== -1 && found.length < 50; i = text.indexOf(needle, i + 1)) found.push([i, i + needle.length]);
    if (found.length) return found;
  }
  return [];
}

function otherTitleIn(text: string, start: number, end: number, own: Array<[number, number]>, others: string[]): boolean {
  const slice = text.slice(start, end);
  for (const o of others) {
    for (let i = slice.indexOf(o); i !== -1; i = slice.indexOf(o, i + 1)) {
      const abs = start + i;
      if (!own.some(([s, e]) => abs >= s && abs + o.length <= e)) return true;
    }
  }
  return false;
}

const isWhole = (n: Node, tree: PageTree) =>
  n.tag === "#root" || n.tag === "html" || n.tag === "body" || n.tag === "main" || n.end - n.start >= WHOLE_PAGE * tree.text.length;

/** The deepest element holding the title, for each place the title is written. */
function titleNodes(title: string, tree: PageTree): Array<{ node: Node; own: Array<[number, number]> }> {
  const own = titleRanges(title, tree.text);
  return own.map(([s, e]) => {
    let deepest = tree.nodes[0];
    for (const n of tree.nodes) if (n.start <= s && n.end >= e && n.depth > deepest.depth) deepest = n;
    return { node: deepest, own };
  });
}

export type BlockVerdict = { ok: boolean; yearAssumed: boolean; block: string | null };

/**
 * Whether an ISO date (YYYY-MM-DD...) claimed for the item titled `title` is written in its own block:
 * walking up from the title, the first element that holds the date and no other item's title. Reaching
 * an element that holds another item's title first means the date belongs to someone else. The whole
 * page never counts. A title inside an audio or video player is dated only from the player itself.
 * otherTitles: the titles of the other items read from the same page.
 */
export function dateInOwnBlock(iso: string, title: string, treeOrHtml: PageTree | string, otherTitles: string[] = []): BlockVerdict {
  const tree = typeof treeOrHtml === "string" ? buildTree(treeOrHtml) : treeOrHtml;
  const p = datePatterns(String(iso).slice(0, 10));
  if (!p) return { ok: false, yearAssumed: false, block: null };
  const ownNorm = normText(title).trim();
  const others = [...new Set(otherTitles.map((t) => normText(t).trim()))].filter((t) => t.length >= 4 && t !== ownNorm);
  const verdict = (n: Node, media: boolean): BlockVerdict | null => {
    const blockText = tree.text.slice(n.start, n.end);
    if (!p.plain.some((re) => re.test(blockText))) return null;
    const hasYear = p.withYear.some((re) => re.test(blockText)) || blockText.includes(p.year);
    return { ok: true, yearAssumed: !hasYear, block: media ? "media" : n.tag };
  };
  let best: BlockVerdict | null = null;
  for (const { node: deepest, own } of titleNodes(title, tree)) {
    let found: BlockVerdict | null = null;
    let media: Node | null = null;
    for (let n: Node | null = deepest; n && !isWhole(n, tree); n = n.parent) {
      if (n.media) {
        media = n;
        break;
      }
    }
    if (media) found = verdict(media, true) ?? { ok: false, yearAssumed: false, block: "media" };
    else {
      for (let n: Node | null = deepest; n && !isWhole(n, tree); n = n.parent) {
        if (otherTitleIn(tree.text, n.start, n.end, own, others)) break;
        const v = verdict(n, false);
        if (v) {
          found = v;
          break;
        }
      }
      found ??= { ok: false, yearAssumed: false, block: "none" };
    }
    if (found.ok && !found.yearAssumed) return found;
    if (found.ok || !best) best = found;
  }
  return best ?? { ok: false, yearAssumed: false, block: "title-not-found" };
}

/**
 * Whether the page calls this series the current one: a word saying so must sit in the series' own
 * block (the walk stops, as above, at another item's title).
 */
export function calledCurrent(title: string, tree: PageTree, otherTitles: string[] = []): boolean {
  const ownNorm = normText(title).trim();
  const others = [...new Set(otherTitles.map((t) => normText(t).trim()))].filter((t) => t.length >= 4 && t !== ownNorm);
  const CURRENT = /\b(current|currently|now (?:in|preaching|teaching|studying)|this (?:week|month|season))\b/;
  for (const { node, own } of titleNodes(title, tree)) {
    for (let n: Node | null = node; n && !isWhole(n, tree); n = n.parent) {
      if (otherTitleIn(tree.text, n.start, n.end, own, others)) break;
      if (CURRENT.test(tree.text.slice(n.start, n.end))) return true;
    }
  }
  return false;
}
