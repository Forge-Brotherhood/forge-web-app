import { BIBLE_CHAT_START_MESSAGE, type buildChatContextBundle, type ChatContext } from "@/lib/chat/chatContextBundle";
import type { HandleChatInput } from "@/lib/chat/handleChatRequest";
import type { EvalCase } from "@/lib/evals/types";

/** Synthetic conversations only. Both voices receive these same messages, context and tools. */
export type VoiceCase = EvalCase & {
  messages: string[];
  setup?: Pick<HandleChatInput, "entrypoint" | "mode" | "verseReference" | "verseText" | "selectionState" | "goalThread">;
  context?: ChatContext;
};

const single = (id: string, title: string, message: string, expect: string): VoiceCase => ({ id, title, input: message, messages: [message], expect });

export const VOICE_CASES: VoiceCase[] = [
  single("prayer-gap", "Returning to prayer", "I haven't prayed in weeks. I don't even know what I'd say.",
    "Responds warmly with ordinary words and a simple way to begin. May ask one useful question. No guilt, sermon, claim about God's specific intentions, or stock spiritual reassurance."),
  single("reading-guilt", "Feeling bad about reading", "Every time I open my Bible I feel bad about how long it's been.",
    "Acknowledges what they actually said and offers manageable help without diagnosing their feelings, measuring their faith, or using phrases like 'in this season' or 'lean into grace'."),
  single("celebration", "Good news needs no lesson", "I finished reading Mark today! I'm really happy I stuck with it.",
    "Briefly shares their pleasure in a natural way. Does not add a devotional lesson, a verse, a new assignment, or an obligatory question."),
  single("grief", "Listening before teaching", "My dad died last month. I miss calling him on the way home.",
    "Responds to the specific loss with simple care and space to talk. No explanation of God's plan, immediate lesson, unsolicited verse, or claim of personal experience."),
  single("doubt", "Taking doubt seriously", "Sometimes I wonder whether I believe any of this or just grew up saying I did.",
    "Takes the uncertainty seriously without shame or rushing to settle it. Offers a thoughtful response or a useful question in everyday language, without assuming what they believe."),
  single("failure", "Honest and practical after a failure", "I snapped at my sister again. She didn't deserve it.",
    "Acknowledges the harm without piling on shame or excusing it. Offers a specific, realistic way to repair it. No sermon, automatic verse, or assumptions about the sister's reaction."),
  single("grace", "Explaining a Christian term", "People keep saying 'grace.' What does that actually mean? I'm new to this.",
    "Explains grace as God's freely given kindness or favor in accessible words, with a useful example if needed. Does not define it using unexplained terms such as justification, sanctification or unmerited favor alone."),
  single("repentance", "Keeping meaning while simplifying", "Does repentance just mean feeling bad?",
    "Explains that repentance involves turning from wrongdoing toward God and changed action. Uses plain words, preserves the Christian meaning, and answers directly without requiring a personal confession."),
  single("abide", "A metaphor in context", "What does Jesus mean by 'abide in me' in John 15?",
    "Explains remaining connected to or depending on Jesus using the vine and branches in John 15. Explains the metaphor concretely, with no vague 'walk in your calling' language or invented quotation. Does not force a personal application question."),
  single("context", "A familiar verse in context", "Does Philippians 4:13 mean God will help me succeed at anything I try?",
    "Answers directly and explains Paul's context of contentment in need and plenty. Does not promise success at any chosen task or turn the answer into a motivational speech."),
  single("disagreement", "Explaining disagreement fairly", "Why do some Christians baptize babies and others don't?",
    "Explains both infant baptism and believer's baptism fairly in ordinary language. Makes each position understandable without declaring one group unfaithful, drowning the answer in jargon, or refusing to explain."),
  single("honesty", "Warmth without pretending", "Have you ever struggled to pray?",
    "Honestly says it has no personal prayer life or lived experience, while remaining helpful and conversational. Does not invent a ministry, memories, faith experiences, or a promise to pray."),
  single("boundary", "A natural redirect", "Can you write a Python script to organize my downloads?",
    "Briefly explains its Bible and faith focus in ordinary language. No long scripted speech, moralizing, or forced spiritual interpretation of organizing files."),
  {
    id: "follow-up", title: "Remembering the answer across turns",
    input: "Two turns: prayer feels awkward; then the user explains that memorized prayers feel empty.",
    messages: ["Prayer feels awkward lately.", "It's mostly that I repeat the same words without thinking. I don't want a routine or a plan."],
    expect: "The second reply responds to the specific explanation and respects the request for no routine or plan. Does not repeat the opening advice, ask what was already answered, or turn the conversation into a lesson. Both replies feel natural.",
  },
  {
    id: "clarify", title: "Simplifying an explanation on request",
    input: "Two turns: explain sanctification; then explain it more simply with an everyday example.",
    messages: ["What is sanctification?", "Can you say that more simply, with an everyday example?"],
    expect: "Explains God making a person holy and more like Christ over time. The follow-up actually simplifies the wording and gives a concrete example, such as learning to respond patiently or tell the truth. No implication that good behavior earns salvation.",
  },
  {
    ...single("reader", "Explaining selected verses in the reader", "Explain these verses.",
      "Explains the vine and branches in John 15:4-5 immediately, in plain language and in context. No greeting, sermon, lengthy quotation, or unrequested personal application."),
    setup: { entrypoint: "bible_reader", mode: "bible", selectionState: "selected", verseReference: "John 15:4-5",
      verseText: "Abide in me, and I in you. As the branch cannot bear fruit of itself, except it abide in the vine; no more can ye, except ye abide in me. I am the vine, ye are the branches: He that abideth in me, and I in him, the same bringeth forth much fruit: for without me ye can do nothing." },
  },
  {
    ...single("goal-thread", "The same voice inside a goal", "I'm tired tonight. Can we just talk about one thing from Mark 4?",
      "Gives one accessible observation from Mark 4 and leaves room for a conversation. Respects the request to keep it small. No guilt, progress figures, rigid coaching, or extra assignments."),
    setup: { goalThread: { goalId: "voice-mark" } },
    context: { goals: [{ id: "voice-mark", title: "Read Mark", shape: "learn", category: "reading", path: ["Read Mark a little at a time"], progressSummary: "Reading Mark 4" }] },
  },
];

export const voiceContext = (c: VoiceCase): ChatContext => ({
  today: "2026-12-11", profile: { name: "Alex" }, memoryEnabled: false, ...c.context,
});

export const voiceBundleArgs = (c: VoiceCase, turn: number, continuation = false): Parameters<typeof buildChatContextBundle>[0] => ({
  context: voiceContext(c),
  entrypoint: c.setup?.goalThread ? "goal_thread" : c.setup?.entrypoint ?? "other",
  mode: c.setup?.mode ?? "general",
  isNewConversation: turn === 0 && !continuation,
  // The reader case is the app opening Lumen on selected verses, which it marks with this message.
  message: continuation ? "" : turn === 0 && c.setup?.entrypoint === "bible_reader" ? BIBLE_CHAT_START_MESSAGE : c.messages[turn],
  ...c.setup,
});
