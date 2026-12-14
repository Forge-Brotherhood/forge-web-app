import { MAX_ACTIVE_GOALS } from "@/lib/goals/goalTypes";
import { CHAT_MODEL, takesCacheBreakpoints } from "@/lib/chat/chatModel";
import { recordModelUsage } from "@/lib/modelUsage";
import { chatGate } from "@/lib/subscription/gate";
import { z } from "zod";
import { NextRequest } from "next/server";
import {
  CLIENT_TOOL_NAMES,
  buildContextToolsForUser,
  executeServerToolCall,
  type SessionNote,
} from "@/lib/chat/tools/contextTools";
import { ACTIVITY_TOOL_NAMES, buildActivityTools, createActivityToolRunner, type ActivityEvent } from "@/lib/chat/tools/activityTools";
import { GOAL_TOOL_NAMES, buildGoalTools, createGoalToolRunner, type GoalEvent, type GoalToolResult } from "@/lib/chat/tools/goalTools";
import { CHURCH_TOOL_NAMES, PREVIEW_CHURCH, buildChurchTools, buildKnowledgeChurchTools, buildLookUpChurchTool, createChurchToolRunner, findChurchResults, type ChurchEvent } from "@/lib/chat/tools/churchTools";
import { previewChurch, type PreviewDeps } from "@/lib/church/preview";
import { findKnownChurch } from "@/lib/church/churchStore";
import { serverReaderDeps } from "@/lib/church/refresh";
import { LOOK_UP_CHURCH, churchHeadline, lookUpChurch, type ChurchChatStore, type ChurchForChat, type HandedOut } from "@/lib/church/chatChurch";
import { OPEN_CHURCH_PAGE, SEARCH_CHURCH, openChurchPage, prismaChurchKnowledgeStore, searchChurch, type ChurchKnowledgeStore } from "@/lib/church/chatKnowledge";
import { answerSources, createCitationFilter, handedOutInHistory, handedOutSources, type AnswerSource } from "@/lib/chat/answerSources";
import { prismaChurchChatStore } from "@/lib/church/churchStore";
import { appNow } from "@/lib/devClock";
import {
  NOTIFICATION_TOOL_NAMES,
  buildNotificationTools,
  createNotificationToolRunner,
  type NotificationSettingsEvent,
} from "@/lib/chat/tools/notificationTools";
import type { ContextToolCall, ResponsesInputMessage } from "@/lib/openai/responsesClient";
import { addTableVerseActions, extractUiActionsDeterministic, type AIAction } from "@/lib/openai/structuredActions";
import {
  BIBLE_CHAT_START_MESSAGE,
  GOAL_THREAD_REFLECT_MESSAGE,
  buildChatContextBundle,
  chatContextSchema,
  generalThreadSchema,
  goalSetupSchema,
  goalThreadSchema,
  type ChatEntrypoint,
  type ChatMode,
} from "@/lib/chat/chatContextBundle";
import { runMainChatResponse } from "@/lib/chat/runMainChatResponse";
import { runSuggestedQuestions } from "@/lib/chat/runSuggestedQuestions";
import {
  SHOW_BLOCK_TOOL_NAME,
  blockReferences,
  buildShowBlockTool,
  buildUiBlocksSystemPrompt,
  HEARTBEAT_ONLY_BLOCK_KINDS,
  closingChoiceOptions,
  isQuickRepliesCall,
  parseClientBlockKinds,
  pendingBlockLabel,
  requestedCardRule,
  resolveShowBlockCall,
  type GuideBlock,
} from "@/lib/guide/uiBlocks";
import { asksForSelectionMap } from "@/lib/guide/quickActions";
import { buildChapterGreetingMap, buildMapBlockFromModel, getPassagePlaces } from "@/lib/guide/places";

/**
 * The Guide chat. Nothing about a conversation is stored, here or at the model provider: each
 * request carries the conversation so far and what the Guide should know about the user, both
 * kept (encrypted) by the app. The request is answered from memory and forgotten.
 */

