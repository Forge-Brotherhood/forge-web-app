/**
 * The knowledge pipeline's model calls (church-knowledge-phase1-plan.md §2): notes on the small model,
 * choosing and writing on the stronger one, embeddings for search. `store: false`; nothing sent or
 * answered is logged here, and an error keeps only its status, because an error body can echo the prompt.
 */

export const MODEL = "gpt-6.2-sol";
export const NOTES_MODEL = "gpt-6-luna";
export const EMBEDDING_MODEL = "text-embedding-3-small";

/**
 * Dollars per million input and output tokens. gpt-6-luna's is the third-party price Phase 0 used (not
 * confirmed on OpenAI's page).
 */
const USD_PER_MILLION: Record<string, { input: number; output: number }> = {
  "gpt-6.2-sol": { input: 2, output: 10 },
  "gpt-6-luna": { input: 0.1, output: 0.5 },
  "text-embedding-3-small": { input: 0.02, output: 0 },
};

export type Usage = { input_tokens?: number; output_tokens?: number };

export const costCents = (model: string, usage: Usage) => {
  const price = USD_PER_MILLION[model] ?? USD_PER_MILLION[MODEL];
  return ((usage.input_tokens ?? 0) * price.input + (usage.output_tokens ?? 0) * price.output) / 10_000;
};

export type ModelCall = {
  model?: string;
  instructions: string;
  input: string;
  effort?: "low" | "medium";
  maxOutput?: number;
  /** Hosted tools, e.g. web_search for the town gather, with a cap on how many calls the model may make. */
  tools?: object[];
  maxToolCalls?: number;
  /** A strict JSON schema for the answer in place of a free JSON object. */
  schema?: object;
};
export type ModelResult = { json: any; usage: Usage; searches?: number };
export type KnowledgeModel = (call: ModelCall) => Promise<ModelResult>;
export type Embedder = (texts: string[]) => Promise<{ vectors: number[][]; usage: Usage }>;

/** An error that carries the tokens a failed call still used. */
export class ModelError extends Error {
  constructor(
    message: string,
    readonly usage: Usage = {}
  ) {
    super(message);
  }
}

const RETRY = new Set([429, 500, 502, 503]);
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function post(path: string, body: unknown, timeoutMs: number): Promise<any> {
  const key = process.env.OPENAI_API_KEY;
  if (!key) throw new Error("OPENAI_API_KEY not configured");
  // timeoutMs covers every attempt together, so a slow call ends as an error inside its step rather than
  // outlasting the function (Vercel ends one at 800 s, and a step runs alongside others in it).
  const deadline = Date.now() + timeoutMs;
  for (let attempt = 1; ; attempt++) {
    let response: Response;
    try {
      response = await fetch(`https://api.openai.com/v1/${path}`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${key}` },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(Math.max(1, deadline - Date.now())),
      });
    } catch {
      if (attempt < 3 && deadline - Date.now() > 5000 * attempt + 30_000) {
        await sleep(5000 * attempt);
        continue;
      }
      throw new ModelError("OpenAI request failed");
    }
    if (RETRY.has(response.status) && attempt < 3 && deadline - Date.now() > 10_000 * attempt + 30_000) {
      await sleep(10_000 * attempt);
      continue;
    }
    if (!response.ok) throw new ModelError(`OpenAI API error: ${response.status}`);
    return response.json();
  }
}

/** JSON out. A reply cut short, empty or not JSON is an error that keeps its usage. */
export const callKnowledgeModel: KnowledgeModel = async ({ model = MODEL, instructions, input, effort = "low", maxOutput = 16_000, tools, maxToolCalls, schema }) => {
  const res = await post(
    "responses",
    {
      model,
      store: false,
      reasoning: { effort },
      instructions,
      input: `${input}\n\nReturn the JSON object described in your instructions.`,
      max_output_tokens: maxOutput,
      text: { format: schema ? { type: "json_schema", name: "answer", strict: true, schema } : { type: "json_object" } },
      ...(tools ? { tools, ...(maxToolCalls ? { max_tool_calls: maxToolCalls } : {}) } : {}),
    },
    300_000
  );
  const usage: Usage = res?.usage ?? {};
  if (res?.status === "incomplete") throw new ModelError(`OpenAI response incomplete: ${res?.incomplete_details?.reason ?? "unknown"}`, usage);
  const text = (res?.output ?? []).flatMap((i: any) => i?.content ?? []).filter((c: any) => c?.type === "output_text").map((c: any) => c.text).join("\n");
  if (!text) throw new ModelError("No content in OpenAI response", usage);
  const searches = (res?.output ?? []).filter((i: any) => i?.type === "web_search_call").length;
  try {
    return { json: JSON.parse(text), usage, ...(searches ? { searches } : {}) };
  } catch {
    throw new ModelError("OpenAI response was not valid JSON", usage);
  }
};

/** Embeddings for search chunks, in the order given. */
export const embedTexts: Embedder = async (texts) => {
  const res = await post("embeddings", { model: EMBEDDING_MODEL, input: texts }, 120_000);
  const vectors = [...(res?.data ?? [])].sort((a: any, b: any) => a.index - b.index).map((d: any) => d.embedding as number[]);
  if (vectors.length !== texts.length) throw new ModelError("OpenAI embeddings: wrong count");
  return { vectors, usage: { input_tokens: res?.usage?.prompt_tokens ?? 0 } };
};
