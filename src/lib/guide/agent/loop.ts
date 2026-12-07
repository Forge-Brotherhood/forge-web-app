import { MAX_ROUNDS, MODEL_TIMEOUT_MS, STEP_BUDGET_MS } from "./config";
import { GuideModelError, textOf, type ModelCall } from "./model";

/**
 * The agent loop, moved from the heartbeat lab: the model works until it stops calling tools. Nothing
 * is kept at OpenAI, so the whole exchange, the model's own turns and their encrypted reasoning
 * included, is sent again each round. Every call has a timeout. The exchange lives only in this
 * function: it is never logged and never returned.
 */

export type ToolHandler = (name: string, args: any) => Promise<string>;

export type LoopResult = {
  /** The model's own account at the end. Content: callers must not log or store it. */
  note: string;
  rounds: number;
  inputTokens: number;
  outputTokens: number;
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
  maxRounds?: number;
  timeoutMs?: number;
  budgetMs?: number;
  clock?: () => number;
}): Promise<LoopResult> {
  const clock = args.clock ?? Date.now;
  const startedAt = clock();
  const maxRounds = args.maxRounds ?? MAX_ROUNDS;
  const budgetMs = args.budgetMs ?? STEP_BUDGET_MS;
  const exchange: any[] = [{ role: "user", content: args.input }];
  const result: LoopResult = { note: "", rounds: 0, inputTokens: 0, outputTokens: 0, stopped: "round_cap" };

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
            instructions: args.instructions,
            input: exchange,
            tools: args.tools,
          },
          signal
        ),
      args.timeoutMs ?? MODEL_TIMEOUT_MS
    );
    result.inputTokens += body.usage?.input_tokens ?? 0;
    result.outputTokens += body.usage?.output_tokens ?? 0;
    exchange.push(...body.output);
    result.note = textOf(body) ?? result.note;
    const calls = body.output.filter((item: any) => item?.type === "function_call");
    if (!calls.length) {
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