type SSEEvent =
  | { type: "delta"; text: string }
  | { type: "actions"; actions: AIAction[] }
  | { type: "block"; block: GuideBlock }
  /** A card the model has started: the app shows it forging until its block (or a cancel) arrives. */
  | { type: "block_pending"; kind: string; reference: string | null }
  | { type: "block_pending_cancel" }
  | { type: "suggested_questions"; questions: string[] }
  /** The Guide chose to remember something for this conversation; the app keeps it. */
  | { type: "memory_note"; note: SessionNote }
  /** The Guide started, changed or logged progress on a goal; the app applies it. Nothing is stored here. */
  | ({ type: "goal" } & GoalEvent)
  /** The Guide put something on the calendar for a goal; the app keeps the activity. Nothing is stored here. */
  | ({ type: "activity" } & ActivityEvent)
  /** The user asked to change their notifications; the app applies it. Nothing is stored here. */
  | { type: "notification_settings"; changes: NotificationSettingsEvent }
  /** The user's home church changed; the app applies it to their own record. Nothing is stored here. */
  | ({ type: "church" } & ChurchEvent)
  /** The church pages this request's text drew on, from their citations (lumen-answers-plan.md). */
  | { type: "sources"; sources: AnswerSource[] }
  /**
   * `items` is what this request added to the conversation; the app appends them to its history.
   * With `pendingToolCalls` the reply is unfinished: the app answers the calls from the user's
   * own data and sends the outputs in a follow-up request.
   */
  | { type: "done"; conversationId: string; items: unknown[]; pendingToolCalls?: ContextToolCall[] }
  | { type: "error"; message: string };

const sseEncode = (evt: SSEEvent) => `data: ${JSON.stringify(evt)}\n\n`;

/** Fields both chat routes accept. `message` starts a turn; `toolOutputs` continues one. */
export const chatRequestFields = {
  conversationId: z.string().min(1).max(128).optional(),
  message: z.string().min(1).max(4000).optional(),
  toolOutputs: z
    .array(z.object({ callId: z.string().min(1).max(128), output: z.string().max(40_000) }))
    .min(1)
    .max(20)
    .optional(),
  history: z.array(z.unknown()).max(2000).default([]),
  context: chatContextSchema.optional(),
  /** Set when the request belongs to a goal's own conversation. */
  goalThread: goalThreadSchema.optional(),
  /** Set while the conversation is setting up a new goal, until the goal is made. */
  goalSetup: goalSetupSchema.optional(),
  /** Set when the request comes from the general conversation with Lumen. */
  generalThread: generalThreadSchema.optional(),
  verseText: z.string().min(1).max(8000).optional(),
  selectionState: z.enum(["selected", "visible"]).optional(),
  includeSuggestedQuestions: z.boolean().optional(),
  // Inline UI block kinds the client can render.
  uiBlocks: z.array(z.string().max(40)).max(40).optional(),
  /** The card the user asked to see, by tapping its example in Lumen's menu. */
  requestedBlock: z.string().max(40).optional(),
  /** "structured": the app draws headings and lists, so answers may use them (lumen-answers-plan.md). */
  answerFormat: z.enum(["structured"]).optional(),
};

/** A request either starts a turn with a message or continues one with tool outputs, never both. */
export const refineChatRequest = (
  val: { message?: string; toolOutputs?: unknown[] },
  ctx: z.RefinementCtx
) => {
  if (Boolean(val.message) === Boolean(val.toolOutputs)) {
    ctx.addIssue({ code: z.ZodIssueCode.custom, path: ["message"], message: "Send either message or toolOutputs." });
  }
};

type ChatLogLevel = "info" | "warn" | "error";

const redactId = (id: string | null | undefined): string | null => {
  if (!id) return null;
  const trimmed = id.trim();
  if (!trimmed) return null;
  if (trimmed.length <= 10) return `${trimmed.slice(0, 2)}…${trimmed.slice(-2)}`;
  return `${trimmed.slice(0, 6)}…${trimmed.slice(-4)}`;
};

const safeErrorDetails = (err: unknown): { name: string; message: string; stack?: string; code?: unknown } => {
  if (err instanceof Error) {
    const anyErr = err as any;
    const stack = typeof err.stack === "string" ? err.stack.slice(0, 4000) : undefined;
    return {
      name: err.name,
      message: err.message,
      ...(stack ? { stack } : {}),
      ...(typeof anyErr?.code !== "undefined" ? { code: anyErr.code } : {}),
    };
  }
  const anyErr = err as any;
  return {
    name: typeof anyErr?.name === "string" ? anyErr.name : "UnknownError",
    message: typeof anyErr?.message === "string" ? anyErr.message : String(err),
    ...(typeof anyErr?.code !== "undefined" ? { code: anyErr.code } : {}),
  };
};

/** Logs carry sizes, ids and timings only; never anything the user or the Guide wrote. */
const chatLog = (level: ChatLogLevel, event: string, fields: Record<string, unknown>) => {
  const env = process.env.VERCEL_ENV ?? process.env.NODE_ENV ?? "unknown";
  const payload = {
    ts: new Date().toISOString(),
    level,
    tag: "api.chat",
    env,
    event,
    ...fields,
  };
  if (level === "error") console.error(JSON.stringify(payload));
  else if (level === "warn") console.warn(JSON.stringify(payload));
  else console.info(JSON.stringify(payload));
};

