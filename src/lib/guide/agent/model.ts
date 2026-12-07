/**
 * The model behind the guide agent: OpenAI's Responses API with nothing kept at OpenAI. An error
 * carries a code only, never the response body, which can quote what was sent.
 */

export type ModelResponse = { output: any[]; usage?: { input_tokens?: number; output_tokens?: number } };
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
