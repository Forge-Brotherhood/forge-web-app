import { takesCacheBreakpoints } from "@/lib/chat/chatModel";
import { MAX_ROUNDS, MODEL_TIMEOUT_MS, STEP_BUDGET_MS } from "./config";
import { GuideModelError, addUsage, noUsage, textOf, usageOf, type ModelCall, type Usage } from "./model";

/**
 * The agent loop, moved from the heartbeat lab: the model works until it stops calling tools. Nothing
 * is kept at OpenAI, so the whole exchange, the model's own turns and their encrypted reasoning
 * included, is sent again each round. Every call has a timeout. The exchange lives only in this
 * function: it is never logged and never returned.
 *
 * Cache-friendly: the instructions, the tools and the first input are the same bytes in every round,
 * and each round only appends, so every request after the first starts with the one before it. The
 * requests carry a prompt cache key, and on a model that takes them, a cache breakpoint after the
 * first input. On those models the instructions go first in the input, as a developer message: the
 * `instructions` field is placed after the input there and billed in full every round.
 */

export type ToolHandler = (name: string, args: any) => Promise<string>;

export type LoopResult = {
  /** The model's own account at the end. Content: callers must not log or store it. */
  note: string;
  rounds: number;
  usage: Usage;
  stopped: "done" | "round_cap" | "budget";
};

export async function runAgentLoop(args: {
  callModel: ModelCall;
  model: string;
  effort: string;
  instructions: string;
  input: string;
  tools: object[];
  handle: ToolHandler;
  /**
   * Called when the model stops calling tools. Text it returns is sent as a user message and the loop
   * goes on (within the round cap and budget); null lets the step end.
   */
  onFinish?: () => string | null;
  /** Sent as prompt_cache_key, so the rounds of one step reach the same cache. No content: ids only. */
  cacheKey?: string;
  maxRounds?: number;
  timeoutMs?: number;
  budgetMs?: number;
  clock?: () => number;
}): Promise<LoopResult> {
  const clock = args.clock ?? Date.now;
  const startedAt = clock();
  const maxRounds = args.maxRounds ?? MAX_ROUNDS;
  const budgetMs = args.budgetMs ?? STEP_BUDGET_MS;
  const cached = takesCacheBreakpoints(args.model);
  const first = cached ? [{ type: "input_text", text: args.input, prompt_cache_breakpoint: { mode: "explicit", ttl: "30m" } }] : args.input;
  const exchange: any[] = [...(cached ? [{ role: "developer", content: args.instructions }] : []), { role: "user", content: first }];
  const result: LoopResult = { note: "", rounds: 0, usage: noUsage(), stopped: "round_cap" };

  while (result.rounds < maxRounds) {
    if (clock() - startedAt >= budgetMs) {
      result.stopped = "budget";
      break;
    }
    result.rounds++;
    const body = await withTimeout(
      (signal) =>
        args.callModel(
          {
            model: args.model,
            reasoning: { effort: args.effort },
            include: ["reasoning.encrypted_content"],
            ...(cached ? {} : { instructions: args.instructions }),
            input: exchange,
            tools: args.tools,
            ...(args.cacheKey ? { prompt_cache_key: args.cacheKey } : {}),
          },
          signal
        ),
      args.timeoutMs ?? MODEL_TIMEOUT_MS
    );
    addUsage(result.usage, usageOf(body));
    exchange.push(...body.output);
    result.note = textOf(body) ?? result.note;
    const calls = body.output.filter((item: any) => item?.type === "function_call");
    if (!calls.length) {
      const more = args.onFinish?.() ?? null;
      if (more) {
        exchange.push({ role: "user", content: more });
        continue;
      }
      result.stopped = "done";
      break;
    }
    for (const call of calls) {
      let output: string;
      try {
        output = await args.handle(call.name, JSON.parse(call.arguments));
      } catch (error) {
        output = `That did not work: ${error instanceof SyntaxError ? "the arguments were not valid JSON" : error instanceof Error ? error.message : "unknown error"}`;
      }
      exchange.push({ type: "function_call_output", call_id: call.call_id, output });
    }
  }
  return result;
}

/** Runs a call that is aborted, and rejected with model_timeout, after `ms`. */
export async function withTimeout<T>(work: (signal: AbortSignal) => Promise<T>, ms: number): Promise<T> {
  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      controller.abort();
      reject(new GuideModelError("model_timeout"));
    }, ms);
  });
  try {
    return await Promise.race([work(controller.signal), timeout]);
  } catch (error) {
    if (error instanceof GuideModelError) throw error;
    throw new GuideModelError(controller.signal.aborted ? "model_timeout" : "model_failed");
  } finally {
    clearTimeout(timer);
  }
}
