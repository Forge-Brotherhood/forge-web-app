import { costCents, EMBEDDING_MODEL, type Embedder } from "./model";

/**
 * Search chunks for a knowledge page (church-knowledge-phase1-plan.md §2): split at its headings, so a
 * chunk is one entry or part, each carrying the page title and its heading path; a long part is split
 * again at paragraphs.
 */

const MAX_CHUNK = 2000; // characters
const BATCH = 100;

export function chunkPage(markdown: string): string[] {
  const lines = markdown.split("\n");
  const title = lines.find((l) => /^#\s/.test(l))?.replace(/^#\s+/, "") ?? "";
  const path: string[] = [];
  const chunks: string[] = [];
  let body: string[] = [];
  const flush = () => {
    const text = body.join("\n").replace(/<!--[\s\S]*?-->/g, "").trim();
    body = [];
    if (!text) return;
    const head = [title, ...path].filter(Boolean).join(" > ");
    for (const part of splitLong(text)) chunks.push(`${head}\n\n${part}`);
  };
  for (const line of lines) {
    const m = line.match(/^(#{1,3})\s+(.*)$/);
    if (!m) {
      body.push(line);
      continue;
    }
    flush();
    if (m[1].length === 1) continue;
    path.length = m[1].length - 2;
    path.push(m[2]);
  }
  flush();
  return chunks;
}

function splitLong(text: string): string[] {
  if (text.length <= MAX_CHUNK) return [text];
  const out: string[] = [];
  let cur = "";
  for (const para of text.split(/\n{2,}/)) {
    if (cur && cur.length + para.length + 2 > MAX_CHUNK) {
      out.push(cur);
      cur = "";
    }
    cur = cur ? `${cur}\n\n${para}` : para;
  }
  if (cur) out.push(cur);
  return out;
}

/** Embeds chunks in batches. Returns the vectors in order and the cost in cents. */
export async function embedChunks(embed: Embedder, chunks: string[]): Promise<{ vectors: number[][]; cents: number }> {
  const vectors: number[][] = [];
  let cents = 0;
  for (let i = 0; i < chunks.length; i += BATCH) {
    const res = await embed(chunks.slice(i, i + BATCH));
    vectors.push(...res.vectors);
    cents += costCents(EMBEDDING_MODEL, res.usage);
  }
  return { vectors, cents };
}
