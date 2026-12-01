import { CHAT_MODEL } from "@/lib/chat/chatModel";
import type { ReaderModel } from "@/lib/church/reader/readChurch";

/**
 * The reader's model call: the chat model, `store: false`, JSON out, the same shape as the heartbeat's.
 * Church pages are public, but nothing sent or answered is logged here; an error keeps only its status,
 * because an error body can echo the prompt.
 */
export const callReaderModel: ReaderModel = async (system, user) => {
  const openaiApiKey = process.env.OPENAI_API_KEY;
  if (!openaiApiKey) throw new Error("OPENAI_API_KEY not configured");
  const response = await fetch("https://api.openai.com/v1/responses", {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${openaiApiKey}` },
    body: JSON.stringify({
      model: CHAT_MODEL,
      store: false,
      reasoning: { effort: "low" },
      instructions: system,
      input: `${user}\n\nReturn the JSON object described in your instructions.`,
      max_output_tokens: 8000,
      text: { format: { type: "json_object" } },
    }),
    signal: AbortSignal.timeout(120_000),
  });
  if (!response.ok) throw new Error(`OpenAI API error: ${response.status}`);
  const body = (await response.json()) as any;
  const content = (body?.output ?? []).flatMap((item: any) => item?.content ?? []).find((c: any) => c?.type === "output_text")?.text;
  if (typeof content !== "string") throw new Error("No content in OpenAI response");
  return { json: JSON.parse(content), usage: body?.usage };
};