/**
 * A refused goal call is logged by its reason code alone: anything after the first ':' can echo what
 * the model sent (a book id, a field name), so it never reaches a log. An accepted call logs its action.
 */
const logGoalToolResult = (args: { correlationId: string; conversationId: string; tool: string; result: GoalToolResult }) => {
  const { correlationId, conversationId, tool, result } = args;
  let parsed: { ok?: unknown; reason?: unknown } = {};
  try {
    parsed = JSON.parse(result.output);
  } catch {
    // An output that is not JSON is logged as an unknown reason below.
  }
  if (result.statusIgnored) {
    chatLog("info", "goal_tool_status_ignored", { correlationId, conversationId, tool });
  } else if (parsed.ok === false) {
    const reason = typeof parsed.reason === "string" ? parsed.reason.split(":")[0].trim() : "unknown";
    chatLog("warn", "goal_tool_refused", { correlationId, conversationId, tool, reason });
  } else {
    chatLog("info", "goal_tool_ok", { correlationId, conversationId, tool, action: result.event?.action });
  }
};

const isRecord = (x: unknown): x is Record<string, unknown> =>
  typeof x === "object" && x !== null && !Array.isArray(x);

/** What the Guide already wrote this turn in earlier requests, before a tool continuation. */
const earlierTurnText = (history: unknown[]): string => {
  let text = "";
  for (const item of history) {
    if (!isRecord(item)) continue;
    if (item.role === "user") text = "";
    if (item.type !== "message" || item.role !== "assistant" || !Array.isArray(item.content)) continue;
    for (const part of item.content) {
      if (isRecord(part) && part.type === "output_text" && typeof part.text === "string") text += `${part.text} `;
    }
  }
  return text;
};

export type ChatSurface = "general" | "bible";

export type HandleChatInput = {
  conversationId?: string;
  message?: string;
  toolOutputs?: Array<{ callId: string; output: string }>;
  history: unknown[];
  context?: z.infer<typeof chatContextSchema>;
  entrypoint?: ChatEntrypoint;
  mode?: ChatMode;
  verseReference?: string;
  verseText?: string;
  selectionState?: "selected" | "visible";
  includeSuggestedQuestions?: boolean;
  goalThread?: z.infer<typeof goalThreadSchema>;
  goalSetup?: z.infer<typeof goalSetupSchema>;
  generalThread?: z.infer<typeof generalThreadSchema>;
  /** Inline UI block kinds the client can render. */
  uiBlocks?: string[];
  /** The card the user asked to see, by tapping its example in Lumen's menu. */
  requestedBlock?: string;
  /** "structured": the app draws headings and lists. */
  answerFormat?: "structured";
};

