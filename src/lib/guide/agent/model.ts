/**
 * The model behind the guide agent: OpenAI's Responses API with nothing kept at OpenAI. An error
 * carries a code only, never the response body, which can quote what was sent.
 */

export type ModelResponse = {
  output: any[];
  usage?: { input_tokens?: number; output_tokens?: number; input_tokens_details?: { cached_tokens?: number; cache_write_tokens?: number }; output_tokens_details?: { reasoning_tokens?: number } };
};

/** Tokens, as the Responses API reports them. Cached tokens (read from the cache) and cache-write tokens (written to it) are parts of input; reasoning tokens are part of output. */
export type Usage = { inputTokens: number; cachedTokens: number; cacheWriteTokens: number; outputTokens: number; reasoningTokens: number };

export const noUsage = (): Usage => ({ inputTokens: 0, cachedTokens: 0, cacheWriteTokens: 0, outputTokens: 0, reasoningTokens: 0 });

export const usageOf = (body: ModelResponse | undefined): Usage => ({
  inputTokens: body?.usage?.input_tokens ?? 0,
  cachedTokens: body?.usage?.input_tokens_details?.cached_tokens ?? 0,
  cacheWriteTokens: body?.usage?.input_tokens_details?.cache_write_tokens ?? 0,
  outputTokens: body?.usage?.output_tokens ?? 0,
  reasoningTokens: body?.usage?.output_tokens_details?.reasoning_tokens ?? 0,
});

/** Adds `more` into `into`. */
export const addUsage = (into: Usage, more: Usage): void => {
  into.inputTokens += more.inputTokens;
  into.cachedTokens += more.cachedTokens;
  into.cacheWriteTokens += more.cacheWriteTokens;
  into.outputTokens += more.outputTokens;
  into.reasoningTokens += more.reasoningTokens;
};
/** One request. The signal is aborted when the call runs out of time. */
export type ModelCall = (body: Record<string, unknown>, signal: AbortSignal) => Promise<ModelResponse>;

export class GuideModelError extends Error {
  constructor(readonly code: string) {
    super(code);
    this.name = "GuideModelError";
  }
}

export const postResponses: ModelCall = async (body, signal) => {
  const apiKey = process.env.OPENAI_API_KEY;
  if (!apiKey) throw new GuideModelError("model_not_configured");
  const response = await fetch("https://api.openai.com/v1/responses", {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${apiKey}` },
    body: JSON.stringify({ max_output_tokens: 16000, ...body, store: false }),
    signal,
  });
  if (!response.ok) throw new GuideModelError(`model_http_${response.status}`);
  return response.json();
};

/** The text the model wrote in a response, if it wrote any. */
export const textOf = (body: ModelResponse | undefined): string | undefined =>
  (body?.output ?? []).flatMap((item: any) => item?.content ?? []).find((c: any) => c?.type === "output_text")?.text;