export async function handleChatRequest(args: {
  request: NextRequest;
  /** The signed-in user. Used for their reader settings and in logs; no conversation data is stored against it. */
  userId: string;
  surface: ChatSurface;
  input: HandleChatInput;
  force?: { entrypoint?: ChatEntrypoint; mode?: ChatMode };
  /** Where the person's church is loaded from; tests and evals pass their own. */
  churchStore?: ChurchChatStore;
  loadPassagePlaces?: typeof getPassagePlaces;
  /** Where a church's knowledge base is searched; tests and evals pass their own. */
  knowledgeStore?: ChurchKnowledgeStore;
  /** How preview_church reads a church; tests and evals pass their own. */
  previewDeps?: PreviewDeps;
  /** Internal eval seam for frozen prompt baselines. Never read from a client request. */
  contextBuilder?: typeof buildChatContextBundle;
  /** Evals capture usage locally instead of attaching it to a synthetic user account. */
  usageRecorder?: typeof recordModelUsage;
}): Promise<Response> {
  const requestStartTime = Date.now();
  let stage: "init" | "build_context_bundle" | "run_main_response" | "stream_start" | "done" = "init";

  const url = new URL(args.request.url);
  const correlationId =
    args.request.headers.get("x-request-id") ??
    args.request.headers.get("x-vercel-id") ??
    args.request.headers.get("cf-ray") ??
    crypto.randomUUID();

  const message = args.input.message?.trim() ?? "";
  const isContinuation = Boolean(args.input.toolOutputs);
  const entrypoint = (
    args.input.goalThread ? "goal_thread" : (args.force?.entrypoint ?? args.input.entrypoint ?? "other")
  ) as ChatEntrypoint;
  const mode = (args.force?.mode ?? args.input.mode ?? (args.input.verseReference ? "bible" : "general")) as ChatMode;

  chatLog("info", "request_start", {
    correlationId,
    path: url.pathname,
    surface: args.surface,
    messageLen: message.length,
    isContinuation,
    historyItems: args.input.history.length,
    entrypoint,
    mode,
    hasVerseReference: Boolean(args.input.verseReference?.trim()),
    hasVerseText: Boolean(args.input.verseText?.trim()),
    selectionState: args.input.selectionState ?? null,
    includeSuggestedQuestions: Boolean(args.input.includeSuggestedQuestions),
    goals: args.input.context?.goals?.length ?? 0,
    requestedBlock: args.input.requestedBlock ?? null,
  });

  const jsonResponse = (body: unknown, status: number) =>
    new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json; charset=utf-8" } });

  const openaiApiKey = process.env.OPENAI_API_KEY;
  if (!openaiApiKey) {
    chatLog("error", "config_missing", { correlationId, stage, missingEnv: ["OPENAI_API_KEY"] });
    return jsonResponse({ error: "AI service not configured" }, 500);
  }

  const userId = args.userId;

  // A reopened guide reuses its conversation, so detect the greeting by its start message.
  const isGreeting = entrypoint === "bible_reader" && message === BIBLE_CHAT_START_MESSAGE;

  // Free accounts: the weekly allowance, checked and taken before any model call or stream.
  const gate = await chatGate({ userId, message, isContinuation, isGreeting, selectionState: args.input.selectionState });
  if (gate) {
    chatLog("info", "gated", { correlationId, userId: redactId(userId), error: gate.body.error });
    return jsonResponse(gate.body, gate.status);
  }

  // The app's own id for the conversation. It is echoed back and used in logs; nothing is stored.
  const conversationId = args.input.conversationId?.trim() || crypto.randomUUID();
  const isNewConversation = args.input.history.length === 0 && !isContinuation;

  const encoder = new TextEncoder();
  const stream = new ReadableStream<Uint8Array>({
    start: async (controller) => {
      const write = (evt: SSEEvent) => controller.enqueue(encoder.encode(sseEncode(evt)));
      // "label@ms since request start" for each stage, logged with stream_success.
      const stageMarks: string[] = [];
      const markStage = (label: string) => stageMarks.push(`${label}@${Date.now() - requestStartTime}`);
      // True until the first text of each model round (the first round, and each round after a tool).
      let awaitingRoundText = true;
      // The last character of the text this turn has said so far, including before a tool continuation.
      let lastTurnChar = isContinuation ? earlierTurnText(args.input.history).trimEnd().slice(-1) : "";

      stage = "stream_start";
      markStage("stream_start");
      chatLog("info", "stream_start", { correlationId, conversationId, userId: redactId(userId), entrypoint, mode });

      try {
        stage = "build_context_bundle";
        const bundle = (args.contextBuilder ?? buildChatContextBundle)({
          context: args.input.context,
          entrypoint,
          mode,
          isNewConversation,
          message,
          verseReference: args.input.verseReference,
          verseText: args.input.verseText,
          selectionState: args.input.selectionState,
          goalThread: args.input.goalThread,
          goalSetup: args.input.goalSetup,
          generalThread: args.input.generalThread,
          answerFormat: args.input.answerFormat,
        });
        // A continuation adds only the answers to the calls left pending by the previous request.
        const input = args.input.toolOutputs
          ? args.input.toolOutputs.map((o) => ({ type: "function_call_output", call_id: o.callId, output: o.output }))
          : bundle.input;

        const shouldGenerateQuestions =
          !isContinuation &&
          Boolean(args.input.includeSuggestedQuestions) &&
          entrypoint === "bible_reader" &&
          mode === "bible" &&
          typeof args.input.selectionState === "string" &&
          args.input.selectionState.length > 0;

        const questionsPromise = shouldGenerateQuestions
          ? runSuggestedQuestions({
              openaiApiKey,
              mode,
              selectionState: args.input.selectionState as "selected" | "visible",
              verseReference: args.input.verseReference,
              verseText: args.input.verseText,
              injectedInstructions: bundle.injectedInstructions,
            })
              .catch(() => [])
              .finally(() => markStage("questions"))
          : Promise.resolve([] as string[]);

        const blockKinds = parseClientBlockKinds(args.input.uiBlocks);
        // The greeting gets no model-chosen cards; at most a rule-based chapter map after its text.
        // The start of a reflection is Lumen's own words and one question: no card, and verses are links in the text.
        const isReflecting = Boolean(args.input.goalThread) && message === GOAL_THREAD_REFLECT_MESSAGE;
        // Later turns of a reflection let them answer in their own words: no quick replies.
        const isInReflection = Boolean(args.input.goalThread?.reflection?.turn);
        // Verses in an answer are links in its text, so the model never shows them as a passage card
        // (the heartbeat's verse to carry still uses one).
        const modelBlockKinds =
          isGreeting || isReflecting
            ? []
            : blockKinds.filter(
                (k) => !HEARTBEAT_ONLY_BLOCK_KINDS.includes(k) && k !== "passage_card" && !(isInReflection && k === "quick_replies")
              );
        // Honored only when it is a card the model may show in this reply.
        const requestedKind = modelBlockKinds.find((k) => k === args.input.requestedBlock);
        // Their church, when they have one: loaded by the id the app sent, never stored against them.
        // Read while the passage's places are, rather than after them.
        const churchContext = args.input.context?.church;
        const churchLoad: Promise<ChurchForChat | null> =
          churchContext?.status === "has" && churchContext.churchId
            ? (args.churchStore ?? prismaChurchChatStore).load(churchContext.churchId, appNow()).catch(() => null)
            : Promise.resolve(null);
        // Also gives the open chapter, for the "You're reading" marks on timelines and family trees.
        const passagePlaces =
          blockKinds.some((k) => k === "map_card" || k === "timeline" || k === "family_tree") && entrypoint === "bible_reader"
            ? await (args.loadPassagePlaces ?? getPassagePlaces)(args.input.verseReference, args.input.selectionState).catch(() => null)
            : null;
        markStage("places");
        const blocks: GuideBlock[] = [];
        // Block ids must stay unique across the requests of one reply (see tool continuation).
        const blockIdPrefix = crypto.randomUUID().slice(0, 8);
        let blockCount = 0;
        const nextBlockId = () => `block-${blockIdPrefix}-${++blockCount}`;
        // Keep prose first: a block requested before any answer text is held and emitted
        // after the text that follows it, never above the lead-in.
        let answerTextStarted = false;
        const heldBlocks: GuideBlock[] = [];
        // show_block calls the model has started, by item id. Writing a call's arguments (a note,
        // a list of places) takes the model a second or two, so the card is announced as soon as
        // its kind is written; the app shows it forging until the block or a cancel arrives.
        const startedBlockCalls = new Map<string, { callId: string; args: string; announced: string | null }>();
        const flushHeldBlocks = () => {
          for (const block of heldBlocks.splice(0)) write({ type: "block", block });
        };
        // Citations Lumen keeps from the church's pages are taken out of the text; the pages they name,
        // if they were handed out in this conversation, are sent as the answer's sources.
        const citations = createCitationFilter();
        const handedOutPages = handedOutInHistory(args.input.history, new Set([SEARCH_CHURCH, OPEN_CHURCH_PAGE]));
        // Quick replies answer the guide's closing question, so they always go out after all text.
        let quickReplies: GuideBlock | null = null;

        // The greeting is a short orientation; it does not look up the user's own data, but a goal can still be started from it.
        const contextTools = isGreeting
          ? [...buildContextToolsForUser().filter((tool) => !CLIENT_TOOL_NAMES.has(tool.name)), ...buildGoalTools()]
          : [...buildContextToolsForUser(), ...buildGoalTools(), ...buildActivityTools(), ...buildNotificationTools(), ...buildChurchTools()];
        const runGoalTool = createGoalToolRunner({
          goals: args.input.context?.goals,
          memoryEnabled: args.input.context?.memoryEnabled,
          today: args.input.context?.today ?? new Date().toISOString().slice(0, 10),
        });
        const goalIds = [
          ...(args.input.context?.goals ?? []).map((g) => g.id),
          ...(args.input.goalThread ? [args.input.goalThread.goalId] : []),
        ];
        const runActivityTool = createActivityToolRunner({
          goalIds,
          goals: args.input.context?.goals,
          today: args.input.context?.today ?? new Date().toISOString().slice(0, 10),
          churchStatus: args.input.context?.church?.status,
        });
        const runNotificationTool = createNotificationToolRunner({
          goalIds,
          today: args.input.context?.today ?? new Date().toISOString().slice(0, 10),
        });
        const runChurchTool = createChurchToolRunner({ church: churchContext, now: appNow() });
        const today = args.input.context?.today ?? new Date().toISOString().slice(0, 10);
        const church = await churchLoad;
        // The church items (and knowledge entries) the model is given in this request; a card may name only these.
        const handedOut: HandedOut = { church: { name: "", host: null }, items: new Map() };
        const churchLine = churchHeadline(churchContext, church, today, handedOut);
        markStage("church");
        // What the app's church search found, answered in this request: a church card may show only one of these.
        const churchPlaces = findChurchResults(args.input.history, args.input.toolOutputs);
        // A church with a knowledge base is searched; one without keeps its stored items.
        const churchTools = church?.knowledge ? buildKnowledgeChurchTools() : [buildLookUpChurchTool()];
        const withChurch = churchContext?.status === "has" ? [...contextTools, ...churchTools] : contextTools;
        const tools = modelBlockKinds.length ? [...withChurch, buildShowBlockTool(modelBlockKinds)] : withChurch;
        const bundleInstructions = churchLine ? [...bundle.instructions, { role: "system" as const, content: churchLine }] : bundle.instructions;
        // The fixed prompt, and the tools sent before it, are the same for every request, while what
        // follows changes. Ending a cache breakpoint there lets OpenAI read them from its cache rather
        // than write them again each time. Only this shared part is kept 12 hours; the conversation
        // keeps the default 30 minutes.
        const [fixedPrompt, ...requestInstructions] = bundleInstructions;
        const sharedPrompt: ResponsesInputMessage =
          takesCacheBreakpoints(CHAT_MODEL) && typeof fixedPrompt.content === "string"
            ? {
                role: "system",
                content: [{ type: "input_text", text: fixedPrompt.content, prompt_cache_breakpoint: { mode: "explicit", ttl: "12h" } }],
              }
            : fixedPrompt;
        const instructions = modelBlockKinds.length
          ? [
              sharedPrompt,
              { role: "system" as const, content: buildUiBlocksSystemPrompt(modelBlockKinds, passagePlaces) },
              ...requestInstructions,
              // Last, so it outweighs what the conversation so far has shown.
              ...(requestedKind ? [{ role: "system" as const, content: requestedCardRule(requestedKind) }] : []),
            ]
          : [sharedPrompt, ...requestInstructions];

        stage = "run_main_response";
        const { finalText, responseId, items, pendingToolCalls, usage } = await runMainChatResponse({
          openaiApiKey,
          model: CHAT_MODEL,
          // Low effort cuts time to first text by more than half; answers are short single paragraphs.
          reasoningEffort: "low",
          instructions,
          history: args.input.history,
          input,
          tools,
          // Leave room for a card, or a full list's status retry, creation and final answer.
          maxToolIterations: modelBlockKinds.length || args.input.context?.goals?.length === MAX_ACTIVE_GOALS ? 4 : 3,
          keepLineBreaks: args.input.answerFormat === "structured",
          signal: args.request.signal,
          isClientToolCall: (call) => CLIENT_TOOL_NAMES.has(call.name),
          isFinalToolCall: isQuickRepliesCall,
          onToolCallStarted: (call) => {
            if (call.name !== SHOW_BLOCK_TOOL_NAME) return;
            markStage("show_block_start");
            startedBlockCalls.set(call.itemId, { callId: call.callId, args: "", announced: null });
          },
          onToolCallArgumentsDelta: (itemId, delta) => {
            const started = startedBlockCalls.get(itemId);
            if (!started) return;
            started.args += delta;
            // Before the answer text starts, blocks are held back (see heldBlocks); so is this.
            if (!answerTextStarted) return;
            const label = pendingBlockLabel(started.args, modelBlockKinds);
            if (!label) return;
            // Announce once the kind is known, and again when the reference completes.
            const key = `${label.kind}|${label.reference ?? ""}`;
            if (started.announced === key) return;
            if (started.announced === null) markStage("block_pending");
            started.announced = key;
            write({ type: "block_pending", kind: label.kind, reference: label.reference });
          },
          onTextDelta: (delta) => {
            let text = delta;
            if (awaitingRoundText && delta.trim()) {
              awaitingRoundText = false;
              markStage("text");
              // A round's text goes on from what the turn already said; the app joins deltas as sent.
              if (/\S/.test(lastTurnChar) && /^\S/.test(delta)) text = ` ${delta}`;
            }
            if (delta.trim()) answerTextStarted = true;
            const shown = citations.push(text);
            if (shown) lastTurnChar = shown.slice(-1);
            if (shown) write({ type: "delta", text: shown });
          },
          onToolCall: (call) => {
            markStage(call.name);
            const rest = citations.flush();
            if (rest) write({ type: "delta", text: rest });
          },
          onToolResult: (call, output) => {
            markStage(`${call.name}_done`);
            awaitingRoundText = true;
          },
          executeToolCall: async (call: ContextToolCall) => {
            if (call.name === SHOW_BLOCK_TOOL_NAME) {
              // A card that fails to build is dropped; it must never fail the whole answer.
              const result = await resolveShowBlockCall({
                argumentsJson: call.argumentsJson,
                allowedKinds: modelBlockKinds,
                userId,
                blockId: nextBlockId(),
                passage: passagePlaces,
                goalIds,
                churchPlaces,
                handedOut,
              }).catch((err): Awaited<ReturnType<typeof resolveShowBlockCall>> => {
                chatLog("error", "ui_block_failed", { correlationId, conversationId, error: safeErrorDetails(err) });
                return { ok: false, reason: "the card could not be built" };
              });
              const unresolvedPlaces = result.ok ? result.unresolvedPlaces : result.unresolved;
              if (unresolvedPlaces?.length) {
                chatLog("warn", "map_place_unresolved", {
                  correlationId,
                  conversationId,
                  names: unresolvedPlaces,
                  passage: passagePlaces?.chapterReference ?? null,
                });
              }
              const announced = [...startedBlockCalls.values()].some((c) => c.callId === call.callId && c.announced);
              if (!result.ok) {
                chatLog("warn", "ui_block_rejected", { correlationId, conversationId, reason: result.reason });
                if (announced) write({ type: "block_pending_cancel" });
                return `Rejected: ${result.reason}`;
              }
              if (result.block.kind === "quick_replies") {
                if (quickReplies) return "Rejected: only one set of quick_replies per reply";
                quickReplies = result.block;
                blocks.push(result.block);
                return "Shown under your question. Do not write anything more.";
              }
              blocks.push(result.block);
              if (answerTextStarted) {
                flushHeldBlocks();
                write({ type: "block", block: result.block });
              } else {
                heldBlocks.push(result.block);
              }
              return "Shown to the user. Continue your reply without repeating the card's content.";
            }
            if (GOAL_TOOL_NAMES.has(call.name)) {
              const result = runGoalTool(call);
              if (result.event) write({ type: "goal", ...result.event });
              logGoalToolResult({ correlationId, conversationId, tool: call.name, result });
              return result.output;
            }
            if (ACTIVITY_TOOL_NAMES.has(call.name)) {
              const result = runActivityTool(call);
              if (result.event) write({ type: "activity", ...result.event });
              return result.output;
            }
            if (NOTIFICATION_TOOL_NAMES.has(call.name)) {
              const result = runNotificationTool(call);
              if (result.event) write({ type: "notification_settings", changes: result.event });
              return result.output;
            }
            if (call.name === LOOK_UP_CHURCH) return lookUpChurch(call.argumentsJson, church, today, handedOut);
            if ((call.name === SEARCH_CHURCH || call.name === OPEN_CHURCH_PAGE) && church?.knowledge && churchContext?.churchId) {
              const store = args.knowledgeStore ?? prismaChurchKnowledgeStore;
              const answer =
                call.name === SEARCH_CHURCH
                  ? searchChurch(call.argumentsJson, churchContext.churchId, church.name, store, today, handedOut)
                  : openChurchPage(call.argumentsJson, churchContext.churchId, church.name, store, today);
              const output = await answer.catch(() => JSON.stringify({ ok: false, reason: "unavailable" }));
              for (const [ref, page] of handedOutSources(output)) handedOutPages.set(ref, page);
              return output;
            }
            if (call.name === PREVIEW_CHURCH) {
              let placeId = "";
              try {
                placeId = String(JSON.parse(call.argumentsJson)?.placeId ?? "");
              } catch {
                // An unreadable call names no place.
              }
              const place = findChurchResults(args.input.history, args.input.toolOutputs, true).get(placeId);
              return previewChurch(place, args.previewDeps ?? { ...serverReaderDeps(), findKnown: findKnownChurch }).catch(() =>
                JSON.stringify({ ok: false, reason: "cannot_read_site" })
              );
            }
            if (CHURCH_TOOL_NAMES.has(call.name)) {
              const result = runChurchTool(call);
              if (result.event) write({ type: "church", ...result.event });
              return result.output;
            }
            const result = await executeServerToolCall(call);
            if (result.note) write({ type: "memory_note", note: result.note });
            return result.output;
          },
        });
        markStage("model_done");
        const restOfText = citations.flush();
        if (restOfText) write({ type: "delta", text: restOfText });
        // Written while the rest of the reply is put together; waited for before the stream ends.
        // Explain on selected verses opens the reader's chat with them; it is told apart from the rest of chat.
        const feature = isGreeting && args.input.selectionState === "selected" ? "explain" : "chat";
        const usageWrite = (args.usageRecorder ?? recordModelUsage)({ userId, feature, model: CHAT_MODEL, usage });

        // Calls only the app can answer are pending: the reply continues in a follow-up request.
        const finished = pendingToolCalls.length === 0;
        // Everything written this turn, including before a tool continuation.
        const turnText = `${earlierTurnText(args.input.history)}${finalText}`;

        // A map of the entire selection needs no model-chosen locations. If the model
        // replied with prose alone, use the same verified places and limits as show_block.
        // A named destination or a journey could refer to somewhere else.
        if (
          finished && !isContinuation && modelBlockKinds.includes("map_card") &&
          args.input.selectionState === "selected" && args.input.verseReference && passagePlaces?.places.length &&
          !blocks.some((block) => block.kind === "map_card") &&
          asksForSelectionMap(message, args.input.verseReference)
        ) {
          const map = await buildMapBlockFromModel({
            blockId: nextBlockId(),
            places: passagePlaces.places.map((place) => place.id),
            passage: passagePlaces,
          });
          if (map.ok) {
            blocks.push(map.block);
            heldBlocks.push(map.block);
          }
        }

        // The model sometimes ends on a question listing its own choices without offering them.
        const closingOptions =
          finished && !quickReplies && modelBlockKinds.includes("quick_replies") ? closingChoiceOptions(finalText) : null;
        if (closingOptions) {
          quickReplies = {
            id: nextBlockId(),
            kind: "quick_replies",
            v: 1,
            options: closingOptions,
            fallback_text: `(Reply options: ${closingOptions.join(" / ")})`,
          };
          blocks.push(quickReplies);
          chatLog("info", "quick_replies_fallback", { correlationId, conversationId, options: closingOptions.length });
        }

        // Drop verse chips for references a block already shows.
        const shownReferences = blockReferences(blocks);
        // References in table cells get actions too, so the app can link them inside the table.
        const actions: AIAction[] = addTableVerseActions(
          extractUiActionsDeterministic({
            answerText: turnText,
            verseReference: args.input.verseReference,
          }).filter((a) => !(a.params.reference && shownReferences.has(a.params.reference))),
          blocks.flatMap((b) => (b.kind === "table" ? [b] : [])),
          args.input.verseReference
        );

        const lowerText = turnText.toLowerCase();

        // Sort actions by order of first mention in response
        actions.sort((a, b) => {
          const aKey = a.params.reference ?? "";
          const bKey = b.params.reference ?? "";
          const aPos = lowerText.indexOf(aKey.toLowerCase());
          const bPos = lowerText.indexOf(bKey.toLowerCase());
          return (aPos === -1 ? Infinity : aPos) - (bPos === -1 ? Infinity : bPos);
        });

        flushHeldBlocks();
        if (quickReplies) write({ type: "block", block: quickReplies });

        if (finished && isGreeting && blockKinds.includes("map_card") && args.input.selectionState === "visible") {
          const greetingMap = buildChapterGreetingMap(passagePlaces, nextBlockId());
          if (greetingMap) {
            blocks.push(greetingMap);
            write({ type: "block", block: greetingMap });
          }
        }

        const suggestedQuestions = await questionsPromise;
        if (Array.isArray(suggestedQuestions) && suggestedQuestions.length) {
          write({ type: "suggested_questions", questions: suggestedQuestions });
        }

        if (finished) write({ type: "actions", actions });
        const sources = church
          ? answerSources({ refs: citations.refs, handedOut: handedOutPages, church: { name: church.name, host: church.host, readAt: church.knowledge?.readAt ?? null } })
          : [];
        if (sources.length) write({ type: "sources", sources });
        await usageWrite;
        write({ type: "done", conversationId, items, ...(finished ? {} : { pendingToolCalls }) });
        stage = "done";
        chatLog("info", "stream_success", {
          correlationId,
          conversationId,
          userId: redactId(userId),
          entrypoint,
          mode,
          responseId: responseId ? redactId(responseId) : null,
          answerLen: finalText.length,
          pendingToolCalls: pendingToolCalls.map((call) => call.name),
          uiBlocks: blocks.length,
          mapPlaces: blocks.reduce((n, b) => n + (b.kind === "map_card" ? b.places.length : 0), 0),
          latencyMs: Date.now() - requestStartTime,
          stages: stageMarks.join(" "),
        });
        controller.close();
      } catch (err) {
        const error = safeErrorDetails(err);
        chatLog("error", "stream_failed", {
          correlationId,
          stage,
          conversationId,
          userId: redactId(userId),
          entrypoint,
          mode,
          latencyMs: Date.now() - requestStartTime,
          error,
        });
        write({ type: "error", message: error.message });
        controller.close();
      }
    },
  });

  return new Response(stream, {
    status: 200,
    headers: {
      "Content-Type": "text/event-stream; charset=utf-8",
      "Cache-Control": "no-cache, no-transform",
      Connection: "keep-alive",
      "X-Accel-Buffering": "no",
    },
  });
}
